import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

if (typeof globalThis.localStorage === "undefined") {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  };
}

const { Environment } = await import("../../platform/environment.js");
const { Platform } = await import("../../platform/index.js");
const { PlayerSettingsStore } = await import("../../data/local/playerSettingsStore.js");
const { PlayerController } = await import("./playerController.js");
const { __resetVetroAudioBridgeForTests } =
  await import("../../platform/tizen/vetroAudioBridge.js");
const { createPlayerScreenMethods30 } =
  await import("../../ui/screens/player/playerScreenMethods-30-schedule-buffering-spinner-refresh.js");
const { createPlayerVideoLifecycleHandlers } =
  await import("../../ui/screens/player/playerVideoLifecycleHandlers.js");

function loadMethodsFile(relativePath, exportName, internals = {}, extraBindings = {}) {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const stripped = source
    .replace(/^import .*;\r?\n/gm, "")
    .replace(/export function /g, "function ");
  const extraKeys = Object.keys(extraBindings);
  const extraValues = Object.values(extraBindings);
  return new Function(
    "internals",
    ...extraKeys,
    `"use strict";\n${stripped}\nreturn ${exportName}();`
  )(internals, ...extraValues);
}

function createStrictFakeAvPlay(initialState = "PAUSED", initialMs = 10_000) {
  return {
    state: initialState,
    currentMs: initialMs,
    calls: [],
    pendingSeek: null,
    getState() {
      return this.state;
    },
    getCurrentTime() {
      return this.currentMs;
    },
    getDuration() {
      return 7_200_000;
    },
    seekTo(ms, ok, err) {
      if (this.pendingSeek) {
        throw new Error("PLAYER_ERROR_INVALID_STATE: concurrent seekTo");
      }
      this.calls.push(["seekTo", ms]);
      this.pendingSeek = { ms, ok, err };
    },
    play() {
      if (this.pendingSeek) {
        throw new Error("PLAYER_ERROR_INVALID_STATE: play during seekTo");
      }
      this.calls.push(["play"]);
      this.state = "PLAYING";
    },
    pause() {
      if (this.pendingSeek) {
        throw new Error("PLAYER_ERROR_INVALID_STATE: pause during seekTo");
      }
      this.calls.push(["pause"]);
      this.state = "PAUSED";
    },
    setSilentSubtitle() {},
    setListener() {},
    stop() {
      this.state = "IDLE";
    },
    close() {
      this.state = "NONE";
    },
    completeSeek({ success = true, errorValue = "PLAYER_ERROR_SEEK_FAILED" } = {}) {
      const pending = this.pendingSeek;
      assert.ok(pending, "expected a pending seekTo");
      this.pendingSeek = null;
      if (success) {
        this.currentMs = pending.ms;
        pending.ok();
      } else {
        pending.err(errorValue);
      }
    }
  };
}

function createControllerHarness(avplay) {
  const events = [];
  let tickRunning = false;
  const bridgeEvents = [];
  const controller = Object.create(PlayerController);
  Object.assign(controller, {
    video: {},
    playbackEngine: "tizen-avplay",
    playbackSessionActive: true,
    playRequestToken: 1,
    avplayActive: true,
    avplayReady: true,
    avplayEnded: false,
    avplayCurrentTimeMs: avplay.currentMs,
    avplayDurationMs: 7_200_000,
    avplayTimelinePolledAt: 0,
    avplaySeekRequestToken: 0,
    avplaySeekInFlight: false,
    avplayActiveSeekTargetMs: null,
    avplayQueuedSeek: null,
    avplayPendingPlaybackAction: null,
    avplayDeferredSeekMs: 0,
    avplayStartAfterSeek: null,
    avplayStartAfterHdrDimPaint: null,
    avplayDisplayRectDeferred: false,
    avplaySeekTimeoutTimer: null,
    startupAudioGateActive: false,
    isPlaying: avplay.state === "PLAYING",
    vetroAudioBridgeState: {
      paused: avplay.state !== "PLAYING",
      resumePlayback: avplay.state === "PLAYING",
      playDispatched: avplay.state === "PLAYING",
      cancelled: false,
      fallingBack: false
    },
    isUsingAvPlay: () => true,
    getAvPlay: () => avplay,
    getAvPlayState: () => avplay.getState(),
    emitVideoEvent: (name, detail) => events.push({ name, detail }),
    startAvPlayTickTimer() {
      tickRunning = true;
    },
    stopAvPlayTickTimer() {
      tickRunning = false;
    },
    syncPlaybackKeepAwake() {},
    stopProgressSaving() {},
    startProgressSaving() {},
    cancelProgressSyncAfterSeek() {},
    scheduleProgressSyncAfterSeek() {},
    flushCurrentProgress: () => Promise.resolve(false),
    reapplyAvPlayPlaybackRate() {},
    retryPendingAvPlayStartupAudioTrackSelection() {},
    applyPendingAvPlayAudioTrackSelection() {},
    applyPendingAvPlaySubtitleTrackSelection() {},
    applyAvPlayExternalSubtitleDelay() {},
    reapplyTizenAvPlayDisplayRect() {},
    notifyVetroAudioBridgeSeekStart(targetMs) {
      bridgeEvents.push(["seekStart", targetMs]);
    },
    notifyVetroAudioBridgeSeekSettled(actualMs, opts) {
      bridgeEvents.push([
        "seekSettled",
        actualMs,
        Boolean(opts?.success),
        Boolean(this.vetroAudioBridgeState?.paused || !this.isPlaying)
      ]);
    },
    notifyVetroAudioBridgePlay() {
      bridgeEvents.push(["play"]);
    },
    notifyVetroAudioBridgePause() {
      bridgeEvents.push(["pause"]);
    }
  });
  return {
    controller,
    events,
    bridgeEvents,
    isTickRunning: () => tickRunning
  };
}

test("resume() during in-flight AVPlay seek defers avplay.play() until seek settles and keeps lossless audio aligned", () => {
  const avplay = createStrictFakeAvPlay("PAUSED", 60_000);
  const { controller, events, bridgeEvents, isTickRunning } = createControllerHarness(avplay);

  assert.equal(controller.seekAvPlayTo(300_000), true);
  assert.equal(controller.avplaySeekInFlight, true);

  // User presses Play / OK immediately after stopping scrub while seekTo() is still loading.
  const resumed = controller.resume();
  assert.equal(
    resumed,
    true,
    "resume() must succeed immediately instead of throwing INVALID_STATE"
  );
  assert.equal(
    controller.isPlaying,
    true,
    "user play intent updates immediately for responsive UI"
  );
  assert.equal(controller.avplayPendingPlaybackAction, "play");
  assert.equal(controller.vetroAudioBridgeState.paused, false);
  assert.equal(
    avplay.calls.filter(([name]) => name === "play").length,
    0,
    "avplay.play() must NOT be called while seekTo() is in flight"
  );
  assert.equal(
    bridgeEvents.filter(([name]) => name === "play").length,
    0,
    "must not fire premature /session/play while seek is still in flight"
  );

  avplay.completeSeek();
  assert.deepEqual(avplay.calls, [["seekTo", 300_000], ["play"]]);
  assert.equal(avplay.state, "PLAYING");
  assert.equal(controller.avplayPendingPlaybackAction, null);
  assert.equal(isTickRunning(), true);
  assert.deepEqual(bridgeEvents, [
    ["seekStart", 300_000],
    ["seekSettled", 300_000, true, false]
  ]);
  assert.ok(events.some((e) => e.name === "playing"));
  assert.ok(events.some((e) => e.name === "seeked"));
  assert.ok(!events.some((e) => e.name === "error"));
});

