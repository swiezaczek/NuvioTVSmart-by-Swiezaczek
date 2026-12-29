import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

import {
  artworkWorkerCount,
  getHomeArtworkObjectFit,
  releaseHomeArtwork,
  rescaleHomeArtwork,
  resetHomeArtworkRescaler
} from "../../images/tvPosterRescaler.js";

const ROW_SELECTOR = ".home-row, .home-modern-row, .home-grid-section, .home-row-continue";
const LIFECYCLE_SELECTOR =
  ".home-main .content-poster, .home-main .home-poster-landscape-logo, .home-main .home-continue-bg";

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

test("191-row Home hydration skips parked rows, eviction only measures hydrated rows, and objectFit avoids getComputedStyle", async () => {
  const source24 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-24-schedule-home-lazy-image-hydration.js", import.meta.url),
      "utf8"
    )
  );
  let computedStyleCalls = 0;
  const origGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => {
    computedStyleCalls += 1;
    return { objectFit: "cover" };
  };

  try {
    const context = vm.createContext({
      console,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (cb) => cb(),
      cancelAnimationFrame: () => {},
      internals: {
        MODERN_HOME_CONSTANTS: {
          smartTvLazyHydrationDebounceMs: 0,
          verticalScrollSettlePollMs: 0
        },
        CW_DAYS_CAP: 30,
        HOME_LAZY_IMAGE_LIFECYCLE_SELECTOR: LIFECYCLE_SELECTOR,
        HOME_LAZY_IMAGE_ROW_SELECTOR: ROW_SELECTOR,
        HOME_LEGACY_LAZY_HYDRATION_DEBOUNCE_MS: 180,
        HOME_LEGACY_LAZY_HYDRATION_MAX_PER_FRAME: 2,
        Router: { getCurrent: () => "home" },
        getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
        isSeriesTypeForContinueWatching: () => false,
        isCompletedForContinueWatching: () => false,
        episodeKey: () => "",
        episodeSortKey: () => 0,
        buildNextUpSeedFromWatchedItem: () => null
      },
      rescaleHomeArtwork: () => Promise.resolve(null),
      releaseHomeArtwork: () => {},
      shouldRescaleHomeArtwork: () => true,
      getTvArtworkPixelRatio: () => 1,
      getHomeArtworkObjectFit,
      isRescalableArtworkFit: (fit) => fit === "cover" || fit === "fill",
      getArtworkEvictIdleMs: () => 0,
      getArtworkEvictMarginPx: () => 1600,
      getDeviceMemoryGb: () => 2
    });
    context.globalThis = context;
    context.innerWidth = 1920;
    context.innerHeight = 1080;
    context.document = { documentElement: { clientWidth: 1920, clientHeight: 1080 } };
    class HTMLElement {}
    class HTMLImageElement extends HTMLElement {}
    context.HTMLElement = HTMLElement;
    context.HTMLImageElement = HTMLImageElement;
    vm.runInContext(`${source24}\nglobalThis.api = createHomeScreenMethods24();`, context);

    let rowRectReads = 0;
    let parkedRectReads = 0;
    const rows = [];
    const allImages = [];
    const TOTAL_ROWS = 191;
    const UNPARKED_COUNT = 6;

    for (let r = 0; r < TOTAL_ROWS; r += 1) {
      const parked = r >= UNPARKED_COUNT;
      const classes = new Set([
        "home-row",
        "home-modern-row",
        ...(parked ? ["home-row-parked"] : [])
      ]);
      const row = new context.HTMLElement();
      row.isConnected = true;
      row.rowIndex = r;
      row.top = r < 3 ? 200 + r * 340 : 4000 + r * 340;
      row.classList = {
        contains: (name) => classes.has(name),
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name)
      };
      row.querySelector = (sel) => (sel === ".home-track" ? {} : null);
      row.closest = (sel) => (sel === ROW_SELECTOR ? row : null);
      row.getBoundingClientRect = () => {
        rowRectReads += 1;
        if (parked) parkedRectReads += 1;
        return {
          top: row.top,
          bottom: row.top + 320,
          left: 0,
          right: 1920,
          width: 1920,
          height: 320
        };
      };

      const isCollectionRow = r === 1;
      const card = {
        classList: {
          contains: (name) =>
            isCollectionRow ? name === "home-collection-card" : name === "home-poster-card"
        }
      };
      const img = new context.HTMLImageElement();
      const attrs = new Map();
      img.isConnected = true;
      img.dataset = { src: `https://art/row-${r}.jpg` };
      img.loading = "";
      img.classList = { contains: (name) => name === "content-poster" };
      img.closest = (sel) => {
        if (sel === ROW_SELECTOR) return row;
        if (sel.includes(".home-collection-card")) return card;
        return null;
      };
      img.getBoundingClientRect = () => ({
        top: row.top,
        bottom: row.top + 320,
        left: 120,
        right: 340,
        width: 220,
        height: 320
      });
      img.getAttribute = (n) => (attrs.has(n) ? attrs.get(n) : null);
      img.removeAttribute = (n) => {
        attrs.delete(n);
        if (n === "data-src") delete img.dataset.src;
      };
      Object.defineProperty(img, "src", {
        get: () => attrs.get("src") || "",
        set(v) {
          attrs.set("src", v);
        }
      });

      rows.push(row);
      allImages.push(img);
    }

    const viewport = {
      getBoundingClientRect: () => ({
        top: 0,
        bottom: 1080,
        left: 0,
        right: 1920,
        width: 1920,
        height: 1080
      })
    };
    const screen = Object.assign(Object.create(context.api), {
      container: {
        querySelector: (sel) => (sel === ".home-modern-rows-viewport" ? viewport : null),
        querySelectorAll: () => allImages.slice()
      },
      layoutMode: "modern",
      isPerformanceConstrained: () => false,
      isLegacyTvRuntime: () => false,
      isSidebarFocusActive: () => false,
      shouldUseImmediateFocusScroll: () => false,
      isModernHydrationScrollActive: () => false,
      scheduleHomeLazyImageEviction: () => {}
    });

    // 1. Hydrate across 191 rows (185 parked): only unparked rows may be measured.
    screen.hydrateHomeLazyImages(null, { forceFullScan: true, refreshIndex: true });
    assert.equal(parkedRectReads, 0, "parked rows must never call getBoundingClientRect()");
    assert.ok(
      rowRectReads <= UNPARKED_COUNT,
      `expected <= ${UNPARKED_COUNT} row getBoundingClientRect() calls across 191 rows, got ${rowRectReads}`
    );
    assert.equal(computedStyleCalls, 0, "getHomeArtworkObjectFit must avoid getComputedStyle()");
    assert.equal(screen.hydratedHomeLazyRows.size, 3, "only the 3 visible rows hydrated");

    // Verify class-based fit derivation directly.
    assert.equal(getHomeArtworkObjectFit(allImages[0]), "cover");
    assert.equal(getHomeArtworkObjectFit(allImages[1]), "fill");
    assert.equal(computedStyleCalls, 0);

    // 2. Eviction across 191 rows must ONLY measure rows in hydratedHomeLazyRows (3, not 191).
    rowRectReads = 0;
    rows[0].top = 9000;
    rows[1].top = 9400;
    const released = screen.evictDistantHomeLazyImages(null);
    assert.equal(released, 2, "both distant hydrated rows must be evicted");
    assert.equal(rowRectReads, 3, "eviction must measure only the 3 hydrated rows, not 191");
    assert.equal(
      screen.hydratedHomeLazyRows.size,
      1,
      "evicted rows must be removed from hydratedHomeLazyRows"
    );

    // Second eviction sweep measures only the 1 remaining hydrated row.
    rowRectReads = 0;
    assert.equal(screen.evictDistantHomeLazyImages(null), 0);
    assert.equal(rowRectReads, 1);
  } finally {
    globalThis.getComputedStyle = origGetComputedStyle;
  }
});

