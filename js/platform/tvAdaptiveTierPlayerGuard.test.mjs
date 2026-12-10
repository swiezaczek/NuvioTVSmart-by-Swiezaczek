import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  clearMeasuredTvTier,
  createFramePaceMonitor,
  getRecoveryTrialDelayMs,
  readForcedTvTier,
  readMeasuredTvTier,
  shouldAttemptTvRecoveryTrial,
  storeMeasuredTvTier,
  TV_FRAME_PACE_POLICY,
  TV_RECOVERY_TRIAL_POLICY
} from "./tvAdaptiveTier.js";
import { isLowMemoryDevice } from "./tvPerformancePolicy.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
}

function loadTvRuntimeModule({
  webos = false,
  tizenVersion = "9.0",
  chromium = 120,
  memory = 2,
  storage = memoryStorage(),
  appVersion = "1.5.0"
} = {}) {
  const source = readFileSync(new URL("./tvRuntimePerformance.js", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?;\r?\n/gm, "")
    .replace(/^export /gm, "");
  return vm.runInNewContext(
    `${source}\n;({ getTvRuntimePerformanceProfile, resetTvRuntimePerformanceProfile, setSessionTvTier })`,
    {
      __NUVIO_APP_VERSION__: appVersion,
      Platform: {
        isWebOS: () => webos,
        isTizen: () => !webos,
        getName: () => (webos ? "webos" : "tizen")
      },
      TizenCapabilities: { get: () => ({ tizenVersion, chromiumMajorVersion: chromium }) },
      navigator: { userAgent: `Mozilla/5.0 Chrome/${chromium}.0.0.0 Safari/537.36` },
      isLowMemoryDevice,
      readMeasuredTvTier: (version) => readMeasuredTvTier(version, storage),
      readForcedTvTier: () => readForcedTvTier(storage),
      getDeviceMemoryGb: () => memory
    }
  );
}

function extractWatchTvFramePaceSource() {
  const appSource = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const start = appSource.indexOf("function watchTvFramePace()");
  assert.ok(start >= 0, "watchTvFramePace() should exist in js/app.js");
  const end = appSource.indexOf("\nfunction scheduleAfterFirstHomePaint", start);
  assert.ok(
    end > start,
    "watchTvFramePace() block should terminate before scheduleAfterFirstHomePaint"
  );
  return appSource.slice(start, end);
}

function createWatchTvFramePaceHarness({
  webos = false,
  tizenVersion = "9.0",
  chromium = 120,
  memory = 2,
  storage = memoryStorage(),
  appVersion = "1.5.0",
  currentScreen = null
} = {}) {
  let timeMs = 30000;
  let currentRoute = "home";
  let activeScreen = currentScreen;
  let modalOpen = false;
  let sidebarFocused = false;
  let activeElementInSidebar = false;
  let trailerIframeActive = false;
  let trailerVideoPlaying = false;
  let applyPerformanceModeCalls = 0;
  let documentQuerySelectorCalls = 0;
  let documentQuerySelectorAllCalls = 0;
  const rafQueue = [];
  const listeners = new Set();
  const warnings = [];
  const runtime = loadTvRuntimeModule({
    webos,
    tizenVersion,
    chromium,
    memory,
    storage,
    appVersion
  });

  const documentMock = {
    hidden: false,
    body: {
      classList: {
        contains: (cls) => cls === "nuvio-modal-open" && modalOpen
      }
    },
    get activeElement() {
      return activeElementInSidebar
        ? { closest: (sel) => (sel.includes("sidebar") ? {} : null) }
        : { closest: () => null };
    },
    querySelector: (sel) => {
      documentQuerySelectorCalls += 1;
      if (sel.includes("home-inline-trailer-frame")) {
        return trailerIframeActive ? {} : null;
      }
      if (sel.includes("sidebar")) {
        return sidebarFocused ? {} : null;
      }
      return null;
    },
    querySelectorAll: (sel) => {
      documentQuerySelectorAllCalls += 1;
      if (sel.includes("video")) {
        return trailerVideoPlaying ? [{ paused: false, ended: false }] : [];
      }
      return [];
    },
    addEventListener: (type, fn) => {
      if (type === "keydown") listeners.add(fn);
    },
    removeEventListener: (type, fn) => {
      if (type === "keydown") listeners.delete(fn);
    }
  };

  const sandbox = {
    APP_VERSION: appVersion,
    Router: {
      getCurrent: () => currentRoute,
      getCurrentScreen: () => activeScreen
    },
    document: documentMock,
    console: { warn: (msg) => warnings.push(msg) },
    performance: { now: () => timeMs },
    requestAnimationFrame: (cb) => rafQueue.push(cb),
    getTvRuntimePerformanceProfile: runtime.getTvRuntimePerformanceProfile,
    resetTvRuntimePerformanceProfile: runtime.resetTvRuntimePerformanceProfile,
    setSessionTvTier: runtime.setSessionTvTier,
    clearMeasuredTvTier: () => clearMeasuredTvTier(storage),
    readForcedTvTier: () => readForcedTvTier(storage),
    storeMeasuredTvTier: (payload) => storeMeasuredTvTier(payload, storage),
    TV_FRAME_PACE_POLICY,
    TV_RECOVERY_TRIAL_POLICY,
    setFramePaceHomeActivityProvider: () => {},
    buildHomeActivitySnapshot: () => ({}),
    readHomeActivitySnapshot: () => ({}),
    recordFramePaceDemotion: () => "",
    HomeScreen: null,
    getHomeArtworkJobStats: () => ({}),
    isLowMemoryDevice,
    getDeviceMemoryGb: () => memory,
    shouldAttemptTvRecoveryTrial,
    getRecoveryTrialDelayMs,
    AmbientMode: { showing: false },
    isAmbientTrailerPlaying: () => false,
    setTimeout: () => 1,
    clearTimeout: () => {},
    createFramePaceMonitor: (opts) =>
      createFramePaceMonitor({
        ...opts,
        now: () => timeMs,
        requestFrame: (cb) => rafQueue.push(cb)
      }),
    applyPerformanceMode: () => {
      applyPerformanceModeCalls += 1;
    }
  };
  sandbox.globalThis = sandbox;

  const fnSource = extractWatchTvFramePaceSource();
  vm.runInNewContext(`${fnSource}\nwatchTvFramePace();`, sandbox);

  const dispatchKey = (event = { keyCode: 40, key: "ArrowDown" }) => {
    for (const listener of Array.from(listeners)) {
      listener(event);
    }
  };

  const driveSlowWindowKey = (keyGapMs = 700, frameStepMs = 120) => {
    timeMs += keyGapMs;
    dispatchKey({ keyCode: 40, key: "ArrowDown" });
    assert.equal(rafQueue.length, 1, "expected directional Home key to open a sample window");
    // Frame 1 anchors rAF cadence; frames 2..4 accumulate > 200ms lostMs while staying <= 250ms/frame.
    timeMs += 20;
    rafQueue.shift()(timeMs);
    while (rafQueue.length) {
      timeMs += frameStepMs;
      rafQueue.shift()(timeMs);
    }
  };

  return {
    sandbox,
    runtime,
    storage,
    rafQueue,
    listeners,
    warnings,
    getTime: () => timeMs,
    advanceTime: (ms) => {
      timeMs += ms;
    },
    setRoute: (route) => {
      currentRoute = route;
    },
    setCurrentScreen: (screen) => {
      activeScreen = screen;
    },
    setModalOpen: (value) => {
      modalOpen = value;
    },
    setSidebarFocused: (value, viaActiveElement = false) => {
      sidebarFocused = value && !viaActiveElement;
      activeElementInSidebar = value && viaActiveElement;
    },
    setTrailerIframeActive: (value) => {
      trailerIframeActive = value;
    },
    setTrailerVideoPlaying: (value) => {
      trailerVideoPlaying = value;
    },
    getApplyPerformanceModeCalls: () => applyPerformanceModeCalls,
    getDocumentQueryCounts: () => ({
      querySelector: documentQuerySelectorCalls,
      querySelectorAll: documentQuerySelectorAllCalls
    }),
    resetDocumentQueryCounts: () => {
      documentQuerySelectorCalls = 0;
      documentQuerySelectorAllCalls = 0;
    },
    dispatchKey,
    driveSlowWindowKey
  };
}

test("createFramePaceMonitor skips key samples and in-flight slow frames when shouldSample returns false", () => {
  let timeMs = 30000;
  let allowSample = false;
  let slowCalls = 0;
  const rafQueue = [];

  const monitor = createFramePaceMonitor({
    now: () => timeMs,
    requestFrame: (cb) => rafQueue.push(cb),
    shouldSample: () => allowSample,
    onSlow: () => {
      slowCalls += 1;
    },
    policy: {
      ...TV_FRAME_PACE_POLICY,
      warmupMs: 20000,
      windowMs: 300,
      lateFrameMs: 25,
      slowLostMs: 60,
      sampleKeys: 3
    }
  });

  // Advance past warmup, then while on player route (shouldSample === false), noteKey does not schedule rAF.
  timeMs += 25000;
  monitor.noteKey();
  assert.equal(rafQueue.length, 0);

  // Start sampling on Home, then navigate into player before window settles.
  allowSample = true;
  monitor.noteKey();
  assert.equal(rafQueue.length, 1);

  allowSample = false;
  timeMs += 150;
  rafQueue.shift()(timeMs);
  timeMs += 200;
  rafQueue.shift()(timeMs);
  assert.equal(slowCalls, 0, "player-route transition discards pending sample");

  // Two more slow samples on Home are still needed to reach sampleKeys = 3.
  allowSample = true;
  for (let i = 0; i < 2; i += 1) {
    monitor.noteKey();
    timeMs += 150;
    rafQueue.shift()(timeMs);
    timeMs += 200;
    rafQueue.shift()(timeMs);
  }
  assert.equal(slowCalls, 0, "discarded player sample did not count toward demotion");

  monitor.noteKey();
  timeMs += 150;
  rafQueue.shift()(timeMs);
  timeMs += 200;
  rafQueue.shift()(timeMs);
  assert.equal(slowCalls, 1, "demotes only after 3 valid non-player slow samples");
});

test("createFramePaceMonitor anchors frame 1 to first rAF, discards single-frame outliers, and expires stale samples", () => {
  let timeMs = 30000;
  const rafQueue = [];
  let slowCalls = 0;

  const monitor = createFramePaceMonitor({
    now: () => timeMs,
    requestFrame: (cb) => rafQueue.push(cb),
    onSlow: () => {
      slowCalls += 1;
    },
    policy: {
      ...TV_FRAME_PACE_POLICY,
      warmupMs: 20000,
      windowMs: 300,
      lateFrameMs: 25,
      maxFrameIntervalMs: 250,
      sampleMaxAgeMs: 30000,
      slowLostMs: 60,
      sampleKeys: 2,
      consecutiveSlowWindows: 2
    }
  });

  timeMs += 25000;

  // Slow synchronous keydown + initial VSync wait (90ms before first rAF), then smooth 16.7ms frames -> lostMs === 0.
  monitor.noteKey();
  timeMs += 90;
  rafQueue.shift()(timeMs);
  while (rafQueue.length) {
    timeMs += 16.7;
    rafQueue.shift()(timeMs);
  }
  assert.equal(monitor.samples.length, 1);
  assert.equal(monitor.samples[0], 0, "frame-1 VSync wait does not fabricate lostMs");

  // Single-frame outlier (> 250ms) aborts and discards the sample completely.
  monitor.noteKey();
  timeMs += 20;
  rafQueue.shift()(timeMs);
  timeMs += 280;
  rafQueue.shift()(timeMs);
  assert.equal(rafQueue.length, 0);
  assert.equal(monitor.samples.length, 1, "outlier > maxFrameIntervalMs is discarded");

  // Idle gap > sampleMaxAgeMs (30000ms) drops stale queued sample.
  timeMs += 35000;
  monitor.noteKey();
  timeMs += 20;
  rafQueue.shift()(timeMs);
  timeMs += 150;
  rafQueue.shift()(timeMs);
  timeMs += 150;
  rafQueue.shift()(timeMs);
  assert.equal(monitor.samples.length, 1, "stale sample older than sampleMaxAgeMs was expired");
  assert.equal(monitor.getStats().windowsCompleted, 0);

  // Finish window 1 (slow) -> streak = 1, then idle > 30s -> streak resets before window 2.
  monitor.noteKey();
  timeMs += 20;
  rafQueue.shift()(timeMs);
  timeMs += 150;
  rafQueue.shift()(timeMs);
  timeMs += 150;
  rafQueue.shift()(timeMs);
  assert.equal(monitor.getStats().windowsCompleted, 1);
  assert.equal(monitor.getStats().slowWindowStreak, 1);

  timeMs += 35000;
  for (let i = 0; i < 2; i += 1) {
    monitor.noteKey();
    timeMs += 20;
    rafQueue.shift()(timeMs);
    timeMs += 150;
    rafQueue.shift()(timeMs);
    timeMs += 150;
    rafQueue.shift()(timeMs);
  }
  assert.equal(monitor.getStats().windowsCompleted, 2);
  assert.equal(
    monitor.getStats().slowWindowStreak,
    1,
    "long idle gap resets slowWindowStreak instead of chaining non-consecutive windows"
  );
  assert.equal(slowCalls, 0);
});

test("watchTvFramePace wires burst guards, modern Tizen thresholds, and idle recovery trial", () => {
  const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(source, /shouldSample:\s*shouldSampleFramePace/);
  assert.match(
    source,
    /if \(!shouldSampleHomeRoute\(\) \|\| !isDirectionalDpadEvent\(event\)\) \{\s*return;\s*\}/
  );
  assert.match(source, /Boolean\(event\?\.repeat\)/);
  assert.match(source, /FAST_BURST_KEY_GAP_MS/);
  const burstGapMatch = source.match(/const FAST_BURST_KEY_GAP_MS = (\d+)/);
  assert.ok(burstGapMatch, "FAST_BURST_KEY_GAP_MS constant should exist");
  assert.ok(
    Number(burstGapMatch[1]) >= TV_FRAME_PACE_POLICY.windowMs,
    "FAST_BURST_KEY_GAP_MS must cover the full 350ms frame-pace sample window"
  );
  assert.match(
    source,
    /const isModernTizen = profile\.platform === "tizen" && !profile\.isLegacyTvRuntime/
  );
  assert.match(source, /slowLostMs:\s*isModernTizen \? 90 : TV_FRAME_PACE_POLICY\.slowLostMs/);
  assert.match(source, /consecutiveSlowWindows:\s*2/);
  assert.match(source, /burstSuppressUntil = now \+ FAST_BURST_SUPPRESS_MS/);
  assert.match(source, /steadyLostMs:\s*TV_FRAME_PACE_POLICY\.recoverLostMs/);
  assert.match(source, /setTier\("full"\)/);
  // Only a demotion seen in this session may open an idle trial; a tier stored
  // as measured slow keeps the two-session rule and its startup warm-up.
  assert.match(source, /let demotions = 0;/);
  // Home has no isTrailerPlaying() of its own; the ambient helper is the one
  // that can see an inline Home trailer.
  assert.match(source, /trailerPlaying: isAmbientTrailerPlaying\(screen\)/);
});

test("createFramePaceMonitor consecutiveSlowWindows hysteresis resets on a smooth window and fires after two consecutive slow windows", () => {
  let timeMs = 30000;
  const slowCalls = [];
  const rafQueue = [];
  const monitor = createFramePaceMonitor({
    now: () => timeMs,
    requestFrame: (cb) => rafQueue.push(cb),
    onSlow: (lostMs) => slowCalls.push(lostMs),
    policy: {
      ...TV_FRAME_PACE_POLICY,
      warmupMs: 20000,
      windowMs: 300,
      lateFrameMs: 25,
      slowLostMs: 90,
      sampleKeys: 3,
      consecutiveSlowWindows: 2
    }
  });

  const runWindow = (slow) => {
    for (let i = 0; i < 3; i += 1) {
      monitor.noteKey();
      if (slow) {
        timeMs += 150;
        rafQueue.shift()(timeMs);
        timeMs += 200;
        rafQueue.shift()(timeMs);
      } else {
        while (rafQueue.length) {
          timeMs += 16.7;
          rafQueue.shift()(timeMs);
        }
      }
    }
  };

  timeMs += 25000;
  runWindow(true);
  assert.equal(slowCalls.length, 0);
  assert.equal(monitor.getStats().windowsCompleted, 1);
  assert.equal(monitor.getStats().slowWindowStreak, 1);

  runWindow(false);
  assert.equal(slowCalls.length, 0);
  assert.equal(monitor.getStats().windowsCompleted, 2);
  assert.equal(monitor.getStats().slowWindowStreak, 0);

  runWindow(true);
  assert.equal(slowCalls.length, 0);
  assert.equal(monitor.getStats().slowWindowStreak, 1);

  runWindow(true);
  assert.equal(slowCalls.length, 1);
  assert.equal(monitor.getStats().slowWindowStreak, 2);
});

test("clearMeasuredTvTier removes stored nuvio.tvMeasuredTier and tolerates broken storage", () => {
  const storage = memoryStorage();
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.5.0", lostMs: 136 }, storage);
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.5.0", lostMs: 136 }, storage);
  assert.equal(readMeasuredTvTier("1.5.0", storage), "constrained");
  clearMeasuredTvTier(storage);
  assert.equal(readMeasuredTvTier("1.5.0", storage), null);
  assert.equal(storage.getItem("nuvio.tvMeasuredTier"), null);

  clearMeasuredTvTier({
    removeItem() {
      throw new Error("storage blocked");
    }
  });
});

test("modern Samsung Tizen (Tizen 9.0 / M120 / 2GB) in Auto mode filters false triggers and <=90ms jitter, then demotes after 2 consecutive genuine slow directional Home windows", () => {
  const storage = memoryStorage();
  const harness = createWatchTvFramePaceHarness({
    webos: false,
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    storage
  });

  const profile = harness.runtime.getTvRuntimePerformanceProfile();
  assert.equal(profile.isPerformanceConstrained, false);
  assert.equal(profile.isMeasuredSlow, false);
  assert.equal(harness.listeners.size, 1);

  harness.advanceTime(25000);

  // Moderate jitter (~66.6ms lost/key, > 60ms webOS threshold but <= 90ms modern Tizen threshold) must NOT demote.
  for (let windowIdx = 0; windowIdx < 2; windowIdx += 1) {
    for (let keyIdx = 0; keyIdx < TV_FRAME_PACE_POLICY.sampleKeys; keyIdx += 1) {
      harness.advanceTime(700);
      harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
      assert.equal(harness.rafQueue.length, 1);
      harness.advanceTime(20);
      harness.rafQueue.shift()(harness.getTime());
      harness.advanceTime(50);
      harness.rafQueue.shift()(harness.getTime());
      harness.advanceTime(50);
      harness.rafQueue.shift()(harness.getTime());
      while (harness.rafQueue.length) {
        harness.advanceTime(16.7);
        harness.rafQueue.shift()(harness.getTime());
      }
    }
  }
  assert.equal(harness.sandbox.__NUVIO_FRAME_PACE__.getStats().windowsCompleted, 2);
  assert.equal(harness.sandbox.__NUVIO_FRAME_PACE__.getStats().slowWindowStreak, 0);
  assert.equal(storage.getItem("nuvio.tvMeasuredTier"), null);

  // Non-directional keys, repeats, bursts, modals, sidebar, trailers, non-home route, and >250ms outliers are ignored.
  for (const ignoredEvent of [
    { keyCode: 13, key: "Enter" },
    { keyCode: 10009, key: "XF86Back" },
    { keyCode: 461, key: "Back" },
    { keyCode: 40, key: "ArrowDown", repeat: true }
  ]) {
    harness.advanceTime(800);
    harness.dispatchKey(ignoredEvent);
    assert.equal(harness.rafQueue.length, 0);
  }

  harness.setModalOpen(true);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0);
  harness.setModalOpen(false);

  harness.setSidebarFocused(true, false);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0);
  harness.setSidebarFocused(false);

  harness.setTrailerIframeActive(true);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 39, key: "ArrowRight" });
  assert.equal(harness.rafQueue.length, 0);
  harness.setTrailerIframeActive(false);

  harness.setRoute("detail");
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0);
  harness.setRoute("home");

  // Single-frame outlier (> 250ms) is discarded cleanly.
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  harness.advanceTime(20);
  harness.rafQueue.shift()(harness.getTime());
  harness.advanceTime(300);
  harness.rafQueue.shift()(harness.getTime());
  assert.equal(harness.rafQueue.length, 0);
  assert.equal(harness.sandbox.__NUVIO_FRAME_PACE__.samples.length, 0);

  // 1 slow window (> 90ms) -> streak = 1, still full; 1 smooth window resets streak to 0.
  for (let keyIdx = 0; keyIdx < TV_FRAME_PACE_POLICY.sampleKeys; keyIdx += 1) {
    harness.driveSlowWindowKey(700, 120);
  }
  assert.equal(harness.sandbox.__NUVIO_FRAME_PACE__.getStats().slowWindowStreak, 1);
  assert.equal(storage.getItem("nuvio.tvMeasuredTier"), null);

  for (let keyIdx = 0; keyIdx < TV_FRAME_PACE_POLICY.sampleKeys; keyIdx += 1) {
    harness.advanceTime(700);
    harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
    harness.advanceTime(20);
    harness.rafQueue.shift()(harness.getTime());
    while (harness.rafQueue.length) {
      harness.advanceTime(16.7);
      harness.rafQueue.shift()(harness.getTime());
    }
  }
  assert.equal(harness.sandbox.__NUVIO_FRAME_PACE__.getStats().slowWindowStreak, 0);
  assert.equal(storage.getItem("nuvio.tvMeasuredTier"), null);

  // 2 consecutive genuine slow directional Home windows (> 90ms) -> demotes for this session and starts recovery watch.
  for (let windowIdx = 0; windowIdx < 2; windowIdx += 1) {
    for (let keyIdx = 0; keyIdx < TV_FRAME_PACE_POLICY.sampleKeys; keyIdx += 1) {
      harness.driveSlowWindowKey(700, 120);
    }
  }

  const storedAfterOneSession = JSON.parse(storage.getItem("nuvio.tvMeasuredTier"));
  assert.equal(storedAfterOneSession?.tier, "constrained");
  assert.equal(storedAfterOneSession?.slowSessions, 1);
  assert.equal(
    readMeasuredTvTier("1.5.0", storage),
    null,
    "single slow session does not lock next launch"
  );
  assert.equal(harness.getApplyPerformanceModeCalls(), 1);
  assert.equal(harness.warnings.length, 1);
  assert.equal(
    harness.listeners.size,
    1,
    "keeps keydown listener attached so recovery can measure calm windows"
  );
  assert.equal(
    harness.runtime.getTvRuntimePerformanceProfile().isPerformanceConstrained,
    true,
    "modern Tizen in Auto mode moves to constrained after sustained slow Home windows"
  );

  // Wait past recovery warmup, then 2 calm directional Home windows (lostMs <= 15ms) restore the full profile.
  harness.advanceTime(25000);
  for (let windowIdx = 0; windowIdx < 2; windowIdx += 1) {
    for (let keyIdx = 0; keyIdx < TV_FRAME_PACE_POLICY.sampleKeys; keyIdx += 1) {
      harness.advanceTime(700);
      harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
      harness.advanceTime(20);
      harness.rafQueue.shift()(harness.getTime());
      while (harness.rafQueue.length) {
        harness.advanceTime(16.7);
        harness.rafQueue.shift()(harness.getTime());
      }
    }
  }
  assert.equal(harness.getApplyPerformanceModeCalls(), 2);
  assert.equal(harness.warnings.length, 2);
  assert.equal(
    harness.runtime.getTvRuntimePerformanceProfile().isPerformanceConstrained,
    false,
    "calm recovery windows restore the full profile in the same session"
  );
});

