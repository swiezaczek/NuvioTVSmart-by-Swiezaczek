import { BoundedCache } from "../util/boundedCache.js";
import { withRequestTimeout } from "../network/requestTimeout.js";
import { loadStreamingLibs } from "../../runtime/loadStreamingLibs.js";
import { PlayerSettingsStore } from "../../data/local/playerSettingsStore.js";

const DEFAULT_TRAILER_RESOLVER_URL = "http://127.0.0.1:8102";
const RESOLVER_TIMEOUT_MS = 8000;
const CIRCUIT_BREAKER_BACKOFF_MS = 60_000;
const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;
const NEGATIVE_422_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 48;
const MAX_NEGATIVE_CACHE_ENTRIES = 96;
const TRAILER_WATCHDOG_POLL_MS = 1500;
const TRAILER_STARTUP_STALL_MS = 8500;
const TRAILER_MIDPLAY_STALL_RECOVER_MS = 4000;
const TRAILER_MIDPLAY_STALL_FATAL_MS = 8500;

const resolvedTrailerCache = new BoundedCache(MAX_CACHE_ENTRIES);
const unavailable422Cache = new BoundedCache(MAX_NEGATIVE_CACHE_ENTRIES);
const inFlightRequests = new Map();
const unreachableBaseUrlUntil = new Map();
const videoDestroyMap = new WeakMap();
let circuitOpenUntilMs = 0;
let activeBaseUrl = null;
let lastKnownTvLanIp = "";
let discoveryProbePromise = null;

function trimTrailingSlash(url) {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "");
}

function getExplicitResolverUrlOverride() {
  const envUrl = trimTrailingSlash(globalThis.__NUVIO_ENV__?.TRAILER_API_URL || "");
  if (envUrl) {
    return envUrl;
  }
  try {
    return trimTrailingSlash(globalThis.localStorage?.getItem?.("nuvio.trailerResolverUrl") || "");
  } catch (_) {
    return "";
  }
}

function isTizenRuntime() {
  return Boolean(
    globalThis.__NUVIO_PLATFORM__ === "tizen" || globalThis.tizen || globalThis.webapis?.avplay
  );
}

function isVetroDirectTrailersEnabled() {
  if (typeof globalThis.localStorage?.getItem !== "function") {
    return true;
  }
  try {
    return PlayerSettingsStore.get()?.vetroDirectTrailersEnabled !== false;
  } catch (_) {
    return true;
  }
}

function isValidIpv4(value) {
  const ip = String(value || "").trim();
  if (!ip || ip === "0.0.0.0" || ip === "127.0.0.1") {
    return false;
  }
  const parts = ip.split(".");
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  );
}

function getTvLanIp() {
  try {
    const ip = String(globalThis.webapis?.network?.getIp?.() || "").trim();
    if (isValidIpv4(ip)) {
      lastKnownTvLanIp = ip;
      return ip;
    }
  } catch (_) {}
  return lastKnownTvLanIp;
}

function getResolverCandidateBaseUrls() {
  if (!isVetroDirectTrailersEnabled()) {
    return [];
  }
  const override = getExplicitResolverUrlOverride();
  if (override) {
    if (/^(off|disabled|false|none)$/i.test(override)) {
      return [];
    }
    return [override];
  }
  if (!isTizenRuntime()) {
    return [];
  }
  const candidates = [];
  if (activeBaseUrl) {
    candidates.push(activeBaseUrl);
  }
  if (!candidates.includes(DEFAULT_TRAILER_RESOLVER_URL)) {
    candidates.push(DEFAULT_TRAILER_RESOLVER_URL);
  }
  const tvIp = getTvLanIp();
  if (tvIp) {
    const lanUrl = `http://${tvIp}:8102`;
    if (!candidates.includes(lanUrl)) {
      candidates.push(lanUrl);
    }
  }
  return candidates;
}

function isTimeoutError(error) {
  return Boolean(
    error &&
    (error.code === "REQUEST_TIMEOUT" ||
      error.name === "TimeoutError" ||
      error.name === "AbortError")
  );
}

function isHttpUrl(value) {
  return /^https?:\/\/\S+$/i.test(String(value || "").trim());
}

function normalizeStreamType(value) {
  const normalized = String(value || "mp4")
    .trim()
    .toLowerCase();
  if (normalized === "dash" || normalized === "hls" || normalized === "mp4") {
    return normalized;
  }
  return "mp4";
}

