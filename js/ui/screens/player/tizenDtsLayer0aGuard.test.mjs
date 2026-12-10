import assert from "node:assert/strict";
import test from "node:test";

const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, value),
  removeItem: (key) => stored.delete(key)
};
globalThis.__NUVIO_PLATFORM__ = "tizen";
globalThis.__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true;
globalThis.Worker = class Worker {};

const { formatAudioCodecName } = await import("../../../core/player/audioTrackCodecMetadata.js");
const { PlayerSettingsStore } = await import("../../../data/local/playerSettingsStore.js");
const { PlayerController } = await import("../../../core/player/playerController.js");
const { canUseTizenDtsAudioConversion, isTizenDtsAudioConversionEnabled } =
  await import("../../../platform/tizen/tizenDtsAudioTranscoder.js");
const { createPlayerScreenMethods40 } =
  await import("./playerScreenMethods-40-wait-for-initial-embedded-track-bootstrap.js");
const { createPlayerScreenMethods59 } =
  await import("./playerScreenMethods-59-handle-subtitle-dialog-key.js");
const { createPlayerScreenMethods60 } =
  await import("./playerScreenMethods-60-get-audio-entries.js");
const { withTizenConvertibleAudioEntries, findTizenAvPlayAudioTrackIndex } =
  await import("./tizenDtsAudioEntries.js");
const { renderPlaybackAudioBody } =
  await import("../settings/settingsScreenPlaybackMarkup-02-audio.js");
const { registerPlaybackActionsPart01 } =
  await import("../settings/settingsScreenPlaybackActions-01.js");

const origGetAvPlayAudioTracks = PlayerController.getAvPlayAudioTracks;

function resetState() {
  stored.clear();
  PlayerSettingsStore.set(
    {
      vetroLosslessAudioEnabled: false,
      tizenDtsAudioConversionEnabled: true
    },
    { silentSync: true }
  );
  PlayerController.getAvPlayAudioTracks = origGetAvPlayAudioTracks;
  PlayerController.tizenDtsAudioState = null;
  PlayerController.tizenDtsAudioFailures = new Set();
  PlayerController.vetroAudioBridgeState = null;
  PlayerController.vetroAudioBridgeProbedTracks = null;
  PlayerController.vetroAudioBridgeStartupPrecheck = null;
  PlayerController.avplayActive = false;
  PlayerController.avplayPreparedHandled = false;
  PlayerController.avplayUrl = "http://source/movie.mkv";
  PlayerController.currentPlaybackUrl = "http://source/movie.mkv";
}

test("formatAudioCodecName recognizes Layer-0A TrueHD/MLP/DTS-HD/DCA codec tokens without false positives", () => {
  assert.equal(formatAudioCodecName("audio/x-true-hd"), "TrueHD");
  assert.equal(formatAudioCodecName("TRUE_HD"), "TrueHD");
  assert.equal(formatAudioCodecName("True-HD Atmos"), "TrueHD Atmos");
  assert.equal(formatAudioCodecName("A_MLP"), "TrueHD");
  assert.equal(formatAudioCodecName("mlp"), "TrueHD");
  assert.equal(formatAudioCodecName("TRHD"), "TrueHD");
  assert.equal(formatAudioCodecName("DTSHD"), "DTS-HD");
  assert.equal(formatAudioCodecName("DTS_HD"), "DTS-HD");
  assert.equal(formatAudioCodecName("audio/x-dca"), "DTS");
  assert.equal(formatAudioCodecName("dca"), "DTS");
  assert.equal(formatAudioCodecName("broadcast"), "");
  assert.equal(formatAudioCodecName("help"), "");
});

