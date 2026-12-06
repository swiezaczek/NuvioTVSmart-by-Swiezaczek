import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key)
};

globalThis.__NUVIO_PLATFORM__ = "tizen";
globalThis.__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true;
globalThis.Worker = class Worker {};

const { PlayerSettingsStore } = await import("../../data/local/playerSettingsStore.js");
const { Platform } = await import("../index.js");
const {
  __resetVetroAudioBridgeForTests,
  checkVetroAudioBridgeHealth,
  getCachedVetroAudioBridgeAvailability,
  isVetroAudioBridgeEnabledAndConfigured,
  isVetroLosslessBridgeTrack,
  pickVetroStartupAudioTrack,
  resetVetroAudioBridgeCircuitBreaker,
  seekStartVetroAudioSession
} = await import("./vetroAudioBridge.js");
const { PlayerController } = await import("../../core/player/playerController.js");
const { createPlayerScreenMethods40 } =
  await import("../../ui/screens/player/playerScreenMethods-40-wait-for-initial-embedded-track-bootstrap.js");
const { createPlayerScreenMethods61 } =
  await import("../../ui/screens/player/playerScreenMethods-61-apply-audio-track.js");
const { withTizenConvertibleAudioEntries, applyTizenConvertibleAudioTrack } =
  await import("../../ui/screens/player/tizenDtsAudioEntries.js");
const { renderPlaybackAudioBody } =
  await import("../../ui/screens/settings/settingsScreenPlaybackMarkup-02-audio.js");
const { registerPlaybackActionsPart01 } =
  await import("../../ui/screens/settings/settingsScreenPlaybackActions-01.js");

Platform.isTizen = () => true;
Platform.isWebOS = () => false;

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    }
  };
}

function createFakeVideo() {
  const listeners = new Map();
  return {
    paused: false,
    currentTime: 0,
    duration: 3600,
    readyState: 4,
    playbackRate: 1,
    pause() {
      this.paused = true;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    load() {},
    removeAttribute() {},
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event?.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      return true;
    }
  };
}

function resetAll() {
  storage.clear();
  delete globalThis.__NUVIO_ENV__;
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.webapis = {};
  __resetVetroAudioBridgeForTests();
  PlayerController.stopVetroAudioBridge({ resetFailures: true });
  PlayerController.stopTizenDtsAudioTranscode?.({ resetFailures: true });
  PlayerController.stopAvPlayTickTimer?.();
  PlayerController.stopProgressSaving?.();
  PlayerController.clearAvPlayPreparedPoll?.();
  PlayerController.clearAvPlaySeekTimeout?.();
  PlayerController.vetroAudioBridgeAvPlayAudioDisabled = false;
  PlayerController.vetroAudioBridgeDisabledForNextAvPlay = false;
  PlayerController.vetroAudioBridgeStartupPrecheck = null;
  PlayerController.vetroAudioBridgeProbedTracks = null;
  PlayerController.vetroAudioBridgeReloadCancel = null;
  PlayerController.vetroAudioBridgeSuspendedState = null;
  PlayerController.vetroAudioBridgePendingStop = null;
  PlayerController.vetroAudioBridgeGainDb = 0;
  PlayerController.avplayActive = false;
  PlayerController.avplayReady = false;
  PlayerController.avplayEnded = false;
  PlayerController.avplaySeekInFlight = false;
  PlayerController.avplayCurrentTimeMs = 0;
  PlayerController.avplayDurationMs = 0;
  PlayerController.avplayDeferredSeekMs = 0;
  PlayerController.avplayAudioTracks = [];
  PlayerController.avplaySubtitleTracks = [];
  PlayerController.pendingAvPlayAudioTrackIndex = -1;
  PlayerController.selectedAvPlayAudioTrackIndex = -1;
  PlayerController.desiredAvPlayAudioTrackIndex = -1;
  PlayerController.desiredAvPlayAudioTrackUntil = 0;
  PlayerController.playbackEngine = "none";
  PlayerController.isPlaying = false;
  PlayerController.desiredPlaybackRate = 1;
  PlayerController.currentPlaybackUrl = "";
  PlayerController.currentPlaybackHeaders = {};
  PlayerController.currentPlaybackMediaSourceType = null;
  PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
}

test("isVetroLosslessBridgeTrack classifies DTS, TrueHD, MLP, and >48kHz FLAC/PCM accurately", () => {
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_DTS" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "dts-hd ma" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "DTS:X" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "dca" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_TRUEHD" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "true-hd" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "mlp" }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_FLAC", sampleRate: 96000 }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "flac", sampleRate: 192000 }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "pcm_s24le", sampleRate: 88200 }), true);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_PCM/INT/LIT", sampleRate: 96000 }), true);
  assert.equal(isVetroLosslessBridgeTrack({ bridgeEligible: true, codec: "ac3" }), true);

  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_FLAC", sampleRate: 48000 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_FLAC", sampleRate: 44100 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "pcm_s16le", sampleRate: 48000 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_AC3", sampleRate: 48000 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_EAC3", sampleRate: 48000 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_AAC", sampleRate: 96000 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ codec: "A_OPUS", sampleRate: 48000 }), false);
  assert.equal(isVetroLosslessBridgeTrack({ bridgeEligible: false, codec: "A_DTS" }), false);
  assert.equal(isVetroLosslessBridgeTrack(null), false);
});

test("discovery falls back from 127.0.0.1 to TV LAN IP via webapis.network.getIp(), respects settings & circuit breaker", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.webapis = {
      network: { getIp: () => "198.51.100.42" },
      avplay: {}
    };
    const seenUrls = [];
    globalThis.fetch = async (url) => {
      seenUrls.push(String(url));
      if (String(url).startsWith("http://127.0.0.1:8103")) {
        throw new TypeError("ERR_ADDRESS_UNREACHABLE");
      }
      return jsonResponse(200, {
        ok: true,
        enabled: true,
        version: "0.1.0",
        platformSupported: true,
        config: { outputMode: "auto-mch" }
      });
    };

    const health = await checkVetroAudioBridgeHealth();
    assert.equal(health.available, true);
    assert.equal(health.baseUrl, "http://198.51.100.42:8103");
    assert.equal(getCachedVetroAudioBridgeAvailability(), true);
    assert.deepEqual(seenUrls, [
      "http://127.0.0.1:8103/health",
      "http://198.51.100.42:8103/health"
    ]);

    // Settings toggle off skips all network calls
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: false }, { silentSync: true });
    assert.equal(isVetroAudioBridgeEnabledAndConfigured(), false);
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);
    const disabledHealth = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(disabledHealth.available, false);
    assert.equal(seenUrls.length, 2, "must not make network calls when disabled");

    // Re-enable and simulate all endpoints unreachable -> trips circuit breaker
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
    resetVetroAudioBridgeCircuitBreaker();
    let failCount = 0;
    globalThis.fetch = async () => {
      failCount += 1;
      throw new TypeError("connection refused");
    };
    const h1 = await checkVetroAudioBridgeHealth();
    assert.equal(h1.available, false);
    const callsAfterTrip = failCount;
    assert.equal(callsAfterTrip, 2);

    // Circuit open: subsequent health check makes zero requests
    const h2 = await checkVetroAudioBridgeHealth();
    assert.equal(h2.available, false);
    assert.equal(failCount, callsAfterTrip);

    // Resetting circuit breaker allows fresh retry
    resetVetroAudioBridgeCircuitBreaker();
    globalThis.fetch = async () =>
      jsonResponse(200, { ok: true, enabled: true, version: "0.1.0", platformSupported: true });
    const h3 = await checkVetroAudioBridgeHealth();
    assert.equal(h3.available, true);
  } finally {
    globalThis.fetch = originalFetch;
    resetAll();
  }
});