test("collapseFocusedPoster does zero querySelectorAll when idle and avoids sync offsetWidth reflow", async () => {
  const source13 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-13-mount-trailer-layer.js", import.meta.url),
      "utf8"
    )
  );
  const rafs = [];
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => {
      rafs.push(cb);
      return rafs.length;
    },
    withResolvedTrailerSource: async () => null,
    internals: {
      metaRepository: {},
      isCollectionFolderItem: () => false,
      resolveTrailerSource: () => null,
      withTimeout: async (p) => p,
      resolveTrailerMetaWithTmdbFallback: async () => null,
      extractYear: () => "",
      LayoutPreferences: { get: () => ({}) },
      homeTrailerCaptionOptions: () => ({}),
      applyTrailerAudioPreferences: (s) => s,
      resolveVetroDirectTrailer: async () => null,
      attachTrailerVideoStream: () => {}
    }
  });
  context.globalThis = context;
  class HTMLElement {}
  context.HTMLElement = HTMLElement;
  vm.runInContext(`${source13}\nglobalThis.api = createHomeScreenMethods13();`, context);

  let qsaCalls = 0;
  let offsetWidthReads = 0;
  const screen = Object.assign(Object.create(context.api), {
    layoutMode: "modern",
    container: {
      querySelector: () => null,
      querySelectorAll: () => {
        qsaCalls += 1;
        return [];
      }
    },
    isPerformanceConstrained: () => false,
    isModernPosterNode: () => true,
    isExpandablePosterNode: () => true,
    hydrateFocusedPosterAssets: () => {},
    revealExpandedPosterTrailingEdge: () => {},
    scheduleTrailerLayerCleanup: () => {},
    setHeroTrailerActive: () => {}
  });

  // Idle collapse: 0 querySelectorAll calls across 191 rows.
  screen.collapseFocusedPoster();
  assert.equal(qsaCalls, 0, "collapseFocusedPoster must not run querySelectorAll when idle");

  // Expand then instant-collapse: tracks in Set, 0 querySelectorAll, 0 sync offsetWidth reflow.
  const card = new context.HTMLElement();
  const cardClasses = new Set(["home-poster-card", "focused"]);
  card.isConnected = true;
  card.style = {
    transition: "width 180ms",
    setProperty(prop, val) {
      this[prop] = val;
    }
  };
  card.classList = {
    add: (n) => cardClasses.add(n),
    remove: (...ns) => ns.forEach((n) => cardClasses.delete(n)),
    contains: (n) => cardClasses.has(n)
  };
  card.querySelector = () => null;
  Object.defineProperty(card, "offsetWidth", {
    get() {
      offsetWidthReads += 1;
      return 300;
    }
  });

  screen.expandFocusedPoster(card);
  assert.equal(cardClasses.has("is-expanded"), true);
  assert.equal(qsaCalls, 0, "expandFocusedPoster must use Set instead of querySelectorAll");

  screen.collapseFocusedPoster(card, { instant: true });
  assert.equal(qsaCalls, 0, "collapseFocusedPoster must use Set instead of querySelectorAll");
  assert.equal(
    offsetWidthReads,
    0,
    "instant collapse must not force sync target.offsetWidth reflow"
  );
  assert.equal(cardClasses.has("is-expanded"), false);
  assert.equal(card.style.transition, "none");

  // Flush double-rAF to restore transition asynchronously.
  while (rafs.length) {
    rafs.shift()();
  }
  assert.equal(card.style.transition, "width 180ms");
});