test("pause() during in-flight AVPlay seek defers avplay.pause(), stops tick timer, and settles bridge paused", () => {
  const avplay = createStrictFakeAvPlay("PLAYING", 60_000);
  const { controller, events, bridgeEvents, isTickRunning } = createControllerHarness(avplay);

  assert.equal(controller.seekAvPlayTo(180_000), true);
  controller.pause();

  assert.equal(controller.isPlaying, false);
  assert.equal(controller.avplayPendingPlaybackAction, "pause");
  assert.equal(controller.vetroAudioBridgeState.paused, true);
  assert.equal(
    avplay.calls.filter(([name]) => name === "pause").length,
    0,
    "avplay.pause() must NOT be called while seekTo() is in flight"
  );
  assert.ok(events.some((e) => e.name === "pause"));

  avplay.completeSeek();
  assert.deepEqual(avplay.calls, [["seekTo", 180_000], ["pause"]]);
  assert.equal(avplay.state, "PAUSED");
  assert.equal(controller.isPlaying, false);
  assert.equal(isTickRunning(), false, "tick timer must stay stopped after deferred pause");
  assert.deepEqual(bridgeEvents, [
    ["seekStart", 180_000],
    ["seekSettled", 180_000, true, true]
  ]);
});

test("queued follow-up seeks coalesce to latest target, skip stale bridge seek, and preserve deferred play", () => {
  const avplay = createStrictFakeAvPlay("PAUSED", 60_000);
  const { controller, events, bridgeEvents } = createControllerHarness(avplay);

  // Seek #1 starts in flight.
  assert.equal(controller.seekAvPlayTo(120_000), true);
  // Follow-up seeks #2 and #3 arrive while #1 is in flight -> coalesce to #3.
  assert.equal(controller.seekAvPlayTo(180_000, { queueIfInFlight: true }), true);
  assert.equal(controller.seekAvPlayTo(240_000, { queueIfInFlight: true }), true);
  assert.equal(controller.avplayCurrentTimeMs, 240_000);

  // User also presses Play while #1 is in flight.
  assert.equal(controller.resume(), true);

  // Seek #1 settles -> must immediately chain straight into 240_000 without settling bridge at 120_000 or playing early.
  avplay.completeSeek();
  assert.deepEqual(avplay.calls, [
    ["seekTo", 120_000],
    ["seekTo", 240_000]
  ]);
  assert.equal(controller.avplaySeekInFlight, true);
  assert.equal(
    bridgeEvents.filter(([name]) => name === "seekSettled").length,
    0,
    "intermediate abandoned seek must not trigger bridge seekSettled"
  );
  assert.equal(
    events.filter((e) => e.name === "seeked").length,
    0,
    "intermediate abandoned seek must not emit stale seeked"
  );

  // Final seek #3 settles -> now play() and bridge seekSettled run once at 240_000.
  avplay.completeSeek();
  assert.deepEqual(avplay.calls, [["seekTo", 120_000], ["seekTo", 240_000], ["play"]]);
  assert.deepEqual(
    bridgeEvents.filter(([name]) => name === "seekSettled"),
    [["seekSettled", 240_000, true, false]]
  );
  assert.equal(events.filter((e) => e.name === "seeked").length, 1);

  // Teardown clears all queued state cleanly.
  assert.equal(controller.seekAvPlayTo(300_000), true);
  assert.equal(controller.seekAvPlayTo(360_000, { queueIfInFlight: true }), true);
  controller.pause();
  controller.teardownAvPlay();
  assert.equal(controller.avplayQueuedSeek, null);
  assert.equal(controller.avplayPendingPlaybackAction, null);
  assert.equal(controller.avplayActiveSeekTargetMs, null);
});

test("Tizen AVPlay onKeyUp coalesces rapid taps for 300ms while OK/MediaPlay commits immediately", () => {
  const scheduled = [];
  let commitCalls = 0;
  let togglePauseCalls = 0;
  const origIsTizen = Environment.isTizen;

  try {
    Environment.isTizen = () => true;
    const methods72 = loadMethodsFile(
      "../../ui/screens/player/playerScreenMethods-72-on-key-up.js",
      "createPlayerScreenMethods72",
      {
        PlayerController: { isUsingAvPlay: () => true },
        PlayerSettingsStore: { get: () => ({}) },
        hasReleaseToken: () => false,
        Environment,
        Router: {},
        DirectDebridResolver: {},
        TrackingScrobbleService: {},
        WebOsEngineFsResolver: {},
        TizenStreamingServerResolver: {},
        shouldEnterStillWatchingPrompt: () => false,
        isSelectKeyCode: (k) => k === 13,
        POST_PLAY_LONG_PRESS_DELAY_MS: 500,
        streamDirectPlaybackUrl: () => ""
      },
      { canResolveMediaServerStream: () => false }
    );
    const methods33 = loadMethodsFile(
      "../../ui/screens/player/playerScreenMethods-33-resolve-media-action.js",
      "createPlayerScreenMethods33",
      {
        PlayerController: {},
        clamp: (v, min, max) => Math.min(max, Math.max(min, v)),
        isSeriesItemType: () => false
      }
    );

    const screen = Object.assign(Object.create({ ...methods72, ...methods33 }), {
      controlsVisible: false,
      controlFocusZone: "progress",
      seekPreviewSeconds: 180,
      paused: true,
      chaptersPanelVisible: false,
      episodeOptionsDialogVisible: false,
      episodePanelVisible: false,
      pauseOverlayVisible: false,
      isExternalFrameMode: () => false,
      isStartupErrorVisible: () => false,
      isPostPlayVisible: () => false,
      isDialogOpen: () => false,
      getPlaybackControlPaused: () => screen.paused,
      scheduleSeekPreviewCommit: (delayMs) => scheduled.push(delayMs),
      commitSeekPreview: () => {
        commitCalls += 1;
        screen.seekPreviewSeconds = null;
      },
      cancelSeekPreview: ({ commit = false } = {}) => {
        if (commit) screen.commitSeekPreview();
      },
      togglePause: () => {
        togglePauseCalls += 1;
        screen.paused = !screen.paused;
      }
    });

    screen.onKeyUp({ keyCode: 39, preventDefault() {} });
    assert.deepEqual(scheduled, [300], "Tizen AVPlay release waits 300ms for follow-up taps");
    assert.equal(commitCalls, 0);

    // Pressing MediaPlay commits the preview immediately and resumes.
    screen.applyMediaAction("play");
    assert.equal(commitCalls, 1, "MediaPlay commits pending seek preview immediately");
    assert.equal(togglePauseCalls, 1, "MediaPlay resumes paused playback");

    // Non-Tizen keeps immediate commit on keyUp.
    Environment.isTizen = () => false;
    screen.seekPreviewSeconds = 240;
    screen.onKeyUp({ keyCode: 39, preventDefault() {} });
    assert.equal(commitCalls, 2, "non-Tizen commits immediately on keyUp");
  } finally {
    Environment.isTizen = origIsTizen;
  }
});