test("zero-reload startup calls AVPlay.disableAudioStream() BEFORE prepareAsync() and guards selectPendingAvPlayAudioTrackBeforeStart", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    const avplayCalls = [];
    let avplayState = "NONE";
    const fakeAvPlay = {
      open(u) {
        avplayCalls.push(`open:${u}`);
        avplayState = "IDLE";
      },
      close() {
        avplayCalls.push("close");
        avplayState = "NONE";
      },
      stop() {
        avplayCalls.push("stop");
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => 12_000,
      getDuration: () => 7_200_000,
      getTotalTrackInfo: () => [
        { type: "AUDIO", index: 1, extra_info: JSON.stringify({ language: "en", codec: "ac3" }) }
      ],
      getCurrentStreamInfo: () => [{ type: "AUDIO", index: 1 }],
      disableAudioStream() {
        avplayCalls.push("disableAudioStream");
      },
      enableAudioStream() {
        avplayCalls.push("enableAudioStream");
      },
      setSelectTrack(type, idx) {
        avplayCalls.push(`setSelectTrack:${type}:${idx}`);
      },
      play() {
        avplayCalls.push("play");
        avplayState = "PLAYING";
      },
      pause() {
        avplayCalls.push("pause");
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayCalls.push("prepareAsync");
        avplayState = "READY";
        onPrepared?.();
      }
    };

    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.currentPlaybackUrl = "https://cdn.example/movie.mkv";
    PlayerController.playRequestToken = 10;

    const apiCalls = [];
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body });
      if (path === "/health") {
        return jsonResponse(200, {
          ok: true,
          enabled: true,
          version: "0.1.0",
          platformSupported: true
        });
      }
      if (path === "/session/open") {
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-startup-1",
          track: {
            streamIndex: 1,
            audioOrdinal: 0,
            codecFamily: "dts",
            channels: 8,
            sampleRate: 48000
          },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 8, mode: "auto-mch" }
        });
      }
      return jsonResponse(200, { ok: true, sessionId: "sess-startup-1" });
    };

    const pre = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/movie.mkv",
      requestHeaders: {},
      sourceType: "video/x-matroska",
      playToken: 10,
      requestedUrl: "https://cdn.example/movie.mkv",
      startupHint: {
        tracks: [
          { embeddedTrackIndex: 0, codec: "A_DTS", language: "en", channels: 8, sampleRate: 48000 },
          { embeddedTrackIndex: 1, codec: "A_AC3", language: "en", channels: 2, sampleRate: 48000 }
        ],
        preferredLanguages: ["en"]
      }
    });

    assert.equal(pre.useBridge, true);
    assert.equal(pre.picked.embeddedIndex, 0);
    assert.equal(PlayerController.vetroAudioBridgeDisabledForNextAvPlay, true);

    // Queue a pending AVPlay audio track to verify selectPendingAvPlayAudioTrackBeforeStart is guarded!
    PlayerController.pendingAvPlayAudioTrackIndex = 1;
    PlayerController.startupAudioGateActive = false;

    const started = PlayerController.playWithAvPlay(
      "https://cdn.example/movie.mkv",
      {},
      "video/x-matroska",
      10
    );
    assert.equal(started, true);
    PlayerController.startPreparedStartupVetroAudioBridge();

    // Wait for async /session/open and /session/play to flush
    await new Promise((r) => setTimeout(r, 40));

    const disableIdx = avplayCalls.indexOf("disableAudioStream");
    const prepareIdx = avplayCalls.indexOf("prepareAsync");
    assert.ok(disableIdx >= 0, "disableAudioStream must be called");
    assert.ok(prepareIdx >= 0, "prepareAsync must be called");
    assert.ok(disableIdx < prepareIdx, "disableAudioStream MUST be called BEFORE prepareAsync");
    assert.equal(
      avplayCalls.includes("enableAudioStream"),
      false,
      "selectPendingAvPlayAudioTrackBeforeStart MUST NEVER call enableAudioStream while bridge owns audio"
    );
    assert.equal(
      avplayCalls.some((c) => c.startsWith("setSelectTrack:AUDIO")),
      false,
      "AVPlay setSelectTrack(AUDIO) must not run while AVPlay audio is disabled for bridge"
    );
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, true);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), true);

    // Explicitly invoke guarded helpers while bridge is active
    avplayState = "READY";
    assert.equal(PlayerController.selectPendingAvPlayAudioTrackBeforeStart(fakeAvPlay), false);
    assert.equal(avplayCalls.includes("enableAudioStream"), false);
    avplayState = "PLAYING";
    assert.equal(PlayerController.applyPendingAvPlayAudioTrackSelection(), false);
    assert.equal(PlayerController.retryPendingAvPlayStartupAudioTrackSelection(), false);

    // Verify /session/open and /session/play fired cleanly with ZERO double AVPlay open!
    assert.equal(
      avplayCalls.filter((c) => c.startsWith("open:")).length,
      1,
      "zero double video reload"
    );
    assert.ok(apiCalls.some((c) => c.path === "/session/open" && c.body.audioOrdinal === 0));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/play" && c.body.sessionId === "sess-startup-1")
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("startup skips bridge when preferred language matches a native AC-3 track, and probes via Shard /probe when MKV tracks are missing", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    globalThis.webapis = { avplay: { open() {}, disableAudioStream() {} } };
    PlayerController.video = createFakeVideo();
    PlayerController.playRequestToken = 20;
    PlayerController.currentPlaybackUrl = "https://cdn.example/dual.mkv";

    const paths = [];
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/health") {
        return jsonResponse(200, {
          ok: true,
          enabled: true,
          version: "0.1.0",
          platformSupported: true
        });
      }
      if (path === "/probe") {
        return jsonResponse(200, {
          ok: true,
          tracks: [
            {
              streamIndex: 1,
              audioOrdinal: 0,
              codecFamily: "truehd",
              language: "eng",
              bridgeEligible: true
            },
            {
              streamIndex: 2,
              audioOrdinal: 1,
              codecFamily: "ac3",
              language: "pol",
              bridgeEligible: false
            }
          ]
        });
      }
      return jsonResponse(200, { ok: true });
    };

    // Preferred language Polish -> selects AC-3 native track, zero bridge activation
    const nativeRes = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/dual.mkv",
      playToken: 20,
      requestedUrl: "https://cdn.example/dual.mkv",
      startupHint: {
        tracks: [
          { embeddedTrackIndex: 0, codec: "A_TRUEHD", language: "en" },
          { embeddedTrackIndex: 1, codec: "A_AC3", language: "pl" }
        ],
        preferredLanguages: ["pl"]
      }
    });
    assert.equal(nativeRes.useBridge, false);
    assert.equal(PlayerController.vetroAudioBridgeDisabledForNextAvPlay, false);
    assert.equal(paths.includes("/probe"), false, "no /probe needed when MKV tracks were provided");

    // Empty MKV tracks + MKV URL -> falls back to Shard /probe and selects TrueHD track 0
    const probedRes = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/dual.mkv",
      playToken: 20,
      requestedUrl: "https://cdn.example/dual.mkv",
      startupHint: {
        tracks: [],
        preferredLanguages: ["en"],
        shouldProbeWithBridge: true
      }
    });
    assert.equal(probedRes.useBridge, true);
    assert.equal(probedRes.picked.embeddedIndex, 0);
    assert.equal(probedRes.picked.streamIndex, 1);
    assert.equal(paths.includes("/probe"), true);
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("track switching: Lossless <-> Lossless in-place (no reload), Native <-> Lossless reload, and transparent fallback on open failure", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayOpenCount = 0;
    const avplayDisableFlags = [];
    let avplayState = "PLAYING";
    const fakeAvPlay = {
      open() {
        avplayOpenCount += 1;
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => 45_000,
      getDuration: () => 3_600_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {
        avplayDisableFlags.push(true);
      },
      enableAudioStream() {},
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };

    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.isPlaying = true;
    PlayerController.avplayCurrentTimeMs = 45_000;
    PlayerController.currentPlaybackUrl = "https://cdn.example/remux.mkv";
    PlayerController.playRequestToken = 30;

    const apiCalls = [];
    let failNextOpen = false;
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body });
      if (path === "/session/open") {
        if (failNextOpen) return jsonResponse(502, { ok: false, error: "daemon error" });
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-switch-1",
          track: { streamIndex: 1, audioOrdinal: body.audioOrdinal, codecFamily: "dts" },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 8, mode: "auto-mch" }
        });
      }
      if (path === "/session/switch-track") {
        return jsonResponse(200, {
          ok: true,
          sessionId: body.sessionId,
          track: { streamIndex: 2, audioOrdinal: body.audioOrdinal, codecFamily: "truehd" },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 8, mode: "auto-mch" }
        });
      }
      return jsonResponse(200, { ok: true, alsaRestored: true });
    };

    // 1. Native -> Lossless (reloads AVPlay ONCE with disableAudioStream at 45000ms)
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_DTS" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: true
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(avplayOpenCount, 1, "Native -> Lossless reloads AVPlay once");
    assert.equal(avplayDisableFlags.length, 1, "reload disables AVPlay audio");
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, true);
    assert.equal(PlayerController.vetroAudioBridgeState?.sessionId, "sess-switch-1");
    assert.equal(PlayerController.vetroAudioBridgeState?.embeddedIndex, 0);
    const openCall = apiCalls.find((c) => c.path === "/session/open");
    assert.equal("streamIndex" in openCall.body, false, "null streamIndex must NOT serialize as 0");
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      1,
      "/session/play should fire once after reload"
    );

    // 2. Lossless -> Lossless (switches IN-PLACE without reloading AVPlay!)
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 1, codec: "A_TRUEHD" },
      embeddedIndex: 1,
      attempt: true,
      resumeAfterSwitch: true
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(avplayOpenCount, 1, "Lossless -> Lossless MUST NOT reload AVPlay");
    assert.ok(
      apiCalls.some((c) => c.path === "/session/switch-track" && c.body.audioOrdinal === 1),
      "calls /session/switch-track with new audioOrdinal"
    );
    assert.equal(PlayerController.vetroAudioBridgeState?.embeddedIndex, 1);

    // 3. Lossless -> Native (stops Shard session, reloads AVPlay WITH audio enabled, invokes selectNativeTrack)
    let nativeSelected = false;
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 2, codec: "A_AC3" },
      embeddedIndex: 2,
      attempt: false,
      resumeAfterSwitch: true,
      selectNativeTrack: () => {
        nativeSelected = true;
      }
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(avplayOpenCount, 2, "Lossless -> Native reloads AVPlay once");
    assert.equal(avplayDisableFlags.length, 1, "Lossless -> Native does NOT disable AVPlay audio");
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
    assert.equal(nativeSelected, true);
    assert.ok(
      apiCalls.some((c) => c.path === "/session/stop" && c.body.sessionId === "sess-switch-1")
    );

    // 4. Native -> Lossless failure falls back transparently WITHOUT reloading AVPlay
    failNextOpen = true;
    let fallbackInvoked = false;
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_DTS" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: true,
      selectFallback: () => {
        fallbackInvoked = true;
      }
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(avplayOpenCount, 2, "failed /session/open must not reload AVPlay");
    assert.equal(fallbackInvoked, true, "must invoke fallback callback on bridge open failure");
    assert.equal(PlayerController.hasVetroAudioBridgeFailed(0), true);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("enforces 1.0x playback rate, propagates audioAmplificationDb, pause/resume/seek, and cleans up ALSA on stop", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayState = "PLAYING";
    let avplayTimeMs = 10_000;
    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      getCurrentTime: () => avplayTimeMs,
      getDuration: () => 3_600_000,
      pause() {
        avplayState = "PAUSED";
      },
      play() {
        avplayState = "PLAYING";
      },
      stop() {
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      setSilentSubtitle() {},
      setListener() {},
      seekTo(targetMs, onSuccess) {
        avplayTimeMs = targetMs;
        onSuccess?.();
      }
    };
    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.playbackSessionActive = true;
    PlayerController.isPlaying = true;
    PlayerController.avplayCurrentTimeMs = 10_000;
    PlayerController.currentPlaybackUrl = "https://cdn.example/test.mkv";

    const apiCalls = [];
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body });
      return jsonResponse(200, { ok: true, sessionId: "sess-ctrl-1" });
    };

    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/test.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-ctrl-1",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      consecutiveSyncFailures: 0,
      lastRttMs: 0,
      lastPositionMs: 10_000
    };
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;

    // 1. Playback speed locked to 1.0x while bridge is active
    assert.deepEqual(PlayerController.getSupportedPlaybackRates(), [1]);
    assert.equal(await PlayerController.setPlaybackRate(1.5), false);
    assert.equal(await PlayerController.setPlaybackRate(1), true);

    // 2. audioAmplificationDb clamps 0..24 and syncs immediately
    assert.equal(PlayerController.setVetroAudioBridgeGainDb(6), 6);
    assert.equal(PlayerController.setVetroAudioBridgeGainDb(50), 24);
    assert.equal(PlayerController.setVetroAudioBridgeGainDb(-5), 0);
    await new Promise((r) => setTimeout(r, 20));
    const syncCalls = apiCalls.filter((c) => c.path === "/session/sync");
    assert.ok(
      syncCalls.some((c) => c.body.gainDb === 6),
      "6 dB gain sent to /session/sync"
    );
    assert.ok(
      syncCalls.some((c) => c.body.gainDb === 0),
      "0 dB bit-exact gain sent to /session/sync"
    );

    // 3. Pause & Resume propagate to Shard
    PlayerController.pause();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/pause" && c.body.sessionId === "sess-ctrl-1")
    );
    PlayerController.resume();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/play" && c.body.sessionId === "sess-ctrl-1")
    );

    // 4. Seek pauses immediately and calls /session/seek on settle
    PlayerController.seekAvPlayTo(90_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/seek" && c.body.positionMs === 90_000),
      "settled seek forwards actual position to /session/seek"
    );

    // 5. Stop cleans up Shard session and restores ALSA
    PlayerController.stop({ flushProgress: false });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.ok(
      apiCalls.some((c) => c.path === "/session/stop" && c.body.sessionId === "sess-ctrl-1")
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("Settings toggle playback:vetroLosslessAudio and Audio picker Vetro Lossless badge work end-to-end", async () => {
  resetAll();
  storage.clear();
  const originalFetch = globalThis.fetch;
  try {
    // 1. Settings markup & action toggle (defaults to opt-in false)
    assert.equal(PlayerSettingsStore.get().vetroLosslessAudioEnabled, false);
    const rows = [];
    const markupCtx = {
      renderToggleRow: (opts) => {
        rows.push(opts);
        return `<div data-key="${opts.focusKey}" data-checked="${opts.checked}"></div>`;
      },
      renderActionRow: () => ""
    };
    renderPlaybackAudioBody.call(markupCtx, { player: PlayerSettingsStore.get() });
    const losslessRow = rows.find((r) => r.focusKey === "playback:vetroLosslessAudio");
    assert.ok(
      losslessRow,
      "Settings -> Playback -> Audio renders playback:vetroLosslessAudio toggle"
    );
    assert.ok(losslessRow.title.includes("Legacy"), "Settings toggle title shows Legacy info");
    assert.ok(
      losslessRow.subtitle.includes("Legacy"),
      "Settings toggle subtitle shows Legacy info"
    );
    assert.equal(losslessRow.checked, false, "legacy :8103 toggle defaults to opt-in disabled");

    const settingsCtx = {
      actionMap: new Map(),
      toggleExpandedSection() {},
      openOptionDialog() {},
      openTextDialog() {},
      openMultiChoiceDialog() {}
    };
    registerPlaybackActionsPart01.call(settingsCtx, { player: PlayerSettingsStore.get() });
    const toggleAction = settingsCtx.actionMap.get("playback:vetroLosslessAudio");
    assert.equal(typeof toggleAction, "function");
    toggleAction();
    assert.equal(PlayerSettingsStore.get().vetroLosslessAudioEnabled, true);
    toggleAction();
    assert.equal(PlayerSettingsStore.get().vetroLosslessAudioEnabled, false);
    toggleAction();
    assert.equal(PlayerSettingsStore.get().vetroLosslessAudioEnabled, true);

    // 2. Audio track picker badge when Shard health is available
    globalThis.webapis = { avplay: { open() {}, disableAudioStream() {} } };
    globalThis.fetch = async () =>
      jsonResponse(200, { ok: true, enabled: true, version: "0.1.0", platformSupported: true });
    await checkVetroAudioBridgeHealth({ force: true });

    const embeddedAudioTracks = [
      {
        embeddedTrackIndex: 0,
        sourceTrackId: 2,
        label: "English",
        language: "en",
        codec: "A_DTS",
        channels: 8,
        sampleRate: 48000
      },
      {
        embeddedTrackIndex: 1,
        sourceTrackId: 3,
        label: "Hi-Res",
        language: "en",
        codec: "A_FLAC",
        channels: 6,
        sampleRate: 96000
      },
      {
        embeddedTrackIndex: 2,
        sourceTrackId: 4,
        label: "Commentary",
        language: "en",
        codec: "A_AC3",
        channels: 2,
        sampleRate: 48000
      }
    ];
    const avplayTracks = [
      { avplayTrackIndex: 1, codec: "flac", channels: "6", language: "en", sampleRate: 96000 },
      { avplayTrackIndex: 2, codec: "ac3", channels: "2", language: "en", sampleRate: 48000 }
    ];
    PlayerController.getAvPlayAudioTracks = () => avplayTracks;
    PlayerController.currentPlaybackUrl = "https://cdn.example/concert.mkv";

    const screen = {
      embeddedAudioTracks,
      ...createPlayerScreenMethods40(),
      ...createPlayerScreenMethods61(),
      audioDialogVisible: true,
      audioDialogIndex: 0,
      audioMixFocusIndex: 0,
      audioFocusedColumn: "tracks",
      audioAmplificationDb: 0,
      audioAmplificationAvailable: true,
      persistAudioAmplification: false,
      uiRefs: {
        audioDialog: {
          classList: { toggle() {} },
          innerHTML: ""
        }
      },
      getAudioDialogSupportNotice: () => "",
      renderAudioControlItem: () => "",
      scrollAudioDialogIntoView() {},
      isAudioEntryPending: () => false,
      getAudioEntries() {
        return entries;
      }
    };
    const avplayEntries = [
      {
        id: "audio-avplay-1",
        label: "Hi-Res",
        metadata: "FLAC · 5.1 · 96 kHz",
        selected: false,
        supported: true,
        avplayAudioTrackIndex: 1,
        track: avplayTracks[0]
      },
      {
        id: "audio-avplay-2",
        label: "Commentary",
        metadata: "AC-3 · 2.0 · 48 kHz",
        selected: true,
        supported: true,
        avplayAudioTrackIndex: 2,
        track: avplayTracks[1]
      }
    ];
    const entries = withTizenConvertibleAudioEntries(screen, avplayEntries);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].vetroLosslessBridge, true, "DTS-HD track uses Vetro Lossless");
    assert.equal(entries[1].vetroLosslessBridge, true, "96 kHz FLAC track uses Vetro Lossless");
    assert.equal(entries[2].vetroLosslessBridge, undefined, "AC-3 track stays native AVPlay");

    screen.renderAudioDialog();
    const html = screen.uiRefs.audioDialog.innerHTML;
    assert.ok(
      html.includes("Vetro Lossless (Legacy)"),
      "Audio dialog displays Vetro Lossless (Legacy) badge"
    );
    assert.equal(
      (html.match(/data-vetro-lossless="true"/g) || []).length,
      2,
      "only the 2 eligible tracks have the badge"
    );

    // 3. When disabled, badge disappears and DTS falls back to WASM->AC3
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: false }, { silentSync: true });
    const fallbackEntries = withTizenConvertibleAudioEntries(screen, avplayEntries);
    assert.equal(fallbackEntries[0].vetroLosslessBridge, false);
    assert.equal(
      fallbackEntries[0].canTryAudioConversion,
      true,
      "DTS transparently falls back to WASM->AC3"
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetAll();
  }
});

test("pickVetroStartupAudioTrack honors remembered preference, preferred languages, and default track", () => {
  const tracks = [
    { embeddedTrackIndex: 0, codec: "A_DTS", language: "eng", title: "Original" },
    { embeddedTrackIndex: 1, codec: "A_AC3", language: "pol", title: "Lektor" },
    { embeddedTrackIndex: 2, codec: "A_TRUEHD", language: "jpn", title: "Japanese" }
  ];
  assert.equal(pickVetroStartupAudioTrack(tracks, { preferredLanguages: ["pl"] }).embeddedIndex, 1);
  assert.equal(
    pickVetroStartupAudioTrack(tracks, { preferredLanguages: ["pl"] }).bridgeEligible,
    false
  );
  assert.equal(pickVetroStartupAudioTrack(tracks, { preferredLanguages: ["ja"] }).embeddedIndex, 2);
  assert.equal(
    pickVetroStartupAudioTrack(tracks, { preferredLanguages: ["ja"] }).bridgeEligible,
    true
  );
  assert.equal(
    pickVetroStartupAudioTrack(tracks, {
      preferredLanguages: ["pl"],
      rememberedPreference: { language: "en", label: "Original" }
    }).embeddedIndex,
    0
  );
  assert.equal(pickVetroStartupAudioTrack(tracks, {}).embeddedIndex, 0);
});

test("applyTizenConvertibleAudioTrack delegates to Vetro Lossless and remembers selection", () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let remembered = null;
    let bridgeArg = null;
    const origSetBridge = PlayerController.setVetroAudioBridgeTrack;
    PlayerController.setVetroAudioBridgeTrack = (arg) => {
      bridgeArg = arg;
      return true;
    };
    const screen = {
      embeddedAudioTracks: [
        { embeddedTrackIndex: 0, codec: "A_DTS", language: "en", streamIndex: 1 }
      ],
      getEmbeddedAudioTrackByEmbeddedIndex: (i) =>
        i === 0 ? { embeddedTrackIndex: 0, codec: "A_DTS", language: "en", streamIndex: 1 } : null,
      invalidateTrackDialogCaches() {},
      refreshTrackDialogs() {},
      rememberAudioTrackSelection(pref) {
        remembered = pref;
      },
      getAudioTrackPreference: (e) => ({ label: e.label, language: "en" })
    };
    try {
      const ok = applyTizenConvertibleAudioTrack(
        screen,
        {
          id: "audio-embedded-0",
          label: "English",
          embeddedAudioTrackIndex: 0,
          vetroLosslessBridge: true,
          track: screen.embeddedAudioTracks[0]
        },
        { rememberSelection: true }
      );
      assert.equal(ok, true);
      assert.equal(bridgeArg.attempt, true);
      assert.equal(bridgeArg.embeddedIndex, 0);
      assert.equal(bridgeArg.streamIndex, 1);
      assert.deepEqual(remembered, { label: "English", language: "en" });
    } finally {
      PlayerController.setVetroAudioBridgeTrack = origSetBridge;
    }
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("health returns unavailable when platformSupported is false, and sync 404 triggers fallback + ALSA restore", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    globalThis.webapis = { avplay: { open() {}, disableAudioStream() {} } };
    globalThis.fetch = async () =>
      jsonResponse(200, { ok: true, enabled: true, version: "0.1.0", platformSupported: false });
    const h = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(h.available, false);
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);

    resetVetroAudioBridgeCircuitBreaker();
    let avplayOpens = 0;
    let disableCalls = 0;
    let fallbackCalled = false;
    let avplayState = "PLAYING";
    const fakeAvPlay = {
      open() {
        avplayOpens += 1;
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => 20_000,
      getDuration: () => 3_600_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {
        disableCalls += 1;
      },
      enableAudioStream() {},
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };
    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = "https://cdn.example/sync404.mkv";
    PlayerController.playRequestToken = 50;

    const paths = [];
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/session/sync") {
        return jsonResponse(404, { ok: false, error: "No matching session" });
      }
      return jsonResponse(200, { ok: true, alsaRestored: true });
    };

    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/sync404.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      sessionId: "sess-gone",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      resumePlayback: true,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      consecutiveSyncFailures: 0,
      lastRttMs: 0,
      lastPositionMs: 20_000,
      onFallback: () => {
        fallbackCalled = true;
      }
    };

    PlayerController.setVetroAudioBridgeGainDb(3);
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.equal(avplayOpens, 1, "reloaded AVPlay to re-enable native audio");
    assert.equal(disableCalls, 0, "reload did NOT disable audio");
    assert.equal(fallbackCalled, true, "invoked onFallback after 404");
    assert.ok(paths.includes("/session/stop"), "stopped session / restored ALSA");
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("AVPlay onstreamcompleted and onerror stop bridge session and restore ALSA", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let listener = null;
    let avplayState = "IDLE";
    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener(l) {
        listener = l;
      },
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => 10_000,
      getDuration: () => 10_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {},
      enableAudioStream() {},
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };
    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.currentPlaybackUrl = "https://cdn.example/eof.mkv";
    PlayerController.playRequestToken = 60;

    const stoppedSessions = [];
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : {};
      if (path === "/session/stop") stoppedSessions.push(body.sessionId);
      return jsonResponse(200, { ok: true, alsaRestored: true });
    };

    PlayerController.playWithAvPlay("https://cdn.example/eof.mkv", {}, "video/x-matroska", 60);
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/eof.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-eof",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      gainDb: 0,
      syncTimer: null
    };
    listener.onstreamcompleted();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stoppedSessions, ["sess-eof"]);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);

    PlayerController.vetroAudioBridgeState = {
      token: 2,
      originalUrl: "https://cdn.example/eof.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-err",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      gainDb: 0,
      syncTimer: null
    };
    listener.onerror("PLAYER_ERROR_GENERIC");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stoppedSessions, ["sess-eof", "sess-err"]);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("PlayerScreen applyAudioAmplification enables audio boost when Vetro Audio Bridge is active on Tizen", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  try {
    const { createPlayerScreenMethods24 } =
      await import("../../ui/screens/player/playerScreenMethods-24-open-next-episode-stream-picker.js");
    const methods24 = createPlayerScreenMethods24();
    globalThis.fetch = async () => jsonResponse(200, { ok: true });
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/boost.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-boost",
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      gainDb: 0,
      syncTimer: null
    };
    const screen = Object.assign(Object.create(methods24), {
      audioAmplificationDb: 9,
      audioAmplificationAvailable: false
    });
    screen.applyAudioAmplification();
    assert.equal(
      screen.audioAmplificationAvailable,
      true,
      "boost available when Vetro Audio Bridge is active on Tizen"
    );
    assert.equal(PlayerController.getVetroAudioBridgeGainDb(), 9);
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
  }
});