test("Layer-0A AVPlay unlocked TrueHD and DTS-HD tracks match Matroska tracks by codec family and never trigger WASM conversion", () => {
  resetState();
  const embeddedAudioTracks = [
    {
      embeddedTrackIndex: 0,
      sourceTrackId: 2,
      nativeTrackIndex: 0,
      label: "English TrueHD Atmos",
      language: "eng",
      codec: "A_TRUEHD"
    },
    {
      embeddedTrackIndex: 1,
      sourceTrackId: 3,
      nativeTrackIndex: 1,
      label: "German DTS-HD MA",
      language: "deu",
      codec: "A_DTS"
    },
    {
      embeddedTrackIndex: 2,
      sourceTrackId: 4,
      nativeTrackIndex: 2,
      label: "Polish AC-3",
      language: "pol",
      codec: "A_AC3"
    }
  ];
  const avplayTracks = [
    { avplayTrackIndex: 1, codec: "audio/x-true-hd", channels: "8", language: "eng" },
    { avplayTrackIndex: 2, codec: "DTS-HD", channels: "6", language: "deu" },
    { avplayTrackIndex: 3, codec: "ac3", channels: "6", language: "pol" }
  ];
  const avplayEntries = avplayTracks.map((track, idx) => ({
    id: `audio-avplay-${track.avplayTrackIndex}`,
    label: track.language,
    selected: idx === 0,
    supported: true,
    canTryAudioConversion: false,
    avplayAudioTrackIndex: track.avplayTrackIndex,
    track
  }));
  const screen = { embeddedAudioTracks, ...createPlayerScreenMethods40() };
  PlayerController.getAvPlayAudioTracks = () => avplayTracks;

  assert.equal(
    screen.getEmbeddedAudioTrackForAvPlayTrack(avplayTracks[0], 0)?.embeddedTrackIndex,
    0,
    "audio/x-true-hd must match Matroska A_TRUEHD"
  );
  assert.equal(
    screen.getEmbeddedAudioTrackForAvPlayTrack(avplayTracks[1], 1)?.embeddedTrackIndex,
    1,
    "DTS-HD must match Matroska A_DTS via codec family fallback"
  );
  assert.equal(findTizenAvPlayAudioTrackIndex(screen, 0), 1);
  assert.equal(findTizenAvPlayAudioTrackIndex(screen, 1), 2);
  assert.equal(findTizenAvPlayAudioTrackIndex(screen, 2), 3);

  const entries = withTizenConvertibleAudioEntries(screen, avplayEntries);
  assert.equal(
    entries,
    avplayEntries,
    "must leave AVPlay entries untouched when Layer-0A exposes all DTS/TrueHD tracks natively"
  );
  assert.equal(
    entries.some((entry) => entry.canTryAudioConversion === true),
    false
  );
});

test("when AVPlay already exposes a TrueHD track natively, extra unmatched and label-only TrueHD tracks do not offer WASM conversion", () => {
  resetState();
  const embeddedAudioTracks = [
    { embeddedTrackIndex: 0, label: "Main TrueHD", language: "eng", codec: "A_TRUEHD" },
    { embeddedTrackIndex: 1, label: "Bonus TrueHD Atmos", language: "eng", codec: "" },
    { embeddedTrackIndex: 2, label: "Commentary", language: "eng", codec: "A_AC3" }
  ];
  const avplayTracks = [
    { avplayTrackIndex: 1, codec: "audio/x-true-hd", channels: "8", language: "eng" },
    { avplayTrackIndex: 2, codec: "ac3", channels: "2", language: "eng" }
  ];
  const avplayEntries = avplayTracks.map((track, idx) => ({
    id: `audio-avplay-${track.avplayTrackIndex}`,
    label: track.codec,
    selected: idx === 0,
    supported: true,
    canTryAudioConversion: false,
    avplayAudioTrackIndex: track.avplayTrackIndex,
    track
  }));
  const screen = { embeddedAudioTracks, ...createPlayerScreenMethods40() };
  PlayerController.getAvPlayAudioTracks = () => avplayTracks;

  const entries = withTizenConvertibleAudioEntries(screen, avplayEntries);
  assert.equal(entries, avplayEntries);
  assert.equal(
    entries.some((entry) => entry.canTryAudioConversion === true),
    false
  );
});

test("syncAvPlayTrackInfo extracts lowercase fourcc and audio_codec keys for Layer-0A tracks", () => {
  resetState();
  const origIsUsingAvPlay = PlayerController.isUsingAvPlay;
  const origGetAvPlay = PlayerController.getAvPlay;
  const origGetAvPlayState = PlayerController.getAvPlayState;
  try {
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.getAvPlayState = () => "READY";
    PlayerController.avplayTotalTracksSignature = "";
    PlayerController.avplayAudioTracks = [];
    PlayerController.avplayCachedAudioTracks = [];
    PlayerController.getAvPlay = () => ({
      getTotalTrackInfo: () => [
        {
          type: "AUDIO",
          index: 1,
          extra_info: JSON.stringify({ language: "eng", fourcc: "TRHD" })
        },
        {
          type: "AUDIO",
          index: 2,
          extra_info: JSON.stringify({ language: "deu", audio_codec: "audio/x-dts" })
        }
      ],
      getCurrentStreamInfo: () => []
    });
    PlayerController.syncAvPlayTrackInfo({ force: true });
    const tracks = PlayerController.getAvPlayAudioTracks();
    assert.equal(tracks.length, 2);
    assert.equal(formatAudioCodecName(tracks[0].codec), "TrueHD");
    assert.equal(formatAudioCodecName(tracks[1].codec), "DTS");
  } finally {
    PlayerController.isUsingAvPlay = origIsUsingAvPlay;
    PlayerController.getAvPlay = origGetAvPlay;
    PlayerController.getAvPlayState = origGetAvPlayState;
    PlayerController.avplayTotalTracksSignature = "";
    PlayerController.avplayAudioTracks = [];
    PlayerController.avplayCachedAudioTracks = [];
  }
});