test("presentStartedPlayback clears settled startup resume seekLoading and onWaiting keeps hidden controls hidden during slow seek", () => {
  const origIsTizen = Environment.isTizen;
  const savedSeekInFlight = PlayerController.avplaySeekInFlight;
  const savedQueuedSeek = PlayerController.avplayQueuedSeek;
  const savedSettledAt = PlayerController.avplaySeekSettledAt;
  const savedUsingAvPlay = PlayerController.isUsingAvPlay;

  try {
    Environment.isTizen = () => true;
    PlayerController.avplaySeekInFlight = false;
    PlayerController.avplayQueuedSeek = null;
    PlayerController.avplaySeekSettledAt = Date.now();
    PlayerController.isUsingAvPlay = () => true;

    let cleared = 0;
    let controlsRevealed = 0;
    const screen = Object.assign(
      {
        loadingVisible: true,
        hasPresentedPlaybackFrame: true,
        startupPlaybackHasAdvanced: true,
        seekLoading: true,
        seekLoadingSettled: true,
        seekLoadingStartedAt: Date.now() - 200,
        controlsVisible: false,
        sourcesPanelVisible: false,
        uiRefs: { loadingOverlay: { classList: { add() {}, remove() {} } } },
        isStartupErrorVisible: () => false,
        isExternalFrameMode: () => false,
        isSeekOverlaySuppressingControls: () => false,
        getPlaybackCurrentSeconds: () => 120,
        playbackEngineValidated: true,
        resetPlaybackEngineValidation() {},
        dismissPauseOverlay() {},
        updateLoadingVisibility() {},
        clearBufferingSpinnerTimer() {},
        clearHdrTransitionBlackout() {},
        updateUiTick() {},
        maybeShowParentalGuideOverlay() {},
        schedulePlaybackStallGuard() {},
        setControlsVisible(visible) {
          if (visible) controlsRevealed += 1;
        }
      },
      createPlayerScreenMethods30()
    );
    const origClearSeekLoading = screen.clearSeekLoading;
    screen.clearSeekLoading = function (opts) {
      cleared += 1;
      return origClearSeekLoading.call(this, opts);
    };

    screen.presentStartedPlayback();
    assert.equal(
      cleared,
      1,
      "settled startup seekLoading must clear before hiding loading overlay"
    );
    assert.equal(screen.seekLoading, false);

    // If a follow-up seek is queued, presentStartedPlayback must not clear seekLoading prematurely.
    screen.seekLoading = true;
    screen.seekLoadingSettled = true;
    screen.loadingVisible = true;
    PlayerController.avplayQueuedSeek = { targetMs: 300_000, emitEvents: true };
    screen.presentStartedPlayback();
    assert.equal(
      cleared,
      1,
      "presentStartedPlayback must keep seekLoading while avplayQueuedSeek is pending"
    );
    assert.equal(screen.seekLoading, true);
    PlayerController.avplayQueuedSeek = null;

    // Slow post-first-frame seek (>2.5s after hidden seek overlay suppression expired) must not force controls open.
    screen.seekLoading = true;
    screen.controlsVisible = false;
    const handlers = createPlayerVideoLifecycleHandlers.call(screen, {}, () => true);
    handlers.onWaiting();
    assert.equal(
      controlsRevealed,
      0,
      "onWaiting during post-first-frame hidden-controls seek must not reveal toolbar and hijack Left/Right"
    );
  } finally {
    Environment.isTizen = origIsTizen;
    PlayerController.avplaySeekInFlight = savedSeekInFlight;
    PlayerController.avplayQueuedSeek = savedQueuedSeek;
    PlayerController.avplaySeekSettledAt = savedSettledAt;
    PlayerController.isUsingAvPlay = savedUsingAvPlay;
  }
});

test("vetroAudioBridge serializes overlapping immediate buffering recovery syncs so buffering:false always lands last", async () => {
  __resetVetroAudioBridgeForTests();
  const origFetch = globalThis.fetch;
  const origIsTizen = Platform.isTizen;
  const origPlatformGlobal = globalThis.__NUVIO_PLATFORM__;
  const origVideo = PlayerController.video;
  const origGetAvPlay = PlayerController.getAvPlay;
  const origGetAvPlayState = PlayerController.getAvPlayState;
  const origIsPlaying = PlayerController.isPlaying;
  const origAvPlayReady = PlayerController.avplayReady;
  const origBufferingStartedAt = PlayerController.avplayBufferingStartedAt;
  const origVetroLosslessEnabled = PlayerSettingsStore.get().vetroLosslessAudioEnabled;

  try {
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
    Platform.isTizen = () => true;
    globalThis.__NUVIO_PLATFORM__ = "tizen";
    PlayerController.video = {};
    PlayerController.isPlaying = true;
    PlayerController.avplayReady = true;
    PlayerController.avplayBufferingStartedAt = 0;
    PlayerController.getAvPlay = () => ({
      getCurrentTime: () => 50_000,
      disableAudioStream() {}
    });
    PlayerController.getAvPlayState = () => "PLAYING";

    const syncPayloads = [];
    let releaseFirstSync;
    let firstSyncSeen = false;
    globalThis.fetch = async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      if (String(url).endsWith("/session/sync")) {
        syncPayloads.push(body);
        if (!firstSyncSeen) {
          firstSyncSeen = true;
          await new Promise((resolve) => {
            releaseFirstSync = resolve;
          });
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true })
      };
    };

    const state = {
      token: 1,
      sessionId: "sess-serialize",
      baseUrl: "http://127.0.0.1:8103",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      bufferingReported: false,
      bufferingTimer: null,
      lastPositionMs: 50_000,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      syncFollowUpNeeded: false,
      controlChain: Promise.resolve(),
      controlInFlight: 0,
      consecutiveSyncFailures: 0,
      lastRttMs: 0
    };
    PlayerController.vetroAudioBridgeState = state;

    // Sustained buffering starts -> fires buffering:true sync (held open).
    PlayerController.avplayReady = false;
    PlayerController.avplayBufferingStartedAt = Date.now() - 250;
    PlayerController.notifyVetroAudioBridgeBuffering(true);
    await new Promise((r) => setTimeout(r, 230));
    assert.equal(syncPayloads.length, 1);
    assert.equal(syncPayloads[0].buffering, true);

    // Buffering completes WHILE the buffering:true sync POST is still in flight.
    PlayerController.avplayReady = true;
    PlayerController.avplayBufferingStartedAt = 0;
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    assert.equal(
      syncPayloads.length,
      1,
      "recovery sync must wait for in-flight buffering:true POST instead of racing concurrently"
    );

    // Release the first POST -> queued recovery sync must fire immediately after with buffering:false.
    releaseFirstSync();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(syncPayloads.length, 2);
    assert.equal(syncPayloads[0].buffering, true);
    assert.equal(syncPayloads[1].buffering, false);
  } finally {
    PlayerController.stopVetroAudioBridge?.({ skipRemoteStop: true });
    __resetVetroAudioBridgeForTests();
    globalThis.fetch = origFetch;
    Platform.isTizen = origIsTizen;
    globalThis.__NUVIO_PLATFORM__ = origPlatformGlobal;
    PlayerController.video = origVideo;
    PlayerController.getAvPlay = origGetAvPlay;
    PlayerController.getAvPlayState = origGetAvPlayState;
    PlayerController.isPlaying = origIsPlaying;
    PlayerController.avplayReady = origAvPlayReady;
    PlayerController.avplayBufferingStartedAt = origBufferingStartedAt;
    PlayerSettingsStore.set(
      { vetroLosslessAudioEnabled: origVetroLosslessEnabled },
      { silentSync: true }
    );
  }
});