function cloneResolvedSource(source) {
  return {
    ...source,
    subtitles: Array.isArray(source.subtitles)
      ? source.subtitles.map((entry) => ({ ...entry }))
      : []
  };
}

export function isVetroDirectTrailerEnabledAndConfigured() {
  return getResolverCandidateBaseUrls().length > 0;
}

export function wasVetroTrailerUnavailable(ytId) {
  const cleanYtId = String(ytId || "").trim();
  if (!cleanYtId) {
    return false;
  }
  const entry = unavailable422Cache.get(cleanYtId);
  if (!entry) {
    return false;
  }
  if (Date.now() >= entry.expiresAt) {
    unavailable422Cache.delete(cleanYtId);
    return false;
  }
  return true;
}

export function clearVetroTrailerUnavailableCache() {
  unavailable422Cache.clear();
}

export function invalidateVetroTrailerCache(ytId) {
  const cleanYtId = String(ytId || "").trim();
  if (!cleanYtId) {
    return;
  }
  const prefix = `${cleanYtId}|`;
  for (const key of Array.from(resolvedTrailerCache.keys())) {
    if (String(key).startsWith(prefix)) {
      resolvedTrailerCache.delete(key);
    }
  }
}

function isBaseUrlMarkedUnreachable(baseUrl, now = Date.now()) {
  const until = unreachableBaseUrlUntil.get(baseUrl);
  if (!until) {
    return false;
  }
  if (now >= until) {
    unreachableBaseUrlUntil.delete(baseUrl);
    return false;
  }
  return true;
}

