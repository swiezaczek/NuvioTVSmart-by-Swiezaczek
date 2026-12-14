const STREAMING_LIBS = [
  {
    id: "hls",
    sources: [
      "assets/libs/hls.min.js",
      "https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js"
    ],
    isLoaded: () => Boolean(globalThis.Hls)
  },
  {
    id: "dash",
    sources: [
      "assets/libs/dash.all.min.js",
      "https://cdn.jsdelivr.net/npm/dashjs@5.3.0/dist/legacy/umd/dash.all.min.js"
    ],
    isLoaded: () => Boolean(globalThis.dashjs)
  }
];

const TV_WARMUP_MIN_DELAY_MS = 15000;
const TV_WARMUP_INPUT_QUIET_MS = 4000;
const TV_WARMUP_INPUT_EVENTS = ["keydown", "pointerdown", "wheel"];

let streamingLibsWarmupScheduled = false;

function isTvRuntimeForWarmup(options = {}) {
  if (typeof options?.isTvRuntime === "boolean") {
    return options.isTvRuntime;
  }
  const override = String(globalThis.__NUVIO_PLATFORM__ || "")
    .trim()
    .toLowerCase();
  if (override === "tizen" || override === "webos") {
    return true;
  }
  if (override === "browser") {
    return false;
  }
  const search = String(globalThis.location?.search || "").toLowerCase();
  if (search.includes("wrapper=tizen")) {
    return true;
  }
  const ua = String(globalThis.navigator?.userAgent || "").toLowerCase();
  const webapis = globalThis.webapis || {};
  return Boolean(
    globalThis.tizen ||
    globalThis.avplay ||
    webapis.avplay ||
    webapis.avPlay ||
    webapis.productinfo ||
    globalThis.webOS ||
    globalThis.PalmSystem ||
    globalThis.webOSSystem ||
    ua.includes("tizen") ||
    ua.includes("webos") ||
    ua.includes("web0s")
  );
}

function supportsDashRuntime() {
  const match = String(globalThis.navigator?.userAgent || "").match(
    /(?:Chrome|Chromium)\/(\d{2,3})/i
  );
  if (!match) {
    return true;
  }
  // dash.js's legacy build still needs syntax and APIs that Chromium 38/47
  // do not provide. Loading it there only produces a parse error.
  return Number(match[1]) >= 56;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = resolve;
    script.onerror = (error) => {
      script.remove();
      reject(error);
    };
    document.head.appendChild(script);
  });
}

