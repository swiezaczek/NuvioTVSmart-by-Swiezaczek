import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

import {
  artworkWorkerCount,
  artworkWorkerJobSlots,
  rescaleHomeArtwork,
  resetHomeArtworkRescaler
} from "../../images/tvPosterRescaler.js";
import { resetTvRuntimePerformanceProfile } from "../../../platform/tvRuntimePerformance.js";
import { Platform } from "../../../platform/index.js";

const ROW_SELECTOR = ".home-row, .home-modern-row, .home-grid-section, .home-row-continue";
const LIFECYCLE_SELECTOR =
  ".home-main .content-poster, .home-main .home-poster-landscape-logo, .home-main .home-continue-bg";

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

test("tvPosterRescaler caps 4-core TVs to 1 slot per worker (max 2 concurrent) and paces ok:false fallbacks 1/rAF paused during scroll", async () => {
  assert.equal(artworkWorkerJobSlots(4, true), 1, "4-core TV must cap to 1 slot per worker");
  assert.equal(artworkWorkerJobSlots(2, true), 1, "2-core TV must cap to 1 slot per worker");
  assert.equal(artworkWorkerJobSlots(8, true), 2, "8-core TV keeps 2 slots per worker");
  assert.equal(artworkWorkerJobSlots(4, false), 2, "non-TV keeps 2 slots per worker");
  assert.equal(artworkWorkerCount(4, 2, true), 2, "4-core 2GB TV uses 2 workers");

  const prevPlatform = globalThis.__NUVIO_PLATFORM__;
  const prevTizen = globalThis.tizen;
  const prevUa = Object.getOwnPropertyDescriptor(globalThis.navigator, "userAgent");
  const prevCores = Object.getOwnPropertyDescriptor(globalThis.navigator, "hardwareConcurrency");
  const prevMem = Object.getOwnPropertyDescriptor(globalThis.navigator, "deviceMemory");
  const prevLocalStorage = globalThis.localStorage;
  const prevWorker = globalThis.Worker;
  const prevBlob = globalThis.Blob;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevIdle = globalThis.requestIdleCallback;
  const prevCancelIdle = globalThis.cancelIdleCallback;
  const prevScrollCount = globalThis.__nuvioActiveCameraScrollCount;

  const workers = [];
  const rafs = new Map();
  const idles = new Map();
  let nextId = 1;

  try {
    globalThis.__NUVIO_PLATFORM__ = "tizen";
    Platform.current = null;
    globalThis.tizen = {};
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    Object.defineProperty(globalThis.navigator, "userAgent", {
      value:
        "Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.31 Safari/537.36",
      configurable: true
    });
    Object.defineProperty(globalThis.navigator, "hardwareConcurrency", {
      value: 4,
      configurable: true
    });
    Object.defineProperty(globalThis.navigator, "deviceMemory", {
      value: 2,
      configurable: true
    });
    resetTvRuntimePerformanceProfile();

    globalThis.Worker = class FakeWorker {
      constructor() {
        this.posted = [];
        this.terminated = false;
        workers.push(this);
      }
      postMessage(msg) {
        this.posted.push(msg);
      }
      terminate() {
        this.terminated = true;
      }
    };
    globalThis.Blob = class MockBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type || "";
      }
    };
    URL.createObjectURL = () => "blob:worker";
    URL.revokeObjectURL = () => {};
    globalThis.requestAnimationFrame = (cb) => {
      const id = nextId++;
      rafs.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => rafs.delete(id);
    globalThis.requestIdleCallback = (cb) => {
      const id = nextId++;
      idles.set(id, cb);
      return id;
    };
    globalThis.cancelIdleCallback = (id) => idles.delete(id);
    globalThis.__nuvioActiveCameraScrollCount = 1;

    resetHomeArtworkRescaler();
    const box = { width: 411, height: 233, fit: "fill", priority: 0 };
    const settled = [];
    const promises = Array.from({ length: 4 }, (_, index) =>
      rescaleHomeArtwork(`https://cdn.example/collections/cover-${index}.webp`, box).then((val) => {
        settled.push({ index, val });
        return val;
      })
    );

    assert.equal(workers.length, 2, "4-core TV spawns exactly 2 workers");
    const totalInFlight = workers.reduce((sum, w) => sum + w.posted.length, 0);
    assert.equal(
      totalInFlight,
      2,
      "4-core TV must cap in-flight jobs to 1 per worker (2 total across 2 workers)"
    );
    assert.equal(workers[0].posted.length, 1);
    assert.equal(workers[1].posted.length, 1);

    // Reply ok:false (animated webp) on both active workers while camera scroll is active.
    const jobA = workers[0].posted.shift();
    const jobB = workers[1].posted.shift();
    workers[0].onmessage({ data: { id: jobA.id, ok: false, reason: "animated webp" } });
    workers[1].onmessage({ data: { id: jobB.id, ok: false, reason: "animated webp" } });

    await Promise.resolve();
    assert.equal(
      settled.length,
      0,
      "ok:false fallbacks must wait for paced rAF instead of slamming synchronously"
    );

    // Flush rAF while camera scroll is active -> still paused.
    const flushOneRaf = () => {
      const first = rafs.entries().next().value;
      if (!first) return false;
      rafs.delete(first[0]);
      first[1]();
      return true;
    };
    assert.equal(flushOneRaf(), true);
    await Promise.resolve();
    assert.equal(settled.length, 0, "ok:false fallback must remain paused during camera scroll");

    // End camera scroll -> strictly 1 visible fallback settles per rAF frame.
    globalThis.__nuvioActiveCameraScrollCount = 0;
    assert.equal(flushOneRaf(), true);
    await Promise.resolve();
    assert.equal(settled.length, 1, "frame 1 settles exactly 1 visible ok:false fallback");

    assert.equal(flushOneRaf(), true);
    await Promise.resolve();
    assert.equal(settled.length, 2, "frame 2 settles 2nd visible ok:false fallback");

    // Drain remaining 2 jobs cleanly.
    while (workers.some((w) => w.posted.length)) {
      const worker = workers.find((w) => w.posted.length);
      const job = worker.posted.shift();
      worker.onmessage({ data: { id: job.id, ok: false, reason: "animated webp" } });
    }
    while (flushOneRaf()) {
      await Promise.resolve();
    }
    const results = await Promise.all(promises);
    assert.deepEqual(results, [null, null, null, null]);
  } finally {
    resetHomeArtworkRescaler();
    globalThis.__NUVIO_PLATFORM__ = prevPlatform;
    Platform.current = null;
    if (prevTizen === undefined) delete globalThis.tizen;
    else globalThis.tizen = prevTizen;
    if (prevUa) Object.defineProperty(globalThis.navigator, "userAgent", prevUa);
    if (prevCores) Object.defineProperty(globalThis.navigator, "hardwareConcurrency", prevCores);
    if (prevMem) Object.defineProperty(globalThis.navigator, "deviceMemory", prevMem);
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
    globalThis.Worker = prevWorker;
    globalThis.Blob = prevBlob;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prevRaf;
    if (prevCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = prevCancelRaf;
    if (prevIdle === undefined) delete globalThis.requestIdleCallback;
    else globalThis.requestIdleCallback = prevIdle;
    if (prevCancelIdle === undefined) delete globalThis.cancelIdleCallback;
    else globalThis.cancelIdleCallback = prevCancelIdle;
    if (prevScrollCount === undefined) delete globalThis.__nuvioActiveCameraScrollCount;
    else globalThis.__nuvioActiveCameraScrollCount = prevScrollCount;
    resetTvRuntimePerformanceProfile();
  }
});