test("forcedTier full clears stale nuvio.tvMeasuredTier, overrides legacy/low-memory/measured-slow rules, and never demotes even across 100 slow windows", () => {
  for (const scenario of [
    { label: "modern Tizen 9.0 / 2GB", tizenVersion: "9.0", chromium: 120, memory: 2 },
    { label: "legacy low-mem Tizen 5.5 / 1GB", tizenVersion: "5.5", chromium: 69, memory: 1 }
  ]) {
    const storage = memoryStorage({
      "nuvio.debug.forceTvTier": "full"
    });
    storeMeasuredTvTier({ tier: "constrained", appVersion: "1.5.0", lostMs: 220 }, storage);
    storeMeasuredTvTier({ tier: "constrained", appVersion: "1.5.0", lostMs: 220 }, storage);

    const harness = createWatchTvFramePaceHarness({
      webos: false,
      tizenVersion: scenario.tizenVersion,
      chromium: scenario.chromium,
      memory: scenario.memory,
      storage
    });

    const profile = harness.runtime.getTvRuntimePerformanceProfile();
    assert.equal(profile.isPerformanceConstrained, false, `${scenario.label} stays full`);
    assert.equal(profile.isLegacyTvRuntime, false, `${scenario.label} overrides legacy flag`);
    assert.equal(profile.isMeasuredSlow, false, `${scenario.label} ignores measured slow`);
    assert.equal(
      storage.getItem("nuvio.tvMeasuredTier"),
      null,
      `${scenario.label} proactively clears stale nuvio.tvMeasuredTier`
    );
    assert.equal(
      harness.listeners.size,
      0,
      `${scenario.label} attaches zero frame-pace listeners when forced full`
    );

    // Even across 100 slow windows' worth of directional keys, forced full never demotes.
    harness.advanceTime(25000);
    for (let i = 0; i < 100 * TV_FRAME_PACE_POLICY.sampleKeys; i += 1) {
      harness.advanceTime(700);
      harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
    }
    assert.equal(harness.rafQueue.length, 0);
    assert.equal(storage.getItem("nuvio.tvMeasuredTier"), null);
    assert.equal(harness.getApplyPerformanceModeCalls(), 0);
    assert.equal(harness.warnings.length, 0);
    assert.equal(
      harness.runtime.getTvRuntimePerformanceProfile({ forceRefresh: true })
        .isPerformanceConstrained,
      false
    );
  }
});

