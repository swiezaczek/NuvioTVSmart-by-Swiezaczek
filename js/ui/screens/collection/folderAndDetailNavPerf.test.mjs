import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export \* from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export \{[\s\S]*?\};\r?\n/gm, "")
    .replace(/^export /gm, "");

const [
  folder01Src,
  folder03Src,
  folder04Src,
  folder05Src,
  detail07Src,
  detail08Src,
  detail16Src,
  detail22Src,
  detail27Src,
  css40Src,
  css41Src
] = await Promise.all([
  readFile(
    new URL("./folderDetailScreenMethods-01-get-route-state-key.js", import.meta.url),
    "utf8"
  ),
  readFile(new URL("./folderDetailScreenMethods-03-render.js", import.meta.url), "utf8"),
  readFile(
    new URL("./folderDetailScreenMethods-04-load-more-follow-layout-row.js", import.meta.url),
    "utf8"
  ),
  readFile(new URL("./folderDetailScreenMethods-05-on-key-down.js", import.meta.url), "utf8"),
  readFile(
    new URL("../detail/metaDetailsScreenMethods-07-merge-stream-items.js", import.meta.url),
    "utf8"
  ),
  readFile(
    new URL(
      "../detail/metaDetailsScreenMethods-08-render-external-ratings-row.js",
      import.meta.url
    ),
    "utf8"
  ),
  readFile(
    new URL("../detail/metaDetailsScreenMethods-16-render-comments-section.js", import.meta.url),
    "utf8"
  ),
  readFile(
    new URL(
      "../detail/metaDetailsScreenMethods-22-get-horizontal-track-scroll-left.js",
      import.meta.url
    ),
    "utf8"
  ),
  readFile(
    new URL("../detail/metaDetailsScreenMethods-27-on-pointer-move.js", import.meta.url),
    "utf8"
  ),
  readFile(new URL("../../../../css/components-40.css", import.meta.url), "utf8"),
  readFile(new URL("../../../../css/components-41.css", import.meta.url), "utf8")
]);

function loadFactory(source, factoryName, internals, globals = {}) {
  const sandbox = {
    internals,
    console,
    Date,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Math,
    Set,
    Map,
    WeakMap,
    Promise,
    setTimeout,
    clearTimeout,
    ...globals
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`${stripModule(source)}\nglobalThis.__factory = ${factoryName};`, sandbox);
  return sandbox.__factory;
}