test("mergeHeroIntoCatalogState updates only matching rows without cloning untouched 190 rows", async () => {
  const source11 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-11-enrich-current-hero-async.js", import.meta.url),
      "utf8"
    )
  );
  const context = vm.createContext({
    console,
    MdbListSettingsStore: { get: () => ({}) },
    isKnownUnrescalableHomeArtwork: () => false,
    releaseHomeArtwork: () => {},
    rescaleHomeArtwork: () => Promise.resolve(null),
    shouldQueueRescale: () => false,
    shouldRescaleHomeArtwork: () => false,
    getTvArtworkPixelRatio: () => 1,
    internals: {
      Router: { getCurrent: () => "home" },
      TmdbSettingsStore: { get: () => ({}) },
      metaRepository: {},
      mdbListRepository: {},
      shouldPreserveHomeRuntimeText: () => false,
      firstNonEmpty: () => "",
      resolveImdbRating: () => null,
      preloadHeroBackdrop: async () => {},
      preloadHeroLogo: async () => {},
      parseRuntimeMinutes: () => 0,
      normalizeCollectionFolderItem: (i) => i,
      withTimeout: async (p) => p,
      fetchModernHeroTmdbEnrichment: async () => null,
      buildHeroIdentity: () => "",
      buildModernHeroPresentation: () => ({})
    }
  });
  context.globalThis = context;
  vm.runInContext(`${source11}\nglobalThis.api = createHomeScreenMethods11();`, context);

  const originalRows = Array.from({ length: 191 }, (_, r) => ({
    homeCatalogKey: `row-${r}`,
    result: {
      data: {
        items: Array.from({ length: 10 }, (__, i) => ({
          id: `tt-${r}-${i}`,
          name: `Title ${r}-${i}`
        }))
      }
    }
  }));
  const originalRowRefs = originalRows.slice();
  const originalItemArrayRefs = originalRows.map((row) => row.result.data.items);

  const screen = Object.assign(Object.create(context.api), {
    heroCandidates: [
      { id: "tt-42-3", name: "Title 42-3" },
      { id: "tt-0-0", name: "Title 0-0" }
    ],
    rows: originalRows
  });

  screen.mergeHeroIntoCatalogState("tt-42-3", { description: "Enriched plot", imdbRating: 8.7 });

  assert.equal(screen.heroCandidates[0].description, "Enriched plot");
  assert.equal(screen.rows[42].result.data.items[3].description, "Enriched plot");
  assert.equal(screen.rows[42].result.data.items[3].imdbRating, 8.7);

  let untouchedClones = 0;
  for (let r = 0; r < 191; r += 1) {
    if (r === 42) continue;
    if (
      screen.rows[r] !== originalRowRefs[r] ||
      screen.rows[r].result.data.items !== originalItemArrayRefs[r]
    ) {
      untouchedClones += 1;
    }
  }
  assert.equal(untouchedClones, 0, "all 190 untouched rows must keep exact reference identity");
});