function awaitWithSignal(promise, signal) {
  if (!signal || typeof signal.addEventListener !== "function") {
    return promise;
  }
  if (signal.aborted) {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener?.("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener?.("abort", onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Resolve a YouTube trailer id to a direct/adaptive media stream via the local
 * Vetro trailer-resolver Shard when running on Tizen or explicitly configured.
 */
export async function resolveVetroDirectTrailer({
  ytId,
  captionsLanguage = "",
  maxHeight = 1080,
  signal = null
} = {}) {
  if (signal?.aborted) {
    return null;
  }
  const cleanYtId = String(ytId || "").trim();
  if (!cleanYtId) {
    return null;
  }
  const initialCandidates = getResolverCandidateBaseUrls();
  if (!initialCandidates.length) {
    return null;
  }

  const lang = String(captionsLanguage || "").trim();
  const height = Math.max(144, Math.min(2160, Number(maxHeight) || 1080));
  const cacheKey = `${cleanYtId}|${lang}|${height}`;

  const cached = resolvedTrailerCache.get(cacheKey);
  if (cached) {
    if (Date.now() < cached.expiresAt) {
      return cloneResolvedSource(cached.value);
    }
    resolvedTrailerCache.delete(cacheKey);
  }

  if (wasVetroTrailerUnavailable(cleanYtId)) {
    return null;
  }

  if (Date.now() < circuitOpenUntilMs) {
    return null;
  }

  // Single-flight endpoint discovery / half-open probe gate: loop while an
  // active discovery probe is running so if the first caller aborts mid-probe,
  // multiple awakened waiters serialize behind the next single probe instead
  // of stampeding 127.0.0.1 and the LAN endpoint simultaneously.
  while (!activeBaseUrl && discoveryProbePromise && !inFlightRequests.has(cacheKey)) {
    const activeProbe = discoveryProbePromise;
    await awaitWithSignal(
      activeProbe.catch(() => null),
      signal
    );
    if (
      signal?.aborted ||
      Date.now() < circuitOpenUntilMs ||
      wasVetroTrailerUnavailable(cleanYtId)
    ) {
      return null;
    }
    const postProbeCached = resolvedTrailerCache.get(cacheKey);
    if (postProbeCached && Date.now() < postProbeCached.expiresAt) {
      return cloneResolvedSource(postProbeCached.value);
    }
    if (discoveryProbePromise === activeProbe) {
      break;
    }
  }

  const attachWaiter = (entry) => {
    entry.waiters += 1;
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters === 0) {
        if (inFlightRequests.get(cacheKey) === entry) {
          inFlightRequests.delete(cacheKey);
        }
        entry.controller?.abort?.();
      }
    };
    if (signal && typeof signal.addEventListener === "function") {
      if (signal.aborted) {
        release();
        return Promise.resolve(null);
      }
      signal.addEventListener("abort", release, { once: true });
    }
    return awaitWithSignal(entry.promise, signal).finally(() => {
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", release);
      }
    });
  };

  const existing = inFlightRequests.get(cacheKey);
  if (existing && !existing.controller?.signal?.aborted) {
    const sharedResult = await attachWaiter(existing);
    if (signal?.aborted) {
      return null;
    }
    return sharedResult ? cloneResolvedSource(sharedResult) : null;
  }
  if (existing) {
    inFlightRequests.delete(cacheKey);
  }

  const fetchFn = globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return null;
  }

  const candidates = getResolverCandidateBaseUrls();
  const now = Date.now();
  const liveCandidates = candidates.filter((baseUrl) => !isBaseUrlMarkedUnreachable(baseUrl, now));
  if (!liveCandidates.length) {
    return null;
  }

  const querySuffix =
    `/trailer?v=${encodeURIComponent(cleanYtId)}` +
    `&lang=${encodeURIComponent(lang)}` +
    `&maxHeight=${height}`;

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const isDiscoveryProbe = !activeBaseUrl;
  const entry = {
    promise: null,
    controller,
    waiters: 0
  };

  const promise = (async () => {
    let sawReachableResponse = false;
    let sawPinnedTimeout = false;
    let sawTransportFailure = false;
    try {
      for (const baseUrl of liveCandidates) {
        if (controller?.signal?.aborted) {
          return null;
        }
        if (isBaseUrlMarkedUnreachable(baseUrl)) {
          continue;
        }
        const requestUrl = `${baseUrl}${querySuffix}`;
        try {
          const outcome = await withRequestTimeout(
            async (reqSignal) => {
              const response = await fetchFn(
                requestUrl,
                reqSignal ? { signal: reqSignal } : undefined
              );
              if (!response) {
                throw new Error("Empty trailer resolver response");
              }
              const status = Number(response.status || 0);
              let data = null;
              try {
                data = await response.json();
              } catch (_) {
                data = null;
              }
              if (!response.ok) {
                return { reachable: true, status, data: null };
              }
              return { reachable: true, status, data };
            },
            RESOLVER_TIMEOUT_MS,
            controller?.signal
          );

          sawReachableResponse = true;
          unreachableBaseUrlUntil.delete(baseUrl);
          activeBaseUrl = baseUrl;
          circuitOpenUntilMs = 0;

          if (outcome?.status === 422) {
            unavailable422Cache.set(cleanYtId, {
              expiresAt: Date.now() + NEGATIVE_422_CACHE_TTL_MS
            });
            return null;
          }

          const data = outcome?.data;
          if (!data || data.ok !== true || !isHttpUrl(data.url)) {
            return null;
          }
          unavailable422Cache.delete(cleanYtId);

          const value = {
            kind: "video",
            streamType: normalizeStreamType(data.streamType),
            url: String(data.url).trim(),
            ytId: cleanYtId,
            subtitles: Array.isArray(data.subtitles)
              ? data.subtitles
                  .filter((sub) => sub && (sub.url || sub.src))
                  .map((sub) => ({
                    lang: String(sub.lang || sub.srclang || "en").trim(),
                    label: String(
                      sub.label || sub.name || sub.lang || sub.srclang || "Subtitles"
                    ).trim(),
                    url: String(sub.url || sub.src).trim()
                  }))
              : [],
            fallbackYoutube: null
          };

          const ttlMs =
            Number(data.expiresInMs) > 0 ? Number(data.expiresInMs) : DEFAULT_CACHE_TTL_MS;
          resolvedTrailerCache.set(cacheKey, {
            value,
            expiresAt: Date.now() + ttlMs
          });
          return value;
        } catch (error) {
          if (controller?.signal?.aborted) {
            return null;
          }
          if (activeBaseUrl && baseUrl === activeBaseUrl && isTimeoutError(error)) {
            // Active endpoint is already proven reachable; a single slow extraction
            // timeout must not wipe activeBaseUrl or trip the 60s circuit breaker.
            sawPinnedTimeout = true;
            break;
          }
          if (!isTimeoutError(error)) {
            unreachableBaseUrlUntil.set(baseUrl, Date.now() + CIRCUIT_BREAKER_BACKOFF_MS);
            if (activeBaseUrl === baseUrl) {
              activeBaseUrl = null;
            }
          }
          sawTransportFailure = true;
        }
      }
      if (
        !controller?.signal?.aborted &&
        !sawReachableResponse &&
        !sawPinnedTimeout &&
        sawTransportFailure
      ) {
        activeBaseUrl = null;
        circuitOpenUntilMs = Date.now() + CIRCUIT_BREAKER_BACKOFF_MS;
      }
      return null;
    } finally {
      if (inFlightRequests.get(cacheKey) === entry) {
        inFlightRequests.delete(cacheKey);
      }
      if (discoveryProbePromise === promise) {
        discoveryProbePromise = null;
      }
    }
  })();

  entry.promise = promise;
  inFlightRequests.set(cacheKey, entry);
  if (isDiscoveryProbe && !discoveryProbePromise) {
    discoveryProbePromise = promise;
  }
  const resolved = await attachWaiter(entry);
  if (signal?.aborted) {
    return null;
  }
  return resolved ? cloneResolvedSource(resolved) : null;
}