test("MKV FLAC/PCM with sampleRate=0 triggers Shard /probe, normalizes codec metadata, and preserves Lossless -> Native track resolution", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayState = "NONE";
    const selectedAvPlayTracks = [];
    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => 5000,
      getDuration: () => 600_000,
      getTotalTrackInfo: () => [
        { type: "AUDIO", index: 1, extra_info: JSON.stringify({ language: "en", codec: "flac" }) },
        { type: "AUDIO", index: 2, extra_info: JSON.stringify({ language: "pl", codec: "ac3" }) }
      ],
      getCurrentStreamInfo: () => [{ type: "AUDIO", index: 1 }],
      disableAudioStream() {},
      enableAudioStream() {},
      setSelectTrack(type, idx) {
        selectedAvPlayTracks.push({ type, idx });
      },
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };
    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.playRequestToken = 70;
    PlayerController.currentPlaybackUrl = "https://cdn.example/hires-flac.mkv";

    let probeCalls = 0;
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        return jsonResponse(200, {
          ok: true,
          enabled: true,
          version: "0.1.0",
          platformSupported: true
        });
      }
      if (path === "/probe") {
        probeCalls += 1;
        return jsonResponse(200, {
          ok: true,
          tracks: [
            {
              streamIndex: 1,
              audioOrdinal: 0,
              codecName: "flac",
              codecFamily: "flac",
              sampleRate: 96000,
              channels: 6,
              language: "eng",
              title: "English 96k",
              bridgeEligible: true
            },
            {
              streamIndex: 2,
              audioOrdinal: 1,
              codecName: "ac3",
              codecFamily: "ac3",
              sampleRate: 48000,
              channels: 6,
              language: "pol",
              title: "Polish AC3",
              bridgeEligible: false
            }
          ]
        });
      }
      if (path === "/session/open") {
        return jsonResponse(200, { ok: true, sessionId: "sess-flac-96" });
      }
      return jsonResponse(200, { ok: true });
    };

    // Matroska header omits sampleRate (0) — must still probe and route 96 kHz FLAC via bridge
    const pre = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/hires-flac.mkv",
      playToken: 70,
      requestedUrl: "https://cdn.example/hires-flac.mkv",
      startupHint: {
        tracks: [
          { embeddedTrackIndex: 0, codec: "A_FLAC", language: "en", sampleRate: 0 },
          { embeddedTrackIndex: 1, codec: "A_AC3", language: "pl", sampleRate: 0 }
        ],
        preferredLanguages: ["en"],
        startPositionMs: 42_000
      }
    });
    assert.equal(probeCalls, 1, "must probe MKV when FLAC/PCM sampleRate is unknown (0)");
    assert.equal(pre.useBridge, true);
    assert.equal(pre.picked.embeddedIndex, 0);
    assert.equal(pre.picked.track.sampleRate, 96000);
    assert.equal(PlayerController.vetroAudioBridgeStartupPrecheck.startPositionMs, 42_000);

    // Start AVPlay + bridge, then verify Audio picker exposes normalized codec & Vetro Lossless badge
    PlayerController.playWithAvPlay(
      "https://cdn.example/hires-flac.mkv",
      {},
      "video/x-matroska",
      70
    );
    PlayerController.startPreparedStartupVetroAudioBridge();
    await new Promise((r) => setTimeout(r, 40));

    // Guard setAvPlayAudioTrack while AVPlay audio is disabled
    assert.equal(PlayerController.setAvPlayAudioTrack(1), false);

    // Screen with empty embeddedAudioTracks (tracks came from /probe only)
    const screen = {
      embeddedAudioTracks: [],
      getEmbeddedAudioTrackForAvPlayTrack: () => null,
      getEmbeddedAudioTrackByEmbeddedIndex: () => null,
      invalidateTrackDialogCaches() {},
      refreshTrackDialogs() {},
      rememberAudioTrackSelection() {},
      getAudioTrackPreference: (e) => e
    };
    const entries = withTizenConvertibleAudioEntries(screen, []);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].vetroLosslessBridge, true);
    assert.equal(entries[0].selected, true);
    assert.match(entries[0].metadata || entries[0].secondary || "", /FLAC/i);
    assert.equal(entries[1].vetroLosslessBridge, false);
    assert.match(entries[1].metadata || entries[1].secondary || "", /AC-3/i);

    // Switch Lossless -> Native using probed tracks: must STILL resolve Polish AC-3 (AVPlay track index 2)
    // even after stopVetroAudioBridge() clears vetroAudioBridgeState!
    const switched = applyTizenConvertibleAudioTrack(screen, entries[1], {
      rememberSelection: true
    });
    assert.equal(switched, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.ok(
      selectedAvPlayTracks.some((call) => call.type === "AUDIO" && call.idx === 2),
      "Lossless -> Native must resolve the Polish AC-3 AVPlay track index from probed metadata"
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("control commands serialize FIFO (pause -> seek -> play), teardown bypasses circuit breaker & disabled toggle, and force health bypasses circuit breaker", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayState = "PLAYING";
    globalThis.webapis = {
      avplay: {
        open() {},
        getState: () => avplayState,
        getCurrentTime: () => 123_456,
        disableAudioStream() {},
        play() {
          avplayState = "PLAYING";
        },
        pause() {
          avplayState = "PAUSED";
        }
      }
    };
    PlayerController.video = createFakeVideo();
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = "https://cdn.example/fifo.mkv";

    const order = [];
    let forceTransportFail = false;
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : {};
      if (forceTransportFail && path !== "/session/stop" && path !== "/health") {
        throw new TypeError("simulated network error");
      }
      if (path === "/session/seek-start") {
        order.push(`seek-start:${body.targetMs}:start`);
        await new Promise((r) => setTimeout(r, 35));
        order.push("seek-start:end");
        return jsonResponse(200, { ok: true });
      }
      if (path === "/session/pause") {
        order.push("pause:start");
        await new Promise((r) => setTimeout(r, 35));
        order.push("pause:end");
        return jsonResponse(200, { ok: true });
      }
      if (path === "/session/seek") {
        order.push(`seek:${body.positionMs}:paused=${body.paused}`);
        return jsonResponse(200, { ok: true });
      }
      if (path === "/session/play") {
        order.push(`play:${body.positionMs}`);
        return jsonResponse(200, { ok: true });
      }
      if (path === "/session/stop") {
        order.push(`stop:${body.sessionId}`);
        return jsonResponse(200, { ok: true, alsaRestored: true });
      }
      if (path === "/health") {
        order.push("health");
        return jsonResponse(200, {
          ok: true,
          enabled: true,
          version: "0.1.0",
          platformSupported: true
        });
      }
      return jsonResponse(200, { ok: true });
    };

    // Establish active session
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/fifo.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-fifo",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      resumePlayback: true,
      lastPositionMs: 100_000,
      gainDb: 0,
      syncTimer: null,
      controlChain: Promise.resolve()
    };

    // Fire seekStart (slow pause), seekSettled (seek), and play synchronously back-to-back
    PlayerController.notifyVetroAudioBridgeSeekStart(120_000);
    PlayerController.notifyVetroAudioBridgeSeekSettled(123_456, { success: true });
    PlayerController.notifyVetroAudioBridgePlay();
    await new Promise((r) => setTimeout(r, 80));

    assert.deepEqual(
      order,
      ["seek-start:120000:start", "seek-start:end", "seek:123456:paused=false", "play:123456"],
      "seek-start MUST complete before seek and play reach the multi-threaded daemon"
    );

    // Trip circuit breaker AND disable setting, then verify /session/stop STILL fires for ALSA restore!
    forceTransportFail = true;
    // Trigger transport failure on health to open circuit breaker
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/session/stop") {
        order.push("stop-bypassed");
        return jsonResponse(200, { ok: true, alsaRestored: true });
      }
      if (path === "/health") {
        order.push("health-fail");
        throw new TypeError("connection refused");
      }
      return jsonResponse(200, { ok: true });
    };
    const tripped = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(tripped.available, false);
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: false }, { silentSync: true });
    PlayerController.stopVetroAudioBridge();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(
      order.includes("stop-bypassed"),
      "/session/stop MUST bypass circuit breaker and disabled toggle so TV ALSA is always restored"
    );

    // Re-enable setting while circuit breaker is still open; force:true MUST bypass circuit breaker
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        order.push("health-forced-ok");
        return jsonResponse(200, {
          ok: true,
          enabled: true,
          version: "0.1.0",
          platformSupported: true
        });
      }
      return jsonResponse(200, { ok: true });
    };
    const forced = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(forced.available, true);
    assert.ok(order.includes("health-forced-ok"));
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("missing or failing AVPlay.disableAudioStream aborts bridge activation; startup open failure emits fallbackReady", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    // 1. Missing disableAudioStream (Tizen < 6.5) -> prepareVetroAudioBridgeForStartup returns useBridge: false
    globalThis.webapis = { avplay: { open() {} } };
    PlayerController.video = createFakeVideo();
    PlayerController.playRequestToken = 80;
    PlayerController.currentPlaybackUrl = "https://cdn.example/legacy.mkv";
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
    };
    const legacyPre = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/legacy.mkv",
      playToken: 80,
      requestedUrl: "https://cdn.example/legacy.mkv",
      startupHint: {
        tracks: [{ embeddedTrackIndex: 0, codec: "A_DTS", language: "en" }],
        preferredLanguages: ["en"]
      }
    });
    assert.equal(legacyPre.useBridge, false);
    assert.equal(fetchCalls, 0, "must not even hit /health when AVPlay lacks disableAudioStream");

    // 2. Startup /session/open failure -> reloads AVPlay with audio enabled & emits fallbackReady
    let avplayState = "NONE";
    const events = [];
    const video = createFakeVideo();
    video.addEventListener("vetroaudiobridgechanged", (ev) => events.push(ev?.detail || {}));
    PlayerController.video = video;
    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => 0,
      getDuration: () => 3_600_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {},
      enableAudioStream() {},
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };
    globalThis.webapis = { avplay: fakeAvPlay };
    const openBodies = [];
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
      }
      if (path === "/session/open") {
        openBodies.push(JSON.parse(init.body));
        return jsonResponse(502, { ok: false, error: "upstream error" });
      }
      return jsonResponse(200, { ok: true, alsaRestored: true });
    };

    const pre = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/legacy.mkv",
      playToken: 80,
      requestedUrl: "https://cdn.example/legacy.mkv",
      startupHint: {
        tracks: [{ embeddedTrackIndex: 0, codec: "A_DTS", language: "en" }],
        preferredLanguages: ["en"],
        startPositionMs: 90_000
      }
    });
    assert.equal(pre.useBridge, true);
    PlayerController.playWithAvPlay("https://cdn.example/legacy.mkv", {}, "video/x-matroska", 80);
    PlayerController.startPreparedStartupVetroAudioBridge();
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(
      openBodies[0]?.startPositionMs,
      90_000,
      "resume position forwarded to /session/open"
    );
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.equal(PlayerController.hasVetroAudioBridgeFailed(0), true);
    assert.ok(
      events.some((d) => d.fallbackReady === true && d.embeddedIndex === 0),
      "startup bridge open failure must emit fallbackReady so PlayerScreen can trigger WASM->AC3/native fallback"
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("Case 3 (Native -> Lossless) sends 2.5s paused/buffering heartbeat ticks during slow >8.5s AVPlay reload", async (t) => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayState = "PLAYING";
    let avplayTimeMs = 45_000;
    let pendingOnPrepared = null;
    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
        avplayTimeMs = 0;
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => avplayTimeMs,
      getDuration: () => 3_600_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {},
      enableAudioStream() {},
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      seekTo(targetMs, onSuccess) {
        avplayTimeMs = targetMs;
        onSuccess?.();
      },
      prepareAsync(onPrepared) {
        pendingOnPrepared = () => {
          avplayState = "READY";
          onPrepared?.();
        };
      }
    };

    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.isPlaying = true;
    PlayerController.avplayCurrentTimeMs = 45_000;
    PlayerController.currentPlaybackUrl = "https://cdn.example/slow-4k-remux.mkv";
    PlayerController.playRequestToken = 90;

    const apiCalls = [];
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body });
      if (path === "/session/open") {
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-slow-reload",
          track: { streamIndex: 1, audioOrdinal: 0, codecFamily: "truehd" },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 8, mode: "auto-mch" }
        });
      }
      return jsonResponse(200, { ok: true, sessionId: "sess-slow-reload" });
    };

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const flushMicrotasks = () => new Promise((r) => setImmediate(r));

    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_TRUEHD" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: true
    });
    await flushMicrotasks();

    assert.equal(typeof pendingOnPrepared, "function", "AVPlay prepareAsync is pending");
    assert.equal(PlayerController.vetroAudioBridgeState?.preparing, true);
    assert.equal(PlayerController.vetroAudioBridgeState?.sessionId, "sess-slow-reload");

    // No sync tick yet at 2000ms (proves SYNC_PAUSED_INTERVAL_MS = 2500ms, NOT 500ms)
    t.mock.timers.tick(2000);
    await flushMicrotasks();
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/sync").length,
      0,
      "must use 2500ms paused interval while state.preparing is true"
    );

    // Advance across > 10 seconds total (4 x 2.5s ticks, staying well below DaemonServer 8.5s watchdog)
    t.mock.timers.tick(500);
    await flushMicrotasks();
    t.mock.timers.tick(2500);
    await flushMicrotasks();
    t.mock.timers.tick(2500);
    await flushMicrotasks();
    t.mock.timers.tick(2500);
    await flushMicrotasks();

    const preparingSyncs = apiCalls.filter((c) => c.path === "/session/sync");
    assert.equal(
      preparingSyncs.length,
      4,
      "must emit 4 paused/buffering heartbeats over 10s slow reload"
    );
    for (const call of preparingSyncs) {
      assert.equal(call.body.sessionId, "sess-slow-reload");
      assert.equal(call.body.paused, true, "heartbeat during prepare must keep daemon paused");
      assert.equal(call.body.buffering, true, "heartbeat during prepare must mark buffering=true");
      assert.equal(
        call.body.videoTimeMs,
        45_000,
        "heartbeat must preserve target position instead of 0 from reloading AVPlay"
      );
    }
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      0,
      "must not send /session/play while prepareAsync is still pending"
    );

    // Resolve slow prepareAsync -> transitions out of preparing, starts playing, and switches to 500ms sync cadence
    pendingOnPrepared();
    await flushMicrotasks();

    assert.equal(PlayerController.vetroAudioBridgeState?.preparing, false);
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      1,
      "/session/play fires once after reload finishes"
    );

    const syncCountAfterPrepared = apiCalls.filter((c) => c.path === "/session/sync").length;
    t.mock.timers.tick(500);
    await flushMicrotasks();
    const playingSyncs = apiCalls
      .filter((c) => c.path === "/session/sync")
      .slice(syncCountAfterPrepared);
    assert.equal(
      playingSyncs.length,
      1,
      "after reload completes, sync loop must switch to 500ms playing cadence"
    );
    assert.equal(playingSyncs[0].body.paused, false);
    assert.equal(playingSyncs[0].body.buffering, false);
  } finally {
    t.mock.timers.reset();
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("Tizen visibilitychange hidden -> visible suspends with keepalive, restores without AVPlay reload, falls back if Shard unavailable, and clears on stop/play/pagehide", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalLifecycleBound = PlayerController.lifecycleBound;
  const originalLifecycleFlushHandler = PlayerController.lifecycleFlushHandler;
  const originalVisibilityFlushHandler = PlayerController.visibilityFlushHandler;
  const originalViewportSyncHandler = PlayerController.viewportSyncHandler;
  const originalRefreshWebOsDeviceInfo = PlayerController.refreshWebOsDeviceInfo;
  const originalPrepareVideoElement = Platform.prepareVideoElement;
  try {
    const docListeners = new Map();
    const winListeners = new Map();
    const video = createFakeVideo();
    const fakeDocument = {
      visibilityState: "visible",
      hidden: false,
      getElementById: (id) => (id === "videoPlayer" ? video : null),
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      dispatch(type) {
        for (const fn of [...(docListeners.get(type) || [])]) fn();
      }
    };
    const fakeWindow = {
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
      },
      dispatch(type) {
        for (const fn of [...(winListeners.get(type) || [])]) fn();
      }
    };
    globalThis.document = fakeDocument;
    globalThis.window = fakeWindow;
    Platform.prepareVideoElement = () => {};
    PlayerController.refreshWebOsDeviceInfo = () => {};
    PlayerController.lifecycleBound = false;
    PlayerController.viewportSyncHandler = null;
    PlayerController.init();

    let avplayOpenCount = 0;
    const avplayDisableFlags = [];
    let avplayState = "PLAYING";
    let avplayTimeMs = 60_000;
    const fakeAvPlay = {
      open() {
        avplayOpenCount += 1;
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => avplayTimeMs,
      getDuration: () => 3_600_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {
        avplayDisableFlags.push(true);
      },
      enableAudioStream() {},
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };
    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.playbackSessionActive = true;
    PlayerController.isPlaying = true;
    PlayerController.avplayCurrentTimeMs = 60_000;
    PlayerController.currentPlaybackUrl = "https://cdn.example/bg-resume.mkv";
    PlayerController.playRequestToken = 100;

    let openSeq = 0;
    let failOpen = false;
    const apiCalls = [];
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body, keepalive: Boolean(init?.keepalive) });
      if (path === "/session/open") {
        if (failOpen) {
          return jsonResponse(502, { ok: false, error: "shard unavailable" });
        }
        openSeq += 1;
        return jsonResponse(200, {
          ok: true,
          sessionId: `sess-resumed-${openSeq}`,
          track: { streamIndex: 1, audioOrdinal: body.audioOrdinal, codecFamily: "dts" },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 8, mode: "auto-mch" }
        });
      }
      return jsonResponse(200, { ok: true, alsaRestored: true });
    };

    let fallbackCount = 0;
    const activeTracks = [
      { embeddedTrackIndex: 0, streamIndex: 1, codec: "A_DTS", language: "en" }
    ];
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      isStartup: false,
      originalUrl: "https://cdn.example/bg-resume.mkv",
      headers: { Authorization: "Bearer test" },
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: activeTracks,
      sessionId: "sess-initial",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      resumePlayback: true,
      lastPositionMs: 60_000,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      controlChain: Promise.resolve(),
      consecutiveSyncFailures: 0,
      lastRttMs: 0,
      onReady: null,
      onFallback: () => {
        fallbackCount += 1;
      },
      trackInfo: activeTracks[0],
      outputFormat: null
    };

    // 1. Backgrounding (hidden) stops daemon session with keepalive:true & saves suspended snapshot
    fakeDocument.visibilityState = "hidden";
    fakeDocument.hidden = true;
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(PlayerController.vetroAudioBridgeState, null);
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, true);
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState?.embeddedIndex, 0);
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState?.streamIndex, 1);
    assert.ok(
      apiCalls.some(
        (c) => c.path === "/session/stop" && c.body?.sessionId === "sess-initial" && c.keepalive
      ),
      "hidden must stop active daemon session with keepalive:true so TV ALSA is restored immediately"
    );

    // 2. Foregrounding (visible) re-opens bridge session WITHOUT reloading AVPlay
    avplayTimeMs = 62_000;
    PlayerController.avplayCurrentTimeMs = 62_000;
    fakeDocument.visibilityState = "visible";
    fakeDocument.hidden = false;
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(
      avplayOpenCount,
      0,
      "visible resume MUST NOT reload AVPlay when audio is already disabled"
    );
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState, null);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), true);
    assert.equal(PlayerController.vetroAudioBridgeState?.sessionId, "sess-resumed-1");
    assert.equal(PlayerController.vetroAudioBridgeState?.tracks?.length, 1);
    assert.ok(
      apiCalls.some(
        (c) =>
          c.path === "/session/open" &&
          c.body?.audioOrdinal === 0 &&
          c.body?.streamIndex === 1 &&
          c.body?.startPositionMs === 62_000
      ),
      "visible resume must re-open the suspended track at current AVPlay position"
    );
    assert.ok(
      apiCalls.some((c) => c.path === "/session/play" && c.body?.sessionId === "sess-resumed-1"),
      "visible resume must resume audio playback when AVPlay is playing"
    );

    // 3. Backgrounding then returning when Shard /session/open fails -> reloads AVPlay with audio enabled (no silent video!)
    failOpen = true;
    fakeDocument.visibilityState = "hidden";
    fakeDocument.hidden = true;
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(PlayerController.vetroAudioBridgeSuspendedState);

    fakeDocument.visibilityState = "visible";
    fakeDocument.hidden = false;
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(
      avplayOpenCount,
      1,
      "failed foreground bridge resume must reload AVPlay to restore audio"
    );
    assert.equal(avplayDisableFlags.length, 0, "fallback reload must NOT disable AVPlay audio");
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
    assert.equal(
      fallbackCount,
      1,
      "must invoke saved onFallback when Shard is unavailable on resume"
    );

    // 4. Backgrounding then disabling setting before visible -> synchronous fallback reloads AVPlay with audio enabled
    failOpen = false;
    PlayerController.vetroAudioBridgeFailures = new Set();
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = {
      token: 2,
      isStartup: false,
      originalUrl: "https://cdn.example/bg-resume.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: activeTracks,
      sessionId: "sess-disable-test",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      resumePlayback: true,
      lastPositionMs: 65_000,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      controlChain: Promise.resolve(),
      consecutiveSyncFailures: 0,
      lastRttMs: 0,
      onReady: null,
      onFallback: () => {
        fallbackCount += 1;
      },
      trackInfo: activeTracks[0],
      outputFormat: null
    };
    fakeDocument.visibilityState = "hidden";
    fakeDocument.dispatch("visibilitychange");
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: false }, { silentSync: true });
    fakeDocument.visibilityState = "visible";
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(
      avplayOpenCount,
      2,
      "disabled setting on foreground resume must reload AVPlay with audio enabled"
    );
    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.equal(fallbackCount, 2);

    // 5. pagehide, stop(), and normal stopVetroAudioBridge() clear suspended snapshot so visible does not reopen
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
    const seedSuspended = (sid) => {
      PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
      PlayerController.vetroAudioBridgeState = {
        token: 3,
        originalUrl: "https://cdn.example/bg-resume.mkv",
        headers: {},
        sourceType: "video/x-matroska",
        embeddedIndex: 0,
        streamIndex: 1,
        tracks: activeTracks,
        sessionId: sid,
        active: true,
        preparing: false,
        switchingTrack: false,
        fallingBack: false,
        cancelled: false,
        paused: false,
        buffering: false,
        resumePlayback: true,
        lastPositionMs: 70_000,
        gainDb: 0,
        syncTimer: null,
        controlChain: Promise.resolve()
      };
      fakeDocument.visibilityState = "hidden";
      fakeDocument.dispatch("visibilitychange");
      assert.ok(PlayerController.vetroAudioBridgeSuspendedState);
    };

    const opensBeforeClear = apiCalls.filter((c) => c.path === "/session/open").length;

    // 5a. pagehide clears suspended snapshot
    seedSuspended("sess-clear-pagehide");
    fakeWindow.dispatch("pagehide");
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState, null);
    fakeDocument.visibilityState = "visible";
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/open").length,
      opensBeforeClear,
      "pagehide must clear suspended snapshot"
    );

    // 5b. direct stopVetroAudioBridge() clears suspended snapshot
    seedSuspended("sess-clear-direct");
    PlayerController.stopVetroAudioBridge();
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState, null);
    fakeDocument.visibilityState = "visible";
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/open").length,
      opensBeforeClear,
      "stopVetroAudioBridge() must clear suspended snapshot"
    );

    // 5c. stop() clears suspended snapshot
    seedSuspended("sess-clear-stop");
    PlayerController.stop({ flushProgress: false });
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState, null);
    fakeDocument.visibilityState = "visible";
    fakeDocument.dispatch("visibilitychange");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/open").length,
      opensBeforeClear,
      "stop() must clear suspended snapshot"
    );

    // 5d. play() clears suspended snapshot immediately
    PlayerController.avplayActive = true;
    PlayerController.playbackEngine = "tizen-avplay";
    seedSuspended("sess-clear-play");
    PlayerController.play("https://cdn.example/other.mkv", { forceEngine: "native-file" }).catch(
      () => {}
    );
    assert.equal(
      PlayerController.vetroAudioBridgeSuspendedState,
      null,
      "play() must clear any previous suspended snapshot"
    );
  } finally {
    resetAll();
    PlayerController.lifecycleBound = originalLifecycleBound;
    PlayerController.lifecycleFlushHandler = originalLifecycleFlushHandler;
    PlayerController.visibilityFlushHandler = originalVisibilityFlushHandler;
    PlayerController.viewportSyncHandler = originalViewportSyncHandler;
    PlayerController.refreshWebOsDeviceInfo = originalRefreshWebOsDeviceInfo;
    Platform.prepareVideoElement = originalPrepareVideoElement;
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("mid-prepare user resume/pause, heartbeat-404 fallback position preservation, mid-prepare suspend restore, and stop->open serialization", async (t) => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    // --- Part 1: Paused suspend -> visible -> user presses Play while /session/open is in flight ---
    let avplayState = "PAUSED";
    let avplayTimeMs = 60_000;
    let resolveOpen = null;
    const apiCalls = [];
    const avplayActions = [];
    let pendingOnPrepared = null;

    const fakeAvPlay = {
      open() {
        avplayActions.push("open");
        avplayState = "IDLE";
        avplayTimeMs = 0;
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      getCurrentTime: () => avplayTimeMs,
      getDuration: () => 3_600_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      disableAudioStream() {
        avplayActions.push("disableAudioStream");
      },
      enableAudioStream() {},
      play() {
        avplayActions.push("play");
        avplayState = "PLAYING";
      },
      pause() {
        avplayActions.push("pause");
        avplayState = "PAUSED";
      },
      seekTo(targetMs, onSuccess) {
        avplayTimeMs = targetMs;
        onSuccess?.();
      },
      prepareAsync(onPrepared) {
        pendingOnPrepared = () => {
          avplayState = "READY";
          onPrepared?.();
        };
      }
    };

    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.playbackSessionActive = true;
    PlayerController.isPlaying = false;
    PlayerController.avplayCurrentTimeMs = 60_000;
    PlayerController.currentPlaybackUrl = "https://cdn.example/edge-cases.mkv";
    PlayerController.playRequestToken = 110;

    let releaseStop = null;
    let openSeq = 0;
    let sync404 = false;
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body });
      if (path === "/session/stop" && releaseStop) {
        await releaseStop;
        return jsonResponse(200, { ok: true, alsaRestored: true });
      }
      if (path === "/session/open") {
        openSeq += 1;
        const seq = openSeq;
        if (resolveOpen) {
          const waiter = resolveOpen;
          resolveOpen = null;
          await waiter;
        }
        return jsonResponse(200, {
          ok: true,
          sessionId: `sess-edge-${seq}`,
          track: { streamIndex: 1, audioOrdinal: body.audioOrdinal, codecFamily: "truehd" }
        });
      }
      if (path === "/session/sync" && sync404) {
        return jsonResponse(404, { ok: false, error: "No matching session" });
      }
      return jsonResponse(200, { ok: true, alsaRestored: true });
    };

    // Seed paused active bridge session, then suspend with a slow in-flight /session/stop
    let finishStop;
    releaseStop = new Promise((r) => {
      finishStop = r;
    });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/edge-cases.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: [{ embeddedTrackIndex: 0, streamIndex: 1, codec: "A_TRUEHD" }],
      sessionId: "sess-paused-init",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      reloadingAvPlay: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: true,
      buffering: false,
      resumePlayback: false,
      lastPositionMs: 60_000,
      gainDb: 0,
      syncTimer: null,
      controlChain: Promise.resolve()
    };

    PlayerController.suspendVetroAudioBridge({ keepalive: true });
    assert.equal(PlayerController.vetroAudioBridgeSuspendedState?.resumePlayback, false);

    // Rapid foreground while /session/stop is still in flight -> /session/open must wait for /session/stop
    let finishOpen;
    resolveOpen = new Promise((r) => {
      finishOpen = r;
    });
    PlayerController.resumeVetroAudioBridgeFromSuspend();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/open").length,
      0,
      "/session/open must wait for in-flight /session/stop so DaemonServer does not kill the new session"
    );

    finishStop();
    releaseStop = null;
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/open").length,
      1,
      "/session/open starts once /session/stop settles"
    );

    // User presses Play BEFORE /session/open resolves
    PlayerController.resume();
    assert.equal(avplayState, "PLAYING");
    assert.equal(
      PlayerController.vetroAudioBridgeState?.resumePlayback,
      true,
      "explicit user resume() must set state.resumePlayback=true even during preparing"
    );

    finishOpen();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/play" && c.body?.sessionId === "sess-edge-1"),
      "/session/play MUST fire after /session/open resolves so video is not silent"
    );
    assert.equal(PlayerController.vetroAudioBridgeState?.paused, false);

    // --- Part 2: Heartbeat 404 during slow Case 3 reload preserves 45_000ms fallback position ---
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = false;
    avplayState = "PLAYING";
    avplayTimeMs = 45_000;
    PlayerController.avplayCurrentTimeMs = 45_000;
    PlayerController.isPlaying = true;
    pendingOnPrepared = null;
    apiCalls.length = 0;

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const flushMicrotasks = () => new Promise((r) => setImmediate(r));

    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_TRUEHD" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: true
    });
    await flushMicrotasks();
    await flushMicrotasks();
    assert.equal(typeof pendingOnPrepared, "function", "Case 3 reload prepareAsync is pending");
    assert.equal(avplayTimeMs, 0, "AVPlay open() reset current time to 0 while preparing");

    // First heartbeat at 2500ms returns 404 -> fallbackFromBridge reloads AVPlay at 45_000ms (NOT 0!)
    sync404 = true;
    pendingOnPrepared = null;
    t.mock.timers.tick(2500);
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();

    assert.equal(PlayerController.vetroAudioBridgeAvPlayAudioDisabled, false);
    assert.equal(
      PlayerController.avplayDeferredSeekMs,
      45_000,
      "fallbackFromBridge during Case 3 prepare must preserve 45_000ms timestamp instead of 0"
    );
    t.mock.timers.reset();
    sync404 = false;

    // --- Part 3: Suspend during Case 3 prepare (AVPlay time=0) preserves 45_000ms on visible, and pausedForPrepare recovers on disabled fallback ---
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    avplayState = "IDLE";
    avplayTimeMs = 0;
    PlayerController.avplayCurrentTimeMs = 0;
    PlayerController.isPlaying = true;
    apiCalls.length = 0;
    PlayerController.vetroAudioBridgeState = {
      token: 9,
      originalUrl: "https://cdn.example/edge-cases.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: [{ embeddedTrackIndex: 0, streamIndex: 1, codec: "A_TRUEHD" }],
      sessionId: "sess-mid-prepare",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: true,
      reloadingAvPlay: true,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: true,
      buffering: false,
      resumePlayback: true,
      pausedForPrepare: false,
      lastPositionMs: 45_000,
      gainDb: 0,
      syncTimer: null,
      controlChain: Promise.resolve()
    };
    PlayerController.suspendVetroAudioBridge({ keepalive: true });
    PlayerController.resumeVetroAudioBridgeFromSuspend();
    await new Promise((r) => setTimeout(r, 40));
    const resumedOpen = apiCalls.find((c) => c.path === "/session/open");
    assert.equal(
      resumedOpen?.body?.startPositionMs,
      45_000,
      "resume after mid-prepare suspend must preserve saved 45_000ms even when AVPlay reports 0"
    );

    // Suspend while pausedForPrepare=true & AVPlay audio NOT disabled -> setting disabled -> resumes AVPlay & calls onFallback
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = false;
    avplayState = "PAUSED";
    PlayerController.isPlaying = true;
    avplayActions.length = 0;
    let pausedFallbackCalled = false;
    PlayerController.vetroAudioBridgeState = {
      token: 10,
      originalUrl: "https://cdn.example/edge-cases.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: [],
      sessionId: null,
      openRequested: true,
      active: false,
      preparing: true,
      reloadingAvPlay: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: true,
      buffering: false,
      resumePlayback: true,
      pausedForPrepare: true,
      lastPositionMs: 30_000,
      gainDb: 0,
      syncTimer: null,
      controlChain: Promise.resolve(),
      onFallback: () => {
        pausedFallbackCalled = true;
      }
    };
    PlayerController.suspendVetroAudioBridge({ keepalive: true });
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: false }, { silentSync: true });
    PlayerController.resumeVetroAudioBridgeFromSuspend();
    assert.equal(avplayState, "PLAYING", "must resume AVPlay that was pausedForPrepare");
    assert.equal(pausedFallbackCalled, true, "must invoke saved onFallback");

    // --- Part 4: Stale /session/open resolving after a newer bridge session started MUST NOT send /session/stop ---
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: true }, { silentSync: true });
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    avplayState = "PLAYING";
    avplayTimeMs = 15_000;
    PlayerController.avplayCurrentTimeMs = 15_000;
    apiCalls.length = 0;

    let releaseStaleOpen;
    resolveOpen = new Promise((r) => {
      releaseStaleOpen = r;
    });
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_DTS" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: true
    });
    await new Promise((r) => setTimeout(r, 15));

    // Immediately switch to track 1 before track 0's /session/open returns
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 1, codec: "A_TRUEHD" },
      embeddedIndex: 1,
      attempt: true,
      resumeAfterSwitch: true
    });
    await new Promise((r) => setTimeout(r, 20));
    const newerSid = PlayerController.vetroAudioBridgeState?.sessionId;
    assert.ok(newerSid, "newer session opened");

    const stopsBeforeStale = apiCalls.filter((c) => c.path === "/session/stop").length;
    releaseStaleOpen();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/stop").length,
      stopsBeforeStale,
      "stale /session/open completion MUST NOT call /session/stop and kill the active newer session"
    );
    assert.equal(PlayerController.vetroAudioBridgeState?.sessionId, newerSid);

    // --- Part 5: Case 3 mid-reload user pause() keeps AVPlay paused, and mid-reload user resume() plays without re-pausing ---
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = false;
    avplayState = "PLAYING";
    avplayTimeMs = 25_000;
    PlayerController.avplayCurrentTimeMs = 25_000;
    PlayerController.isPlaying = true;
    pendingOnPrepared = null;
    apiCalls.length = 0;

    // 5a. Started playing -> user pauses mid-reload -> onPrepared must pause AVPlay and NOT send /session/play
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_TRUEHD" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: true
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(typeof pendingOnPrepared, "function");
    PlayerController.pause();
    assert.equal(PlayerController.vetroAudioBridgeState?.resumePlayback, false);
    pendingOnPrepared();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      avplayState,
      "PAUSED",
      "mid-reload pause() must keep AVPlay paused after prepareAsync"
    );
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      0,
      "mid-reload pause() must prevent /session/play"
    );

    // 5b. Started paused -> user resumes mid-reload -> onPrepared must play AVPlay and send /session/play once
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = false;
    avplayState = "PAUSED";
    avplayTimeMs = 25_000;
    PlayerController.avplayCurrentTimeMs = 25_000;
    PlayerController.isPlaying = false;
    pendingOnPrepared = null;
    apiCalls.length = 0;

    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 0, codec: "A_TRUEHD" },
      embeddedIndex: 0,
      attempt: true,
      resumeAfterSwitch: false
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(typeof pendingOnPrepared, "function");
    assert.equal(PlayerController.vetroAudioBridgeState?.resumePlayback, false);
    // User explicitly presses Play while prepareAsync is still pending
    PlayerController.notifyVetroAudioBridgePlay();
    assert.equal(
      PlayerController.vetroAudioBridgeState?.resumePlayback,
      true,
      "mid-reload explicit play must flip resumePlayback to true"
    );
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      0,
      "must not fire /session/play prematurely while AVPlay is still IDLE in prepareAsync"
    );
    pendingOnPrepared();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      avplayState,
      "PLAYING",
      "mid-reload explicit play must NOT be re-paused by onPlaying"
    );
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      1,
      "mid-reload explicit play must start bridge audio once prepareAsync completes"
    );
  } finally {
    t.mock.timers.reset();
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("PlayerScreen resolveTizenVetroAudioStartupHint resolves startup hint for both mount() and playStreamByUrl()", async () => {
  resetAll();
  try {
    const { createPlayerScreenMethods34 } =
      await import("../../ui/screens/player/playerScreenMethods-34-play-stream-by-url.js");
    const methods34 = createPlayerScreenMethods34();
    const fakeScreen = {
      ...methods34,
      embeddedAudioTracks: [{ embeddedTrackIndex: 0, codec: "A_DTS", language: "eng" }],
      pendingPlaybackRestore: { timeSeconds: 42.5 },
      rememberedAudioTrackPreference: { language: "en" },
      isActiveMountToken: () => true,
      isCurrentSourceAdaptiveManifest: () => false,
      isCurrentSourceLikelyMkv: () => true,
      getCurrentStreamFilenameHint: () => "movie.dts.mkv",
      getStartupPreferredAudioLanguageTargets: () => ["en"]
    };

    const hint = await fakeScreen.resolveTizenVetroAudioStartupHint(
      "https://cdn.example/movie.dts.mkv",
      { title: "Movie DTS" },
      1
    );
    assert.ok(hint, "expected startup hint on Tizen MKV when bridge is enabled");
    assert.equal(hint.tracks.length, 1);
    assert.equal(hint.startPositionMs, 42500);
    assert.deepEqual(hint.preferredLanguages, ["en"]);
    assert.equal(hint.shouldProbeWithBridge, false);

    // When toggle is OFF, must return null immediately
    PlayerSettingsStore.set({ vetroLosslessAudioEnabled: false }, { silentSync: true });
    const disabledHint = await fakeScreen.resolveTizenVetroAudioStartupHint(
      "https://cdn.example/movie.dts.mkv",
      { title: "Movie DTS" },
      1
    );
    assert.equal(disabledHint, null);
  } finally {
    resetAll();
  }
});

test("Lossless -> Native awaits /session/stop before avplay.open(), sync does not race in-flight seek, and stop() while hidden uses keepalive", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalDocument = globalThis.document;
  try {
    let avplayState = "PLAYING";
    let avplayTimeMs = 10_000;
    const events = [];
    let releaseStop = null;
    const stopGate = new Promise((resolve) => {
      releaseStop = resolve;
    });
    let pauseGateRelease = null;
    const pauseGate = new Promise((resolve) => {
      pauseGateRelease = resolve;
    });
    const fetchLog = [];

    globalThis.webapis = {
      avplay: {
        open() {
          events.push("avplay.open");
          avplayState = "IDLE";
        },
        close() {
          avplayState = "NONE";
        },
        stop() {
          avplayState = "IDLE";
        },
        getState: () => avplayState,
        setListener() {},
        setDisplayRect() {},
        setDisplayMethod() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        getCurrentTime: () => avplayTimeMs,
        getDuration: () => 3_600_000,
        getTotalTrackInfo: () => [],
        getCurrentStreamInfo: () => [],
        disableAudioStream() {},
        enableAudioStream() {},
        play() {
          avplayState = "PLAYING";
        },
        pause() {
          avplayState = "PAUSED";
        },
        prepareAsync(onPrepared) {
          avplayState = "READY";
          queueMicrotask(() => onPrepared());
        }
      }
    };

    PlayerController.video = createFakeVideo();
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.playRequestToken = 301;
    PlayerController.currentPlaybackUrl = "https://cdn.example/race.mkv";
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;

    globalThis.fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : {};
      fetchLog.push({ path, body, keepalive: Boolean(init.keepalive) });
      if (path === "/session/seek-start") {
        events.push("seek-start:start");
        await pauseGate;
        events.push("seek-start:end");
        return jsonResponse(200, { ok: true, state: "PAUSED" });
      }
      if (path === "/session/pause") {
        events.push("pause:start");
        await pauseGate;
        events.push("pause:end");
        return jsonResponse(200, { ok: true, state: "PAUSED" });
      }
      if (path === "/session/seek") {
        events.push(`seek:${body.positionMs}`);
        return jsonResponse(200, { ok: true, state: "PLAYING" });
      }
      if (path === "/session/sync") {
        events.push("sync");
        return jsonResponse(200, { ok: true, state: "PLAYING" });
      }
      if (path === "/session/stop") {
        events.push(`stop:start:keepalive=${Boolean(init.keepalive)}`);
        if (!init.keepalive) {
          await stopGate;
        }
        events.push("stop:end");
        return jsonResponse(200, { ok: true, alsaRestored: true });
      }
      return jsonResponse(200, { ok: true });
    };

    // 1. In-flight seek: sync must NOT race between pause and seek, and seek must read fresh AVPlay time
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/race.mkv",
      headers: {},
      sourceType: null,
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: [],
      sessionId: "sess-race-1",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      reloadingAvPlay: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: false,
      resumePlayback: true,
      lastPositionMs: 10_000,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      controlInFlight: 0,
      controlChain: Promise.resolve(),
      consecutiveSyncFailures: 0,
      lastRttMs: 0
    };

    PlayerController.notifyVetroAudioBridgeSeekStart(14_000);
    avplayTimeMs = 14_000;
    PlayerController.notifyVetroAudioBridgeSeekSettled(14_000, { success: true });
    // Trigger an immediate sync (e.g. gain update) while pause is still in-flight
    PlayerController.setVetroAudioBridgeGainDb(6);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      events.includes("sync"),
      false,
      "runSyncTick must NOT fire while pause/seek control commands are in-flight"
    );

    // Advance AVPlay timeline while pause was completing; seek must pick up fresh 14_350 ms
    avplayTimeMs = 14_350;
    pauseGateRelease();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(
      events.filter((e) => e.startsWith("seek-start:") || e.startsWith("seek:")),
      ["seek-start:start", "seek-start:end", "seek:14350"],
      "seek must execute after seek-start using fresh live AVPlay position"
    );

    // 2. Lossless -> Native must wait for /session/stop to finish BEFORE calling avplay.open()
    events.length = 0;
    PlayerController.setVetroAudioBridgeTrack({
      track: { embeddedTrackIndex: 1, codec: "A_AC3" },
      embeddedIndex: 1,
      attempt: false,
      resumeAfterSwitch: true
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      events.includes("avplay.open"),
      false,
      "Lossless -> Native must NOT open AVPlay DEC0 while /session/stop ALSA restore is still running"
    );
    releaseStop();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      events.indexOf("stop:end") >= 0 && events.indexOf("avplay.open") > events.indexOf("stop:end"),
      "avplay.open must happen strictly AFTER /session/stop settles"
    );

    // 3. Direct PlayerController.stop() while document.visibilityState === "hidden" must use keepalive: true
    globalThis.document = { visibilityState: "hidden" };
    PlayerController.vetroAudioBridgeState = {
      token: 2,
      originalUrl: "https://cdn.example/race.mkv",
      sessionId: "sess-hidden-stop",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      cancelled: false,
      fallingBack: false,
      syncTimer: null
    };
    fetchLog.length = 0;
    PlayerController.stop({ flushProgress: false });
    await new Promise((r) => setTimeout(r, 20));
    const hiddenStop = fetchLog.find(
      (c) => c.path === "/session/stop" && c.body.sessionId === "sess-hidden-stop"
    );
    assert.ok(hiddenStop, "stop() must send /session/stop");
    assert.equal(
      hiddenStop.keepalive,
      true,
      "stop() while document.visibilityState === 'hidden' must pass keepalive: true"
    );
  } finally {
    globalThis.document = originalDocument;
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("prepareVetroAudioBridgeForStartup skips stale 30s health cache and honors open circuit breaker", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalIsLive = PlayerController.isLivePlaybackItemType;
  try {
    globalThis.webapis = {
      avplay: {
        open() {},
        disableAudioStream() {},
        getState: () => "IDLE"
      }
    };
    PlayerController.playRequestToken = 401;
    PlayerController.currentPlaybackUrl = "https://cdn.example/disabled-shard.mkv";
    PlayerController.isLivePlaybackItemType = () => false;

    let shardRunning = true;
    let healthCalls = 0;
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        healthCalls += 1;
        if (!shardRunning) {
          throw new Error("ECONNREFUSED");
        }
        return jsonResponse(200, {
          ok: true,
          enabled: true,
          platformSupported: true
        });
      }
      throw new Error(`Unexpected path: ${path}`);
    };

    const initialHealth = await checkVetroAudioBridgeHealth();
    assert.equal(initialHealth.available, true);
    assert.equal(getCachedVetroAudioBridgeAvailability(), true);
    assert.equal(healthCalls, 1);

    // Shard is disabled immediately after previous playback populated cachedHealth
    shardRunning = false;
    const startupResult = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/disabled-shard.mkv",
      playToken: 401,
      requestedUrl: "https://cdn.example/disabled-shard.mkv",
      startupHint: {
        tracks: [{ embeddedTrackIndex: 0, codec: "A_DTS", language: "eng" }],
        preferredLanguages: ["eng"]
      }
    });
    assert.equal(healthCalls, 2, "startup must verify /health live via skipCache: true");
    assert.equal(startupResult.useBridge, false);
    assert.equal(PlayerController.vetroAudioBridgeDisabledForNextAvPlay, false);
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);

    // Second startup while circuit breaker is open must short-circuit with 0 fetch calls
    const secondResult = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl: "https://cdn.example/disabled-shard.mkv",
      playToken: 401,
      requestedUrl: "https://cdn.example/disabled-shard.mkv",
      startupHint: {
        tracks: [{ embeddedTrackIndex: 0, codec: "A_DTS", language: "eng" }],
        preferredLanguages: ["eng"]
      }
    });
    assert.equal(healthCalls, 2, "open circuit breaker must avoid network probe on startup");
    assert.equal(secondResult.useBridge, false);
  } finally {
    PlayerController.isLivePlaybackItemType = originalIsLive;
    resetAll();
    globalThis.fetch = originalFetch;
  }
});

