import assert from "node:assert/strict";
import test from "node:test";
import { createHomeScreenMethods02 } from "./homeScreenMethods-02-restore-modern-focus-state.js";
import { createHomeScreenMethods03 } from "./homeScreenMethods-03-is-scroll-animation-active.js";
import { createHomeScreenMethods05 } from "./homeScreenMethods-05-apply-hero-to-dom.js";
import { createHomeScreenMethods06 } from "./homeScreenMethods-06-get-hero-source-from-focus-state.js";
import { createHomeScreenMethods10 } from "./homeScreenMethods-10-schedule-modern-hero-update.js";
import { createHomeScreenMethods12 } from "./homeScreenMethods-12-sync-collection-hero-media.js";
import { createHomeScreenMethods13 } from "./homeScreenMethods-13-mount-trailer-layer.js";
import { createHomeScreenMethods14 } from "./homeScreenMethods-14-activate-focused-poster-flow.js";
import { createHomeScreenMethods15 } from "./homeScreenMethods-15-schedule-focused-poster-flow.js";
import { createHomeScreenMethods16 } from "./homeScreenMethods-16-get-modern-main-aligned-scroll-target.js";
import { createHomeScreenMethods17 } from "./homeScreenMethods-17-end-modern-vertical-fast-scroll.js";
import { createHomeScreenMethods18 } from "./homeScreenMethods-18-focus-node.js";
import { createHomeScreenMethods19 } from "./homeScreenMethods-19-handle-home-dpad.js";
import { createHomeScreenMethods28 } from "./homeScreenMethods-28-on-key-down.js";
import { createHomeScreenMethods29 } from "./homeScreenMethods-29-setup-modern-track-scroll-pagination.js";
import { renderModernHomeLayout } from "./modernHomeLayout.js";
import { mergeRefreshedHomeRows, preservePaginatedHomeRow } from "./homeRowMerge.js";
import { createFolderDetailScreenMethods04 } from "../collection/folderDetailScreenMethods-04-load-more-follow-layout-row.js";
import { catalogRepository } from "../../../data/repository/catalogRepository.js";
import { addonRepository } from "../../../data/repository/addonRepository.js";
import { LayoutPreferences } from "../../../data/local/layoutPreferences.js";
import { Router } from "../../navigation/routerState.js";

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle: (name, force) => {
      const next = force === undefined ? !set.has(name) : Boolean(force);
      if (next) set.add(name);
      else set.delete(name);
      return next;
    }
  };
}

function makeCardNode({
  rowIndex = 0,
  itemIndex = 0,
  navRow = 0,
  navCol = 0,
  rowKey = "",
  itemId = "",
  itemType = "movie",
  itemTitle = "",
  posterSrc = "",
  backdropSrc = "",
  logoSrc = "",
  folderId = "",
  collectionId = "",
  cwIndex = null,
  videoId = "",
  season = null,
  episode = null,
  focused = false,
  track = null
} = {}) {
  const dataset = {
    navZone: "main",
    navRow: String(navRow),
    navCol: String(navCol)
  };
  if (cwIndex !== null) {
    dataset.cwIndex = String(cwIndex);
  } else {
    dataset.rowIndex = String(rowIndex);
    dataset.itemIndex = String(itemIndex);
  }
  if (rowKey) dataset.navRowKey = rowKey;
  if (itemId) dataset.itemId = itemId;
  if (itemType) dataset.itemType = itemType;
  if (itemTitle) dataset.itemTitle = itemTitle;
  if (posterSrc) dataset.posterSrc = posterSrc;
  if (backdropSrc) dataset.backdropSrc = backdropSrc;
  if (logoSrc) dataset.logoSrc = logoSrc;
  if (folderId) dataset.folderId = folderId;
  if (collectionId) dataset.collectionId = collectionId;
  if (videoId) dataset.videoId = videoId;
  if (season !== null) dataset.season = String(season);
  if (episode !== null) dataset.episode = String(episode);

  return {
    isConnected: true,
    dataset,
    classList: createClassList(["focusable", "home-content-card", ...(focused ? ["focused"] : [])]),
    closest(selector) {
      if (selector.includes(".home-track") && track) {
        return track;
      }
      if (selector === "[data-row-key]" && rowKey) {
        return { dataset: { rowKey } };
      }
      return null;
    }
  };
}

test("getNodeHeroSource resolves shifted rows, shifted items, collection folders, and missing-item dataset fallbacks without returning wrong items", () => {
  const methods05 = createHomeScreenMethods05();
  const rowA = {
    homeCatalogKey: "addon_a_movie_popular",
    addonId: "addon_a",
    type: "movie",
    catalogId: "popular",
    result: {
      status: "success",
      data: {
        items: [
          { id: "a_new_0", type: "movie", name: "Inserted First" },
          {
            id: "a_item_1",
            type: "movie",
            name: "Shifted Card Title",
            background: "https://img/a1.jpg"
          }
        ]
      }
    }
  };
  const rowB = {
    homeCatalogKey: "addon_b_movie_top",
    addonId: "addon_b",
    type: "movie",
    catalogId: "top",
    result: {
      status: "success",
      data: {
        items: [{ id: "b_item_0", type: "movie", name: "Wrong Row Item" }]
      }
    }
  };
  const collectionRow = {
    homeCatalogKey: "collection:col_1",
    rowKind: "collection",
    collectionId: "col_1",
    collectionTitle: "My Collection",
    result: {
      status: "success",
      data: {
        items: [
          { id: "col_folder_a", folderId: "folder_a", title: "Folder A", name: "Folder A" },
          { id: "col_folder_b", folderId: "folder_b", title: "Folder B", name: "Folder B" }
        ]
      }
    }
  };

  const screen = {
    ...methods05,
    // Suppose rowB was prepended in background while DOM render is deferred,
    // so DOM still thinks rowA is rowIndex=0 and item a_item_1 is itemIndex=0.
    rows: [rowB, rowA, collectionRow],
    continueWatchingRenderedItems: [
      {
        contentId: "tt_cw_new",
        contentType: "series",
        title: "New CW First",
        season: 1,
        episode: 1
      },
      {
        contentId: "tt_cw_target",
        contentType: "series",
        title: "Target CW Show",
        season: 2,
        episode: 5,
        videoId: "tt_cw_target:2:5"
      }
    ],
    continueWatchingDisplay: []
  };

  const shiftedCatalogNode = makeCardNode({
    rowIndex: 0,
    itemIndex: 0,
    rowKey: "addon_a_movie_popular",
    itemId: "a_item_1",
    itemType: "movie",
    itemTitle: "Shifted Card Title"
  });
  const shiftedHero = screen.getNodeHeroSource(shiftedCatalogNode);
  assert.equal(shiftedHero?.id, "a_item_1");
  assert.equal(shiftedHero?.name, "Shifted Card Title");

  // Removed catalog item must fall back to node dataset rather than returning a neighbor item
  // (even when the unrelated row at dataset.rowIndex happens to contain an item with the same id)
  screen.rows[0].result.data.items.push({
    id: "gone_42",
    type: "series",
    name: "Wrong Row Same Id"
  });
  const removedCatalogNode = makeCardNode({
    rowIndex: 0,
    itemIndex: 0,
    rowKey: "addon_removed_movie_gone",
    itemId: "gone_42",
    itemType: "movie",
    itemTitle: "Removed Movie",
    posterSrc: "https://img/gone-poster.jpg",
    backdropSrc: "https://img/gone-bg.jpg"
  });
  const removedHero = screen.getNodeHeroSource(removedCatalogNode);
  assert.equal(removedHero?.id, "gone_42");
  assert.equal(removedHero?.name, "Removed Movie");
  assert.equal(removedHero?.type, "movie");

  // Shifted collection folder card
  const shiftedCollectionNode = makeCardNode({
    rowIndex: 1,
    itemIndex: 0,
    rowKey: "collection:col_1",
    itemId: "col_folder_b",
    itemType: "collection_folder",
    folderId: "folder_b",
    collectionId: "col_1"
  });
  const collectionHero = screen.getNodeHeroSource(shiftedCollectionNode);
  assert.equal(collectionHero?.id, "collection:col_1:folder_b");
  assert.equal(collectionHero?.folderId, "folder_b");

  // Shifted Continue Watching card (index 0 now holds tt_cw_new, target moved to index 1)
  const shiftedCwNode = makeCardNode({
    cwIndex: 0,
    itemId: "tt_cw_target",
    itemType: "series",
    videoId: "tt_cw_target:2:5",
    season: 2,
    episode: 5
  });
  const cwHero = screen.getNodeHeroSource(shiftedCwNode);
  assert.equal(cwHero?.id, "tt_cw_target");
  assert.equal(cwHero?.name, "Target CW Show");

  // Removed Continue Watching card must fall back to dataset instead of returning cwIndex=0's wrong show
  const removedCwNode = makeCardNode({
    cwIndex: 0,
    itemId: "tt_cw_deleted",
    itemType: "movie",
    itemTitle: "Deleted CW Movie"
  });
  const removedCwHero = screen.getNodeHeroSource(removedCwNode);
  assert.equal(removedCwHero?.id, "tt_cw_deleted");
  assert.equal(removedCwHero?.name, "Deleted CW Movie");

  // Empty rows edge case does not throw
  screen.rows = [];
  const emptyRowsFallback = screen.getNodeHeroSource(removedCatalogNode);
  assert.equal(emptyRowsFallback?.id, "gone_42");
});