test("homeScreenMethods-24 sets decoding='async', paces direct/fallback commits 1/rAF paused during scroll, and keeps cached hits instant", async () => {
  const source24 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-24-schedule-home-lazy-image-hydration.js", import.meta.url),
      "utf8"
    )
  );
  const rafs = new Map();
  const idles = new Map();
  let nextId = 1;
  const cachedUrls = new Map([["https://art/cached.jpg", "data:image/jpeg;base64,cached"]]);

  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => {
      const id = nextId++;
      rafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => rafs.delete(id),
    requestIdleCallback: (cb) => {
      const id = nextId++;
      idles.set(id, cb);
      return id;
    },
    cancelIdleCallback: (id) => idles.delete(id),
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
      buildNextUpSeedFromWatchedItem: () => null
    },
    rescaleHomeArtwork: (url) => Promise.resolve(cachedUrls.get(url) || null),
    releaseHomeArtwork: () => {},
    shouldRescaleHomeArtwork: () => true,
    getTvArtworkPixelRatio: () => 1,
    getHomeArtworkObjectFit: () => "fill",
    isRescalableArtworkFit: (fit) => fit === "cover" || fit === "fill",
    getArtworkEvictIdleMs: () => 0,
    getArtworkEvictMarginPx: () => 1600,
    getDeviceMemoryGb: () => 2
  });
  context.globalThis = context;
  context.innerWidth = 1920;
  context.innerHeight = 1080;
  context.document = { documentElement: { clientWidth: 1920, clientHeight: 1080 } };
  context.__nuvioActiveCameraScrollCount = 1;
  class HTMLElement {}
  class HTMLImageElement extends HTMLElement {}
  context.HTMLElement = HTMLElement;
  context.HTMLImageElement = HTMLImageElement;
  vm.runInContext(`${source24}\nglobalThis.api = createHomeScreenMethods24();`, context);

  const row = new context.HTMLElement();
  row.isConnected = true;
  row.getBoundingClientRect = () => ({ top: 200, bottom: 520, left: 0, right: 1920 });
  row.closest = (sel) => (sel === ROW_SELECTOR ? row : null);

  const makeImg = (src, left, { className = "content-poster", complete = false } = {}) => {
    const img = new context.HTMLImageElement();
    const attrs = new Map();
    if (complete) {
      attrs.set("src", src);
      img.complete = true;
      img.naturalWidth = 411;
    }
    img.isConnected = true;
    img.dataset = { src };
    img.loading = "";
    img.decoding = "";
    img.classList = { contains: (name) => name === className };
    img.closest = (sel) => (sel === ROW_SELECTOR ? row : null);
    img.getBoundingClientRect = () => ({
      top: 200,
      bottom: 520,
      left,
      right: left + 300,
      width: 300,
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
    return img;
  };

  const imgFallback1 = makeImg("https://art/col-1.png", 100);
  const imgFallback2 = makeImg("https://art/col-2.webp", 450);
  const imgLogo = makeImg("https://art/logo.png", 800, {
    className: "home-poster-landscape-logo"
  });
  const imgCached = makeImg("https://art/cached.jpg", 1150);
  const imgComplete = makeImg("https://art/already.png", 1500, { complete: true });

  const screen = Object.assign(Object.create(context.api), {
    layoutMode: "modern",
    isPerformanceConstrained: () => false,
    isLegacyTvRuntime: () => false
  });

  screen.assignHomeLazyImageSource(imgFallback1, imgFallback1.dataset.src, 0);
  screen.assignHomeLazyImageSource(imgFallback2, imgFallback2.dataset.src, 0);
  screen.assignHomeLazyImageSource(imgLogo, imgLogo.dataset.src, 0, {
    rect: imgLogo.getBoundingClientRect()
  });
  screen.assignHomeLazyImageSource(imgCached, imgCached.dataset.src, 0);
  screen.assignHomeLazyImageSource(imgComplete, imgComplete.dataset.src, 0);

  await Promise.resolve();
  await Promise.resolve();

  // All Home lazy images get decoding="async".
  assert.equal(imgFallback1.decoding, "async");
  assert.equal(imgFallback2.decoding, "async");
  assert.equal(imgLogo.decoding, "async");
  assert.equal(imgCached.decoding, "async");
  assert.equal(imgComplete.decoding, "async");

  // Cached rescaled hit and already-complete image remain instant.
  assert.equal(imgCached.src, "data:image/jpeg;base64,cached");
  assert.equal(imgComplete.src, "https://art/already.png");

  // Direct/fallback images must NOT slam while camera scroll is active.
  const countCommitted = () =>
    [imgLogo, imgFallback1, imgFallback2].filter((img) => Boolean(img.src)).length;
  assert.equal(countCommitted(), 0, "direct/fallback images wait for rAF");

  const flushOneRaf = () => {
    const first = rafs.entries().next().value;
    if (!first) return false;
    rafs.delete(first[0]);
    first[1]();
    return true;
  };
  assert.equal(flushOneRaf(), true);
  assert.equal(countCommitted(), 0, "direct/fallback commits stay paused during camera scroll");

  // End camera scroll -> strictly <= 1 visible direct/fallback commit per rAF frame.
  context.__nuvioActiveCameraScrollCount = 0;
  assert.equal(flushOneRaf(), true);
  assert.equal(countCommitted(), 1, "rAF 1 commits strictly 1 direct/fallback image");

  assert.equal(flushOneRaf(), true);
  assert.equal(countCommitted(), 2, "rAF 2 commits 2nd direct/fallback image");

  assert.equal(flushOneRaf(), true);
  assert.equal(countCommitted(), 3, "rAF 3 commits 3rd direct/fallback image");
});

