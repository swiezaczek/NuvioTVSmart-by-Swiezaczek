import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};
if (!globalThis.window) {
  globalThis.window = globalThis;
}
if (!globalThis.navigator) {
  globalThis.navigator = { userAgent: "Mozilla/5.0" };
}
if (!globalThis.document) {
  globalThis.document = {
    createElement: () => ({
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      style: {},
      classList: { add() {}, remove() {}, toggle() {} }
    }),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
}

const { Platform } = await import("../../../platform/index.js");
const { Environment } = await import("../../../platform/environment.js");
const { Router } = await import("../../navigation/router.js");
const { PlayerController } = await import("../../../core/player/playerController.js");
const { PlayerSettingsStore } = await import("../../../data/local/playerSettingsStore.js");
const { localMediaTracksRepository } =
  await import("../../../data/repository/localMediaTracksRepository.js");
const { streamRepository } = await import("../../../data/repository/streamRepository.js");
const { watchProgressRepository } =
  await import("../../../data/repository/watchProgressRepository.js");
const { createPlayerScreenMethods07 } =
  await import("./playerScreenMethods-07-build-subtitle-lookup-context.js");
const { createPlayerScreenMethods11 } =
  await import("./playerScreenMethods-11-release-current-engine-fs-stream-best-effort.js");
const { createPlayerScreenMethods24 } =
  await import("./playerScreenMethods-24-open-next-episode-stream-picker.js");
const { createPlayerScreenMethods30 } =
  await import("./playerScreenMethods-30-schedule-buffering-spinner-refresh.js");
const { createPlayerScreenMethods34 } =
  await import("./playerScreenMethods-34-play-stream-by-url.js");
const { createPlayerScreenMethods39 } =
  await import("./playerScreenMethods-39-refresh-track-dialogs.js");
const { createPlayerScreenMethods40 } =
  await import("./playerScreenMethods-40-wait-for-initial-embedded-track-bootstrap.js");
const { createPlayerScreenMethods46 } =
  await import("./playerScreenMethods-46-schedule-html-subtitle-overlay-render.js");
const { createPlayerScreenMethods47 } =
  await import("./playerScreenMethods-47-sync-track-state.js");
const { createPlayerScreenMethods48 } =
  await import("./playerScreenMethods-48-get-subtitle-entries.js");
const { createPlayerScreenMethods49 } =
  await import("./playerScreenMethods-49-collect-subtitle-option-items.js");
const { createPlayerScreenMethods50 } =
  await import("./playerScreenMethods-50-scroll-subtitle-rail-node-into-view.js");
const { createPlayerScreenMethods51 } =
  await import("./playerScreenMethods-51-get-startup-preferred-subtitle-language-targets.js");
const { createPlayerScreenMethods52 } =
  await import("./playerScreenMethods-52-apply-startup-audio-fallback.js");
const { createPlayerScreenMethods54 } =
  await import("./playerScreenMethods-54-apply-subtitle-entry.js");
const { createPlayerScreenMethods55 } =
  await import("./playerScreenMethods-55-apply-fallback-addon-subtitle.js");
const { createPlayerVideoEventHandlers } = await import("./playerVideoEventHandlers.js");
const { createStreamScreenMethods10 } =
  await import("../stream/streamScreenMethods-10-play-stream.js");

function snapshotOverrides(targets) {
  const saved = targets.map(([obj, keys]) => [obj, keys.map((key) => [key, obj[key]])]);
  return () => {
    for (const [obj, entries] of saved) {
      for (const [key, value] of entries) {
        obj[key] = value;
      }
    }
  };
}

function createRealSubtitlePlayer(overrides = {}) {
  const player = {
    ...createPlayerScreenMethods07(),
    ...createPlayerScreenMethods11(),
    ...createPlayerScreenMethods39(),
    ...createPlayerScreenMethods40(),
    ...createPlayerScreenMethods46(),
    ...createPlayerScreenMethods47(),
    ...createPlayerScreenMethods48(),
    ...createPlayerScreenMethods49(),
    ...createPlayerScreenMethods50(),
    ...createPlayerScreenMethods51(),
    ...createPlayerScreenMethods52(),
    ...createPlayerScreenMethods54(),
    ...createPlayerScreenMethods55(),
    params: {
      itemId: "tmdb:series:1396",
      itemType: "series",
      season: 1,
      episode: 2,
      playerTitle: "Breaking Bad",
      playerReleaseYear: "2008"
    },
    playerRouteActive: true,
    activePlaybackUrl: "https://cdn.example.test/episode-2.mkv",
    subtitleDialogTab: "builtIn",
    subtitleDialogVisible: false,
    subtitleDialogSession: null,
    subtitleOptionFocusMemory: new Map(),
    subtitleRenderMode: "native",
    subtitleDelayMs: 0,
    subtitleSelectionToken: 0,
    subtitleSelectionTimer: null,
    subtitleLoading: false,
    embeddedSubtitleLoading: false,
    embeddedAudioLoading: false,
    manifestLoading: false,
    trackDiscoveryInProgress: false,
    trackDiscoveryDeadline: 0,
    startupTrackPreferenceReady: true,
    startupAudioPreferenceApplied: true,
    startupAudioPreferenceApplying: false,
    startupSubtitlePreferenceApplied: false,
    startupSubtitlePreferenceApplying: false,
    startupSubtitleRestoring: false,
    startupAudioPreferenceRetryDeadline: 0,
    pendingWebOsAudioSelection: null,
    rememberedSubtitleTrackPreference: null,
    subtitles: [],
    embeddedSubtitleTracks: [],
    embeddedAudioTracks: [],
    manifestAudioTracks: [],
    manifestSubtitleTracks: [],
    selectedSubtitleTrackIndex: -1,
    selectedEmbeddedSubtitleTrackIndex: -1,
    selectedAddonSubtitleId: null,
    selectedManifestSubtitleTrackId: null,
    failedStartupAddonSubtitleIds: new Set(),
    startupAddonSubtitleFailureCount: 0,
    startupAddonSubtitleFallbackExhausted: false,
    builtInSubtitleCount: 0,
    externalTrackNodes: [],
    externalSubtitleObjectUrls: [],
    bitmapSubtitleTrack: null,
    webOsEmbeddedTextSubtitleTrack: null,
    webOsEmbeddedTextSubtitleUsingHtml: false,
    htmlSubtitleCues: [],
    htmlSubtitleSelectedId: null,
    trackDialogCache: {},
    currentEngineFsStream: null,
    getCurrentStreamCandidate: () => null,
    getUnavailableTrackMessage: () => "Unavailable",
    getVideoTextTrackList: () => [],
    getVideoAudioTrackList: () => [],
    getAudioEntries: () => [],
    dedupeBuiltInSubtitleTracks: (tracks) => tracks,
    isTizenDashSubtitleSwitchingUnsupported: () => false,
    mergeAvPlaySubtitleTrackMetadata: (track) => track,
    getEmbeddedSubtitleTrackForAvPlayTrack: () => null,
    getActiveSubtitleSelectionKey: () => "",
    resetAutomaticSubtitleSyncState() {},
    resetSubtitleDelayAfterSelectionChange() {},
    clearMountedExternalSubtitleTracks() {},
    clearHtmlSubtitleOverlay() {},
    destroyAssSubtitleRenderer() {},
    clearBitmapSubtitleOverlay() {},
    clearWebOsEmbeddedTextSubtitleOverlay() {},
    clearEmbeddedSubtitleCueRefreshTimers() {},
    refreshSubtitleCueStyles() {},
    renderControlButtons() {},
    renderSubtitleDialog() {},
    renderAudioDialog() {},
    rememberSubtitleTrackSelection() {},
    getPlaybackCurrentSeconds: () => 5,
    loadWebOsEmbeddedTextSubtitleWindow: async () => true,
    applyBitmapEmbeddedSubtitleTrack() {
      return false;
    },
    resolveTizenAvPlaySubtitleUrl: async (url) => url,
    applyTvHtmlAddonSubtitle: async () => false,
    maybeRunAutomaticSubtitleSync() {},
    ...overrides
  };
  return player;
}

test("Fix 1: playNextEpisode preserves playerReleaseYear/year and streamScreen falls back to playerReleaseYear", async () => {
  const restore = snapshotOverrides([
    [Router, ["navigate", "getCurrent"]],
    [PlayerController, ["flushCurrentProgress", "pushProgressIfDue"]],
    [PlayerSettingsStore, ["get"]],
    [streamRepository, ["setLocalPluginSearchPaused"]],
    [watchProgressRepository, ["getResumeByContentId"]]
  ]);
  try {
    const navigated = [];
    Router.navigate = async (route, params, options) => {
      navigated.push({ route, params, options });
    };
    Router.getCurrent = () => "stream";
    PlayerController.flushCurrentProgress = async () => {};
    PlayerController.pushProgressIfDue = () => {};
    PlayerSettingsStore.get = () => ({
      streamAutoPlayMode: "FIRST_STREAM",
      autoplayNextEpisode: true
    });
    streamRepository.setLocalPluginSearchPaused = () => {};
    watchProgressRepository.getResumeByContentId = async () => null;

    const m24 = createPlayerScreenMethods24();
    const m07 = createPlayerScreenMethods07();
    const player = {
      ...m24,
      ...m07,
      params: {
        itemId: "tmdb:series:999",
        itemType: "series",
        playerTitle: "Custom Catalog Show",
        playerReleaseYear: "2021",
        videoId: "tmdb:series:999:1:1",
        season: 1,
        episode: 1
      },
      episodes: [
        { id: "tmdb:series:999:1:1", season: 1, episode: 1, title: "Pilot" },
        { id: "tmdb:series:999:1:2", season: 1, episode: 2, title: "Second" }
      ],
      nextEpisodeLaunchToken: 0,
      nextEpisodeLaunching: false,
      consecutiveAutoPlayCount: 0,
      contentLanguage: "en",
      resolveNextEpisodeInfo: () => ({
        videoId: "tmdb:series:999:1:2",
        season: 1,
        episode: 2,
        episodeTitle: "Second",
        episodeLabel: "S1E2",
        hasAired: true
      }),
      renderNextEpisodeCard() {},
      resolveNextEpisodeStreamByAutoPlayPolicy: async () => ({
        streamItems: [{ id: "s1", url: "https://cdn.example.test/ep2.mkv" }],
        selectedStream: { id: "s1", url: "https://cdn.example.test/ep2.mkv" }
      }),
      isNextEpisodeLaunchActive: () => true,
      runNextEpisodeCountdown: async () => true,
      updateLoadingVisibility() {},
      refreshLoadingOverlayPresentation() {},
      setControlsVisible() {},
      releaseCurrentEngineFsStreamBestEffort() {},
      getPlaybackSourceContext: () => ({ addonId: "a1" }),
      buildDetailRouteParamsFromPlayer: () => ({ returnHomeOnBack: false }),
      getCurrentStreamCandidate: () => null
    };

    const ok = await player.playNextEpisode();
    assert.equal(ok, true);
    assert.equal(navigated.length, 1);
    assert.equal(navigated[0].route, "player");
    assert.equal(navigated[0].params.playerReleaseYear, "2021");
    assert.equal(navigated[0].params.year, "2021");

    const ep2Lookup = createRealSubtitlePlayer({
      params: navigated[0].params
    }).buildSubtitleLookupContext();
    assert.equal(ep2Lookup.year, "2021");

    // streamScreenMethods-10 fallback to params.playerReleaseYear when params.year is absent.
    navigated.length = 0;
    const streamScreen = {
      ...createStreamScreenMethods10(),
      loadToken: 1,
      params: {
        itemId: "tmdb:movie:550",
        itemType: "movie",
        playerTitle: "Fight Club",
        playerReleaseYear: "1999"
      },
      cancelAutoPlayCountdown() {},
      cancelAutoPlaySelectionWait() {},
      getFilteredStreams: () => [{ id: "st-1", url: "https://cdn.example.test/movie.mkv" }],
      getBackdropUrl: () => null
    };
    await streamScreen.playStream("st-1");
    assert.equal(navigated.length, 1);
    assert.equal(navigated[0].params.playerReleaseYear, "1999");
  } finally {
    restore();
  }
});

test("Fix 2A + 6: Tizen AVPlay pre-selected default TEXT track still activates native, SubRip, and VobSub renderers, and teardown resets sync state", () => {
  const restore = snapshotOverrides([
    [Platform, ["isTizen", "isWebOS"]],
    [Environment, ["isTizen", "isWebOS"]],
    [PlayerSettingsStore, ["get"]],
    [
      PlayerController,
      [
        "getAvPlay",
        "isUsingAvPlay",
        "getAvPlayState",
        "avplayActive",
        "avplayAudioTracks",
        "avplaySubtitleTracks",
        "selectedAvPlaySubtitleTrackIndex",
        "pendingAvPlaySubtitleTrackIndex",
        "pendingAvPlaySubtitleReactivation",
        "desiredAvPlaySubtitleTrackIndex",
        "desiredAvPlaySubtitleTrackUntil",
        "avplaySubtitlesSilent",
        "avplayNativeSubtitleRendering",
        "avplaySubtitleRenderMode",
        "avplaySubtitleKeepSilent",
        "avplayTrackSyncAt",
        "avplayTotalTracksSignature",
        "avplayCachedAudioTracks",
        "avplayCachedSubtitleTracks",
        "avplayExternalSubtitlePath",
        "emitVideoEvent",
        "reapplyTizenAvPlayDisplayRect"
      ]
    ]
  ]);
  try {
    Platform.isTizen = () => true;
    Platform.isWebOS = () => false;
    Environment.isTizen = () => true;
    Environment.isWebOS = () => false;
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "off" }
    });

    const avplayCalls = [];
    let avplayState = "PLAYING";
    const fakeAvPlay = {
      getState: () => avplayState,
      setSilentSubtitle: (flag) => avplayCalls.push(["setSilentSubtitle", flag]),
      setSelectTrack: (type, index) => avplayCalls.push(["setSelectTrack", type, index]),
      stop: () => avplayCalls.push(["stop"]),
      close: () => avplayCalls.push(["close"]),
      setListener: () => {},
      getTotalTrackInfo: () => [
        { type: "AUDIO", index: 1, language: "eng" },
        { type: "TEXT", index: 4, language: "pol" }
      ],
      getCurrentStreamInfo: () => [
        { type: "AUDIO", index: 1 },
        { type: "TEXT", index: 4 }
      ]
    };

    PlayerController.getAvPlay = () => fakeAvPlay;
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.getAvPlayState = () => avplayState;
    PlayerController.emitVideoEvent = () => {};
    PlayerController.reapplyTizenAvPlayDisplayRect = () => {};

    // First verify Fix 6: teardownAvPlay resets avplayTrackSyncAt, cached track refs/signature, and avplaySubtitleKeepSilent.
    PlayerController.avplayActive = true;
    PlayerController.avplayTrackSyncAt = Date.now();
    PlayerController.avplayTotalTracksSignature = "ep1-sig";
    PlayerController.avplayCachedAudioTracks = [{ avplayTrackIndex: 1 }];
    PlayerController.avplayCachedSubtitleTracks = [{ avplayTrackIndex: 4 }];
    PlayerController.avplaySubtitleKeepSilent = true;
    PlayerController.teardownAvPlay();
    assert.equal(PlayerController.avplayTrackSyncAt, 0);
    assert.equal(PlayerController.avplayTotalTracksSignature, null);
    assert.equal(PlayerController.avplayCachedAudioTracks, null);
    assert.equal(PlayerController.avplayCachedSubtitleTracks, null);
    assert.equal(PlayerController.avplaySubtitleKeepSilent, false);

    // Before Episode 2 syncs tracks, shouldUseEmbeddedSubtitleTracks must wait (avplayTrackSyncAt === 0).
    const preSyncPlayer = createRealSubtitlePlayer({
      embeddedSubtitleTracks: [{ codec: "S_TEXT/ASS", bitmapSubtitle: false }]
    });
    assert.equal(preSyncPlayer.shouldUseEmbeddedSubtitleTracks(), false);

    // Episode 2 AVPlay opens and pre-selects TEXT track 4 (Polish), while avplayNativeSubtitleRendering is still false.
    avplayCalls.length = 0;
    PlayerController.avplayActive = true;
    PlayerController.syncAvPlayTrackInfo({ force: true });
    assert.equal(PlayerController.selectedAvPlaySubtitleTrackIndex, 4);
    assert.equal(PlayerController.avplayNativeSubtitleRendering, false);

    const nativePlayer = createRealSubtitlePlayer({ subtitleRenderMode: "native" });
    nativePlayer.syncTrackState();
    assert.equal(nativePlayer.selectedSubtitleTrackIndex, 4);
    const appliedNative = nativePlayer.applyStartupSubtitlePreference();
    assert.equal(appliedNative, true);
    assert.equal(nativePlayer.startupSubtitlePreferenceApplied, true);
    assert.equal(PlayerController.avplayNativeSubtitleRendering, true);
    assert.deepEqual(
      avplayCalls.filter(([name]) => name === "setSelectTrack" || name === "setSilentSubtitle"),
      [
        ["setSilentSubtitle", true],
        ["setSelectTrack", "TEXT", 4],
        ["setSilentSubtitle", false]
      ]
    );

    // Deferred READY -> PLAYING path: pendingAvPlaySubtitleReactivation must be armed so PLAYING runs setSelectTrack.
    PlayerController.teardownAvPlay();
    avplayCalls.length = 0;
    avplayState = "READY";
    PlayerController.avplayActive = true;
    PlayerController.syncAvPlayTrackInfo({ force: true });
    const deferredPlayer = createRealSubtitlePlayer({
      subtitleRenderMode: "native",
      rememberedSubtitleTrackPreference: { type: "INTERNAL", language: "pl", name: "Polish" }
    });
    deferredPlayer.syncTrackState();
    assert.equal(deferredPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(PlayerController.pendingAvPlaySubtitleTrackIndex, 4);
    assert.equal(PlayerController.pendingAvPlaySubtitleReactivation, true);
    avplayState = "PLAYING";
    assert.equal(PlayerController.applyPendingAvPlaySubtitleTrackSelection(), true);
    assert.equal(PlayerController.avplayNativeSubtitleRendering, true);
    assert.ok(
      avplayCalls.some(
        ([name, type, idx]) => name === "setSelectTrack" && type === "TEXT" && idx === 4
      )
    );

    // SubRip embedded track pre-selected by AVPlay: must activate HTML extractor + html renderMode.
    PlayerController.teardownAvPlay();
    avplayCalls.length = 0;
    avplayState = "PLAYING";
    PlayerController.avplayActive = true;
    PlayerController.syncAvPlayTrackInfo({ force: true });
    const subripTrack = {
      id: "embedded-subtitle-0",
      embeddedTrackIndex: 0,
      codec: "S_TEXT/UTF8",
      language: "pl",
      sourceTrackOrdinal: 0
    };
    let extractorWindowCalls = 0;
    const subripPlayer = createRealSubtitlePlayer({
      embeddedSubtitleTracks: [subripTrack],
      getEmbeddedSubtitleTrackForAvPlayTrack: () => subripTrack,
      loadWebOsEmbeddedTextSubtitleWindow: async () => {
        extractorWindowCalls += 1;
        return true;
      }
    });
    subripPlayer.syncTrackState();
    assert.equal(subripPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(subripPlayer.webOsEmbeddedTextSubtitleTrack, subripTrack);
    assert.equal(extractorWindowCalls, 1);
    assert.equal(PlayerController.avplaySubtitleRenderMode, "html");

    // VobSub embedded track pre-selected by AVPlay: must activate bitmap decoder.
    PlayerController.teardownAvPlay();
    avplayState = "PLAYING";
    PlayerController.avplayActive = true;
    PlayerController.syncAvPlayTrackInfo({ force: true });
    const vobsubTrack = {
      id: "embedded-subtitle-0",
      embeddedTrackIndex: 0,
      bitmapSubtitle: true,
      bitmapSubtitleFormat: "vobsub",
      language: "pl"
    };
    let bitmapActivated = 0;
    const vobsubPlayer = createRealSubtitlePlayer({
      embeddedSubtitleTracks: [vobsubTrack],
      getEmbeddedSubtitleTrackForAvPlayTrack: () => vobsubTrack,
      applyBitmapEmbeddedSubtitleTrack(track) {
        bitmapActivated += 1;
        this.bitmapSubtitleTrack = track;
        return true;
      }
    });
    vobsubPlayer.syncTrackState();
    assert.equal(vobsubPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(bitmapActivated, 1);
    assert.equal(vobsubPlayer.bitmapSubtitleTrack, vobsubTrack);

    // Waiting while embeddedSubtitleLoading is true on Tizen AVPlay with empty embeddedSubtitleTracks
    // ensures SubRip/VobSub metadata is not bypassed before /tracks completes.
    PlayerController.teardownAvPlay();
    avplayState = "PLAYING";
    PlayerController.avplayActive = true;
    PlayerController.syncAvPlayTrackInfo({ force: true });
    let lateExtractorCalls = 0;
    const loadingPlayer = createRealSubtitlePlayer({
      embeddedSubtitleLoading: true,
      embeddedSubtitleTracks: [],
      getEmbeddedSubtitleTrackForAvPlayTrack() {
        return this.embeddedSubtitleTracks[0] || null;
      },
      loadWebOsEmbeddedTextSubtitleWindow: async () => {
        lateExtractorCalls += 1;
        return true;
      }
    });
    loadingPlayer.syncTrackState();
    assert.equal(loadingPlayer.applyStartupSubtitlePreference(), false);
    assert.equal(loadingPlayer.startupSubtitlePreferenceApplied, false);
    loadingPlayer.embeddedSubtitleTracks = [subripTrack];
    loadingPlayer.embeddedSubtitleLoading = false;
    assert.equal(loadingPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(loadingPlayer.webOsEmbeddedTextSubtitleTrack, subripTrack);
    assert.equal(lateExtractorCalls, 1);
  } finally {
    restore();
  }
});

test("Fix 2B: resolveTizenVetroAudioStartupHint populates embeddedSubtitleTracks and track discovery does not suppress subtitle retry", async () => {
  const restore = snapshotOverrides([
    [globalThis, ["__NUVIO_PLATFORM__"]],
    [Platform, ["isTizen", "isWebOS"]],
    [Environment, ["isTizen", "isWebOS"]],
    [PlayerSettingsStore, ["get"]],
    [localMediaTracksRepository, ["getTracks"]],
    [PlayerController, ["isUsingAvPlay"]]
  ]);
  try {
    globalThis.__NUVIO_PLATFORM__ = "tizen";
    Platform.isTizen = () => true;
    Platform.isWebOS = () => false;
    Environment.isTizen = () => true;
    Environment.isWebOS = () => false;
    PlayerController.isUsingAvPlay = () => true;
    PlayerSettingsStore.get = () => ({
      vetroLosslessAudioEnabled: true
    });

    localMediaTracksRepository.getTracks = async () => [
      { type: "audio", id: 2, index: 1, language: "eng", codec: "A_DTS" },
      { type: "text", id: 3, index: 4, language: "pol", codec: "S_TEXT/UTF8", name: "Polish" }
    ];

    const m34 = createPlayerScreenMethods34();
    const m11 = createPlayerScreenMethods11();
    const screen = {
      ...m34,
      ...m11,
      activePlaybackUrl: "https://cdn.example.test/show.s01e02.mkv",
      embeddedAudioTracks: [],
      embeddedSubtitleTracks: [],
      lastEmbeddedTrackProbeUrl: "",
      isCurrentSourceAdaptiveManifest: () => false,
      isCurrentSourceLikelyMkv: () => true,
      isActiveMountToken: () => true,
      getCurrentStreamFilenameHint: () => "show.s01e02.mkv",
      getCurrentStreamCandidate: () => null,
      getTrackProbeUrl: () => "https://cdn.example.test/show.s01e02.mkv",
      normalizeEmbeddedAudioTracks: (tracks) => tracks.filter((tr) => tr.type === "audio"),
      getStartupPreferredAudioLanguageTargets: () => ["en"],
      rememberedAudioTrackPreference: null
    };

    const hint = await screen.resolveTizenVetroAudioStartupHint(
      "https://cdn.example.test/show.s01e02.mkv",
      null,
      1
    );
    assert.ok(hint);
    assert.equal(screen.embeddedAudioTracks.length, 1);
    assert.equal(screen.embeddedSubtitleTracks.length, 1);
    assert.equal(screen.embeddedSubtitleTracks[0].codec, "S_TEXT/UTF8");
    assert.equal(screen.lastEmbeddedTrackProbeUrl, "https://cdn.example.test/show.s01e02.mkv");

    // If embeddedAudioTracks is populated before embeddedSubtitleTracks without lastEmbeddedTrackProbeUrl matching,
    // startTrackDiscoveryWindow must still retry loadEmbeddedSubtitleTracks().
    let retryCalls = 0;
    const discoveryScreen = {
      ...createPlayerScreenMethods39(),
      activePlaybackUrl: "https://cdn.example.test/show.s01e02.mkv",
      embeddedAudioTracks: [{ id: "a0" }],
      embeddedSubtitleTracks: [],
      embeddedAudioLoading: false,
      embeddedSubtitleLoading: false,
      subtitleLoading: false,
      manifestLoading: false,
      lastEmbeddedTrackProbeUrl: "",
      lastEmbeddedTrackRetryAt: 0,
      trackDiscoveryToken: 0,
      trackDiscoveryInProgress: false,
      trackDiscoveryTimer: null,
      getTrackProbeUrl: () => "https://cdn.example.test/show.s01e02.mkv",
      canDiscoverEmbeddedSubtitleTracks: () => true,
      canDiscoverEmbeddedAudioTracks: () => true,
      isWebOsEngineFsEmbeddedTrackDiscoveryPending: () => false,
      hasSubtitleTracksAvailable: () => false,
      hasAudioTracksAvailable: () => true,
      loadEmbeddedSubtitleTracks() {
        retryCalls += 1;
        this.lastEmbeddedTrackProbeUrl = this.getTrackProbeUrl();
      },
      refreshTrackDialogs() {}
    };
    discoveryScreen.startTrackDiscoveryWindow({ durationMs: 500, intervalMs: 500 });
    discoveryScreen.clearTrackDiscoveryTimer();
    assert.equal(retryCalls, 1);

    // Once lastEmbeddedTrackProbeUrl matches probeUrl (probed and legitimately 0 subtitle tracks), it must not retry again.
    discoveryScreen.lastEmbeddedTrackRetryAt = 0;
    discoveryScreen.startTrackDiscoveryWindow({ durationMs: 500, intervalMs: 500 });
    discoveryScreen.clearTrackDiscoveryTimer();
    assert.equal(retryCalls, 1);
  } finally {
    restore();
  }
});

test("Fix 3: Tizen AVPlay addon subtitle fetch failure does not mount <video><track> and falls back to working peer subtitle", async () => {
  const restore = snapshotOverrides([
    [Platform, ["isTizen", "isWebOS"]],
    [Environment, ["isTizen", "isWebOS"]],
    [PlayerSettingsStore, ["get"]],
    [
      PlayerController,
      ["isUsingAvPlay", "setAvPlayExternalSubtitle", "video", "getAvPlaySubtitleTracks"]
    ]
  ]);
  try {
    Platform.isTizen = () => true;
    Platform.isWebOS = () => false;
    Environment.isTizen = () => true;
    Environment.isWebOS = () => false;
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "off" }
    });

    let trackElementsAppended = 0;
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.getAvPlaySubtitleTracks = () => [];
    PlayerController.setAvPlayExternalSubtitle = () => false; // Rejects HTTP URLs on Tizen.
    PlayerController.video = {
      appendChild() {
        trackElementsAppended += 1;
      }
    };

    const htmlOverlayAttempts = [];
    const player = createRealSubtitlePlayer({
      subtitles: [
        {
          id: "pl-broken",
          lang: "pol",
          url: "https://subs.example.test/broken.srt",
          addonName: "OpenSubtitles"
        },
        {
          id: "pl-good",
          lang: "pol",
          url: "https://subs.example.test/good.srt",
          addonName: "OpenSubtitles"
        }
      ],
      applyTvHtmlAddonSubtitle: async (subtitle) => {
        htmlOverlayAttempts.push(subtitle.id);
        if (subtitle.id === "pl-broken") {
          throw new Error("HTTP 503");
        }
        player.selectedAddonSubtitleId = subtitle.id;
        player.htmlSubtitleSelectedId = subtitle.id;
        return true;
      }
    });

    assert.equal(player.applyStartupSubtitlePreference(), true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(htmlOverlayAttempts, ["pl-broken", "pl-good"]);
    assert.equal(trackElementsAppended, 0, "must never fall through to <video><track> on AVPlay");
    assert.equal(player.selectedAddonSubtitleId, "pl-good");
    assert.equal(player.htmlSubtitleSelectedId, "pl-good");

    // When all peers fail, bounded cap stops retries and leaves subtitles cleanly unchecked (not stuck selected).
    const allBrokenAttempts = [];
    const allBrokenPlayer = createRealSubtitlePlayer({
      subtitles: [1, 2, 3, 4, 5].map((i) => ({
        id: `pl-bad-${i}`,
        lang: "pol",
        url: `https://subs.example.test/bad-${i}.srt`,
        addonName: "OpenSubtitles"
      })),
      applyTvHtmlAddonSubtitle: async (subtitle) => {
        allBrokenAttempts.push(subtitle.id);
        throw new Error("HTTP 503");
      }
    });
    allBrokenPlayer.applyStartupSubtitlePreference();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(allBrokenAttempts.length, 4, "must stop at bounded retry cap");
    assert.equal(
      allBrokenPlayer.selectedAddonSubtitleId,
      null,
      "failed addon subtitle must not remain stuck checked"
    );
    assert.equal(trackElementsAppended, 0);

    // Manual selection failure on AVPlay clears selectedAddonSubtitleId without auto-switching to a peer.
    const manualAttempts = [];
    const manualPlayer = createRealSubtitlePlayer({
      subtitles: [
        {
          id: "manual-bad",
          lang: "pol",
          url: "https://subs.example.test/manual-bad.srt",
          addonName: "OpenSubtitles"
        },
        {
          id: "manual-peer",
          lang: "pol",
          url: "https://subs.example.test/manual-peer.srt",
          addonName: "OpenSubtitles"
        }
      ],
      applyTvHtmlAddonSubtitle: async (subtitle) => {
        manualAttempts.push(subtitle.id);
        throw new Error("HTTP 404");
      }
    });
    const manualOption = manualPlayer
      .collectSubtitleOptionItems()
      .find((opt) => opt.entry?.subtitleId === "manual-bad");
    manualPlayer.selectSubtitleOption(manualOption, { focusOptions: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(manualAttempts, ["manual-bad"]);
    assert.equal(manualPlayer.selectedAddonSubtitleId, null);
    assert.equal(trackElementsAppended, 0);
  } finally {
    restore();
  }
});

test("Fix 4: remembered per-series subtitle restores even when global subtitle preferenceMode is off", () => {
  const restore = snapshotOverrides([
    [Platform, ["isTizen", "isWebOS"]],
    [Environment, ["isTizen", "isWebOS"]],
    [PlayerSettingsStore, ["get"]],
    [PlayerController, ["isUsingAvPlay", "getAvPlaySubtitleTracks"]]
  ]);
  try {
    Platform.isTizen = () => false;
    Platform.isWebOS = () => false;
    Environment.isTizen = () => false;
    Environment.isWebOS = () => false;
    PlayerController.isUsingAvPlay = () => false;
    PlayerController.getAvPlaySubtitleTracks = () => [];
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "off", secondaryPreferredLanguage: "off" }
    });

    const addonPlayer = createRealSubtitlePlayer({
      rememberedSubtitleTrackPreference: {
        type: "ADDON",
        language: "pl",
        addonId: "ep1-pl",
        addonName: "OpenSubtitles"
      },
      subtitles: [
        {
          id: "ep2-pl",
          lang: "pol",
          url: "https://subs.example.test/ep2-pl.srt",
          addonName: "OpenSubtitles"
        }
      ],
      applyFallbackAddonSubtitle: async () => {}
    });
    assert.equal(addonPlayer.getStartupSubtitlePreferenceMode(), "off");
    assert.equal(addonPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(addonPlayer.selectedAddonSubtitleId, "ep2-pl");

    // Remembered INTERNAL subtitle also restores when global preferenceMode is off.
    const internalTextTracks = [
      { language: "en", label: "English", mode: "disabled" },
      { language: "pl", label: "Polish", mode: "disabled" }
    ];
    const internalPlayer = createRealSubtitlePlayer({
      rememberedSubtitleTrackPreference: {
        type: "INTERNAL",
        language: "pl",
        name: "Polish"
      },
      getVideoTextTrackList: () => internalTextTracks
    });
    assert.equal(internalPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(internalPlayer.selectedSubtitleTrackIndex, 1);
    assert.equal(internalTextTracks[1].mode, "showing");

    // Remembered DISABLED turns subtitles off even when global preferenceMode is language.
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "off" }
    });
    const disabledTextTracks = [{ language: "pl", label: "Polish", mode: "showing" }];
    const disabledPlayer = createRealSubtitlePlayer({
      rememberedSubtitleTrackPreference: { type: "DISABLED" },
      selectedSubtitleTrackIndex: 0,
      getVideoTextTrackList: () => disabledTextTracks
    });
    assert.equal(disabledPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(disabledPlayer.selectedSubtitleTrackIndex, -1);
    assert.equal(disabledTextTracks[0].mode, "disabled");

    // Without a remembered preference, global off still turns pre-selected tracks off.
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "off", secondaryPreferredLanguage: "off" }
    });
    const textTracks = [{ language: "en", label: "English", mode: "showing" }];
    const offPlayer = createRealSubtitlePlayer({
      rememberedSubtitleTrackPreference: null,
      selectedSubtitleTrackIndex: 0,
      getVideoTextTrackList: () => textTracks
    });
    assert.equal(offPlayer.applyStartupSubtitlePreference(), true);
    assert.equal(offPlayer.selectedSubtitleTrackIndex, -1);
    assert.equal(textTracks[0].mode, "disabled");
  } finally {
    restore();
  }
});