async function loadStreamingLibrary(entry) {
  let lastError = null;
  for (const src of entry.sources) {
    try {
      await loadScript(src);
      if (entry.isLoaded()) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("Streaming library failed to initialize");
}

function ensureStreamingLibrary(entry) {
  if (entry.isLoaded()) {
    return Promise.resolve();
  }
  if (entry.loadingPromise) {
    return entry.loadingPromise;
  }
  const loadingPromise = loadStreamingLibrary(entry).finally(() => {
    if (entry.loadingPromise === loadingPromise) {
      entry.loadingPromise = null;
    }
  });
  entry.loadingPromise = loadingPromise;
  return loadingPromise;
}

export async function loadStreamingLibs({ hls = true, dash = true } = {}) {
  const requiredLibraryIds = new Set([
    ...(hls ? ["hls"] : []),
    ...(dash && supportsDashRuntime() ? ["dash"] : [])
  ]);
  for (const entry of STREAMING_LIBS) {
    if (!requiredLibraryIds.has(entry.id) || entry.isLoaded()) {
      continue;
    }
    try {
      await ensureStreamingLibrary(entry);
    } catch (error) {
      console.warn("Streaming library failed to load", entry.sources, error);
    }
  }
}

export function warmStreamingLibs(options = {}) {
  if (streamingLibsWarmupScheduled || STREAMING_LIBS.every((entry) => entry.isLoaded())) {
    return;
  }
  streamingLibsWarmupScheduled = true;
  const requestedDelay = options?.delayMs ?? 1200;
  const parsedDelay = Number(requestedDelay);
  const baseDelayMs = Number.isFinite(parsedDelay) ? Math.max(0, parsedDelay) : 1200;
  const isTv = isTvRuntimeForWarmup(options) && supportsDashRuntime();

  if (!isTv) {
    const startWarmup = () => {
      streamingLibsWarmupScheduled = false;
      void loadStreamingLibs({ dash: supportsDashRuntime() });
    };
    setTimeout(() => {
      if (STREAMING_LIBS.every((entry) => entry.isLoaded())) {
        streamingLibsWarmupScheduled = false;
        return;
      }
      if (typeof globalThis.requestIdleCallback === "function") {
        globalThis.requestIdleCallback(startWarmup, { timeout: 2000 });
        return;
      }
      startWarmup();
    }, baseDelayMs);
    return;
  }

  // On TV runtimes, parsing/compiling dash.all.min.js blocks the main thread for
  // ~800ms. Defer eager warmup past boot (15s) and require >= 4s of input quiet
  // so it never stalls Home browsing, while on-demand loadStreamingLibs() stays immediate.
  const requestedMinDelay = options?.tvMinDelayMs ?? TV_WARMUP_MIN_DELAY_MS;
  const parsedMinDelay = Number(requestedMinDelay);
  const tvMinDelayMs = Number.isFinite(parsedMinDelay)
    ? Math.max(0, parsedMinDelay)
    : TV_WARMUP_MIN_DELAY_MS;
  const requestedQuiet = options?.tvInputQuietMs ?? TV_WARMUP_INPUT_QUIET_MS;
  const parsedQuiet = Number(requestedQuiet);
  const tvInputQuietMs = Number.isFinite(parsedQuiet)
    ? Math.max(0, parsedQuiet)
    : TV_WARMUP_INPUT_QUIET_MS;
  const initialDelayMs = Math.max(baseDelayMs, tvMinDelayMs);

  let lastInputAt = 0;
  const eventTarget =
    typeof globalThis.document?.addEventListener === "function"
      ? globalThis.document
      : typeof globalThis.window?.addEventListener === "function"
        ? globalThis.window
        : null;
  const onUserInput = () => {
    lastInputAt = Date.now();
  };
  const detachInputListeners = () => {
    if (!eventTarget || typeof eventTarget.removeEventListener !== "function") {
      return;
    }
    TV_WARMUP_INPUT_EVENTS.forEach((eventName) => {
      try {
        eventTarget.removeEventListener(eventName, onUserInput, true);
      } catch (_) {}
    });
  };
  if (eventTarget) {
    TV_WARMUP_INPUT_EVENTS.forEach((eventName) => {
      try {
        eventTarget.addEventListener(eventName, onUserInput, { capture: true, passive: true });
      } catch (_) {}
    });
  }

  const getRequiredQuietWaitMs = () => {
    if (Number(globalThis.__nuvioActiveCameraScrollCount || 0) > 0) {
      return Math.max(50, tvInputQuietMs);
    }
    if (lastInputAt <= 0) {
      return 0;
    }
    return Math.max(0, tvInputQuietMs - (Date.now() - lastInputAt));
  };

  const finishWarmup = () => {
    detachInputListeners();
    streamingLibsWarmupScheduled = false;
  };

  const runWhenQuiet = (step) => {
    if (STREAMING_LIBS.every((entry) => entry.isLoaded())) {
      finishWarmup();
      return;
    }
    const waitMs = getRequiredQuietWaitMs();
    if (waitMs > 0) {
      setTimeout(() => runWhenQuiet(step), waitMs);
      return;
    }
    const executeStep = () => {
      if (STREAMING_LIBS.every((entry) => entry.isLoaded())) {
        finishWarmup();
        return;
      }
      const lateWaitMs = getRequiredQuietWaitMs();
      if (lateWaitMs > 0) {
        setTimeout(() => runWhenQuiet(step), lateWaitMs);
        return;
      }
      step();
    };
    if (typeof globalThis.requestIdleCallback === "function") {
      globalThis.requestIdleCallback(executeStep, { timeout: 2000 });
      return;
    }
    executeStep();
  };

  const loadDashWhenQuiet = () => {
    if (!supportsDashRuntime()) {
      finishWarmup();
      return;
    }
    runWhenQuiet(() => {
      void loadStreamingLibs({ hls: false, dash: true }).finally(finishWarmup);
    });
  };

  setTimeout(() => {
    runWhenQuiet(() => {
      void loadStreamingLibs({ hls: true, dash: false }).then(() => {
        if (STREAMING_LIBS.every((entry) => entry.isLoaded())) {
          finishWarmup();
          return;
        }
        loadDashWhenQuiet();
      });
    });
  }, initialDelayMs);
}
