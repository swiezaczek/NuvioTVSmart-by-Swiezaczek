/* eslint-disable no-unused-vars */
import * as internals from "./folderDetailScreen.js";
import { registerHomeDomNodes } from "../home/homeDomUpdate.js";

export function createFolderDetailScreenMethods04() {
  const {
    Router,
    ScreenUtils,
    LayoutPreferences,
    TmdbService,
    TmdbSettingsStore,
    TmdbMetadataService,
    HomeScreen,
    createPosterCardMarkup,
    firstNonEmpty,
    hasTmdbItemId,
    buildEnrichedTmdbItem,
    fetchSourceItems
  } = internals;

  return {
    async loadMoreFollowLayoutRow(rowKey, track) {
      const rowIndex = (this.rows || []).findIndex((row) => String(row?.homeCatalogKey || "") === String(rowKey || ""));
      const rowData = rowIndex >= 0 ? this.rows[rowIndex] : null;
      const tabIndex = Number(rowData?.folderTabIndex ?? -1);
      const tab = this.tabs?.[tabIndex] || null;
      if (!rowData || !tab || tab.isAllTab || this._trackPaginationInFlight?.has(rowKey) || this._trackPaginationFailed?.has(rowKey)) {
        return;
      }
      const chunkSize = Math.max(1, Number(HomeScreen.getRowItemLimit?.call(this) || 15));
      const appendItemsToTrack = (itemsToAppend = [], startIndex = 0, targetRowIndex = rowIndex, targetRowData = rowData) => {
        if (!itemsToAppend.length || !track?.isConnected) {
          return false;
        }
        const resolvedRowIndex = targetRowIndex >= 0 ? targetRowIndex : Math.max(0, rowIndex);
        const modernLandscapePostersEnabled = Boolean(this.layoutPrefs?.modernLandscapePostersEnabled);
        const posterSettings = LayoutPreferences?.get?.();
        const newMarkup = itemsToAppend
          .map((item, index) =>
            createPosterCardMarkup(
              item,
              resolvedRowIndex,
              startIndex + index,
              targetRowData.type || "movie",
              targetRowData,
              false,
              "modern",
              false,
              modernLandscapePostersEnabled,
              true,
              this.watchedTitleIds,
              posterSettings
            )
          )
          .join("");
        if (!newMarkup) {
          return false;
        }
        const fragment = document.createRange().createContextualFragment(newMarkup);
        const appendedCards = Array.from(fragment.querySelectorAll(".home-content-card.focusable"));
        if (typeof registerHomeDomNodes === "function") {
          registerHomeDomNodes(appendedCards);
        }
        const navigationRowIndex = (this.navModel?.rows || []).findIndex((rowNodes) => rowNodes[0]?.closest?.(".home-track") === track);
        const navStartCol =
          navigationRowIndex >= 0 && Array.isArray(this.navModel?.rows?.[navigationRowIndex])
            ? this.navModel.rows[navigationRowIndex].length
            : startIndex;
        appendedCards.forEach((card, index) => {
          card.dataset.navZone = "main";
          card.dataset.navRow = String(Math.max(0, navigationRowIndex));
          card.dataset.navCol = String(navStartCol + index);
          card.dataset.navRowKey = String(rowKey || "");
        });
        track.appendChild(fragment);
        if (navigationRowIndex >= 0 && this.navModel?.rows?.[navigationRowIndex]) {
          this.navModel.rows[navigationRowIndex].push(...appendedCards);
          this.navModel.rowNodesByRowKey?.set?.(rowKey, this.navModel.rows[navigationRowIndex]);
        } else {
          HomeScreen.invalidateNavigationModel?.call(this);
          HomeScreen.buildNavigationModel.call(this);
        }
        HomeScreen.scheduleHomeLazyImageHydration?.call(this, null, { refreshIndex: true });
        return true;
      };

      const existing = Array.isArray(rowData?.result?.data?.items) ? rowData.result.data.items : Array.isArray(tab.items) ? tab.items : [];
      const totalVisible =
        typeof track?.querySelectorAll === "function"
          ? track.querySelectorAll(".home-content-card:not(.home-poster-card-loading)").length
          : existing.length;
      if (totalVisible < existing.length) {
        this._trackPaginationInFlight = this._trackPaginationInFlight || new Set();
        this._trackPaginationInFlight.add(rowKey);
        try {
          appendItemsToTrack(existing.slice(totalVisible, totalVisible + chunkSize), totalVisible);
        } finally {
          this._trackPaginationInFlight.delete(rowKey);
        }
        return;
      }

      if (tab.loading || !tab.hasMore || tab.error || rowData?.result?.status === "error") {
        return;
      }
      this._trackPaginationInFlight = this._trackPaginationInFlight || new Set();
      this._trackPaginationInFlight.add(rowKey);
      const token = this.folderLoadToken;
      this.tabs[tabIndex] = { ...tab, loading: true, error: "" };
      try {
        const nextPage = Math.max(1, Number(tab.page || 1) + 1);
        const result = await fetchSourceItems(tab.source, nextPage, Number(tab.nextSkip || 0));
        if (token !== this.folderLoadToken || Router.getCurrent() !== "folderDetail") {
          return;
        }
        const seen = new Set(existing.map((item) => `${item.type}:${item.id}`));
        const incoming = (result.items || []).filter((item) => {
          const key = `${item.type}:${item.id}`;
          if (!item.id || seen.has(key)) {
            return false;
          }
          seen.add(key);
          return true;
        });
        const merged = [...existing, ...incoming];
        const hasMore = Boolean(result.hasMore && incoming.length);
        this.tabs[tabIndex] = {
          ...this.tabs[tabIndex],
          items: merged,
          hasMore,
          supportsSkip: result.supportsSkip !== false,
          skipStep: Number(result.skipStep || tab.skipStep || 100),
          page: Number(result.page || nextPage),
          nextSkip: Number.isFinite(Number(result.nextSkip)) ? Math.max(0, Math.trunc(Number(result.nextSkip))) : Number(tab.nextSkip || 0),
          loading: false,
          error: ""
        };
        this._trackPaginationFailed?.delete?.(rowKey);
        if (!this.useHomeFollowLayout) {
          this.rebuildAllTab();
        }
        const liveRowIndex = (this.rows || []).findIndex((row) => String(row?.homeCatalogKey || "") === String(rowKey || ""));
        const liveRowData = liveRowIndex >= 0 ? this.rows[liveRowIndex] : rowData;
        const resolvedNextSkip = Number.isFinite(Number(result.nextSkip))
          ? Math.max(0, Math.trunc(Number(result.nextSkip)))
          : Number(tab.nextSkip || 0);
        const syncRowPayload = (targetRow) => {
          if (!targetRow?.result?.data) {
            return;
          }
          targetRow.result.data.items = merged;
          targetRow.result.data.hasMore = hasMore;
          targetRow.result.data.supportsSkip = result.supportsSkip !== false;
          targetRow.result.data.skipStep = Number(result.skipStep || tab.skipStep || 100);
          targetRow.result.data.currentPage = Number(result.page || nextPage);
          targetRow.result.data.nextSkip = resolvedNextSkip;
        };
        syncRowPayload(rowData);
        if (liveRowData && liveRowData !== rowData) {
          syncRowPayload(liveRowData);
        }
        if (incoming.length && track?.isConnected) {
          const liveTotalVisible =
            typeof track.querySelectorAll === "function"
              ? track.querySelectorAll(".home-content-card:not(.home-poster-card-loading)").length
              : existing.length;
          if (liveTotalVisible < merged.length) {
            appendItemsToTrack(merged.slice(liveTotalVisible, liveTotalVisible + chunkSize), liveTotalVisible, liveRowIndex, liveRowData);
          }
          this.heroCandidates = [this.heroItem, ...(this.rows || []).flatMap((row) => row?.result?.data?.items || [])].filter(
            (item) => item?.id
          );
        }
      } catch (error) {
        if (token !== this.folderLoadToken || Router.getCurrent() !== "folderDetail") {
          return;
        }
        this._trackPaginationFailed = this._trackPaginationFailed || new Set();
        this._trackPaginationFailed.add(rowKey);
        this.tabs[tabIndex] = {
          ...this.tabs[tabIndex],
          loading: false,
          error: String(error?.message || "Could not load source")
        };
        if (rowData?.result) {
          rowData.result.status = "error";
        }
        console.warn("Folder track pagination failed", rowKey, error);
      } finally {
        this._trackPaginationInFlight?.delete(rowKey);
      }
    },
    mergeHeroIntoFolderTabs(itemId, mergedHero) {
      const mergeItems = (items = []) =>
        (Array.isArray(items) ? items : []).map((item) => {
          return String(item?.id || "") === String(itemId || "") ? { ...item, ...mergedHero } : item;
        });
      this.tabs = (this.tabs || []).map((tab) => ({
        ...tab,
        items: mergeItems(tab.items)
      }));
      this.sourceTabs = (this.sourceTabs || []).map((tab) => ({
        ...tab,
        items: mergeItems(tab.items)
      }));
    },
    async enrichCurrentHeroAsync(hero, focusToken = Number(this.heroFocusToken || 0), options = {}) {
      if (!this.useHomeFollowLayout) {
        return;
      }
      if (!hero || !hero.id || hero.heroSource === "continueWatching" || hero.heroSource === "collection" || hero.heroMetaEnriched) {
        return;
      }
      if (!hasTmdbItemId(hero)) {
        return HomeScreen.enrichCurrentHeroAsync.call(this, hero, focusToken, {
          ...options,
          routeName: "folderDetail"
        });
      }

      const itemId = String(hero.id || "");
      const itemType = String(hero.type || hero.apiType || "movie");
      const deferCommit = Boolean(options?.deferCommit);
      const token = (this.heroEnrichmentToken = Number(this.heroEnrichmentToken || 0) + 1);
      const matchesHero = (candidate) => {
        return String(candidate?.id || "") === itemId && String(candidate?.type || candidate?.apiType || "movie") === itemType;
      };
      const canCommitHero = () => {
        if (Number(this.heroEnrichmentToken) !== token || Number(this.heroFocusToken || 0) !== Number(focusToken || 0)) {
          return false;
        }
        if (!deferCommit) {
          return matchesHero(this.heroItem);
        }
        return Router.getCurrent() === "folderDetail" && matchesHero(this.getNodeHeroSource(this.getCurrentFocusedNode()));
      };
      const commitHero = (resolvedHero, { merge = false } = {}) => {
        if (!canCommitHero()) {
          return false;
        }
        this.heroItem = resolvedHero;
        if (merge) {
          HomeScreen.mergeHeroIntoCatalogState.call(this, itemId, resolvedHero);
          this.mergeHeroIntoFolderTabs(itemId, resolvedHero);
        }
        HomeScreen.applyHeroToDom.call(this);
        return true;
      };
      try {
        const settings = TmdbSettingsStore.get();
        const tmdbId = await TmdbService.ensureTmdbId(firstNonEmpty(hero.tmdbId, hero.id), itemType);
        if (!tmdbId) {
          commitHero({
            ...(deferCommit ? hero : this.heroItem),
            heroMetaEnriched: true,
            heroMetaEnriching: false
          });
          return;
        }
        const enriched = await TmdbMetadataService.fetchEnrichment({
          tmdbId,
          contentType: itemType,
          language: settings.language,
          includeCredits: false
        });
        if (!canCommitHero()) {
          return;
        }
        const sourceHero = deferCommit ? hero : this.heroItem;
        const mergedHero = enriched
          ? {
              ...sourceHero,
              ...buildEnrichedTmdbItem(sourceHero, enriched, settings),
              heroMetaEnriched: true,
              heroMetaEnriching: false
            }
          : { ...sourceHero, heroMetaEnriched: true, heroMetaEnriching: false };
        commitHero(mergedHero, { merge: true });
      } catch (_error) {
        commitHero({
          ...(deferCommit ? hero : this.heroItem),
          heroMetaEnriched: true,
          heroMetaEnriching: false
        });
      }
    }
  };
}