test("PlayerController.play() starts redirected Debrid DTS-HD streams via bridge and never aborts on requestedUrl !== playbackUrl", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalResolveRemote = PlayerController.resolveRemoteMediaSourceType;
  const originalFlush = PlayerController.flushCurrentProgress;
  const originalCanUseAvPlay = PlayerController.canUseAvPlay;
  const originalChooseEngine = PlayerController.choosePlaybackEngine;
  try {
    const requestedUrl =
      "https://addon.example/stremio/store/Batman.Knightfall.2026.2160p.REMUX.DTS-HD.MA.5.1.mkv";
    const resolvedCdnUrl = "https://cdn.example/dld/9a8b7c6d?token=abc";

    let avplayOpenedUrl = null;
    let disableAudioCalls = 0;
    let prepareAsyncCalls = 0;
    let avplayState = "NONE";
    globalThis.webapis = {
      avplay: {
        open(u) {
          avplayOpenedUrl = u;
          avplayState = "IDLE";
        },
        close() {
          avplayState = "NONE";
        },
        stop() {
          avplayState = "IDLE";
        },
        setListener() {},
        setDisplayRect() {},
        setStreamingProperty() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        disableAudioStream() {
          disableAudioCalls += 1;
        },
        prepareAsync(onSuccess) {
          prepareAsyncCalls += 1;
          avplayState = "READY";
          onSuccess?.();
        },
        play() {
          avplayState = "PLAYING";
        },
        getState: () => avplayState,
        getCurrentTime: () => 0,
        getDuration: () => 5_400_000,
        getTotalTrackInfo: () => []
      }
    };
    PlayerController.video = createFakeVideo();
    PlayerController.resolveRemoteMediaSourceType = async (_u, t) => t;
    PlayerController.flushCurrentProgress = async () => {};
    PlayerController.canUseAvPlay = () => true;
    PlayerController.choosePlaybackEngine = () => "tizen-avplay";

    const bridgeRequests = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url || "";
      if (url === requestedUrl) {
        return {
          ok: true,
          status: 206,
          redirected: true,
          url: resolvedCdnUrl,
          headers: {
            get(name) {
              const lower = String(name || "").toLowerCase();
              if (lower === "content-type") return "application/octet-stream";
              if (lower === "content-range") return "bytes 0-0/51350513671";
              return null;
            }
          },
          body: { cancel: () => Promise.resolve() }
        };
      }
      const parsed = new URL(url);
      const body = init?.body ? JSON.parse(init.body) : null;
      bridgeRequests.push({ path: parsed.pathname, body });
      if (parsed.pathname === "/health") {
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
      }
      if (parsed.pathname === "/probe") {
        return jsonResponse(200, {
          ok: true,
          tracks: [
            {
              streamIndex: 1,
              audioOrdinal: 0,
              codecName: "dca",
              codecFamily: "dts",
              sampleRate: 48000,
              channels: 6,
              language: "eng",
              title: "DTS-HD Master Audio 5.1",
              bridgeEligible: true
            }
          ]
        });
      }
      if (parsed.pathname === "/session/open") {
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-redirect-dts-1",
          track: { streamIndex: 1, audioOrdinal: 0, codecFamily: "dts", channels: 6 },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 6 }
        });
      }
      return jsonResponse(200, { ok: true });
    };

    // 1. Redirected DTS-HD stream with extensionless final CDN URL & empty startup tracks
    await PlayerController.play(requestedUrl, {
      itemId: "tt32333324",
      itemType: "movie",
      vetroAudioStartupHint: {
        tracks: [],
        preferredLanguages: ["en"],
        rememberedPreference: null,
        filenameHint: "",
        streamTitle: "",
        startPositionMs: 0,
        shouldProbeWithBridge: false
      }
    });
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(PlayerController.currentPlaybackUrl, resolvedCdnUrl);
    assert.equal(
      avplayOpenedUrl,
      resolvedCdnUrl,
      "AVPlay must open the resolved CDN URL rather than aborting after redirect"
    );
    assert.equal(prepareAsyncCalls, 1, "AVPlay prepareAsync must run for redirected stream");
    assert.equal(disableAudioCalls, 1, "AVPlay audio must be disabled before prepareAsync");
    assert.ok(
      bridgeRequests.some((r) => r.path === "/probe" && r.body?.url === resolvedCdnUrl),
      "Bridge /probe must inspect the resolved CDN URL using requestedUrl .mkv hint"
    );
    assert.ok(
      bridgeRequests.some((r) => r.path === "/session/open" && r.body?.url === resolvedCdnUrl),
      "Bridge /session/open must open on the resolved CDN URL"
    );
    assert.equal(PlayerController.isVetroAudioBridgeActive(), true);

    // 2. Redirected native AC-3 stream with startupHint must ALSO start AVPlay normally (no abort)
    avplayOpenedUrl = null;
    disableAudioCalls = 0;
    prepareAsyncCalls = 0;
    await PlayerController.play(requestedUrl, {
      itemId: "tt32333324",
      itemType: "movie",
      vetroAudioStartupHint: {
        tracks: [{ embeddedTrackIndex: 0, codec: "A_AC3", language: "eng" }],
        preferredLanguages: ["en"],
        rememberedPreference: null,
        filenameHint: "movie.mkv",
        streamTitle: "Movie",
        startPositionMs: 0,
        shouldProbeWithBridge: false
      }
    });
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(
      avplayOpenedUrl,
      resolvedCdnUrl,
      "Native AC-3 redirected stream must still call avplay.open()"
    );
    assert.equal(prepareAsyncCalls, 1);
    assert.equal(disableAudioCalls, 0, "Native AC-3 stream must not disable AVPlay audio");
    assert.equal(PlayerController.isVetroAudioBridgeActive(), false);
  } finally {
    PlayerController.resolveRemoteMediaSourceType = originalResolveRemote;
    PlayerController.flushCurrentProgress = originalFlush;
    PlayerController.canUseAvPlay = originalCanUseAvPlay;
    PlayerController.choosePlaybackEngine = originalChooseEngine;
    PlayerController.video = originalVideo;
    globalThis.fetch = originalFetch;
    resetAll();
  }
});

