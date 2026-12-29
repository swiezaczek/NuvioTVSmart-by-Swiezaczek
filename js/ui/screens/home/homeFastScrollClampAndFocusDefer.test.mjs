import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const strip = (source) => source.replace(/^import [\s\S]*?;$/gm, "").replace(/^export /gm, "");

const [source01, source02, source05, source15, source17, source18, source28, source30, css13] =
  await Promise.all([
    readFile(new URL("./homeScreenMethods-01-get-route-state-key.js", import.meta.url), "utf8"),
    readFile(
      new URL("./homeScreenMethods-02-restore-modern-focus-state.js", import.meta.url),
      "utf8"
    ),
    readFile(new URL("./homeScreenMethods-05-apply-hero-to-dom.js", import.meta.url), "utf8"),
    readFile(
      new URL("./homeScreenMethods-15-schedule-focused-poster-flow.js", import.meta.url),
      "utf8"
    ),
    readFile(
      new URL("./homeScreenMethods-17-end-modern-vertical-fast-scroll.js", import.meta.url),
      "utf8"
    ),
    readFile(new URL("./homeScreenMethods-18-focus-node.js", import.meta.url), "utf8"),
    readFile(new URL("./homeScreenMethods-28-on-key-down.js", import.meta.url), "utf8"),
    readFile(new URL("./homeScreenMethods-30-cleanup.js", import.meta.url), "utf8"),
    readFile(new URL("../../../../css/components-13.css", import.meta.url), "utf8")
  ]);

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (cls) => set.add(cls),
    remove: (cls) => set.delete(cls),
    contains: (cls) => set.has(cls),
    toggle: (cls, force) => {
      if (force === undefined) {
        if (set.has(cls)) {
          set.delete(cls);
          return false;
        }
        set.add(cls);
        return true;
      }
      if (force) {
        set.add(cls);
        return true;
      }
      set.delete(cls);
      return false;
    }
  };
}

