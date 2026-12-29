import { MdbListSettingsStore } from "../../../data/local/mdbListSettingsStore.js";
import { registerHomeDomNodes } from "./homeDomUpdate.js";
import {
  isKnownUnrescalableHomeArtwork,
  releaseHomeArtwork,
  rescaleHomeArtwork,
  shouldQueueRescale,
  shouldRescaleHomeArtwork
} from "../../images/tvPosterRescaler.js";
import { getTvArtworkPixelRatio } from "../../../platform/tvRuntimePerformance.js";
import * as internals from "./homeScreenContext.js";

// The focused overlay is hydrated from several paths (focus change, poster
// flow, route restore), and each one would start its own request. One entry per
// <img> keeps the rescaled url's reference count matched to the single element
// painting it.
const focusGifRequests = new WeakMap();

export function createHomeScreenMethods11() {
  const {
    Router,
    TmdbSettingsStore,
    metaRepository,
    mdbListRepository,
    shouldPreserveHomeRuntimeText,
    firstNonEmpty,
    resolveImdbRating,
    parseRuntimeMinutes,
    normalizeCollectionFolderItem,
    withTimeout,
    fetchModernHeroTmdbEnrichment,
    buildHeroIdentity,
    normalizeHomeRowItem,
    shouldEnrichModernHero
  } = internals;

  const fetchHeroImdbRating = (hero, itemId, itemType) =>
    withTimeout(
      MdbListSettingsStore.get().showOnHero
        ? mdbListRepository.getRatingsForMeta(hero, itemId, itemType).then((result) => result?.ratings?.imdb ?? null)
        : mdbListRepository.getImdbRatingForItem(itemId, itemType),
      3500,
      null
    ).catch(() => null);

  // Android merges the external meta first and TMDB on top.
  const buildEnrichedHero = (sourceHero, meta, tmdbEnrichment, mdbImdbRating) => {
    const enrichedImdb = meta ? resolveImdbRating(meta) : null;
    const settings = TmdbSettingsStore.get();
    const enrichedRuntime = parseRuntimeMinutes(meta?.runtimeMinutes ?? meta?.runtime);
    const runtimePatch = {
      ...(enrichedRuntime > 0 ? { runtimeMinutes: enrichedRuntime } : {}),
      ...(shouldPreserveHomeRuntimeText(meta?.runtime) ? { runtime: meta.runtime } : {})
    };
    const tmdbRuntime = parseRuntimeMinutes(tmdbEnrichment?.runtimeMinutes ?? tmdbEnrichment?.runtime);
    const tmdbPatch = tmdbEnrichment
      ? {
          ...(settings.useBasicInfo && tmdbEnrichment.localizedTitle ? { name: tmdbEnrichment.localizedTitle } : {}),
          ...(settings.useBasicInfo && tmdbEnrichment.description ? { description: tmdbEnrichment.description } : {}),
          ...(settings.useBasicInfo && Array.isArray(tmdbEnrichment.genres) && tmdbEnrichment.genres.length
            ? { genres: tmdbEnrichment.genres }
            : {}),
          ...(settings.useArtwork && tmdbEnrichment.backdrop ? { background: tmdbEnrichment.backdrop } : {}),
          ...(settings.useArtwork && tmdbEnrichment.logo ? { logo: tmdbEnrichment.logo } : {}),
          ...(settings.useDetails && tmdbRuntime > 0 ? { runtimeMinutes: tmdbRuntime } : {}),
          ...(settings.useDetails && tmdbEnrichment.ageRating ? { ageRating: tmdbEnrichment.ageRating } : {}),
          ...(settings.useDetails && tmdbEnrichment.status ? { status: tmdbEnrichment.status } : {})
        }
      : {};
    return {
      ...sourceHero,
      heroMetaEnriched: Boolean(meta || tmdbEnrichment),
      heroMetaEnriching: false,
      ...(mdbImdbRating != null ? { imdbRating: Number(mdbImdbRating) } : enrichedImdb != null ? { imdbRating: enrichedImdb } : {}),
      ...(meta ? runtimePatch : {}),
      ...(meta?.released ? { released: meta.released } : {}),
      ...(meta?.releaseInfo ? { releaseInfo: meta.releaseInfo } : {}),
      ...(Array.isArray(meta?.genres) && meta.genres.length ? { genres: meta.genres } : {}),
      ...(meta?.localizedName ? { name: meta.localizedName } : {}),
      ...(meta?.description ? { description: meta.description } : {}),
      ...(meta?.logo ? { logo: meta.logo } : {}),
      ...(meta?.background ? { background: meta.background } : {}),
      ...(meta?.status ? { status: meta.status } : {}),
      ...(meta?.ageRating ? { ageRating: meta.ageRating } : {}),
      ...(meta?.language ? { language: meta.language } : {}),
      ...(meta?.country ? { country: meta.country } : {}),
      ...tmdbPatch
    };
  };

  return {
    async enrichCurrentHeroAsync(hero, focusToken = Number(this.heroFocusToken || 0), options = {}) {
      if (!hero || !hero.id || hero.heroSource === "continueWatching" || hero.heroSource === "collection") {
        return;
      }
      const itemId = String(hero.id);
      const itemType = String(hero.type || hero.apiType || "movie");
      const heroIdentity = buildHeroIdentity(hero);
      const deferCommit = Boolean(options?.deferCommit);
      const token = (this.heroEnrichmentToken = Number(this.heroEnrichmentToken || 0) + 1);
      const canCommitHero = () => {
        if (Number(this.heroEnrichmentToken) !== token) {
          return false;
        }
        if (Number(this.heroFocusToken || 0) !== Number(focusToken || 0)) {
          return false;
        }
        if (!deferCommit) {
          return String(this.heroItem?.id || "") === itemId;
        }
        if (Router.getCurrent() !== String(options?.routeName || "home")) {
          return false;
        }
        const focusedHero = this.getNodeHeroSource(this.getCurrentFocusedNode());
        return buildHeroIdentity(focusedHero) === heroIdentity;
      };
      let settledMdbImdbRating = null;
      let mdbImdbRatingSettled = false;
      let heroCommitStarted = false;
      // The text shows as soon as the metadata settles: applyHeroToDom swaps the
      // backdrop and the logo once each has loaded, like Android's AsyncImage.
      const commitHero = (resolvedHero, { merge = false } = {}) => {
        if (!canCommitHero()) {
          return false;
        }
        this.heroItem = resolvedHero;
        const matchedIndex = (this.heroCandidates || []).findIndex((item) => String(item?.id || "") === itemId);
        if (matchedIndex >= 0) {
          this.heroIndex = matchedIndex;
        }
        if (merge) {
          this.mergeHeroIntoCatalogState(itemId, resolvedHero);
        }
        this.applyHeroToDom();
        return true;
      };
      const mdbImdbRatingPromise = fetchHeroImdbRating(hero, itemId, itemType);
      // A slow rating request must not hold the artwork/meta commit: the hero
      // paints as soon as TMDB/addon metadata resolves, and the rating is
      // patched in afterwards.
      void mdbImdbRatingPromise
        .then((rating) => {
          settledMdbImdbRating = rating == null ? null : Number(rating);
          mdbImdbRatingSettled = true;
          if (settledMdbImdbRating == null || !heroCommitStarted || !canCommitHero()) {
            return null;
          }
          const currentHero = this.heroItem;
          if (String(currentHero?.id || "") !== itemId || Number(currentHero.imdbRating) === settledMdbImdbRating) {
            return null;
          }
          return commitHero({ ...currentHero, imdbRating: settledMdbImdbRating }, { merge: true });
        })
        .catch(() => {});
      const commitFallbackHero = () => {
        if (!canCommitHero()) {
          return false;
        }
        heroCommitStarted = true;
        const mdbImdbRating = mdbImdbRatingSettled ? settledMdbImdbRating : null;
        const fallbackHero = {
          ...(deferCommit ? hero : this.heroItem),
          heroMetaEnriched: false,
          heroMetaEnriching: false,
          ...(mdbImdbRating != null ? { imdbRating: Number(mdbImdbRating) } : {})
        };
        return commitHero(fallbackHero, { merge: mdbImdbRating != null });
      };
      const commitMetadataResult = (result, tmdbEnrichment = null) => {
        const meta = result?.status === "success" && result.data ? result.data : null;
        if ((!meta && !tmdbEnrichment) || !canCommitHero()) {
          return false;
        }
        heroCommitStarted = true;
        const mdbImdbRating = mdbImdbRatingSettled ? settledMdbImdbRating : null;
        const sourceHero =
          tmdbEnrichment && String(this.heroItem?.id || "") === itemId ? this.heroItem : deferCommit ? hero : this.heroItem;
        return commitHero(buildEnrichedHero(sourceHero, meta, tmdbEnrichment, mdbImdbRating), { merge: true });
      };
      // Android's focus pipeline awaits both the TMDB and external meta result
      // before merging them (external base, TMDB on top) and publishing once.
      // Publishing external metadata alone while TMDB is still pending reveals
      // the raw/catalog-language hero, then swaps it for the localized one.
      const [tmdbEnrichment, result] = await (options?.loadMetadata?.(hero) || this.fetchHeroMetadata(hero, itemType, { focused: true }));
      if (!canCommitHero()) {
        return;
      }
      if (!tmdbEnrichment && (!result || result.status !== "success" || !result.data)) {
        commitFallbackHero();
        return;
      }
      commitMetadataResult(result, tmdbEnrichment);
    },
    // The addon may take longer for a title nobody is waiting for.
    fetchHeroMetadata(hero, itemType, { focused = false, tmdb = true } = {}) {
      const metadataPromise = metaRepository
        .getMetaFromAllAddons(itemType, String(hero.id), hero.addonBaseUrl)
        .then((result) => {
          if (result?.status !== "source-sufficient") {
            return result;
          }
          // Android keeps the list data when its own addon would answer, and
          // still fetches the full details in the background for Details.
          void metaRepository.getMetaFromAllAddons(itemType, String(hero.id)).catch(() => null);
          return { status: "success", data: {} };
        })
        .catch(() => null);
      return Promise.all([
        tmdb ? fetchModernHeroTmdbEnrichment(hero, itemType) : null,
        focused ? withTimeout(metadataPromise, 4000, null) : metadataPromise
      ]);
    },
    // Android's preloadAdjacentItem: enrich the neighbour of the settled title so
    // its details are already there when the focus reaches it. One title per
    // settled focus: the next one, or the previous when the next is done.
    async preloadAdjacentHero(node) {
      if (node?.dataset?.rowIndex == null || node.dataset.itemIndex == null) {
        return;
      }
      const rowIndex = Number(node.dataset.rowIndex);
      const itemIndex = Number(node.dataset.itemIndex);
      const readHero = (index) => {
        const row = this.rows?.[rowIndex] || null;
        return normalizeHomeRowItem(row, row?.result?.data?.items?.[index] || null);
      };
      const adjacentIndex = [itemIndex + 1, itemIndex - 1].find((index) => {
        const candidate = readHero(index);
        return Boolean(candidate?.id) && shouldEnrichModernHero(candidate);
      });
      if (adjacentIndex == null) {
        return;
      }
      const hero = readHero(adjacentIndex);
      const itemType = String(hero.type || hero.apiType || "movie");
      const loadToken = this.homeLoadToken;
      const [[tmdbEnrichment, result], mdbImdbRating] = await Promise.all([
        this.fetchHeroMetadata(hero, itemType),
        fetchHeroImdbRating(hero, hero.id, itemType)
      ]);
      const meta = result?.status === "success" && result.data ? result.data : null;
      const latestHero = readHero(adjacentIndex);
      if (
        (!meta && !tmdbEnrichment) ||
        this.homeLoadToken !== loadToken ||
        buildHeroIdentity(latestHero) !== buildHeroIdentity(hero) ||
        !shouldEnrichModernHero(latestHero)
      ) {
        return;
      }
      this.mergeHeroIntoCatalogState(hero.id, buildEnrichedHero(latestHero, meta, tmdbEnrichment, mdbImdbRating));
    },
    mergeHeroIntoCatalogState(itemId, mergedHero) {
      const targetId = String(itemId || "");
      const candidates = this.heroCandidates;
      if (Array.isArray(candidates) && candidates.length) {
        for (let i = 0; i < candidates.length; i += 1) {
          const item = candidates[i];
          if (String(item?.id || "") === targetId) {
            candidates[i] = { ...item, ...mergedHero };
          }
        }
      }
      const rows = this.rows;
      if (!Array.isArray(rows) || !rows.length) {
        return;
      }
      for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r];
        const items = row?.result?.data?.items;
        if (!Array.isArray(items) || !items.length) {
          continue;
        }
        let nextItems = null;
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (String(item?.id || "") === targetId) {
            if (!nextItems) {
              nextItems = items.slice();
            }
            nextItems[i] = { ...item, ...mergedHero };
          }
        }
        if (nextItems) {
          rows[r] = {
            ...row,
            result: {
              ...row.result,
              data: {
                ...(row.result?.data || {}),
                items: nextItems
              }
            }
          };
        }
      }
    },
    // Android expands focused posters in Modern and Classic (ContentCard); Grid never expands.
    isExpandablePosterNode(node) {
      return (this.layoutMode === "modern" || this.layoutMode === "classic") && Boolean(node?.classList?.contains("home-poster-card"));
    },
    resolveCollectionFolderTargetFromNode(node) {
      if (!(node instanceof HTMLElement)) {
        return null;
      }
      const directCollectionId = String(node.dataset.collectionId || "").trim();
      const directFolderId = String(node.dataset.folderId || "").trim();
      if (directCollectionId && directFolderId) {
        return {
          collectionId: directCollectionId,
          folderId: directFolderId
        };
      }

      const itemId = String(node.dataset.itemId || "").trim();
      const itemType = String(node.dataset.itemType || "")
        .trim()
        .toLowerCase();
      const encodedMatch = itemType === "collection_folder" ? itemId.match(/^collection:([^:]+):(.+)$/i) : null;
      if (encodedMatch?.[1] && encodedMatch?.[2]) {
        return {
          collectionId: encodedMatch[1],
          folderId: encodedMatch[2]
        };
      }

      const rowIndex = Number(node.dataset.rowIndex || -1);
      const itemIndex = Number(node.dataset.itemIndex || -1);
      if (!Number.isFinite(rowIndex) || rowIndex < 0 || !Number.isFinite(itemIndex) || itemIndex < 0) {
        return null;
      }
      const row = this.rows?.[rowIndex] || null;
      if (row?.rowKind !== "collection") {
        return null;
      }
      const item = row?.result?.data?.items?.[itemIndex] || null;
      const normalized = normalizeCollectionFolderItem(item, row.collection || null);
      if (!normalized?.collectionId || !normalized?.folderId) {
        return null;
      }
      return {
        collectionId: normalized.collectionId,
        folderId: normalized.folderId
      };
    },
    isCollectionFolderNode(node) {
      return Boolean(this.resolveCollectionFolderTargetFromNode(node));
    },
    shouldPreserveCollectionHeroMedia(node) {
      if (!this.isCollectionFolderNode(node)) {
        return false;
      }
      return Boolean(firstNonEmpty(this.getNodeHeroSource(node)?.heroVideoUrl));
    },
    hydrateCollectionFocusGif(node, active = false) {
      if (active && this?.activeCollectionFocusGifNode && this.activeCollectionFocusGifNode !== node) {
        this.hydrateCollectionFocusGif?.(this.activeCollectionFocusGifNode, false);
      }
      let gifNode = node?.querySelector?.(".home-poster-focus-gif") || null;
      if (active && !(gifNode instanceof HTMLImageElement)) {
        const datasetSrc = String(node?.dataset?.focusGifSrc || "").trim();
        if (datasetSrc && node?.dataset?.focusGifEnabled !== "false" && typeof globalThis.document?.createElement === "function") {
          const recreated = globalThis.document.createElement("img");
          recreated.className = "home-poster-focus-gif";
          recreated.dataset.src = datasetSrc;
          recreated.setAttribute("alt", "");
          recreated.setAttribute("aria-hidden", "true");
          recreated.decoding = "async";
          const frame = node.querySelector?.(".home-poster-frame") || node;
          const titleOverlay = frame.querySelector?.(".home-collection-title-overlay") || null;
          if (titleOverlay && typeof frame.insertBefore === "function") {
            frame.insertBefore(recreated, titleOverlay);
          } else if (typeof frame.appendChild === "function") {
            frame.appendChild(recreated);
          }
          if (
            typeof registerHomeDomNodes === "function" &&
            recreated.ownerDocument &&
            typeof recreated.ownerDocument.importNode === "function"
          ) {
            registerHomeDomNodes([recreated]);
          }
          gifNode = recreated;
        }
      }
      if (!(gifNode instanceof HTMLImageElement)) {
        if (!active && this && this.activeCollectionFocusGifNode === node) {
          this.activeCollectionFocusGifNode = null;
        }
        return;
      }
      if (active) {
        if (this) {
          this.activeCollectionFocusGifNode = node;
        }
        gifNode.decoding = "async";
        const src = String(gifNode.dataset.src || gifNode.getAttribute("src") || "").trim();
        if (!src) {
          return;
        }
        if (gifNode.getAttribute("src")) {
          node.classList.add("is-focus-gif-active");
          return;
        }
        const pending = focusGifRequests.get(gifNode);
        if (pending?.src === src) {
          return;
        }
        // Android fades the overlay in once the bounded decode succeeds
        // (`gifAlpha` on Coil `onSuccess`), so the class that starts the CSS
        // fade goes on with the source that finally paints it.
        const paint = (value) => {
          gifNode.decoding = "async";
          gifNode.setAttribute("src", value);
          node.classList.add("is-focus-gif-active");
        };
        // Android bounds every focus overlay decode to the card pixels
        // (Coil `.size(requestWidthPx, requestHeightPx)`). An <img> always
        // decodes at natural size, so a static high-resolution overlay costs
        // the full bitmap even when the card paints a few hundred pixels.
        // Animated assets are refused by the rescaler and paint immediately.
        if (
          shouldRescaleHomeArtwork() &&
          shouldQueueRescale(src, { width: 1, height: 1, fit: "fill" }) &&
          !isKnownUnrescalableHomeArtwork(src)
        ) {
          // `.home-collection-card .home-poster-focus-gif` is object-fit: fill
          // in every layout, so the card box is exactly what Android decodes.
          const rect = gifNode.getBoundingClientRect();
          const ratio = getTvArtworkPixelRatio();
          const width = Math.round(rect.width * ratio);
          const height = Math.round(rect.height * ratio);
          if (width > 0 && height > 0) {
            const request = { src };
            const isStale = () =>
              !gifNode.isConnected ||
              focusGifRequests.get(gifNode) !== request ||
              gifNode.dataset.src !== src ||
              !node.classList.contains("focused");
            focusGifRequests.set(gifNode, request);
            rescaleHomeArtwork(src, { width, height, fit: "fill", priority: 0, isStale }).then((objectUrl) => {
              const stale = isStale();
              if (focusGifRequests.get(gifNode) === request) {
                focusGifRequests.delete(gifNode);
              }
              // The card blurred or cleanup ran while the worker ran: hand the
              // url back instead of decoding it into an overlay nobody sees.
              if (!objectUrl) {
                if (!stale) {
                  paint(src);
                }
                return;
              }
              if (stale) {
                releaseHomeArtwork(objectUrl);
                return;
              }
              paint(objectUrl);
            });
            return;
          }
        }
        paint(src);
        return;
      }
      node.classList.remove("is-focus-gif-active");
      if (this && this.activeCollectionFocusGifNode === node) {
        this.activeCollectionFocusGifNode = null;
        if (this.collectionFocusGifTimer && typeof clearTimeout === "function") {
          clearTimeout(this.collectionFocusGifTimer);
          this.collectionFocusGifTimer = null;
        }
        if (this.collectionFocusGifRaf && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(this.collectionFocusGifRaf);
          this.collectionFocusGifRaf = 0;
        }
      }
      focusGifRequests.delete(gifNode);
      // Match Android's focused-only GIF lifecycle: hiding the overlay is not
      // enough on TV browsers because an <img> with src keeps decoding/animating
      // multi-frame WebP tasks inside Chromium's SoftwareImageDecodeCache.
      // Clear src and detach the painted <img> immediately so Chromium aborts
      // in-flight decodes, preserving the source URL on the card for refocus.
      const painted = String(gifNode.getAttribute("src") || "");
      const preservedSrc = String(gifNode.dataset?.src || "").trim();
      if (preservedSrc && node?.dataset && !node.dataset.focusGifSrc) {
        node.dataset.focusGifSrc = preservedSrc;
      }
      gifNode.removeAttribute("src");
      gifNode.src = "";
      gifNode.removeAttribute("src");
      if (painted && gifNode.parentNode && typeof gifNode.remove === "function") {
        gifNode.remove();
      }
      // A rescaled overlay paints a pooled blob url; keep its reference counted
      // so the pool can reclaim the slot. Original urls are a no-op.
      releaseHomeArtwork(painted);
    },
    syncFocusedCollectionCardState() {
      const focused = this.getCurrentFocusedNode();
      const focusedCollection = focused?.classList?.contains("home-collection-card") ? focused : null;
      if (
        this.activeCollectionFocusGifNode &&
        this.activeCollectionFocusGifNode !== focusedCollection &&
        this.activeCollectionFocusGifNode.isConnected
      ) {
        this.hydrateCollectionFocusGif(this.activeCollectionFocusGifNode, false);
      }
      if (focusedCollection) {
        this.hydrateCollectionFocusGif(focusedCollection, true);
        this.activeCollectionFocusGifNode = focusedCollection;
      } else {
        this.activeCollectionFocusGifNode = null;
      }
    }
  };
}