test("Fix 5: startup subtitle preference runs after audio settles in retry timer, startup gate fallback, and failed webOS selection", async () => {
  const restore = snapshotOverrides([
    [Platform, ["isTizen", "isWebOS"]],
    [Environment, ["isTizen", "isWebOS"]],
    [PlayerController, ["isUsingAvPlay", "getPlaybackReadyState", "syncAvPlayTrackInfo"]]
  ]);
  try {
    // 5A: scheduleStartupAudioPreferenceRetry invokes applyStartupSubtitlePreference after audio settles.
    Platform.isTizen = () => true;
    Platform.isWebOS = () => false;
    Environment.isTizen = () => true;
    Environment.isWebOS = () => false;
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.syncAvPlayTrackInfo = () => {};

    let retrySubtitleCalls = 0;
    const retryScreen = {
      ...createPlayerScreenMethods50(),
      playerRouteActive: true,
      startupTrackPreferenceReady: true,
      startupAudioPreferenceApplied: false,
      startupAudioPreferenceRetryTimer: null,
      startupAudioPreferenceRetryDeadline: 0,
      subtitleDialogVisible: false,
      audioDialogVisible: false,
      invalidateTrackDialogCaches() {},
      syncTrackState() {},
      applyStartupAudioPreference() {
        this.startupAudioPreferenceApplied = true;
      },
      applyStartupSubtitlePreference() {
        retrySubtitleCalls += 1;
      },
      renderControlButtons() {},
      renderAudioDialog() {}
    };
    assert.equal(retryScreen.scheduleStartupAudioPreferenceRetry(), true);
    await new Promise((resolve) => setTimeout(resolve, 420));
    retryScreen.clearStartupAudioPreferenceRetry();
    assert.equal(retrySubtitleCalls, 1);

    // 5B: isStartupGateReleaseReady invokes applyStartupSubtitlePreference after applyStartupAudioFallback settles audio.
    Platform.isTizen = () => false;
    Platform.isWebOS = () => true;
    Environment.isTizen = () => false;
    Environment.isWebOS = () => true;
    PlayerController.isUsingAvPlay = () => false;
    PlayerController.getPlaybackReadyState = () => 4;

    let gateSubtitleCalls = 0;
    const gateScreen = {
      ...createPlayerScreenMethods30(),
      startupAudioGateActive: true,
      startupAudioGateAllowsNativePlayback: false,
      startupAudioGateDeadline: Date.now() - 10,
      startupTrackPreferenceReady: true,
      startupAudioPreferenceApplied: false,
      startupSubtitlePreferenceApplied: false,
      pendingWebOsAudioSelection: null,
      applyStartupAudioFallback() {
        this.startupAudioPreferenceApplied = true;
        return true;
      },
      applyStartupSubtitlePreference() {
        gateSubtitleCalls += 1;
        this.startupSubtitlePreferenceApplied = true;
        return true;
      }
    };
    assert.equal(gateScreen.isStartupGateReleaseReady(), true);
    assert.equal(gateSubtitleCalls, 1);

    // 5B-ii: playing-native startup gate branch also invokes applyStartupSubtitlePreference after fallback.
    let playingNativeSubtitleCalls = 0;
    const playingNativeGateScreen = {
      ...createPlayerScreenMethods30(),
      startupAudioGateActive: true,
      startupAudioGateAllowsNativePlayback: true,
      hasPresentedPlaybackFrame: true,
      startupAudioGateDeadline: 0,
      startupTrackPreferenceReady: true,
      startupAudioPreferenceApplied: false,
      startupSubtitlePreferenceApplied: false,
      pendingWebOsAudioSelection: null,
      isAudioPreferenceDiscoveryPending: () => false,
      applyStartupAudioFallback() {
        this.startupAudioPreferenceApplied = true;
        return true;
      },
      applyStartupSubtitlePreference() {
        playingNativeSubtitleCalls += 1;
        this.startupSubtitlePreferenceApplied = true;
        return true;
      }
    };
    assert.equal(playingNativeGateScreen.isStartupGateReleaseReady(), true);
    assert.equal(playingNativeSubtitleCalls, 1);

    // 5C: onWebOsAudioTrackSelectionChanged("failed") invokes applyStartupSubtitlePreference once audio settles.
    let webOsFailedSubtitleCalls = 0;
    const pending = {
      selectionKind: "embedded",
      selectedTrackIndex: 1,
      automaticFallback: false,
      entryId: "audio-1"
    };
    const webOsScreen = {
      startupAudioGateActive: true,
      startupTrackPreferenceReady: true,
      startupAudioPreferenceApplied: false,
      startupSubtitlePreferenceApplied: false,
      pendingWebOsAudioSelection: pending,
      clearStartupAudioPreferenceRetry() {},
      invalidateTrackDialogCaches() {},
      applyStartupSubtitlePreference() {
        webOsFailedSubtitleCalls += 1;
        this.startupSubtitlePreferenceApplied = true;
      },
      renderControlButtons() {},
      renderAudioDialog() {},
      scheduleLoadingCompletionCheck() {}
    };
    createPlayerVideoEventHandlers
      .call(webOsScreen, {}, () => false)
      .onWebOsAudioTrackSelectionChanged({ detail: { ...pending, status: "failed" } });
    assert.equal(webOsScreen.startupAudioPreferenceApplied, true);
    assert.equal(webOsFailedSubtitleCalls, 1);
  } finally {
    restore();
  }
});