test("startup /session/open resolving during an in-flight resume seek does not leave bridge stuck in paused", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayState = "PLAYING";
    let avplayTimeMs = 1_800_000;
    globalThis.webapis = {
      avplay: {
        open() {
          avplayState = "IDLE";
        },
        close() {
          avplayState = "NONE";
        },
        stop() {
          avplayState = "IDLE";
        },
        getState: () => avplayState,
        getCurrentTime: () => avplayTimeMs,
        getDuration: () => 4_717_000,
        disableAudioStream() {},
        enableAudioStream() {},
        setListener() {},
        setDisplayRect() {},
        setDisplayMethod() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        play() {
          avplayState = "PLAYING";
        },
        pause() {
          avplayState = "PAUSED";
        },
        prepareAsync() {
          avplayState = "READY";
        }
      }
    };

    PlayerController.video = createFakeVideo();
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.isPlaying = true;
    PlayerController.startupAudioGateActive = false;
    PlayerController.avplaySeekInFlight = true;
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.currentPlaybackUrl = "https://cdn.example/batman.mkv";
    PlayerController.vetroAudioBridgeStartupPrecheck = {
      url: "https://cdn.example/batman.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      playToken: 77,
      startPositionMs: 1_800_000,
      embeddedIndex: 0,
      streamIndex: 1,
      track: { embeddedTrackIndex: 0, streamIndex: 1, codec: "A_DTS" },
      tracks: [{ embeddedTrackIndex: 0, streamIndex: 1, codec: "A_DTS" }]
    };

    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path, body });
      if (path === "/session/open") {
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-resume-race-1",
          track: { streamIndex: 1, audioOrdinal: 0, codecFamily: "dts", channels: 6 },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 6 }
        });
      }
      return jsonResponse(200, { ok: true, sessionId: "sess-resume-race-1" });
    };

    const started = PlayerController.startPreparedStartupVetroAudioBridge();
    assert.equal(started, true);
    await new Promise((r) => setTimeout(r, 30));

    // /session/open completed while avplaySeekInFlight was true -> no premature /session/play yet
    assert.equal(calls.filter((c) => c.path === "/session/play").length, 0);
    assert.equal(
      PlayerController.vetroAudioBridgeState?.paused,
      false,
      "user did not pause; state.paused must remain false so settling seek starts audio"
    );

    // Now AVPlay finishes the resume seek while already playing -> notifyVetroAudioBridgeSeekSettled
    PlayerController.avplaySeekInFlight = false;
    PlayerController.notifyVetroAudioBridgeSeekSettled(1_800_250, { success: true });
    await new Promise((r) => setTimeout(r, 30));

    const seekCall = calls.find((c) => c.path === "/session/seek");
    assert.ok(seekCall, "settled resume seek must send /session/seek");
    assert.equal(
      seekCall.body?.paused,
      false,
      "/session/seek must pass paused: false so bridge does not stay silently paused"
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("switching TrueHD -> Native E-AC-3 after >5 min keeps TrueHD switch-back available and openAudioDialog refreshes health", async (t) => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let healthCalls = 0;
    globalThis.webapis = {
      avplay: {
        open() {},
        close() {},
        stop() {},
        setListener() {},
        setDisplayRect() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        disableAudioStream() {},
        prepareAsync(onSuccess) {
          onSuccess?.();
        },
        play() {},
        getState: () => "PLAYING",
        getCurrentTime: () => 500_000,
        getDuration: () => 5_400_000,
        getTotalTrackInfo: () => [
          {
            index: 1,
            type: "AUDIO",
            extra_info: JSON.stringify({ fourCC: "EAC3", language: "pol" })
          }
        ]
      }
    };
    PlayerController.video = createFakeVideo();
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = "https://cdn.example/movie-dual.mkv";

    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        healthCalls += 1;
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
      }
      return jsonResponse(200, { ok: true });
    };

    t.mock.timers.enable({ apis: ["Date"] });
    const h = await checkVetroAudioBridgeHealth();
    assert.equal(h.available, true);
    assert.equal(healthCalls, 1);

    // Advance past 5 min HEALTH_CACHE_TTL_MS while watching TrueHD -> switched to Native E-AC-3 (bridge inactive)
    t.mock.timers.tick(6 * 60 * 1000);
    assert.equal(getCachedVetroAudioBridgeAvailability(), null);

    const fakeScreen = {
      embeddedAudioTracks: [
        {
          embeddedTrackIndex: 0,
          streamIndex: 1,
          codec: "A_TRUEHD",
          language: "eng",
          title: "TrueHD 7.1"
        },
        {
          embeddedTrackIndex: 1,
          streamIndex: 2,
          codec: "A_EAC3",
          language: "pol",
          title: "EAC3 5.1"
        }
      ],
      getEmbeddedAudioTrackForAvPlayTrack: () => fakeScreen.embeddedAudioTracks[1]
    };
    const entries = withTizenConvertibleAudioEntries(fakeScreen, [
      {
        id: "audio-avplay-0",
        label: "Polish",
        supported: true,
        selected: true,
        avplayAudioTrackIndex: 0
      }
    ]);
    const truehdEntry = entries.find((e) => e.embeddedAudioTrackIndex === 0);
    assert.ok(truehdEntry, "TrueHD entry must remain visible after long playback");
    assert.equal(
      truehdEntry.vetroLosslessBridge,
      true,
      "TrueHD must remain marked vetroLosslessBridge: true so switching back works immediately"
    );

    // openAudioDialog() with expired cache triggers background /health refresh & re-renders
    const methods60 = (
      await import("../../ui/screens/player/playerScreenMethods-60-get-audio-entries.js")
    ).createPlayerScreenMethods60();
    let renders = 0;
    let invalidations = 0;
    const mockDialogScreen = {
      ...methods60,
      audioDialogVisible: false,
      subtitleDialogVisible: false,
      speedDialogVisible: false,
      sourcesPanelVisible: false,
      trackDialogCache: {},
      selectedAudioTrackIndex: 0,
      manifestAudioTracks: [],
      embeddedAudioTracks: fakeScreen.embeddedAudioTracks,
      getEmbeddedAudioTrackForAvPlayTrack: fakeScreen.getEmbeddedAudioTrackForAvPlayTrack,
      mergeAvPlayAudioTrackMetadata: (track) => track,
      isTizenDashAudioSwitchingUnsupported: () => false,
      cancelSeekPreview() {},
      syncTrackState() {},
      applyAudioAmplification() {},
      ensureTrackDataWarmup() {},
      setControlsVisible() {},
      renderSubtitleDialog() {},
      renderAudioDialog() {
        renders += 1;
      },
      renderSpeedDialog() {},
      renderSourcesPanel() {},
      updateModalBackdrop() {},
      invalidateTrackDialogCaches() {
        invalidations += 1;
        this.trackDialogCache = {};
      }
    };
    mockDialogScreen.openAudioDialog();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(healthCalls, 2, "openAudioDialog must refresh expired /health in background");
    assert.ok(
      invalidations >= 1 && renders >= 2,
      "openAudioDialog must refresh UI after /health completes"
    );
  } finally {
    t.mock.timers.reset();
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("TrueHD Atmos -> AC-3 preserves TrueHD Atmos in audio picker even on Debrid redirect and wiped embeddedAudioTracks", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalPlayWithAvPlay = PlayerController.playWithAvPlay;
  try {
    const requestedUrl = "https://debrid.example/redirect/movie.mkv";
    const playbackUrl = "https://cdn-edge-99.example/stream/movie.mkv";
    const tracks = [
      {
        embeddedTrackIndex: 0,
        streamIndex: 1,
        codec: "A_TRUEHD",
        language: "eng",
        title: "TrueHD Atmos 7.1"
      },
      {
        embeddedTrackIndex: 1,
        streamIndex: 2,
        codec: "A_AC3",
        language: "pol",
        title: "AC3 5.1"
      }
    ];
    let probeCalls = 0;
    let disableAudioCalls = 0;
    let enableAudioCalls = 0;

    globalThis.webapis = {
      avplay: {
        open() {},
        close() {},
        stop() {},
        setListener() {},
        setDisplayRect() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        disableAudioStream() {
          disableAudioCalls += 1;
        },
        enableAudioStream() {
          enableAudioCalls += 1;
        },
        prepareAsync(onSuccess) {
          onSuccess?.();
        },
        play() {},
        getState: () => "PLAYING",
        getCurrentTime: () => 25_000,
        getDuration: () => 5_400_000,
        getTotalTrackInfo: () => [
          {
            index: 1,
            type: "AUDIO",
            extra_info: JSON.stringify({ fourCC: "AC3", language: "pol" })
          }
        ]
      }
    };

    const fakeVideo = createFakeVideo();
    PlayerController.video = fakeVideo;
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.canUseAvPlay = () => true;
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.isPlaybackRequestActive = () => true;
    PlayerController.playRequestToken = 101;
    PlayerController.currentPlaybackUrl = requestedUrl;
    PlayerController.avplayUrl = playbackUrl;
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.playWithAvPlay = (url) => {
      PlayerController.avplayUrl = String(url || "");
      PlayerController.avplayReady = true;
      PlayerController.avplayActive = true;
      return true;
    };

    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
      }
      if (path === "/probe") {
        probeCalls += 1;
      }
      if (path === "/session/open") {
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-truehd-switchback-1",
          track: { streamIndex: 1, audioOrdinal: 0, codecFamily: "truehd", channels: 8 },
          outputFormat: { sampleRate: 48000, bitDepth: 24, channels: 8 }
        });
      }
      return jsonResponse(200, { ok: true, sessionId: "sess-truehd-switchback-1" });
    };

    const precheck = await PlayerController.prepareVetroAudioBridgeForStartup({
      playbackUrl,
      requestHeaders: {},
      sourceType: "video/x-matroska",
      playToken: 101,
      requestedUrl,
      startupHint: {
        tracks,
        preferredLanguages: ["eng"],
        rememberedPreference: null,
        startPositionMs: 0,
        shouldProbeWithBridge: false
      }
    });
    assert.equal(precheck.useBridge, true);
    assert.equal(probeCalls, 0, "startupHint.tracks supplied tracks without /probe");
    assert.equal(PlayerController.vetroAudioBridgeProbedTracks?.tracks?.length, 2);

    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    assert.equal(PlayerController.startPreparedStartupVetroAudioBridge(), true);
    await new Promise((r) => setTimeout(r, 25));

    // Switch TrueHD -> Native AC-3
    const switchedToNative = PlayerController.setVetroAudioBridgeTrack({
      track: tracks[1],
      embeddedIndex: 1,
      attempt: false,
      resumeAfterSwitch: true,
      selectNativeTrack: () => true
    });
    assert.equal(switchedToNative, true);
    await new Promise((r) => setTimeout(r, 25));
    fakeVideo.dispatchEvent({ type: "loadedmetadata" });
    fakeVideo.dispatchEvent({ type: "playing" });
    await new Promise((r) => setTimeout(r, 20));

    // Simulate screen.embeddedAudioTracks wiped after reload and currentPlaybackUrl set to requestedUrl
    PlayerController.currentPlaybackUrl = requestedUrl;
    const wipedScreen = {
      activePlaybackUrl: requestedUrl,
      embeddedAudioTracks: [],
      getEmbeddedAudioTrackForAvPlayTrack: () => null
    };
    const avplayEntries = [
      {
        id: "audio-avplay-0",
        label: "Polish",
        supported: true,
        selected: true,
        avplayAudioTrackIndex: 0,
        track: { codec: "AC3", language: "pol" }
      }
    ];

    const entries = withTizenConvertibleAudioEntries(wipedScreen, avplayEntries);
    assert.equal(entries.length, 2, "must preserve both TrueHD Atmos and AC-3 entries");
    const truehdEntry = entries.find((e) => e.embeddedAudioTrackIndex === 0);
    const ac3Entry = entries.find((e) => e.id === "audio-avplay-0");
    assert.ok(truehdEntry, "TrueHD Atmos entry must stay listed after switching to AC-3");
    assert.equal(truehdEntry.vetroLosslessBridge, true);
    assert.equal(truehdEntry.selected, false);
    assert.ok(ac3Entry, "AC-3 entry must stay listed");
    assert.equal(ac3Entry.selected, true);
    assert.equal(disableAudioCalls, 0);
    assert.equal(enableAudioCalls, 0);
  } finally {
    PlayerController.avplayUrl = "";
    PlayerController.currentPlaybackUrl = "";
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
    PlayerController.playWithAvPlay = originalPlayWithAvPlay;
  }
});