test("chained queued seek throwing synchronously settles once without outer double-settle or bogus seeked", () => {
  const avplay = createStrictFakeAvPlay("PLAYING", 60_000);
  const origSeekTo = avplay.seekTo.bind(avplay);
  avplay.seekTo = (ms, ok, err) => {
    if (ms === 240_000) {
      throw new Error("PLAYER_ERROR_INVALID_STATE: sync throw on chained seek");
    }
    return origSeekTo(ms, ok, err);
  };
  const { controller, events, bridgeEvents } = createControllerHarness(avplay);

  assert.equal(controller.seekAvPlayTo(120_000), true);
  assert.equal(controller.seekAvPlayTo(240_000, { queueIfInFlight: true }), true);

  avplay.completeSeek();
  assert.equal(controller.avplaySeekInFlight, false);
  assert.equal(controller.avplayLastSeekOutcome.success, false);
  assert.equal(controller.avplayLastSeekOutcome.targetMs, 240_000);
  assert.equal(
    events.filter((e) => e.name === "seeked").length,
    0,
    "failed chained seek must not fall through and emit seeked for abandoned target"
  );
  assert.equal(
    bridgeEvents.filter(([name]) => name === "seekSettled").length,
    1,
    "bridge seekSettled must fire exactly once (no double settle)"
  );
});

test("beginSeekPreview cancels abandoned avplayQueuedSeek while preserving preview continuity", () => {
  const avplay = createStrictFakeAvPlay("PLAYING", 60_000);
  const { controller } = createControllerHarness(avplay);

  const methods32 = loadMethodsFile(
    "../../ui/screens/player/playerScreenMethods-32-update-ui-tick.js",
    "createPlayerScreenMethods32",
    {
      renderPlayerImageBadgeChip: () => "",
      getTrackLanguageLabel: () => "",
      PlayerController: controller,
      PlayerSettingsStore: { get: () => ({}) },
      deltaMsForKeyRepeat: (_repeatCount, forward) => (forward ? 10_000 : -10_000),
      calculateRemainingPlaybackMilliseconds: () => 0,
      t: (_k, _a, fallback) => fallback,
      formatTime: (s) => String(s),
      formatClock: () => "12:00",
      formatEndsAt: () => "13:00",
      clamp: (v, min, max) => Math.min(max, Math.max(min, v))
    },
    {
      syncPlayerPlaybackBadges: () => {},
      syncHtmlSubtitleClearance: () => {},
      buildPlayerSlowTickStateKey: () => "",
      shouldRunPlayerSlowTick: () => false,
      MediaServerScrobbleService: { update() {} }
    }
  );

  // Seek #1 starts at 120s and Seek #2 is queued at 180s.
  assert.equal(controller.seekAvPlayTo(120_000), true);
  assert.equal(controller.seekAvPlayTo(180_000, { queueIfInFlight: true }), true);
  assert.equal(controller.avplayQueuedSeek?.targetMs, 180_000);

  const screen = Object.assign(Object.create(methods32), {
    controlsVisible: false,
    seekPreviewSeconds: null,
    seekPreviewDirection: 0,
    seekRepeatCount: 0,
    seekOverlayVisible: false,
    seekOverlayTimer: null,
    seekCommitTimer: null,
    isSeekBarAvailable: () => true,
    getPlaybackCurrentSeconds: () => controller.getCurrentTimeSeconds(),
    getPlaybackDurationSeconds: () => 7200,
    renderSeekOverlay() {}
  });

  // User starts scrubbing further while Seek #1 is still in flight.
  screen.beginSeekPreview(1, false, true);
  assert.equal(screen.seekPreviewSeconds, 190, "preview continues from queued 180s timestamp");
  assert.equal(controller.avplayQueuedSeek, null, "abandoned queued seek must be cancelled");

  // Seek #1 settles while user is still holding Right -> must NOT launch abandoned 180s native seek.
  avplay.completeSeek();
  assert.deepEqual(avplay.calls, [["seekTo", 120_000]]);
  assert.equal(controller.avplaySeekInFlight, false);
});

test("applyMediaAction uses getPlaybackControlPaused as single source of truth when this.paused is stale", () => {
  const methods33 = loadMethodsFile(
    "../../ui/screens/player/playerScreenMethods-33-resolve-media-action.js",
    "createPlayerScreenMethods33",
    {
      PlayerController: {},
      clamp: (v, min, max) => Math.min(max, Math.max(min, v)),
      isSeriesItemType: () => false
    }
  );

  let toggleCalls = 0;
  let commitCalls = 0;
  const screen = Object.assign(Object.create(methods33), {
    paused: true, // stale UI flag while TV playback intent is actually playing
    seekPreviewSeconds: 300,
    isExternalFrameMode: () => false,
    getPlaybackControlPaused: () => false,
    cancelSeekPreview({ commit = false } = {}) {
      if (commit) commitCalls += 1;
      this.seekPreviewSeconds = null;
    },
    togglePause() {
      toggleCalls += 1;
    }
  });

  screen.applyMediaAction("play");
  assert.equal(commitCalls, 1, "play commits pending preview");
  assert.equal(
    toggleCalls,
    0,
    "play must NOT call togglePause (which would pause) when controlPaused is false"
  );

  screen.applyMediaAction("pause");
  assert.equal(
    toggleCalls,
    1,
    "pause MUST call togglePause when controlPaused is false even if stale this.paused is true"
  );
});