test("when AVPlay exposes all container tracks with empty codec fields, WASM conversion is not offered", () => {
  resetState();
  const embeddedAudioTracks = [
    { embeddedTrackIndex: 0, label: "Original", language: "eng", codec: "A_DTS" },
    { embeddedTrackIndex: 1, label: "Polish", language: "pol", codec: "A_AC3" }
  ];
  const avplayTracks = [
    { avplayTrackIndex: 1, codec: "", channels: "6", language: "" },
    { avplayTrackIndex: 2, codec: "", channels: "6", language: "" }
  ];
  const avplayEntries = avplayTracks.map((track, idx) => ({
    id: `audio-avplay-${track.avplayTrackIndex}`,
    label: `Track ${idx + 1}`,
    selected: idx === 0,
    supported: true,
    canTryAudioConversion: false,
    avplayAudioTrackIndex: track.avplayTrackIndex,
    track
  }));
  const screen = { embeddedAudioTracks, ...createPlayerScreenMethods40() };
  PlayerController.getAvPlayAudioTracks = () => avplayTracks;

  const entries = withTizenConvertibleAudioEntries(screen, avplayEntries);
  assert.equal(entries, avplayEntries);
});

test("getAudioEntries waits for AVPlay prepareAsync and never falls through to HTML5 embedded tracks on Tizen AVPlay", () => {
  resetState();
  const screen = {
    trackDialogCache: {},
    embeddedAudioTracks: [
      {
        embeddedTrackIndex: 0,
        nativeTrackIndex: 0,
        label: "TrueHD 7.1",
        language: "eng",
        codec: "A_TRUEHD"
      },
      {
        embeddedTrackIndex: 1,
        nativeTrackIndex: 1,
        label: "Polish AC-3",
        language: "pol",
        codec: "A_AC3"
      }
    ],
    manifestAudioTracks: [],
    activePlaybackUrl: "http://source/movie.mkv",
    selectedEmbeddedAudioTrackIndex: -1,
    selectedAudioTrackIndex: -1,
    getVideoAudioTrackList: () => [],
    getCurrentStreamCandidate: () => null,
    ...createPlayerScreenMethods40(),
    ...createPlayerScreenMethods59(),
    ...createPlayerScreenMethods60()
  };
  const origIsUsingAvPlay = PlayerController.isUsingAvPlay;
  const origGetAvPlayAudioTracks = PlayerController.getAvPlayAudioTracks;
  const origGetDashAudioTracks = PlayerController.getDashAudioTracks;
  const origGetHlsAudioTracks = PlayerController.getHlsAudioTracks;
  try {
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.getAvPlayAudioTracks = () => [];
    PlayerController.getDashAudioTracks = () => [];
    PlayerController.getHlsAudioTracks = () => [];

    // While AVPlay is actively preparing, empty avplayAudioTracks must return ONLY the
    // implicit startup entry (NOT WASM entries and NOT bogus HTML5 embedded entries).
    PlayerController.avplayActive = true;
    PlayerController.avplayPreparedHandled = false;
    const whilePreparing = screen.getAudioEntries();
    assert.equal(whilePreparing.length, 1);
    assert.equal(
      whilePreparing[0].implicitAudioTrack,
      true,
      "while AVPlay is preparing, getAudioEntries must keep only the implicit startup entry"
    );
    assert.equal(
      whilePreparing.some((entry) => entry.canTryAudioConversion === true),
      false,
      "must not offer WASM conversion before AVPlay finishes preparing"
    );

    // After AVPlay finishes preparing with genuinely 0 audio tracks (stock TV) and WASM ON,
    // convertible entries appear.
    screen.trackDialogCache = {};
    PlayerController.avplayPreparedHandled = true;
    const afterPrepared = screen.getAudioEntries();
    assert.equal(afterPrepared.length, 1);
    assert.equal(afterPrepared[0].canTryAudioConversion, true);

    // When WASM transcoder is disabled and AVPlay exposes 0 audio tracks, must NOT fall
    // through to getMergedAudioTrackEntries() with bogus supported=true Matroska entries.
    screen.trackDialogCache = {};
    PlayerSettingsStore.set({ tizenDtsAudioConversionEnabled: false }, { silentSync: true });
    const afterPreparedDisabled = screen.getAudioEntries();
    assert.equal(afterPreparedDisabled.length, 1);
    assert.equal(
      afterPreparedDisabled[0].implicitAudioTrack,
      true,
      "disabled WASM with empty AVPlay tracks must not fabricate supported Matroska entries"
    );
  } finally {
    PlayerController.isUsingAvPlay = origIsUsingAvPlay;
    PlayerController.getAvPlayAudioTracks = origGetAvPlayAudioTracks;
    PlayerController.getDashAudioTracks = origGetDashAudioTracks;
    PlayerController.getHlsAudioTracks = origGetHlsAudioTracks;
  }
});