test("DTS FourCC classification, cold-boot null platformSupported recovery, openAudioDialog forced refresh, and stale entry bridge routing", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalSetConversion = PlayerController.setTizenAudioTrackWithDtsConversion;
  const originalSetBridgeTrack = PlayerController.setVetroAudioBridgeTrack;
  try {
    // 1. DTS FourCC variants
    for (const c of ["dtsc", "dtsh", "dtsl", "dtse", "dts_ma", "dts-es"]) {
      assert.equal(
        isVetroLosslessBridgeTrack({ codec: c }),
        true,
        `${c} must classify as lossless bridge`
      );
    }
    for (const c of ["ac3", "eac3", "aac"]) {
      assert.equal(isVetroLosslessBridgeTrack({ codec: c }), false, `${c} must remain native`);
    }

    // 2. Trip circuit breaker + stale negative health cache + stale track failure
    const url = "https://cdn.example/dts-movie.mkv";
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = url;
    PlayerController.vetroAudioBridgeFailures = new Set([`${url}|0`]);
    PlayerController.video = createFakeVideo();
    globalThis.webapis = {
      avplay: {
        open() {},
        close() {},
        stop() {},
        setListener() {},
        setDisplayRect() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        disableAudioStream() {},
        prepareAsync(onSuccess) {
          onSuccess?.();
        },
        play() {},
        getState: () => "PLAYING",
        getCurrentTime: () => 10_000,
        getDuration: () => 5_400_000,
        getTotalTrackInfo: () => [
          {
            index: 1,
            type: "AUDIO",
            extra_info: JSON.stringify({ fourCC: "AC3", language: "eng" })
          }
        ]
      }
    };

    let returnHealthy = false;
    let healthCalls = 0;
    globalThis.fetch = async (reqUrl) => {
      const path = new URL(reqUrl).pathname;
      if (path === "/health") {
        healthCalls += 1;
        if (!returnHealthy) {
          throw new Error("connection refused during boot");
        }
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: null });
      }
      return jsonResponse(200, { ok: true });
    };

    // Trip circuit breaker via unreachable /health
    const hDown = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(hDown.available, false);
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);

    // 3. Bridge recovers with cold-boot platformSupported: null -> openAudioDialog refreshes & clears failures
    returnHealthy = true;
    const hBoot = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(
      hBoot.available,
      true,
      "cold-boot platformSupported: null must count as available"
    );

    // Re-trip circuit breaker to test openAudioDialog() forced recovery end-to-end
    returnHealthy = false;
    await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);
    PlayerController.vetroAudioBridgeFailures = new Set([`${url}|0`]);

    returnHealthy = true;
    const methods60 = (
      await import("../../ui/screens/player/playerScreenMethods-60-get-audio-entries.js")
    ).createPlayerScreenMethods60();
    let renders = 0;
    const dtsTrack = {
      embeddedTrackIndex: 0,
      streamIndex: 1,
      codec: "dtsh",
      language: "pol",
      title: "DTS-HD MA 5.1"
    };
    const ac3Track = {
      embeddedTrackIndex: 1,
      streamIndex: 2,
      codec: "A_AC3",
      language: "eng",
      title: "AC3 5.1"
    };
    const dialogScreen = {
      ...methods60,
      audioDialogVisible: false,
      subtitleDialogVisible: false,
      speedDialogVisible: false,
      sourcesPanelVisible: false,
      trackDialogCache: {},
      selectedAudioTrackIndex: 0,
      manifestAudioTracks: [],
      embeddedAudioTracks: [dtsTrack, ac3Track],
      getEmbeddedAudioTrackForAvPlayTrack: () => ac3Track,
      getEmbeddedAudioTrackByEmbeddedIndex: (idx) => [dtsTrack, ac3Track][idx] || null,
      mergeAvPlayAudioTrackMetadata: (track) => track,
      isTizenDashAudioSwitchingUnsupported: () => false,
      cancelSeekPreview() {},
      syncTrackState() {},
      applyAudioAmplification() {},
      ensureTrackDataWarmup() {},
      setControlsVisible() {},
      renderSubtitleDialog() {},
      renderAudioDialog() {
        renders += 1;
      },
      renderSpeedDialog() {},
      renderSourcesPanel() {},
      updateModalBackdrop() {},
      invalidateTrackDialogCaches() {
        this.trackDialogCache = {};
      },
      refreshTrackDialogs() {},
      rememberAudioTrackSelection() {},
      getAudioTrackPreference: () => null
    };

    dialogScreen.openAudioDialog();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(
      healthCalls >= 3,
      "openAudioDialog must force /health refresh even when cached availability is false"
    );
    assert.ok(renders >= 2, "openAudioDialog must re-render after recovery");
    assert.equal(
      PlayerController.hasVetroAudioBridgeFailed(0),
      false,
      "recovery must clear stale failures"
    );
    const recoveredEntries = dialogScreen.getAudioEntries();
    const recoveredDts = recoveredEntries.find((e) => e.embeddedAudioTrackIndex === 0);
    assert.equal(
      recoveredDts?.vetroLosslessBridge,
      true,
      "recovered DTS entry must use Vetro Lossless Bridge"
    );

    // 4. Stale canTryAudioConversion entry forces health probe and routes via setVetroAudioBridgeTrack
    let conversionCalls = 0;
    let bridgeCalls = 0;
    PlayerController.setTizenAudioTrackWithDtsConversion = () => {
      conversionCalls += 1;
      return true;
    };
    PlayerController.setVetroAudioBridgeTrack = () => {
      bridgeCalls += 1;
      return true;
    };
    const staleDtsEntry = {
      id: "audio-embedded-0",
      label: "Polish",
      supported: false,
      canTryAudioConversion: true,
      unsupportedReason: "codec",
      vetroLosslessBridge: false,
      embeddedAudioTrackIndex: 0,
      track: dtsTrack
    };
    const applied = applyTizenConvertibleAudioTrack(dialogScreen, staleDtsEntry, {
      rememberSelection: true
    });
    assert.equal(applied, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      bridgeCalls,
      1,
      "stale DTS click must recover and route via setVetroAudioBridgeTrack"
    );
    assert.equal(conversionCalls, 0, "must NOT fall into broken transcoder when bridge is healthy");
  } finally {
    PlayerController.currentPlaybackUrl = "";
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
    PlayerController.setTizenAudioTrackWithDtsConversion = originalSetConversion;
    PlayerController.setVetroAudioBridgeTrack = originalSetBridgeTrack;
  }
});