test("failed deferred avplay.play() during settle restores bridge paused intent before emitting error", () => {
  const avplay = createStrictFakeAvPlay("PAUSED", 60_000);
  avplay.play = () => {
    throw new Error("PLAYER_ERROR_CONNECTION_FAILED");
  };
  const { controller, events, bridgeEvents } = createControllerHarness(avplay);

  assert.equal(controller.seekAvPlayTo(180_000), true);
  assert.equal(controller.resume(), true);
  assert.equal(controller.vetroAudioBridgeState.paused, false);

  avplay.completeSeek();
  assert.equal(controller.isPlaying, false);
  assert.equal(controller.vetroAudioBridgeState.paused, true);
  assert.ok(bridgeEvents.some(([name]) => name === "pause"));
  assert.ok(events.some((e) => e.name === "error"));
});

test("vetroAudioBridge flushes immediate buffering recovery sync after controlInFlight drains and guards debounced seekStart", async () => {
  __resetVetroAudioBridgeForTests();
  const origFetch = globalThis.fetch;
  const origIsTizen = Platform.isTizen;
  const origPlatformGlobal = globalThis.__NUVIO_PLATFORM__;
  const origVideo = PlayerController.video;
  const origGetAvPlay = PlayerController.getAvPlay;
  const origGetAvPlayState = PlayerController.getAvPlayState;
  const origIsPlaying = PlayerController.isPlaying;
  const origAvPlayReady = PlayerController.avplayReady;
  const origBufferingStartedAt = PlayerController.avplayBufferingStartedAt;
  const origVetroLosslessEnabled = PlayerSettingsStore.get().vetroLosslessAudioEnabled;

  try {
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
    Platform.isTizen = () => true;
    globalThis.__NUVIO_PLATFORM__ = "tizen";
    PlayerController.video = {};
    PlayerController.isPlaying = true;
    PlayerController.avplayReady = true;
    PlayerController.avplayBufferingStartedAt = 0;
    PlayerController.getAvPlay = () => ({
      getCurrentTime: () => 50_000,
      disableAudioStream() {}
    });
    PlayerController.getAvPlayState = () => "PLAYING";

    const calls = [];
    let releasePlayControl;
    globalThis.fetch = async (url, init) => {
      const route = String(url).replace(/^https?:\/\/[^/]+/, "");
      const body = init?.body ? JSON.parse(init.body) : {};
      calls.push({ route, body });
      if (route === "/session/play") {
        await new Promise((resolve) => {
          releasePlayControl = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    const state = {
      token: 1,
      sessionId: "sess-control-sync",
      baseUrl: "http://127.0.0.1:8103",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      playDispatched: false,
      seekPaused: false,
      buffering: true,
      bufferingReported: true,
      bufferingTimer: null,
      lastPositionMs: 50_000,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      syncFollowUpNeeded: false,
      controlChain: Promise.resolve(),
      controlInFlight: 0,
      consecutiveSyncFailures: 0,
      lastRttMs: 0
    };
    PlayerController.vetroAudioBridgeState = state;

    // Start an in-flight control request (/session/play).
    PlayerController.notifyVetroAudioBridgePlay(50_000);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(state.controlInFlight, 1);

    // While /session/play is in flight, buffering completes -> must queue follow-up sync instead of dropping it.
    state.buffering = true;
    state.bufferingReported = true;
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    assert.equal(state.syncFollowUpNeeded, true);

    releasePlayControl();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(
      calls.some((c) => c.route === "/session/sync" && c.body.buffering === false),
      "queued immediate recovery sync must fire immediately once controlInFlight drains"
    );

    // Seek during the 200ms buffering debounce window (buffering:true, bufferingReported:false)
    // must still send /session/seek-start even if playDispatched was cleared, and chained seek must also pre-seek via /session/seek-start.
    state.playDispatched = false;
    state.buffering = true;
    state.bufferingReported = false;
    state.seekPaused = false;
    PlayerController.notifyVetroAudioBridgeSeekStart(90_000);
    await new Promise((r) => setTimeout(r, 20));
    const seekStartCalls1 = calls.filter((c) => c.route === "/session/seek-start");
    assert.equal(
      seekStartCalls1.length,
      1,
      "debounced buffering must not suppress initial /session/seek-start"
    );
    assert.equal(seekStartCalls1[0].body.targetMs, 90_000);

    PlayerController.notifyVetroAudioBridgeSeekStart(120_000);
    await new Promise((r) => setTimeout(r, 20));
    const seekStartCalls2 = calls.filter((c) => c.route === "/session/seek-start");
    assert.equal(
      seekStartCalls2.length,
      2,
      "chained seek while already seekPaused must pre-seek new target via /session/seek-start"
    );
    assert.equal(seekStartCalls2[1].body.targetMs, 120_000);
    assert.equal(calls.filter((c) => c.route === "/session/pause").length, 0);
  } finally {
    PlayerController.stopVetroAudioBridge?.({ skipRemoteStop: true });
    __resetVetroAudioBridgeForTests();
    globalThis.fetch = origFetch;
    Platform.isTizen = origIsTizen;
    globalThis.__NUVIO_PLATFORM__ = origPlatformGlobal;
    PlayerController.video = origVideo;
    PlayerController.getAvPlay = origGetAvPlay;
    PlayerController.getAvPlayState = origGetAvPlayState;
    PlayerController.isPlaying = origIsPlaying;
    PlayerController.avplayReady = origAvPlayReady;
    PlayerController.avplayBufferingStartedAt = origBufferingStartedAt;
    PlayerSettingsStore.set(
      { vetroLosslessAudioEnabled: origVetroLosslessEnabled },
      { silentSync: true }
    );
  }
});

test("AVPlay onPrepared and advancing oncurrentplaytime clear stale avplayBufferingStartedAt", () => {
  let listener = null;
  let prepareOk = null;
  const fakeAvPlay = {
    state: "IDLE",
    open() {},
    setListener(l) {
      listener = l;
    },
    setDisplayRect() {},
    setDisplayMethod() {},
    getState() {
      return this.state;
    },
    getCurrentTime: () => 0,
    getDuration: () => 7_200_000,
    prepareAsync(ok) {
      prepareOk = ok;
    },
    stop() {},
    close() {},
    setSilentSubtitle() {}
  };

  const bufferingNotices = [];
  const controller = Object.create(PlayerController);
  Object.assign(controller, {
    video: {},
    playbackEngine: "tizen-avplay",
    playbackSessionActive: true,
    playRequestToken: 1,
    currentPlaybackUrl: "http://example.test/remux.mkv",
    startupAudioGateActive: true,
    isPlaying: false,
    canUseAvPlay: () => true,
    isPlaybackRequestActive: () => true,
    getAvPlay: () => fakeAvPlay,
    getPlatformAvplayEngineName: () => "tizen-avplay",
    configureAvPlayForSource() {},
    configureAvPlayBuffering() {},
    setAvPlayDisplayRect() {},
    reapplyTizenAvPlayDisplayRect() {},
    refreshAvPlayTimeline() {},
    syncAvPlayTrackInfo() {},
    retryPendingAvPlayStartupAudioTrackSelection() {},
    applyAvPlayExternalSubtitleDelay() {},
    emitVideoEvent() {},
    notifyVetroAudioBridgeBuffering(val) {
      bufferingNotices.push(Boolean(val));
    }
  });

  assert.equal(controller.playWithAvPlay("http://example.test/remux.mkv", {}, null, 1), true);
  assert.ok(listener && prepareOk);

  // Firmware fires onbufferingstart during prepareAsync, then calls onPrepared without onbufferingcomplete.
  listener.onbufferingstart();
  assert.ok(controller.avplayBufferingStartedAt > 0);
  fakeAvPlay.state = "READY";
  prepareOk();
  assert.equal(
    controller.avplayBufferingStartedAt,
    0,
    "onPrepared must clear pre-prepare buffering timestamp"
  );
  assert.equal(controller.avplayReady, true);

  // Mid-playback onbufferingstart whose onbufferingcomplete is dropped must clear once frames advance.
  controller.isPlaying = true;
  controller.avplayCurrentTimeMs = 10_000;
  listener.onbufferingstart();
  assert.ok(controller.avplayBufferingStartedAt > 0);
  assert.equal(controller.avplayReady, false);

  listener.oncurrentplaytime(10_500);
  assert.equal(
    controller.avplayBufferingStartedAt,
    0,
    "advancing playback frames must clear stale buffering flag"
  );
  assert.equal(controller.avplayReady, true);
  assert.equal(
    bufferingNotices.at(-1),
    false,
    "advancing frames must notify bridge that buffering ended"
  );

  controller.teardownAvPlay();
});

function withFakeTimers(fn) {
  let now = 2_000_000;
  let nextId = 1;
  let timers = [];
  const origDateNow = Date.now;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;

  Date.now = () => now;
  globalThis.setTimeout = (callback, delay) => {
    const id = nextId++;
    timers.push({ id, at: now + Math.max(0, Number(delay || 0)), callback });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers = timers.filter((entry) => entry.id !== id);
  };

  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = timers[0];
      if (!next || next.at > end) {
        break;
      }
      timers.shift();
      now = next.at;
      next.callback();
    }
    now = end;
  };

  try {
    return fn({ advance, getNow: () => now });
  } finally {
    Date.now = origDateNow;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
}

function withWatchdogHarness(fn) {
  return withFakeTimers(({ advance, getNow }) => {
    const origIsTizen = Environment.isTizen;
    const origIsWebOS = Environment.isWebOS;
    const origWarn = console.warn;
    const savedController = {
      isUsingAvPlay: PlayerController.isUsingAvPlay,
      getCurrentTimeSeconds: PlayerController.getCurrentTimeSeconds,
      getPlaybackReadyState: PlayerController.getPlaybackReadyState,
      isPlaybackEnded: PlayerController.isPlaybackEnded,
      getAvPlayState: PlayerController.getAvPlayState,
      seekToSeconds: PlayerController.seekToSeconds,
      setStartupAudioGate: PlayerController.setStartupAudioGate,
      isVetroAudioBridgePreparing: PlayerController.isVetroAudioBridgePreparing,
      isVetroAudioBridgeBuffering: PlayerController.isVetroAudioBridgeBuffering,
      isTizenDtsAudioPreparing: PlayerController.isTizenDtsAudioPreparing,
      isTizenDtsAudioBuffering: PlayerController.isTizenDtsAudioBuffering,
      startupAudioGateActive: PlayerController.startupAudioGateActive,
      avplaySeekInFlight: PlayerController.avplaySeekInFlight,
      avplaySeekSettledAt: PlayerController.avplaySeekSettledAt,
      avplayLastSeekOutcome: PlayerController.avplayLastSeekOutcome,
      avplayBufferingStartedAt: PlayerController.avplayBufferingStartedAt,
      avplayQueuedSeek: PlayerController.avplayQueuedSeek,
      video: PlayerController.video
    };

    const state = {
      currentSeconds: 900,
      readyState: 4,
      vetroPreparing: false,
      vetroBuffering: false,
      dtsPreparing: false,
      dtsBuffering: false,
      seekCalls: [],
      warnings: []
    };

    try {
      Environment.isTizen = () => true;
      Environment.isWebOS = () => false;
      console.warn = (...args) => state.warnings.push(String(args[0]));
      Object.assign(PlayerController, {
        isUsingAvPlay: () => true,
        getCurrentTimeSeconds: () => state.currentSeconds,
        getPlaybackReadyState: () => state.readyState,
        isPlaybackEnded: () => false,
        getAvPlayState: () => "PLAYING",
        seekToSeconds: (seconds) => {
          state.seekCalls.push(seconds);
          return true;
        },
        setStartupAudioGate: (active) => {
          PlayerController.startupAudioGateActive = Boolean(active);
        },
        isVetroAudioBridgePreparing: () => state.vetroPreparing,
        isVetroAudioBridgeBuffering: () => state.vetroBuffering,
        isTizenDtsAudioPreparing: () => state.dtsPreparing,
        isTizenDtsAudioBuffering: () => state.dtsBuffering,
        startupAudioGateActive: false,
        avplaySeekInFlight: false,
        avplaySeekSettledAt: getNow(),
        avplayLastSeekOutcome: { success: true, targetMs: 900_000 },
        avplayBufferingStartedAt: 0,
        avplayQueuedSeek: null,
        video: null
      });

      const createWatchdogScreen = (overrides = {}) => {
        const screen = Object.assign(
          {
            seekLoading: true,
            seekLoadingBaselineSeconds: 0,
            seekLoadingTargetSeconds: 900,
            seekLoadingSettled: true,
            seekLoadingProgressSeconds: null,
            seekLoadingProgressAt: 0,
            seekLoadingStartedAt: getNow(),
            pendingPlaybackRestore: null,
            startupAudioGateActive: false,
            hasPresentedPlaybackFrame: true,
            loadingVisible: false,
            paused: false,
            seekPreviewSeconds: null,
            isStartupLoadingVisible: () => false,
            getPlaybackControlPaused: () => screen.paused,
            updateLoadingVisibility: () => {},
            clearBufferingSpinnerTimer: () => {}
          },
          createPlayerScreenMethods30(),
          overrides
        );
        screen.startSeekLoadingWatchdog();
        return screen;
      };

      return fn({ advance, getNow, state, createWatchdogScreen });
    } finally {
      console.warn = origWarn;
      Environment.isTizen = origIsTizen;
      Environment.isWebOS = origIsWebOS;
      Object.assign(PlayerController, savedController);
    }
  });
}

test("seek watchdog does not count startup audio gate or audio bridge/DTS prepare time as a post-seek stall", () => {
  withWatchdogHarness(({ advance, state, createWatchdogScreen }) => {
    // 1. Startup audio gate held for 16 s on a 4K DTS/TrueHD resume seek.
    const screen = createWatchdogScreen({ startupAudioGateActive: true });
    PlayerController.startupAudioGateActive = true;

    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry seek while startupAudioGateActive is true"
    );
    assert.equal(screen.seekLoading, true);

    // Release gate at 16 s -> post-gate stall clock starts from 0 (must not retry at +8 s).
    screen.releaseStartupAudioGate();
    advance(8_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "gated time must not count toward the 12 s post-seek retry budget"
    );

    // After 12 s of genuine post-release stall, retries once; gives up at 40 s post-release.
    advance(4_000);
    assert.deepEqual(state.seekCalls, [900], "genuine post-gate stall retries once after 12 s");
    advance(28_000);
    assert.equal(state.seekCalls.length, 1, "watchdog retries at most once");
    assert.equal(screen.seekLoading, false, "watchdog still gives up after 40 s post-release");

    // 2. vetroAudioBridge preparing suppresses retries and rebases stall clock.
    state.seekCalls.length = 0;
    state.vetroPreparing = true;
    const bridgeScreen = createWatchdogScreen();
    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry seek while vetroAudioBridge is preparing"
    );
    state.vetroPreparing = false;
    advance(4_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not immediately retry right after vetroAudioBridge finishes preparing"
    );
    bridgeScreen.stopSeekLoadingWatchdog();

    // 3. Tizen DTS audio transcoder preparing suppresses retries.
    state.seekCalls.length = 0;
    state.dtsPreparing = true;
    const dtsScreen = createWatchdogScreen();
    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry seek while Tizen DTS audio transcoder is preparing"
    );
    dtsScreen.stopSeekLoadingWatchdog();
  });
});