test("modern TV hydrateHomeLazyImages hydrates in-viewport rows first and defers offscreen lookahead rows until >=850ms input quiet", async () => {
  const source24 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-24-schedule-home-lazy-image-hydration.js", import.meta.url),
      "utf8"
    )
  );
  let now = 10000;
  let nextTimerId = 1;
  const timers = new Map();
  const context = vm.createContext({
    console,
    Date: { now: () => now },
    setTimeout: (cb, delay = 0) => {
      const id = nextTimerId++;
      timers.set(id, { id, cb, runAt: now + Math.max(0, Number(delay || 0)) });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {},
    internals: {
      MODERN_HOME_CONSTANTS: { smartTvLazyHydrationDebounceMs: 10, verticalScrollSettlePollMs: 10 },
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
    shouldRescaleHomeArtwork: () => false,
    getTvArtworkPixelRatio: () => 1,
    getHomeArtworkObjectFit: () => "fill",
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

  const advanceTime = (ms) => {
    const target = now + ms;
    while (true) {
      const due = Array.from(timers.values())
        .filter((t) => t.runAt <= target)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id);
      if (!due.length) break;
      const next = due[0];
      timers.delete(next.id);
      now = next.runAt;
      next.cb();
    }
    now = target;
  };

  const makeRow = (top, src) => {
    const row = new context.HTMLElement();
    row.isConnected = true;
    row.getBoundingClientRect = () => ({ top, bottom: top + 300, left: 0, right: 1920 });
    row.querySelector = () => ({});
    row.closest = (sel) => (sel === ROW_SELECTOR ? row : null);
    const img = new context.HTMLImageElement();
    const attrs = new Map();
    img.isConnected = true;
    img.dataset = { src };
    img.classList = { contains: (n) => n === "content-poster" };
    img.closest = (sel) => (sel === ROW_SELECTOR ? row : null);
    img.getBoundingClientRect = () => ({
      top,
      bottom: top + 300,
      left: 120,
      right: 420,
      width: 300,
      height: 300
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
    return { row, img };
  };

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
  const visibleRow = makeRow(400, "https://art/visible-row.webp");
  const aboveOffscreenRow = makeRow(-420, "https://art/above-offscreen.webp");
  const belowLookaheadRow = makeRow(1200, "https://art/below-lookahead.webp");
  const farNeighborRow = makeRow(1500, "https://art/far-neighbor.webp");

  const anchor = new context.HTMLElement();
  anchor.isConnected = true;
  anchor.offsetWidth = 248;
  anchor.closest = (sel) => (sel === ROW_SELECTOR ? visibleRow.row : null);
  anchor.querySelector = () => null;

  const screen = Object.assign(Object.create(context.api), {
    layoutMode: "modern",
    container: {
      querySelector: (sel) => (sel === ".home-modern-rows-viewport" ? viewport : null),
      querySelectorAll: () => [
        aboveOffscreenRow.img,
        visibleRow.img,
        belowLookaheadRow.img,
        farNeighborRow.img
      ]
    },
    homeLazyImageHydrationIndex: [
      { row: aboveOffscreenRow.row, images: [aboveOffscreenRow.img] },
      { row: visibleRow.row, images: [visibleRow.img] },
      { row: belowLookaheadRow.row, images: [belowLookaheadRow.img] },
      { row: farNeighborRow.row, images: [farNeighborRow.img] }
    ],
    lastHomeInputAt: now,
    isPerformanceConstrained: () => false,
    isLegacyTvRuntime: () => false,
    isSidebarFocusActive: () => false,
    shouldUseImmediateFocusScroll: () => false,
    isModernHydrationScrollActive: () => false,
    isScrollAnimationActive: () => false,
    getCurrentFocusedNode: () => anchor
  });

  // Quick pass at +230ms after input: hydrates visible row ONLY, defers strictly offscreen rows.
  advanceTime(230);
  screen.hydrateHomeLazyImages(anchor, { forceFullScan: true });
  assert.equal(visibleRow.img.src, "https://art/visible-row.webp", "in-viewport row hydrates");
  assert.equal(
    aboveOffscreenRow.img.src,
    "",
    "strictly offscreen row above viewport stays deferred"
  );
  assert.equal(
    belowLookaheadRow.img.src,
    "",
    "strictly offscreen lookahead row below viewport stays deferred during active stepping"
  );
  assert.equal(farNeighborRow.img.src, "", "far neighbor row stays deferred");

  // User steps again at +750ms (before 850ms quiet): offscreen lookahead must stay deferred!
  advanceTime(520); // t = 750ms
  screen.lastHomeInputAt = now;
  advanceTime(200); // t = 950ms (only 200ms since last input)
  assert.equal(
    belowLookaheadRow.img.src,
    "",
    "750ms stepping cadence must not trigger offscreen WebP decodes"
  );

  // Let input rest past 850ms since last key (at 750 + 850 = 1600ms -> +650ms more).
  advanceTime(650);
  assert.equal(
    aboveOffscreenRow.img.src,
    "https://art/above-offscreen.webp",
    "above lookahead row hydrates after >=850ms quiet"
  );
  assert.equal(
    belowLookaheadRow.img.src,
    "https://art/below-lookahead.webp",
    "below lookahead row hydrates after >=850ms quiet"
  );
  assert.equal(farNeighborRow.img.src, "", "far neighbor waits for 1450ms quiet");

  // Rest past 1450ms total quiet -> wider neighbor row hydrates too.
  advanceTime(650);
  assert.equal(
    farNeighborRow.img.src,
    "https://art/far-neighbor.webp",
    "far neighbor row hydrates after >=1450ms quiet"
  );
});

test("collection animated WebP focus overlay sets decoding='async', immediately clears src and detaches on blur, cancels pending timer, and remounts on refocus", async () => {
  const source05 = stripModule(
    await readFile(new URL("./homeScreenMethods-05-apply-hero-to-dom.js", import.meta.url), "utf8")
  );
  const source11 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-11-enrich-current-hero-async.js", import.meta.url),
      "utf8"
    )
  );

  const clearedTimers = [];
  const canceledRafs = [];
  const context = vm.createContext({
    console,
    clearTimeout: (id) => clearedTimers.push(id),
    cancelAnimationFrame: (id) => canceledRafs.push(id),
    MdbListSettingsStore: { get: () => ({}) },
    ensureHeroMdbListRatings: async () => {},
    registerHomeDomNodes: () => {},
    createHeroDescriptionAutoScroller: () => ({ apply() {}, stop() {} }),
    isKnownUnrescalableHomeArtwork: () => true,
    releaseHomeArtwork: () => {},
    rescaleHomeArtwork: () => Promise.resolve(null),
    shouldQueueRescale: () => false,
    shouldRescaleHomeArtwork: () => true,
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
      buildModernHeroPresentation: () => ({}),
      getTvHeroTransitionMode: () => "single-layer",
      focusWithoutAutoScroll: () => {},
      setLegacySidebarExpanded: () => {},
      HOME_LEGACY_HERO_BACKDROP_CROSSFADE_MS: 0,
      HOME_MODERN_HERO_BACKDROP_CROSSFADE_MS: 0,
      escapeHtml: String,
      animateHeroBackdropSwap: () => {},
      animateHeroLogoSwap: () => {},
      normalizeHomeRowItem: (r, i) => i,
      normalizeContinueWatchingItem: (i) => i,
      buildHeroDisplayModel: () => ({}),
      renderModernHeroPrimary: () => "",
      renderModernHeroSecondary: () => "",
      renderMetaTokens: () => "",
      buildHeroIndicators: () => ""
    }
  });
  context.globalThis = context;

  class FakeElement {
    constructor(tag) {
      this.tagName = tag;
      this.className = "";
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.isConnected = true;
      const classes = new Set();
      this.classList = {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c)
      };
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
      this.isConnected = false;
      this.removed = true;
    }
    querySelector(sel) {
      const cls = sel.replace(/^\./, "");
      for (const child of this.children) {
        if (
          String(child.className || "")
            .split(" ")
            .includes(cls)
        )
          return child;
        const nested = child.querySelector(sel);
        if (nested) return nested;
      }
      return null;
    }
  }
  class FakeImageElement extends FakeElement {
    constructor() {
      super("IMG");
      this.srcAssignments = [];
      this.decoding = "";
    }
    get src() {
      return this.attributes.get("src") || "";
    }
    set src(value) {
      this.srcAssignments.push(value);
      this.attributes.set("src", String(value));
    }
  }
  context.HTMLElement = FakeElement;
  context.HTMLImageElement = FakeImageElement;
  context.document = {
    createElement: (tag) => (tag === "img" ? new FakeImageElement() : new FakeElement(tag))
  };

  vm.runInContext(
    `${source05}\n${source11}\nglobalThis.api = Object.assign(createHomeScreenMethods05(), createHomeScreenMethods11());`,
    context
  );

  const webpUrl = "https://cdn.example/collections/netflix/focused/netflix.webp";
  const card = new FakeElement("ARTICLE");
  card.dataset.focusGifEnabled = "true";
  card.dataset.focusGifSrc = webpUrl;
  const frame = new FakeElement("DIV");
  frame.className = "home-poster-frame";
  card.appendChild(frame);
  const initialImg = new FakeImageElement();
  initialImg.className = "home-poster-focus-gif";
  initialImg.dataset.src = webpUrl;
  frame.appendChild(initialImg);

  const otherCard = new FakeElement("ARTICLE");
  const screen = Object.assign(Object.create(context.api), {
    currentFocusedNode: card,
    collectionFocusGifTimer: 42,
    collectionFocusGifRaf: 77
  });

  // Focus mounts animated WebP with decoding="async".
  screen.hydrateCollectionFocusGif(card, true);
  assert.equal(initialImg.decoding, "async");
  assert.equal(initialImg.getAttribute("src"), webpUrl);
  assert.equal(card.classList.contains("is-focus-gif-active"), true);

  // Moving focus away cancels pending timer/rAF, writes src="", removes src attr, and detaches <img>.
  screen.setCurrentFocusedNode(otherCard);
  assert.deepEqual(clearedTimers, [42], "pending focus GIF timer must be cancelled on blur");
  assert.deepEqual(canceledRafs, [77], "pending focus GIF rAF must be cancelled on blur");
  assert.equal(screen.collectionFocusGifTimer, null);
  assert.equal(screen.collectionFocusGifRaf, 0);
  assert.ok(
    initialImg.srcAssignments.includes(""),
    "must assign img.src = '' to abort in-flight WebP decode"
  );
  assert.equal(initialImg.getAttribute("src"), null);
  assert.equal(initialImg.removed, true, "animated WebP <img> must be detached on blur");
  assert.equal(frame.children.length, 0);
  assert.equal(card.classList.contains("is-focus-gif-active"), false);

  // Refocusing the same card remounts a fresh <img> with decoding="async" and paints again.
  const registeredNodes = [];
  context.registerHomeDomNodes = (nodes) => {
    nodes.forEach((n) => registeredNodes.push({ node: n, srcAtRegister: n.getAttribute("src") }));
  };
  const prevCreate = context.document.createElement;
  context.document.createElement = (tag) => {
    const el = prevCreate(tag);
    el.ownerDocument = { importNode: (node) => node };
    return el;
  };
  screen.hydrateCollectionFocusGif(card, true);
  const remounted = frame.querySelector(".home-poster-focus-gif");
  assert.ok(remounted && remounted !== initialImg, "refocus mounts a fresh <img>");
  assert.equal(remounted.decoding, "async");
  assert.equal(remounted.getAttribute("src"), webpUrl);
  assert.equal(card.classList.contains("is-focus-gif-active"), true);
  assert.equal(
    registeredNodes.length,
    1,
    "remounted focus GIF <img> must register with homeDomUpdate"
  );
  assert.equal(registeredNodes[0].node, remounted);
  assert.equal(
    registeredNodes[0].srcAtRegister,
    null,
    "registerHomeDomNodes must run before paint() assigns src"
  );
});