test("Fix 7: subtitleRepository retries transient addon failure once but skips retry on HTTP 404", async () => {
  const { subtitleRepository } = await import("../../../data/repository/subtitleRepository.js");
  const { SubtitleApi } = await import("../../../data/remote/api/subtitleApi.js");
  const restore = snapshotOverrides([[SubtitleApi, ["getSubtitles"]]]);
  try {
    let transientCalls = 0;
    SubtitleApi.getSubtitles = async () => {
      transientCalls += 1;
      if (transientCalls === 1) {
        const err = new Error("Service Unavailable");
        err.status = 503;
        throw err;
      }
      return { subtitles: [{ id: "pl-1", lang: "pol", url: "https://subs.example.test/pl.srt" }] };
    };
    const recovered = await subtitleRepository.fetchSubtitlesFromAddon(
      {
        baseUrl: "https://opensubtitles.example.test",
        displayName: "OpenSubtitles",
        idPrefixes: ["tt"]
      },
      "series",
      ["tt0773262"],
      "tt0773262:8:12",
      { season: 8, episode: 12, retryDelayMs: 0 }
    );
    assert.equal(transientCalls, 2);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, "pl-1");

    let notFoundCalls = 0;
    SubtitleApi.getSubtitles = async () => {
      notFoundCalls += 1;
      const err = new Error("Not Found");
      err.status = 404;
      throw err;
    };
    const missing = await subtitleRepository.fetchSubtitlesFromAddon(
      {
        baseUrl: "https://opensubtitles.example.test",
        displayName: "OpenSubtitles",
        idPrefixes: ["tt"]
      },
      "series",
      ["tt0773262"],
      "tt0773262:8:12",
      { season: 8, episode: 12, retryDelayMs: 0 }
    );
    assert.equal(notFoundCalls, 1);
    assert.equal(missing.length, 0);

    let slowCalls = 0;
    SubtitleApi.getSubtitles = () =>
      new Promise(() => {
        slowCalls += 1;
      });
    const startedAt = Date.now();
    const timedOut = await subtitleRepository.fetchSubtitlesFromAddon(
      {
        baseUrl: "https://opensubtitles.example.test",
        displayName: "OpenSubtitles",
        idPrefixes: ["tt"]
      },
      "series",
      ["tt0773262"],
      "tt0773262:8:12",
      { season: 8, episode: 12, timeoutMs: 550, retryDelayMs: 50 }
    );
    assert.equal(
      slowCalls,
      1,
      "exhausted shared addon timeout budget must not launch a second attempt"
    );
    assert.equal(timedOut.length, 0);
    assert.ok(Date.now() - startedAt < 1000);
  } finally {
    restore();
  }
});