test("post-404 / plugin-reinstall failure with cached healthy status recovers via openAudioDialog and manual DTS click", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalSetConversion = PlayerController.setTizenAudioTrackWithDtsConversion;
  const originalSetBridgeTrack = PlayerController.setVetroAudioBridgeTrack;
  try {
    const url = "https://cdn.example/reinstall-dts.mkv";
    const dtsTrack = {
      embeddedTrackIndex: 0,
      streamIndex: 1,
      codec: "A_DTS",
      language: "pol",
      title: "DTS-HD MA 5.1"
    };
    const ac3Track = {
      embeddedTrackIndex: 1,
      streamIndex: 2,
      codec: "A_AC3",
      language: "eng",
      title: "AC3 5.1"
    };

    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = url;
    PlayerController.playRequestToken = 202;
    PlayerController.video = createFakeVideo();
    globalThis.webapis = {
      network: { getIp: () => "198.51.100.77" },
      avplay: {
        open() {},
        close() {},
        stop() {},
        setListener() {},
        setDisplayRect() {},
        setBufferingParam() {},
        setSilentSubtitle() {},
        disableAudioStream() {},
        prepareAsync(onSuccess) {
          onSuccess?.();
        },
        play() {},
        getState: () => "PLAYING",
        getCurrentTime: () => 30_000,
        getDuration: () => 5_400_000,
        getTotalTrackInfo: () => [
          {
            index: 1,
            type: "AUDIO",
            extra_info: JSON.stringify({ fourCC: "AC3", language: "eng" })
          }
        ]
      }
    };

    const healthHosts = [];
    let failAll = false;
    globalThis.fetch = async (reqUrl) => {
      const u = new URL(reqUrl);
      if (u.pathname === "/health") {
        healthHosts.push(u.host);
        if (failAll || u.hostname === "127.0.0.1") {
          throw new TypeError("ERR_ADDRESS_UNREACHABLE");
        }
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
      }
      return jsonResponse(200, { ok: true });
    };

    // 1. Bridge becomes healthy on TV LAN IP (127.0.0.1 failed first)
    const h1 = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(h1.available, true);
    assert.deepEqual(healthHosts, ["127.0.0.1:8103", "198.51.100.77:8103"]);

    // 2. Simulate plugin reinstall causing sync-404 fallback: cachedHealth stays TRUE,
    //    while both vetroAudioBridgeFailures and tizenDtsAudioFailures are populated!
    PlayerController.vetroAudioBridgeFailures = new Set([`${url}|0`]);
    PlayerController.tizenDtsAudioFailures = new Set([`${url}|0`]);
    assert.equal(getCachedVetroAudioBridgeAvailability(), true);
    assert.equal(PlayerController.hasVetroAudioBridgeFailed(0), true);
    assert.equal(PlayerController.hasAnyVetroAudioBridgeFailures(), true);

    const methods60 = (
      await import("../../ui/screens/player/playerScreenMethods-60-get-audio-entries.js")
    ).createPlayerScreenMethods60();
    let renders = 0;
    const dialogScreen = {
      ...methods60,
      audioDialogVisible: false,
      subtitleDialogVisible: false,
      speedDialogVisible: false,
      sourcesPanelVisible: false,
      trackDialogCache: {},
      selectedAudioTrackIndex: 0,
      manifestAudioTracks: [],
      embeddedAudioTracks: [dtsTrack, ac3Track],
      getEmbeddedAudioTrackForAvPlayTrack: () => ac3Track,
      getEmbeddedAudioTrackByEmbeddedIndex: (idx) => [dtsTrack, ac3Track][idx] || null,
      mergeAvPlayAudioTrackMetadata: (track) => track,
      isTizenDashAudioSwitchingUnsupported: () => false,
      cancelSeekPreview() {},
      syncTrackState() {},
      applyAudioAmplification() {},
      ensureTrackDataWarmup() {},
      setControlsVisible() {},
      renderSubtitleDialog() {},
      renderAudioDialog() {
        renders += 1;
      },
      renderSpeedDialog() {},
      renderSourcesPanel() {},
      updateModalBackdrop() {},
      invalidateTrackDialogCaches() {
        this.trackDialogCache = {};
      },
      refreshTrackDialogs() {},
      rememberAudioTrackSelection() {},
      getAudioTrackPreference: () => null
    };

    // 3. Even if user clicks stale DTS entry BEFORE openAudioDialog's async refresh finishes,
    //    manual click (rememberSelection: true) MUST clear failure & route via Vetro Bridge!
    let conversionCalls = 0;
    let bridgeCalls = [];
    PlayerController.setTizenAudioTrackWithDtsConversion = () => {
      conversionCalls += 1;
      return true;
    };
    PlayerController.setVetroAudioBridgeTrack = (opts) => {
      bridgeCalls.push(opts);
      return true;
    };

    const staleFailedEntry = withTizenConvertibleAudioEntries(dialogScreen, [
      {
        id: "audio-avplay-0",
        label: "English",
        supported: true,
        selected: true,
        avplayAudioTrackIndex: 0,
        track: ac3Track
      }
    ]).find((e) => e.embeddedAudioTrackIndex === 0);
    assert.equal(staleFailedEntry.vetroLosslessBridge, false);
    assert.equal(staleFailedEntry.canTryAudioConversion, true);

    applyTizenConvertibleAudioTrack(dialogScreen, staleFailedEntry, { rememberSelection: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      bridgeCalls.length,
      1,
      "manual click must retry Vetro Bridge despite prior failure"
    );
    assert.equal(bridgeCalls[0].allowRetryAfterFailure, true);
    assert.equal(conversionCalls, 0, "must NOT fall into broken transcoder when bridge is healthy");
    assert.equal(PlayerController.hasVetroAudioBridgeFailed(0), false);

    // 4. Re-seed failures while cachedAvailability === true -> openAudioDialog MUST refresh & clear
    PlayerController.vetroAudioBridgeFailures = new Set([`${url}|0`]);
    PlayerController.tizenDtsAudioFailures = new Set([`${url}|0`]);
    dialogScreen.openAudioDialog();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(PlayerController.hasVetroAudioBridgeFailed(0), false);
    assert.equal(PlayerController.tizenDtsAudioFailures.size, 0);
    assert.ok(renders >= 2);

    // 5. After transient circuit breaker trip, lastHealthyBaseUrl (TV LAN IP) is tried FIRST on recovery
    failAll = true;
    await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);
    failAll = false;
    healthHosts.length = 0;
    const hRecover = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(hRecover.available, true);
    assert.deepEqual(
      healthHosts,
      ["198.51.100.77:8103"],
      "must prioritize lastHealthyBaseUrl (TV LAN IP) before dead 127.0.0.1 on recovery"
    );
  } finally {
    PlayerController.currentPlaybackUrl = "";
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
    PlayerController.setTizenAudioTrackWithDtsConversion = originalSetConversion;
    PlayerController.setVetroAudioBridgeTrack = originalSetBridgeTrack;
  }
});

test("Native -> Lossless deferred seek avoids duplicate stale /session/play and debounces brief buffering blips", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    let avplayTimeMs = 600_000;
    let avplayState = "PLAYING";
    const apiCalls = [];
    let releaseSeek = null;

    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      disableAudioStream() {},
      enableAudioStream() {},
      getCurrentTime: () => avplayTimeMs,
      getDuration: () => 5_400_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      seekTo(targetMs, onSuccess) {
        avplayTimeMs = targetMs - 1800; // simulate landing on keyframe 1.8 s earlier
        onSuccess?.();
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };

    globalThis.webapis = { avplay: fakeAvPlay };
    PlayerController.video = createFakeVideo();
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = "https://cdn.example/switch-sync.mkv";
    PlayerController.playRequestToken = 303;

    globalThis.fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : null;
      apiCalls.push({ path, body });
      if (path === "/session/seek" && releaseSeek) {
        const w = releaseSeek;
        releaseSeek = null;
        await w;
      }
      return jsonResponse(200, { ok: true, sessionId: "sess-sync-1" });
    };

    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = {
      token: 1,
      originalUrl: "https://cdn.example/switch-sync.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-sync-1",
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      reloadingAvPlay: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      playDispatched: false,
      buffering: false,
      bufferingReported: false,
      bufferingTimer: null,
      resumePlayback: true,
      lastPositionMs: 600_000,
      gainDb: 0,
      syncTimer: null,
      syncInFlight: false,
      controlChain: Promise.resolve(),
      controlInFlight: 0,
      consecutiveSyncFailures: 0,
      lastRttMs: 0
    };

    // 1. Simulate AVPlay deferred seek settling (which triggers seekSettled followed synchronously
    //    by startPreparedAvPlayPlayback -> notifyVetroAudioBridgePlay({ fromAutoStart: true }))
    let finishSeek;
    releaseSeek = new Promise((r) => {
      finishSeek = r;
    });
    PlayerController.notifyVetroAudioBridgeSeekStart(600_000);
    PlayerController.notifyVetroAudioBridgeSeekSettled(598_200, { success: true });
    // Immediately followed by auto-start play in same tick:
    PlayerController.notifyVetroAudioBridgePlay(null, { fromAutoStart: true });
    avplayTimeMs = 599_700;
    finishSeek();
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(
      apiCalls.filter((c) => c.path === "/session/seek").length,
      1,
      "must send exactly one /session/seek"
    );
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/play").length,
      0,
      "fromAutoStart play right after seekSettled must NOT send duplicate stale /session/play"
    );

    // 2. Brief (<200ms) buffering blip must NOT send /session/sync { buffering: true }
    apiCalls.length = 0;
    PlayerController.notifyVetroAudioBridgeBuffering(true);
    await new Promise((r) => setTimeout(r, 50));
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(
      apiCalls.filter((c) => c.path === "/session/sync" && c.body?.buffering === true).length,
      0,
      "brief <200ms buffering blip must not flush DEC1"
    );

    // 3. Sustained (>200ms) buffering MUST send buffering: true and then buffering: false on recovery
    apiCalls.length = 0;
    PlayerController.notifyVetroAudioBridgeBuffering(true);
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/sync" && c.body?.buffering === true),
      "sustained buffering must notify daemon"
    );
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      apiCalls.some((c) => c.path === "/session/sync" && c.body?.buffering === false),
      "buffering recovery must notify daemon immediately"
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("manual click on cached lossless entry bypasses open circuit breaker, protects against transient getCurrentTime()=0, and prunes redirected failure keys", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  try {
    const url = "https://cdn.example/reinstall-bypass.mkv";
    const redirectedUrl = "https://edge99.debrid.example/reinstall-bypass.mkv";
    let avplayState = "PLAYING";
    let avplayTimeMs = 420_000;
    const dtsTrack = {
      embeddedTrackIndex: 0,
      streamIndex: 1,
      codec: "A_DTS",
      language: "pol",
      title: "DTS-HD MA 5.1"
    };

    const fakeAvPlay = {
      open() {
        avplayState = "IDLE";
      },
      close() {
        avplayState = "NONE";
      },
      stop() {
        avplayState = "IDLE";
      },
      getState: () => avplayState,
      setListener() {},
      setDisplayRect() {},
      setDisplayMethod() {},
      setBufferingParam() {},
      setSilentSubtitle() {},
      disableAudioStream() {},
      enableAudioStream() {},
      getCurrentTime: () => avplayTimeMs,
      getDuration: () => 5_400_000,
      getTotalTrackInfo: () => [],
      getCurrentStreamInfo: () => [],
      play() {
        avplayState = "PLAYING";
      },
      pause() {
        avplayState = "PAUSED";
      },
      prepareAsync(onPrepared) {
        avplayState = "READY";
        onPrepared?.();
      }
    };
    globalThis.webapis = {
      network: { getIp: () => "198.51.100.88" },
      avplay: fakeAvPlay
    };
    PlayerController.video = createFakeVideo();
    PlayerController.playbackEngine = "tizen-avplay";
    PlayerController.avplayActive = true;
    PlayerController.avplayReady = true;
    PlayerController.isPlaying = true;
    PlayerController.currentPlaybackUrl = url;
    PlayerController.playRequestToken = 404;

    let bridgeDown = false;
    const openCalls = [];
    const playCalls = [];
    globalThis.fetch = async (reqUrl, init = {}) => {
      const u = new URL(reqUrl);
      const body = init.body ? JSON.parse(init.body) : null;
      if (bridgeDown || u.hostname === "127.0.0.1") {
        throw new TypeError("ECONNREFUSED");
      }
      if (u.pathname === "/health") {
        return jsonResponse(200, { ok: true, enabled: true, platformSupported: true });
      }
      if (u.pathname === "/session/open") {
        openCalls.push(body);
        return jsonResponse(200, {
          ok: true,
          sessionId: "sess-bypass-1",
          track: { codecName: "dca", channels: 6 }
        });
      }
      if (u.pathname === "/session/play") {
        playCalls.push(body);
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { ok: true });
    };

    // 1. Bridge becomes healthy on LAN IP, then goes down briefly -> trips circuit breaker
    const h0 = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(h0.available, true);
    bridgeDown = true;
    const hDown = await checkVetroAudioBridgeHealth({ force: true });
    assert.equal(hDown.available, false);
    assert.equal(getCachedVetroAudioBridgeAvailability(), false);

    // 2. Plugin is back up, but circuit breaker is still open AND user clicks a cached
    //    vetroLosslessBridge:true DTS entry -> must bypass circuit breaker and open cleanly!
    bridgeDown = false;
    PlayerController.tizenDtsAudioFailures = new Set([`${redirectedUrl}|0`]);
    assert.equal(PlayerController.hasAnyVetroAudioBridgeFailures(), true);

    const screen = {
      embeddedAudioTracks: [dtsTrack],
      getEmbeddedAudioTrackByEmbeddedIndex: () => dtsTrack,
      getEmbeddedAudioTrackForAvPlayTrack: () => null,
      invalidateTrackDialogCaches() {},
      refreshTrackDialogs() {},
      rememberAudioTrackSelection() {},
      getAudioTrackPreference: () => null
    };
    const cachedEntry = {
      id: "audio-embedded-0",
      embeddedAudioTrackIndex: 0,
      supported: true,
      vetroLosslessBridge: true,
      canTryAudioConversion: false,
      track: dtsTrack
    };

    const applied = applyTizenConvertibleAudioTrack(screen, cachedEntry, {
      rememberSelection: true
    });
    assert.equal(applied, true);
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(
      openCalls.length,
      1,
      "manual click must bypass open circuit breaker on /session/open"
    );
    assert.equal(PlayerController.isVetroAudioBridgeActive(), true);
    assert.equal(
      PlayerController.tizenDtsAudioFailures.size,
      0,
      "redirected URL failure key for track 0 must be pruned on manual retry/open"
    );

    // 3. Transient avplay.getCurrentTime() === 0 while !avplayReady must NOT rewind /session/play to 0!
    PlayerController.vetroAudioBridgeState.lastPositionMs = 420_000;
    PlayerController.vetroAudioBridgeState.playDispatched = false;
    PlayerController.avplayReady = false;
    avplayTimeMs = 0;
    playCalls.length = 0;
    PlayerController.notifyVetroAudioBridgePlay(null, { fromAutoStart: true });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(playCalls.length, 1);
    assert.equal(
      playCalls[0].positionMs,
      420_000,
      "transient getCurrentTime()=0 while AVPlay is not ready must preserve fallback positionMs"
    );
  } finally {
    PlayerController.currentPlaybackUrl = "";
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
  }
});