test("tizenDtsAudioConversionEnabled toggle hard-disables Nuvio WASM transcoder without touching port 2715", async () => {
  resetState();
  assert.equal(PlayerSettingsStore.get().tizenDtsAudioConversionEnabled, true);
  assert.equal(isTizenDtsAudioConversionEnabled(), true);
  assert.equal(canUseTizenDtsAudioConversion(), true);

  // Settings Playback Audio markup & action toggle
  const rows = [];
  const markupCtx = {
    renderToggleRow: (row) => {
      rows.push(row);
      return `<div data-key="${row.focusKey}">${row.title}</div>`;
    },
    renderActionRow: () => ""
  };
  renderPlaybackAudioBody.call(markupCtx, { player: PlayerSettingsStore.get() });
  const wasmRow = rows.find((r) => r.focusKey === "playback:tizenDtsAudioConversion");
  assert.ok(wasmRow, "Settings -> Playback -> Audio must render playback:tizenDtsAudioConversion");
  assert.equal(wasmRow.checked, true);

  const settingsCtx = { actionMap: new Map(), openOptionDialog() {} };
  registerPlaybackActionsPart01.call(settingsCtx, { player: PlayerSettingsStore.get() });
  const toggleAction = settingsCtx.actionMap.get("playback:tizenDtsAudioConversion");
  assert.equal(typeof toggleAction, "function");

  toggleAction();
  assert.equal(PlayerSettingsStore.get().tizenDtsAudioConversionEnabled, false);
  assert.equal(isTizenDtsAudioConversionEnabled(), false);
  assert.equal(canUseTizenDtsAudioConversion(), false);

  // Even on a stock TV where AVPlay hides DTS, disabled toggle prevents WASM entries
  const embeddedAudioTracks = [
    { embeddedTrackIndex: 0, label: "Original DTS", language: "eng", codec: "A_DTS" },
    { embeddedTrackIndex: 1, label: "Commentary", language: "eng", codec: "A_AC3" }
  ];
  const commentary = { avplayTrackIndex: 1, codec: "ac3", channels: "2", language: "eng" };
  const avplayEntries = [
    { id: "audio-avplay-1", label: "Commentary", selected: true, avplayAudioTrackIndex: 1 }
  ];
  const screen = { embeddedAudioTracks, ...createPlayerScreenMethods40() };
  PlayerController.getAvPlayAudioTracks = () => [commentary];
  assert.equal(
    withTizenConvertibleAudioEntries(screen, avplayEntries),
    avplayEntries,
    "disabled toggle must never inject WASM convertible entries"
  );

  // Direct call to setTizenAudioTrackWithDtsConversion with attempt=true must NOT pause AVPlay or fetch port 2715
  let paused = false;
  let fetchCalled = false;
  let readyConverted = null;
  const origFetch = globalThis.fetch;
  const origVideo = PlayerController.video;
  const origIsUsingAvPlay = PlayerController.isUsingAvPlay;
  const origGetAvPlay = PlayerController.getAvPlay;
  const origIsPlaying = PlayerController.isPlaying;
  try {
    globalThis.fetch = () => {
      fetchCalled = true;
      return Promise.reject(new Error("must not fetch port 2715"));
    };
    PlayerController.video = {
      dispatchEvent() {},
      addEventListener() {},
      removeEventListener() {}
    };
    PlayerController.isUsingAvPlay = () => true;
    PlayerController.isPlaying = true;
    PlayerController.getAvPlay = () => ({
      pause() {
        paused = true;
      }
    });
    PlayerController.setTizenAudioTrackWithDtsConversion({
      track: embeddedAudioTracks[0],
      embeddedIndex: 0,
      attempt: true,
      selectTrack: (converted) => {
        readyConverted = converted;
      },
      selectFallback: () => {}
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(paused, false, "must not pause AVPlay when WASM transcoder is disabled");
    assert.equal(fetchCalled, false, "must not call port 2715 when WASM transcoder is disabled");
    assert.equal(readyConverted, false, "must fall through to non-converted selection");
    assert.equal(PlayerController.tizenDtsAudioState, null);
  } finally {
    globalThis.fetch = origFetch;
    PlayerController.video = origVideo;
    PlayerController.isUsingAvPlay = origIsUsingAvPlay;
    PlayerController.getAvPlay = origGetAvPlay;
    PlayerController.isPlaying = origIsPlaying;
  }

  // Toggling back ON re-enables conversion cleanly
  toggleAction();
  assert.equal(PlayerSettingsStore.get().tizenDtsAudioConversionEnabled, true);
  assert.equal(canUseTizenDtsAudioConversion(), true);
});