test("Fix 8: loadSubtitles schedules bounded retry when empty and re-enables startup autoload when recovered", async () => {
  const { subtitleRepository } = await import("../../../data/repository/subtitleRepository.js");
  const { createPlayerScreenMethods68 } =
    await import("./playerScreenMethods-68-load-subtitles.js");
  const restore = snapshotOverrides([
    [subtitleRepository, ["getSubtitles"]],
    [PlayerSettingsStore, ["get"]]
  ]);
  try {
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "en" }
    });
    let repoCalls = 0;
    subtitleRepository.getSubtitles = async () => {
      repoCalls += 1;
      if (repoCalls === 1) {
        return [];
      }
      return [
        {
          id: "pl-retry",
          lang: "pol",
          url: "https://subs.example.test/pl-retry.srt",
          addonName: "OpenSubtitles"
        }
      ];
    };

    let applyCalls = 0;
    const screen = {
      ...createPlayerScreenMethods07(),
      ...createPlayerScreenMethods68(),
      params: {
        itemId: "tt0773262",
        itemType: "series",
        videoId: "tt0773262:8:12",
        season: 8,
        episode: 12,
        playerTitle: "Dexter",
        playerReleaseYear: "2006"
      },
      playerRouteActive: true,
      activePlaybackUrl: "",
      subtitleLoadToken: 0,
      subtitleLoading: false,
      subtitleRetryTimer: null,
      subtitleRetryAttempt: 0,
      subtitles: [],
      selectedSubtitleTrackIndex: -1,
      selectedEmbeddedSubtitleTrackIndex: -1,
      selectedAddonSubtitleId: null,
      selectedManifestSubtitleTrackId: null,
      startupSubtitlePreferenceApplied: true,
      userSubtitleTrackSelected: false,
      subtitleDialogVisible: false,
      getCurrentStreamCandidate: () => null,
      collectStreamSidecarSubtitles: () => [],
      mergeSubtitleCandidates: (sidecars, repo) => [...sidecars, ...repo],
      getStartupPreferredSubtitleLanguageTargets: () => ["pl", "en"],
      refreshTrackDialogs() {
        if (!this.startupSubtitlePreferenceApplied && this.subtitles.length > 0) {
          applyCalls += 1;
          this.startupSubtitlePreferenceApplied = true;
        }
      }
    };

    await screen.loadSubtitles({ retryDelaysMs: [15] });
    assert.equal(repoCalls, 1);
    assert.equal(screen.subtitles.length, 0);
    assert.ok(screen.subtitleRetryTimer, "empty loadSubtitles must schedule bounded retry timer");

    await new Promise((resolve) => setTimeout(resolve, 60));
    screen.clearSubtitleRetryTimer();
    assert.equal(repoCalls, 2);
    assert.equal(screen.subtitles.length, 1);
    assert.equal(applyCalls, 1, "recovered subtitles must re-run startup autoload");
  } finally {
    restore();
  }
});

