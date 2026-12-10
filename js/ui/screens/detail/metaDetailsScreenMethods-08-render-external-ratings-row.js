/* eslint-disable no-unused-vars */
import * as internals from "./metaDetailsScreenContext.js";
import { MdbListSettingsStore, MDBLIST_PROVIDER_SETTINGS } from "../../../data/local/mdbListSettingsStore.js";

const RATING_ICONS = {
  trakt: "assets/icons/mdblist_trakt.svg",
  imdb: "assets/icons/imdb_logo_2016.svg",
  tmdb: "assets/icons/mdblist_tmdb.svg",
  letterboxd: "assets/icons/mdblist_letterboxd.svg",
  metacritic: "assets/icons/mdblist_metacritic.png",
  mal: "assets/icons/mdblist_mal.svg"
};

export function createMetaDetailsScreenMethods08() {
  const {
    ScreenUtils,
    LayoutPreferences,
    mdbListRatingIcon,
    renderLoadingIndicator,
    EPISODE_VIRTUALIZATION_THRESHOLD,
    t,
    isRtlDetailLocale,
    resolveDetailBackdropUrl,
    isSeriesDetailMeta,
    isSeriesLikeType,
    formatMdbListRating,
    escapeHtml,
    escapeAttribute,
    resolveTrailerItems,
    captureHorizontalScrollMap
  } = internals;

  return {
    renderExternalRatingsRow(meta = {}) {
      const ratings = meta?.mdbListRatings || {};
      const settings = MdbListSettingsStore.get();
      // Android: MDBListSettings.enabledRatingOrder() drives the detail hero row.
      const items = settings.ratingOrder
        .filter(
          (provider) =>
            settings[MDBLIST_PROVIDER_SETTINGS[provider]] !== false && ratings[provider] != null && String(ratings[provider]).trim() !== ""
        )
        .map((provider) => [
          provider,
          RATING_ICONS[provider] || mdbListRatingIcon(provider, ratings[provider], ratings),
          ratings[provider]
        ]);
      if (!items.length) {
        return "";
      }
      return `
          <div class="detail-ratings-row">
            ${items
              .map(
                ([label, icon, value]) => `
              <span class="detail-rating-item">
                <img src="${icon}" alt="${escapeHtml(label)}" />
                <span>${escapeHtml(formatMdbListRating(label, value))}</span>
              </span>
            `
              )
              .join("")}
          </div>
        `;
    },
    renderCompanySections(meta = {}) {
      const production = this.renderCompanyLogosSection(
        meta.productionCompanies || meta.production_companies || [],
        t("detail.productionCompanies", {}, "Production"),
        "company"
      );
      const networks = this.renderCompanyLogosSection(meta.networks || [], t("detail.networks", {}, "Network"), "network");
      if (isSeriesLikeType(meta.type)) {
        return `${networks}${production}`;
      }
      return `${production}${networks}`;
    },
    renderDefaultLayout(meta, streamItems) {
      const isSeries = isSeriesDetailMeta(meta, this.episodes);
      const seasonButtons = this.renderSeasonButtons();
      const episodeCards = this.renderEpisodeCards();
      const castCards = this.renderCastCards();
      const moreLikeCards = this.renderMoreLikeCards();

      this.container.innerHTML = `
          <div class="row">
            <h2>${meta.name || "Untitled"}</h2>
            <p>${meta.description || t("detail.noDescription", {}, "No description.")}</p>
            <p style="opacity:0.8;">Type: ${meta.type || "unknown"} | Id: ${meta.id || "-"}</p>
          </div>
          <div class="row">
            <div class="card focusable" data-action="playDefault">${isSeries ? t("detail.playNextEpisode", {}, "Play Next Episode") : t("detail.play", {}, "Play")}</div>
            <div class="card focusable" data-action="toggleLibrary">${this.isSavedInLibrary ? t("detail.removeFromLibrary", {}, "Remove from Library") : t("detail.addToLibrary", {}, "Add to Library")}</div>
            <div class="card focusable" data-action="toggleWatched">${this.isMarkedWatched ? t("common.markUnwatched", {}, "Mark Unwatched") : t("common.markWatched", {}, "Mark Watched")}</div>
            <div class="card focusable" data-action="openSearch">${t("detail.searchSimilar", {}, "Search Similar")}</div>
            <div class="card focusable" data-action="goBack">${t("common.back", {}, "Back")}</div>
          </div>
          ${
            isSeries
              ? `
          <div class="row">
            <h3>${t("detail.seasons", {}, "Seasons")}</h3>
            <div id="detailSeasons">${seasonButtons}</div>
          </div>
          <div class="row">
            <h3>${t("detail.episodes", {}, "Episodes")}</h3>
            <div id="detailEpisodes">${episodeCards}</div>
          </div>
          `
              : ""
          }
          ${
            castCards
              ? `
          <div class="row">
            <h3>${t("detail.cast", {}, "Cast")}</h3>
            <div id="detailCast">${castCards}</div>
          </div>
          `
              : ""
          }
          ${
            moreLikeCards
              ? `
          <div class="row">
            <h3>${t("detail.moreLikeThis", {}, "More Like This")}</h3>
            <div id="detailMoreLike">${moreLikeCards}</div>
          </div>
          `
              : ""
          }
          <div class="row">
            <h3>${t("detail.streams", {}, "Streams")} (${streamItems.length})</h3>
            <div id="detailStreams"></div>
          </div>
        `;

      const streamWrap = this.container.querySelector("#detailStreams");
      streamItems.slice(0, 30).forEach((stream, index) => {
        const node = document.createElement("div");
        node.className = "card focusable";
        node.dataset.action = "playStream";
        node.dataset.streamUrl = stream.url;
        node.dataset.streamIndex = String(index);
        node.innerHTML = `
            <div style="font-weight:700;">${stream.label}</div>
            <div style="opacity:0.8;">${stream.addonName}</div>
          `;
        streamWrap.appendChild(node);
      });

      ScreenUtils.indexFocusables(this.container);
      ScreenUtils.setInitialFocus(this.container);
    },
    renderMovieLayout(meta) {
      const backdrop = resolveDetailBackdropUrl(meta);
      const heroMarkup = this.renderMovieHeroMarkup(meta);
      const detailDirectionClass = isRtlDetailLocale() ? " detail-rtl" : "";
      const insightMarkup = this.renderMovieInsightSection(meta);
      const commentsMarkup = this.renderStandaloneCommentsSection();
      const companyMarkup = this.renderCompanySections(meta);

      const safeBackdrop = backdrop ? escapeAttribute(backdrop.replace(/'/g, "%27")) : "";
      this.container.innerHTML = `
          <div class="series-detail-shell movie-detail-shell${detailDirectionClass}${this.getTrailerShellStateClasses()}">
            <div class="series-detail-backdrop" data-backdrop-url="${escapeAttribute(backdrop || "")}"${safeBackdrop ? ` style="background-image:url('${safeBackdrop}')"` : ""}></div>
            <div class="detail-trailer-layer"></div>
            <div class="detail-trailer-loading-spinner" aria-hidden="true">${renderLoadingIndicator({ className: "player-loading-spinner-ring" })}</div>
            <div class="series-detail-vignette"></div>
            <div class="detail-bottom-shadow"></div>

            <div class="series-detail-content movie-detail-content">
              <div id="detailHeroSection">${heroMarkup}</div>
              <div id="detailInsightSectionMount">${insightMarkup}</div>
              <div id="detailCommentsSectionMount">${commentsMarkup}</div>
              <div id="detailCompanySectionsMount">${companyMarkup}</div>
            </div>
            <div id="movieStreamChooserMount"></div>
          </div>
        `;

      ScreenUtils.indexFocusables(this.container);
      if (!this.pendingFocusRestore) {
        ScreenUtils.setInitialFocus(this.container, ".movie-detail-content .focusable");
      }
      this._detailHeroMarkup = heroMarkup;
      this._detailInsightMarkup = insightMarkup;
      this._detailCommentsMarkup = commentsMarkup;
      this._detailCompanyMarkup = companyMarkup;
      this._insightPanelCache = null;
      this._ratingSeasonCache = null;
      this._lastDetailSectionsRenderAt = Date.now();
      this.bindDetailChrome();
    },
    captureRenderedChromeState() {
      const content = this.getDetailContentScroller();
      this.restoredContentScrollTop = Number(content?.scrollTop || 0);
      this.restoredTrackScrollLeftByKey = captureHorizontalScrollMap(this.container);
    },
    applyDetailBackdrop(meta) {
      const node = this.container?.querySelector(".series-detail-backdrop");
      if (!(node instanceof HTMLElement)) {
        return;
      }
      const desired = resolveDetailBackdropUrl(meta);
      if (node.dataset.backdropUrl === desired) {
        return;
      }
      node.dataset.backdropUrl = desired;
      if (!desired) {
        node.style.backgroundImage = "";
        return;
      }
      const token = this.detailLoadToken;
      const apply = () => {
        if (this.detailLoadToken !== token) {
          return;
        }
        const current = this.container?.querySelector(".series-detail-backdrop");
        if (current instanceof HTMLElement && current.dataset.backdropUrl === desired) {
          current.style.backgroundImage = `url('${desired.replace(/'/g, "%27")}')`;
        }
      };
      if (typeof Image === "function") {
        const preload = new Image();
        preload.onload = apply;
        preload.onerror = apply;
        preload.src = desired;
      } else {
        apply();
      }
    },
    updateRenderedDetailSections(meta, focusRestoreOverride = null) {
      const shell = this.container?.querySelector(".series-detail-shell") || null;
      if (!this.container || !meta || !shell) {
        this.render(meta, focusRestoreOverride || null);
        return;
      }
      this._pendingSectionsMeta = meta;
      if (focusRestoreOverride) {
        this._pendingSectionsFocusRestore = focusRestoreOverride;
      }
      const scheduleRafFlush = () => {
        if (this._sectionsUpdateRaf) {
          return;
        }
        const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
        this._sectionsUpdateRaf = raf(() => {
          this._sectionsUpdateRaf = null;
          const pendingMeta = this._pendingSectionsMeta;
          const pendingFocus = this._pendingSectionsFocusRestore || null;
          this._pendingSectionsMeta = null;
          this._pendingSectionsFocusRestore = null;
          if (pendingMeta) {
            this._renderDetailSectionsNow(pendingMeta, pendingFocus);
          }
        });
      };

      const elapsedMs = Date.now() - Number(this._lastDetailSectionsRenderAt || 0);
      const shouldFlushImmediately = Boolean(focusRestoreOverride) || elapsedMs >= 120;
      if (shouldFlushImmediately) {
        if (this._sectionsUpdateBatchTimer) {
          clearTimeout(this._sectionsUpdateBatchTimer);
          this._sectionsUpdateBatchTimer = null;
          this._sectionsUpdateBatchToken = null;
          this._sectionsUpdateBatchShell = null;
        }
        scheduleRafFlush();
        return;
      }
      if (
        this._sectionsUpdateBatchTimer &&
        (this._sectionsUpdateBatchToken !== this.detailLoadToken ||
          this._sectionsUpdateBatchShell !== shell ||
          this._sectionsUpdateBatchShell?.isConnected === false)
      ) {
        clearTimeout(this._sectionsUpdateBatchTimer);
        this._sectionsUpdateBatchTimer = null;
        this._sectionsUpdateBatchToken = null;
        this._sectionsUpdateBatchShell = null;
      }
      if (this._sectionsUpdateRaf || this._sectionsUpdateBatchTimer) {
        return;
      }
      const token = this.detailLoadToken;
      this._sectionsUpdateBatchToken = token;
      this._sectionsUpdateBatchShell = shell;
      this._sectionsUpdateBatchTimer = setTimeout(() => {
        this._sectionsUpdateBatchTimer = null;
        this._sectionsUpdateBatchToken = null;
        this._sectionsUpdateBatchShell = null;
        if (token !== this.detailLoadToken || shell.isConnected === false || !this._pendingSectionsMeta) {
          return;
        }
        scheduleRafFlush();
      }, 80);
    },
    _renderDetailSectionsNow(meta, focusRestoreOverride = null) {
      if (!this.container || !this.container.querySelector(".series-detail-shell")) {
        return;
      }
      const isSeries = isSeriesDetailMeta(meta, this.episodes);
      this.applyDetailBackdrop(meta);

      let captured = false;
      let focusRestore = focusRestoreOverride;
      const ensureCaptured = () => {
        if (captured) {
          return;
        }
        captured = true;
        if (!focusRestore) {
          focusRestore = this.captureDetailFocus();
        }
        this.captureRenderedChromeState();
      };

      let anySectionChanged = false;
      let heroChanged = false;
      let seasonsChanged = false;
      let episodesChanged = false;
      let insightChanged = false;

      const heroMount = this.container.querySelector("#detailHeroSection");
      if (heroMount) {
        const heroMarkup = isSeries ? this.renderSeriesHeroMarkup(meta) : this.renderMovieHeroMarkup(meta);
        if (heroMarkup !== this._detailHeroMarkup) {
          ensureCaptured();
          heroMount.innerHTML = heroMarkup;
          this._detailHeroMarkup = heroMarkup;
          heroChanged = true;
          anySectionChanged = true;
        }
      }

      const seasonMount = this.container.querySelector("#detailSeasonRowMount");
      if (isSeries && seasonMount && !this.syncRenderedSeasonButtons()) {
        ensureCaptured();
        seasonMount.innerHTML = `<div class="series-season-row" data-scroll-key="season-tabs">${this.renderSeasonButtons()}</div>`;
        seasonsChanged = true;
        anySectionChanged = true;
      }

      const episodeMount = this.container.querySelector("#detailEpisodeTrackMount");
      if (isSeries && episodeMount && !this.syncRenderedEpisodeTrack()) {
        ensureCaptured();
        episodeMount.innerHTML = `<div class="series-episode-track${this.getSelectedSeasonEpisodes().length > EPISODE_VIRTUALIZATION_THRESHOLD ? " is-virtualized" : ""}" data-scroll-key="episodes:${this.selectedSeason ?? 1}">${this.renderEpisodeCards()}</div>`;
        episodesChanged = true;
        anySectionChanged = true;
      }

      const insightMount = this.container.querySelector("#detailInsightSectionMount");
      if (insightMount) {
        // Tizen fast path: blind re-parses destroy live focus nodes and
        // force full layout per data arrival. Write only on change.
        const insightMarkup = isSeries ? this.renderSeriesInsightSection() : this.renderMovieInsightSection(meta);
        if (insightMarkup !== this._detailInsightMarkup) {
          ensureCaptured();
          insightMount.innerHTML = insightMarkup;
          this._detailInsightMarkup = insightMarkup;
          this._insightPanelCache = null;
          this._ratingSeasonCache = null;
          insightChanged = true;
          anySectionChanged = true;
        }
      }

      const commentsMount = this.container.querySelector("#detailCommentsSectionMount");
      if (commentsMount) {
        const commentsMarkup = this.renderStandaloneCommentsSection();
        if (commentsMarkup !== this._detailCommentsMarkup) {
          ensureCaptured();
          commentsMount.innerHTML = commentsMarkup;
          this._detailCommentsMarkup = commentsMarkup;
          anySectionChanged = true;
        }
      }

      const companyMount = this.container.querySelector("#detailCompanySectionsMount");
      if (companyMount) {
        const companyMarkup = this.renderCompanySections(meta);
        if (companyMarkup !== this._detailCompanyMarkup) {
          ensureCaptured();
          companyMount.innerHTML = companyMarkup;
          this._detailCompanyMarkup = companyMarkup;
          anySectionChanged = true;
        }
      }

      this._lastDetailSectionsRenderAt = Date.now();
      if (!anySectionChanged) {
        if (focusRestoreOverride) {
          this.pendingFocusRestore = focusRestoreOverride;
          this.restorePendingFocus();
        }
        return;
      }

      ScreenUtils.indexFocusables(this.container);
      this._detailFocusListCache = null;
      this.pendingFocusRestore = focusRestore;
      this.bindDetailChrome({
        heroChanged,
        episodesChanged,
        insightChanged,
        rebindEvents: false
      });
      if (episodesChanged || seasonsChanged) {
        this.scheduleEpisodeVirtualizationSync(this.getRememberedEpisodeIndex());
      }
    },
    renderMovieInsightSection(meta) {
      const trailerItems = resolveTrailerItems(meta);
      // Android shows the Ratings tab only for series (episode ratings); movie ratings live in the hero.
      if (this.movieInsightTab === "ratings") {
        this.movieInsightTab = "cast";
      }
      const tabItems = [
        ["cast", t("detail.creatorCast", {}, "Creator and Cast")],
        ...(this.moreLikeThisItems.length ? [["morelike", t("detail.moreLikeThis", {}, "More Like This")]] : []),
        ...(trailerItems.length ? [["trailer", t("detail_tab_trailer", {}, "Trailer")]] : []),
        ...(this.collectionItems.length ? [["collection", this.collectionName || "Collection"]] : [])
      ];
      const tabs = tabItems.length > 1 ? this.renderPeopleTabs("movie", this.movieInsightTab, tabItems) : "";
      if (this.movieInsightTab === "collection") {
        return `
            <section class="series-insight-section">
              ${tabs}
              ${this.renderPreviewRail(this.collectionItems, "movie", "collection:movie")}
            </section>
          `;
      }
      if (this.movieInsightTab === "morelike") {
        return `
            <section class="series-insight-section">
              ${tabs}
              ${this.renderPreviewRail(this.moreLikeThisItems, "movie", "morelike:movie")}
              ${this.renderMoreLikeThisAttribution()}
            </section>
          `;
      }
      if (this.movieInsightTab === "trailer") {
        return `
            <section class="series-insight-section is-switching">
              ${tabs}
              ${this.renderTrailerRail(trailerItems, "movie")}
            </section>
          `;
      }
      return `
          <section class="series-insight-section movie-cast-section is-switching">
            ${tabs}
            ${this.renderSeriesCastTrack("movie")}
          </section>
        `;
    },
    resetInsightPanelCache() {
      this._insightPanelCache = null;
      this._ratingSeasonCache = null;
    },
    renderInsightTabPanelMarkup(tab, isSeries, meta = this.meta) {
      if (isSeries) {
        if (tab === "ratings") {
          return this.renderSeriesRatingsPanel();
        }
        if (tab === "collection") {
          return this.renderPreviewRail(this.collectionItems, "series", "collection:series");
        }
        if (tab === "morelike") {
          return `${this.renderPreviewRail(this.moreLikeThisItems, "series", "morelike:series")}${this.renderMoreLikeThisAttribution()}`;
        }
        if (tab === "trailer") {
          return this.renderTrailerRail(resolveTrailerItems(meta), "series");
        }
        return this.renderSeriesCastTrack("series");
      }
      if (tab === "collection") {
        return this.renderPreviewRail(this.collectionItems, "movie", "collection:movie");
      }
      if (tab === "morelike") {
        return `${this.renderPreviewRail(this.moreLikeThisItems, "movie", "morelike:movie")}${this.renderMoreLikeThisAttribution()}`;
      }
      if (tab === "trailer") {
        return this.renderTrailerRail(resolveTrailerItems(meta), "movie");
      }
      return this.renderSeriesCastTrack("movie");
    },
    getInsightTabDataSignature(tab, isSeries, meta = this.meta) {
      const kind = isSeries ? "series" : "movie";
      if (tab === "cast") {
        return {
          tab,
          kind,
          ref: this.castItems || null,
          len: Array.isArray(this.castItems) ? this.castItems.length : 0
        };
      }
      if (tab === "morelike") {
        const railKey = `morelike:${kind}`;
        return {
          tab,
          kind,
          ref: this.moreLikeThisItems || null,
          len: Array.isArray(this.moreLikeThisItems) ? this.moreLikeThisItems.length : 0,
          source: String(this.moreLikeThisSource || ""),
          shown: Number(this._railWindows?.[railKey]?.shown || 0),
          itemType: String(this.params?.itemType || "")
        };
      }
      if (tab === "collection") {
        const railKey = `collection:${kind}`;
        return {
          tab,
          kind,
          ref: this.collectionItems || null,
          len: Array.isArray(this.collectionItems) ? this.collectionItems.length : 0,
          shown: Number(this._railWindows?.[railKey]?.shown || 0),
          itemType: String(this.params?.itemType || "")
        };
      }
      if (tab === "trailer") {
        return {
          tab,
          kind,
          trailersRef: meta?.trailers || null,
          trailersLen: Array.isArray(meta?.trailers) ? meta.trailers.length : 0,
          ytIdsRef: meta?.trailerYtIds || null,
          ytIdsLen: Array.isArray(meta?.trailerYtIds) ? meta.trailerYtIds.length : 0
        };
      }
      if (tab === "ratings") {
        const visibility = String(LayoutPreferences.get().detailImdbRatingsVisibility || "");
        return {
          tab,
          kind,
          ratingsRef: this.seriesRatingsBySeason || null,
          seasonCount: this.seriesRatingsBySeason ? Object.keys(this.seriesRatingsBySeason).length : 0,
          selectedSeason: Number(this.selectedRatingSeason || 0),
          visibility,
          watchedSize: this.watchedEpisodeKeys?.size || 0,
          enrichedSize: this.enrichedWatchedState?.size || 0,
          forceMarkupCheck: visibility !== "" && visibility !== "all"
        };
      }
      return { tab, kind };
    },
    isInsightTabSignatureEqual(a, b) {
      if (!a || !b || a.forceMarkupCheck || b.forceMarkupCheck) {
        return false;
      }
      const keysA = Object.keys(a);
      const keysB = Object.keys(b);
      if (keysA.length !== keysB.length) {
        return false;
      }
      return keysA.every((key) => a[key] === b[key]);
    },
    switchInsightTab(tab, options = {}) {
      const meta = this.meta;
      const isSeries = isSeriesDetailMeta(meta, this.episodes);
      const allowed = isSeries ? ["cast", "ratings", "morelike", "trailer", "collection"] : ["cast", "morelike", "trailer", "collection"];
      const nextTab = allowed.includes(tab) ? tab : "cast";
      const prevTab = isSeries ? String(this.seriesInsightTab || "cast") : String(this.movieInsightTab || "cast");
      if (nextTab === prevTab) {
        return false;
      }

      if (isSeries) {
        this.seriesInsightTab = nextTab;
      } else {
        this.movieInsightTab = nextTab;
      }

      const insightMount = this.container?.querySelector?.("#detailInsightSectionMount") || null;
      const section = insightMount?.querySelector?.(".series-insight-section") || null;
      const tabsBar = section?.querySelector?.(".series-insight-tabs") || null;

      if (!section || !tabsBar || typeof document?.createElement !== "function") {
        if (options.fallbackToSectionUpdate !== false) {
          this.updateRenderedDetailSections(meta);
        }
        return false;
      }

      let cache = this._insightPanelCache;
      if (!cache || cache.token !== this.detailLoadToken || cache.section !== section || cache.isSeries !== isSeries) {
        cache = {
          token: this.detailLoadToken,
          isSeries,
          section,
          activeTab: prevTab,
          panels: new Map()
        };
        this._insightPanelCache = cache;

        const existingWrapper = document.createElement("div");
        existingWrapper.className = "series-insight-panel";
        existingWrapper.dataset.insightTab = prevTab;
        let cursor = tabsBar.nextSibling;
        while (cursor) {
          const nextSibling = cursor.nextSibling;
          existingWrapper.appendChild(cursor);
          cursor = nextSibling;
        }
        section.appendChild(existingWrapper);
        cache.panels.set(prevTab, {
          wrapper: existingWrapper,
          signature: this.getInsightTabDataSignature(prevTab, isSeries, meta),
          markup: null,
          fullMarkup: this._detailInsightMarkup || null,
          scrollLeftByKey: {}
        });
      }

      const prevEntry = cache.panels.get(prevTab) || null;
      if (prevEntry?.wrapper) {
        prevEntry.scrollLeftByKey = {};
        const tracks = Array.from(prevEntry.wrapper.querySelectorAll?.("[data-scroll-key]") || []);
        tracks.forEach((track) => {
          const key = String(track?.dataset?.scrollKey || "");
          if (key) {
            const left = Number(track.scrollLeft || 0);
            prevEntry.scrollLeftByKey[key] = left;
            if (this.restoredTrackScrollLeftByKey && typeof this.restoredTrackScrollLeftByKey === "object") {
              this.restoredTrackScrollLeftByKey[key] = left;
            }
          }
        });
      }

      const tabButtons = Array.from(tabsBar.querySelectorAll?.(".series-insight-tab") || []);
      tabButtons.forEach((btn) => {
        const btnTab = String(btn?.dataset?.tab || "");
        btn.classList?.toggle?.("selected", btnTab === nextTab);
      });
      if (!isSeries) {
        section.classList?.toggle?.("movie-cast-section", nextTab === "cast");
      }

      const nextSignature = this.getInsightTabDataSignature(nextTab, isSeries, meta);
      let nextEntry = cache.panels.get(nextTab) || null;
      const signatureMatches = Boolean(nextEntry && this.isInsightTabSignatureEqual(nextEntry.signature, nextSignature));
      let populatedNewPanel = false;

      if (!signatureMatches) {
        const nextMarkup = this.renderInsightTabPanelMarkup(nextTab, isSeries, meta);
        if (nextEntry && nextEntry.markup === nextMarkup) {
          nextEntry.signature = nextSignature;
        } else {
          const wrapper = nextEntry?.wrapper || document.createElement("div");
          wrapper.className = "series-insight-panel";
          wrapper.dataset.insightTab = nextTab;
          wrapper.innerHTML = nextMarkup;
          const panelFocusables = Array.from(wrapper.querySelectorAll?.(".focusable") || []);
          panelFocusables.forEach((node) => {
            if (node && typeof node === "object" && node.tabIndex !== 0) {
              node.tabIndex = 0;
            }
          });
          nextEntry = {
            wrapper,
            signature: nextSignature,
            markup: nextMarkup,
            fullMarkup: null,
            scrollLeftByKey: nextEntry?.scrollLeftByKey || {}
          };
          cache.panels.set(nextTab, nextEntry);
          populatedNewPanel = true;
          if (nextTab === "ratings") {
            this._ratingSeasonCache = null;
          }
        }
      }

      if (prevEntry?.wrapper && prevEntry.wrapper !== nextEntry.wrapper && prevEntry.wrapper.parentNode === section) {
        section.removeChild(prevEntry.wrapper);
      }
      if (nextEntry.wrapper.parentNode !== section) {
        section.appendChild(nextEntry.wrapper);
      }

      const savedScroll = nextEntry.scrollLeftByKey || {};
      if (Object.keys(savedScroll).length) {
        const nextTracks = Array.from(nextEntry.wrapper.querySelectorAll?.("[data-scroll-key]") || []);
        nextTracks.forEach((track) => {
          const key = String(track?.dataset?.scrollKey || "");
          if (key && Object.prototype.hasOwnProperty.call(savedScroll, key)) {
            track.scrollLeft = Number(savedScroll[key] || 0);
          }
        });
      }

      cache.activeTab = nextTab;
      this._detailFocusListCache = null;

      if (nextEntry.fullMarkup == null) {
        const fullMarkup = isSeries
          ? typeof this.renderSeriesInsightSection === "function"
            ? this.renderSeriesInsightSection()
            : null
          : typeof this.renderMovieInsightSection === "function"
            ? this.renderMovieInsightSection(meta)
            : null;
        nextEntry.fullMarkup = fullMarkup;
      }
      if (nextEntry.fullMarkup != null) {
        this._detailInsightMarkup = nextEntry.fullMarkup;
      }

      if (populatedNewPanel && (nextTab === "morelike" || nextTab === "collection")) {
        void this.refreshPreviewWatchedBadges?.();
      }

      return true;
    },
    switchRatingSeason(season, options = {}) {
      const nextSeason = Number(season || 0);
      const prevSeason = Number(this.selectedRatingSeason || 0);
      if (!(nextSeason > 0) || nextSeason === prevSeason) {
        return false;
      }
      this.selectedRatingSeason = nextSeason;

      const insightMount = this.container?.querySelector?.("#detailInsightSectionMount") || null;
      const section = insightMount?.querySelector?.(".series-insight-section") || null;
      const seasonsBar = section?.querySelector?.(".series-rating-seasons") || null;
      const summaryNode = section?.querySelector?.(".series-rating-summary") || null;
      const gridNode = section?.querySelector?.(".series-episode-ratings-grid") || null;

      if (!section || !seasonsBar || !summaryNode || !gridNode || !gridNode.parentNode || typeof document?.createElement !== "function") {
        if (options.fallbackToSectionUpdate !== false) {
          this.updateRenderedDetailSections(this.meta, { selector: `.series-rating-season[data-season="${nextSeason}"]` });
        }
        return false;
      }

      const seasonButtons = Array.from(seasonsBar.querySelectorAll?.(".series-rating-season") || []);
      seasonButtons.forEach((btn) => {
        btn.classList?.toggle?.("selected", Number(btn?.dataset?.season || 0) === nextSeason);
      });

      const visibility = String(LayoutPreferences.get().detailImdbRatingsVisibility || "");
      const allowGridCache = visibility === "" || visibility === "all";
      const ratingsRef = this.seriesRatingsBySeason || null;
      let ratingCache = this._ratingSeasonCache;
      if (
        !allowGridCache ||
        !ratingCache ||
        ratingCache.token !== this.detailLoadToken ||
        ratingCache.section !== section ||
        ratingCache.ratingsRef !== ratingsRef ||
        ratingCache.visibility !== visibility
      ) {
        ratingCache = {
          token: this.detailLoadToken,
          section,
          ratingsRef,
          visibility,
          grids: new Map()
        };
        this._ratingSeasonCache = allowGridCache ? ratingCache : null;
      }

      if (allowGridCache && prevSeason > 0 && !ratingCache.grids.has(prevSeason)) {
        ratingCache.grids.set(prevSeason, {
          summaryText: summaryNode.textContent || "",
          gridEl: gridNode,
          fullMarkup: this._detailInsightMarkup || null
        });
      }

      const cachedSeason = allowGridCache ? ratingCache.grids.get(nextSeason) || null : null;
      let fullMarkup = null;
      if (cachedSeason?.gridEl) {
        summaryNode.textContent = cachedSeason.summaryText;
        if (cachedSeason.gridEl !== gridNode) {
          gridNode.parentNode.replaceChild(cachedSeason.gridEl, gridNode);
        }
        fullMarkup = cachedSeason.fullMarkup ?? null;
      } else {
        const temp = document.createElement("div");
        temp.innerHTML = this.renderSeriesRatingsPanel();
        const nextSummary = temp.querySelector?.(".series-rating-summary") || null;
        const nextGrid = temp.querySelector?.(".series-episode-ratings-grid") || null;
        if (!nextSummary || !nextGrid) {
          if (options.fallbackToSectionUpdate !== false) {
            this.updateRenderedDetailSections(this.meta, { selector: `.series-rating-season[data-season="${nextSeason}"]` });
          }
          return false;
        }
        const gridFocusables = Array.from(nextGrid.querySelectorAll?.(".focusable") || []);
        gridFocusables.forEach((node) => {
          if (node && typeof node === "object" && node.tabIndex !== 0) {
            node.tabIndex = 0;
          }
        });
        summaryNode.textContent = nextSummary.textContent || "";
        gridNode.parentNode.replaceChild(nextGrid, gridNode);
        fullMarkup = typeof this.renderSeriesInsightSection === "function" ? this.renderSeriesInsightSection() : null;
        if (allowGridCache) {
          ratingCache.grids.set(nextSeason, {
            summaryText: summaryNode.textContent,
            gridEl: nextGrid,
            fullMarkup
          });
        }
      }

      this._detailFocusListCache = null;

      if (fullMarkup == null && typeof this.renderSeriesInsightSection === "function") {
        fullMarkup = this.renderSeriesInsightSection();
        if (cachedSeason) {
          cachedSeason.fullMarkup = fullMarkup;
        }
      }
      if (fullMarkup != null) {
        this._detailInsightMarkup = fullMarkup;
      }
      const ratingsEntry = this._insightPanelCache?.panels?.get?.("ratings") || null;
      if (ratingsEntry) {
        ratingsEntry.signature = this.getInsightTabDataSignature("ratings", true, this.meta);
        ratingsEntry.markup = null;
        ratingsEntry.fullMarkup = fullMarkup;
      }

      return true;
    }
  };
}