function createFakeTimers() {
  let seq = 0;
  const timers = new Map();
  return {
    timers,
    setTimeout(fn, delay) {
      const id = ++seq;
      timers.set(id, { fn, delay: Number(delay || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    flushAll() {
      const entries = Array.from(timers.entries());
      timers.clear();
      entries.forEach(([, entry]) => entry.fn());
    },
    flushOne() {
      const first = timers.entries().next();
      if (first.done) {
        return false;
      }
      const [id, entry] = first.value;
      timers.delete(id);
      entry.fn();
      return true;
    }
  };
}

test("FolderDetail setupModernTrackScrollPagination debounces scroll, gates on active scroll animation, caches row lookup, and does not run synchronously on bind", () => {
  const fakeTimers = createFakeTimers();
  let scrollAnimationActive = true;
  let loadMoreCalls = 0;
  let findCalls = 0;
  const listeners = new Map();

  const card = { offsetWidth: 200 };
  const track = {
    isConnected: true,
    dataset: { trackRowKey: "row_0" },
    clientWidth: 1000,
    scrollWidth: 1400,
    scrollLeft: 300,
    querySelectorAll: () => [card],
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    }
  };

  const rows = [
    {
      homeCatalogKey: "row_0",
      folderTabIndex: 0,
      result: { status: "success", data: { items: [{ id: "1" }], hasMore: true } }
    }
  ];
  const origFind = rows.find.bind(rows);
  rows.find = (...args) => {
    findCalls += 1;
    return origFind(...args);
  };

  const factory = loadFactory(
    folder03Src,
    "createFolderDetailScreenMethods03",
    {
      Router: { getCurrent: () => "folderDetail" },
      ScreenUtils: { indexFocusables() {}, routeEnterClass: () => "" },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
      HomeScreen: {
        teardownModernTrackScrollPagination() {
          this._trackScrollHandlers?.clear?.();
        },
        isScrollAnimationActive: () => scrollAnimationActive
      }
    },
    {
      MODERN_HOME_CONSTANTS: {
        trackPaginationIdleMs: 160,
        trackPaginationPrefetchDelayMs: 40,
        trackPaginationPrefetchDwellConstrainedMs: 400,
        trackPaginationLoadAheadItems: 4
      },
      hasMountedHomeDom: () => false,
      updateHomeDom: () => false,
      shouldDeferHomeRowImages: () => true,
      setTimeout: fakeTimers.setTimeout,
      clearTimeout: fakeTimers.clearTimeout
    }
  );

  const screen = Object.assign(Object.create(factory()), {
    useHomeFollowLayout: true,
    rows,
    tabs: [
      {
        key: "row_0",
        isAllTab: false,
        loading: false,
        hasMore: true,
        error: "",
        items: [{ id: "1" }]
      }
    ],
    _trackScrollHandlers: new Map(),
    _trackPaginationInFlight: new Set(),
    _trackPaginationFailed: new Set(),
    container: {
      querySelectorAll: (sel) => (sel === ".home-modern-row .home-track" ? [track] : [])
    },
    loadMoreFollowLayoutRow() {
      loadMoreCalls += 1;
    }
  });

  screen.setupModernTrackScrollPagination();
  assert.equal(loadMoreCalls, 0, "must not invoke loadMore synchronously on bind");
  assert.equal(findCalls, 1, "rowData should be resolved once at bind time");

  const onScroll = listeners.get("scroll");
  assert.equal(typeof onScroll, "function");

  // Rapid scroll events should collapse into one debounced timer without reading layout synchronously.
  onScroll();
  onScroll();
  onScroll();
  assert.equal(fakeTimers.timers.size, 1);
  assert.equal(loadMoreCalls, 0);

  // While x-axis scroll animation is active, runWhenIdle must reschedule (32ms) and not paginate.
  fakeTimers.flushAll();
  assert.equal(
    loadMoreCalls,
    0,
    "must skip pagination while horizontal scroll animation is active"
  );
  assert.equal(fakeTimers.timers.size, 1);

  // Once animation settles, pagination fires without re-scanning this.rows.find.
  scrollAnimationActive = false;
  fakeTimers.flushAll();
  assert.equal(loadMoreCalls, 1);
  assert.equal(findCalls, 1, "cached rowData/tabIndex must avoid this.rows.find on scroll");

  // cancelPending must clear any queued timer.
  onScroll();
  assert.equal(fakeTimers.timers.size, 1);
  screen._trackScrollHandlers.get(track).cancelPending();
  assert.equal(fakeTimers.timers.size, 0);
});

test("FolderDetail renderFollowLayout uses HomeScreen.getRowItemLimit, loadMore uses lazy images + incremental navModel + skips rebuildAllTab, and enrichCurrentHeroAsync passes includeCredits:false", async () => {
  const capturedRenderArgs = [];
  const createCardCalls = [];
  const registeredNodes = [];
  let indexFocusablesCalls = 0;
  let buildNavCalls = 0;
  let lazyHydrateCalls = 0;
  let rebuildAllTabCalls = 0;
  const fetchEnrichmentArgs = [];

  const folder03Factory = loadFactory(
    folder03Src,
    "createFolderDetailScreenMethods03",
    {
      Router: { getCurrent: () => "folderDetail" },
      ScreenUtils: { indexFocusables() {}, routeEnterClass: () => "" },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
      HomeScreen: {
        getRowItemLimit: () => 12,
        captureCurrentContentFocusState: () => null,
        cancelModernCameraFollow() {},
        teardownModernTrackScrollPagination() {},
        cancelFocusedPosterFlow() {},
        buildNavigationModel() {},
        bindHomeViewportEvents() {},
        applyCachedModernPortraitPosterMetrics() {},
        restoreModernFocusState: () => false,
        applyHeroToDom() {},
        ensureHomeTruncationObservers() {},
        scheduleHomeTruncationUpdate() {},
        scheduleHomeLazyImageHydration() {
          lazyHydrateCalls += 1;
        }
      },
      buildModernHomeSizingStyle: () => "",
      buildModernHeroPresentation: () => ({}),
      createPosterCardMarkup: () => "",
      createSeeAllCardMarkup: () => "",
      escapeAttribute: (v) => String(v || ""),
      escapeHtml: (v) => String(v || ""),
      formatCatalogRowTitle: (v) => String(v || ""),
      renderContinueWatchingSection: () => "",
      renderModernHomeLayout: (args) => {
        capturedRenderArgs.push(args);
        return {
          markup: "<section></section>",
          domMarkup: "<section></section>",
          catalogSeeAllMap: new Map(),
          rowMarkups: new Map()
        };
      },
      buildFolderSourceRows: () => [
        {
          homeCatalogKey: "row_0",
          folderTabIndex: 0,
          result: { status: "success", data: { items: [{ id: "m1" }] } }
        }
      ]
    },
    {
      MODERN_HOME_CONSTANTS: { trackPaginationIdleMs: 160 },
      hasMountedHomeDom: () => false,
      updateHomeDom: () => false,
      shouldDeferHomeRowImages: () => false
    }
  );

  const renderScreen = Object.assign(Object.create(folder03Factory()), {
    useHomeFollowLayout: true,
    tabs: [],
    layoutPrefs: {},
    container: {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => []
    },
    restoreFocus() {}
  });
  renderScreen.renderFollowLayout();
  assert.equal(
    capturedRenderArgs[0].rowItemLimit,
    12,
    "renderFollowLayout must use HomeScreen.getRowItemLimit()"
  );
  assert.equal(
    capturedRenderArgs[0].shouldDeferRowImages(0, "row_0", ""),
    true,
    "TV follow-layout rows must defer images"
  );
  assert.equal(lazyHydrateCalls, 1, "renderFollowLayout must schedule lazy image hydration");

  // Test loadMoreFollowLayoutRow + enrichCurrentHeroAsync
  const folder04Factory = loadFactory(
    folder04Src,
    "createFolderDetailScreenMethods04",
    {
      Router: { getCurrent: () => "folderDetail" },
      ScreenUtils: {
        indexFocusables() {
          indexFocusablesCalls += 1;
        }
      },
      LayoutPreferences: { get: () => ({ posterCardCornerRadiusDp: 12 }) },
      TmdbService: { ensureTmdbId: async () => 555 },
      TmdbSettingsStore: { get: () => ({ language: "pl-PL" }) },
      TmdbMetadataService: {
        fetchEnrichment: async (opts) => {
          fetchEnrichmentArgs.push(opts);
          return { title: "Demo" };
        }
      },
      HomeScreen: {
        getRowItemLimit: () => 2,
        buildNavigationModel() {
          buildNavCalls += 1;
        },
        invalidateNavigationModel() {},
        scheduleHomeLazyImageHydration() {
          lazyHydrateCalls += 1;
        },
        mergeHeroIntoCatalogState() {},
        applyHeroToDom() {}
      },
      createPosterCardMarkup: (...args) => {
        createCardCalls.push(args);
        return `<article class="home-content-card focusable"></article>`;
      },
      firstNonEmpty: (...vals) => vals.find(Boolean) || "",
      hasTmdbItemId: () => true,
      buildEnrichedTmdbItem: (hero) => hero,
      fetchSourceItems: async () => ({
        items: [
          { id: "tt3", type: "movie", name: "Three" },
          { id: "tt4", type: "movie", name: "Four" },
          { id: "tt5", type: "movie", name: "Five" }
        ],
        hasMore: true,
        page: 2,
        nextSkip: 5
      })
    },
    {
      registerHomeDomNodes: (nodes) => registeredNodes.push(...nodes),
      document: {
        createRange: () => ({
          createContextualFragment: () => {
            const c1 = { dataset: {}, closest: () => track };
            const c2 = { dataset: {}, closest: () => track };
            return {
              cards: [c1, c2],
              querySelectorAll: () => [c1, c2]
            };
          }
        })
      }
    }
  );

  const existingCard0 = { dataset: {}, closest: () => track };
  const existingCard1 = { dataset: {}, closest: () => track };
  const mountedCards = [existingCard0, existingCard1];
  const track = {
    isConnected: true,
    querySelectorAll: () => mountedCards,
    appendChild(frag) {
      mountedCards.push(...frag.cards);
    }
  };
  const rowNodesMap = new Map([["row_0", [existingCard0, existingCard1]]]);
  const loadScreen = Object.assign(Object.create(folder04Factory()), {
    useHomeFollowLayout: true,
    folderLoadToken: 1,
    layoutPrefs: {},
    watchedTitleIds: new Set(),
    _trackPaginationInFlight: new Set(),
    _trackPaginationFailed: new Set(),
    navModel: { rows: [[existingCard0, existingCard1]], rowNodesByRowKey: rowNodesMap },
    rows: [
      {
        homeCatalogKey: "row_0",
        folderTabIndex: 0,
        type: "movie",
        result: {
          status: "success",
          data: {
            items: [
              { id: "tt1", type: "movie", name: "One" },
              { id: "tt2", type: "movie", name: "Two" }
            ],
            hasMore: true
          }
        }
      }
    ],
    tabs: [
      {
        key: "row_0",
        isAllTab: false,
        loading: false,
        hasMore: true,
        page: 1,
        nextSkip: 2,
        source: {},
        items: [
          { id: "tt1", type: "movie", name: "One" },
          { id: "tt2", type: "movie", name: "Two" }
        ]
      }
    ],
    rebuildAllTab() {
      rebuildAllTabCalls += 1;
    }
  });

  await loadScreen.loadMoreFollowLayoutRow("row_0", track);
  assert.equal(createCardCalls.length, 2, "pagination must append bounded chunkSize cards");
  assert.equal(createCardCalls[0][9], true, "pagination must pass useLazyImage=true");
  assert.equal(
    indexFocusablesCalls,
    0,
    "incremental pagination must NOT call ScreenUtils.indexFocusables"
  );
  assert.equal(
    buildNavCalls,
    0,
    "incremental pagination must NOT call full HomeScreen.buildNavigationModel"
  );
  assert.equal(rebuildAllTabCalls, 0, "follow-layout pagination must skip rebuildAllTab");
  assert.equal(
    loadScreen.navModel.rows[0].length,
    4,
    "new cards must be appended incrementally to navModel.rows"
  );
  assert.equal(
    registeredNodes.length,
    2,
    "appended cards must be registered with registerHomeDomNodes"
  );
  assert.equal(lazyHydrateCalls, 2, "pagination must trigger scheduleHomeLazyImageHydration");

  // Verify enrichCurrentHeroAsync passes includeCredits: false
  loadScreen.heroItem = { id: "tmdb:555", type: "movie", name: "Hero" };
  loadScreen.heroFocusToken = 1;
  await loadScreen.enrichCurrentHeroAsync(loadScreen.heroItem, 1);
  assert.equal(fetchEnrichmentArgs.length, 1);
  assert.equal(
    fetchEnrichmentArgs[0].includeCredits,
    false,
    "FolderDetail hero enrichment must pass includeCredits: false"
  );
});

test("FolderDetail captureRouteState/Back flush deferred native focus, cleanup cancels deferred focus & lazy-image timers, and syncWatchedBadgesInDom patches badges in-place", () => {
  let flushCalls = 0;
  let cancelCalls = 0;
  let cancelDirectCommitOpts = null;
  let insertedBadgeHtml = "";
  const cancelledRafs = [];
  const clearedTimers = [];

  const f01 = loadFactory(
    folder01Src,
    "createFolderDetailScreenMethods01",
    {
      Router: { getCurrent: () => "folderDetail" },
      ScreenUtils: { show() {} },
      HomeScreen: {
        flushDeferredNativeFocus() {
          flushCalls += 1;
        },
        captureCurrentContentFocusState: () => null
      },
      isTitleItemWatched: (item, set) => Boolean(set?.has?.(item.id)),
      renderTitleWatchedBadge: () => '<span class="title-watched-badge"></span>'
    },
    {
      HTMLElement: class HTMLElement {},
      document: { activeElement: null }
    }
  );
  const f05 = loadFactory(
    folder05Src,
    "createFolderDetailScreenMethods05",
    {
      Router: { back() {} },
      ScreenUtils: { hide() {} },
      HomeScreen: {
        flushDeferredNativeFocus() {
          flushCalls += 1;
        },
        cancelDeferredNativeFocus() {
          cancelCalls += 1;
        },
        cancelHomeLazyImageDirectCommits(opts) {
          cancelDirectCommitOpts = opts;
        }
      },
      isBackEvent: () => false
    },
    {
      cancelAnimationFrame: (id) => cancelledRafs.push(id),
      clearTimeout: (id) => clearedTimers.push(id)
    }
  );

  const brandAnchor = {
    insertAdjacentHTML(_pos, html) {
      insertedBadgeHtml = html;
    }
  };
  const wrap = {
    querySelector: (sel) => (sel === ".home-poster-expanded-brand" ? brandAnchor : null)
  };
  const card = {
    dataset: { itemId: "tt42", itemType: "movie" },
    querySelector: (sel) => (sel.includes(".home-poster-frame") ? wrap : null)
  };

  const screen = Object.assign(Object.create({ ...f01(), ...f05() }), {
    useHomeFollowLayout: true,
    watchedTitleIds: new Set(["tt42"]),
    tabs: [{ items: [{ id: "tt42", type: "movie" }] }],
    homeLazyImageHydrationRaf: 101,
    homeLazyImageCommitRaf: 102,
    homeViewportSettleHydrationTimer: 201,
    homeLazyImageHydrationSettleTimer: 202,
    homeLazyImageNeighborTimer: 203,
    homeLazyImageQuietPrefetchTimer: 204,
    homeLazyImageCommitQueue: [{ img: {} }],
    homeLazyImageHydrationIndex: [{}],
    homeLazyImageEntriesByRow: new Map(),
    homeLazyImageEntriesIndexRef: {},
    hydratedHomeLazyRows: new Set(["row_0"]),
    lastHomeLazyImageHydrationAnchorRow: {},
    pendingHomeLazyImageAnchor: {},
    container: {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes(".home-content-card") ? [card] : []),
      contains: () => false
    }
  });

  screen.captureRouteState();
  assert.equal(flushCalls, 1, "captureRouteState must flush deferred native focus");
  screen.consumeBackRequest();
  assert.equal(flushCalls, 2, "consumeBackRequest must flush deferred native focus before Back");
  const patched = screen.syncWatchedBadgesInDom();
  assert.equal(patched, true);
  assert.ok(
    insertedBadgeHtml.includes("title-watched-badge"),
    "watched badge must be patched in-place"
  );
  screen.cleanup();
  assert.equal(flushCalls, 2, "cleanup must NOT flush native focus onto a dying/hiding screen");
  assert.equal(cancelCalls, 1, "cleanup must cancel deferred native focus");
  assert.deepEqual(
    cancelledRafs,
    [101, 102],
    "cleanup must cancel lazy-image hydration & commit rAFs"
  );
  assert.deepEqual(
    clearedTimers,
    [201, 202, 203, 204],
    "cleanup must clear all lazy-image settle/neighbor/quiet-prefetch timers"
  );
  assert.equal(cancelDirectCommitOpts?.restorePending, false);
  assert.equal(screen.homeLazyImageCommitQueue.length, 0);
  assert.equal(screen.hydratedHomeLazyRows, null);
  assert.equal(screen.homeLazyImageEntriesByRow, null);
  assert.equal(screen.homeLazyImageEntriesIndexRef, null);
  assert.equal(screen.homeLazyImageHydrationIndex, null);
  assert.equal(screen.lastHomeLazyImageHydrationAnchorRow, null);
  assert.equal(screen.pendingHomeLazyImageAnchor, null);
});

test("FolderDetail setupModernTrackScrollPagination prunes disconnected track handlers and cancels their pending timers", () => {
  let detachedRemoved = 0;
  let detachedCancelled = 0;
  const detachedTrack = {
    isConnected: false,
    dataset: { trackRowKey: "old_row" },
    removeEventListener() {
      detachedRemoved += 1;
    }
  };
  const detachedHandler = () => {};
  detachedHandler.cancelPending = () => {
    detachedCancelled += 1;
  };
  const liveTrack = {
    isConnected: true,
    dataset: { trackRowKey: "live_row" },
    addEventListener() {}
  };

  const factory = loadFactory(
    folder03Src,
    "createFolderDetailScreenMethods03",
    {
      Router: { getCurrent: () => "folderDetail" },
      ScreenUtils: { indexFocusables() {}, routeEnterClass: () => "" },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
      HomeScreen: {
        teardownModernTrackScrollPagination() {},
        isScrollAnimationActive: () => false
      }
    },
    {
      MODERN_HOME_CONSTANTS: { trackPaginationIdleMs: 160 },
      hasMountedHomeDom: () => false,
      updateHomeDom: () => false,
      shouldDeferHomeRowImages: () => true
    }
  );

  const screen = Object.assign(Object.create(factory()), {
    useHomeFollowLayout: true,
    rows: [{ homeCatalogKey: "live_row", folderTabIndex: 0 }],
    tabs: [{ key: "live_row", isAllTab: false, items: [] }],
    _trackScrollHandlers: new Map([[detachedTrack, detachedHandler]]),
    container: {
      querySelectorAll: (sel) => (sel === ".home-modern-row .home-track" ? [liveTrack] : [])
    }
  });

  screen.setupModernTrackScrollPagination();
  assert.equal(detachedRemoved, 1, "disconnected track scroll listener must be removed");
  assert.equal(detachedCancelled, 1, "disconnected track pending timers must be cancelled");
  assert.equal(screen._trackScrollHandlers.has(detachedTrack), false);
  assert.equal(screen._trackScrollHandlers.has(liveTrack), true);
});

test("Detail focusInList batches ALL geometry reads BEFORE DOM class/scroll/focus writes and writes scrollTop at most once", () => {
  const ops = [];
  let scrollTopWrites = 0;
  let _scrollTop = 50;
  let _trackScrollLeft = 0;

  class FakeElement {}
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      contains: (c) => set.has(c),
      add: (c) => {
        ops.push(`write:classAdd:${c}`);
        set.add(c);
      },
      remove: (c) => {
        ops.push(`write:classRemove:${c}`);
        set.delete(c);
      }
    };
  };

  const prevNode = Object.assign(new FakeElement(), {
    classList: makeClassList(["focused"]),
    matches: () => false,
    dataset: {}
  });
  const targetNode = Object.assign(new FakeElement(), {
    classList: makeClassList([]),
    matches: () => false,
    dataset: {},
    offsetLeft: 240,
    offsetWidth: 200,
    closest: (sel) => (sel.includes(".series-episode-track") ? track : null)
  });
  const track = Object.setPrototypeOf(
    {
      classList: { contains: (c) => c === "series-episode-track" },
      dataset: { trackPadDetailLeft: "0" },
      matches: () => false,
      contains: (node) => node === targetNode,
      querySelector: () => prevNode,
      get scrollWidth() {
        ops.push("read:track.scrollWidth");
        return 1600;
      },
      get clientWidth() {
        ops.push("read:track.clientWidth");
        return 1000;
      },
      get scrollLeft() {
        ops.push("read:track.scrollLeft");
        return _trackScrollLeft;
      },
      set scrollLeft(v) {
        ops.push("write:track.scrollLeft");
        _trackScrollLeft = v;
      },
      getBoundingClientRect() {
        ops.push("read:track.getBoundingClientRect");
        return { top: 520 };
      }
    },
    FakeElement.prototype
  );
  const detailContent = Object.setPrototypeOf(
    {
      contains: () => true,
      get scrollTop() {
        ops.push("read:content.scrollTop");
        return _scrollTop;
      },
      set scrollTop(v) {
        ops.push("write:content.scrollTop");
        scrollTopWrites += 1;
        _scrollTop = v;
      },
      get scrollHeight() {
        ops.push("read:content.scrollHeight");
        return 2400;
      },
      get clientHeight() {
        ops.push("read:content.clientHeight");
        return 1000;
      },
      getBoundingClientRect() {
        ops.push("read:content.getBoundingClientRect");
        return { top: 0 };
      }
    },
    FakeElement.prototype
  );

  const factory = loadFactory(
    detail22Src,
    "createMetaDetailsScreenMethods22",
    {
      DETAIL_TAB_FOCUS_TARGET: 0.35,
      DETAIL_ROW_FOCUS_TARGET: 0.42,
      ScreenUtils: { shouldSkipRouteEnter: () => true },
      isSeriesDetailMeta: () => true
    },
    {
      HTMLElement: FakeElement,
      focusWithoutScroll: () => {
        ops.push("write:focusWithoutScroll");
      }
    }
  );

  const screen = Object.assign(Object.create(factory()), {
    container: {
      querySelector: (sel) => (sel === ".focused" ? prevNode : null),
      querySelectorAll: (sel) => (sel === ".focused" ? [prevNode] : [])
    },
    getDetailContentScroller: () => detailContent,
    getDetailFocusLists: () => ({ all: [prevNode, targetNode, new FakeElement()] }),
    getDetailFocusGroup: (node) =>
      node === prevNode ? "actions" : node === targetNode ? "episodes" : "company",
    syncEpisodeTitleMarquee() {}
  });

  screen.focusInList([targetNode], 0);
  const firstWriteIndex = ops.findIndex((op) => op.startsWith("write:"));
  const lastReadIndex = ops.reduce((last, op, idx) => (op.startsWith("read:") ? idx : last), -1);
  assert.ok(firstWriteIndex > 0, "must perform geometry reads before writes");
  assert.ok(
    lastReadIndex < firstWriteIndex,
    `all geometry reads must finish before first DOM write (ops: ${ops.join(", ")})`
  );
  assert.equal(scrollTopWrites, 1, "detailContent.scrollTop must be written at most once");
  assert.equal(_trackScrollLeft, 240);
  assert.equal(_scrollTop, 150);
});