test("Fix 9: secondary subtitle language does not prematurely latch while primary addon subtitles are still loading", () => {
  const restore = snapshotOverrides([
    [Platform, ["isTizen", "isWebOS"]],
    [Environment, ["isTizen", "isWebOS"]],
    [PlayerSettingsStore, ["get"]],
    [PlayerController, ["isUsingAvPlay", "getAvPlaySubtitleTracks"]]
  ]);
  try {
    Platform.isTizen = () => false;
    Platform.isWebOS = () => false;
    Environment.isTizen = () => false;
    Environment.isWebOS = () => false;
    PlayerController.isUsingAvPlay = () => false;
    PlayerController.getAvPlaySubtitleTracks = () => [];
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "en" }
    });

    const englishTrack = { language: "en", label: "English", mode: "disabled" };
    const player = createRealSubtitlePlayer({
      subtitleLoading: true,
      subtitles: [],
      getVideoTextTrackList: () => [englishTrack],
      applyFallbackAddonSubtitle: async () => {}
    });

    // While Polish addon subtitles are still loading, built-in English (secondary) must NOT latch.
    assert.equal(player.applyStartupSubtitlePreference(), false);
    assert.equal(player.startupSubtitlePreferenceApplied, false);
    assert.equal(player.selectedSubtitleTrackIndex, -1);

    // Once Polish addon subtitles arrive, primary Polish is selected cleanly.
    player.subtitles = [
      {
        id: "pl-addon-1",
        lang: "pol",
        url: "https://subs.example.test/pl.srt",
        addonName: "OpenSubtitles"
      }
    ];
    player.subtitleLoading = false;
    player.invalidateTrackDialogCaches();
    assert.equal(player.applyStartupSubtitlePreference(), true);
    assert.equal(player.startupSubtitlePreferenceApplied, true);
    assert.equal(player.selectedAddonSubtitleId, "pl-addon-1");
  } finally {
    restore();
  }
});

