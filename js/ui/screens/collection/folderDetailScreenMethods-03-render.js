import { posterLabelsEnabledForLayout } from "../../../data/local/layoutPreferences.js";
import { customPosterForItem, posterFallbackAttributes } from "../../../core/poster/customPoster.js";
import { hasMountedHomeDom, updateHomeDom } from "../home/homeDomUpdate.js";
import { shouldDeferHomeRowImages } from "../home/homeScreenHelpers-14-get-home-grid-column-count.js";
import { MODERN_HOME_CONSTANTS } from "../home/modernHomeLayout.js";
/* eslint-disable no-unused-vars */
import * as internals from "./folderDetailScreen.js";

export function createFolderDetailScreenMethods03() {
  const {
    Router,
    ScreenUtils,
    getTvRuntimePerformanceProfile,
    HomeScreen,
    buildModernHomeSizingStyle,
    buildModernHeroPresentation,
    createPosterCardMarkup,
    createSeeAllCardMarkup,
    escapeAttribute,
    escapeHtml,
    formatCatalogRowTitle,
    renderContinueWatchingSection,
    renderModernHomeLayout,
    isTitleItemWatched,
    renderTitleStatusBadge,
    renderTitleWatchedBadge,
    renderLoadingIndicator,
    escapeFolderHtml,
    folderPosterLoadingMode,
    buildHeroDisplay,
    buildFolderHeroSeed,
    sourceType,
    buildFolderSourceRows,
    I18n
  } = internals;

  return {
    render() {
      this.cancelScheduledRender();
      this.invalidateNavRowCache?.();
      if (this.useHomeFollowLayout) {
        this.renderFollowLayout();
        return;
      }
      const enterClass = ScreenUtils.routeEnterClass(this, this.folderRouteEnterPending, " nuvio-route-slide-enter");
      this.folderRouteEnterPending = false;
      const sourceRows = this.viewMode === "TABBED_GRID" ? this.sourceTabs || [] : this.tabs.filter((tab) => !tab.isAllTab);
      const heroDisplay = buildHeroDisplay(this.heroItem) || buildHeroDisplay(buildFolderHeroSeed(this.folder));
      const selectedTab = this.getSelectedTab();
      const items = (selectedTab?.items || []).map((item) => customPosterForItem(item, "collections"));
      const cards = items.length
        ? items
            .map(
              (item, index) => `
              <article class="seeall-card focusable"
                       data-action="openDetail"
                       data-item-id="${escapeHtml(item.id || "")}"
                       data-item-type="${escapeHtml(item.type || item.catalogType || "movie")}"
                       data-item-title="${escapeHtml(item.name || "Untitled")}"
                       data-poster-src="${escapeHtml(item.poster || "")}"
                       data-backdrop-src="${escapeHtml(item.background || item.poster || "")}"
                       data-addon-base-url="${escapeHtml(item.addonBaseUrl || selectedTab?.source?.addonBaseUrl || "")}"
                       data-addon-id="${escapeHtml(item.addonId || selectedTab?.source?.addonId || "")}"
                       data-addon-name="${escapeHtml(item.addonName || selectedTab?.source?.addonName || "")}"
                       data-catalog-type="${escapeHtml(item.catalogType || sourceType(selectedTab?.source || {}) || "")}"
                       data-focus-key="item:${escapeHtml(item.id || index)}"
                       data-item-index="${index}">
                <div class="seeall-card-poster-wrap">
                  ${
                    item.poster
                      ? `<img class="seeall-card-poster-image" ${posterFallbackAttributes(item)} src="${escapeHtml(item.poster)}" alt="" loading="${folderPosterLoadingMode()}" decoding="async" />`
                      : `<div class="seeall-card-poster placeholder"></div>`
                  }
                  ${
                    typeof renderTitleStatusBadge === "function"
                      ? renderTitleStatusBadge(item, this.watchedTitleIds)
                      : isTitleItemWatched(item, this.watchedTitleIds)
                        ? renderTitleWatchedBadge()
                        : ""
                  }
                </div>
                ${
                  posterLabelsEnabledForLayout(this.layoutPrefs, this.layoutPrefs?.homeLayout)
                    ? `
                  <div class="seeall-card-title">${escapeHtml(item.name || "Untitled")}</div>
                  <div class="seeall-card-year">${escapeHtml(item.releaseInfo || "")}</div>
                `
                    : ""
                }
              </article>
            `
            )
            .join("")
        : `<div class="seeall-empty">${escapeFolderHtml(selectedTab?.error || "No items available.")}</div>`;

      const rowsMarkup = sourceRows
        .map((tab, index) => {
          const resolvedSourceType = sourceType(tab.source || {});
          const mediaTypeLabel = resolvedSourceType === "series" ? "Series" : resolvedSourceType === "tv" ? "TV" : "Movie";
          const rowTitle = tab.label !== mediaTypeLabel ? `${tab.label} - ${mediaTypeLabel}` : tab.label;
          const rowCards = (tab.items || [])
            .map((item) => customPosterForItem(item, "collections"))
            .map(
              (item, itemIndex) => `
            <article class="seeall-card focusable"
                     data-action="openDetail"
                     data-item-id="${escapeHtml(item.id || "")}"
                     data-item-type="${escapeHtml(item.type || item.catalogType || "movie")}"
                     data-item-title="${escapeHtml(item.name || "Untitled")}"
                     data-poster-src="${escapeHtml(item.poster || "")}"
                     data-backdrop-src="${escapeHtml(item.background || item.poster || "")}"
                     data-logo-src="${escapeHtml(item.logo || "")}"
                     data-addon-base-url="${escapeHtml(item.addonBaseUrl || tab.source?.addonBaseUrl || "")}"
                     data-addon-id="${escapeHtml(item.addonId || tab.source?.addonId || "")}"
                     data-addon-name="${escapeHtml(item.addonName || tab.source?.addonName || "")}"
                     data-catalog-type="${escapeHtml(item.catalogType || sourceType(tab.source || {}) || "")}"
                     data-release-info="${escapeHtml(item.releaseInfo || "")}"
                     data-description="${escapeHtml(item.description || "")}"
                     data-focus-key="row:${index}:item:${escapeHtml(item.id || itemIndex)}"
                     data-item-index="${itemIndex}">
              <div class="seeall-card-poster-wrap">
                ${
                  item.poster
                    ? `<img class="seeall-card-poster-image" ${posterFallbackAttributes(item)} src="${escapeHtml(item.poster)}" alt="" loading="${folderPosterLoadingMode()}" decoding="async" />`
                    : `<div class="seeall-card-poster placeholder"></div>`
                }
                ${
                  typeof renderTitleStatusBadge === "function"
                    ? renderTitleStatusBadge(item, this.watchedTitleIds)
                    : isTitleItemWatched(item, this.watchedTitleIds)
                      ? renderTitleWatchedBadge()
                      : ""
                }
              </div>
              ${
                posterLabelsEnabledForLayout(this.layoutPrefs, this.layoutPrefs?.homeLayout)
                  ? `
                <div class="seeall-card-title">${escapeHtml(item.name || "Untitled")}</div>
                <div class="seeall-card-year">${escapeHtml(item.releaseInfo || "")}</div>
              `
                  : ""
              }
            </article>
          `
            )
            .join("");
          const loading = tab.loading
            ? `
              <div class="seeall-loading folder-row-loading">
                ${renderLoadingIndicator()}
                <span>${escapeHtml(I18n.t("common.loading", {}, { fallback: "Loading..." }))}</span>
              </div>
            `
            : "";
          const error = tab.error && !tab.loading ? `<div class="seeall-empty">${escapeHtml(tab.error)}</div>` : "";
          return `
            <section class="folder-detail-row">
              <h2 class="folder-detail-row-title">${escapeHtml(rowTitle)}</h2>
              <div class="folder-row-track" data-row-key="${escapeHtml(tab.key)}">
                ${rowCards}
              </div>
              ${error}
              ${loading}
            </section>
          `;
        })
        .join("");

      this.container.innerHTML =
        this.viewMode === "TABBED_GRID"
          ? `
              <div class="seeall-shell folder-detail-shell${enterClass}">
              <header class="seeall-header folder-detail-header">
                <div class="folder-detail-eyebrow">${escapeHtml(this.collection?.title || "Collection")}</div>
                <h2 class="seeall-title">${escapeHtml(this.folder?.title || "Folder")}</h2>
                ${
                  this.tabs.length > 1
                    ? `
                  <div class="folder-detail-tabs">
                    ${this.tabs
                      .map(
                        (tab, index) => `
                      <button type="button"
                              class="folder-detail-tab focusable${index === this.selectedTabIndex ? " is-selected" : ""}"
                              data-action="selectTab"
                              data-tab-index="${index}"
                              data-focus-key="tab:${index}">${escapeHtml(tab.label || "Tab")}</button>
                    `
                      )
                      .join("")}
                  </div>
                `
                    : ""
                }
              </header>
              <section class="seeall-grid">
                ${cards}
              </section>
              ${
                selectedTab?.loading
                  ? `
                <div class="seeall-loading">
                  ${renderLoadingIndicator()}
                  <span>${escapeHtml(I18n.t("common.loading", {}, { fallback: "Loading..." }))}</span>
                </div>
              `
                  : ""
              }
            </div>
          `
          : `
            <div class="seeall-shell folder-detail-shell folder-detail-follow-layout">
              <section class="folder-follow-hero">
                <div class="folder-follow-hero-media">
                  <img class="folder-follow-hero-backdrop" src="${escapeHtml(heroDisplay?.backdrop || "")}" alt="" />
                </div>
                <div class="folder-follow-hero-copy">
                  <img class="folder-follow-hero-logo" src="${escapeHtml(heroDisplay?.logo || "")}" alt=""${heroDisplay?.logo ? "" : ' hidden="hidden"'} />
                  <h1 class="folder-follow-hero-title${heroDisplay?.logo ? " is-hidden" : ""}">${escapeHtml(heroDisplay?.title || this.folder?.title || "")}</h1>
                  <div class="folder-follow-hero-meta">${escapeHtml((heroDisplay?.meta || []).join("  •  "))}</div>
                  <p class="folder-follow-hero-description">${escapeHtml(heroDisplay?.description || " ")}</p>
                </div>
              </section>
              <section class="folder-detail-rows">
                ${rowsMarkup}
              </section>
            </div>
          `;

      ScreenUtils.indexFocusables(this.container);
      if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !this._folderResizeHandler) {
        this._folderResizeHandler = () => {
          this.invalidateNavRowCache?.();
        };
        window.addEventListener("resize", this._folderResizeHandler, { passive: true });
      }
      this.buildNavigationModel();
      this.restoreFocus();
      if (this.viewMode !== "TABBED_GRID") {
        this.applyHeroToDom();
      }
    },
    renderFollowLayout() {
      this.renderedLayoutMode = "modern";
      const canUseHomeDomUpdate = Boolean(this.container?.ownerDocument?.createElement);
      const canUpdateInPlace = Boolean(
        canUseHomeDomUpdate && hasMountedHomeDom(this.container) && this.container?.querySelector?.(".folder-detail-home-shell")
      );
      const liveFocusedNode = canUpdateInPlace ? this.container?.querySelector?.(".home-main .focusable.focused") || null : null;
      // Catalog sources resolve independently. Preserve the live TV-navigation state
      // before replacing the layout so an arriving row cannot send focus to the top.
      const liveFocusState = HomeScreen.captureCurrentContentFocusState.call(this);
      const effectiveFocusState = liveFocusState || this.restoredFollowLayoutFocusState || null;
      const enterClass = ScreenUtils.routeEnterClass(this, this.folderRouteEnterPending, " nuvio-route-slide-enter");
      this.folderRouteEnterPending = false;
      this.rows = buildFolderSourceRows(this.tabs || []);
      const modernLandscapePostersEnabled = Boolean(this.layoutPrefs?.modernLandscapePostersEnabled);
      const rowItems = this.rows.flatMap((row) => row?.result?.data?.items || []);
      this.heroCandidates = [this.heroItem, ...rowItems].filter((item) => item?.id);
      const heroItem = this.heroItem || this.heroCandidates[0] || null;
      const rowItemLimit = Math.max(1, Number(HomeScreen.getRowItemLimit?.call(this) || 15));
      const isTvRuntime = Boolean(getTvRuntimePerformanceProfile?.()?.isTvRuntime);
      const shouldDeferRowImages = (rowIndex, rowKey, focusedRowKey) =>
        isTvRuntime || shouldDeferHomeRowImages(rowIndex, rowKey, focusedRowKey);
      let mountedRowItemCounts = null;
      if (canUpdateInPlace && this.navModel?.rowNodesByRowKey?.size) {
        mountedRowItemCounts = new Map();
        this.navModel.rowNodesByRowKey.forEach((nodes, key) => {
          if (Array.isArray(nodes) && nodes.length) {
            mountedRowItemCounts.set(key, nodes.length);
          }
        });
      }
      const payload = renderModernHomeLayout({
        rows: this.rows,
        heroItem,
        heroCandidates: this.heroCandidates,
        continueWatchingItems: [],
        continueWatchingLoading: false,
        continueWatchingLoadingCount: 0,
        rowItemLimit,
        showHeroSection: Boolean(heroItem),
        showPosterLabels: false,
        showCatalogTypeSuffix: this.layoutPrefs?.catalogTypeSuffixEnabled !== false,
        preferLandscapePosters: modernLandscapePostersEnabled,
        focusedRowKey: effectiveFocusState?.rowKey || "",
        focusedItemIndex: Number.isFinite(effectiveFocusState?.itemIndex) ? effectiveFocusState.itemIndex : -1,
        expandFocusedPoster: false,
        buildModernHeroPresentation,
        renderContinueWatchingSection,
        createPosterCardMarkup,
        createSeeAllCardMarkup,
        formatCatalogRowTitle,
        shouldDeferRowImages,
        watchedTitleIds: this.watchedTitleIds,
        rowMarkupCache: (this.rowMarkupCache = this.rowMarkupCache || new WeakMap()),
        mountedRowMarkups: canUpdateInPlace ? this.renderedRowMarkups : null,
        mountedRowItemCounts,
        escapeHtml,
        escapeAttribute
      });
      this.catalogSeeAllMap = payload.catalogSeeAllMap;
      const sizingStyle = buildModernHomeSizingStyle(this.layoutPrefs);
      const fullScreenBackdropClass = this.layoutPrefs?.modernHeroFullScreenBackdropEnabled ? " home-modern-fullscreen-backdrop" : "";
      const shellOpen = `
          <div class="home-shell home-screen-shell home-layout-modern${modernLandscapePostersEnabled ? " home-modern-landscape-posters" : ""}${fullScreenBackdropClass} folder-detail-home-shell" style="${escapeAttribute(sizingStyle)}">
            <main class="home-main home-screen-main">
              <div class="home-route-content${enterClass}">
                `;
      const shellClose = `
              </div>
            </main>
          </div>
        `;
      const nextMarkup = `${shellOpen}${payload.markup}${shellClose}`;
      const domMarkup = `${shellOpen}${payload.domMarkup || payload.markup}${shellClose}`;
      const markupUnchanged = Boolean(canUpdateInPlace && this.renderedMarkup === nextMarkup);

      let updatedInPlace = markupUnchanged;
      if (!markupUnchanged) {
        if (!canUpdateInPlace) {
          HomeScreen.cancelModernCameraFollow.call(this, { stopAnimations: true });
          HomeScreen.teardownModernTrackScrollPagination.call(this);
          HomeScreen.cancelFocusedPosterFlow.call(this);
          this.expandedPosterNode = null;
          this.hydratedHomeLazyRows = null;
          this.homeLazyImageEntriesByRow = null;
          this.homeLazyImageEntriesIndexRef = null;
        }
        if (canUseHomeDomUpdate) {
          updatedInPlace = updateHomeDom(this.container, domMarkup, {
            incremental: canUpdateInPlace,
            focusedNode: liveFocusedNode
          });
        } else {
          this.container.innerHTML = nextMarkup;
          updatedInPlace = false;
        }
        this.renderedMarkup = nextMarkup;
        this.renderedRowMarkups = payload.rowMarkups || null;
      }

      const focusSurvived = Boolean(
        updatedInPlace &&
        liveFocusedNode?.isConnected &&
        this.container.contains(liveFocusedNode) &&
        liveFocusedNode.classList.contains("focused")
      );
      if (updatedInPlace && !focusSurvived && !this.homeHoldFocusLocked) {
        HomeScreen.cancelModernCameraFollow.call(this, { stopAnimations: true });
        HomeScreen.cancelFocusedPosterFlow.call(this);
        this.expandedPosterNode = null;
      }
      if (!markupUnchanged) {
        ScreenUtils.indexFocusables(this.container);
        HomeScreen.buildNavigationModel.call(this);
        HomeScreen.bindHomeViewportEvents.call(this);
      }
      if (modernLandscapePostersEnabled) {
        HomeScreen.applyCachedModernLandscapePosterMetrics.call(
          this,
          this.container.querySelector(".home-screen-shell.home-modern-landscape-posters")
        );
      } else {
        HomeScreen.applyCachedModernPortraitPosterMetrics.call(
          this,
          this.container.querySelector(".home-screen-shell.home-layout-modern:not(.home-modern-landscape-posters)")
        );
      }
      if (!focusSurvived) {
        const restoredLiveFocus = liveFocusState && HomeScreen.restoreModernFocusState.call(this, liveFocusState);
        if (!restoredLiveFocus) {
          this.restoreFocus();
        }
      }
      if (!markupUnchanged) {
        this.setupModernTrackScrollPagination();
        HomeScreen.scheduleHomeLazyImageHydration?.call(this, focusSurvived ? liveFocusedNode : null, {
          refreshIndex: true
        });
      }
      HomeScreen.applyHeroToDom.call(this);
      HomeScreen.ensureHomeTruncationObservers.call(this);
      HomeScreen.scheduleHomeTruncationUpdate.call(this);
    },
    setupModernTrackScrollPagination() {
      HomeScreen.teardownModernTrackScrollPagination.call(this);
      if (!this.useHomeFollowLayout || !this.container) {
        return;
      }
      const tracks = Array.from(this.container.querySelectorAll(".home-modern-row .home-track"));
      this._trackScrollHandlers = this._trackScrollHandlers || new Map();
      Array.from(this._trackScrollHandlers.entries()).forEach(([existingTrack, existingHandler]) => {
        if (!existingTrack?.isConnected) {
          existingTrack?.removeEventListener?.("scroll", existingHandler);
          existingHandler?.cancelPending?.();
          this._trackScrollHandlers.delete(existingTrack);
        }
      });
      const idleDelayMs = Math.max(0, Number(MODERN_HOME_CONSTANTS?.trackPaginationIdleMs || 160));
      const prefetchDelayMs = Math.max(0, Number(MODERN_HOME_CONSTANTS?.trackPaginationPrefetchDelayMs || 40));
      const prefetchDwellConstrainedMs = Math.max(
        prefetchDelayMs,
        Number(MODERN_HOME_CONSTANTS?.trackPaginationPrefetchDwellConstrainedMs || 400)
      );
      const loadAheadItems = Math.max(1, Number(MODERN_HOME_CONSTANTS?.trackPaginationLoadAheadItems || 4));
      tracks.forEach((track) => {
        const rowKey = String(track.dataset.trackRowKey || "");
        if (!rowKey || this._trackScrollHandlers.has(track)) {
          return;
        }
        let cachedRowsRef = this.rows;
        let cachedRowData = (this.rows || []).find((row) => String(row?.homeCatalogKey || "") === rowKey) || null;
        let cachedTabIndex = Number(cachedRowData?.folderTabIndex ?? -1);
        let measuredTrackWidth = 0;
        let cachedCardWidth = 230;
        let visibleCardCount = 1;
        let scrollTimer = 0;
        let prefetchTimer = 0;
        let pendingPrefetchContext = null;

        const resolveRowMeta = () => {
          if (cachedRowsRef !== this.rows || !cachedRowData) {
            cachedRowsRef = this.rows;
            cachedRowData = (this.rows || []).find((row) => String(row?.homeCatalogKey || "") === rowKey) || null;
            cachedTabIndex = Number(cachedRowData?.folderTabIndex ?? -1);
          }
          return {
            rowData: cachedRowData,
            tabIndex: cachedTabIndex,
            tab: cachedTabIndex >= 0 ? this.tabs?.[cachedTabIndex] || null : null
          };
        };

        const runPagination = ({ assumeNearEnd = false } = {}) => {
          if (this._trackPaginationInFlight?.has(rowKey) || this._trackPaginationFailed?.has(rowKey)) {
            return;
          }
          const { rowData, tab } = resolveRowMeta();
          if (!rowData || !tab || tab.isAllTab) {
            return;
          }
          const currentItems = Array.isArray(rowData?.result?.data?.items)
            ? rowData.result.data.items
            : Array.isArray(tab.items)
              ? tab.items
              : [];
          const cards = track.querySelectorAll(".home-content-card:not(.home-poster-card-loading)");
          const totalVisible = cards.length;
          if (!totalVisible) {
            return;
          }
          const hasBufferedItems = totalVisible < currentItems.length;
          const canFetchMore = !tab.loading && Boolean(tab.hasMore) && !tab.error && rowData?.result?.status !== "error";
          if (!hasBufferedItems && !canFetchMore) {
            return;
          }
          if (!assumeNearEnd) {
            const trackClientWidth = Number(track.clientWidth || 0);
            if (trackClientWidth !== measuredTrackWidth) {
              const firstCard = cards[0];
              cachedCardWidth = firstCard ? Number(firstCard.offsetWidth || 230) : 230;
              measuredTrackWidth = trackClientWidth;
            }
            const nearEndThreshold = (cachedCardWidth + 24) * 4;
            const distanceFromEnd = track.scrollWidth - (track.scrollLeft + trackClientWidth);
            if (distanceFromEnd > nearEndThreshold) {
              return;
            }
          }
          void this.loadMoreFollowLayoutRow(rowKey, track);
        };

        const runWhenIdle = () => {
          scrollTimer = 0;
          if (!track.isConnected || Router.getCurrent() !== "folderDetail") {
            return;
          }
          if (
            this.modernVerticalFastScrollState ||
            HomeScreen.isScrollAnimationActive?.call(this, track, "x") ||
            HomeScreen.isScrollAnimationActive?.call(this, this.modernCameraFollowLastVerticalContainer, "y")
          ) {
            scrollTimer = setTimeout(runWhenIdle, 32);
            return;
          }
          runPagination();
        };

        const handler = () => {
          if (scrollTimer) {
            clearTimeout(scrollTimer);
          }
          scrollTimer = setTimeout(runWhenIdle, idleDelayMs);
        };

        handler.requestAhead = (context = null) => {
          if (context?.focusedNode?.isConnected && Number(context?.focusedIndex) >= 0) {
            pendingPrefetchContext = context;
          }
          if (prefetchTimer) {
            return;
          }
          const waitsForDwell = Boolean(context?.focusedNode && this.isPerformanceConstrained?.());
          prefetchTimer = setTimeout(
            () => {
              prefetchTimer = 0;
              if (!track.isConnected || Router.getCurrent() !== "folderDetail") {
                pendingPrefetchContext = null;
                return;
              }
              if (waitsForDwell && this.getCurrentFocusedNode?.()?.closest?.(".home-track") !== track) {
                pendingPrefetchContext = null;
                return;
              }
              const requestContext = pendingPrefetchContext;
              pendingPrefetchContext = null;
              if (requestContext?.focusedNode?.isConnected) {
                const cards = track.querySelectorAll(".home-content-card:not(.home-poster-card-loading)");
                const mountedCount = cards.length;
                const trackWidth = Number(track.clientWidth || 0);
                if (trackWidth !== measuredTrackWidth) {
                  const cardWidth = Number(requestContext.focusedNode.offsetWidth || cachedCardWidth || 230);
                  const styles = globalThis.getComputedStyle?.(track);
                  const gap = Number.parseFloat(styles?.columnGap || styles?.gap || "0") || 0;
                  const stride = Math.max(1, cardWidth + gap);
                  visibleCardCount = Math.max(1, Math.ceil(trackWidth / stride));
                  cachedCardWidth = cardWidth;
                  measuredTrackWidth = trackWidth;
                }
                const projectedLastVisible = Number(requestContext.focusedIndex) + visibleCardCount - 1;
                const loadAheadStart = Math.max(0, mountedCount - loadAheadItems);
                if (projectedLastVisible < loadAheadStart) {
                  return;
                }
              }
              runPagination({ assumeNearEnd: true });
            },
            waitsForDwell ? prefetchDwellConstrainedMs : prefetchDelayMs
          );
        };

        handler.ensureBufferedAhead = () => {
          if (!track.isConnected || Router.getCurrent() !== "folderDetail") {
            return;
          }
          runPagination({ assumeNearEnd: true });
        };

        handler.cancelPending = () => {
          if (scrollTimer) {
            clearTimeout(scrollTimer);
            scrollTimer = 0;
          }
          if (prefetchTimer) {
            clearTimeout(prefetchTimer);
            prefetchTimer = 0;
          }
          pendingPrefetchContext = null;
        };

        this._trackScrollHandlers.set(track, handler);
        track.addEventListener("scroll", handler, { passive: true });
      });
    }
  };
}
