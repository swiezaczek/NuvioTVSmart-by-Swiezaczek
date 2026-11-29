/* eslint-disable no-unused-vars */
import * as internals from "./metaDetailsScreenContext.js";
import { focusWithoutScroll } from "../../navigation/focusWithoutScroll.js";

export function createMetaDetailsScreenMethods22() {
  const { DETAIL_TAB_FOCUS_TARGET, DETAIL_ROW_FOCUS_TARGET, ScreenUtils, isSeriesDetailMeta } = internals;

  // Tizen fast path: paddingLeft via getComputedStyle forces a style recalc.
  // Cache per track element (tracks are replaced on re-render, so the cache
  // cannot go stale within a DOM generation).
  const readCachedTrackPadLeft = (track) => {
    const cached = Number.parseFloat(track?.dataset?.trackPadDetailLeft || "");
    if (Number.isFinite(cached) && cached >= 0) {
      return cached;
    }
    const styles = globalThis.getComputedStyle ? globalThis.getComputedStyle(track) : null;
    const leftPad = Math.max(0, Number.parseFloat(styles?.paddingLeft || "0") || 0);
    try {
      track.dataset.trackPadDetailLeft = String(leftPad);
    } catch (_) {}
    return leftPad;
  };

  return {
    // Tizen fast path: the D-pad handlers used to run ~13 full
    // querySelectorAll scans on EVERY keypress over hundreds of detail
    // nodes. Cache per-section lists, validated O(1) by section-root
    // identity + child count. Any re-render replaces section roots or
    // changes child counts, which transparently invalidates the cache.
    getDetailFocusLists() {
      const container = this.container;
      if (!container) {
        return null;
      }
      const cached = this._detailFocusListCache || null;
      if (
        cached &&
        cached.container === container &&
        Array.isArray(cached.sections) &&
        cached.sections.every(
          (section) =>
            section.root instanceof HTMLElement && section.root.isConnected && section.root.childElementCount === section.childCount
        )
      ) {
        return cached.lists;
      }
      const queryRoot = (selector) => container.querySelector(selector);
      const queryCards = (root, selector) => (root instanceof HTMLElement ? Array.from(root.querySelectorAll(selector)) : []);
      const actionsRoot = queryRoot(".series-detail-actions");
      const seasonRoot = queryRoot(".series-season-row");
      const episodeTrack = queryRoot(".series-episode-track");
      const insightTabsRoot = queryRoot(".series-insight-tabs");
      const castTrack = queryRoot(".series-cast-track, .movie-cast-track");
      const ratingSeasonsRoot = queryRoot(".series-rating-seasons");
      const ratingGrid = queryRoot(".series-episode-ratings-grid");
      const morelikeTrack = queryRoot(".detail-morelike-track");
      const commentModesRoot = queryRoot(".detail-comments-modes");
      const commentTrack = queryRoot(".detail-comments-track");
      const companyTracks = Array.from(container.querySelectorAll(".detail-company-track"));
      const sections = [
        actionsRoot,
        seasonRoot,
        episodeTrack,
        insightTabsRoot,
        castTrack,
        ratingSeasonsRoot,
        ratingGrid,
        morelikeTrack,
        commentModesRoot,
        commentTrack,
        ...companyTracks
      ]
        .filter((root) => root instanceof HTMLElement)
        .map((root) => ({ root, childCount: root.childElementCount }));
      const lists = {
        actions: queryCards(actionsRoot, ".focusable"),
        seasons: queryCards(seasonRoot, ".series-season-btn.focusable"),
        episodes: queryCards(episodeTrack, ".series-episode-card.focusable"),
        insightTabs: queryCards(insightTabsRoot, ".series-insight-tab.focusable"),
        castCards: queryCards(castTrack, ".series-cast-card.focusable, .movie-cast-card.focusable"),
        ratingSeasons: queryCards(ratingSeasonsRoot, ".series-rating-season.focusable"),
        ratingChips: queryCards(ratingGrid, ".series-episode-rating-chip.focusable"),
        moreLikeCards: queryCards(morelikeTrack, ".detail-morelike-card.focusable"),
        commentModes: queryCards(commentModesRoot, ".detail-comments-mode.focusable"),
        commentCards: queryCards(commentTrack, ".detail-comment-card.focusable"),
        companyTracks,
        companyCards: companyTracks.map((track) => queryCards(track, ".detail-company-card.focusable")),
        // DOM-order snapshot for scroll-bounds checks (one scan per DOM
        // generation instead of per keypress in syncDetailScrollBounds).
        all: Array.from(container.querySelectorAll(".focusable")).filter((node) => node instanceof HTMLElement)
      };
      this._detailFocusListCache = { container, sections, lists };
      return lists;
    },
    getHorizontalTrackScrollLeft(horizontalTrack, target) {
      if (!(horizontalTrack instanceof HTMLElement) || !(target instanceof HTMLElement)) {
        return 0;
      }
      const maxScrollLeft = Math.max(0, horizontalTrack.scrollWidth - horizontalTrack.clientWidth);
      if (horizontalTrack.classList.contains("series-episode-track")) {
        const leftPad = readCachedTrackPadLeft(horizontalTrack);
        return Math.max(0, Math.min(maxScrollLeft, target.offsetLeft - leftPad));
      }
      if (horizontalTrack.classList.contains("detail-morelike-track") || horizontalTrack.classList.contains("detail-comments-track")) {
        const leftPad = readCachedTrackPadLeft(horizontalTrack);
        return Math.max(0, Math.min(maxScrollLeft, target.offsetLeft - leftPad));
      }

      // The first focusable item already sits after the track's safe gutter.
      // Applying the generic edge padding to its offsetLeft leaves a residual
      // horizontal shift after navigating back to the start of TV rails.
      if (horizontalTrack.querySelector(".focusable") === target) {
        return 0;
      }

      const edgePadding = horizontalTrack.classList.contains("home-track") ? 0 : 24;
      const targetLeft = target.offsetLeft;
      const targetRight = targetLeft + target.offsetWidth;
      const viewLeft = horizontalTrack.scrollLeft;
      const viewRight = viewLeft + horizontalTrack.clientWidth;
      if (targetRight > viewRight - edgePadding) {
        return Math.max(0, Math.min(maxScrollLeft, targetRight - horizontalTrack.clientWidth + edgePadding));
      }
      if (targetLeft < viewLeft + edgePadding) {
        return Math.max(0, Math.min(maxScrollLeft, targetLeft - edgePadding));
      }
      return viewLeft;
    },
    resolveDetailScrollBoundsTarget(target, detailContent = null, maxScrollTop = null) {
      const scroller = detailContent || this.getDetailContentScroller();
      if (!scroller || !(target instanceof HTMLElement) || !scroller.contains(target)) {
        return null;
      }
      // Tizen fast path: reuse the cached DOM-order snapshot instead of a
      // full .focusable scan on every keypress.
      const focusables =
        this.getDetailFocusLists?.()?.all ||
        Array.from(scroller.querySelectorAll(".focusable")).filter((node) => node instanceof HTMLElement);
      if (!focusables.length) {
        return null;
      }
      const targetGroup = this.getDetailFocusGroup(target);
      const firstGroup = this.getDetailFocusGroup(focusables[0]);
      const lastGroup = this.getDetailFocusGroup(focusables[focusables.length - 1]);
      if (targetGroup && firstGroup && targetGroup === firstGroup) {
        return 0;
      }
      if (targetGroup && lastGroup && targetGroup === lastGroup) {
        const resolvedMax =
          Number.isFinite(maxScrollTop) && maxScrollTop >= 0 ? maxScrollTop : Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        return resolvedMax;
      }
      return null;
    },
    syncDetailScrollBounds(target) {
      const detailContent = this.getDetailContentScroller();
      const boundedScrollTop = this.resolveDetailScrollBoundsTarget(target, detailContent);
      if (detailContent && boundedScrollTop !== null) {
        detailContent.scrollTop = boundedScrollTop;
      }
    },
    getRememberedEpisodeIndex(episodes = []) {
      const seasonEpisodes = this.getSelectedSeasonEpisodes();
      const total = Array.isArray(episodes) && episodes.length ? Math.max(episodes.length, seasonEpisodes.length) : seasonEpisodes.length;
      if (!total) {
        return 0;
      }
      const seasonKey = String(Number(this.selectedSeason || 0) || 0);
      const remembered = Number(this.episodeFocusIndexBySeason?.[seasonKey]);
      if (Number.isFinite(remembered) && remembered >= 0) {
        return Math.min(total - 1, remembered);
      }
      return 0;
    },
    getSelectedSeasonIndex(seasons = []) {
      if (!Array.isArray(seasons) || !seasons.length) {
        return 0;
      }
      const selectedIndex = seasons.findIndex((node) => Number(node?.dataset?.season || 0) === Number(this.selectedSeason || 0));
      return selectedIndex >= 0 ? selectedIndex : 0;
    },
    getActiveInsightTabKey() {
      return isSeriesDetailMeta(this.meta, this.episodes)
        ? String(this.seriesInsightTab || "cast")
        : String(this.movieInsightTab || "cast");
    },
    getActiveInsightTabIndex(tabs = [], fallbackIndex = 0) {
      if (!Array.isArray(tabs) || !tabs.length) {
        return 0;
      }
      const activeTabKey = this.getActiveInsightTabKey();
      const activeTabIndex = tabs.findIndex((node) => String(node?.dataset?.tab || "") === activeTabKey);
      if (activeTabIndex >= 0) {
        return activeTabIndex;
      }
      const selectedTabIndex = tabs.findIndex((node) => node?.classList?.contains("selected"));
      if (selectedTabIndex >= 0) {
        return selectedTabIndex;
      }
      return Math.max(0, Math.min(tabs.length - 1, Number(fallbackIndex) || 0));
    },
    rememberEpisodeFocus(target, list = null) {
      if (!(target instanceof HTMLElement) || !target.matches(".series-episode-card")) {
        return;
      }
      const seasonKey = String(Number(this.selectedSeason || 0) || 0);
      const absoluteIndex = Number(target.dataset.episodeIndex || -1);
      if (Number.isFinite(absoluteIndex) && absoluteIndex >= 0) {
        this.episodeFocusIndexBySeason[seasonKey] = absoluteIndex;
        return;
      }
      const items =
        Array.isArray(list) && list.length
          ? list
          : Array.from(this.container?.querySelectorAll(".series-episode-track .series-episode-card.focusable") || []);
      const index = items.indexOf(target);
      if (index >= 0) {
        this.episodeFocusIndexBySeason[seasonKey] = index;
      }
    },
    getRememberedRailIndex(railKey, items = []) {
      if (!railKey || !Array.isArray(items) || !items.length) {
        return 0;
      }
      const remembered = Number(this.railFocusIndexByKey?.[railKey]);
      if (Number.isFinite(remembered) && remembered >= 0) {
        return Math.min(items.length - 1, remembered);
      }
      return 0;
    },
    getRememberedCompanyIndex(companyTracks = [], companyCards = [], trackIndex = 0) {
      const cards = Array.isArray(companyCards?.[trackIndex]) ? companyCards[trackIndex] : [];
      if (!cards.length) {
        return 0;
      }
      const railKey = String(companyTracks?.[trackIndex]?.dataset?.scrollKey || "").trim();
      if (!railKey) {
        return 0;
      }
      return this.getRememberedRailIndex(railKey, cards);
    },
    rememberRailFocus(target, list = null) {
      if (!(target instanceof HTMLElement) || !target.matches(".detail-morelike-card, .detail-company-card")) {
        return;
      }
      const track = target.closest("[data-scroll-key]");
      const railKey = String(track?.dataset?.scrollKey || "").trim();
      if (!railKey) {
        return;
      }
      const itemSelector = target.matches(".detail-company-card") ? ".detail-company-card.focusable" : ".detail-morelike-card.focusable";
      const items = Array.isArray(list) && list.length ? list : Array.from(track.querySelectorAll(itemSelector));
      const index = items.indexOf(target);
      if (index >= 0) {
        this.railFocusIndexByKey[railKey] = index;
      }
    },
    getActivePreviewRailKey() {
      const kind = isSeriesDetailMeta(this.meta, this.episodes) ? "series" : "movie";
      const activeTab = kind === "series" ? String(this.seriesInsightTab || "") : String(this.movieInsightTab || "");
      const railTab = ["morelike", "trailer", "collection"].includes(activeTab) ? activeTab : "morelike";
      return `${railTab}:${kind}`;
    },
    getPreviewRailTabKey(target) {
      const railKey = String(target?.closest?.(".detail-morelike-track")?.dataset?.scrollKey || "");
      const railTab = railKey.split(":", 1)[0];
      if (["morelike", "trailer", "collection"].includes(railTab)) {
        return railTab;
      }
      return this.getActiveInsightTabKey();
    },
    getInsightTabIndexForPreviewRail(tabs = [], target) {
      const railTab = this.getPreviewRailTabKey(target);
      const index = tabs.findIndex((node) => String(node?.dataset?.tab || "") === railTab);
      return index >= 0 ? index : this.getActiveInsightTabIndex(tabs);
    },
    focusInList(list, targetIndex, options = {}) {
      if (!Array.isArray(list) || !list.length) {
        return false;
      }
      let preserveVerticalScroll = Boolean(options?.preserveVerticalScroll);
      // Tizen fast path: 260/280ms scroll animations per focus move cannot
      // composite on TV hardware while episode artwork decodes. Move
      // instantly on constrained runtimes and all Samsung Tizen TVs
      // (shared helper covers both) unless explicitly requested.
      let constrainedFocus = false;
      try {
        constrainedFocus = ScreenUtils.shouldSkipRouteEnter(this);
      } catch (_) {}
      const animated = options?.animated !== false && !constrainedFocus;
      const index = Math.max(0, Math.min(list.length - 1, targetIndex));
      const target = list[index];
      if (!target) {
        return false;
      }
      // Phase 1: batch ALL layout/geometry reads BEFORE mutating .focused,
      // scrollLeft/scrollTop, or calling focusWithoutScroll (prevents 3x
      // interleaved forced style+layout flushes on every vertical keypress).
      const previous = this.container.querySelector(".focused");
      const previouslyFocused = Array.from(this.container.querySelectorAll(".focused"));
      const horizontalTrack = target.closest(
        ".series-episode-track, .series-cast-track, .movie-cast-track, .home-track, .series-episode-ratings-grid, .series-rating-seasons, .detail-morelike-track, .detail-company-track, .series-season-row, .series-insight-tabs, .detail-comments-modes, .detail-comments-track"
      );
      if (horizontalTrack && previous && previous !== target && horizontalTrack.contains(previous)) {
        preserveVerticalScroll = true;
      }
      const currentTrackScrollLeft = horizontalTrack ? Number(horizontalTrack.scrollLeft || 0) : 0;
      const nextScrollLeft = horizontalTrack ? this.getHorizontalTrackScrollLeft(horizontalTrack, target) : null;
      const detailContent = !preserveVerticalScroll ? this.getDetailContentScroller() : null;
      let currentScrollTop = 0;
      let nextVerticalScroll = null;
      let shouldScrollIntoView = false;

      if (!preserveVerticalScroll && detailContent) {
        currentScrollTop = Number(detailContent.scrollTop || 0);
        const contentClientHeight = Number(detailContent.clientHeight || 0);
        const maxScrollTop = Math.max(0, Number(detailContent.scrollHeight || 0) - contentClientHeight);
        const boundedScrollTop = !animated ? this.resolveDetailScrollBoundsTarget(target, detailContent, maxScrollTop) : null;

        if (horizontalTrack && detailContent.contains(horizontalTrack)) {
          if (boundedScrollTop !== null) {
            nextVerticalScroll = boundedScrollTop;
          } else {
            const verticalTarget = horizontalTrack.matches(".detail-comments-modes, .detail-comments-track")
              ? target.closest(".detail-comments-section") || horizontalTrack
              : horizontalTrack;
            const rect = verticalTarget.getBoundingClientRect();
            const contentRect = detailContent.getBoundingClientRect();
            const focusTarget = horizontalTrack.matches(".series-insight-tabs") ? DETAIL_TAB_FOCUS_TARGET : DETAIL_ROW_FOCUS_TARGET;
            const targetTop = contentRect.top + contentClientHeight * focusTarget;
            const rawScrollTop = currentScrollTop + rect.top - targetTop;
            nextVerticalScroll = animated ? rawScrollTop : Math.max(0, Math.min(maxScrollTop, Math.round(rawScrollTop)));
          }
        } else if (target.closest?.(".series-detail-actions")) {
          nextVerticalScroll = 0;
        } else if (boundedScrollTop !== null) {
          nextVerticalScroll = boundedScrollTop;
        } else {
          shouldScrollIntoView = true;
        }
      } else if (!horizontalTrack && !target.closest?.(".series-detail-actions")) {
        shouldScrollIntoView = true;
      }

      // Phase 2: apply DOM class, scroll, and focus writes together.
      previouslyFocused.forEach((node) => {
        if (node !== target) {
          node.classList.remove("focused");
        }
      });
      target.classList.add("focused");
      this.rememberEpisodeFocus(target, list);
      this.rememberRailFocus(target, list);
      if (horizontalTrack && nextScrollLeft !== null) {
        if (animated) {
          this.animateScroll(horizontalTrack, "x", nextScrollLeft, 260);
        } else if (currentTrackScrollLeft !== nextScrollLeft) {
          horizontalTrack.scrollLeft = nextScrollLeft;
        }
      }
      if (!preserveVerticalScroll && detailContent && nextVerticalScroll !== null) {
        if (animated) {
          this.animateScroll(detailContent, "y", nextVerticalScroll, 280);
        } else if (currentScrollTop !== nextVerticalScroll) {
          detailContent.scrollTop = nextVerticalScroll;
        }
      } else if (shouldScrollIntoView && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      focusWithoutScroll(target);
      // Windowed rails (morelike/comments): append the next chunk as focus
      // nears the end so long rails never parse all at once.
      try {
        this.extendRailWindowIfNeeded?.(target);
      } catch (_) {}
      this.syncEpisodeTitleMarquee();
      return true;
    },
    resolvePopupFocusNode() {
      let current = this.container.querySelector(".focusable.focused");
      if (current) {
        return current;
      }
      const active = document.activeElement;
      if (active && active.classList?.contains("focusable") && this.container.contains(active)) {
        active.classList.add("focused");
        return active;
      }
      const first = this.container.querySelector(".series-stream-filter.focusable, .series-stream-card.focusable");
      if (first) {
        this.container.querySelectorAll(".focusable").forEach((node) => node.classList.remove("focused"));
        first.classList.add("focused");
        first.focus();
        return first;
      }
      return null;
    },
    getStreamChooserLists() {
      const filters = Array.from(this.container.querySelectorAll(".series-stream-filter.focusable"));
      const cards = Array.from(this.container.querySelectorAll(".series-stream-card.focusable"));
      const selectedFilterIndex = Math.max(
        0,
        filters.findIndex((node) => node.classList.contains("selected"))
      );
      return { filters, cards, selectedFilterIndex };
    },
    syncStreamChooserFocusFromDom() {
      const { filters, cards, selectedFilterIndex } = this.getStreamChooserLists();
      const activeElement = document.activeElement;
      const focusedFilterIndex = filters.findIndex((node) => node.classList.contains("focused") || node === activeElement);
      if (focusedFilterIndex >= 0) {
        this.streamChooserFocus = { zone: "filter", index: focusedFilterIndex };
        return this.streamChooserFocus;
      }
      const focusedCardIndex = cards.findIndex((node) => node.classList.contains("focused") || node === activeElement);
      if (focusedCardIndex >= 0) {
        this.streamChooserFocus = { zone: "card", index: focusedCardIndex };
        return this.streamChooserFocus;
      }
      this.streamChooserFocus = { zone: "filter", index: selectedFilterIndex };
      return this.streamChooserFocus;
    }
  };
}