/**
 * Tear down any dash.js / hls.js instance, subtitle tracks, and src bound to a
 * trailer <video> element.
 */
export function destroyTrailerVideoStream(video) {
  if (!video) {
    return;
  }
  const destroy = videoDestroyMap.get(video);
  if (typeof destroy === "function") {
    destroy();
    return;
  }
  try {
    video.pause?.();
  } catch (_) {}
  try {
    video.querySelectorAll?.("track")?.forEach?.((track) => track.remove?.());
  } catch (_) {}
  try {
    video.removeAttribute?.("src");
    video.querySelectorAll?.("source")?.forEach?.((sourceEl) => sourceEl.removeAttribute?.("src"));
    video.load?.();
  } catch (_) {}
}

function attachSubtitleTracks(video, subtitles, captionsEnabled, trackElements) {
  const doc = video.ownerDocument || globalThis.document;
  const entries = Array.isArray(subtitles) ? subtitles : [];
  const resolveDesiredEnabled = () => {
    const flag = video.dataset?.trailerSubtitlesEnabled;
    if (flag === "1") return true;
    if (flag === "0") return false;
    return Boolean(captionsEnabled);
  };
  const applyTrackModes = () => {
    const desiredMode = resolveDesiredEnabled() ? "showing" : "disabled";
    trackElements.forEach((trackEl) => {
      if (trackEl?.track) {
        try {
          trackEl.track.mode = desiredMode;
        } catch (_) {}
      }
    });
    if (video.textTracks) {
      try {
        Array.from(video.textTracks).forEach((track) => {
          track.mode = desiredMode;
        });
      } catch (_) {}
    }
  };
  if (doc?.createElement && typeof video.appendChild === "function") {
    entries.forEach((sub, index) => {
      const subUrl = String(sub?.url || sub?.src || "").trim();
      if (!subUrl) {
        return;
      }
      const trackEl = doc.createElement("track");
      trackEl.kind = "subtitles";
      trackEl.srclang = String(sub.lang || sub.srclang || "en");
      trackEl.label = String(sub.label || sub.lang || sub.srclang || "Subtitles");
      trackEl.src = subUrl;
      if (Boolean(captionsEnabled) && index === 0) {
        trackEl.default = true;
        trackEl.setAttribute?.("default", "");
      }
      video.appendChild(trackEl);
      trackElements.push(trackEl);
    });
  }
  applyTrackModes();
  const cleanups = [];
  if (typeof video.addEventListener === "function") {
    video.addEventListener("loadedmetadata", applyTrackModes);
    cleanups.push(() => video.removeEventListener?.("loadedmetadata", applyTrackModes));
  }
  if (typeof video.textTracks?.addEventListener === "function") {
    video.textTracks.addEventListener("addtrack", applyTrackModes);
    cleanups.push(() => video.textTracks?.removeEventListener?.("addtrack", applyTrackModes));
  }
  return () => {
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch (_) {}
    });
  };
}