test("getCurrentFocusedNode ignores stale cached node that lost the focused class", () => {
  const originalHTMLElement = globalThis.HTMLElement;
  class FakeElement {}
  globalThis.HTMLElement = FakeElement;
  try {
    const methods05 = createHomeScreenMethods05();
    const staleNode = Object.assign(
      new FakeElement(),
      makeCardNode({ itemId: "old", focused: false })
    );
    const liveNode = Object.assign(
      new FakeElement(),
      makeCardNode({ itemId: "live", focused: true })
    );
    const screen = {
      ...methods05,
      currentFocusedNode: staleNode,
      container: {
        contains: () => true,
        querySelector: (selector) => (selector === ".focusable.focused" ? liveNode : null)
      }
    };

    assert.equal(screen.getCurrentFocusedNode(), liveNode);
    assert.equal(screen.currentFocusedNode, liveNode);
  } finally {
    globalThis.HTMLElement = originalHTMLElement;
  }
});

test("renderModernHomeLayout preserves mounted paginated card count and trailing focus buffer ahead of focusedItemIndex", () => {
  const items = Array.from({ length: 50 }, (_, index) => ({
    id: `cat0_item_${index}`,
    type: "movie",
    name: `Movie ${index}`
  }));
  const rows = [
    {
      homeCatalogKey: "addon1_movie_cat0",
      addonId: "addon1",
      type: "movie",
      catalogId: "cat0",
      catalogName: "Popular",
      result: { status: "success", data: { items, hasMore: true } }
    }
  ];
  const makeCard = (item, _rowIndex, itemIndex) =>
    `<div class="home-content-card" data-item-index="${itemIndex}" data-item-id="${item.id}"></div>`;
  const commonOptions = {
    rows,
    heroItem: items[0],
    heroCandidates: items.slice(0, 3),
    continueWatchingItems: [],
    upcomingItems: [],
    rowItemLimit: 15,
    posterSettings: {},
    buildModernHeroPresentation: () => null,
    renderHeroBackdropImage: () => "",
    renderContinueWatchingSection: () => "",
    formatCatalogRowTitle: (name) => name,
    createPosterCardMarkup: makeCard,
    escapeHtml: (s) => String(s || ""),
    escapeAttribute: (s) => String(s || "")
  };

  // Case 1: mountedRowItemCounts preserves all 35 mounted cards even when focus is on item 22
  const payloadMounted = renderModernHomeLayout({
    ...commonOptions,
    focusedRowKey: "addon1_movie_cat0",
    focusedItemIndex: 22,
    mountedRowItemCounts: new Map([["addon1_movie_cat0", 35]])
  });
  const renderedCountMounted = (payloadMounted.markup.match(/class="home-content-card"/g) || [])
    .length;
  assert.equal(renderedCountMounted, 35);

  // Case 2: without mountedRowItemCounts (e.g. Back restore), focusedItemIndex=22 still keeps a trailing buffer > 23
  const payloadBuffer = renderModernHomeLayout({
    ...commonOptions,
    focusedRowKey: "addon1_movie_cat0",
    focusedItemIndex: 22,
    mountedRowItemCounts: null
  });
  const renderedCountBuffer = (payloadBuffer.markup.match(/class="home-content-card"/g) || [])
    .length;
  assert.ok(
    renderedCountBuffer >= 27,
    `expected trailing buffer ahead of col 22, got ${renderedCountBuffer}`
  );
});

test("handleHomeDpad triggers ensureBufferedAhead at modern row end and steps onto freshly appended card", () => {
  const methods19 = createHomeScreenMethods19();
  const track = { isConnected: true };
  const card0 = makeCardNode({
    navRow: 0,
    navCol: 0,
    rowKey: "addon1_movie_cat0",
    itemId: "item_0",
    focused: true,
    track
  });
  const card1 = makeCardNode({
    navRow: 0,
    navCol: 1,
    rowKey: "addon1_movie_cat0",
    itemId: "item_1",
    focused: false,
    track
  });
  const focusedMoves = [];
  let ensureCalled = 0;

  const handler = {
    ensureBufferedAhead() {
      ensureCalled += 1;
      screen.navModel.rows[0].push(card1);
    }
  };

  const screen = {
    ...methods19,
    layoutMode: "modern",
    navModel: { rows: [[card0]], sidebar: [] },
    _trackScrollHandlers: new Map([[track, handler]]),
    lastMainFocus: card0,
    hasExternalViewportScrollSinceFocus: false,
    getCurrentFocusedNode: () => card0,
    isMainNode: () => true,
    isSidebarNode: () => false,
    shouldSuspendModernViewportFocusSync: () => false,
    isNodeWithinMainViewport: () => true,
    getNodeRowKey: () => "addon1_movie_cat0",
    focusNode(current, target, direction) {
      focusedMoves.push({ current, target, direction });
      return Boolean(target);
    }
  };

  screen.handleHomeDpad({ keyCode: 39, repeat: false, preventDefault() {} });
  assert.equal(ensureCalled, 1);
  assert.equal(focusedMoves.length, 1);
  assert.equal(focusedMoves[0].target, card1);
});