test("tvPosterRescaler releaseFromPool is O(1) via reverse map, caps 4-core TV workers to 2, and uses O(1) camera scroll count", async () => {
  assert.equal(artworkWorkerCount(4, 2, true), 2, "4-core TV must cap workers to 2");
  assert.equal(artworkWorkerCount(2, 2, true), 1, "2-core TV must use 1 worker");
  assert.equal(artworkWorkerCount(8, 2, true), 3, "8-core TV keeps 3 workers");
  assert.equal(artworkWorkerCount(4, 2), 3, "non-TV default remains backward compatible");

  const origWorker = globalThis.Worker;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const origBlob = globalThis.Blob;
  const origCanvas = globalThis.OffscreenCanvas;
  const origBitmap = globalThis.createImageBitmap;
  const origRaf = globalThis.requestAnimationFrame;
  const origCount = globalThis.__nuvioActiveCameraScrollCount;
  const origDoc = globalThis.document;

  const workers = [];
  let urlSeq = 0;
  let revokedCount = 0;
  let docQueryCalls = 0;
  globalThis.Worker = class FakeWorker {
    constructor() {
      this.posted = [];
      workers.push(this);
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    terminate() {}
  };
  globalThis.OffscreenCanvas = class {};
  globalThis.createImageBitmap = async () => ({});
  globalThis.Blob = class MockBlob {
    constructor(parts) {
      this.parts = parts;
    }
  };
  URL.createObjectURL = () => `blob:test-${++urlSeq}`;
  URL.revokeObjectURL = () => {
    revokedCount += 1;
  };
  delete globalThis.requestAnimationFrame;
  globalThis.__nuvioActiveCameraScrollCount = 0;
  globalThis.document = {
    querySelector: () => {
      docQueryCalls += 1;
      return null;
    }
  };

  try {
    resetHomeArtworkRescaler();
    const urls = [];
    for (let i = 0; i < 650; i += 1) {
      const p = rescaleHomeArtwork(`https://art/${i}.jpg`, {
        width: 220,
        height: 338,
        fit: "cover"
      });
      const worker = workers.find((w) => w.posted.length);
      const job = worker.posted.shift();
      worker.onmessage({
        data: { id: job.id, ok: true, dataUrl: `data:image/jpeg;base64,img-${i}` }
      });
      urls.push(await p);
    }

    // Release every cached entry in O(1) each; linear scan over 650 entries would do ~211k iterations.
    const t0 = performance.now();
    for (let i = 0; i < urls.length; i += 1) {
      releaseHomeArtwork(urls[i]);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(
      elapsedMs < 200,
      `expected fast O(1) release of 650 entries, took ${elapsedMs.toFixed(1)}ms`
    );
    assert.equal(
      docQueryCalls,
      0,
      "rescaler must not call document.querySelector when O(1) counter is set"
    );
    assert.equal(revokedCount, 0);
  } finally {
    resetHomeArtworkRescaler();
    globalThis.Worker = origWorker;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    globalThis.Blob = origBlob;
    globalThis.OffscreenCanvas = origCanvas;
    globalThis.createImageBitmap = origBitmap;
    if (origRaf !== undefined) globalThis.requestAnimationFrame = origRaf;
    if (origCount === undefined) delete globalThis.__nuvioActiveCameraScrollCount;
    else globalThis.__nuvioActiveCameraScrollCount = origCount;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});

test("focusNode calls focusSection and reads track.scrollLeft before .focused mutation; pill guard and reduced-motion cache work", async () => {
  const source02 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-02-restore-modern-focus-state.js", import.meta.url),
      "utf8"
    )
  );
  const source18 = stripModule(
    await readFile(new URL("./homeScreenMethods-18-focus-node.js", import.meta.url), "utf8")
  );
  const source28 = stripModule(
    await readFile(new URL("./homeScreenMethods-28-on-key-down.js", import.meta.url), "utf8")
  );

  // 1. Cached prefers-reduced-motion in homeScreenMethods-02
  let matchMediaCalls = 0;
  let changeListener = null;
  const mql = {
    matches: false,
    addEventListener(type, fn) {
      if (type === "change") changeListener = fn;
    }
  };
  const ctx02 = vm.createContext({
    internals: {
      MODERN_HOME_CONSTANTS: { springScrollStiffness: 180, springScrollDampingRatio: 0.95 },
      findHomeFocusIdentityMatch: () => null,
      MODERN_CAMERA_PAN_EASING: (t) => t
    },
    isModernTvProfile: () => true,
    getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
    performance: { now: () => 0 },
    matchMedia: () => {
      matchMediaCalls += 1;
      return mql;
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    WeakMap,
    Set,
    Math,
    Number,
    Array,
    Object,
    String,
    Boolean
  });
  ctx02.globalThis = ctx02;
  vm.runInContext(`${source02}\nglobalThis.api = createHomeScreenMethods02();`, ctx02);
  const s02 = Object.assign(Object.create(ctx02.api), {
    shouldUseImmediateFocusScroll: () => false
  });
  const makeScrollBox = () => ({
    isConnected: true,
    scrollWidth: 4000,
    clientWidth: 1920,
    scrollLeft: 0,
    classList: { add() {}, remove() {} }
  });
  s02.animateSpringScroll(makeScrollBox(), "x", 300);
  s02.animateSpringScroll(makeScrollBox(), "x", 600);
  assert.equal(matchMediaCalls, 1, "matchMedia must be cached across spring starts");
  assert.equal(
    ctx02.__nuvioActiveCameraScrollCount,
    2,
    "O(1) camera scroll count tracks active containers"
  );
  changeListener({ matches: true });
  const instantBox = makeScrollBox();
  s02.animateSpringScroll(instantBox, "x", 400);
  assert.equal(instantBox.scrollLeft, 400, "reduced-motion change listener updates cached state");
  assert.equal(matchMediaCalls, 1);

  // 2. focusNode ordering: focusSection called + scrollLeft read before .focused class mutations
  const ops = [];
  const ctx18 = vm.createContext({
    createHomeRowWindow: () => ({}),
    isHomeRowWindowSupported: () => false,
    supportsHomeGridRowWindow: () => false,
    HOME_LEGACY_ROW_WINDOW_SELECTOR: "",
    HOME_ROW_WINDOW_SELECTOR: "",
    chunkHomeGridCards: () => [],
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    internals: {
      HOME_PERF_DEBUG: false,
      homePerfNow: () => 0,
      logHomePerf: () => {},
      groupNodesByOffsetTop: () => []
    }
  });
  ctx18.globalThis = ctx18;
  vm.runInContext(`${source18}\nglobalThis.api = createHomeScreenMethods18();`, ctx18);

  const rowSection = { id: "row-1" };
  const track = {
    get scrollLeft() {
      ops.push("read:scrollLeft");
      return 0;
    }
  };
  const current = {
    dataset: { navRow: "0", navCol: "0" },
    classList: {
      remove: (c) => ops.push(`remove:${c}`),
      add: (c) => ops.push(`add:${c}`),
      contains: () => false
    }
  };
  const target = {
    isConnected: true,
    dataset: { navRow: "1", navCol: "0" },
    classList: {
      remove: (c) => ops.push(`remove:${c}`),
      add: (c) => ops.push(`add:${c}`),
      contains: () => true
    },
    closest: (sel) => {
      if (sel.includes(".home-modern-row")) return rowSection;
      if (sel === ".home-track") return track;
      return null;
    }
  };
  const focusedSections = [];
  const s18 = Object.assign(Object.create(ctx18.api), {
    layoutMode: "modern",
    navModel: { rows: [[current], [target, {}]] },
    homeRowWindow: {
      ensureReady: () => {},
      focusSection: (sec) => focusedSections.push(sec)
    },
    refreshPendingHomeTrailerCleanup: () => {},
    getExpandedPosterScrollAdjustments: () => ({ horizontal: 0, vertical: 0 }),
    shouldUseImmediateFocusScroll: () => false,
    focusWithoutAutoScroll: () => {},
    setCurrentFocusedNode: () => {},
    isPerformanceConstrained: () => false,
    isLegacyTvRuntime: () => false,
    scheduleHomeLazyImageHydration: () => {},
    isCollectionFolderNode: () => false,
    setSidebarExpanded: () => {},
    isSidebarNode: () => false,
    isMainNode: () => true,
    rememberMainRowFocus: () => {},
    shouldDeferContinueWatchingFocusEffects: () => false,
    scheduleModernCameraFollow: () => false,
    ensureTrackHorizontalVisibility: () => {},
    ensureMainVerticalVisibility: () => {},
    scheduleModernTrackPaginationForFocus: () => {},
    ensureContinueWatchingRenderAhead: () => {},
    scheduleModernHeroUpdate: () => {},
    scheduleFocusedPosterFlow: () => {}
  });

  s18.focusNode(current, target, "down");
  assert.deepEqual(
    focusedSections,
    [rowSection],
    "focusNode must call homeRowWindow.focusSection(row)"
  );
  assert.ok(
    ops.indexOf("read:scrollLeft") < ops.indexOf("remove:focused"),
    `scrollLeft must be read before .focused mutations, got ${JSON.stringify(ops)}`
  );

  // 3. setModernSidebarPillIconOnly guard in homeScreenMethods-28
  let pillCalls = 0;
  const ctx28 = vm.createContext({
    registerHomeDomNodes: () => {},
    internals: {
      Router: { getCurrent: () => "home" },
      LayoutPreferences: { get: () => ({}) },
      Platform: { isBackEvent: () => false },
      activateLegacySidebarAction: () => {},
      setModernSidebarPillIconOnly: () => {
        pillCalls += 1;
      },
      CW_RENDER_LOAD_AHEAD_ITEMS: 4,
      HOME_LAYOUT_SEQUENCE: ["modern"],
      shouldAppendContinueWatchingItems: () => false,
      isDirectionalKeyCode: (c) => [37, 38, 39, 40].includes(c),
      getDirectionFromKeyCode: () => null,
      resolveContinueWatchingBlurNextUp: () => false,
      renderContinueWatchingCard: () => ""
    }
  });
  ctx28.globalThis = ctx28;
  vm.runInContext(`${source28}\nglobalThis.api = createHomeScreenMethods28();`, ctx28);
  const s28 = Object.assign(Object.create(ctx28.api), {
    layoutMode: "modern",
    layoutPrefs: { modernSidebar: true },
    sidebarExpanded: false,
    pillIconOnly: false,
    container: {},
    getCurrentFocusedNode: () => ({ dataset: {} }),
    markUserInteractionSinceHomePaint: () => {},
    isHomeHoldTarget: () => false,
    cancelPendingContinueWatchingEnter: () => {},
    cancelPendingContinueWatchingHold: () => {},
    cancelModernSidebarPillAutoCollapse: () => {},
    scheduleModernSidebarPillAutoCollapse: () => {},
    cancelFocusedPosterFlow: () => {},
    handleHomeDpad: () => true,
    pauseActiveTrailerLayersForNavigation: () => {}
  });
  s28.onKeyDown({ keyCode: 40 });
  s28.onKeyDown({ keyCode: 40 });
  s28.onKeyDown({ keyCode: 40 });
  assert.equal(pillCalls, 1, "repeated ArrowDown must only toggle pill DOM once");
  s28.onKeyDown({ keyCode: 38 });
  s28.onKeyDown({ keyCode: 38 });
  assert.equal(pillCalls, 2, "repeated ArrowUp must only toggle pill DOM once");
});

test("trailer cleanup defers while input is active, lazy loader ignores #home mutations, and AmbientMode skips querySelectorAll on Home", async () => {
  const source12 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-12-sync-collection-hero-media.js", import.meta.url),
      "utf8"
    )
  );
  const ctx12 = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    cancelIdleCallback: () => {},
    getTrailerCleanupDelayMs: () => 20,
    internals: {
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
      firstNonEmpty: () => "",
      isCollectionFolderItem: () => false,
      normalizeCollectionFolderItem: (i) => i,
      destroyTrailerVideoStream: () => {}
    }
  });
  ctx12.globalThis = ctx12;
  vm.runInContext(`${source12}\nglobalThis.api = createHomeScreenMethods12();`, ctx12);

  let cleared = 0;
  const layer = {
    isConnected: true,
    firstElementChild: { tagName: "IFRAME" },
    classList: {
      add() {},
      remove() {},
      contains: () => true
    },
    querySelector: () => null
  };
  const s12 = Object.assign(Object.create(ctx12.api), {
    lastHomeInputAt: Date.now() - 450,
    clearTrailerLayer: () => {
      cleared += 1;
    }
  });
  s12.scheduleTrailerLayerCleanup(layer);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(cleared, 0, "trailer teardown must defer while input is within 600ms quiet window");
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(cleared, 1, "trailer teardown runs once 600ms quiet window elapses");

  // tvArtworkLazyLoader ignores #home / .home-screen-shell mutations at top of onMutations
  const sourceLoader = stripModule(
    await readFile(new URL("../../images/tvArtworkLazyLoader.js", import.meta.url), "utf8")
  );
  const ctxLoader = vm.createContext({
    console,
    URL,
    setTimeout,
    clearTimeout,
    getHomeArtworkObjectFit: () => "cover",
    isRescalableArtworkFit: () => true,
    releaseArtwork: () => {},
    rescaleArtwork: () => Promise.resolve(null),
    resetArtworkRescaler: () => {},
    shouldRescaleHomeArtwork: () => true,
    getTvArtworkPixelRatio: () => 1,
    registerSessionTeardownHandler: () => {}
  });
  ctxLoader.globalThis = ctxLoader;
  vm.runInContext(`${sourceLoader}\nglobalThis.onMutations = onMutations;`, ctxLoader);

  let addedIterated = 0;
  let removedIterated = 0;
  ctxLoader.onMutations([
    {
      target: { nodeType: 1, id: "home", closest: () => null },
      addedNodes: { forEach: () => (addedIterated += 1) },
      removedNodes: { forEach: () => (removedIterated += 1) }
    },
    {
      target: {
        nodeType: 1,
        id: "",
        closest: (sel) => (sel === ".home-screen-shell" ? {} : null)
      },
      addedNodes: { forEach: () => (addedIterated += 1) },
      removedNodes: { forEach: () => (removedIterated += 1) }
    }
  ]);
  assert.equal(addedIterated, 0, "must skip addedNodes for #home mutations");
  assert.equal(removedIterated, 0, "must skip removedNodes for .home-screen-shell mutations");

  // AmbientMode.tick avoids container.querySelectorAll on Home when mountedHomeTrailerLayers is empty
  const sourceAmbient = stripModule(
    await readFile(new URL("../../ambient/ambientMode.js", import.meta.url), "utf8")
  );
  let ambientQsaCalls = 0;
  const mockHomeScreen = {
    mountedHomeTrailerLayers: new Set(),
    container: {
      querySelectorAll: () => {
        ambientQsaCalls += 1;
        return [];
      }
    }
  };
  const ctxAmbient = vm.createContext({
    Event,
    setTimeout: () => 1,
    clearTimeout: () => {},
    performance: { now: () => 1000 },
    console: { warn() {} },
    document: { hidden: false },
    localStorage: { getItem: () => '{"enabled":true}' },
    Platform: { isWebOS: () => false, isTizen: () => false },
    TizenScreenSaver: { block() {}, unblock() {} },
    isAmbientTrailerPlaying: () => {
      ambientQsaCalls += 1;
      return false;
    },
    Router: { getCurrent: () => "home", getCurrentScreen: () => mockHomeScreen },
    ProfileManager: { getActiveProfileId: () => "1" },
    AmbientModeStore: { get: () => ({ enabled: true, timeoutMinutes: 5, catalogKeys: [] }) },
    loadAmbientSlides: () => new Promise(() => {})
  });
  ctxAmbient.globalThis = ctxAmbient;
  vm.runInContext(`${sourceAmbient}\nglobalThis.subject = AmbientMode;`, ctxAmbient);
  ctxAmbient.subject.dismiss = () => {};
  ctxAmbient.subject.show = () => {};
  ctxAmbient.subject.tick();
  assert.equal(
    ambientQsaCalls,
    0,
    "AmbientMode.tick must not run querySelectorAll on Home when mountedHomeTrailerLayers is empty"
  );
});

