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

test("Detail bindDetailChrome reads preview geometry before setting --detail-episode-radius, caches shell in scroll handler, and debounces insight/rating-season focusin on legacy-tizen", () => {
  const fakeTimers = createFakeTimers();
  const events = [];
  const scrollListeners = [];
  const focusListeners = [];
  let shellQueryCount = 0;
  let radiusSetCount = 0;
  let storedRadius = "";
  let updateCalls = 0;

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

  let focusedTab = null;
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
        if (sel === ".series-insight-tab.focusable.focused") return focusedTab;
        if (sel === ".series-rating-season.focusable.focused") return focusedTab;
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

  // Stepping rapidly across insight tabs on legacy-tizen must debounce and only commit the settled tab.
  const onFocusIn = focusListeners[focusListeners.length - 1];
  focusedTab = tabMorelike;
  onFocusIn({ target: tabMorelike });
  assert.equal(
    updateCalls,
    0,
    "insight tab focusin must not synchronously re-render on legacy-tizen"
  );
  focusedTab = tabTrailer;
  onFocusIn({ target: tabTrailer });
  assert.equal(
    fakeTimers.timers.size,
    1,
    "moving focus to next tab must cancel previous settle timer"
  );
  fakeTimers.flushAll();
  assert.equal(updateCalls, 1);
  assert.equal(screen.seriesInsightTab, "trailer");

  // Rating season chip must also debounce on legacy-tizen.
  focusedTab = ratingSeason2;
  onFocusIn({ target: ratingSeason2 });
  assert.equal(
    updateCalls,
    1,
    "rating-season focusin must not synchronously re-render on legacy-tizen"
  );
  fakeTimers.flushAll();
  assert.equal(updateCalls, 2);
  assert.equal(screen.selectedRatingSeason, 2);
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

test("Detail CSS promotes backdrop and vignette to GPU layers and sets layout+style containment on content", () => {
  const backdropBlock = css40Src.match(/\.series-detail-backdrop\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(backdropBlock, /transform:\s*translateZ\(0\)/);
  assert.match(backdropBlock, /will-change:\s*opacity/);

  const vignetteBlock = css41Src.match(/\.series-detail-vignette\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(vignetteBlock, /transform:\s*translateZ\(0\)/);
  assert.match(vignetteBlock, /will-change:\s*opacity/);

  const contentBlock = css41Src.match(/^\.series-detail-content\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.match(contentBlock, /contain:\s*layout style/);
});