test("programmatic scroll stamps prevent false hasExternalViewportScrollSinceFocus and focusNode cancels pending viewport focus sync", () => {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalGetCurrent = Router.getCurrent;

  const timers = new Map();
  let nextTimerId = 1;
  const rafs = new Map();
  let nextRafId = 1;

  globalThis.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafs.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafs.delete(id);
  };
  globalThis.setTimeout = (fn) => {
    const id = nextTimerId++;
    timers.set(id, fn);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };
  Router.getCurrent = () => "home";

  try {
    const methods02 = createHomeScreenMethods02();
    const methods03 = createHomeScreenMethods03();
    const methods16 = createHomeScreenMethods16();
    const methods18 = createHomeScreenMethods18();
    const methods19 = createHomeScreenMethods19();

    const listeners = {};
    const viewport = {
      scrollTop: 0,
      scrollHeight: 3000,
      clientHeight: 600,
      classList: createClassList(),
      addEventListener(type, fn) {
        listeners[type] = fn;
      },
      removeEventListener(type, fn) {
        if (listeners[type] === fn) delete listeners[type];
      }
    };

    const syncCalls = [];
    let settleHydrationScheduled = 0;

    const screen = {
      ...methods02,
      ...methods03,
      ...methods16,
      ...methods18,
      ...methods19,
      layoutMode: "modern",
      container: { contains: () => true, querySelector: () => null },
      hasExternalViewportScrollSinceFocus: false,
      getHomeViewport: () => viewport,
      shouldUseImmediateFocusScroll: () => true,
      shouldUseBoundedHomeImageHydration: () => false,
      isModernHydrationScrollActive: () => false,
      isSidebarFocusActive: () => false,
      isMainNode: () => true,
      isSidebarNode: () => false,
      scheduleHomeViewportSettleHydration() {
        settleHydrationScheduled += 1;
      },
      syncMainFocusToViewport(opts) {
        syncCalls.push(opts);
        return null;
      }
    };

    screen.bindHomeViewportEvents();
    // Programmatic vertical write via animateScroll (immediate / zero duration) stamps __nuvioLastProgrammaticScrollAt
    screen.shouldUseImmediateFocusScroll = () => false;
    screen.animateScroll(viewport, "y", 420, 0);
    assert.ok(viewport.__nuvioLastProgrammaticScrollAt > 0);
    assert.equal(viewport.scrollTop, 420);

    // Trailing scroll event from programmatic write must NOT mark external scroll
    listeners.scroll({ target: viewport });
    assert.equal(screen.hasExternalViewportScrollSinceFocus, false);
    assert.equal(settleHydrationScheduled, 1);

    // Programmatic scroll delayed >120ms (e.g. TV GC stall) still matches __nuvioLastProgrammaticScrollTop
    viewport.__nuvioLastProgrammaticScrollAt = Date.now() - 250;
    listeners.scroll({ target: viewport });
    assert.equal(screen.hasExternalViewportScrollSinceFocus, false);

    // Real external scroll (scrollTop moved away from programmatic target) MUST mark external scroll
    viewport.scrollTop = 640;
    listeners.scroll({ target: viewport });
    assert.equal(screen.hasExternalViewportScrollSinceFocus, true);

    // shouldSuspendModernViewportFocusSync covers pending _mainVertRaf and _trackHorizRaf
    screen._mainVertRaf = 123;
    assert.equal(screen.shouldSuspendModernViewportFocusSync(), true);
    screen._mainVertRaf = 0;
    screen._trackHorizRaf = 456;
    assert.equal(screen.shouldSuspendModernViewportFocusSync(), true);
    screen._trackHorizRaf = 0;
    assert.equal(screen.shouldSuspendModernViewportFocusSync(), false);

    // scheduleHomeViewportFocusSync skips while suspended, and passes suppressFlows: false when active
    screen.scheduleHomeViewportFocusSync();
    screen._mainVertRaf = 99;
    for (const [, fn] of Array.from(timers.entries())) {
      timers.clear();
      fn();
    }
    assert.equal(syncCalls.length, 0);

    screen._mainVertRaf = 0;
    screen.scheduleHomeViewportFocusSync();
    for (const [, fn] of Array.from(timers.entries())) {
      timers.clear();
      fn();
    }
    assert.deepEqual(syncCalls, [{ suppressFlows: false }]);

    // focusNode cancels pending homeViewportFocusSyncTimer
    screen.homeViewportFocusSyncTimer = setTimeout(() => {}, 120);
    const pendingTimerId = screen.homeViewportFocusSyncTimer;
    const nodeA = makeCardNode({ navRow: 0, navCol: 0, focused: true });
    const nodeB = makeCardNode({ navRow: 1, navCol: 0, focused: false });
    Object.assign(screen, {
      getExpandedPosterScrollAdjustments: () => ({ horizontal: 0, vertical: 0 }),
      isPerformanceConstrained: () => false,
      isLegacyTvRuntime: () => false,
      focusWithoutAutoScroll: () => {},
      setCurrentFocusedNode: () => {},
      scheduleHomeLazyImageHydration: () => {},
      isCollectionFolderNode: () => false,
      setSidebarExpanded: () => {},
      rememberMainRowFocus: () => {},
      shouldDeferContinueWatchingFocusEffects: () => false,
      scheduleModernCameraFollow: () => false,
      ensureTrackHorizontalVisibility: () => {},
      ensureMainVerticalVisibility: () => {},
      scheduleModernTrackPaginationForFocus: () => {},
      ensureContinueWatchingRenderAhead: () => {},
      scheduleModernHeroUpdate: () => {},
      scheduleFocusedPosterFlow: () => {},
      refreshPendingHomeTrailerCleanup: () => {}
    });
    screen.focusNode(nodeA, nodeB, "down");
    assert.equal(screen.homeViewportFocusSyncTimer, null);
    assert.equal(timers.has(pendingTimerId), false);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    Router.getCurrent = originalGetCurrent;
  }
});