test("forcedTier constrained, legacy Tizen 5.5, and low-memory Tizen stay constrained as expected", () => {
  const forcedStorage = memoryStorage({ "nuvio.debug.forceTvTier": "constrained" });
  const forcedProfile = loadTvRuntimeModule({
    webos: false,
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    storage: forcedStorage
  }).getTvRuntimePerformanceProfile();
  assert.equal(forcedProfile.isPerformanceConstrained, true);

  const legacyProfile = loadTvRuntimeModule({
    webos: false,
    tizenVersion: "5.5",
    chromium: 69,
    memory: 2
  }).getTvRuntimePerformanceProfile();
  assert.equal(legacyProfile.isPerformanceConstrained, true);
  assert.equal(legacyProfile.isLegacyTvRuntime, true);

  const lowMemProfile = loadTvRuntimeModule({
    webos: false,
    tizenVersion: "9.0",
    chromium: 120,
    memory: 1
  }).getTvRuntimePerformanceProfile();
  assert.equal(lowMemProfile.isPerformanceConstrained, true);
  assert.equal(lowMemProfile.isLowMemoryTv, true);
});

test("modern webOS ignores non-directional keys, modals, sidebar, trailers, bursts, and non-home routes, then demotes on sustained slow directional Home D-pad windows", () => {
  const storage = memoryStorage();
  const harness = createWatchTvFramePaceHarness({
    webos: true,
    chromium: 94,
    memory: 2,
    storage
  });

  assert.equal(harness.listeners.size, 1);
  harness.advanceTime(25000);

  // Non-directional keys must be ignored.
  for (const ignoredEvent of [
    { keyCode: 13, key: "Enter" },
    { keyCode: 461, key: "Back" },
    { keyCode: 10009, key: "XF86Back" },
    { keyCode: 27, key: "Escape" },
    { keyCode: 76, key: "l" }
  ]) {
    harness.advanceTime(800);
    harness.dispatchKey(ignoredEvent);
    assert.equal(harness.rafQueue.length, 0, `expected key ${ignoredEvent.key} to be ignored`);
  }

  // Modal open, sidebar focused, inline trailer iframe, playing trailer video, non-home route must be ignored.
  harness.setModalOpen(true);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0, "modal open suppresses sampling");
  harness.setModalOpen(false);

  harness.setSidebarFocused(true, false);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0, "sidebar DOM focus suppresses sampling");
  harness.setSidebarFocused(true, true);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0, "sidebar activeElement focus suppresses sampling");
  harness.setSidebarFocused(false);

  harness.setTrailerIframeActive(true);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 39, key: "ArrowRight" });
  assert.equal(harness.rafQueue.length, 0, "inline trailer iframe suppresses sampling");
  harness.setTrailerIframeActive(false);

  harness.setTrailerVideoPlaying(true);
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 39, key: "ArrowRight" });
  assert.equal(harness.rafQueue.length, 0, "playing inline trailer video suppresses sampling");
  harness.setTrailerVideoPlaying(false);

  harness.setRoute("player");
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 0, "non-home route suppresses sampling");
  harness.setRoute("home");

  // Fast burst gap (< 600ms) suppresses sampling for 650ms.
  harness.advanceTime(800);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(harness.rafQueue.length, 1);
  // Press again 400ms later (< 600ms burst gap) -> triggers 650ms suppression and invalidates in-flight sample.
  harness.advanceTime(400);
  harness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  while (harness.rafQueue.length) {
    harness.advanceTime(120);
    harness.rafQueue.shift()(harness.getTime());
  }
  assert.equal(harness.sandbox.__NUVIO_FRAME_PACE__.samples.length, 0, "burst invalidates sample");

  // Wait past 650ms burst suppression, then drive 2 consecutive slow directional windows -> demotes.
  harness.advanceTime(800);
  for (let windowIdx = 0; windowIdx < 2; windowIdx += 1) {
    for (let keyIdx = 0; keyIdx < TV_FRAME_PACE_POLICY.sampleKeys; keyIdx += 1) {
      harness.driveSlowWindowKey(700, 120);
    }
  }

  assert.equal(
    JSON.parse(storage.getItem("nuvio.tvMeasuredTier"))?.slowSessions,
    1,
    "single slow session records 1 slow session"
  );
  assert.equal(readMeasuredTvTier("1.5.0", storage), null);
  assert.equal(harness.getApplyPerformanceModeCalls(), 1);
  assert.equal(
    harness.listeners.size,
    1,
    "keeps keydown listener attached after demotion for recovery"
  );
  assert.equal(
    harness.runtime.getTvRuntimePerformanceProfile().isPerformanceConstrained,
    true,
    "webOS profile moves to constrained after sustained slow Home windows"
  );
});