function createFakeScheduler(initialNow = 1000) {
  let now = initialNow;
  let nextTimerId = 1;
  let nextRafId = 1;
  const timers = new Map();
  const rafs = new Map();
  const DateShim = { now: () => now };
  return {
    get now() {
      return now;
    },
    advance(ms) {
      now += ms;
    },
    setNow(value) {
      now = value;
    },
    timers,
    rafs,
    Date: DateShim,
    performance: { now: () => now },
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay: Number(delay || 0), dueAt: now + Number(delay || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    requestAnimationFrame(fn) {
      const id = nextRafId++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafs.delete(id);
    },
    flushTimers() {
      const entries = Array.from(timers.entries());
      timers.clear();
      entries.forEach(([, entry]) => entry.fn());
    },
    stepRaf(deltaMs = 16) {
      now += deltaMs;
      const entries = Array.from(rafs.entries());
      rafs.clear();
      entries.forEach(([, fn]) => fn(now));
    }
  };
}

function buildFastScrollContext(scheduler) {
  const ctx = vm.createContext({
    internals: {
      MODERN_HOME_CONSTANTS: {
        verticalFastScrollMaxFrameMs: 40,
        verticalFastScrollVelocityPxPerSec: 2200,
        verticalFastScrollEndTimeoutMs: 140
      }
    },
    markHomeCameraScrollActive: (el) => el?.classList?.add?.("is-camera-scrolling"),
    clearHomeCameraScrollActive: (el) => el?.classList?.remove?.("is-camera-scrolling"),
    performance: scheduler.performance,
    requestAnimationFrame: scheduler.requestAnimationFrame,
    cancelAnimationFrame: scheduler.cancelAnimationFrame,
    setTimeout: scheduler.setTimeout,
    clearTimeout: scheduler.clearTimeout,
    Math,
    Number,
    Array,
    Object,
    String,
    Boolean
  });
  ctx.globalThis = ctx;
  vm.runInContext(`${strip(source17)}\nglobalThis.api17 = createHomeScreenMethods17();`, ctx);
  return ctx.api17;
}

test("getModernVerticalFastScrollMaxScrollTop clamps fast scroll to lastRowTop - 8 (never entering 52vh bottom padding)", () => {
  const scheduler = createFakeScheduler(1000);
  const api17 = buildFastScrollContext(scheduler);

  // Realistic 1080p S90C geometry:
  // viewport height = 561px (52vh), mainRect.top = 519, 6 rows of 414px each,
  // last row top = 2070, bottom = 2484, plus 561px bottom padding -> scrollHeight = 3045, rawMax = 2484.
  const mainRectTop = 519;
  const rowHeight = 414;
  const rowCount = 6;
  const main = {
    isConnected: true,
    clientHeight: 561,
    scrollHeight: rowCount * rowHeight + 561,
    scrollTop: 0,
    classList: createClassList(),
    getBoundingClientRect: () => ({ top: mainRectTop, bottom: mainRectTop + 561 })
  };

  const rows = Array.from({ length: rowCount }, (_, idx) => {
    const parked = idx >= 4;
    const section = {
      id: `row-${idx}`,
      classList: createClassList(
        parked ? ["home-modern-row", "home-row-parked"] : ["home-modern-row"]
      ),
      closest: () => section,
      // Section border-box rect remains valid even when parked with content-visibility: hidden.
      getBoundingClientRect: () => ({
        top: mainRectTop + idx * rowHeight - main.scrollTop,
        bottom: mainRectTop + (idx + 1) * rowHeight - main.scrollTop
      })
    };
    return [section];
  });

  const landDirections = [];
  const screen = Object.assign(Object.create(api17), {
    layoutMode: "modern",
    container: {
      querySelector: (sel) => (sel === ".home-modern-rows-viewport" ? main : null)
    },
    navModel: { rows },
    getMainFocusAnchor: (node) => node,
    shouldUseImmediateFocusScroll: () => false,
    cancelModernCameraFollow: () => {},
    cancelScrollAnimation: () => {},
    homeRowWindow: { syncToViewport: () => {} },
    getCurrentFocusedNode: () => rows[0][0],
    scheduleHomeLazyImageHydration: () => {},
    landModernVerticalFastScroll(dir) {
      landDirections.push(dir);
      return true;
    }
  });

  const expectedMax = (rowCount - 1) * rowHeight - 8; // 2070 - 8 = 2062 (422px before rawMax 2484!)
  assert.equal(screen.getModernVerticalFastScrollMaxScrollTop(main), expectedMax);
  assert.equal(screen.canModernFastScroll(main, 1), true);

  assert.equal(screen.startModernVerticalFastScroll(1), true);
  let steps = 0;
  while (scheduler.rafs.size && steps < 100) {
    scheduler.stepRaf(32);
    steps += 1;
  }

  assert.equal(
    main.scrollTop,
    expectedMax,
    "fast scroll must stop cleanly at lastRowTop - 8, never scrolling into 52vh padding"
  );
  assert.equal(
    screen.canModernFastScroll(main, 1),
    false,
    "canModernFastScroll must stop once clamped max is reached"
  );
  assert.deepEqual(landDirections, [1]);

  // Verify the last row stays fully visible inside the viewport (not pushed above mainRect.top!).
  const lastRowRect = rows[rowCount - 1][0].getBoundingClientRect();
  assert.equal(lastRowRect.top, mainRectTop + 8);
  assert.equal(lastRowRect.bottom, mainRectTop + 8 + rowHeight);
});

test("landModernVerticalFastScroll handles parked rows, empty visibleRows fallback, same-target snapback, and external scroll flag", () => {
  const scheduler = createFakeScheduler(1000);
  const api17 = buildFastScrollContext(scheduler);

  // Case 1: Only parked row overlaps viewport (e.g., < 9 row observer mode where syncToViewport returned false).
  const ensureReadyCalls = [];
  const focusCalls = [];
  const makeRow = (id, top, bottom, parked) => {
    const section = {
      id,
      classList: createClassList(
        parked ? ["home-modern-row", "home-row-parked"] : ["home-modern-row"]
      ),
      closest: () => section,
      getBoundingClientRect: () => ({ top, bottom })
    };
    return section;
  };
  const row0 = makeRow("row-0", -500, -100, false);
  const row1Parked = makeRow("row-1-parked", 520, 920, true);
  const mainViewport = {
    isConnected: true,
    clientHeight: 561,
    scrollHeight: 2000,
    scrollTop: 900,
    classList: createClassList(),
    getBoundingClientRect: () => ({ top: 519, bottom: 1080 })
  };

  const screenParked = Object.assign(Object.create(api17), {
    container: {
      querySelector: (sel) => {
        if (sel === ".home-modern-rows-viewport") return mainViewport;
        if (sel === ".home-main .focusable.focused") return row0;
        return null;
      }
    },
    navModel: { rows: [[row0], [row1Parked]] },
    homeRowWindow: {
      syncToViewport: () => false,
      ensureReady: (node) => ensureReadyCalls.push(node.id)
    },
    getMainFocusAnchor: (node) => node,
    resolveBestVisibleNodeForRow: (rowNodes) => rowNodes[0] || null,
    focusNode: (current, target, direction, inputMeta) => {
      focusCalls.push({
        current: current?.id,
        target: target?.id,
        direction,
        repeat: Boolean(inputMeta?.repeat)
      });
      return true;
    },
    ensureMainVerticalVisibility: () => {},
    syncMainFocusToViewport: () => {}
  });

  const landedParked = screenParked.landModernVerticalFastScroll(1);
  assert.equal(landedParked, true);
  assert.deepEqual(ensureReadyCalls, ["row-1-parked"]);
  assert.deepEqual(focusCalls, [
    { current: "row-0", target: "row-1-parked", direction: "down", repeat: true }
  ]);

  // Case 2: Every row is offscreen (overshot past bottom) AND current focus is already on the last row.
  // Must fall back to last row (down) / first row (up), call ensureReady, snap back via ensureMainVerticalVisibility,
  // and endModernVerticalFastScroll must mark hasExternalViewportScrollSinceFocus = true because focus didn't change.
  const topRow = makeRow("first-row", -900, -500, false);
  const bottomRow = makeRow("last-row", -400, 0, true);
  const snapCalls = [];
  const fallbackReady = [];
  const screenOvershot = Object.assign(Object.create(api17), {
    layoutMode: "modern",
    hasExternalViewportScrollSinceFocus: false,
    modernVerticalFastScrollState: { container: mainViewport, direction: 1, raf: null },
    container: {
      querySelector: (sel) => {
        if (sel === ".home-modern-rows-viewport") return mainViewport;
        if (sel === ".home-main .focusable.focused") return bottomRow;
        return null;
      }
    },
    navModel: { rows: [[topRow], [bottomRow]] },
    homeRowWindow: {
      syncToViewport: () => {},
      ensureReady: (node) => fallbackReady.push(node.id)
    },
    getMainFocusAnchor: (node) => node,
    resolveBestVisibleNodeForRow: (rowNodes) => rowNodes[0] || null,
    getCurrentFocusedNode: () => bottomRow,
    focusNode: () => true,
    ensureMainVerticalVisibility: (target, dir) => snapCalls.push({ id: target.id, dir }),
    syncMainFocusToViewport: () => {},
    scheduleHomeLazyImageHydration: () => {}
  });

  screenOvershot.endModernVerticalFastScroll({ land: true });
  assert.deepEqual(fallbackReady, ["last-row"]);
  assert.deepEqual(snapCalls, []);
  assert.equal(screenOvershot.hasExternalViewportScrollSinceFocus, true);

  // Upward empty-visible fallback chooses rows[0].
  const upReady = [];
  const upFocus = [];
  const screenUp = Object.assign(Object.create(api17), {
    container: {
      querySelector: (sel) => {
        if (sel === ".home-modern-rows-viewport") return mainViewport;
        if (sel === ".home-main .focusable.focused") return bottomRow;
        return null;
      }
    },
    navModel: { rows: [[topRow], [bottomRow]] },
    homeRowWindow: {
      syncToViewport: () => {},
      ensureReady: (node) => upReady.push(node.id)
    },
    getMainFocusAnchor: (node) => node,
    resolveBestVisibleNodeForRow: (rowNodes) => rowNodes[0] || null,
    focusNode: (_cur, target, dir) => {
      upFocus.push({ id: target.id, dir });
      return true;
    },
    ensureMainVerticalVisibility: () => {},
    syncMainFocusToViewport: () => {}
  });
  assert.equal(screenUp.landModernVerticalFastScroll(-1), true);
  assert.deepEqual(upReady, ["first-row"]);
  assert.deepEqual(upFocus, [{ id: "first-row", dir: "up" }]);
});

function buildFocusDeferHarness(scheduler) {
  const nativeFocusCalls = [];
  const focusOps = [];
  const activeDoc = { activeElement: null };
  const stub = () => {};
  const ctx = vm.createContext({
    Date: scheduler.Date,
    setTimeout: scheduler.setTimeout,
    clearTimeout: scheduler.clearTimeout,
    requestAnimationFrame: scheduler.requestAnimationFrame,
    cancelAnimationFrame: scheduler.cancelAnimationFrame,
    document: activeDoc,
    HTMLElement: class FakeHTMLElement {},
    ensureHeroMdbListRatings: stub,
    registerHomeDomNodes: stub,
    createHeroDescriptionAutoScroller: () => ({ apply: stub, stop: stub }),
    createHomeRowWindow: () => ({}),
    isHomeRowWindowSupported: () => false,
    supportsHomeGridRowWindow: () => false,
    HOME_LEGACY_ROW_WINDOW_SELECTOR: "",
    HOME_ROW_WINDOW_SELECTOR: "",
    chunkHomeGridCards: () => [],
    getHomeTrackScrollLeft: () => 0,
    resetHomeArtworkRescaler: stub,
    resetHeroArtworkWorker: stub,
    resetHeroLogoRescaleCache: stub,
    internals: {
      HOME_PERF_DEBUG: false,
      homePerfNow: () => 0,
      logHomePerf: stub,
      groupNodesByOffsetTop: () => [],
      Platform: {
        isTv: () => true,
        isTizen: () => true,
        isWebOS: () => false,
        isBackEvent: (e) => Number(e?.keyCode) === 10009,
        exitApp: stub
      },
      Router: { getCurrent: () => "home" },
      ScreenUtils: { hide: stub },
      LayoutPreferences: { get: () => ({}), set: stub },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
      getTvHeroTransitionMode: () => "none",
      focusWithoutAutoScroll: (node) => {
        nativeFocusCalls.push(node?.id || null);
        focusOps.push(`nativeFocus:${node?.id || ""}`);
      },
      setLegacySidebarExpanded: stub,
      setModernSidebarExpanded: stub,
      setModernSidebarPillIconOnly: stub,
      getLegacySidebarSelectedNode: () => null,
      getModernSidebarSelectedNode: () => null,
      getLegacySidebarNodes: () => [],
      getModernSidebarNodes: () => [],
      activateLegacySidebarAction: stub,
      MODERN_HOME_CONSTANTS: { verticalScrollSettlePollMs: 50 },
      MODERN_SIDEBAR_PILL_AUTO_COLLAPSE_MS: 3000,
      CW_RENDER_LOAD_AHEAD_ITEMS: 4,
      HOME_LAYOUT_SEQUENCE: ["modern"],
      HOME_RETURN_FOCUS_STATE_KEY: "ret",
      findHomeFocusIdentityMatch: () => null,
      getHomeFocusIdentity: (n) => n?.id || "",
      shouldAppendContinueWatchingItems: () => false,
      isDirectionalKeyCode: (c) => [37, 38, 39, 40].includes(c),
      getDirectionFromKeyCode: (c) =>
        ({ 37: "left", 38: "up", 39: "right", 40: "down" })[c] || null,
      resolveContinueWatchingBlurNextUp: () => false,
      renderContinueWatchingCard: () => ""
    },
    Math,
    Number,
    Array,
    Object,
    String,
    Boolean,
    Set,
    WeakMap
  });
  ctx.globalThis = ctx;
  vm.runInContext(
    `${strip(source01)}\n${strip(source05)}\n${strip(source15)}\n${strip(source18)}\n${strip(source28)}\n${strip(source30)}\n` +
      `globalThis.HomeProto = { ...createHomeScreenMethods01(), ...createHomeScreenMethods05(), ...createHomeScreenMethods15(), ...createHomeScreenMethods18(), ...createHomeScreenMethods28(), ...createHomeScreenMethods30() };`,
    ctx
  );

  const makeNode = (id, zone = "main", action = "openDetail") => {
    const node = new ctx.HTMLElement();
    node.id = id;
    node.isConnected = true;
    node.dataset = { navZone: zone, navRow: "0", navCol: "0", action };
    const baseClassList = createClassList(["focusable"]);
    node.classList = {
      add: (cls) => {
        if (cls === "focused") focusOps.push(`addFocused:${id}`);
        return baseClassList.add(cls);
      },
      remove: (cls) => {
        if (cls === "focused") focusOps.push(`removeFocused:${id}`);
        return baseClassList.remove(cls);
      },
      contains: (cls) => baseClassList.contains(cls),
      toggle: (cls, force) => baseClassList.toggle(cls, force)
    };
    node.closest = () => null;
    node.matches = () => false;
    return node;
  };

  const makeScreen = (proto = ctx.HomeProto, prefix = "c") => {
    const nodes = [
      makeNode(`${prefix}0`),
      makeNode(`${prefix}1`),
      makeNode(`${prefix}2`),
      makeNode(`${prefix}3`),
      makeNode("side-0", "sidebar")
    ];
    const viewport = { scrollTop: 0, scrollHeight: 1000, clientHeight: 500 };
    const openedDetails = [];
    const screen = Object.assign(Object.create(proto), {
      layoutMode: "modern",
      renderedLayoutMode: "modern",
      layoutPrefs: { modernSidebar: false },
      hasLoadedOnce: false,
      rows: [],
      openedDetails,
      container: {
        childNodes: [],
        classList: createClassList(),
        style: { removeProperty: stub },
        contains: (n) => nodes.includes(n),
        querySelector: (sel) => {
          if (sel === ".home-modern-rows-viewport") return viewport;
          if (sel === ".focusable.focused" || sel === ".home-main .focusable.focused") {
            return nodes.find((n) => n.classList.contains("focused")) || null;
          }
          return null;
        },
        querySelectorAll: () => []
      },
      refreshPendingHomeTrailerCleanup: stub,
      getExpandedPosterScrollAdjustments: () => ({ horizontal: 0, vertical: 0 }),
      stopFullscreenHeroTrailer: () => false,
      focusRowStart: () => false,
      isConstrainedContinueWatchingCard: () => false,
      shouldUseImmediateFocusScroll: () => false,
      isPerformanceConstrained: () => false,
      isLegacyTvRuntime: () => false,
      shouldUseBoundedHomeImageHydration: () => false,
      scheduleHomeLazyImageHydration: stub,
      isCollectionFolderNode: () => false,
      hydrateCollectionFocusGif: stub,
      shouldDeferContinueWatchingFocusEffects: () => false,
      scheduleModernCameraFollow: () => false,
      ensureTrackHorizontalVisibility: stub,
      ensureMainVerticalVisibility: stub,
      scheduleModernTrackPaginationForFocus: stub,
      ensureContinueWatchingRenderAhead: stub,
      scheduleModernHeroUpdate: stub,
      getFocusedPosterFlowConfig: () => ({ shouldExpand: false, shouldPreviewTrailer: false }),
      cancelFocusedPosterFlow: stub,
      clearFocusedPosterFlowState: stub,
      collapseFocusedPoster: stub,
      cancelPendingHeroFocus: stub,
      cancelModernCameraFollow: stub,
      cancelAllScrollAnimations: stub,
      endModernVerticalFastScroll: stub,
      stopHeroRotation: stub,
      clearHomeTrailerLayers: stub,
      teardownGridStickyHeader: stub,
      teardownModernTrackScrollPagination: stub,
      teardownContinueWatchingProgressiveRendering: stub,
      releaseAllHomeLazyImages: stub,
      cancelInitialHomeLoadTimeout: stub,
      cancelScheduledRender: stub,
      cancelPendingContinueWatchingEnter: stub,
      cancelPendingContinueWatchingHold: stub,
      destroyHomeHoldDialog: stub,
      unlockHomeHoldFocus: stub,
      isHomeHoldTarget: () => false,
      handleHomeDpad: () => false,
      shouldUseImmediateHorizontalScrollForNode: () => false,
      completePendingContinueWatchingHold: () => false,
      openDetailFromNode: (n) => openedDetails.push(n.id),
      syncFocusedCollectionCardState: stub
    });
    return { screen, nodes, viewport };
  };

  return { ctx, nativeFocusCalls, focusOps, activeDoc, makeScreen };
}

test("focusNode defers native element.focus() on rapid main-grid repeat and flushes on settle/keyup/Enter/Back/captureRouteState/cleanup", () => {
  const scheduler = createFakeScheduler(1000);
  const { nativeFocusCalls, focusOps, activeDoc, makeScreen } = buildFocusDeferHarness(scheduler);
  const { screen, nodes } = makeScreen();
  const [c0, c1, c2, c3, side0] = nodes;

  // 1. Single tap (first focus, !repeat) -> immediate native focus BEFORE .focused mutations
  // so Blink does not run UpdateStyleAndLayoutTree over newly dirtied .focused styles.
  c0.classList.add("focused");
  screen.setCurrentFocusedNode(c0);
  focusOps.length = 0;
  screen.focusNode(c0, c1, "right", { repeat: false });
  assert.deepEqual(nativeFocusCalls, ["c1"]);
  assert.deepEqual(
    focusOps,
    ["nativeFocus:c1", "removeFocused:c0", "addFocused:c1"],
    "single-tap native focus must precede .focused class mutations"
  );
  assert.equal(c1.classList.contains("focused"), true);
  assert.equal(screen.getCurrentFocusedNode(), c1);

  // 2. Single tap after >= 140ms gap (!repeat) -> immediate native focus.
  scheduler.advance(160);
  screen.focusNode(c1, c2, "right", { repeat: false });
  assert.deepEqual(nativeFocusCalls, ["c1", "c2"]);

  // 3. Rapid repeat moves -> .focused & currentFocusedNode update immediately, native focus deferred onto 120ms timer.
  scheduler.advance(50);
  screen.focusNode(c2, c3, "right", { repeat: true });
  assert.equal(c3.classList.contains("focused"), true);
  assert.equal(c2.classList.contains("focused"), false);
  assert.equal(screen.getCurrentFocusedNode(), c3);
  assert.deepEqual(nativeFocusCalls, ["c1", "c2"], "rapid repeat must defer native focus");
  assert.equal(scheduler.timers.size, 1);
  assert.equal(Array.from(scheduler.timers.values())[0].delay, 120);

  // Settle timer fires -> flushes native focus once on final card.
  scheduler.flushTimers();
  assert.deepEqual(nativeFocusCalls, ["c1", "c2", "c3"]);

  // 4. Flush synchronously on keyup.
  scheduler.advance(40);
  screen.focusNode(c3, c2, "left", { repeat: true });
  assert.equal(nativeFocusCalls.length, 3);
  screen.onKeyUp({ keyCode: 37 });
  assert.deepEqual(nativeFocusCalls, ["c1", "c2", "c3", "c2"]);
  assert.equal(scheduler.timers.size, 0);

  // 5. Flush synchronously on Enter before opening Detail.
  scheduler.advance(40);
  screen.focusNode(c2, c1, "left", { repeat: true });
  assert.equal(nativeFocusCalls.length, 4);
  screen.onKeyDown({ keyCode: 13 });
  assert.deepEqual(nativeFocusCalls, ["c1", "c2", "c3", "c2", "c1"]);
  assert.deepEqual(screen.openedDetails, ["c1"]);

  // 6. Flush synchronously on Back / openSidebar.
  scheduler.advance(40);
  screen.focusNode(c1, c0, "left", { repeat: true });
  assert.equal(nativeFocusCalls.length, 5);
  screen.onKeyDown({ keyCode: 10009, preventDefault() {} });
  assert.deepEqual(nativeFocusCalls, ["c1", "c2", "c3", "c2", "c1", "c0"]);

  // 7. Flush synchronously on captureRouteState.
  scheduler.advance(40);
  screen.focusNode(c0, c1, "right", { repeat: true });
  assert.equal(nativeFocusCalls.length, 6);
  const captured = screen.captureRouteState();
  assert.ok(captured);
  assert.deepEqual(nativeFocusCalls, ["c1", "c2", "c3", "c2", "c1", "c0", "c1"]);

  // 8. cleanup() cancels pending deferred native focus timer cleanly without firing native focus after teardown.
  scheduler.advance(40);
  screen.focusNode(c1, c2, "right", { repeat: true });
  assert.equal(scheduler.timers.size, 1);
  assert.equal(nativeFocusCalls.length, 7);
  screen.cleanup();
  assert.equal(scheduler.timers.size, 0, "cleanup must cancel pending deferred native focus timer");
  scheduler.flushTimers();
  assert.equal(nativeFocusCalls.length, 7, "no deferred native focus may fire after cleanup");

  // 9. Sidebar move keeps immediate native focus even when gap < 140ms & repeat: true.
  scheduler.advance(20);
  screen.focusNode(c2, side0, "left", { repeat: true });
  assert.equal(nativeFocusCalls.at(-1), "side-0");

  // 10. Active IFRAME escapes immediately with native focus even during repeat.
  activeDoc.activeElement = { tagName: "IFRAME" };
  scheduler.advance(20);
  screen.focusNode(c0, c1, "right", { repeat: true });
  assert.equal(nativeFocusCalls.at(-1), "c1");
  activeDoc.activeElement = null;

  // 11. flushDeferredNativeFocus refuses to focus if .focused was stripped externally even when currentFocusedNode === target.
  scheduler.advance(20);
  screen.focusNode(c1, c2, "right", { repeat: true });
  const focusCountBeforeStrip = nativeFocusCalls.length;
  c2.classList.remove("focused");
  assert.equal(screen.flushDeferredNativeFocus(), false);
  assert.equal(nativeFocusCalls.length, focusCountBeforeStrip);
});

test("deferred native focus state is strictly prototype-isolated between HomeScreen and FolderDetailScreen", () => {
  const scheduler = createFakeScheduler(2000);
  const { ctx, nativeFocusCalls, makeScreen } = buildFocusDeferHarness(scheduler);

  // HomeScreen instance + FolderDetailScreen inheriting from HomeScreen via prototype chain.
  const home = makeScreen(ctx.HomeProto, "h");
  const folder = makeScreen(home.screen, "f");
  const [h0, h1] = home.nodes;
  const [f0, f1] = folder.nodes;

  h0.classList.add("focused");
  home.screen.setCurrentFocusedNode(h0);
  home.screen.focusNode(h0, h1, "right", { repeat: true });
  assert.equal(Object.prototype.hasOwnProperty.call(home.screen, "deferredNativeFocusTimer"), true);
  assert.equal(Object.prototype.hasOwnProperty.call(home.screen, "lastHomeFocusMoveAt"), true);
  assert.equal(
    Object.prototype.hasOwnProperty.call(folder.screen, "deferredNativeFocusTimer"),
    false
  );
  assert.equal(Object.prototype.hasOwnProperty.call(folder.screen, "lastHomeFocusMoveAt"), false);
  assert.equal(nativeFocusCalls.length, 0);

  // FolderDetailScreen first single tap MUST NOT inherit HomeScreen's deferredNativeFocusTimer or lastNativeFocusAt!
  f0.classList.add("focused");
  folder.screen.setCurrentFocusedNode(f0);
  folder.screen.focusNode(f0, f1, "right", { repeat: false });
  assert.deepEqual(
    nativeFocusCalls,
    ["f1"],
    "FolderDetailScreen single tap must focus immediately, isolated from HomeScreen state"
  );

  // Cancelling/cleaning up FolderDetailScreen must not cancel HomeScreen's own pending timer.
  folder.screen.cleanup();
  assert.equal(
    scheduler.timers.size,
    1,
    "FolderDetailScreen cleanup must not clear HomeScreen deferred timer"
  );
  home.screen.flushDeferredNativeFocus();
  assert.deepEqual(nativeFocusCalls, ["f1", "h1"]);
});

test("HomeScreen.cleanup deduplicates persistCurrentFocusState after captureRouteState but preserves standalone cleanup", () => {
  const scheduler = createFakeScheduler(3000);
  const { makeScreen } = buildFocusDeferHarness(scheduler);
  const { screen, nodes } = makeScreen();
  const [c0] = nodes;
  c0.classList.add("focused");
  screen.setCurrentFocusedNode(c0);

  let persistCalls = 0;
  const origPersist = screen.persistCurrentFocusState;
  screen.persistCurrentFocusState = function trackedPersist() {
    persistCalls += 1;
    return origPersist.call(this);
  };

  // Route exit: Router calls captureRouteState() then cleanup() back-to-back.
  const captured = screen.captureRouteState();
  assert.equal(captured?.itemIdentity, "c0");
  assert.equal(screen.savedFocusStates?.modern?.itemIdentity, "c0");
  screen.cleanup();
  assert.equal(
    persistCalls,
    0,
    "cleanup must skip duplicate persistCurrentFocusState right after captureRouteState"
  );

  // Standalone cleanup without prior captureRouteState must still persist focus state!
  screen.cleanup();
  assert.equal(persistCalls, 1, "standalone cleanup must still call persistCurrentFocusState");
});

test(".home-track has position: relative and horizontal spring scroll avoids redundant scrollLeft/scrollWidth reads", () => {
  // 1. CSS invariant: .home-track sets position: relative so target.offsetParent === track fast-path triggers.
  const trackRule = css13.match(/\.home-track\s*\{[^}]*\}/)?.[0] || "";
  assert.match(
    trackRule,
    /position:\s*relative;/,
    ".home-track in css/components-13.css must have position: relative"
  );

  // 2. Runtime invariant: offsetParent === track + active spring avoids scrollLeft & scrollWidth/clientWidth reads.
  const scheduler = createFakeScheduler(1000);
  const ctx = vm.createContext({
    internals: {
      Router: { getCurrent: () => "home" },
      MODERN_HOME_CONSTANTS: {
        springScrollStiffness: 220,
        springScrollDampingRatio: 1
      },
      MODERN_CAMERA_PAN_EASING: (t) => t,
      findHomeFocusIdentityMatch: () => null,
      getLegacySidebarSelectedNode: () => null,
      getModernSidebarSelectedNode: () => null,
      setModernSidebarExpanded: () => {},
      setModernSidebarPillIconOnly: () => {},
      MODERN_SIDEBAR_PILL_AUTO_COLLAPSE_MS: 3000
    },
    isModernTvProfile: () => true,
    getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true, isPerformanceConstrained: false }),
    markHomeCameraScrollActive: (el) => el?.classList?.add?.("is-camera-scrolling"),
    clearHomeCameraScrollActive: (el) => el?.classList?.remove?.("is-camera-scrolling"),
    performance: scheduler.performance,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: scheduler.requestAnimationFrame,
    cancelAnimationFrame: scheduler.cancelAnimationFrame,
    setTimeout: scheduler.setTimeout,
    clearTimeout: scheduler.clearTimeout,
    WeakMap,
    Set,
    Math,
    Number,
    Array,
    Object,
    String,
    Boolean
  });
  ctx.globalThis = ctx;
  vm.runInContext(
    `${strip(source02)}\n${strip(source15)}\n${strip(source17)}\n` +
      `globalThis.api = { ...createHomeScreenMethods02(), ...createHomeScreenMethods15(), ...createHomeScreenMethods17() };`,
    ctx
  );

  let scrollLeftReads = 0;
  let scrollWidthReads = 0;
  let rectReads = 0;
  let scrollLeftValue = 0;
  const track = {
    isConnected: true,
    dataset: { trackPadAlignLeft: "48" },
    clientWidth: 1920,
    classList: createClassList(["home-track"]),
    getBoundingClientRect() {
      rectReads += 1;
      return { left: 0 };
    },
    get scrollWidth() {
      scrollWidthReads += 1;
      return 5000;
    },
    get scrollLeft() {
      scrollLeftReads += 1;
      return scrollLeftValue;
    },
    set scrollLeft(v) {
      scrollLeftValue = Math.max(0, Math.min(5000 - 1920, Number(v) || 0));
    }
  };
  const makeCard = (offsetLeft) => ({
    isConnected: true,
    offsetParent: track,
    offsetLeft,
    closest: (sel) => (sel.includes(".home-track") ? track : null),
    getBoundingClientRect() {
      rectReads += 1;
      return { left: offsetLeft };
    }
  });

  const screen = Object.assign(Object.create(ctx.api), {
    layoutMode: "modern",
    shouldUseImmediateFocusScroll: () => false,
    shouldUseImmediateHorizontalScrollForNode: () => false
  });

  const card1 = makeCard(300);
  const card2 = makeCard(600);

  // First move: offsetLeft fast-path skips rect reads; maxScroll & currentPosition passed into animateSpringScroll
  // so animateSpringScroll does 0 extra scrollWidth or scrollLeft reads.
  screen.ensureTrackHorizontalVisibility(card1, "right", 0);
  scheduler.stepRaf(16);
  assert.equal(rectReads, 0, "offsetParent === track must avoid getBoundingClientRect");
  assert.equal(
    scrollLeftReads,
    1,
    "first horizontal move reads scrollLeft at most once (not again in animateSpringScroll)"
  );
  assert.equal(
    scrollWidthReads,
    1,
    "precomputed maxScroll avoids duplicate scrollWidth read in animateSpringScroll"
  );

  // Second move mid-flight while spring is active: ZERO scrollLeft reads!
  const scrollLeftBeforeRepeat = scrollLeftReads;
  const scrollWidthBeforeRepeat = scrollWidthReads;
  screen.ensureTrackHorizontalVisibility(card2, "right", 0);
  scheduler.stepRaf(16);
  assert.equal(
    scrollLeftReads,
    scrollLeftBeforeRepeat,
    "active spring must avoid synchronous container.scrollLeft read"
  );
  assert.equal(
    scrollWidthReads,
    scrollWidthBeforeRepeat + 1,
    "only getModernTrackAlignedScrollTarget reads scrollWidth once"
  );
  assert.equal(rectReads, 0);

  // Let spring settle to card2 target (600 - 48 = 552).
  let frames = 0;
  while (scheduler.rafs.size && frames < 40) {
    scheduler.stepRaf(16);
    frames += 1;
  }
  assert.equal(scrollLeftValue, 552);
  assert.equal(
    scrollLeftReads,
    scrollLeftBeforeRepeat,
    "spring ticks must perform zero scrollLeft reads"
  );
});