test("Detail bindDetailChrome reads preview geometry before setting --detail-episode-radius, caches shell in scroll handler, switches insight tabs & rating seasons immediately (0ms), and still debounces episode season buttons on legacy-tizen", () => {
  const fakeTimers = createFakeTimers();
  const events = [];
  const scrollListeners = [];
  const focusListeners = [];
  let shellQueryCount = 0;
  let radiusSetCount = 0;
  let storedRadius = "";
  let updateCalls = 0;
  let selectSeasonCalls = [];
  let switchInsightCalls = [];
  let switchRatingSeasonCalls = [];

  class FakeElement {}
  const shell = Object.assign(new FakeElement(), {
    isConnected: true,
    dataset: {},
    style: {
      getPropertyValue: () => storedRadius,
      setProperty: (_name, value) => {
        events.push("write:setRadius");
        radiusSetCount += 1;
        storedRadius = value;
      }
    },
    classList: {
      toggled: [],
      toggle(name, force) {
        this.toggled.push([name, force]);
      }
    }
  });
  const preview = {
    get scrollHeight() {
      events.push("read:preview.scrollHeight");
      return 120;
    },
    get clientHeight() {
      events.push("read:preview.clientHeight");
      return 60;
    }
  };
  const moreNode = { hidden: true };
  const description = {
    classList: { toggle() {} },
    setAttribute() {},
    removeAttribute() {},
    querySelector: (sel) =>
      sel === ".detail-synopsis-preview"
        ? preview
        : sel === ".detail-synopsis-more"
          ? moreNode
          : null
  };
  const content = {
    scrollTop: 220,
    addEventListener(type, fn) {
      if (type === "scroll") scrollListeners.push(fn);
    },
    removeEventListener() {}
  };

  let focusedNode = null;
  const tabMorelike = Object.assign(new FakeElement(), {
    dataset: { tab: "morelike" },
    matches: (sel) => sel === ".series-insight-tab.focusable"
  });
  const tabTrailer = Object.assign(new FakeElement(), {
    dataset: { tab: "trailer" },
    matches: (sel) => sel === ".series-insight-tab.focusable"
  });
  const ratingSeason2 = Object.assign(new FakeElement(), {
    dataset: { season: "2" },
    matches: (sel) => sel === ".series-rating-season.focusable"
  });
  const episodeSeason2 = Object.assign(new FakeElement(), {
    dataset: { season: "2" },
    matches: (sel) => sel === ".series-season-btn.focusable"
  });

  const factory = loadFactory(
    detail16Src,
    "createMetaDetailsScreenMethods16",
    {
      Router: { getCurrent: () => "detail" },
      LayoutPreferences: { get: () => ({ posterCardCornerRadiusDp: 10 }) },
      isSeriesDetailMeta: () => true
    },
    {
      HTMLElement: FakeElement,
      document: {
        body: { classList: { contains: (c) => c === "legacy-tizen" } },
        documentElement: { classList: { contains: () => false } }
      },
      setTimeout: fakeTimers.setTimeout,
      clearTimeout: fakeTimers.clearTimeout
    }
  );

  const screen = Object.assign(Object.create(factory()), {
    detailLoadToken: 1,
    meta: { id: "tt1", type: "series" },
    episodes: [],
    selectedSeason: 1,
    seriesInsightTab: "cast",
    selectedRatingSeason: 1,
    isTrailerPlaying: false,
    container: {
      contains: () => true,
      querySelector(sel) {
        if (sel === ".series-detail-shell") {
          shellQueryCount += 1;
          return shell;
        }
        if (sel === ".series-detail-description") return description;
        if (sel === ".series-detail-content") return content;
        if (sel === ".series-season-btn.focusable.focused") return focusedNode;
        if (sel === ".series-insight-tab.focusable.focused") return focusedNode;
        if (sel === ".series-rating-season.focusable.focused") return focusedNode;
        return null;
      },
      addEventListener(type, fn) {
        if (type === "focusin") focusListeners.push(fn);
      },
      removeEventListener() {}
    },
    refreshPreviewWatchedBadges: async () => {},
    observeEpisodeThumbnails() {},
    restoreChromeState() {},
    syncTrailerDom() {},
    restartTrailerAutoplayTimer() {},
    restorePendingFocus() {},
    syncEpisodeTitleMarquee() {},
    selectSeason(season) {
      selectSeasonCalls.push(season);
      this.selectedSeason = season;
    },
    switchInsightTab(tab) {
      switchInsightCalls.push(tab);
      this.seriesInsightTab = tab;
      return true;
    },
    switchRatingSeason(season) {
      switchRatingSeasonCalls.push(season);
      this.selectedRatingSeason = season;
      return true;
    },
    updateRenderedDetailSections() {
      updateCalls += 1;
    }
  });

  screen.bindDetailChrome();
  assert.ok(
    events.indexOf("read:preview.scrollHeight") < events.indexOf("write:setRadius"),
    "preview.scrollHeight must be read BEFORE setting --detail-episode-radius"
  );
  assert.equal(radiusSetCount, 1);

  // Calling bindDetailChrome again with same radius must skip setProperty.
  screen.bindDetailChrome();
  assert.equal(radiusSetCount, 1, "unchanged --detail-episode-radius must not be rewritten");

  // Firing scroll handler must use cached shell ref (0 extra querySelector calls).
  const beforeScrollQueries = shellQueryCount;
  scrollListeners[scrollListeners.length - 1]({ type: "scroll" });
  scrollListeners[scrollListeners.length - 1]({ type: "scroll" });
  assert.equal(
    shellQueryCount,
    beforeScrollQueries,
    "detailScrollHandler must use cached shell ref"
  );

  // Insight tabs must switch IMMEDIATELY (0ms lag, 0 debounce timers, 0 full section rebuilds) even on legacy-tizen.
  const onFocusIn = focusListeners[focusListeners.length - 1];
  focusedNode = tabMorelike;
  onFocusIn({ target: tabMorelike });
  assert.equal(
    fakeTimers.timers.size,
    0,
    "insight tab focusin must NOT arm a 220ms debounce timer"
  );
  assert.deepEqual(switchInsightCalls, ["morelike"]);
  assert.equal(screen.seriesInsightTab, "morelike");
  assert.equal(
    updateCalls,
    0,
    "cached insight tab switch must NOT call updateRenderedDetailSections"
  );

  focusedNode = tabTrailer;
  onFocusIn({ target: tabTrailer });
  assert.equal(fakeTimers.timers.size, 0);
  assert.deepEqual(switchInsightCalls, ["morelike", "trailer"]);
  assert.equal(screen.seriesInsightTab, "trailer");

  // Rating season chip must also switch IMMEDIATELY (0ms lag, 0 debounce timers) via switchRatingSeason.
  focusedNode = ratingSeason2;
  onFocusIn({ target: ratingSeason2 });
  assert.equal(
    fakeTimers.timers.size,
    0,
    "rating-season focusin must NOT arm a 220ms debounce timer"
  );
  assert.deepEqual(switchRatingSeasonCalls, [2]);
  assert.equal(screen.selectedRatingSeason, 2);
  assert.equal(updateCalls, 0);

  // Episode season buttons must still debounce on legacy-tizen.
  focusedNode = episodeSeason2;
  onFocusIn({ target: episodeSeason2 });
  assert.equal(
    fakeTimers.timers.size,
    1,
    "episode season button must still debounce on legacy-tizen"
  );
  assert.deepEqual(selectSeasonCalls, []);
  fakeTimers.flushAll();
  assert.deepEqual(selectSeasonCalls, [2]);
});