test("Fix 10: remembered ADDON Polish preference does not provisionally enable built-in English while loading", async () => {
  const restore = snapshotOverrides([[PlayerSettingsStore, ["get"]]]);
  try {
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "en" }
    });

    const englishTrack = { language: "en", label: "English", mode: "disabled" };
    const player = createRealSubtitlePlayer({
      subtitleLoading: true,
      subtitles: [],
      rememberedSubtitleTrackPreference: {
        type: "ADDON",
        language: "pl",
        addonId: "ep-11-pl",
        addonUrl: "https://subs.example.test/ep11.pl.srt",
        addonName: "OpenSubtitles"
      },
      getVideoTextTrackList: () => [englishTrack],
      applyFallbackAddonSubtitle: async () => {}
    });

    assert.equal(player.applyStartupSubtitlePreference(), false);
    assert.equal(player.startupSubtitlePreferenceApplied, false);
    assert.equal(
      player.selectedSubtitleTrackIndex,
      -1,
      "built-in English must NOT be activated as provisional fallback when waiting for remembered Polish addon"
    );

    player.subtitles = [
      {
        id: "ep-12-pl",
        lang: "pol",
        url: "https://subs.example.test/ep12.pl.srt",
        addonName: "OpenSubtitles"
      }
    ];
    player.subtitleLoading = false;
    player.invalidateTrackDialogCaches();
    assert.equal(player.applyStartupSubtitlePreference(), true);
    assert.equal(player.startupSubtitlePreferenceApplied, true);
    assert.equal(player.selectedAddonSubtitleId, "ep-12-pl");
  } finally {
    restore();
  }
});