test("watchTvFramePace avoids full-document querySelector scans on repeats, bursts, and HomeScreen O(1) state fast-paths", () => {
  const mountedHomeTrailerLayers = new Set();
  let focusedNode = { closest: () => null };
  const homeScreenMock = {
    sidebarExpanded: false,
    getCurrentFocusedNode: () => focusedNode,
    mountedHomeTrailerLayers
  };

  // First verify held-key repeats and rapid bursts exit before ANY document query even without a screen fast-path.
  const noScreenHarness = createWatchTvFramePaceHarness({
    webos: false,
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    currentScreen: null
  });
  noScreenHarness.advanceTime(25000);
  noScreenHarness.resetDocumentQueryCounts();

  for (let i = 0; i < 20; i += 1) {
    noScreenHarness.advanceTime(33);
    noScreenHarness.dispatchKey({ keyCode: 40, key: "ArrowDown", repeat: true });
  }
  assert.deepEqual(
    noScreenHarness.getDocumentQueryCounts(),
    { querySelector: 0, querySelectorAll: 0 },
    "held-key repeats exit in O(1) before touching document queries"
  );

  // Rapid burst (< 600ms after a key) also skips document queries.
  noScreenHarness.advanceTime(800);
  noScreenHarness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  noScreenHarness.resetDocumentQueryCounts();
  noScreenHarness.advanceTime(200);
  noScreenHarness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.deepEqual(
    noScreenHarness.getDocumentQueryCounts(),
    { querySelector: 0, querySelectorAll: 0 },
    "rapid burst keys exit in O(1) before touching document queries"
  );

  // With HomeScreen fast-path exposed via Router.getCurrentScreen(), normal navigation does ZERO document queries.
  const screenHarness = createWatchTvFramePaceHarness({
    webos: false,
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    currentScreen: homeScreenMock
  });
  screenHarness.advanceTime(25000);
  screenHarness.resetDocumentQueryCounts();

  for (let i = 0; i < 12; i += 1) {
    screenHarness.driveSlowWindowKey(700, 120);
  }
  assert.deepEqual(
    screenHarness.getDocumentQueryCounts(),
    { querySelector: 0, querySelectorAll: 0 },
    "HomeScreen O(1) state fast-path performs zero full-document DOM scans"
  );
  assert.equal(screenHarness.sandbox.__NUVIO_FRAME_PACE__.getStats().windowsCompleted, 1);

  // Screen O(1) fast-paths still suppress sidebarExpanded, sidebar focused node, and mounted trailer layers.
  homeScreenMock.sidebarExpanded = true;
  screenHarness.advanceTime(800);
  screenHarness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(screenHarness.rafQueue.length, 0, "screen.sidebarExpanded suppresses sampling");
  homeScreenMock.sidebarExpanded = false;

  focusedNode = { closest: (sel) => (sel.includes("home-sidebar") ? {} : null) };
  screenHarness.advanceTime(800);
  screenHarness.dispatchKey({ keyCode: 40, key: "ArrowDown" });
  assert.equal(screenHarness.rafQueue.length, 0, "screen sidebar focused node suppresses sampling");
  focusedNode = { closest: () => null };

  const activeTrailerLayer = {
    isConnected: true,
    querySelector: (sel) =>
      sel.includes("home-inline-trailer-video")
        ? { isConnected: true, paused: false, ended: false }
        : null
  };
  mountedHomeTrailerLayers.add(activeTrailerLayer);
  screenHarness.advanceTime(800);
  screenHarness.dispatchKey({ keyCode: 39, key: "ArrowRight" });
  assert.equal(
    screenHarness.rafQueue.length,
    0,
    "mountedHomeTrailerLayers active video suppresses sampling"
  );
  mountedHomeTrailerLayers.clear();

  assert.deepEqual(
    screenHarness.getDocumentQueryCounts(),
    { querySelector: 0, querySelectorAll: 0 },
    "all O(1) screen suppression paths still avoid full-document DOM scans"
  );
});