test("direct-commit pacer is per-instance (isolated from FolderDetailScreen), restores pending data-src on preserved TV cleanup, and in-flight focusGif rescale aborts on preserved cleanup", async () => {
  const source24 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-24-schedule-home-lazy-image-hydration.js", import.meta.url),
      "utf8"
    )
  );
  const source30 = stripModule(
    await readFile(new URL("./homeScreenMethods-30-cleanup.js", import.meta.url), "utf8")
  );
  const source11 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-11-enrich-current-hero-async.js", import.meta.url),
      "utf8"
    )
  );

  const rafs = new Map();
  let nextRafId = 1;
  let resolveGifRescale = null;
  const releasedGifUrls = [];

  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => rafs.delete(id),
    MdbListSettingsStore: { get: () => ({}) },
    registerHomeDomNodes: () => {},
    isKnownUnrescalableHomeArtwork: () => false,
    shouldQueueRescale: () => true,
    shouldRescaleHomeArtwork: () => true,
    rescaleHomeArtwork: (url) => {
      if (url.includes("focus-static")) {
        return new Promise((resolve) => {
          resolveGifRescale = resolve;
        });
      }
      return Promise.resolve(null);
    },
    releaseHomeArtwork: (url) => {
      if (url) releasedGifUrls.push(url);
    },
    resetHomeArtworkRescaler: () => {},
    resetHeroLogoRescaleCache: () => {},
    resetHeroArtworkWorker: () => {},
    getTvArtworkPixelRatio: () => 1,
    getHomeArtworkObjectFit: () => "contain",
    isRescalableArtworkFit: (fit) => fit === "cover" || fit === "fill",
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
      ScreenUtils: { hide() {} },
      Platform: { isTizen: () => true, isWebOS: () => false },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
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
      buildModernHeroPresentation: () => ({}),
      isSeriesTypeForContinueWatching: () => false,
      isCompletedForContinueWatching: () => false,
      episodeKey: () => "",
      episodeSortKey: () => 0,
      buildNextUpSeedFromWatchedItem: () => null
    }
  });
  context.globalThis = context;
  context.innerWidth = 1920;
  context.innerHeight = 1080;
  context.document = { documentElement: { clientWidth: 1920, clientHeight: 1080 } };
  context.__nuvioActiveCameraScrollCount = 0;

  class HTMLElement {}
  class HTMLImageElement extends HTMLElement {}
  context.HTMLElement = HTMLElement;
  context.HTMLImageElement = HTMLImageElement;

  vm.runInContext(
    `${source24}\n${source30}\n${source11}\nglobalThis.api = Object.assign(createHomeScreenMethods24(), createHomeScreenMethods30(), createHomeScreenMethods11());`,
    context
  );

  const makeLazyImg = (src) => {
    const img = new context.HTMLImageElement();
    const attrs = new Map();
    img.isConnected = true;
    img.dataset = { src };
    img.classList = { contains: (n) => n === "content-poster" };
    img.closest = () => null;
    img.getBoundingClientRect = () => ({
      top: 100,
      bottom: 400,
      left: 100,
      right: 320,
      width: 220,
      height: 300
    });
    img.getAttribute = (n) => (attrs.has(n) ? attrs.get(n) : null);
    img.setAttribute = (n, v) => attrs.set(n, String(v));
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
    return img;
  };

  const homeImg = makeLazyImg("https://art/home-direct.png");
  const folderImg = makeLazyImg("https://art/folder-direct.png");

  const homeClasses = new Set();
  const homeScreen = Object.assign(Object.create(context.api), {
    container: {
      childNodes: [{}],
      classList: {
        add: (c) => homeClasses.add(c),
        remove: (c) => homeClasses.delete(c),
        contains: (c) => homeClasses.has(c)
      },
      style: { setProperty() {}, removeProperty() {} },
      querySelectorAll: () => []
    },
    rows: [{}],
    hasLoadedOnce: true,
    homeDomPreserved: false,
    pendingHomeLazyImageIncludeLookaheadRows: true,
    isPerformanceConstrained: () => false,
    isLegacyTvRuntime: () => false
  });
  [
    "cancelFocusedPosterFlow",
    "cancelInitialHomeLoadTimeout",
    "cancelModernCameraFollow",
    "cancelModernSidebarPillAutoCollapse",
    "cancelPendingContinueWatchingEnter",
    "cancelPendingContinueWatchingHold",
    "cancelPendingHeroFocus",
    "cancelScheduledRender",
    "clearFocusedPosterFlowState",
    "clearHomeTrailerLayers",
    "collapseFocusedPoster",
    "destroyHomeHoldDialog",
    "endModernVerticalFastScroll",
    "persistCurrentFocusState",
    "stopHeroRotation",
    "teardownContinueWatchingProgressiveRendering",
    "teardownGridStickyHeader",
    "teardownModernTrackScrollPagination",
    "unlockHomeHoldFocus"
  ].forEach((name) => {
    homeScreen[name] = () => {};
  });

  // FolderDetailScreen inherits HomeScreen via prototype chain.
  const folderScreen = Object.assign(Object.create(homeScreen), {
    container: { querySelectorAll: () => [] }
  });

  // Enqueue direct commit on HomeScreen, then cancel on FolderDetailScreen -> Home queue must survive!
  homeScreen.assignHomeLazyImageSource(homeImg, homeImg.dataset.src, 0);
  folderScreen.assignHomeLazyImageSource(folderImg, folderImg.dataset.src, 0);
  assert.equal(rafs.size, 2, "each screen owns an isolated direct-commit pacer & rAF");

  folderScreen.cancelHomeLazyImageDirectCommits({ restorePending: true });
  assert.equal(folderImg.dataset.src, "https://art/folder-direct.png");
  assert.equal(rafs.size, 1, "cancelling FolderDetailScreen must not cancel HomeScreen's rAF");
  assert.equal(homeImg.dataset.src, undefined, "HomeScreen's queued image remains queued");

  // Start an in-flight static focusGif rescale on a focused collection card.
  const gifImg = makeLazyImg("https://art/focus-static.jpg");
  const cardClasses = new Set(["focused"]);
  const focusCardNode = {
    querySelector: (sel) => (sel === ".home-poster-focus-gif" ? gifImg : null),
    classList: {
      add: (c) => cardClasses.add(c),
      remove: (c) => cardClasses.delete(c),
      contains: (c) => cardClasses.has(c)
    }
  };
  homeScreen.hydrateCollectionFocusGif(focusCardNode, true);
  assert.equal(typeof resolveGifRescale, "function", "in-flight focusGif rescale started");

  // TV preserved Home cleanup: cancels Home direct-commit rAF, restores data-src, resets flag,
  // and invalidates in-flight focusGif rescale even though .focused remains on the preserved card.
  homeScreen.cleanup();
  assert.equal(homeScreen.homeDomPreserved, true);
  assert.equal(homeScreen.pendingHomeLazyImageIncludeLookaheadRows, false);
  assert.equal(rafs.size, 0, "cleanup must cancel pending direct-commit rAF");
  assert.equal(homeImg.src, "", "hidden preserved Home image must not commit during playback");
  assert.equal(
    homeImg.dataset.src,
    "https://art/home-direct.png",
    "cleanup with preserved DOM must restore data-src so returning to Home hydrates cleanly"
  );

  // Late focusGif rescale reply after preserved cleanup must release blob and NOT paint hidden DOM.
  resolveGifRescale("blob:late-after-cleanup");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(gifImg.getAttribute("src"), null, "late rescale must not paint preserved Home DOM");
  assert.deepEqual(releasedGifUrls, ["blob:late-after-cleanup"]);
});