test("startModernVerticalFastScroll returns false when clamped and idle so D-pad steps to final row, and onKeyDown keeps poster flow on edge no-op", () => {
  const methods17 = createHomeScreenMethods17();
  const methods28 = createHomeScreenMethods28();

  const main = {
    isConnected: true,
    clientHeight: 600,
    scrollHeight: 1200,
    scrollTop: 600,
    classList: createClassList()
  };
  const fastScrollScreen = {
    ...methods17,
    layoutMode: "modern",
    modernVerticalFastScrollState: null,
    container: { querySelector: () => main },
    shouldUseImmediateFocusScroll: () => false,
    cancelModernCameraFollow: () => {},
    cancelScrollAnimation: () => {},
    canModernFastScroll: () => false
  };
  assert.equal(fastScrollScreen.startModernVerticalFastScroll(1), false);

  const focusedCard = makeCardNode({ navRow: 5, navCol: 0, focused: true });
  let cancelPosterFlowCalls = 0;
  let pauseTrailerCalls = 0;
  const keyScreen = {
    ...methods28,
    layoutMode: "modern",
    heroIndex: 0,
    sidebarExpanded: false,
    modernVerticalFastScrollState: null,
    getCurrentFocusedNode: () => focusedCard,
    isHomeActionHeld: () => false,
    isHomeActionKey: () => false,
    cancelPendingContinueWatchingEnter: () => {},
    cancelPendingContinueWatchingHold: () => {},
    markUserInteractionSinceHomePaint: () => {},
    scheduleModernSidebarPillAutoCollapse: () => {},
    cancelFocusedPosterFlow() {
      cancelPosterFlowCalls += 1;
    },
    pauseActiveTrailerLayersForNavigation() {
      pauseTrailerCalls += 1;
    },
    handleHomeDpad: () => true
  };
  // Pressing Down at bottom edge does not move focus -> must NOT cancel poster flow or pause trailer
  keyScreen.onKeyDown({ keyCode: 40, repeat: true, preventDefault() {} });
  assert.equal(cancelPosterFlowCalls, 0);
  assert.equal(pauseTrailerCalls, 0);

  // Moving heroIndex while node stays the same DOES cancel poster flow & pause trailer
  keyScreen.handleHomeDpad = () => {
    keyScreen.heroIndex = 1;
    return true;
  };
  keyScreen.onKeyDown({ keyCode: 39, repeat: false, preventDefault() {} });
  assert.equal(cancelPosterFlowCalls, 1);
  assert.equal(pauseTrailerCalls, 1);
});

test("modern track pagination & FolderDetail follow-layout async append resolve live rowIndex, live navCol, and liveTotalVisible", async () => {
  const originalDocument = globalThis.document;
  const originalHTMLElement = globalThis.HTMLElement;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalGetCurrent = Router.getCurrent;
  const originalGetCatalog = catalogRepository.getCatalog;
  const originalGetInstalledAddons = addonRepository.getInstalledAddons;
  const originalGetLayoutPrefs = LayoutPreferences.get;
  if (!globalThis.HTMLElement) {
    globalThis.HTMLElement = class FakeHTMLElement {};
  }
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  const parseAppendedCards = (markup) => {
    const cards = [];
    const regex = /data-row-index="(\d+)"[^>]*data-item-index="(\d+)"[^>]*data-item-id="([^"]+)"/g;
    let match;
    while ((match = regex.exec(markup)) !== null) {
      cards.push({
        nodeType: 1,
        tagName: "DIV",
        attributes: [],
        firstChild: null,
        ownerDocument: {
          implementation: { createHTMLDocument: () => ({ importNode: (n) => n }) }
        },
        classList: createClassList(["focusable", "home-content-card"]),
        dataset: {
          rowIndex: match[1],
          itemIndex: match[2],
          itemId: match[3]
        }
      });
    }
    return {
      querySelectorAll: () => cards,
      cards
    };
  };

  globalThis.document = {
    createRange: () => ({
      createContextualFragment: (markup) => parseAppendedCards(markup)
    })
  };
  LayoutPreferences.get = () => ({});

  try {
    // 1. HomeScreen async pagination when a new row is prepended while getCatalog is in flight
    Router.getCurrent = () => "home";
    const row0 = {
      homeCatalogKey: "addon1_movie_cat0",
      addonId: "addon1",
      type: "movie",
      catalogId: "cat0",
      result: {
        status: "success",
        data: {
          items: [
            { id: "m0", type: "movie", name: "M0" },
            { id: "m1", type: "movie", name: "M1" }
          ],
          hasMore: true,
          supportsSkip: true
        }
      }
    };
    const prependedRow = {
      homeCatalogKey: "addon0_movie_new",
      addonId: "addon0",
      type: "movie",
      catalogId: "new",
      result: { status: "success", data: { items: [{ id: "n0", type: "movie", name: "N0" }] } }
    };

    const appendedDomCards = [];
    const existingCards = [
      makeCardNode({ rowIndex: 0, itemIndex: 0, navRow: 0, navCol: 0, itemId: "m0" }),
      makeCardNode({ rowIndex: 0, itemIndex: 1, navRow: 0, navCol: 1, itemId: "m1" })
    ];
    const track = {
      isConnected: true,
      dataset: { trackRowKey: "addon1_movie_cat0" },
      scrollWidth: 500,
      scrollLeft: 400,
      clientWidth: 100,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: () => [...existingCards, ...appendedDomCards],
      appendChild(frag) {
        appendedDomCards.push(...frag.cards);
      }
    };
    existingCards.forEach((c) => {
      c.closest = (sel) => (sel.includes(".home-track") ? track : null);
    });

    let resolveFetch;
    catalogRepository.getCatalog = () =>
      new Promise((resolve) => {
        resolveFetch = resolve;
      });

    const homeScreen = {
      ...createHomeScreenMethods29(),
      layoutMode: "modern",
      homeLoadToken: 1,
      layoutPrefs: {},
      rows: [row0],
      navModel: {
        rows: [[...existingCards]],
        rowNodesByRowKey: new Map([["addon1_movie_cat0", [...existingCards]]])
      },
      container: {
        querySelectorAll: (sel) => (sel === ".home-modern-row .home-track" ? [track] : [])
      },
      getRowItemLimit: () => 15,
      teardownModernTrackScrollPagination() {},
      scheduleHomeLazyImageHydration() {},
      invalidateNavigationModel() {},
      buildNavigationModel() {},
      isLegacyTvRuntime: () => false,
      isPerformanceConstrained: () => false
    };

    homeScreen.setupModernTrackScrollPagination();
    const handler = homeScreen._trackScrollHandlers.get(track);
    assert.equal(typeof handler.ensureBufferedAhead, "function");
    handler.ensureBufferedAhead();

    // Mutate this.rows BEFORE async getCatalog resolves (prepend a row so row0 moves from index 0 -> 1)
    homeScreen.rows.unshift(prependedRow);
    resolveFetch({
      status: "success",
      data: {
        items: [{ id: "m2", type: "movie", name: "M2" }],
        hasMore: false,
        supportsSkip: true
      }
    });
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(appendedDomCards.length, 1);
    assert.equal(
      appendedDomCards[0].dataset.rowIndex,
      "1",
      "appended card must use live rowIndex after row shift"
    );
    assert.equal(
      appendedDomCards[0].dataset.navCol,
      "2",
      "appended card must use live navModel column index"
    );

    // 2. FolderDetailScreen follow-layout async append with shifted row index
    Router.getCurrent = () => "folderDetail";
    const folderRow = {
      homeCatalogKey: "folder_tab_0",
      folderTabIndex: 0,
      type: "movie",
      result: {
        status: "success",
        data: {
          items: [{ id: "f0", type: "movie", name: "F0" }],
          hasMore: true
        }
      }
    };
    const folderExisting = [
      makeCardNode({ rowIndex: 0, itemIndex: 0, navRow: 0, navCol: 0, itemId: "f0" })
    ];
    const folderAppended = [];
    const folderTrack = {
      isConnected: true,
      querySelectorAll: () => [...folderExisting, ...folderAppended],
      appendChild(frag) {
        folderAppended.push(...frag.cards);
      }
    };
    folderExisting[0].closest = (sel) => (sel.includes(".home-track") ? folderTrack : null);

    let resolveFolderFetch;
    addonRepository.getInstalledAddons = async () => [];
    catalogRepository.getCatalog = () =>
      new Promise((resolve) => {
        resolveFolderFetch = resolve;
      });
    const folderScreen = {
      ...createFolderDetailScreenMethods04(),
      folderLoadToken: 7,
      useHomeFollowLayout: true,
      layoutPrefs: {},
      heroItem: { id: "f0" },
      rows: [folderRow],
      rebuildAllTab() {},
      tabs: [
        {
          key: "folder_tab_0",
          items: [...folderRow.result.data.items],
          hasMore: true,
          nextSkip: 1,
          page: 1,
          source: {
            provider: "addon",
            type: "movie",
            addonBaseUrl: "https://addon.test",
            addonId: "a1",
            addonName: "A1",
            catalogId: "c1"
          }
        }
      ],
      navModel: {
        rows: [[...folderExisting]],
        rowNodesByRowKey: new Map([["folder_tab_0", [...folderExisting]]])
      },
      scheduleHomeLazyImageHydration() {},
      invalidateNavigationModel() {},
      buildNavigationModel() {},
      isLegacyTvRuntime: () => false,
      isPerformanceConstrained: () => false
    };

    const loadPromise = folderScreen.loadMoreFollowLayoutRow("folder_tab_0", folderTrack);
    await new Promise((r) => setTimeout(r, 5));
    // Rebuild this.rows (like renderFollowLayout) AND shift folder_tab_0 from index 0 -> 1 before fetch resolves
    const rebuiltFolderRow = {
      ...folderRow,
      result: {
        status: "success",
        data: {
          items: [{ id: "f0", type: "movie", name: "F0" }],
          hasMore: true
        }
      }
    };
    folderScreen.rows = [
      {
        homeCatalogKey: "folder_prepended",
        result: { status: "success", data: { items: [] } }
      },
      rebuiltFolderRow
    ];
    resolveFolderFetch({
      status: "success",
      data: {
        items: [{ id: "f1", type: "movie", name: "F1" }],
        hasMore: false,
        nextSkip: 2
      }
    });
    await loadPromise;

    assert.equal(
      folderScreen.tabs[0].error,
      "",
      "loadMoreFollowLayoutRow must succeed without throwing"
    );
    assert.equal(
      rebuiltFolderRow.result.data.items.length,
      2,
      "liveRowData in rebuilt this.rows must receive merged paginated items"
    );
    assert.equal(folderAppended.length, 1);
    assert.equal(
      folderAppended[0].dataset.rowIndex,
      "1",
      "FolderDetail appended card must use live rowIndex"
    );
    assert.equal(
      folderAppended[0].dataset.navCol,
      "1",
      "FolderDetail appended card must use live navCol"
    );
  } finally {
    globalThis.document = originalDocument;
    globalThis.HTMLElement = originalHTMLElement;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    Router.getCurrent = originalGetCurrent;
    catalogRepository.getCatalog = originalGetCatalog;
    addonRepository.getInstalledAddons = originalGetInstalledAddons;
    LayoutPreferences.get = originalGetLayoutPrefs;
  }
});