test("handleHomeDpad skips isNodeWithinMainViewport when unchanged, track scroll short-circuits mid-spring, and stale catalog refresh uses requestBackgroundRender", async () => {
  const source19 = stripModule(
    await readFile(new URL("./homeScreenMethods-19-handle-home-dpad.js", import.meta.url), "utf8")
  );
  const ctx19 = vm.createContext({
    catalogRequiredExtraDefaults: () => ({}),
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    internals: {
      getLegacySidebarSelectedNode: () => null,
      getModernSidebarSelectedNode: () => null,
      getDirectionFromKeyCode: (code) =>
        ({ 37: "left", 38: "up", 39: "right", 40: "down" })[code] || null,
      MODERN_HOME_CONSTANTS: { verticalScrollSettlePollMs: 16 },
      Router: { getCurrent: () => "home" },
      CW_HOLD_DELAY_MS: 650
    }
  });
  ctx19.globalThis = ctx19;
  vm.runInContext(`${source19}\nglobalThis.api = createHomeScreenMethods19();`, ctx19);

  let viewportCheckCalls = 0;
  let trackQueryCalls = 0;
  let scheduleHydrationCalls = 0;
  const listeners = new Map();
  const viewport = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: () => {}
  };
  const track = {
    matches: (sel) => sel === ".home-track, .home-grid-track",
    querySelector: () => {
      trackQueryCalls += 1;
      return { dataset: {} };
    }
  };
  const nodeA = { dataset: { navRow: "0", navCol: "0" }, classList: { contains: () => false } };
  const nodeB = { dataset: { navRow: "1", navCol: "0" }, classList: { contains: () => false } };
  const s19 = Object.assign(Object.create(ctx19.api), {
    layoutMode: "modern",
    navModel: { sidebar: [], rows: [[nodeA], [nodeB]] },
    lastMainFocus: nodeA,
    hasExternalViewportScrollSinceFocus: false,
    homeLazyImageHydrationSettleTimer: 99,
    getHomeViewport: () => viewport,
    getCurrentFocusedNode: () => nodeA,
    isMainNode: () => true,
    isSidebarNode: () => false,
    shouldSuspendModernViewportFocusSync: () => false,
    isNodeWithinMainViewport: () => {
      viewportCheckCalls += 1;
      return true;
    },
    resolvePreferredNodeForRow: (rowNodes) => rowNodes[0],
    focusNode: () => true,
    shouldUseBoundedHomeImageHydration: () => true,
    isScrollAnimationActive: (target, axis) => target === track && axis === "x",
    isModernHydrationScrollActive: () => true,
    isLegacyTvRuntime: () => false,
    scheduleHomeLazyImageHydration: () => {
      scheduleHydrationCalls += 1;
    }
  });

  // 1. D-pad press when current === lastMainFocus & no external scroll: 0 viewport rect checks.
  s19.handleHomeDpad({ keyCode: 40, preventDefault() {} });
  assert.equal(
    viewportCheckCalls,
    0,
    "handleHomeDpad must skip isNodeWithinMainViewport when unchanged"
  );

  // 2. Mid-spring track scroll with settle timer already armed: short-circuits before track.querySelector.
  s19.bindHomeViewportEvents();
  listeners.get("scroll")({ target: track });
  assert.equal(
    trackQueryCalls,
    0,
    "mid-spring track scroll must short-circuit before track.querySelector"
  );
  assert.equal(scheduleHydrationCalls, 0, "mid-spring track scroll must not re-arm settle timer");
  assert.equal(s19.pendingHomeLazyImageSettleViewportChanged, true);

  // 3. refreshHomeCatalogsIfStale routes through requestBackgroundRender instead of direct render().
  const source04 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-04-get-hero-focus-delay.js", import.meta.url),
      "utf8"
    )
  );
  const ctx04 = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    CW_RELEASE_REFRESH_MARGIN_MS: 0,
    CW_RELEASE_REFRESH_MAX_WAIT_MS: 0,
    nextContinueWatchingReleaseMs: () => null,
    getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
    startHomeContinueWatchingLoad: () => Promise.resolve(),
    catalogRequiredExtraDefaults: () => ({}),
    internals: {
      Router: { getCurrent: () => "home" },
      addonRepository: {
        getInstalledAddons: async () => [
          {
            id: "addon1",
            baseUrl: "https://addon.test",
            displayName: "Addon",
            catalogs: [{ id: "cat1", apiType: "movie", name: "Movies" }]
          }
        ]
      },
      CollectionsStore: { get: () => [] },
      ProfileManager: { getActiveProfileId: () => "p1" },
      StartupSyncService: {},
      ProfileSettingsSyncService: {},
      watchProgressRepository: {},
      watchedItemsRepository: {},
      LayoutPreferences: { get: () => ({}) },
      HomeCatalogStore: { get: () => ({}) },
      getSidebarProfileState: async () => null,
      buildSidebarProfileSignature: () => "",
      getContinueWatchingNextUpSeedOptions: () => ({}),
      buildCatalogOrderKey: (a, t, c) => `${a}:${t}:${c}`,
      catalogShouldShowOnHome: () => true,
      catalogSkipStep: () => 20,
      catalogSupportsExtra: () => false,
      catalogRequiredExtraDefaults: () => ({}),
      MODERN_HOME_CONSTANTS: { verticalScrollSettlePollMs: 16 },
      CW_MAX_VISIBLE_ITEMS: 30,
      HERO_ROTATE_FIRST_DELAY_MS: 8000,
      HERO_ROTATE_INTERVAL_MS: 8000,
      HOME_CATALOG_REFRESH_TTL_MS: 60000,
      HOME_ROUTE_RETURN_SETTLE_MS: 500,
      HOME_STABLE_GATE_TIMEOUT_MS: 5000,
      logHomePerf: () => {},
      homePerfNow: () => 0,
      preloadHeroAssets: async () => {},
      buildHeroIdentity: () => "",
      I18n: { getLocale: () => "en" }
    }
  });
  ctx04.globalThis = ctx04;
  vm.runInContext(`${source04}\nglobalThis.api = createHomeScreenMethods04();`, ctx04);

  let directRenders = 0;
  let backgroundRenders = 0;
  const s04 = Object.assign(Object.create(ctx04.api), {
    hasLoadedOnce: true,
    isInitialHomeLoading: false,
    continueWatchingInitialResolved: true,
    homeLoadToken: 1,
    layoutMode: "modern",
    lastHomeCatalogRefreshAtMs: 0,
    rows: [
      {
        homeCatalogKey: "addon1:movie:cat1",
        addonBaseUrl: "https://addon.test",
        addonId: "addon1",
        result: { status: "success", data: { items: [{ id: "tt1", type: "movie" }] } }
      }
    ],
    getDeferredCatalogBatchSize: () => 4,
    fetchCatalogRows: async () => [
      {
        homeCatalogKey: "addon1:movie:cat1",
        addonBaseUrl: "https://addon.test",
        addonId: "addon1",
        result: { status: "success", data: { items: [{ id: "tt2", type: "movie" }] } }
      }
    ],
    captureCurrentFocusState: () => ({ rowKey: "" }),
    sortAndFilterRows: (rows) => rows,
    render: () => {
      directRenders += 1;
    },
    requestBackgroundRender: () => {
      backgroundRenders += 1;
    }
  });

  const changed = await s04.refreshHomeCatalogsIfStale();
  assert.equal(changed, true);
  assert.equal(
    backgroundRenders,
    1,
    "refreshHomeCatalogsIfStale must route through requestBackgroundRender"
  );
  assert.equal(
    directRenders,
    0,
    "refreshHomeCatalogsIfStale must not bypass input deferral via direct render()"
  );
});