test("Fix 11: pending subtitleRetryTimer blocks secondary English latch and late Polish addon upgrades auto-selected English", async () => {
  const { subtitleRepository } = await import("../../../data/repository/subtitleRepository.js");
  const { createPlayerScreenMethods68 } =
    await import("./playerScreenMethods-68-load-subtitles.js");
  const restore = snapshotOverrides([
    [subtitleRepository, ["getSubtitles"]],
    [PlayerSettingsStore, ["get"]]
  ]);
  try {
    PlayerSettingsStore.get = () => ({
      subtitlesEnabled: true,
      subtitleStyle: { preferredLanguage: "pl", secondaryPreferredLanguage: "en" }
    });

    const englishTrack = { language: "en", label: "English", mode: "disabled" };
    const basePlayer = createRealSubtitlePlayer({
      subtitleLoading: false,
      subtitles: [],
      getVideoTextTrackList: () => [englishTrack],
      applyFallbackAddonSubtitle: async () => {}
    });
    const player = {
      ...basePlayer,
      ...createPlayerScreenMethods68(),
      params: { itemId: "tt0773262", itemType: "series", videoId: "tt0773262:8:12" },
      playerRouteActive: true,
      activePlaybackUrl: "",
      subtitleLoadToken: 0,
      subtitleRetryTimer: null,
      subtitleRetryAttempt: 0,
      userSubtitleTrackSelected: false,
      collectStreamSidecarSubtitles: () => [],
      buildSubtitleLookupContext: () => ({
        type: "series",
        id: "tt0773262",
        videoId: "tt0773262:8:12",
        season: 8,
        episode: 12
      }),
      mergeSubtitleCandidates: (sidecars, repo) => [...sidecars, ...repo],
      refreshTrackDialogs() {
        this.invalidateTrackDialogCaches();
        this.applyStartupSubtitlePreference();
      }
    };

    // Part A: attempt 0 returns empty and schedules retry timer -> English must NOT latch while retry is pending.
    let calls = 0;
    subtitleRepository.getSubtitles = async () => {
      calls += 1;
      if (calls === 1) return [];
      return [
        {
          id: "pl-recovered",
          lang: "pol",
          url: "https://subs.example.test/recovered.pl.srt",
          addonName: "OpenSubtitles"
        }
      ];
    };
    await player.loadSubtitles({ retryAttempt: 0, retryDelaysMs: [30] });
    assert.ok(player.subtitleRetryTimer, "empty attempt 0 must arm subtitleRetryTimer");
    assert.equal(player.startupSubtitlePreferenceApplied, false);
    assert.equal(
      player.selectedSubtitleTrackIndex,
      -1,
      "English must NOT latch while retry timer is armed"
    );

    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(calls, 2);
    assert.equal(player.startupSubtitlePreferenceApplied, true);
    assert.equal(player.selectedAddonSubtitleId, "pl-recovered");

    // Part B: even if secondary English somehow got auto-selected (not user-picked), arriving Polish upgrades it.
    player.clearSubtitleRetryTimer();
    player.subtitles = [];
    player.selectedAddonSubtitleId = null;
    player.selectedSubtitleTrackIndex = 0;
    englishTrack.mode = "showing";
    player.startupSubtitlePreferenceApplied = true;
    player.userSubtitleTrackSelected = false;
    player.invalidateTrackDialogCaches();

    await player.loadSubtitles({ retryAttempt: 0, retryDelaysMs: [30] });
    assert.equal(
      player.selectedAddonSubtitleId,
      "pl-recovered",
      "late Polish addon subtitles must upgrade an auto-selected secondary English track"
    );

    // Part C: if user explicitly picked English manually, arriving Polish must NOT override it.
    player.selectedAddonSubtitleId = null;
    player.selectedSubtitleTrackIndex = 0;
    englishTrack.mode = "showing";
    player.startupSubtitlePreferenceApplied = true;
    player.userSubtitleTrackSelected = true;
    player.invalidateTrackDialogCaches();

    await player.loadSubtitles({ retryAttempt: 0, retryDelaysMs: [30] });
    assert.equal(player.selectedAddonSubtitleId, null);
    assert.equal(player.selectedSubtitleTrackIndex, 0);
  } finally {
    restore();
  }
});