test("fallbackFromBridge delays AVPlay DEC0 reload only when /session/stop is unconfirmed and aborts on teardown", async () => {
  const originalFetch = globalThis.fetch;
  const originalVideo = PlayerController.video;
  const originalEnvOverride = globalThis.__NUVIO_ENV__;
  const originalDrainOverride = globalThis.__NUVIO_VETRO_UNCONFIRMED_STOP_WAIT_MS__;
  const originalPlayWithAvPlay = PlayerController.playWithAvPlay;
  const originalGetAvPlay = PlayerController.getAvPlay;

  const resetLocal = () => {
    PlayerController.stopVetroAudioBridge({ resetFailures: true });
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = false;
    PlayerController.vetroAudioBridgeDisabledForNextAvPlay = false;
    PlayerController.playbackEngine = "native";
    PlayerController.avplayActive = false;
    PlayerController.avplayReady = false;
    PlayerController.isPlaying = false;
    PlayerController.destroyed = false;
    resetVetroAudioBridgeCircuitBreaker();
  };

  try {
    globalThis.__NUVIO_ENV__ = { AUDIO_BRIDGE_URL: "http://127.0.0.1:8103" };
    globalThis.__NUVIO_VETRO_UNCONFIRMED_STOP_WAIT_MS__ = 120;

    let openTimes = [];
    let stopMode = "fail"; // "ok" | "fail"
    const setupFakeAvPlay = () => {
      openTimes = [];
      let listener = null;
      const video = createFakeVideo();
      PlayerController.video = video;
      PlayerController.playbackEngine = "tizen-avplay";
      PlayerController.avplayActive = true;
      PlayerController.avplayReady = true;
      PlayerController.isPlaying = true;
      PlayerController.destroyed = false;
      PlayerController.playRequestToken = 700;
      PlayerController.getAvPlay = () => ({
        open() {
          openTimes.push(Date.now());
        },
        close() {},
        setListener(l) {
          listener = l;
        },
        prepareAsync(onSuccess) {
          setTimeout(() => {
            onSuccess?.();
            video.dispatchEvent({ type: "loadedmetadata" });
            listener?.oncurrentplaytime?.(1000);
            video.dispatchEvent({ type: "playing" });
          }, 5);
        },
        play() {},
        pause() {},
        getState: () => "PLAYING",
        getCurrentTime: () => 12_000,
        getTotalTrackInfo: () => []
      });
      PlayerController.playWithAvPlay = (url) => {
        PlayerController.getAvPlay().open(url);
        PlayerController.getAvPlay().prepareAsync();
        return true;
      };
    };

    globalThis.fetch = async (reqUrl) => {
      const u = new URL(reqUrl);
      if (u.pathname === "/session/stop") {
        if (stopMode === "ok") {
          return jsonResponse(200, { ok: true, alsaRestored: true });
        }
        throw new TypeError("ECONNREFUSED");
      }
      if (u.pathname === "/session/sync") {
        throw new TypeError("ECONNREFUSED");
      }
      return jsonResponse(200, { ok: true });
    };

    const makeActiveState = (sid) => ({
      token: 1,
      originalUrl: "https://cdn.example/truehd-drain.mkv",
      headers: {},
      sourceType: "video/x-matroska",
      embeddedIndex: 0,
      streamIndex: 1,
      tracks: [{ embeddedTrackIndex: 0, streamIndex: 1, codec: "A_TRUEHD" }],
      sessionId: sid,
      baseUrl: "http://127.0.0.1:8103",
      openRequested: true,
      active: true,
      preparing: false,
      reloadingAvPlay: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: false,
      buffering: true,
      bufferingReported: true,
      resumePlayback: true,
      lastPositionMs: 12_000,
      gainDb: 0,
      consecutiveSyncFailures: 4,
      syncTimer: null,
      controlChain: Promise.resolve()
    });

    const waitForCondition = async (pred, timeoutMs = 600) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (pred()) return true;
        await new Promise((r) => setTimeout(r, 10));
      }
      return pred();
    };

    // 1. Confirmed /session/stop (200 OK) reloads AVPlay immediately without waiting 120 ms
    setupFakeAvPlay();
    stopMode = "ok";
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = makeActiveState("sess-stop-ok");
    const tOkStart = Date.now();
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    const okOpened = await waitForCondition(() => openTimes.length === 1);
    assert.equal(okOpened, true, "confirmed /session/stop must reload AVPlay");
    assert.ok(
      openTimes[0] - tOkStart < 80,
      `confirmed /session/stop should reload immediately (elapsed=${openTimes[0] - tOkStart}ms)`
    );
    await new Promise((r) => setTimeout(r, 25));

    // 2. Unconfirmed /session/stop (ECONNREFUSED) waits the full DEC1 drain window before opening DEC0 AVPlay
    resetLocal();
    setupFakeAvPlay();
    stopMode = "fail";
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = makeActiveState("sess-stop-fail");
    const tFailStart = Date.now();
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(openTimes.length, 0, "must not open DEC0 AVPlay before DEC1 drain window expires");
    const failOpened = await waitForCondition(() => openTimes.length === 1, 600);
    assert.equal(failOpened, true, "must reload AVPlay after DEC1 drain window");
    assert.ok(
      openTimes[0] - tFailStart >= 100,
      `unconfirmed /session/stop must wait >=100ms before DEC0 reload (elapsed=${openTimes[0] - tFailStart}ms)`
    );
    await new Promise((r) => setTimeout(r, 25));

    // 3. Controller teardown during unconfirmed drain wait aborts reloadAvPlayForBridge cleanly
    resetLocal();
    setupFakeAvPlay();
    stopMode = "fail";
    PlayerController.vetroAudioBridgeAvPlayAudioDisabled = true;
    PlayerController.vetroAudioBridgeState = makeActiveState("sess-stop-abort");
    PlayerController.notifyVetroAudioBridgeBuffering(false);
    await new Promise((r) => setTimeout(r, 30));
    PlayerController.destroyed = true;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(openTimes.length, 0, "destroyed controller must abort pending DEC0 AVPlay reload");
  } finally {
    PlayerController.currentPlaybackUrl = "";
    resetLocal();
    PlayerController.playWithAvPlay = originalPlayWithAvPlay;
    PlayerController.getAvPlay = originalGetAvPlay;
    globalThis.fetch = originalFetch;
    PlayerController.video = originalVideo;
    globalThis.__NUVIO_ENV__ = originalEnvOverride;
    if (originalDrainOverride === undefined) {
      delete globalThis.__NUVIO_VETRO_UNCONFIRMED_STOP_WAIT_MS__;
    } else {
      globalThis.__NUVIO_VETRO_UNCONFIRMED_STOP_WAIT_MS__ = originalDrainOverride;
    }
  }
});

test("notifyVetroAudioBridgeSeekStart sends /session/seek-start on paused/chained/buffered seeks, caches legacy 404 'Not found' per baseUrl, and never falls back on session-expired 404", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalGetAvPlayState = PlayerController.getAvPlayState;
  const originalIsPlaying = PlayerController.isPlaying;
  try {
    let avplayState = "PAUSED";
    PlayerController.getAvPlayState = () => avplayState;
    PlayerController.isPlaying = false;
    globalThis.webapis = { avplay: { getState: () => avplayState } };

    const calls = [];
    let seekStartMode = "ok";
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      calls.push({ baseUrl: u.origin, path: u.pathname, body });
      if (u.pathname === "/session/seek-start") {
        if (seekStartMode === "legacy-404") {
          return jsonResponse(404, { ok: false, error: "Not found" });
        }
        if (seekStartMode === "no-matching-session") {
          return jsonResponse(404, { ok: false, error: "No matching session" });
        }
        if (seekStartMode === "no-active-daemon") {
          return jsonResponse(404, { ok: false, error: "No active daemon session" });
        }
      }
      return jsonResponse(200, { ok: true, sessionId: body.sessionId });
    };

    const makeState = (baseUrl, overrides = {}) => ({
      token: 1,
      originalUrl: "https://cdn.example/preseek.mkv",
      headers: {},
      embeddedIndex: 0,
      sessionId: "sess-preseek-1",
      baseUrl,
      openRequested: true,
      active: true,
      preparing: false,
      reloadingAvPlay: false,
      switchingTrack: false,
      fallingBack: false,
      cancelled: false,
      paused: true,
      playDispatched: false,
      seekPaused: false,
      buffering: false,
      bufferingReported: false,
      lastPositionMs: 10_000,
      gainDb: 0,
      syncTimer: null,
      controlChain: Promise.resolve(),
      ...overrides
    });

    // 1. Modern bridge: paused, chained, and buffered seeks all dispatch /session/seek-start
    PlayerController.vetroAudioBridgeState = makeState("http://127.0.0.1:8103", {
      paused: true,
      playDispatched: false
    });
    PlayerController.notifyVetroAudioBridgeSeekStart(45_000);
    PlayerController.notifyVetroAudioBridgeSeekStart(90_000);
    PlayerController.vetroAudioBridgeState.buffering = true;
    PlayerController.vetroAudioBridgeState.bufferingReported = true;
    PlayerController.notifyVetroAudioBridgeSeekStart(120_000);
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(
      calls.map((c) => [c.path, c.body.targetMs]),
      [
        ["/session/seek-start", 45_000],
        ["/session/seek-start", 90_000],
        ["/session/seek-start", 120_000]
      ],
      "paused, chained, and buffered seeks must all pre-seek via /session/seek-start"
    );

    // reloadingAvPlay=true skips seek-start
    calls.length = 0;
    PlayerController.vetroAudioBridgeState.reloadingAvPlay = true;
    PlayerController.notifyVetroAudioBridgeSeekStart(150_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.length, 0, "reloadingAvPlay must skip /session/seek-start");

    // 2. Session-expired 404 ('No matching session' / 'No active daemon session') does NOT cache unsupported and does NOT fall back to /session/pause
    calls.length = 0;
    seekStartMode = "no-matching-session";
    const rExpired1 = await seekStartVetroAudioSession("sess-expired", 50_000, {
      fallbackToPause: true,
      preferredBaseUrl: "http://127.0.0.1:8103"
    });
    assert.equal(rExpired1.status, 404);
    assert.equal(
      calls.filter((c) => c.path === "/session/pause").length,
      0,
      "No matching session must NOT fall back to /session/pause"
    );

    seekStartMode = "no-active-daemon";
    const rExpired2 = await seekStartVetroAudioSession("sess-expired", 60_000, {
      fallbackToPause: true,
      preferredBaseUrl: "http://127.0.0.1:8103"
    });
    assert.equal(rExpired2.status, 404);
    assert.equal(
      calls.filter((c) => c.path === "/session/seek-start").length,
      2,
      "session-expired 404 must NOT cache seekStartUnsupported"
    );
    assert.equal(calls.filter((c) => c.path === "/session/pause").length, 0);

    // 3. Legacy bridge 404 ('Not found'):
    //    - Paused seek (fallbackToPause=false) caches seekStartUnsupported for that baseUrl WITHOUT falling back to /session/pause
    //    - Subsequent paused seek skips /session/seek-start completely
    //    - Playing seek (fallbackToPause=true) skips /session/seek-start and goes straight to /session/pause
    //    - A different baseUrl still tries /session/seek-start
    calls.length = 0;
    seekStartMode = "legacy-404";
    PlayerController.vetroAudioBridgeState = makeState("http://127.0.0.1:8103", {
      paused: true,
      playDispatched: false
    });
    PlayerController.notifyVetroAudioBridgeSeekStart(70_000);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(
      calls.map((c) => c.path),
      ["/session/seek-start"],
      "paused legacy 404 caches unsupported without falling back to /session/pause"
    );

    // Subsequent paused seek on cached unsupported baseUrl -> zero network calls
    calls.length = 0;
    PlayerController.notifyVetroAudioBridgeSeekStart(80_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      calls.length,
      0,
      "cached seekStartUnsupported + daemonAlreadyPausedBeforeStart must skip network call"
    );

    // Playing seek on same cached unsupported baseUrl -> directly calls /session/pause without retrying /session/seek-start
    calls.length = 0;
    avplayState = "PLAYING";
    PlayerController.isPlaying = true;
    PlayerController.vetroAudioBridgeState = makeState("http://127.0.0.1:8103", {
      paused: false,
      playDispatched: true
    });
    PlayerController.notifyVetroAudioBridgeSeekStart(85_000);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(
      calls.map((c) => [c.path, c.body.positionMs]),
      [["/session/pause", 85_000]],
      "playing seek on cached legacy baseUrl goes directly to /session/pause"
    );

    // Chained seek right after playing seek on cached legacy baseUrl -> skipped (no duplicate /session/pause)
    calls.length = 0;
    PlayerController.notifyVetroAudioBridgeSeekStart(95_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      calls.length,
      0,
      "chained seek on cached legacy baseUrl skips duplicate /session/pause"
    );

    // Different baseUrl is NOT poisoned by 127.0.0.1 cache -> tries /session/seek-start and falls back on 404 when playing
    calls.length = 0;
    PlayerController.vetroAudioBridgeState = makeState("http://198.51.100.42:8103", {
      paused: false,
      playDispatched: true
    });
    PlayerController.notifyVetroAudioBridgeSeekStart(105_000);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(
      calls.map((c) => [c.baseUrl, c.path]),
      [
        ["http://198.51.100.42:8103", "/session/seek-start"],
        ["http://198.51.100.42:8103", "/session/pause"]
      ],
      "seekStartUnsupported cache is scoped per baseUrl and falls back to /session/pause when playing"
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.getAvPlayState = originalGetAvPlayState;
    PlayerController.isPlaying = originalIsPlaying;
  }
});

test("scheduleSyncLoop uses 500 ms interval immediately when playDispatched is true even before controller.isPlaying settles", async () => {
  resetAll();
  const originalFetch = globalThis.fetch;
  const originalIsPlaying = PlayerController.isPlaying;
  const originalGetAvPlayState = PlayerController.getAvPlayState;
  const syncTimestamps = [];

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/session/play") || u.endsWith("/session/sync")) {
      if (u.endsWith("/session/sync")) {
        syncTimestamps.push(Date.now());
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, sessionId: "sess-sync-fast" })
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    PlayerController.isPlaying = false;
    PlayerController.startupAudioGateActive = false;
    PlayerController.getAvPlayState = () => "PLAYING";
    PlayerController.vetroAudioBridgeState = {
      sessionId: "sess-sync-fast",
      active: true,
      cancelled: false,
      fallingBack: false,
      preparing: false,
      reloadingAvPlay: false,
      paused: false,
      seekPaused: false,
      playDispatched: false,
      buffering: false,
      bufferingReported: false,
      baseUrl: "http://127.0.0.1:8103",
      lastPositionMs: 10_000,
      controlInFlight: 0,
      controlChain: Promise.resolve(),
      syncTimer: null
    };

    PlayerController.notifyVetroAudioBridgePlay(10_000);
    await new Promise((r) => setTimeout(r, 700));
    assert.ok(
      syncTimestamps.length >= 1,
      `expected 500 ms playing sync tick after playDispatched even with controller.isPlaying=false; got ${syncTimestamps.length}`
    );
  } finally {
    resetAll();
    globalThis.fetch = originalFetch;
    PlayerController.isPlaying = originalIsPlaying;
    PlayerController.getAvPlayState = originalGetAvPlayState;
  }
});