test("Detail switchInsightTab & switchRatingSeason toggle cached DOM panels in 0ms without full innerHTML/bindDetailChrome/indexFocusables, invalidate on data change, and reset cache on title switch/cleanup", () => {
  class MiniNode {
    constructor(tag = "div", className = "", dataset = {}, textContent = "") {
      this.tagName = tag.toUpperCase();
      this._classSet = new Set(
        String(className || "")
          .split(/\s+/)
          .filter(Boolean)
      );
      this.dataset = { ...dataset };
      this.children = [];
      this.parentNode = null;
      this.scrollLeft = 0;
      this.tabIndex = -1;
      this.textContent = textContent;
      this._innerHTML = "";
      this.innerHTMLWrites = 0;
      this.classList = {
        contains: (c) => this._classSet.has(c),
        add: (c) => this._classSet.add(c),
        remove: (c) => this._classSet.delete(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this._classSet.has(c) : Boolean(force);
          if (next) this._classSet.add(c);
          else this._classSet.delete(c);
          return next;
        }
      };
    }
    get className() {
      return Array.from(this._classSet).join(" ");
    }
    set className(val) {
      this._classSet = new Set(
        String(val || "")
          .split(/\s+/)
          .filter(Boolean)
      );
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }
    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChild(nextChild, oldChild) {
      const idx = this.children.indexOf(oldChild);
      if (idx < 0) return oldChild;
      if (nextChild.parentNode) {
        nextChild.parentNode.removeChild(nextChild);
      }
      oldChild.parentNode = null;
      nextChild.parentNode = this;
      this.children[idx] = nextChild;
      return oldChild;
    }
    contains(node) {
      if (node === this) return true;
      return this.children.some((c) => c.contains(node));
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this.innerHTMLWrites += 1;
      this._innerHTML = String(html || "");
      this.children = [];
      // Minimal parser for tracks, ratings summary/grid, and focusable cards in test markup.
      const trackMatch = this._innerHTML.match(/data-scroll-key="([^"]+)"/);
      if (this._innerHTML.includes("series-rating-summary")) {
        const sumMatch = this._innerHTML.match(/class="series-rating-summary">([^<]*)<\/div>/);
        const gridKeyMatch = this._innerHTML.match(
          /series-episode-ratings-grid"[^>]*data-scroll-key="([^"]+)"/
        );
        const seasonsBar = new MiniNode("div", "series-rating-seasons");
        const s1 = new MiniNode("button", "series-rating-season focusable selected", {
          season: "1"
        });
        const s2 = new MiniNode("button", "series-rating-season focusable", { season: "2" });
        seasonsBar.appendChild(s1);
        seasonsBar.appendChild(s2);
        const summary = new MiniNode(
          "div",
          "series-rating-summary",
          {},
          sumMatch ? sumMatch[1] : ""
        );
        const grid = new MiniNode("div", "series-episode-ratings-grid", {
          scrollKey: gridKeyMatch ? gridKeyMatch[1] : "rating-chips:1"
        });
        const chip = new MiniNode("div", "series-episode-rating-chip focusable");
        grid.appendChild(chip);
        this.appendChild(seasonsBar);
        this.appendChild(summary);
        this.appendChild(grid);
        return;
      }
      if (trackMatch) {
        const track = new MiniNode("div", "detail-morelike-track", { scrollKey: trackMatch[1] });
        const card = new MiniNode("article", "detail-morelike-card focusable");
        track.appendChild(card);
        this.appendChild(track);
      }
    }
    _matches(sel) {
      if (sel === "#detailInsightSectionMount") return this.id === "detailInsightSectionMount";
      if (sel === "[data-scroll-key]") return Boolean(this.dataset?.scrollKey);
      if (sel.startsWith(".")) {
        return sel
          .slice(1)
          .split(".")
          .every((cls) => this._classSet.has(cls));
      }
      return false;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child._matches(sel)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  let indexFocusablesCalls = 0;
  let bindChromeCalls = 0;
  let watchedBadgeCalls = 0;
  let castRenderCalls = 0;
  let moreLikeRenderCalls = 0;
  let ratingsRenderCalls = 0;

  const f08 = loadFactory(
    detail08Src,
    "createMetaDetailsScreenMethods08",
    {
      ScreenUtils: {
        indexFocusables() {
          indexFocusablesCalls += 1;
        }
      },
      LayoutPreferences: { get: () => ({ detailImdbRatingsVisibility: "all" }) },
      EPISODE_VIRTUALIZATION_THRESHOLD: 30,
      isSeriesDetailMeta: () => true,
      resolveDetailBackdropUrl: () => "",
      resolveTrailerItems: (m) => m?.trailers || [],
      captureHorizontalScrollMap: () => ({})
    },
    {
      HTMLElement: MiniNode,
      document: {
        createElement: (tag) => new MiniNode(tag)
      }
    }
  );
  const f07 = loadFactory(
    detail07Src,
    "createMetaDetailsScreenMethods07",
    { isSeriesDetailMeta: () => true },
    {}
  );
  const f27 = loadFactory(
    detail27Src,
    "createMetaDetailsScreenMethods27",
    {
      ScreenUtils: { hide() {} },
      TrailerManager: { teardown() {} }
    },
    {}
  );

  // Build initial mounted #detailInsightSectionMount with Cast rendered.
  const container = new MiniNode("div", "detail-root");
  const insightMount = new MiniNode("div");
  insightMount.id = "detailInsightSectionMount";
  const section = new MiniNode("section", "series-insight-section is-switching");
  const tabsBar = new MiniNode("div", "series-insight-tabs", {
    scrollKey: "people-tabs:series"
  });
  const btnCast = new MiniNode("button", "series-insight-tab focusable selected", {
    tab: "cast"
  });
  const btnMorelike = new MiniNode("button", "series-insight-tab focusable", {
    tab: "morelike"
  });
  const btnRatings = new MiniNode("button", "series-insight-tab focusable", {
    tab: "ratings"
  });
  tabsBar.appendChild(btnCast);
  tabsBar.appendChild(btnMorelike);
  tabsBar.appendChild(btnRatings);
  const initialCastTrack = new MiniNode("div", "series-cast-track", {
    scrollKey: "cast:series"
  });
  initialCastTrack.scrollLeft = 180;
  section.appendChild(tabsBar);
  section.appendChild(initialCastTrack);
  insightMount.appendChild(section);
  container.appendChild(insightMount);

  const screen = Object.assign(Object.create({ ...f08(), ...f07(), ...f27() }), {
    detailLoadToken: 1,
    meta: { id: "tt100", type: "series", trailers: [] },
    episodes: [{ season: 1, episode: 1 }],
    seriesInsightTab: "cast",
    selectedRatingSeason: 1,
    castItems: [{ name: "Actor A" }],
    moreLikeThisItems: [{ id: "tt200", name: "Similar 1" }],
    moreLikeThisSource: "tmdb",
    collectionItems: [],
    seriesRatingsBySeason: {
      1: [{ episode: 1, rating: 8.5 }],
      2: [
        { episode: 1, rating: 9.1 },
        { episode: 2, rating: 9.4 }
      ]
    },
    watchedEpisodeKeys: new Set(),
    restoredTrackScrollLeftByKey: {},
    _detailFocusListCache: { stale: true },
    _detailInsightMarkup: "full-cast-v1",
    container,
    renderSeriesCastTrack() {
      castRenderCalls += 1;
      return `<div class="series-cast-track" data-scroll-key="cast:series"></div>`;
    },
    renderPreviewRail(_items, _kind, key) {
      moreLikeRenderCalls += 1;
      return `<div class="detail-morelike-track" data-scroll-key="${key}">len:${this.moreLikeThisItems.length}</div>`;
    },
    renderMoreLikeThisAttribution() {
      return "";
    },
    renderTrailerRail() {
      return `<div class="detail-morelike-track" data-scroll-key="trailer:series"></div>`;
    },
    renderSeriesRatingsPanel() {
      ratingsRenderCalls += 1;
      const s = this.selectedRatingSeason;
      const count = (this.seriesRatingsBySeason?.[s] || []).length;
      return `<div class="series-rating-seasons"></div><div class="series-rating-summary">Season ${s} • ${count} episodes</div><div class="series-episode-ratings-grid" data-scroll-key="rating-chips:${s}"></div>`;
    },
    renderSeriesInsightSection() {
      return `full-${this.seriesInsightTab}-s${this.selectedRatingSeason}-m${this.moreLikeThisItems.length}`;
    },
    refreshPreviewWatchedBadges: async () => {
      watchedBadgeCalls += 1;
    },
    bindDetailChrome() {
      bindChromeCalls += 1;
    },
    captureDetailFocus: () => null,
    renderSeriesLayout() {},
    cancelTraktCommentsRequest() {},
    cancelPendingEpisodeHold() {},
    cancelPendingSeasonHold() {},
    cancelPendingPosterHold() {},
    cancelPendingHeroHold() {},
    destroyDetailHoldDialog() {},
    clearEpisodeTitleMarquee() {},
    stopTrailerPlayback() {}
  });

  // 1) Switch cast -> morelike (first visit: populates ONLY morelike panel, no full rebuild).
  assert.equal(screen.switchInsightTab("morelike"), true);
  assert.equal(screen.seriesInsightTab, "morelike");
  assert.equal(btnCast.classList.contains("selected"), false);
  assert.equal(btnMorelike.classList.contains("selected"), true);
  assert.equal(
    insightMount.innerHTMLWrites,
    0,
    "must NOT rewrite #detailInsightSectionMount.innerHTML"
  );
  assert.equal(indexFocusablesCalls, 0, "must NOT call full-screen ScreenUtils.indexFocusables");
  assert.equal(bindChromeCalls, 0, "must NOT call full bindDetailChrome()");
  assert.equal(screen._detailFocusListCache, null, "must invalidate D-pad focus list cache");
  assert.equal(moreLikeRenderCalls, 1);
  assert.equal(watchedBadgeCalls, 1);
  const morelikeWrapper = section.querySelector(".series-insight-panel");
  assert.equal(morelikeWrapper.dataset.insightTab, "morelike");
  assert.equal(morelikeWrapper.innerHTMLWrites, 1);
  const morelikeCard = morelikeWrapper.querySelector(".focusable");
  assert.equal(morelikeCard.tabIndex, 0, "newly populated panel cards must be focusable");
  const morelikeTrack = morelikeWrapper.querySelector("[data-scroll-key]");
  morelikeTrack.scrollLeft = 320;

  // 2) Switch morelike -> cast (CACHE HIT: 0 innerHTML writes, exact original cast track reused, scroll restored!).
  assert.equal(screen.switchInsightTab("cast"), true);
  assert.equal(castRenderCalls, 0, "cached cast panel must NOT re-render cast markup");
  assert.equal(
    section.querySelector(".series-cast-track"),
    initialCastTrack,
    "exact original cast DOM node must be re-attached"
  );
  assert.equal(initialCastTrack.scrollLeft, 180, "cast track scrollLeft must be restored");
  assert.equal(bindChromeCalls, 0);
  assert.equal(indexFocusablesCalls, 0);

  // 3) Switch cast -> morelike again (CACHE HIT: 0 innerHTML, 0 renderPreviewRail, 0 watched badge re-fetch, scrollLeft preserved!).
  assert.equal(screen.switchInsightTab("morelike"), true);
  assert.equal(moreLikeRenderCalls, 1, "cached morelike panel must NOT re-render");
  assert.equal(
    morelikeWrapper.innerHTMLWrites,
    1,
    "cached morelike panel must NOT rewrite innerHTML"
  );
  assert.equal(watchedBadgeCalls, 1, "cached morelike panel must NOT re-query watched badges");
  assert.equal(
    section.querySelector(".series-insight-panel"),
    morelikeWrapper,
    "exact cached morelike wrapper must be reused"
  );
  assert.equal(morelikeTrack.scrollLeft, 320, "morelike scrollLeft must be restored");

  // 4) Backing data arrives (new moreLikeThisItems array) -> invalidates ONLY morelike panel on next switch.
  assert.equal(screen.switchInsightTab("cast"), true);
  screen.moreLikeThisItems = [
    { id: "tt200", name: "Similar 1" },
    { id: "tt201", name: "Similar 2" }
  ];
  assert.equal(screen.switchInsightTab("morelike"), true);
  assert.equal(moreLikeRenderCalls, 2, "changed moreLikeThisItems must refresh morelike panel");
  assert.equal(morelikeWrapper.innerHTMLWrites, 2);
  assert.equal(
    insightMount.innerHTMLWrites,
    0,
    "still must NOT rebuild tabs or mount via innerHTML"
  );

  // 5) Switch to ratings tab and test instant in-place rating season switching (S1 -> S2 -> S1).
  assert.equal(screen.switchInsightTab("ratings"), true);
  assert.equal(ratingsRenderCalls, 1);
  const s1Grid = section.querySelector(".series-episode-ratings-grid");
  assert.equal(s1Grid.dataset.scrollKey, "rating-chips:1");

  assert.equal(screen.switchRatingSeason(2), true);
  assert.equal(screen.selectedRatingSeason, 2);
  assert.equal(ratingsRenderCalls, 2);
  assert.equal(
    section.querySelector(".series-rating-summary").textContent,
    "Season 2 • 2 episodes"
  );
  const s2Grid = section.querySelector(".series-episode-ratings-grid");
  assert.equal(s2Grid.dataset.scrollKey, "rating-chips:2");
  assert.equal(insightMount.innerHTMLWrites, 0);
  assert.equal(bindChromeCalls, 0);

  // Returning to Season 1 must hit _ratingSeasonCache with 0 extra renderSeriesRatingsPanel calls!
  assert.equal(screen.switchRatingSeason(1), true);
  assert.equal(
    ratingsRenderCalls,
    2,
    "cached rating season 1 must reuse DOM grid with 0 re-renders"
  );
  assert.equal(section.querySelector(".series-episode-ratings-grid"), s1Grid);
  assert.equal(
    section.querySelector(".series-rating-summary").textContent,
    "Season 1 • 1 episodes"
  );

  // 6) Switching titles via render() (methods-07) and cleanup() (methods-27) must reset both caches!
  assert.ok(screen._insightPanelCache);
  assert.ok(screen._ratingSeasonCache);
  screen.render({ id: "tt999", type: "series" });
  assert.equal(screen._insightPanelCache, null, "render() must reset _insightPanelCache");
  assert.equal(screen._ratingSeasonCache, null, "render() must reset _ratingSeasonCache");

  // Re-populate cache, then verify cleanup() resets both caches too.
  screen.seriesInsightTab = "cast";
  screen._insightPanelCache = { token: 1, panels: new Map() };
  screen._ratingSeasonCache = { token: 1, grids: new Map() };
  screen.cleanup();
  assert.equal(screen._insightPanelCache, null, "cleanup() must reset _insightPanelCache");
  assert.equal(screen._ratingSeasonCache, null, "cleanup() must reset _ratingSeasonCache");
});

test("Detail _renderDetailSectionsNow skips bindDetailChrome/indexFocusables when zero sections changed and coalesces rapid enrichment updates", () => {
  const fakeTimers = createFakeTimers();
  const rafs = [];
  let indexCalls = 0;
  let bindChromeCalls = 0;
  let renderSectionPasses = 0;

  const factory = loadFactory(
    detail08Src,
    "createMetaDetailsScreenMethods08",
    {
      ScreenUtils: {
        indexFocusables() {
          indexCalls += 1;
        }
      },
      LayoutPreferences: { get: () => ({}) },
      EPISODE_VIRTUALIZATION_THRESHOLD: 30,
      isSeriesDetailMeta: () => false,
      resolveDetailBackdropUrl: () => "",
      captureHorizontalScrollMap: () => ({})
    },
    {
      HTMLElement: class HTMLElement {},
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      setTimeout: fakeTimers.setTimeout,
      clearTimeout: fakeTimers.clearTimeout
    }
  );

  const shell = { isConnected: true };
  const heroMount = { innerHTML: "hero-v1" };
  const insightMount = { innerHTML: "insight-v1" };
  const commentsMount = { innerHTML: "comments-v1" };
  const companyMount = { innerHTML: "company-v1" };

  let heroText = "hero-v1";
  const api = factory();
  const screen = Object.assign(Object.create(api), {
    detailLoadToken: 1,
    _detailHeroMarkup: "hero-v1",
    _detailInsightMarkup: "insight-v1",
    _detailCommentsMarkup: "comments-v1",
    _detailCompanyMarkup: "company-v1",
    _lastDetailSectionsRenderAt: Date.now(),
    container: {
      querySelector(sel) {
        if (sel === ".series-detail-shell") return shell;
        if (sel === "#detailHeroSection") return heroMount;
        if (sel === "#detailInsightSectionMount") return insightMount;
        if (sel === "#detailCommentsSectionMount") return commentsMount;
        if (sel === "#detailCompanySectionsMount") return companyMount;
        return null;
      }
    },
    renderMovieHeroMarkup: () => heroText,
    renderMovieInsightSection: () => "insight-v1",
    renderStandaloneCommentsSection: () => "comments-v1",
    renderCompanySections: () => "company-v1",
    getDetailContentScroller: () => ({ scrollTop: 0 }),
    captureDetailFocus: () => null,
    restorePendingFocus() {},
    bindDetailChrome() {
      bindChromeCalls += 1;
    },
    scheduleEpisodeVirtualizationSync() {}
  });

  // Unchanged sections must skip indexFocusables and bindDetailChrome completely.
  screen._renderDetailSectionsNow({ id: "tt1", type: "movie" });
  assert.equal(indexCalls, 0, "unchanged sections must skip ScreenUtils.indexFocusables");
  assert.equal(bindChromeCalls, 0, "unchanged sections must skip bindDetailChrome");

  // Rapid enrichment calls within the 80ms batch window must coalesce into ONE pass.
  const origRenderNow = screen._renderDetailSectionsNow.bind(screen);
  screen._renderDetailSectionsNow = (meta, focus) => {
    renderSectionPasses += 1;
    return origRenderNow(meta, focus);
  };
  heroText = "hero-v2";
  screen.updateRenderedDetailSections({ id: "tt1", type: "movie", v: 2 });
  screen.updateRenderedDetailSections({ id: "tt1", type: "movie", v: 3 });
  screen.updateRenderedDetailSections({ id: "tt1", type: "movie", v: 4 });
  assert.equal(
    fakeTimers.timers.size,
    1,
    "rapid enrichment updates must share a single batch timer"
  );
  fakeTimers.flushAll();
  assert.equal(rafs.length, 1);
  rafs.shift()();
  assert.equal(
    renderSectionPasses,
    1,
    "3 rapid enrichment calls must coalesce into 1 _renderDetailSectionsNow pass"
  );
  assert.equal(indexCalls, 1);
  assert.equal(bindChromeCalls, 1);

  // Verify render() (methods-07), cleanup() (methods-27), and stale-token guards clear _sectionsUpdateBatchTimer cleanly.
  const f07 = loadFactory(
    detail07Src,
    "createMetaDetailsScreenMethods07",
    {
      isSeriesDetailMeta: () => false
    },
    {
      setTimeout: fakeTimers.setTimeout,
      clearTimeout: fakeTimers.clearTimeout
    }
  );
  const f27 = loadFactory(
    detail27Src,
    "createMetaDetailsScreenMethods27",
    {
      ScreenUtils: { hide() {} },
      TrailerManager: { teardown() {} }
    },
    {
      setTimeout: fakeTimers.setTimeout,
      clearTimeout: fakeTimers.clearTimeout
    }
  );
  const lifecycleScreen = Object.assign(Object.create({ ...api, ...f07(), ...f27() }), {
    detailLoadToken: 1,
    _lastDetailSectionsRenderAt: Date.now(),
    container: {
      querySelector: (sel) => (sel === ".series-detail-shell" ? shell : null),
      removeEventListener() {}
    },
    captureDetailFocus: () => null,
    renderMovieLayout() {},
    cancelTraktCommentsRequest() {},
    cancelPendingEpisodeHold() {},
    cancelPendingSeasonHold() {},
    cancelPendingPosterHold() {},
    cancelPendingHeroHold() {},
    destroyDetailHoldDialog() {},
    clearEpisodeTitleMarquee() {},
    stopTrailerPlayback() {},
    _renderDetailSectionsNow() {
      renderSectionPasses += 1;
    }
  });

  // Arm 80ms batch timer, then call render(): timer & pending meta must be cleared.
  lifecycleScreen.updateRenderedDetailSections({ id: "tt1", type: "movie", v: 10 });
  assert.equal(fakeTimers.timers.size, 1);
  lifecycleScreen.render({ id: "tt1", type: "movie", v: 11 });
  assert.equal(fakeTimers.timers.size, 0, "render() must clear _sectionsUpdateBatchTimer");
  assert.equal(lifecycleScreen._sectionsUpdateBatchTimer, null);
  assert.equal(lifecycleScreen._pendingSectionsMeta, null);

  // Arm 80ms batch timer, then call cleanup(): timer & pending meta must be cleared, and a subsequent update after remount must NOT be dropped.
  lifecycleScreen._lastDetailSectionsRenderAt = Date.now();
  lifecycleScreen.updateRenderedDetailSections({ id: "tt1", type: "movie", v: 12 });
  assert.equal(fakeTimers.timers.size, 1);
  lifecycleScreen.cleanup();
  assert.equal(fakeTimers.timers.size, 0, "cleanup() must clear _sectionsUpdateBatchTimer");
  assert.equal(lifecycleScreen._sectionsUpdateBatchTimer, null);
  assert.equal(lifecycleScreen._pendingSectionsMeta, null);

  // Even if a stale batch timer somehow lingered across a token/shell change, updateRenderedDetailSections must replace it instead of dropping the update.
  const staleId = fakeTimers.setTimeout(() => {}, 80);
  lifecycleScreen._sectionsUpdateBatchTimer = staleId;
  lifecycleScreen._sectionsUpdateBatchToken = 999;
  lifecycleScreen._sectionsUpdateBatchShell = { isConnected: false };
  lifecycleScreen._lastDetailSectionsRenderAt = Date.now();
  lifecycleScreen.updateRenderedDetailSections({ id: "tt1", type: "movie", v: 13 });
  assert.equal(
    fakeTimers.timers.has(staleId),
    false,
    "stale batch timer must be cleared and replaced"
  );
  assert.equal(fakeTimers.timers.size, 1);
  fakeTimers.flushAll();
  assert.equal(rafs.length, 1);
  rafs.shift()();
  assert.equal(renderSectionPasses, 2, "new update after stale batch timer must flush cleanly");
});

test("Detail CSS scopes backdrop and vignette GPU layer promotion under body:not(.performance-constrained) and sets layout+style containment on content", () => {
  const baseBackdropBlock = css40Src.match(/^\.series-detail-backdrop\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.ok(baseBackdropBlock, "base .series-detail-backdrop block must exist");
  assert.doesNotMatch(
    baseBackdropBlock,
    /transform:\s*translateZ\(0\)/,
    "base .series-detail-backdrop must not force GPU layer on constrained TVs"
  );
  assert.doesNotMatch(
    baseBackdropBlock,
    /will-change:\s*opacity/,
    "base .series-detail-backdrop must not set will-change: opacity on constrained TVs"
  );

  const promotedBackdropBlock =
    css40Src.match(
      /body:not\(\.performance-constrained\)\s+\.series-detail-backdrop\s*\{[\s\S]*?\}/
    )?.[0] || "";
  assert.match(promotedBackdropBlock, /transform:\s*translateZ\(0\)/);
  assert.match(promotedBackdropBlock, /will-change:\s*opacity/);

  const baseVignetteBlock = css41Src.match(/^\.series-detail-vignette\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.ok(baseVignetteBlock, "base .series-detail-vignette block must exist");
  assert.doesNotMatch(
    baseVignetteBlock,
    /transform:\s*translateZ\(0\)/,
    "base .series-detail-vignette must not force GPU layer on constrained TVs"
  );
  assert.doesNotMatch(
    baseVignetteBlock,
    /will-change:\s*opacity/,
    "base .series-detail-vignette must not set will-change: opacity on constrained TVs"
  );

  const promotedVignetteBlock =
    css41Src.match(
      /body:not\(\.performance-constrained\)\s+\.series-detail-vignette\s*\{[\s\S]*?\}/
    )?.[0] || "";
  assert.match(promotedVignetteBlock, /transform:\s*translateZ\(0\)/);
  assert.match(promotedVignetteBlock, /will-change:\s*opacity/);

  const contentBlock = css41Src.match(/^\.series-detail-content\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.match(contentBlock, /contain:\s*layout style/);
});