test("seek watchdog suppresses destructive retry during active 4K Remux buffering or startup overlay", () => {
  withWatchdogHarness(({ advance, getNow, state, createWatchdogScreen }) => {
    // 1. AVPlay actively buffering (!frameReady) for 15 s -> no retry; finishes cleanly when frames advance.
    state.readyState = 1;
    const bufferingScreen = createWatchdogScreen();
    advance(15_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not issue retry seek while AVPlay frameReady is false"
    );
    assert.equal(bufferingScreen.seekLoading, true);

    // Buffering completes at 15 s; next 16 s tick must NOT fire an immediate retry before frames tick.
    state.readyState = 4;
    advance(1_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not fire retry immediately after buffering completes"
    );
    state.currentSeconds = 904;
    advance(4_000);
    assert.equal(bufferingScreen.seekLoading, false, "advancing frames clear seekLoading cleanly");
    assert.equal(state.seekCalls.length, 0);

    // 2. AVPlay stuck buffering (avplayBufferingStartedAt > 0) for 40 s -> 0 retries, still gives up at 40 s.
    state.seekCalls.length = 0;
    state.readyState = 4;
    state.currentSeconds = 900;
    PlayerController.avplayBufferingStartedAt = getNow();
    const stuckBufferingScreen = createWatchdogScreen();
    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry seek while avplayBufferingStartedAt > 0"
    );
    advance(24_000);
    assert.equal(state.seekCalls.length, 0, "must never issue a destructive retry while buffering");
    assert.equal(
      stuckBufferingScreen.seekLoading,
      false,
      "stuck buffering seek still gives up at 40 s so controls return"
    );
    PlayerController.avplayBufferingStartedAt = 0;

    // 3. Startup loading overlay visible suppresses retry (even if paused during startup).
    state.seekCalls.length = 0;
    const startupOverlayScreen = createWatchdogScreen({
      hasPresentedPlaybackFrame: false,
      loadingVisible: true,
      paused: true,
      isStartupLoadingVisible: () => true
    });
    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry seek while startup loading overlay is visible"
    );
    assert.equal(
      startupOverlayScreen.seekLoading,
      true,
      "must not prematurely clear paused startup seek while startup loading overlay is visible"
    );
    startupOverlayScreen.stopSeekLoadingWatchdog();
  });
});