test("mergeRefreshedHomeRows and preservePaginatedHomeRow keep paginated pages on background refresh", () => {
  const makeItems = (ids) => ids.map((id) => ({ id, type: "movie", name: `Movie ${id}` }));
  const makeRow = (ids, nextSkip = ids.length) => ({
    homeCatalogKey: "addon1_movie_cat0",
    addonId: "addon1",
    type: "movie",
    catalogId: "cat0",
    result: {
      status: "success",
      data: {
        items: makeItems(ids),
        hasMore: true,
        supportsSkip: true,
        nextSkip
      }
    }
  });

  // Same head -> preserves exact existing row object with all 40 paginated items
  const existing = makeRow(
    Array.from({ length: 40 }, (_, i) => `m${i}`),
    40
  );
  const freshSameHead = makeRow(
    Array.from({ length: 15 }, (_, i) => `m${i}`),
    15
  );
  const mergedSame = mergeRefreshedHomeRows(
    [existing],
    [freshSameHead],
    new Set(["addon1_movie_cat0"]),
    {
      background: true
    }
  );
  assert.equal(mergedSame[0], existing);
  assert.equal(mergedSame[0].result.data.items.length, 40);

  // Pure prepend -> prepends new head items and preserves all 40 paginated items
  const freshPrepend = makeRow(
    ["new_0", "new_1", ...Array.from({ length: 13 }, (_, i) => `m${i}`)],
    15
  );
  const mergedPrepend = preservePaginatedHomeRow(existing, freshPrepend);
  assert.equal(mergedPrepend.result.data.items.length, 42);
  assert.equal(mergedPrepend.result.data.items[0].id, "new_0");
  assert.equal(mergedPrepend.result.data.items[41].id, "m39");
  assert.equal(mergedPrepend.result.data.nextSkip, 42);

  // Reordered page 1 -> keeps fresh page 1 + non-duplicate paginated tail
  const freshReordered = makeRow(["m14", "m13", "m12", "brand_new"], 4);
  const mergedReordered = preservePaginatedHomeRow(existing, freshReordered);
  assert.equal(mergedReordered.result.data.items[0].id, "m14");
  assert.ok(mergedReordered.result.data.items.some((it) => it.id === "m39"));
  assert.ok(mergedReordered.result.data.items.some((it) => it.id === "brand_new"));
});