test("FolderDetailScreen prototype isolation, vertical fast-scroll camera counter & syncToViewport, and distant row restore focusSection", async () => {
  // 1. Prototype isolation: child screen inheriting HomeScreen must not mutate HomeScreen's Sets
  const source13 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-13-mount-trailer-layer.js", import.meta.url),
      "utf8"
    )
  );
  const source24 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-24-schedule-home-lazy-image-hydration.js", import.meta.url),
      "utf8"
    )
  );
  const ctxIso = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {},
    withResolvedTrailerSource: async () => null,
    rescaleHomeArtwork: () => Promise.resolve(null),
    releaseHomeArtwork: () => {},
    shouldRescaleHomeArtwork: () => false,
    getTvArtworkPixelRatio: () => 1,
    getHomeArtworkObjectFit: () => "cover",
    isRescalableArtworkFit: () => true,
    getArtworkEvictIdleMs: () => 0,
    getArtworkEvictMarginPx: () => 1600,
    getDeviceMemoryGb: () => 2,
    internals: {
      MODERN_HOME_CONSTANTS: { smartTvLazyHydrationDebounceMs: 0, verticalScrollSettlePollMs: 0 },
      CW_DAYS_CAP: 30,
      HOME_LAZY_IMAGE_LIFECYCLE_SELECTOR: LIFECYCLE_SELECTOR,
      HOME_LAZY_IMAGE_ROW_SELECTOR: ROW_SELECTOR,
      HOME_LEGACY_LAZY_HYDRATION_DEBOUNCE_MS: 180,
      HOME_LEGACY_LAZY_HYDRATION_MAX_PER_FRAME: 2,
      Router: { getCurrent: () => "home" },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
      isSeriesTypeForContinueWatching: () => false,
      isCompletedForContinueWatching: () => false,
      episodeKey: () => "",
      episodeSortKey: () => 0,
      buildNextUpSeedFromWatchedItem: () => null,
      metaRepository: {},
      isCollectionFolderItem: () => false,
      resolveTrailerSource: () => null,
      withTimeout: async (p) => p,
      resolveTrailerMetaWithTmdbFallback: async () => null,
      extractYear: () => "",
      LayoutPreferences: { get: () => ({}) },
      homeTrailerCaptionOptions: () => ({}),
      applyTrailerAudioPreferences: (s) => s,
      resolveVetroDirectTrailer: async () => null,
      attachTrailerVideoStream: () => {}
    }
  });
  ctxIso.globalThis = ctxIso;
  class HTMLElement {}
  class HTMLImageElement extends HTMLElement {}
  ctxIso.HTMLElement = HTMLElement;
  ctxIso.HTMLImageElement = HTMLImageElement;
  vm.runInContext(
    `${source13}\n${source24}\nglobalThis.api = Object.assign(createHomeScreenMethods13(), createHomeScreenMethods24());`,
    ctxIso
  );

  const homeRow = new ctxIso.HTMLElement();
  homeRow.isConnected = true;
  const homeCard = new ctxIso.HTMLElement();
  homeCard.isConnected = true;
  const homeProto = Object.assign(Object.create(ctxIso.api), {
    activeExpandedPosterCards: new Set([homeCard]),
    hydratedHomeLazyRows: new Set([homeRow]),
    isPerformanceConstrained: () => false,
    scheduleTrailerLayerCleanup: () => {},
    setHeroTrailerActive: () => {}
  });
  const folderChild = Object.assign(Object.create(homeProto), {
    container: { querySelector: () => null, querySelectorAll: () => [] }
  });
  folderChild.collapseFocusedPoster();
  folderChild.releaseAllHomeLazyImages();
  assert.equal(
    homeProto.activeExpandedPosterCards.has(homeCard),
    true,
    "FolderDetailScreen.collapseFocusedPoster must not clear HomeScreen.activeExpandedPosterCards"
  );
  assert.equal(
    homeProto.hydratedHomeLazyRows.has(homeRow),
    true,
    "FolderDetailScreen.releaseAllHomeLazyImages must not clear HomeScreen.hydratedHomeLazyRows"
  );

  // 2. Vertical fast scroll updates globalThis.__nuvioActiveCameraScrollCount and syncs homeRowWindow
  const { createHomeScreenMethods17 } =
    await import("./homeScreenMethods-17-end-modern-vertical-fast-scroll.js");
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origNow = globalThis.performance.now;
  const rafs = [];
  let fakeNow = 1000;
  globalThis.requestAnimationFrame = (cb) => {
    rafs.push(cb);
    return rafs.length;
  };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.performance.now = () => fakeNow;
  try {
    const classes = new Set();
    const main = {
      isConnected: true,
      scrollHeight: 6000,
      clientHeight: 600,
      scrollTop: 0,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c)
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 600 })
    };
    const syncCalls = [];
    const fastScreen = {
      ...createHomeScreenMethods17(),
      layoutMode: "modern",
      container: { querySelector: (sel) => (sel === ".home-modern-rows-viewport" ? main : null) },
      navModel: {
        rows: [[{ closest: () => null, getBoundingClientRect: () => ({ top: 0, bottom: 300 }) }]]
      },
      homeRowWindow: {
        syncToViewport: (opts) => syncCalls.push(opts || {})
      },
      shouldUseImmediateFocusScroll: () => false,
      cancelModernCameraFollow: () => {},
      cancelScrollAnimation: () => {},
      getMainFocusAnchor: (n) => n,
      resolveBestVisibleNodeForRow: () => null,
      getCurrentFocusedNode: () => null,
      scheduleHomeLazyImageHydration: () => {}
    };
    assert.equal(fastScreen.startModernVerticalFastScroll(1), true);
    assert.ok(
      globalThis.__nuvioActiveCameraScrollCount > 0,
      "fast scroll must increment O(1) camera scroll count"
    );
    // Step multiple frames to exceed 250px delta and trigger throttled syncToViewport().
    for (let i = 0; i < 8 && rafs.length; i += 1) {
      fakeNow += 32;
      rafs.shift()(fakeNow);
    }
    assert.ok(
      syncCalls.some((c) => !c.immediate),
      "fast scroll tick must call homeRowWindow.syncToViewport() as scroll advances"
    );
    fastScreen.endModernVerticalFastScroll({ land: true });
    assert.equal(
      globalThis.__nuvioActiveCameraScrollCount,
      0,
      "ending fast scroll must clear O(1) camera scroll count"
    );
    assert.ok(
      syncCalls.some((c) => c.immediate === true),
      "landModernVerticalFastScroll must call syncToViewport({ immediate: true })"
    );
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.performance.now = origNow;
  }

  // 3. prepareHomeRowsForRestore & setFocusedNode call homeRowWindow.focusSection
  const source18 = stripModule(
    await readFile(new URL("./homeScreenMethods-18-focus-node.js", import.meta.url), "utf8")
  );
  const ctx18 = vm.createContext({
    createHomeRowWindow: () => ({}),
    isHomeRowWindowSupported: () => false,
    supportsHomeGridRowWindow: () => false,
    HOME_LEGACY_ROW_WINDOW_SELECTOR: "",
    HOME_ROW_WINDOW_SELECTOR: "",
    chunkHomeGridCards: () => [],
    internals: {
      HOME_PERF_DEBUG: false,
      homePerfNow: () => 0,
      logHomePerf: () => {},
      groupNodesByOffsetTop: () => []
    }
  });
  ctx18.globalThis = ctx18;
  vm.runInContext(`${source18}\nglobalThis.api = createHomeScreenMethods18();`, ctx18);
  const restoredSection = { dataset: { rowKey: "row-120" } };
  const focusedSections = [];
  const s18 = Object.assign(Object.create(ctx18.api), {
    syncHomeRowWindow: () => {},
    navModel: { rowSectionByKey: new Map([["row-120", restoredSection]]) },
    homeRowWindow: {
      ensureRowKeysReady: () => {},
      focusSection: (sec) => focusedSections.push(sec)
    }
  });
  s18.prepareHomeRowsForRestore({ rowKey: "row-120", trackStates: {} });
  assert.deepEqual(
    focusedSections,
    [restoredSection],
    "prepareHomeRowsForRestore must call homeRowWindow.focusSection on the restored row"
  );
});
