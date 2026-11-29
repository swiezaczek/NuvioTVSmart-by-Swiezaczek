// The model year says which engine a TV has, not how fast its board is: a 2023
// entry-level set gets the full effect set and cannot hold it. This measures
// what the TV actually delivers after each D-pad press and, when it falls
// behind, moves it to the constrained profile for good.
const STORAGE_KEY = "nuvio.tvMeasuredTier";
// Test hook: "full" or "constrained" pins the tier whatever the TV reports.
const FORCED_TIER_KEY = "nuvio.debug.forceTvTier";

export const TV_FRAME_PACE_POLICY = Object.freeze({
  // One sample is the time lost to late frames in this window after a key.
  windowMs: 350,
  sampleKeys: 12,
  frameMs: 16.7,
  lateFrameMs: 25,
  // Single-frame gaps above this limit are treated as pauses/outliers and discarded.
  maxFrameIntervalMs: 1000,
  // Optional TTL for queued samples and slow-window streaks across idle gaps (0 = disabled).
  sampleMaxAgeMs: 0,
  // Measured with every effect on: a 2025 OLED loses about 33 ms of each
  // window, a 2019 entry-level set 75 to 120 ms (up to a third of every
  // animation). The limit sits between the two.
  slowLostMs: 60,
  consecutiveSlowWindows: 1,
  // Startup renders and first-run network work are not the steady state.
  warmupMs: 20000
});

function readStorage(storage, key) {
  try {
    return storage?.getItem?.(key) ?? null;
  } catch (_error) {
    return null;
  }
}

export function readForcedTvTier(storage = globalThis.localStorage) {
  const value = readStorage(storage, FORCED_TIER_KEY);
  return value === "full" || value === "constrained" ? value : null;
}

/** "constrained" when this TV was measured slow on this app version, else null. */
export function readMeasuredTvTier(appVersion = "", storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(readStorage(storage, STORAGE_KEY) || "null");
    // A new build may be lighter: let it be measured again.
    return stored?.tier === "constrained" && stored.appVersion === String(appVersion)
      ? "constrained"
      : null;
  } catch (_error) {
    return null;
  }
}

export function storeMeasuredTvTier(
  { tier, appVersion = "", lostMs = 0 },
  storage = globalThis.localStorage
) {
  try {
    storage?.setItem?.(
      STORAGE_KEY,
      JSON.stringify({ tier, appVersion: String(appVersion), lostMs, at: Date.now() })
    );
  } catch (_error) {
    // Without storage the TV is simply measured again next launch.
  }
}

export function clearMeasuredTvTier(storage = globalThis.localStorage) {
  try {
    storage?.removeItem?.(STORAGE_KEY);
  } catch (_error) {
    // Ignore storage access errors on restricted runtimes.
  }
}

export function median(values) {
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

export function createFramePaceMonitor({
  onSlow,
  policy = TV_FRAME_PACE_POLICY,
  now = () => globalThis.performance.now(),
  requestFrame = (callback) => globalThis.requestAnimationFrame(callback),
  shouldSample = null,
  telemetryOnly = false
} = {}) {
  const startedAt = now();
  const samples = [];
  const sampleTimestamps = [];
  let sampling = false;
  let reported = false;
  let slowWindowStreak = 0;
  let windowsCompleted = 0;
  let lastMedianMs = 0;
  let lastWindowAt = 0;

  return {
    samples,
    getStats: () => ({
      windowsCompleted,
      slowWindowStreak,
      lastMedianMs,
      samples: samples.slice()
    }),
    // Call on every key press. Presses that arrive while a window is open
    // (held keys) are covered by that window.
    noteKey() {
      if (reported || sampling || now() - startedAt < policy.warmupMs) {
        return;
      }
      if (typeof shouldSample === "function" && !shouldSample()) {
        return;
      }
      sampling = true;
      const keyAt = now();
      let lastFrameAt = null;
      let lostMs = 0;
      const maxFrameIntervalMs =
        Number(policy.maxFrameIntervalMs) > 0 ? Number(policy.maxFrameIntervalMs) : 1000;
      const onFrame = () => {
        const frameAt = now();
        if (globalThis.document?.hidden) {
          sampling = false;
          return;
        }
        if (lastFrameAt === null) {
          // Anchor cadence to the first rAF callback so synchronous keydown
          // dispatch and initial VSync phase wait do not inflate frame-1 lostMs.
          if (frameAt - keyAt > maxFrameIntervalMs) {
            sampling = false;
            return;
          }
          lastFrameAt = frameAt;
        } else {
          const interval = frameAt - lastFrameAt;
          lastFrameAt = frameAt;
          if (interval > maxFrameIntervalMs) {
            sampling = false;
            return;
          }
          if (interval > policy.lateFrameMs) {
            lostMs += interval - policy.frameMs;
          }
        }
        if (frameAt - keyAt < policy.windowMs) {
          requestFrame(onFrame);
          return;
        }
        sampling = false;
        if (typeof shouldSample === "function" && !shouldSample()) {
          return;
        }
        const sampleMaxAgeMs = Math.max(0, Number(policy.sampleMaxAgeMs || 0));
        if (sampleMaxAgeMs > 0) {
          while (sampleTimestamps.length && frameAt - sampleTimestamps[0] > sampleMaxAgeMs) {
            samples.shift();
            sampleTimestamps.shift();
          }
          if (lastWindowAt > 0 && frameAt - lastWindowAt > sampleMaxAgeMs) {
            slowWindowStreak = 0;
          }
        }
        samples.push(lostMs);
        sampleTimestamps.push(frameAt);
        const requiredSlowWindows = Math.max(1, Number(policy.consecutiveSlowWindows || 1));
        if (requiredSlowWindows > 1) {
          if (samples.length >= policy.sampleKeys) {
            const typical = median(samples);
            windowsCompleted += 1;
            lastMedianMs = typical;
            lastWindowAt = frameAt;
            samples.length = 0;
            sampleTimestamps.length = 0;
            if (typical > policy.slowLostMs) {
              slowWindowStreak += 1;
              if (!telemetryOnly && slowWindowStreak >= requiredSlowWindows) {
                reported = true;
                onSlow?.(typical);
              }
            } else {
              slowWindowStreak = 0;
            }
          }
        } else {
          if (samples.length > policy.sampleKeys) {
            samples.shift();
            sampleTimestamps.shift();
          }
          if (samples.length >= policy.sampleKeys) {
            const typical = median(samples);
            windowsCompleted += 1;
            lastMedianMs = typical;
            lastWindowAt = frameAt;
            if (!telemetryOnly && typical > policy.slowLostMs) {
              reported = true;
              onSlow?.(typical);
            }
          }
        }
      };
      requestFrame(onFrame);
    }
  };
}