test("track pagination clears _trackPaginationInFlight when homeLoadToken bumps mid-request", async () => {
  const originalGetCurrent = Router.getCurrent;
  const originalGetCatalog = catalogRepository.getCatalog;
  Router.getCurrent = () => "home";
  try {
    let resolveFetch;
    catalogRepository.getCatalog = () =>
      new Promise((resolve) => {
        resolveFetch = resolve;
      });
    const row0 = {
      homeCatalogKey: "addon1_movie_cat0",
      addonId: "addon1",
      type: "movie",
      catalogId: "cat0",
      result: {
        status: "success",
        data: {
          items: [{ id: "m0", type: "movie", name: "M0" }],
          hasMore: true,
          supportsSkip: true
        }
      }
    };
    const card0 = makeCardNode({ rowIndex: 0, itemIndex: 0, navRow: 0, navCol: 0, itemId: "m0" });
    const track = {
      isConnected: true,
      dataset: { trackRowKey: "addon1_movie_cat0" },
      scrollWidth: 200,
      scrollLeft: 0,
      clientWidth: 200,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: () => [card0]
    };
    const screen = {
      ...createHomeScreenMethods29(),
      layoutMode: "modern",
      homeLoadToken: 1,
      layoutPrefs: {},
      rows: [row0],
      container: { querySelectorAll: () => [track] },
      getRowItemLimit: () => 15,
      teardownModernTrackScrollPagination() {}
    };
    screen.setupModernTrackScrollPagination();
    const handler = screen._trackScrollHandlers.get(track);
    handler.ensureBufferedAhead();
    assert.equal(screen._trackPaginationInFlight.has("addon1_movie_cat0"), true);

    // Background refresh bumps homeLoadToken while fetch is in flight
    screen.homeLoadToken = 2;
    resolveFetch({
      status: "success",
      data: { items: [{ id: "m1", type: "movie", name: "M1" }], hasMore: false }
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(
      screen._trackPaginationInFlight.has("addon1_movie_cat0"),
      false,
      "stale load token must not permanently lock _trackPaginationInFlight"
    );
  } finally {
    Router.getCurrent = originalGetCurrent;
    catalogRepository.getCatalog = originalGetCatalog;
  }
});

test("paused/pending-cleanup video and YouTube iframe trailers cannot reactivate over a newly focused card", () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const messageListeners = [];
  globalThis.window = {
    addEventListener(type, fn) {
      if (type === "message") messageListeners.push(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") {
        const idx = messageListeners.indexOf(fn);
        if (idx >= 0) messageListeners.splice(idx, 1);
      }
    }
  };
  const makeFakeEl = (tag) => {
    const elListeners = {};
    const posted = [];
    const el = {
      tagName: tag.toUpperCase(),
      isConnected: true,
      dataset: {},
      classList: createClassList(),
      children: [],
      parentElement: null,
      paused: false,
      readyState: 3,
      currentTime: 2,
      muted: true,
      contentWindow: { postMessage: (msg) => posted.push(msg) },
      posted,
      setAttribute() {},
      removeAttribute() {},
      play() {
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
      },
      addEventListener(type, fn) {
        (elListeners[type] ||= []).push(fn);
      },
      dispatch(type) {
        (elListeners[type] || []).forEach((fn) => fn());
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        this.firstElementChild = this.children[0] || null;
      },
      querySelector(sel) {
        return this.children.find((c) => c.tagName.toLowerCase() === sel.toLowerCase()) || null;
      },
      closest: () => null
    };
    return el;
  };
  globalThis.document = { createElement: (tag) => makeFakeEl(tag) };

  try {
    const screen = {
      ...createHomeScreenMethods12(),
      ...createHomeScreenMethods13(),
      layoutPrefs: {},
      mountedHomeTrailerLayers: new Set()
    };

    // 1. Video trailer stopped by pauseTrailerLayer must ignore late timeupdate/playing
    const videoLayer = makeFakeEl("div");
    let videoReadyCalls = 0;
    screen.mountTrailerLayer(
      videoLayer,
      { kind: "video", url: "https://example.invalid/a.mp4", muted: false },
      () => {
        videoReadyCalls += 1;
      }
    );
    const vid = videoLayer.querySelector("video");
    screen.pauseTrailerLayer(videoLayer);
    vid.paused = false;
    vid.dispatch("timeupdate");
    vid.dispatch("playing");
    assert.equal(videoLayer.classList.contains("is-active"), false);
    assert.equal(videoReadyCalls, 0);
    assert.equal(vid.paused, true);

    // 2. YouTube iframe stopped by pauseTrailerLayer must ignore late playing state and re-pause
    const iframeLayer = makeFakeEl("div");
    screen.mountTrailerLayer(
      iframeLayer,
      { kind: "youtube", ytId: "xyz", embedUrl: "https://yt/xyz", muted: false },
      () => {}
    );
    const frame = iframeLayer.querySelector("iframe");
    screen.pauseTrailerLayer(iframeLayer);
    const pausesBefore = frame.posted.filter((m) => m.command === "pause").length;
    messageListeners.forEach((fn) =>
      fn({
        source: frame.contentWindow,
        data: {
          source: "nuvio-youtube-proxy",
          type: "state",
          state: { currentTime: 1.5, paused: false, loading: false, controllable: true }
        }
      })
    );
    assert.equal(frame.dataset.ambientTrailerPlaying, "false");
    assert.equal(iframeLayer.classList.contains("is-active"), false);
    assert.ok(frame.posted.filter((m) => m.command === "pause").length > pausesBefore);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test("getHeroSourceFromFocusState, getContinueWatchingItemFromNode, FolderDetail Left guard, and scheduleModernHeroUpdate cancellation", () => {
  const methods06 = createHomeScreenMethods06();
  const methods10 = createHomeScreenMethods10();
  const methods15 = createHomeScreenMethods15();
  const methods17 = createHomeScreenMethods17();
  const methods19 = createHomeScreenMethods19();

  // 1. getHeroSourceFromFocusState resolves by itemIdentity when catalog/CW shifted
  const screen06 = {
    ...methods06,
    layoutPrefs: {},
    rows: [
      {
        homeCatalogKey: "addon1_movie_cat0",
        type: "movie",
        result: {
          status: "success",
          data: {
            items: [
              { id: "m0", type: "movie", name: "M0" },
              { id: "m1", type: "movie", name: "M1" },
              { id: "m2", type: "movie", name: "M2" }
            ]
          }
        }
      }
    ],
    continueWatchingDisplay: [
      { contentId: "cw_new", contentType: "movie", title: "CW New" },
      { contentId: "cw_target", contentType: "movie", title: "CW Target" }
    ],
    continueWatchingRenderedItems: [
      { contentId: "cw_new", contentType: "movie", title: "CW New" },
      { contentId: "cw_target", contentType: "movie", title: "CW Target" }
    ]
  };
  const catalogHero = screen06.getHeroSourceFromFocusState({
    layoutMode: "modern",
    rowKey: "addon1_movie_cat0",
    itemIndex: 0,
    itemIdentity: { itemId: "m2", itemType: "movie" }
  });
  assert.equal(catalogHero?.id, "m2");

  const cwBackHero = screen06.getHeroSourceFromFocusState({
    layoutMode: "modern",
    rowKey: "continue_watching",
    itemIndex: 0,
    itemIdentity: { itemId: "cw_target", itemType: "movie" }
  });
  assert.equal(cwBackHero?.id, "cw_target");

  // 2. getContinueWatchingItemFromNode resolves by itemId when CW shifted before deferred render
  const shiftedCwCard = makeCardNode({
    cwIndex: 0,
    itemId: "cw_target",
    itemType: "movie",
    itemTitle: "CW Target"
  });
  const cwItem = screen06.getContinueWatchingItemFromNode(shiftedCwCard);
  assert.equal(cwItem?.contentId, "cw_target");

  // 3. Pressing Left at col 0 when no sidebar exists (FolderDetail follow-layout) must NOT trap sidebarExpanded=true
  const card0 = makeCardNode({ navRow: 0, navCol: 0, focused: true, itemId: "f0" });
  const folderLikeScreen = {
    ...methods15,
    ...methods19,
    layoutMode: "modern",
    layoutPrefs: { modernSidebar: true },
    sidebarExpanded: false,
    navModel: { rows: [[card0]], sidebar: [] },
    container: { querySelector: () => null },
    lastMainFocus: card0,
    hasExternalViewportScrollSinceFocus: false,
    getCurrentFocusedNode: () => card0,
    isMainNode: () => true,
    isSidebarNode: () => false,
    shouldSuspendModernViewportFocusSync: () => false,
    isNodeWithinMainViewport: () => true,
    focusNode: () => false
  };
  folderLikeScreen.handleHomeDpad({ keyCode: 37, repeat: false, preventDefault() {} });
  assert.equal(folderLikeScreen.sidebarExpanded, false);

  // 4. scheduleModernHeroUpdate cancels pending hero timer before returning on empty/same hero
  let cancelledPending = 0;
  const heroScreen = {
    ...methods10,
    layoutMode: "modern",
    heroItem: {
      id: "same_1",
      type: "movie",
      name: "Same",
      description: "Desc",
      genres: ["Action"],
      background: "bg.jpg"
    },
    getNodeHeroSource: () => ({
      id: "same_1",
      type: "movie",
      name: "Same",
      description: "Desc",
      genres: ["Action"],
      background: "bg.jpg",
      heroMetaEnriched: true
    }),
    cancelPendingHeroFocus() {
      cancelledPending += 1;
    },
    syncCollectionHeroMedia() {},
    container: { querySelector: () => null }
  };
  heroScreen.scheduleModernHeroUpdate(card0);
  assert.equal(cancelledPending, 1);

  // 5. startModernVerticalFastScroll when clamped & idle must NOT cancel pending _mainVertRaf or scroll animation
  let cancelledScrollAnim = 0;
  const boundaryScreen = {
    ...methods17,
    layoutMode: "modern",
    modernVerticalFastScrollState: null,
    _mainVertRaf: 777,
    container: {
      querySelector: () => ({
        isConnected: true,
        scrollTop: 600,
        clientHeight: 600,
        scrollHeight: 1200
      })
    },
    shouldUseImmediateFocusScroll: () => false,
    canModernFastScroll: () => false,
    cancelModernCameraFollow() {
      cancelledScrollAnim += 1;
    },
    cancelScrollAnimation() {
      cancelledScrollAnim += 1;
    }
  };
  assert.equal(boundaryScreen.startModernVerticalFastScroll(1), false);
  assert.equal(boundaryScreen._mainVertRaf, 777);
  assert.equal(cancelledScrollAnim, 0);
});

test("video trailers tear down immediately after focus moves, clear competing layers, handle mid-playback failure, and cancel/evict stale prefetches", async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {}
  };
  const makeFakeEl = (tag) => {
    const elListeners = {};
    const el = {
      tagName: tag.toUpperCase(),
      isConnected: true,
      dataset: {},
      classList: createClassList(),
      children: [],
      parentElement: null,
      paused: false,
      autoplay: true,
      readyState: 4,
      currentTime: 2,
      muted: true,
      setAttribute() {},
      removeAttribute() {},
      play() {
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
      },
      load() {},
      addEventListener(type, fn) {
        (elListeners[type] ||= []).push(fn);
      },
      removeEventListener(type, fn) {
        if (elListeners[type]) {
          elListeners[type] = elListeners[type].filter((entry) => entry !== fn);
        }
      },
      dispatch(type) {
        (elListeners[type] || []).forEach((fn) => fn());
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        this.firstElementChild = this.children[0] || null;
      },
      querySelector(sel) {
        return this.children.find((c) => c.tagName.toLowerCase() === sel.toLowerCase()) || null;
      },
      querySelectorAll(sel) {
        return this.children.filter((c) => c.tagName.toLowerCase() === sel.toLowerCase());
      },
      closest: () => null,
      set innerHTML(val) {
        if (val === "") {
          this.children.length = 0;
          this.firstElementChild = null;
        }
      }
    };
    return el;
  };
  globalThis.document = { createElement: (tag) => makeFakeEl(tag) };

  try {
    let heroTrailerActiveCalls = [];
    const screen = {
      ...createHomeScreenMethods12(),
      ...createHomeScreenMethods13(),
      layoutPrefs: {},
      lastHomeInputAt: Date.now(),
      mountedHomeTrailerLayers: new Set(),
      shouldUseImmediateFocusScroll: () => false,
      setHeroTrailerActive(active) {
        heroTrailerActiveCalls.push(Boolean(active));
      }
    };

    // 1. scheduleTrailerLayerCleanup tears down <video> on next tick even while lastHomeInputAt is fresh (active scrolling).
    const heroLayer = makeFakeEl("div");
    heroLayer.classList.add("home-hero-trailer-layer");
    screen.mountTrailerLayer(heroLayer, {
      kind: "video",
      url: "https://example.invalid/a.mp4",
      muted: true
    });
    assert.ok(heroLayer.querySelector("video"));
    screen.lastHomeInputAt = Date.now();
    screen.scheduleTrailerLayerCleanup(heroLayer);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      heroLayer.querySelector("video"),
      null,
      "<video> layer must not stay mounted behind 2400ms iframe cleanup timer"
    );

    // 2. Mounting into a second layer clears any other mounted trailer layer so two decoders never coexist.
    const layerA = makeFakeEl("div");
    const layerB = makeFakeEl("div");
    screen.mountTrailerLayer(layerA, {
      kind: "video",
      url: "https://example.invalid/a.mp4",
      muted: true
    });
    assert.ok(layerA.querySelector("video"));
    screen.mountTrailerLayer(layerB, {
      kind: "video",
      url: "https://example.invalid/b.mp4",
      muted: true
    });
    assert.equal(
      layerA.querySelector("video"),
      null,
      "mounting layerB must tear down layerA first"
    );
    assert.ok(layerB.querySelector("video"));
    screen.clearHomeTrailerLayers();

    // 3. Fatal video error AFTER activation must dismiss frozen hero trailer cleanly instead of leaving a dead frame.
    heroTrailerActiveCalls = [];
    screen.mountTrailerLayer(heroLayer, {
      kind: "video",
      url: "https://example.invalid/c.mp4",
      muted: true
    });
    const activeVid = heroLayer.querySelector("video");
    activeVid.dispatch("playing");
    assert.equal(heroLayer.classList.contains("is-active"), true);
    activeVid.dispatch("error");
    assert.equal(heroLayer.querySelector("video"), null, "failed active video must be cleared");
    assert.equal(
      heroTrailerActiveCalls.at(-1),
      false,
      "hero trailer active flag must be reset on video failure"
    );

    // 4. Stale/aborted prefetch evicts null from focusedPosterTrailerSourcePromises so revisit resolves cleanly.
    let lookupCalls = 0;
    let releaseFirstLookup;
    const prefetchScreen = {
      ...createHomeScreenMethods13(),
      focusedPosterFlowToken: 1,
      isExpandablePosterNode: () => true,
      isCollectionFolderNode: () => false,
      getFocusedPosterFlowKey: () => "movie:tt999",
      getNodeHeroSource: () => ({ id: "tt999", type: "movie", name: "Test" }),
      getTrailerSourceForItem(_item, { signal }) {
        lookupCalls += 1;
        if (lookupCalls === 1) {
          return new Promise((resolve) => {
            releaseFirstLookup = () =>
              resolve(
                signal?.aborted ? null : { kind: "video", url: "https://example.invalid/late.mp4" }
              );
          });
        }
        return Promise.resolve({ kind: "video", url: "https://example.invalid/revisit.mp4" });
      }
    };
    const fakeNode = makeCardNode({ itemId: "tt999", focused: true });
    const firstPromise = prefetchScreen.prefetchFocusedPosterTrailer(fakeNode, { flowToken: 1 });
    prefetchScreen.focusedPosterPrefetchAbortController.abort();
    prefetchScreen.focusedPosterFlowToken = 2;

    // Immediate revisit before first promise settles must ignore the aborted cached promise and fetch fresh.
    const revisitResult = await prefetchScreen.prefetchFocusedPosterTrailer(fakeNode, {
      flowToken: 2
    });
    assert.equal(revisitResult?.url, "https://example.invalid/revisit.mp4");
    releaseFirstLookup();
    assert.equal(await firstPromise, null);

    // 5. pauseActiveTrailerLayersForNavigation schedules immediate <video> teardown even without focusNode (e.g. fast scroll start).
    screen.mountTrailerLayer(heroLayer, {
      kind: "video",
      url: "https://example.invalid/d.mp4",
      muted: true
    });
    heroLayer.classList.add("is-active");
    screen.pauseActiveTrailerLayersForNavigation();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      heroLayer.querySelector("video"),
      null,
      "pauseActiveTrailerLayersForNavigation must release <video> immediately"
    );

    // 6. scheduleFocusedPosterFlow enforces >=650ms quiet dwell floor so rapid scrolling does not fire /trailer prefetch at 150ms.
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const scheduledDelays = [];
    const scheduledMap = new Map();
    let timerSeq = 1;
    globalThis.setTimeout = (fn, ms = 0) => {
      const id = timerSeq++;
      scheduledDelays.push(Number(ms || 0));
      scheduledMap.set(id, fn);
      return id;
    };
    globalThis.clearTimeout = (id) => {
      scheduledMap.delete(id);
    };
    try {
      let prefetched = 0;
      const scrollScreen = {
        ...createHomeScreenMethods15(),
        layoutMode: "modern",
        layoutPrefs: {
          focusedPosterBackdropExpandDelaySeconds: 1,
          focusedPosterBackdropExpandEnabled: true,
          focusedPosterBackdropTrailerEnabled: true
        },
        lastHomeInputAt: Date.now(),
        focusedPosterFlowToken: 1,
        cancelFocusedPosterFlow() {
          this.focusedPosterFlowToken += 1;
        },
        clearFocusedPosterFlowState() {},
        collapseFocusedPoster() {},
        isCollectionFolderNode: () => false,
        isExpandablePosterNode: () => true,
        getFocusedPosterFlowConfig: () => ({
          shouldExpand: true,
          shouldPreviewTrailer: true,
          trailerTarget: "hero_media"
        }),
        getFocusedPosterFlowKey: () => "movie:tt123",
        getCurrentFocusedNode: () => fakeNode,
        isModernVerticalScrollActive: () => false,
        isModernHydrationScrollActive: () => false,
        prefetchFocusedPosterTrailer() {
          prefetched += 1;
        }
      };
      scrollScreen.scheduleFocusedPosterFlow(fakeNode);
      assert.ok(
        scheduledDelays[0] >= 650,
        `prefetch delay must enforce >=650ms dwell floor even with 1s expand delay, got ${scheduledDelays[0]}`
      );
      // Even if the timer fires while input is still within quiet window, it must defer rather than fire immediately.
      const firstPrefetchFn = scheduledMap.get(1);
      scrollScreen.lastHomeInputAt = Date.now();
      firstPrefetchFn?.();
      assert.equal(prefetched, 0, "must not prefetch while lastHomeInputAt is within quiet window");
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }

    // 7. pauseActiveTrailerLayersForNavigation & refreshPendingHomeTrailerCleanup reset hero trailer active flag on video drop,
    //    and syncCollectionHeroMedia refuses to reuse a video marked __nuvioTrailerVideoDrop.
    heroTrailerActiveCalls = [];
    screen.mountTrailerLayer(heroLayer, {
      kind: "video",
      url: "https://example.invalid/e.mp4",
      muted: true
    });
    heroLayer.classList.add("is-active");
    screen.pauseActiveTrailerLayersForNavigation();
    assert.equal(
      heroTrailerActiveCalls.at(-1),
      false,
      "pauseActiveTrailerLayersForNavigation must reset hero trailer active flag when dropping hero video"
    );
    await new Promise((r) => setTimeout(r, 20));

    heroTrailerActiveCalls = [];
    screen.collectionHeroMediaKey = "col1:f1:https://example.invalid/col.mp4";
    screen.mountTrailerLayer(heroLayer, {
      kind: "video",
      url: "https://example.invalid/col.mp4",
      muted: true
    });
    heroLayer.classList.add("is-active");
    screen.refreshPendingHomeTrailerCleanup();
    assert.equal(
      heroTrailerActiveCalls.at(-1),
      false,
      "refreshPendingHomeTrailerCleanup must reset hero trailer active flag when dropping hero video"
    );
    const droppingVideo = heroLayer.querySelector("video");
    assert.equal(droppingVideo?.__nuvioTrailerVideoDrop, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      screen.collectionHeroMediaKey,
      "",
      "clearing hero layer resets collectionHeroMediaKey"
    );

    // 8. Fatal hero video error evicts dead flowKey from focusedPosterTrailerSourcePromises and updates heroTrailerPlaybackState on fallback.
    screen.focusedPosterTrailerSourcePromises = new Map([
      ["movie:ttFail", Promise.resolve({ kind: "video", url: "https://example.invalid/dead.mp4" })]
    ]);
    screen.heroTrailerPlaybackState = {
      key: "movie:ttFail",
      source: {
        kind: "video",
        url: "https://example.invalid/dead.mp4",
        fallbackYoutube: { kind: "youtube", ytId: "fbYt1234567", embedUrl: "https://yt.test/embed" }
      }
    };
    screen.mountTrailerLayer(heroLayer, screen.heroTrailerPlaybackState.source);
    const deadVid = heroLayer.querySelector("video");
    deadVid.dispatch("error");
    assert.equal(
      screen.focusedPosterTrailerSourcePromises.has("movie:ttFail"),
      false,
      "fatal video error must evict dead cached source promise"
    );
    assert.equal(
      screen.heroTrailerPlaybackState?.source?.kind,
      "youtube",
      "fallback mount must update heroTrailerPlaybackState.source to YouTube fallback"
    );
    screen.clearHomeTrailerLayers();

    // 9. activateFocusedPosterFlow waits for input quiet window even when expand delay is 0.
    let activatePrefetches = 0;
    const zeroDelayNode = makeCardNode({ itemId: "ttZero", focused: true });
    const activateScreen = {
      ...createHomeScreenMethods14(),
      layoutPrefs: {
        focusedPosterBackdropExpandDelaySeconds: 0,
        focusedPosterBackdropExpandEnabled: true,
        focusedPosterBackdropTrailerEnabled: true
      },
      focusedPosterFlowToken: 5,
      lastHomeInputAt: Date.now(),
      isExpandablePosterNode: () => true,
      isCollectionFolderNode: () => false,
      getFocusedPosterFlowConfig: () => ({
        shouldExpand: false,
        shouldPreviewTrailer: true,
        trailerTarget: "hero_media"
      }),
      getFocusedPosterTrailerDelayMs: () => 0,
      isModernVerticalScrollActive: () => false,
      isModernHydrationScrollActive: () => false,
      prefetchFocusedPosterTrailer() {
        activatePrefetches += 1;
        return Promise.resolve(null);
      }
    };
    const activatePromise = activateScreen.activateFocusedPosterFlow(zeroDelayNode, 5);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      activatePrefetches,
      0,
      "activateFocusedPosterFlow must not fire prefetch while lastHomeInputAt is within quiet window"
    );
    activateScreen.focusedPosterFlowToken = 6;
    await activatePromise;
    assert.equal(activatePrefetches, 0, "cancelled flow must exit without prefetching");
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});