test("getHeroBackdropResizeWidth uses getTvArtworkPixelRatio and caps Modern corner hero <=1440 and fullscreen <=1920 on 4K panels", async () => {
  const prevInnerWidth = globalThis.innerWidth;
  const prevScreen = globalThis.screen;
  const prevDpr = globalThis.devicePixelRatio;
  const prevDocument = globalThis.document;
  try {
    const { getHeroBackdropResizeWidth } =
      await import("./homeScreenHelpers-02-extract-release-date-text.js");

    // 4K Samsung S90C panel (1920 CSS viewport, 3840 physical screen, DPR 2): never 3840!
    globalThis.innerWidth = 1920;
    globalThis.screen = { width: 3840 };
    globalThis.devicePixelRatio = 2;
    globalThis.document = {
      querySelector: (sel) => (sel.includes(".home-modern-hero-media") ? {} : null)
    };
    assert.equal(
      getHeroBackdropResizeWidth({ layoutMode: "modern" }),
      1440,
      "Modern corner hero on 4K panel must cap to <= 1440"
    );
    assert.equal(
      getHeroBackdropResizeWidth(),
      1440,
      "Modern corner hero auto-detected from DOM must cap to <= 1440"
    );
    assert.equal(
      getHeroBackdropResizeWidth({ layoutMode: "classic" }),
      1920,
      "Fullscreen hero on 4K panel must cap to <= 1920 (never 3840)"
    );

    // 1080p webOS panel reporting DPR 2: getTvArtworkPixelRatio() -> 1, capped cleanly.
    globalThis.innerWidth = 1920;
    globalThis.screen = { width: 1920 };
    globalThis.devicePixelRatio = 2;
    globalThis.document = { querySelector: () => null };
    assert.equal(getHeroBackdropResizeWidth(), 1920);
    assert.equal(getHeroBackdropResizeWidth({ layoutMode: "modern" }), 1440);
  } finally {
    globalThis.innerWidth = prevInnerWidth;
    globalThis.screen = prevScreen;
    globalThis.devicePixelRatio = prevDpr;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test("warmStreamingLibs on TV defers past 15s boot and 4s input-quiet window while on-demand loadStreamingLibs stays immediate", async () => {
  let now = 1000;
  let nextTimerId = 1;
  const timers = new Map();
  const idleCallbacks = [];
  const appendedScripts = [];
  const listeners = new Map();

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origDateNow = Date.now;
  const origRic = globalThis.requestIdleCallback;
  const origDoc = globalThis.document;
  const origHls = globalThis.Hls;
  const origDash = globalThis.dashjs;
  const origScrollCount = globalThis.__nuvioActiveCameraScrollCount;

  try {
    delete globalThis.Hls;
    delete globalThis.dashjs;
    globalThis.__nuvioActiveCameraScrollCount = 0;
    Date.now = () => now;
    globalThis.setTimeout = (cb, delay = 0) => {
      const id = nextTimerId++;
      timers.set(id, {
        id,
        cb,
        delay: Number(delay || 0),
        runAt: now + Math.max(0, Number(delay || 0))
      });
      return id;
    };
    globalThis.clearTimeout = (id) => timers.delete(id);
    globalThis.requestIdleCallback = (cb) => {
      idleCallbacks.push(cb);
      return idleCallbacks.length;
    };
    globalThis.document = {
      addEventListener(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
      },
      removeEventListener(name, fn) {
        listeners.get(name)?.delete(fn);
      },
      createElement() {
        return {
          src: "",
          async: false,
          onload: null,
          onerror: null,
          remove() {}
        };
      },
      head: {
        appendChild(script) {
          appendedScripts.push(script.src);
          if (script.src.includes("hls")) {
            globalThis.Hls = function MockHls() {};
          } else if (script.src.includes("dash")) {
            globalThis.dashjs = { MediaPlayer: () => ({}) };
          }
          queueMicrotask(() => script.onload?.());
        }
      }
    };

    const advanceTime = (ms) => {
      const target = now + ms;
      while (true) {
        const due = Array.from(timers.values())
          .filter((entry) => entry.runAt <= target)
          .sort((a, b) => a.runAt - b.runAt || a.id - b.id);
        if (!due.length) break;
        const entry = due[0];
        timers.delete(entry.id);
        now = entry.runAt;
        entry.cb();
      }
      now = target;
    };
    const runIdle = () => {
      while (idleCallbacks.length) {
        idleCallbacks.shift()({ didTimeout: false, timeRemaining: () => 50 });
      }
    };
    const emitKeyDown = () => {
      (listeners.get("keydown") || []).forEach((fn) => fn());
    };
    const flushMicrotasks = () => new Promise((resolve) => origSetTimeout(resolve, 0));

    const { warmStreamingLibs, loadStreamingLibs } = await import(
      `../../../runtime/loadStreamingLibs.js?tv-defer=${Date.now()}`
    );

    warmStreamingLibs({ delayMs: 1400, isTvRuntime: true });

    // Must NOT fire at 1400ms or 6800ms (the old dash.all.min.js boot freeze window).
    advanceTime(7000);
    runIdle();
    await flushMicrotasks();
    assert.equal(appendedScripts.length, 0, "TV warmup must stay deferred past 6.8s boot window");

    // Simulate active D-pad browsing at 14s: must defer past 15s until >=4s input quiet.
    advanceTime(7000); // t = 14000ms
    emitKeyDown();
    advanceTime(1500); // t = 15500ms (only 1500ms since keydown)
    runIdle();
    await flushMicrotasks();
    assert.equal(
      appendedScripts.length,
      0,
      "TV warmup must defer while user pressed a key within 4000ms"
    );

    // Wait remaining 2500ms so input is quiet for 4000ms -> loads hls.min.js then dash.all.min.js.
    advanceTime(2500); // t = 18000ms (4000ms quiet)
    runIdle();
    await flushMicrotasks();
    assert.deepEqual(appendedScripts, ["assets/libs/hls.min.js"]);

    // Second quiet check runs before dash.all.min.js.
    runIdle();
    await flushMicrotasks();
    assert.deepEqual(appendedScripts, ["assets/libs/hls.min.js", "assets/libs/dash.all.min.js"]);
    assert.equal(listeners.get("keydown")?.size || 0, 0, "input listeners cleaned up after warmup");

    // Verify on-demand loadStreamingLibs stays immediate even on TV.
    delete globalThis.dashjs;
    appendedScripts.length = 0;
    await loadStreamingLibs({ hls: false, dash: true });
    assert.deepEqual(
      appendedScripts,
      ["assets/libs/dash.all.min.js"],
      "on-demand dash load for Player/trailer must remain immediate"
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    Date.now = origDateNow;
    if (origRic === undefined) delete globalThis.requestIdleCallback;
    else globalThis.requestIdleCallback = origRic;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    if (origHls === undefined) delete globalThis.Hls;
    else globalThis.Hls = origHls;
    if (origDash === undefined) delete globalThis.dashjs;
    else globalThis.dashjs = origDash;
    if (origScrollCount === undefined) delete globalThis.__nuvioActiveCameraScrollCount;
    else globalThis.__nuvioActiveCameraScrollCount = origScrollCount;
  }
});
