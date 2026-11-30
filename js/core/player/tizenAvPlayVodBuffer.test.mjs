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

test("configureAvPlayBuffering tunes VOD pre-roll/resume thresholds on Tizen while keeping default timeout", () => {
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
    assert.deepEqual(calls, [
      ["setBufferingParam", "PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 3],
      ["setBufferingParam", "PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 2]
    ]);
  } finally {
    Platform.isTizen = origIsTizen;
  }
});

test("configureAvPlayBuffering leaves Tizen EngineFS P2P streams on Samsung defaults while tuning direct HTTPS VOD", () => {
  const origIsTizen = Platform.isTizen;
  try {
    Platform.isTizen = () => true;
    const engineFsUrl = "http://127.0.0.1:11470/0123456789abcdef0123456789abcdef01234567/0";

    // Case 1: Direct EngineFS P2P stream URL leaves Samsung adaptive defaults untouched.
    {
      const calls = [];
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        avplayUrl: engineFsUrl,
        currentPlaybackUrl: engineFsUrl,
        isLivePlaybackItemType: () => false,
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
      assert.deepEqual(
        calls,
        [],
        "EngineFS P2P stream must keep Samsung adaptive buffering defaults"
      );
    }

    // Case 2: Local DTS/TrueHD transcode rewrite backed by an EngineFS source also stays on defaults.
    {
      const calls = [];
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        avplayUrl: "http://127.0.0.1:11470/audio-transcode?id=42",
        currentPlaybackUrl: engineFsUrl,
        isLivePlaybackItemType: () => false,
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
      assert.deepEqual(
        calls,
        [],
        "DTS-transcoded EngineFS stream must still keep Samsung adaptive buffering defaults"
      );
    }

    // Case 3: Direct HTTPS VOD URL still tunes 3 s / 2 s without overriding timeout.
    {
      const calls = [];
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        avplayUrl: "https://cdn.example.com/video/sample.mkv",
        currentPlaybackUrl: "https://cdn.example.com/video/sample.mkv",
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
        ["setBufferingParam", "PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 3],
        ["setBufferingParam", "PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 2]
      ]);
    }
  } finally {
    Platform.isTizen = origIsTizen;
  }
});

test("configureAvPlayBuffering leaves Tizen live streams on Samsung defaults", () => {
  const origIsTizen = Platform.isTizen;
  try {
    Platform.isTizen = () => true;
    const calls = [];
    const controller = Object.create(PlayerController);
    Object.assign(controller, {
      isLivePlaybackItemType: () => true,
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
  } finally {
    Platform.isTizen = origIsTizen;
  }
});

test("configureAvPlayBuffering falls back to 5s/4s floor on InvalidValuesError and isolates NotSupportedError on Tizen", () => {
  const origIsTizen = Platform.isTizen;
  try {
    Platform.isTizen = () => true;

    // Case 1: Firmware with a 4 s minimum rejects 3/2 and accepts 5/4 fallback.
    {
      const attempts = [];
      const accepted = [];
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        isLivePlaybackItemType: () => false,
        getAvPlay: () => ({
          setBufferingParam(option, unit, seconds) {
            attempts.push([option, unit, seconds]);
            if (seconds < 4) {
              throw new Error("InvalidValuesError");
            }
            accepted.push([option, seconds]);
          }
        })
      });

      assert.doesNotThrow(() => controller.configureAvPlayBuffering());
      assert.deepEqual(attempts, [
        ["PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 3],
        ["PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 5],
        ["PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 2],
        ["PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 4]
      ]);
      assert.deepEqual(accepted, [
        ["PLAYER_BUFFER_FOR_PLAY", 5],
        ["PLAYER_BUFFER_FOR_RESUME", 4]
      ]);
    }

    // Case 2: Older firmware rejecting setBufferingParam entirely does not abort setup.
    {
      const calls = [];
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        isLivePlaybackItemType: () => false,
        getAvPlay: () => ({
          setBufferingParam(option, unit, seconds) {
            calls.push([option, unit, seconds]);
            throw new Error("NotSupportedError");
          }
        })
      });

      assert.doesNotThrow(() => controller.configureAvPlayBuffering());
      assert.deepEqual(calls, [
        ["PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 3],
        ["PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", 5],
        ["PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 2],
        ["PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", 4]
      ]);
    }

    // Case 3: Missing setBufferingParam method is a clean no-op.
    {
      const controller = Object.create(PlayerController);
      Object.assign(controller, {
        isLivePlaybackItemType: () => false,
        getAvPlay: () => ({})
      });
      assert.doesNotThrow(() => controller.configureAvPlayBuffering());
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
