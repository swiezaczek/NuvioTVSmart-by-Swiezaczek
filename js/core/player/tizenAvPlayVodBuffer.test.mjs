import assert from "node:assert/strict";
import test from "node:test";

if (typeof globalThis.localStorage === "undefined") {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  };
}

const { Platform } = await import("../../platform/index.js");
const { PlayerController } = await import("./playerController.js");

test("configureAvPlayBuffering leaves Tizen VOD streams on Samsung adaptive defaults", () => {
  const origIsTizen = Platform.isTizen;
  try {
    Platform.isTizen = () => true;
    const calls = [];
    const controller = Object.create(PlayerController);
    Object.assign(controller, {
      avplayUrl: "https://cdn.example.com/movies/remux.mkv",
      currentPlaybackUrl: "https://cdn.example.com/movies/remux.mkv",
      isLivePlaybackItemType: () => false,
      getAvPlay: () => ({
        setBufferingParam(option, unit, seconds) {
          calls.push(["setBufferingParam", option, unit, seconds]);
        },
        setTimeoutForBuffering(seconds) {
          calls.push(["setTimeoutForBuffering", seconds]);
        }
      })
    });

    controller.configureAvPlayBuffering();
    assert.deepEqual(
      calls,
      [],
      "Tizen VOD REMUX streams must keep Samsung adaptive defaults instead of tiny fixed buffers"
    );
  } finally {
    Platform.isTizen = origIsTizen;
  }
});

test("configureAvPlayBuffering leaves Tizen EngineFS P2P and live streams on Samsung defaults", () => {
  const origIsTizen = Platform.isTizen;
  try {
    Platform.isTizen = () => true;
    const engineFsUrl = "http://127.0.0.1:11470/0123456789abcdef0123456789abcdef01234567/0";

    for (const scenario of [
      { url: engineFsUrl, currentUrl: engineFsUrl, live: false },
      { url: "http://127.0.0.1:11470/audio-transcode?id=42", currentUrl: engineFsUrl, live: false },
      {
        url: "https://cdn.example.com/live/channel.m3u8",
        currentUrl: "https://cdn.example.com/live/channel.m3u8",
        live: true
      }
    ]) {
      const calls = [];
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        avplayUrl: scenario.url,
        currentPlaybackUrl: scenario.currentUrl,
        isLivePlaybackItemType: () => scenario.live,
        getAvPlay: () => ({
          setBufferingParam(...args) {
            calls.push(["setBufferingParam", ...args]);
          },
          setTimeoutForBuffering(...args) {
            calls.push(["setTimeoutForBuffering", ...args]);
          }
        })
      });

      controller.configureAvPlayBuffering();
      assert.deepEqual(calls, []);
    }
  } finally {
    Platform.isTizen = origIsTizen;
  }
});

test("configureAvPlayBuffering preserves non-Tizen AVPlay buffering and timeout settings", () => {
  const origIsTizen = Platform.isTizen;
  try {
    Platform.isTizen = () => false;
    const calls = [];
    const controller = Object.create(PlayerController);
    Object.assign(controller, {
      isLivePlaybackItemType: () => false,
      getAvPlay: () => ({
        setBufferingParam(option, unit, seconds) {
          calls.push(["setBufferingParam", option, unit, seconds]);
        },
        setTimeoutForBuffering(seconds) {
          calls.push(["setTimeoutForBuffering", seconds]);
        }
      })
    });

    controller.configureAvPlayBuffering();
    assert.deepEqual(calls, [
      ["setBufferingParam", "PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 5],
      ["setBufferingParam", "PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 4],
      ["setTimeoutForBuffering", 10]
    ]);
  } finally {
    Platform.isTizen = origIsTizen;
  }
});