test("seek watchdog suppresses stale retry during active scrub preview or queued seek, while keeping genuine stall retry", () => {
  withWatchdogHarness(({ advance, state, createWatchdogScreen }) => {
    // 1. User has an active scrub preview at the 12 s mark -> stale retry must not clobber target.
    const scrubScreen = createWatchdogScreen();
    advance(8_000);
    scrubScreen.seekPreviewSeconds = 1200;
    advance(8_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry stale target while user is actively scrubbing"
    );
    // User cancels scrub preview -> retry budget restarts rather than firing immediately on next tick.
    scrubScreen.seekPreviewSeconds = null;
    advance(8_000);
    assert.equal(state.seekCalls.length, 0);
    advance(4_000);
    assert.deepEqual(
      state.seekCalls,
      [900],
      "after preview cancellation, genuine 12 s stall retries once"
    );
    scrubScreen.stopSeekLoadingWatchdog();

    // 2. Controller has a queued seek -> stale retry must not clobber avplayQueuedSeek.
    state.seekCalls.length = 0;
    PlayerController.avplayQueuedSeek = { targetMs: 1_500_000, emitEvents: true };
    const queuedScreen = createWatchdogScreen();
    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry stale target while avplayQueuedSeek is pending"
    );
    queuedScreen.stopSeekLoadingWatchdog();
    PlayerController.avplayQueuedSeek = null;

    // 3. Genuine settled post-seek stall (released, frameReady, no scrub/queued seek) still retries at 12 s and gives up at 40 s.
    state.seekCalls.length = 0;
    state.warnings.length = 0;
    const stalledScreen = createWatchdogScreen();
    advance(12_000);
    assert.deepEqual(
      state.seekCalls,
      [900],
      "genuine settled post-seek stall must still retry once at 12 s"
    );
    assert.equal(stalledScreen.seekLoading, true);
    advance(28_000);
    assert.equal(state.seekCalls.length, 1);
    assert.equal(stalledScreen.seekLoading, false, "genuine stall still gives up at 40 s");
    assert.ok(state.warnings.some((line) => line.startsWith("Tizen AVPlay seek did not resume")));
  });
});