function findBufferedGapAhead(video, currentTime) {
  const buffered = video?.buffered;
  if (!buffered || typeof buffered.length !== "number" || buffered.length === 0) {
    return -1;
  }
  for (let i = 0; i < buffered.length; i += 1) {
    try {
      const start = Number(buffered.start(i));
      const end = Number(buffered.end(i));
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        continue;
      }
      if (start > currentTime + 0.02 && start - currentTime <= 3.0 && end > start + 0.1) {
        return start;
      }
    } catch (_) {
      break;
    }
  }
  return -1;
}

/**
 * Attach a resolved trailer stream (dash / hls / mp4) and optional WebVTT
 * subtitle tracks to a <video> element, registering cleanup in a WeakMap.
 */
export async function attachTrailerVideoStream(
  video,
  source,
  {
    captionsEnabled = false,
    onFatalError = null,
    startTime = 0,
    startupTimeoutMs = TRAILER_STARTUP_STALL_MS,
    stallRecoverMs = TRAILER_MIDPLAY_STALL_RECOVER_MS,
    stallFatalMs = TRAILER_MIDPLAY_STALL_FATAL_MS,
    watchdogPollMs = TRAILER_WATCHDOG_POLL_MS
  } = {}
) {
  const normalizedStartTime =
    Number.isFinite(Number(startTime)) && Number(startTime) > 0 ? Number(startTime) : 0;
  if (!video || !source?.url) {
    return () => {};
  }

  destroyTrailerVideoStream(video);

  const state = {
    destroyed: false,
    fatalReported: false,
    dashPlayer: null,
    hlsInstance: null,
    trackElements: [],
    watchdogTimer: null,
    manualLoop: false
  };

  const isVideoStopped = () =>
    Boolean(
      state.destroyed ||
      video.isConnected === false ||
      video.__nuvioTrailerStopped ||
      video.parentElement?.__nuvioTrailerPaused
    );

  const triggerFatalError = () => {
    if (state.destroyed || state.fatalReported) {
      return;
    }
    state.fatalReported = true;
    if (source?.ytId) {
      invalidateVetroTrailerCache(source.ytId);
    }
    onFatalError?.();
  };

  const onVideoError = () => {
    triggerFatalError();
  };

  let startedPlayback = false;
  let watchdogStartedAt = Date.now();
  let lastProgressTime = Math.max(Number(video.currentTime || 0), normalizedStartTime);
  let lastProgressAt = watchdogStartedAt;
  let lastLoopRestartAt = 0;
  let stallRecoveryAttempts = 0;
  let startupNudgeAttempted = false;

  const onPlaybackProgress = () => {
    if (isVideoStopped()) {
      return;
    }
    const ct = Number(video.currentTime || 0);
    if (!video.paused && ct > normalizedStartTime + 0.05) {
      startedPlayback = true;
    }
    if (
      (startedPlayback || ct > normalizedStartTime + 0.05) &&
      Math.abs(ct - lastProgressTime) >= 0.05
    ) {
      lastProgressTime = ct;
      lastProgressAt = Date.now();
      stallRecoveryAttempts = 0;
    }
  };

  const restartManualLoop = () => {
    if (!state.manualLoop || isVideoStopped()) {
      return;
    }
    const now = Date.now();
    // Both native <video> "ended" and dash.js PLAYBACK_ENDED fire on EOF;
    // coalesce them so seek(0) + play() is never issued twice back-to-back.
    if (now - lastLoopRestartAt < 400) {
      return;
    }
    lastLoopRestartAt = now;
    if (video.dataset) {
      video.dataset.ambientTrailerLooped = "true";
    }
    try {
      if (state.dashPlayer && typeof state.dashPlayer.seek === "function") {
        state.dashPlayer.seek(0);
      } else {
        video.currentTime = 0;
      }
    } catch (_) {}
    lastProgressTime = 0;
    lastProgressAt = now;
    stallRecoveryAttempts = 0;
    video.play?.()?.catch?.(() => {});
  };

  const onVideoEnded = () => {
    if (state.manualLoop) {
      restartManualLoop();
    }
  };

  const clearWatchdog = () => {
    if (state.watchdogTimer) {
      clearInterval(state.watchdogTimer);
      state.watchdogTimer = null;
    }
  };

  const destroy = () => {
    if (state.destroyed) {
      return;
    }
    state.destroyed = true;
    clearWatchdog();
    if (videoDestroyMap.get(video) === destroy) {
      videoDestroyMap.delete(video);
    }
    video.removeEventListener?.("error", onVideoError);
    video.removeEventListener?.("timeupdate", onPlaybackProgress);
    video.removeEventListener?.("playing", onPlaybackProgress);
    video.removeEventListener?.("ended", onVideoEnded);
    if (state.hlsInstance) {
      try {
        state.hlsInstance.destroy?.();
      } catch (_) {}
      state.hlsInstance = null;
    }
    if (state.dashPlayer) {
      try {
        state.dashPlayer.reset?.();
      } catch (_) {}
      try {
        state.dashPlayer.destroy?.();
      } catch (_) {}
      state.dashPlayer = null;
    }
    try {
      video.pause?.();
    } catch (_) {}
    state.trackElements.forEach((trackEl) => {
      try {
        trackEl.remove?.();
      } catch (_) {}
    });
    state.trackElements = [];
    if (typeof state.detachTrackListeners === "function") {
      state.detachTrackListeners();
      state.detachTrackListeners = null;
    }
    try {
      video.querySelectorAll?.("track")?.forEach?.((track) => track.remove?.());
    } catch (_) {}
    try {
      if ("srcObject" in video) {
        video.srcObject = null;
      }
    } catch (_) {}
    try {
      video.removeAttribute?.("src");
      video
        .querySelectorAll?.("source")
        ?.forEach?.((sourceEl) => sourceEl.removeAttribute?.("src"));
      video.load?.();
    } catch (_) {}
  };

  videoDestroyMap.set(video, destroy);

  try {
    video.crossOrigin = "anonymous";
    video.setAttribute?.("crossorigin", "anonymous");
    video.controls = false;
    video.removeAttribute?.("controls");
    video.disableRemotePlayback = true;
  } catch (_) {}

  state.detachTrackListeners = attachSubtitleTracks(
    video,
    source.subtitles,
    Boolean(captionsEnabled),
    state.trackElements
  );
  video.addEventListener?.("error", onVideoError);
  video.addEventListener?.("timeupdate", onPlaybackProgress);
  video.addEventListener?.("playing", onPlaybackProgress);
  video.addEventListener?.("ended", onVideoEnded);

  const streamType = normalizeStreamType(source.streamType);
  const streamUrl = String(source.url);

  // Native HTML loop on MSE (DASH/HLS) streams deadlocks Tizen PlusPlayer after
  // MediaSource.endOfStream(); perform explicit seek(0) + play() on ended instead.
  if ((streamType === "dash" || streamType === "hls") && video.loop) {
    state.manualLoop = true;
    try {
      video.loop = false;
      video.removeAttribute?.("loop");
    } catch (_) {}
  }

  const startWatchdog = () => {
    if (
      state.watchdogTimer ||
      isVideoStopped() ||
      video.autoplay === false ||
      typeof setInterval !== "function"
    ) {
      return;
    }
    watchdogStartedAt = Date.now();
    lastProgressAt = watchdogStartedAt;
    const pollMs = Math.max(50, Number(watchdogPollMs) || TRAILER_WATCHDOG_POLL_MS);
    const startupLimitMs = Math.max(200, Number(startupTimeoutMs) || TRAILER_STARTUP_STALL_MS);
    const recoverLimitMs = Math.max(
      100,
      Number(stallRecoverMs) || TRAILER_MIDPLAY_STALL_RECOVER_MS
    );
    const fatalLimitMs = Math.max(
      recoverLimitMs + 100,
      Number(stallFatalMs) || TRAILER_MIDPLAY_STALL_FATAL_MS
    );
    const timer = setInterval(() => {
      if (isVideoStopped() || state.fatalReported) {
        clearWatchdog();
        return;
      }
      if (video.ended) {
        if (state.manualLoop) {
          restartManualLoop();
        }
        return;
      }
      const now = Date.now();
      const ct = Number(video.currentTime || 0);
      if (ct > normalizedStartTime + 0.05 && Math.abs(ct - lastProgressTime) >= 0.05) {
        startedPlayback = true;
        lastProgressTime = ct;
        lastProgressAt = now;
        stallRecoveryAttempts = 0;
        return;
      }
      if (startedPlayback && Math.abs(ct - lastProgressTime) >= 0.05) {
        lastProgressTime = ct;
        lastProgressAt = now;
        stallRecoveryAttempts = 0;
        return;
      }
      if (!startedPlayback) {
        const elapsedStartup = now - watchdogStartedAt;
        if (elapsedStartup >= startupLimitMs) {
          clearWatchdog();
          triggerFatalError();
          return;
        }
        if (!startupNudgeAttempted && elapsedStartup >= Math.min(3500, startupLimitMs / 2)) {
          if (Number(video.readyState || 0) >= 2) {
            startupNudgeAttempted = true;
            if (video.paused) {
              video.play?.()?.catch?.(() => {});
            } else {
              const gapStart = findBufferedGapAhead(video, ct);
              if (gapStart >= 0) {
                try {
                  video.currentTime = gapStart + 0.05;
                } catch (_) {}
              }
            }
          }
        }
        return;
      }
      // Once playing, respect intentional user pause (e.g. Detail manual controls).
      if (video.paused) {
        lastProgressAt = now;
        return;
      }
      const stalledMs = now - lastProgressAt;
      if (stalledMs >= fatalLimitMs) {
        clearWatchdog();
        triggerFatalError();
        return;
      }
      if (stalledMs >= recoverLimitMs && stallRecoveryAttempts < 1) {
        stallRecoveryAttempts += 1;
        const gapStart = findBufferedGapAhead(video, ct);
        if (gapStart >= 0) {
          try {
            if (state.dashPlayer && typeof state.dashPlayer.seek === "function") {
              state.dashPlayer.seek(gapStart + 0.05);
            } else {
              video.currentTime = gapStart + 0.05;
            }
          } catch (_) {}
        } else if (state.hlsInstance) {
          try {
            if (typeof state.hlsInstance.recoverMediaError === "function") {
              state.hlsInstance.recoverMediaError();
            } else {
              state.hlsInstance.startLoad?.();
            }
          } catch (_) {}
        } else if (state.dashPlayer) {
          try {
            const nextPos = ct + 0.1;
            if (typeof state.dashPlayer.seek === "function") {
              state.dashPlayer.seek(nextPos);
            } else {
              video.currentTime = nextPos;
            }
          } catch (_) {}
        }
        video.play?.()?.catch?.(() => {});
      }
    }, pollMs);
    timer?.unref?.();
    state.watchdogTimer = timer;
  };

  if (streamType === "dash") {
    await loadStreamingLibs({ hls: false, dash: true });
    if (isVideoStopped()) {
      destroy();
      return destroy;
    }
    const dashjs = globalThis.dashjs;
    if (!dashjs || typeof dashjs.MediaPlayer !== "function") {
      triggerFatalError();
      return destroy;
    }
    try {
      const player = dashjs.MediaPlayer().create();
      if (!player) {
        triggerFatalError();
        return destroy;
      }
      state.dashPlayer = player;
      const logLevel = dashjs.Debug?.LOG_LEVEL_NONE ?? 0;
      player.updateSettings?.({
        debug: {
          logLevel
        },
        streaming: {
          fragmentRequestTimeout: 8000,
          manifestRequestTimeout: 6000,
          buffer: {
            fastSwitchEnabled: false,
            avoidCurrentTimeRangePruning: true,
            bufferTimeDefault: 6,
            bufferTimeAtTopQuality: 8,
            bufferTimeAtTopQualityLongForm: 8,
            bufferToKeep: 4,
            bufferPruningInterval: 5,
            stallThreshold: 0.3
          },
          gaps: {
            jumpGaps: true,
            jumpLargeGaps: true,
            enableStallFix: true,
            smallGapLimit: 1.5
          },
          scheduling: { scheduleWhilePaused: false },
          liveCatchup: { enabled: false }
        }
      });
      const events = dashjs.MediaPlayer?.events || {};
      if (events.ERROR) {
        player.on?.(events.ERROR, triggerFatalError);
      }
      if (events.PLAYBACK_ERROR) {
        player.on?.(events.PLAYBACK_ERROR, triggerFatalError);
      }
      if (events.PLAYBACK_ENDED && state.manualLoop) {
        player.on?.(events.PLAYBACK_ENDED, restartManualLoop);
      }
      if (events.CAN_PLAY && video.autoplay !== false) {
        let startupPlayEnsured = false;
        player.on?.(events.CAN_PLAY, () => {
          if (isVideoStopped() || startupPlayEnsured || !video.paused) {
            return;
          }
          startupPlayEnsured = true;
          video.play?.()?.catch?.(() => {});
        });
      }
      const shouldAutoplay = Boolean(video.autoplay) && !isVideoStopped();
      if (normalizedStartTime > 0) {
        player.initialize(video, streamUrl, shouldAutoplay, normalizedStartTime);
      } else {
        player.initialize(video, streamUrl, shouldAutoplay);
      }
      startWatchdog();
    } catch (_) {
      triggerFatalError();
    }
    return destroy;
  }

  if (streamType === "hls") {
    await loadStreamingLibs({ hls: true, dash: false });
    if (isVideoStopped()) {
      destroy();
      return destroy;
    }
    const Hls = globalThis.Hls;
    if (Hls && typeof Hls.isSupported === "function" && Hls.isSupported()) {
      try {
        const hls = new Hls({
          enableWorker: true,
          startLevel: -1,
          maxBufferLength: 8,
          maxMaxBufferLength: 14,
          backBufferLength: 4,
          ...(normalizedStartTime > 0 ? { startPosition: normalizedStartTime } : {})
        });
        state.hlsInstance = hls;
        let mediaRecoveryAttempts = 0;
        if (Hls.Events?.ERROR) {
          hls.on?.(Hls.Events.ERROR, (_event, data = {}) => {
            if (!data?.fatal || state.destroyed) {
              return;
            }
            if (
              Hls.ErrorTypes?.MEDIA_ERROR &&
              data.type === Hls.ErrorTypes.MEDIA_ERROR &&
              mediaRecoveryAttempts < 1 &&
              typeof hls.recoverMediaError === "function"
            ) {
              mediaRecoveryAttempts += 1;
              try {
                hls.recoverMediaError();
                return;
              } catch (_) {}
            }
            triggerFatalError();
          });
        }
        if (Hls.Events?.MANIFEST_PARSED) {
          hls.on?.(Hls.Events.MANIFEST_PARSED, () => {
            if (isVideoStopped()) {
              return;
            }
            try {
              hls.startLoad?.(normalizedStartTime > 0 ? normalizedStartTime : -1);
            } catch (_) {}
            if (video.autoplay && !isVideoStopped()) {
              const playPromise = video.play?.();
              playPromise?.catch?.(() => {});
            }
          });
        }
        hls.attachMedia(video);
        hls.loadSource(streamUrl);
        startWatchdog();
        return destroy;
      } catch (_) {
        triggerFatalError();
        return destroy;
      }
    }
    if (
      typeof video.canPlayType === "function" &&
      video.canPlayType("application/vnd.apple.mpegurl")
    ) {
      video.src = streamUrl;
      if (normalizedStartTime > 0) {
        const applySeek = () => {
          try {
            video.currentTime = normalizedStartTime;
          } catch (_) {}
        };
        if (video.readyState >= 1) {
          applySeek();
        } else {
          video.addEventListener?.("loadedmetadata", applySeek, { once: true });
        }
      }
      try {
        video.load?.();
      } catch (_) {}
      if (video.autoplay && !isVideoStopped()) {
        video.play?.()?.catch?.(() => {});
      }
      startWatchdog();
      return destroy;
    }
  }

  video.src = streamUrl;
  if (normalizedStartTime > 0) {
    const applyMp4Seek = () => {
      try {
        video.currentTime = normalizedStartTime;
      } catch (_) {}
    };
    if (video.readyState >= 1) {
      applyMp4Seek();
    } else {
      video.addEventListener?.("loadedmetadata", applyMp4Seek, { once: true });
    }
  }
  try {
    video.load?.();
  } catch (_) {}
  if (video.autoplay && !isVideoStopped()) {
    video.play?.()?.catch?.(() => {});
  }
  startWatchdog();
  return destroy;
}

export function resetVetroTrailerResolverCircuitBreaker() {
  circuitOpenUntilMs = 0;
  activeBaseUrl = null;
  unreachableBaseUrlUntil.clear();
  discoveryProbePromise = null;
}

export function __resetVetroTrailerResolverForTests() {
  resolvedTrailerCache.clear();
  unavailable422Cache.clear();
  inFlightRequests.clear();
  lastKnownTvLanIp = "";
  resetVetroTrailerResolverCircuitBreaker();
}