test("seek watchdog rebases retry budget after slow inFlight/unsettled seek, blocks false buffering advance, and respects audio bridge/DTS buffering", () => {
  withWatchdogHarness(({ advance, getNow, state, createWatchdogScreen }) => {
    // 1. Slow 11.5 s in-flight native seek on 4K Remux settles at 11.5 s -> must NOT fire a retry at 12 s (500 ms post-settle).
    PlayerController.avplaySeekInFlight = true;
    PlayerController.avplaySeekSettledAt = 0;
    state.currentSeconds = 900;
    const slowSeekScreen = createWatchdogScreen({ seekLoadingSettled: false });
    advance(11_500);
    assert.equal(state.seekCalls.length, 0);

    PlayerController.avplaySeekInFlight = false;
    PlayerController.avplaySeekSettledAt = getNow();
    slowSeekScreen.seekLoadingSettled = true;
    advance(500); // t = 12 s (only 500 ms after settle)
    assert.equal(
      state.seekCalls.length,
      0,
      "slow in-flight seek time must not trigger an immediate retry 500 ms after settle"
    );
    assert.equal(slowSeekScreen.seekLoading, true);

    // Frames advance on next check -> clears cleanly with 0 retries.
    state.currentSeconds = 904;
    advance(4_000);
    assert.equal(slowSeekScreen.seekLoading, false);
    assert.equal(state.seekCalls.length, 0);

    // 2. Unsettled deferred seek (IDLE -> READY) settling at 11.5 s must NOT immediately retry at 12 s
    //    or mistake the 0 -> 900 seek jump during buffering for playback progress.
    state.seekCalls.length = 0;
    state.readyState = 1;
    state.currentSeconds = 0;
    PlayerController.avplaySeekSettledAt = 0;
    const deferredScreen = createWatchdogScreen({ seekLoadingSettled: false });
    advance(4_000); // records buffering/unsettled tick while currentSeconds === 0
    assert.equal(deferredScreen.seekLoading, true);

    // Deferred seek jumps 0 -> 900 and settles while AVPlay is still buffering (!frameReady, avplayBufferingStartedAt > 0).
    state.currentSeconds = 900;
    PlayerController.avplaySeekSettledAt = getNow();
    PlayerController.avplayBufferingStartedAt = getNow();
    deferredScreen.seekLoadingSettled = true;
    advance(4_000); // t = 8 s
    assert.equal(
      deferredScreen.seekLoading,
      true,
      "seek jump while still buffering must not clear seekLoading as playback advance"
    );

    // Buffering finishes at t = 11.5 s; at t = 12 s (500 ms post-buffering), no false clear and no immediate retry.
    advance(3_500);
    state.readyState = 4;
    PlayerController.avplayBufferingStartedAt = 0;
    advance(500); // t = 12 s
    assert.equal(
      deferredScreen.seekLoading,
      true,
      "first post-buffering tick must establish fresh baseline instead of clearing on pre-buffering jump"
    );
    assert.equal(state.seekCalls.length, 0);
    deferredScreen.stopSeekLoadingWatchdog();

    // 3. Keyframe drift during mid-playback buffering (199.5 -> 200.0 while !frameReady) must not clear seekLoading.
    state.seekCalls.length = 0;
    state.readyState = 1;
    state.currentSeconds = 199.5;
    PlayerController.avplayBufferingStartedAt = getNow();
    PlayerController.avplaySeekSettledAt = getNow();
    const driftScreen = createWatchdogScreen({ seekLoadingTargetSeconds: 200 });
    advance(4_000);
    state.currentSeconds = 200.0; // +0.5 s keyframe snap while still buffering
    advance(4_000);
    assert.equal(
      driftScreen.seekLoading,
      true,
      "keyframe drift during active buffering must not prematurely clear seekLoading"
    );
    driftScreen.stopSeekLoadingWatchdog();
    PlayerController.avplayBufferingStartedAt = 0;

    // 4. vetroAudioBridge buffering (switchingTrack / reload) suppresses paused clear and 12 s retry, keeps 40 s give-up.
    state.seekCalls.length = 0;
    state.readyState = 4;
    state.currentSeconds = 900;
    state.vetroBuffering = true;
    const bridgeBufferingScreen = createWatchdogScreen({ paused: true });
    advance(16_000);
    assert.equal(state.seekCalls.length, 0, "must not retry while vetroAudioBridge is buffering");
    assert.equal(
      bridgeBufferingScreen.seekLoading,
      true,
      "must not clear paused seekLoading while vetroAudioBridge is switching track or reloading"
    );
    bridgeBufferingScreen.paused = false;
    advance(24_000);
    assert.equal(state.seekCalls.length, 0);
    assert.equal(
      bridgeBufferingScreen.seekLoading,
      false,
      "stuck vetroAudioBridge buffering still gives up at 40 s"
    );
    state.vetroBuffering = false;

    // 5. Tizen DTS audio transcoder buffering (seekPreparing / awaitClockFromMs) suppresses 12 s retry.
    state.seekCalls.length = 0;
    state.dtsBuffering = true;
    const dtsBufferingScreen = createWatchdogScreen();
    advance(16_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not retry while Tizen DTS audio transcoder is buffering"
    );
    state.dtsBuffering = false;
    advance(8_000);
    assert.equal(
      state.seekCalls.length,
      0,
      "must not immediately retry right after DTS buffering clears"
    );
    advance(4_000);
    assert.deepEqual(
      state.seekCalls,
      [900],
      "genuine 12 s stall after DTS buffering clears still retries once"
    );
    dtsBufferingScreen.stopSeekLoadingWatchdog();
  });
});

test("seekAvPlayTo flushes notifyVetroAudioBridgeSeekStart before calling avplay.seekTo and aborts if superseded", async () => {
  const order = [];
  let resolveSeekStart = null;
  const avplay = {
    getState: () => "PLAYING",
    getCurrentTime: () => 60_000,
    seekTo: (ms, onSuccess) => {
      order.push(`nativeSeekTo:${ms}`);
      onSuccess?.();
    }
  };
  const { controller } = createControllerHarness(avplay);
  controller.notifyVetroAudioBridgeSeekStart = (targetMs) => {
    order.push(`seekStart:${targetMs}`);
    return new Promise((resolve) => {
      resolveSeekStart = () => {
        order.push(`seekStartDone:${targetMs}`);
        resolve();
      };
    });
  };

  // 1. Seek waits for seekStartPromise before calling native avplay.seekTo
  assert.equal(controller.seekAvPlayTo(120_000), true);
  assert.deepEqual(order, ["seekStart:120000"], "native seekTo must wait for seek-start flush");
  resolveSeekStart();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    order,
    ["seekStart:120000", "seekStartDone:120000", "nativeSeekTo:120000"],
    "native seekTo executes immediately after seek-start resolves"
  );

  // 2. If superseded (token changes) before seekStartPromise resolves, stale native seekTo is skipped
  order.length = 0;
  assert.equal(controller.seekAvPlayTo(180_000), true);
  controller.avplaySeekRequestToken += 1;
  resolveSeekStart();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    order,
    ["seekStart:180000", "seekStartDone:180000"],
    "superseded seek must skip stale native avplay.seekTo"
  );
});
