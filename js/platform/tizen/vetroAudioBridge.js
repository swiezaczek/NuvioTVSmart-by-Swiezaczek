import { BoundedCache } from "../../core/util/boundedCache.js";
import { withRequestTimeout } from "../../core/network/requestTimeout.js";
import { PlayerSettingsStore } from "../../data/local/playerSettingsStore.js";
import { Platform } from "../index.js";

export const DEFAULT_AUDIO_BRIDGE_PORT = 8103;
const DEFAULT_AUDIO_BRIDGE_URL = `http://127.0.0.1:${DEFAULT_AUDIO_BRIDGE_PORT}`;
const HEALTH_TIMEOUT_MS = 1500;
const HEALTH_CACHE_TTL_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 14_000;
const OPEN_TIMEOUT_MS = 20_000;
const CONTROL_TIMEOUT_MS = 8000;
const SEEK_SWITCH_TIMEOUT_MS = 12_000;
const SYNC_TIMEOUT_MS = 4500;
const CIRCUIT_BREAKER_BACKOFF_MS = 60_000;
const KNOWN_HEALTHY_CIRCUIT_BACKOFF_MS = 3000;
const PROBE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_PROBE_CACHE_ENTRIES = 16;
const SYNC_PLAYING_INTERVAL_MS = 500;
const SYNC_PAUSED_INTERVAL_MS = 2500;
const BUFFERING_DEBOUNCE_MS = 200;
const MAX_CONSECUTIVE_SYNC_FAILURES = 5;
const MAX_GAIN_DB = 24;
const UNCONFIRMED_STOP_DEC1_DRAIN_MS = 3800;

const probeCache = new BoundedCache(MAX_PROBE_CACHE_ENTRIES);
const seekStartUnsupportedBaseUrls = new Set();
let circuitOpenUntilMs = 0;
let activeBaseUrl = null;
let lastHealthyBaseUrl = null;
let cachedHealth = null;
let healthInFlight = null;
let bridgeGeneration = 0;

function trimTrailingSlash(url) {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "");
}

function getExplicitAudioBridgeUrlOverride() {
  const envUrl = trimTrailingSlash(globalThis.__NUVIO_ENV__?.AUDIO_BRIDGE_URL || "");
  if (envUrl) {
    return envUrl;
  }
  try {
    return trimTrailingSlash(globalThis.localStorage?.getItem?.("nuvio.audioBridgeUrl") || "");
  } catch (_) {
    return "";
  }
}

function isTizenRuntime() {
  return Boolean(
    globalThis.__NUVIO_PLATFORM__ === "tizen" || globalThis.tizen || globalThis.webapis?.avplay
  );
}

export function isVetroLosslessAudioEnabled() {
  if (typeof globalThis.localStorage?.getItem !== "function") {
    return false;
  }
  try {
    return PlayerSettingsStore.get()?.vetroLosslessAudioEnabled === true;
  } catch (_) {
    return false;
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
    return isValidIpv4(ip) ? ip : "";
  } catch (_) {
    return "";
  }
}

export function getVetroAudioBridgeCandidateBaseUrls({
  allowWhenDisabled = false,
  preferredBaseUrl = null
} = {}) {
  if (!allowWhenDisabled && !isVetroLosslessAudioEnabled()) {
    return [];
  }
  const override = getExplicitAudioBridgeUrlOverride();
  if (override) {
    if (/^(off|disabled|false|none)$/i.test(override)) {
      return [];
    }
    return [override];
  }
  const candidates = [];
  const normalizedPreferred = trimTrailingSlash(preferredBaseUrl || "");
  if (normalizedPreferred) {
    candidates.push(normalizedPreferred);
  }
  if (!isTizenRuntime()) {
    return candidates;
  }
  if (activeBaseUrl && !candidates.includes(activeBaseUrl)) {
    candidates.push(activeBaseUrl);
  }
  if (lastHealthyBaseUrl && !candidates.includes(lastHealthyBaseUrl)) {
    candidates.push(lastHealthyBaseUrl);
  }
  if (!candidates.includes(DEFAULT_AUDIO_BRIDGE_URL)) {
    candidates.push(DEFAULT_AUDIO_BRIDGE_URL);
  }
  const tvIp = getTvLanIp();
  if (tvIp) {
    const lanUrl = `http://${tvIp}:${DEFAULT_AUDIO_BRIDGE_PORT}`;
    if (!candidates.includes(lanUrl)) {
      candidates.push(lanUrl);
    }
  }
  return candidates;
}

export function isVetroAudioBridgeEnabledAndConfigured() {
  return getVetroAudioBridgeCandidateBaseUrls().length > 0;
}

function isTimeoutError(error) {
  return Boolean(
    error &&
    (error.code === "REQUEST_TIMEOUT" ||
      error.name === "TimeoutError" ||
      error.name === "AbortError")
  );
}

export function isVetroAudioBridgeSupportedUrl(url) {
  const clean = String(url || "").trim();
  if (!/^https?:\/\/\S+$/i.test(clean)) {
    return false;
  }
  const withoutQuery = clean.split(/[?#]/)[0].toLowerCase();
  if (withoutQuery.endsWith(".m3u8") || withoutQuery.endsWith(".mpd")) {
    return false;
  }
  return true;
}

function readTrackSampleRate(track = {}) {
  const raw =
    track?.sampleRate ??
    track?.audioSampleRate ??
    track?.sample_rate ??
    track?.raw?.sampleRate ??
    track?.raw?.audioSampleRate ??
    track?.raw?.sample_rate ??
    0;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function collectTrackCodecText(track = {}) {
  return [
    track?.codecFamily,
    track?.codecName,
    track?.codec,
    track?.codecs,
    track?.audioCodec,
    track?.codec_name,
    track?.codec_id,
    track?.codec_tag_string,
    track?.sampleMimeType,
    track?.sample_mime_type,
    track?.mimeType,
    track?.mime_type,
    track?.codecProfile,
    track?.codec_profile,
    track?.format,
    track?.format_name,
    track?.raw?.codec,
    track?.raw?.codec_id,
    track?.raw?.codec_name
  ]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function isVetroLosslessBridgeTrack(track = null) {
  if (!track || typeof track !== "object") {
    return false;
  }
  if (track.bridgeEligible === true) {
    return true;
  }
  if (track.bridgeEligible === false) {
    return false;
  }
  const codecText = collectTrackCodecText(track);
  if (!codecText) {
    return false;
  }
  if (/\b(dts|dca)\b|dts[\s_-]*(hd|ma|x|es|hra|express)|dts[chle+x]|a_dts/i.test(codecText)) {
    return true;
  }
  if (/\b(truehd|mlp)\b|true[\s_-]*hd|a_truehd|a_mlp/i.test(codecText)) {
    return true;
  }
  if (/\b(flac|lpcm|pcm|wav)\b|a_flac|a_pcm|pcm_/i.test(codecText)) {
    return readTrackSampleRate(track) > 48000;
  }
  return false;
}

function hasUnprobedFlacOrPcmTrack(tracks = []) {
  return (Array.isArray(tracks) ? tracks : []).some((track) => {
    if (!track || typeof track !== "object") {
      return false;
    }
    if (typeof track.bridgeEligible === "boolean") {
      return false;
    }
    const codecText = collectTrackCodecText(track);
    if (!/\b(flac|lpcm|pcm|wav)\b|a_flac|a_pcm|pcm_/i.test(codecText)) {
      return false;
    }
    return readTrackSampleRate(track) <= 0;
  });
}

function normalizeLanguageBase(value) {
  const clean = String(value || "")
    .trim()
    .toLowerCase();
  if (!clean || /^(und|unk|unknown|zxx|mul|none|off|default)$/.test(clean)) {
    return "";
  }
  const aliases = {
    eng: "en",
    pol: "pl",
    deu: "de",
    ger: "de",
    fra: "fr",
    fre: "fr",
    spa: "es",
    ita: "it",
    por: "pt",
    rus: "ru",
    jpn: "ja",
    kor: "ko",
    zho: "zh",
    chi: "zh",
    nld: "nl",
    dut: "nl",
    ces: "cs",
    cze: "cs",
    ukr: "uk",
    hun: "hu",
    ron: "ro",
    rum: "ro",
    tur: "tr",
    ara: "ar",
    hin: "hi",
    swe: "sv",
    nor: "no",
    dan: "da",
    fin: "fi"
  };
  const base = clean.split(/[-_]/)[0];
  return aliases[base] || base;
}

function extractTrackLanguageBase(track = {}) {
  return normalizeLanguageBase(
    track?.language || track?.lang || track?.track_lang || track?.raw?.language || ""
  );
}

function embeddedIndexOfTrack(track, fallbackIndex) {
  const ordinal = Number(track?.audioOrdinal);
  if (Number.isFinite(ordinal) && ordinal >= 0) {
    return ordinal;
  }
  const embedded = Number(track?.embeddedTrackIndex);
  if (Number.isFinite(embedded) && embedded >= 0) {
    return embedded;
  }
  return fallbackIndex;
}

function parseOptionalNonNegativeInt(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const idx = Number(value);
  return Number.isFinite(idx) && idx >= 0 ? Math.trunc(idx) : null;
}

function streamIndexOfTrack(track) {
  return parseOptionalNonNegativeInt(track?.streamIndex);
}

export function pickVetroStartupAudioTrack(
  tracks = [],
  { preferredLanguages = [], rememberedPreference = null } = {}
) {
  const list = Array.isArray(tracks) ? tracks.filter(Boolean) : [];
  if (!list.length) {
    return null;
  }

  const wrap = (track, index) => ({
    track,
    embeddedIndex: embeddedIndexOfTrack(track, index),
    streamIndex: streamIndexOfTrack(track),
    bridgeEligible: isVetroLosslessBridgeTrack(track)
  });

  if (rememberedPreference && typeof rememberedPreference === "object") {
    const prefLang = normalizeLanguageBase(
      rememberedPreference.language ||
        rememberedPreference.languageKey ||
        rememberedPreference.lang ||
        ""
    );
    const prefLabel = String(rememberedPreference.label || "")
      .trim()
      .toLowerCase();
    const prefCodec = String(rememberedPreference.codec || "")
      .trim()
      .toLowerCase();
    if (prefLang || prefLabel) {
      const exactIdx = list.findIndex((track) => {
        const langMatch = !prefLang || extractTrackLanguageBase(track) === prefLang;
        const labelText = String(track?.title || track?.label || track?.name || "")
          .trim()
          .toLowerCase();
        const labelMatch = !prefLabel || (labelText && labelText === prefLabel);
        const codecMatch = !prefCodec || collectTrackCodecText(track).includes(prefCodec);
        return langMatch && labelMatch && codecMatch;
      });
      if (exactIdx >= 0) {
        return wrap(list[exactIdx], exactIdx);
      }
      if (prefLang) {
        const langIdx = list.findIndex((track) => extractTrackLanguageBase(track) === prefLang);
        if (langIdx >= 0) {
          return wrap(list[langIdx], langIdx);
        }
      }
    }
  }

  const normalizedTargets = (Array.isArray(preferredLanguages) ? preferredLanguages : [])
    .map(normalizeLanguageBase)
    .filter(Boolean);
  for (const target of normalizedTargets) {
    const idx = list.findIndex((track) => extractTrackLanguageBase(track) === target);
    if (idx >= 0) {
      return wrap(list[idx], idx);
    }
  }

  const defaultIdx = list.findIndex(
    (track) => track?.isDefault === true || track?.default === true || track?.raw?.default === true
  );
  const chosenIdx = defaultIdx >= 0 ? defaultIdx : 0;
  return wrap(list[chosenIdx], chosenIdx);
}

export function getCachedVetroAudioBridgeAvailability() {
  if (!isVetroAudioBridgeEnabledAndConfigured()) {
    return false;
  }
  if (Date.now() < circuitOpenUntilMs) {
    return false;
  }
  if (!cachedHealth) {
    return null;
  }
  if (Date.now() >= cachedHealth.expiresAt) {
    return null;
  }
  return Boolean(cachedHealth.value?.available);
}

export function isVetroAudioBridgeRecentlyHealthy() {
  if (!isVetroAudioBridgeEnabledAndConfigured()) {
    return false;
  }
  if (Date.now() < circuitOpenUntilMs) {
    return false;
  }
  return Boolean(cachedHealth?.value?.available === true);
}

export function resetVetroAudioBridgeCircuitBreaker() {
  bridgeGeneration += 1;
  circuitOpenUntilMs = 0;
  activeBaseUrl = null;
  cachedHealth = null;
  healthInFlight = null;
  probeCache.clear();
  seekStartUnsupportedBaseUrls.clear();
}

export function __resetVetroAudioBridgeForTests() {
  lastHealthyBaseUrl = null;
  resetVetroAudioBridgeCircuitBreaker();
}

async function requestVetroAudioBridge(
  routePath,
  {
    method = "POST",
    body = null,
    timeoutMs = CONTROL_TIMEOUT_MS,
    keepalive = false,
    bypassCircuitBreaker = false,
    allowWhenDisabled = false,
    suppressCircuitTrip = false,
    preferredBaseUrl = null
  } = {}
) {
  const candidates = getVetroAudioBridgeCandidateBaseUrls({
    allowWhenDisabled,
    preferredBaseUrl
  });
  if (!candidates.length) {
    return { ok: false, status: 0, data: null, baseUrl: null, error: "disabled" };
  }
  if (!bypassCircuitBreaker && Date.now() < circuitOpenUntilMs) {
    return { ok: false, status: 0, data: null, baseUrl: null, error: "circuit-open" };
  }
  const fetchFn = globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { ok: false, status: 0, data: null, baseUrl: null, error: "no-fetch" };
  }

  const requestGeneration = bridgeGeneration;
  let sawReachableResponse = false;
  let sawPinnedTimeout = false;
  let sawTransportFailure = false;
  let lastError = null;

  for (const baseUrl of candidates) {
    const requestUrl = `${baseUrl}${routePath}`;
    try {
      const outcome = await withRequestTimeout(async (signal) => {
        const init = { method, cache: "no-store" };
        if (method !== "GET" && method !== "HEAD") {
          init.headers = { "Content-Type": "application/json" };
          init.body = JSON.stringify(body && typeof body === "object" ? body : {});
        }
        if (keepalive) {
          init.keepalive = true;
        }
        if (signal) {
          init.signal = signal;
        }
        let response;
        try {
          response = await fetchFn(requestUrl, init);
        } catch (err) {
          if (keepalive && !isTimeoutError(err)) {
            const retryInit = { ...init };
            delete retryInit.keepalive;
            response = await fetchFn(requestUrl, retryInit);
          } else {
            throw err;
          }
        }
        if (!response) {
          throw new Error("Empty audio bridge response");
        }
        const status = Number(response.status || 0);
        let data = null;
        try {
          data = await response.json();
        } catch (_) {
          data = null;
        }
        return { status, ok: Boolean(response.ok), data };
      }, timeoutMs);

      sawReachableResponse = true;
      if (requestGeneration === bridgeGeneration) {
        activeBaseUrl = baseUrl;
        if (outcome.ok) {
          lastHealthyBaseUrl = baseUrl;
        }
        circuitOpenUntilMs = 0;
        if (outcome.ok && cachedHealth?.value?.available === true) {
          cachedHealth = {
            value: cachedHealth.value,
            expiresAt: Date.now() + HEALTH_CACHE_TTL_MS
          };
        }
      }

      return {
        ok: Boolean(outcome.ok && outcome.data?.ok !== false),
        status: outcome.status,
        data: outcome.data,
        baseUrl,
        error: outcome.ok ? null : outcome.data?.error || `HTTP ${outcome.status}`
      };
    } catch (error) {
      lastError = error?.message || String(error || "transport error");
      if (activeBaseUrl && baseUrl === activeBaseUrl && isTimeoutError(error)) {
        sawPinnedTimeout = true;
        break;
      }
      sawTransportFailure = true;
    }
  }

  if (
    !suppressCircuitTrip &&
    !keepalive &&
    requestGeneration === bridgeGeneration &&
    !sawReachableResponse &&
    !sawPinnedTimeout &&
    sawTransportFailure
  ) {
    activeBaseUrl = null;
    const backoffMs = lastHealthyBaseUrl
      ? KNOWN_HEALTHY_CIRCUIT_BACKOFF_MS
      : CIRCUIT_BREAKER_BACKOFF_MS;
    circuitOpenUntilMs = Date.now() + backoffMs;
    cachedHealth = {
      value: {
        available: false,
        baseUrl: null,
        version: "",
        platformSupported: null,
        config: null
      },
      expiresAt: circuitOpenUntilMs
    };
  }

  return {
    ok: false,
    status: 0,
    data: null,
    baseUrl: null,
    error: lastError || "unreachable"
  };
}

export async function checkVetroAudioBridgeHealth({ force = false, skipCache = false } = {}) {
  if (!isVetroAudioBridgeEnabledAndConfigured()) {
    return { available: false, baseUrl: null, version: "", platformSupported: null, config: null };
  }
  if (!force && Date.now() < circuitOpenUntilMs) {
    return { available: false, baseUrl: null, version: "", platformSupported: null, config: null };
  }
  if (!force && !skipCache && cachedHealth && Date.now() < cachedHealth.expiresAt) {
    return { ...cachedHealth.value };
  }
  if (!force && !skipCache && healthInFlight) {
    return healthInFlight;
  }

  const requestGeneration = bridgeGeneration;
  const run = (async () => {
    const res = await requestVetroAudioBridge("/health", {
      method: "GET",
      timeoutMs: HEALTH_TIMEOUT_MS,
      bypassCircuitBreaker: force
    });
    const data = res.data;
    const available = Boolean(
      res.ok &&
      data &&
      data.ok === true &&
      data.enabled !== false &&
      data.platformSupported !== false
    );
    const value = {
      available,
      baseUrl: available ? res.baseUrl : null,
      version: String(data?.version || ""),
      platformSupported:
        typeof data?.platformSupported === "boolean" ? data.platformSupported : null,
      config: data?.config && typeof data.config === "object" ? { ...data.config } : null
    };
    if (requestGeneration === bridgeGeneration) {
      if (available && value.platformSupported !== false) {
        circuitOpenUntilMs = 0;
      }
      cachedHealth = {
        value,
        expiresAt: Date.now() + (available ? HEALTH_CACHE_TTL_MS : 10_000)
      };
    }
    return { ...value };
  })().finally(() => {
    if (healthInFlight === run) {
      healthInFlight = null;
    }
  });

  healthInFlight = run;
  return run;
}

export async function probeVetroAudioTracks(
  url,
  headers = {},
  { timeoutMs = PROBE_TIMEOUT_MS } = {}
) {
  const cleanUrl = String(url || "").trim();
  if (!isVetroAudioBridgeSupportedUrl(cleanUrl) || !isVetroAudioBridgeEnabledAndConfigured()) {
    return null;
  }
  const cached = probeCache.get(cleanUrl);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.tracks.map((t) => ({ ...t }));
  }
  const res = await requestVetroAudioBridge("/probe", {
    method: "POST",
    body: {
      url: cleanUrl,
      headers: headers && typeof headers === "object" ? headers : {},
      timeoutMs
    },
    timeoutMs: Math.max(timeoutMs + 2000, PROBE_TIMEOUT_MS)
  });
  if (!res.ok || !Array.isArray(res.data?.tracks)) {
    return null;
  }
  const tracks = res.data.tracks.map((track, index) => {
    const codecValue = String(track?.codec || track?.codecFamily || track?.codecName || "").trim();
    const channelCount = Number(track?.channelCount ?? track?.channels ?? 0) || 0;
    const embeddedIdx = embeddedIndexOfTrack(track, index);
    return {
      ...track,
      codec: codecValue,
      codec_name: String(track?.codec_name || track?.codecName || codecValue).trim(),
      channelCount: channelCount > 0 ? channelCount : undefined,
      channels: channelCount > 0 ? channelCount : track?.channels,
      name: track?.name || track?.title || "",
      embeddedTrackIndex: embeddedIdx,
      audioOrdinal: embeddedIdx,
      streamIndex: streamIndexOfTrack(track)
    };
  });
  probeCache.set(cleanUrl, {
    tracks,
    expiresAt: Date.now() + PROBE_CACHE_TTL_MS
  });
  return tracks.map((t) => ({ ...t }));
}

export async function openVetroAudioSession({
  url,
  headers = {},
  streamIndex = null,
  audioOrdinal = 0,
  startPositionMs = 0,
  paused = false,
  gainDb = 0,
  outputMode = undefined,
  avOffsetMs = undefined,
  bypassCircuitBreaker = false
} = {}) {
  const payload = {
    url: String(url || "").trim(),
    headers: headers && typeof headers === "object" ? headers : {},
    audioOrdinal: Math.max(0, Math.trunc(Number(audioOrdinal) || 0)),
    startPositionMs: Math.max(0, Math.round(Number(startPositionMs) || 0)),
    paused: Boolean(paused),
    gainDb: Math.max(0, Math.min(MAX_GAIN_DB, Number(gainDb) || 0))
  };
  const normalizedStreamIndex = parseOptionalNonNegativeInt(streamIndex);
  if (normalizedStreamIndex !== null) {
    payload.streamIndex = normalizedStreamIndex;
  }
  if (outputMode) {
    payload.outputMode = String(outputMode);
  }
  if (typeof avOffsetMs === "number" && Number.isFinite(avOffsetMs)) {
    payload.avOffsetMs = Math.round(avOffsetMs);
  }
  return requestVetroAudioBridge("/session/open", {
    method: "POST",
    body: payload,
    timeoutMs: OPEN_TIMEOUT_MS,
    bypassCircuitBreaker: Boolean(bypassCircuitBreaker)
  });
}

export async function playVetroAudioSession(sessionId, positionMs = null) {
  if (!sessionId) {
    return { ok: false, status: 0, data: null, error: "missing-session" };
  }
  const body = { sessionId };
  if (positionMs != null && Number.isFinite(Number(positionMs))) {
    body.positionMs = Math.max(0, Math.round(Number(positionMs)));
  }
  return requestVetroAudioBridge("/session/play", {
    method: "POST",
    body,
    timeoutMs: CONTROL_TIMEOUT_MS
  });
}

export async function pauseVetroAudioSession(
  sessionId,
  positionMs = null,
  { preferredBaseUrl = null } = {}
) {
  if (!sessionId) {
    return { ok: false, status: 0, data: null, error: "missing-session" };
  }
  const body = { sessionId };
  if (positionMs != null && Number.isFinite(Number(positionMs))) {
    body.positionMs = Math.max(0, Math.round(Number(positionMs)));
  }
  return requestVetroAudioBridge("/session/pause", {
    method: "POST",
    body,
    timeoutMs: CONTROL_TIMEOUT_MS,
    preferredBaseUrl
  });
}

export async function seekStartVetroAudioSession(
  sessionId,
  targetMs = null,
  { fallbackToPause = false, preferredBaseUrl = null } = {}
) {
  if (!sessionId) {
    return { ok: false, status: 0, data: null, error: "missing-session" };
  }
  const normalizedTargetMs =
    targetMs != null && Number.isFinite(Number(targetMs))
      ? Math.max(0, Math.round(Number(targetMs)))
      : null;
  const cachedBaseUrl =
    trimTrailingSlash(preferredBaseUrl || "") ||
    activeBaseUrl ||
    lastHealthyBaseUrl ||
    getVetroAudioBridgeCandidateBaseUrls({ preferredBaseUrl })[0] ||
    null;
  if (cachedBaseUrl && seekStartUnsupportedBaseUrls.has(cachedBaseUrl)) {
    if (fallbackToPause) {
      return pauseVetroAudioSession(sessionId, normalizedTargetMs, { preferredBaseUrl });
    }
    return {
      ok: false,
      status: 404,
      data: { ok: false, error: "Not found" },
      baseUrl: cachedBaseUrl,
      error: "Not found"
    };
  }
  const body = { sessionId };
  if (normalizedTargetMs != null) {
    body.targetMs = normalizedTargetMs;
  }
  const res = await requestVetroAudioBridge("/session/seek-start", {
    method: "POST",
    body,
    timeoutMs: CONTROL_TIMEOUT_MS,
    preferredBaseUrl
  });
  const isLegacyNotFound =
    res.status === 404 &&
    String(res.error || res.data?.error || "")
      .trim()
      .toLowerCase() === "not found";
  if (isLegacyNotFound) {
    const cacheKey = trimTrailingSlash(res.baseUrl || cachedBaseUrl || "");
    if (cacheKey) {
      seekStartUnsupportedBaseUrls.add(cacheKey);
    }
    if (fallbackToPause) {
      return pauseVetroAudioSession(sessionId, normalizedTargetMs, { preferredBaseUrl });
    }
  }
  return res;
}

export async function seekVetroAudioSession(sessionId, positionMs = 0, paused = false) {
  if (!sessionId) {
    return { ok: false, status: 0, data: null, error: "missing-session" };
  }
  return requestVetroAudioBridge("/session/seek", {
    method: "POST",
    body: {
      sessionId,
      positionMs: Math.max(0, Math.round(Number(positionMs) || 0)),
      paused: Boolean(paused)
    },
    timeoutMs: SEEK_SWITCH_TIMEOUT_MS
  });
}

export async function switchVetroAudioTrack(
  sessionId,
  { streamIndex = null, audioOrdinal = 0, positionMs = 0, paused = false } = {}
) {
  if (!sessionId) {
    return { ok: false, status: 0, data: null, error: "missing-session" };
  }
  const body = {
    sessionId,
    audioOrdinal: Math.max(0, Math.trunc(Number(audioOrdinal) || 0)),
    positionMs: Math.max(0, Math.round(Number(positionMs) || 0)),
    paused: Boolean(paused)
  };
  const normalizedStreamIndex = parseOptionalNonNegativeInt(streamIndex);
  if (normalizedStreamIndex !== null) {
    body.streamIndex = normalizedStreamIndex;
  }
  return requestVetroAudioBridge("/session/switch-track", {
    method: "POST",
    body,
    timeoutMs: SEEK_SWITCH_TIMEOUT_MS
  });
}

export async function syncVetroAudioSession(
  sessionId,
  { videoTimeMs = 0, buffering = false, paused = false, gainDb = 0, rttEstimateMs = 0 } = {}
) {
  if (!sessionId) {
    return { ok: false, status: 0, data: null, error: "missing-session" };
  }
  return requestVetroAudioBridge("/session/sync", {
    method: "POST",
    body: {
      sessionId,
      videoTimeMs: Math.max(0, Number(videoTimeMs) || 0),
      buffering: Boolean(buffering),
      paused: Boolean(paused),
      gainDb: Math.max(0, Math.min(MAX_GAIN_DB, Number(gainDb) || 0)),
      rttEstimateMs: Math.max(0, Number(rttEstimateMs) || 0)
    },
    timeoutMs: SYNC_TIMEOUT_MS
  });
}

export async function stopVetroAudioSession(
  sessionId = null,
  { keepalive = false, baseUrl = null } = {}
) {
  return requestVetroAudioBridge("/session/stop", {
    method: "POST",
    body: sessionId ? { sessionId } : {},
    timeoutMs: CONTROL_TIMEOUT_MS,
    keepalive,
    bypassCircuitBreaker: true,
    allowWhenDisabled: true,
    suppressCircuitTrip: true,
    preferredBaseUrl: baseUrl
  });
}

export async function restoreVetroAudioAlsa({ keepalive = false, baseUrl = null } = {}) {
  return requestVetroAudioBridge("/restore-alsa", {
    method: "POST",
    body: {},
    timeoutMs: CONTROL_TIMEOUT_MS,
    keepalive,
    bypassCircuitBreaker: true,
    allowWhenDisabled: true,
    suppressCircuitTrip: true,
    preferredBaseUrl: baseUrl
  });
}

function clampGainDb(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return Math.max(0, Math.min(MAX_GAIN_DB, num));
}

function isStateActive(controller, state) {
  return Boolean(state && controller.vetroAudioBridgeState === state && !state.cancelled);
}

function hasAvPlayDisableAudioSupport(controller) {
  return typeof controller.getAvPlay?.()?.disableAudioStream === "function";
}

function emitBridgeChanged(controller, detail = {}) {
  try {
    controller.emitVideoEvent?.("vetroaudiobridgechanged", detail);
  } catch (_) {
    // Best-effort UI notification.
  }
}

function enqueueBridgeControl(controller, state, fn) {
  state.controlInFlight = Number(state.controlInFlight || 0) + 1;
  const prev = state.controlChain || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      if (!isStateActive(controller, state) || state.fallingBack) {
        return null;
      }
      return fn();
    })
    .finally(() => {
      state.controlInFlight = Math.max(0, Number(state.controlInFlight || 0) - 1);
      if (
        state.controlInFlight === 0 &&
        isStateActive(controller, state) &&
        state.sessionId &&
        !state.fallingBack &&
        !state.switchingTrack
      ) {
        if (state.syncFollowUpNeeded) {
          state.syncFollowUpNeeded = false;
          void runSyncTick(controller, state, { immediate: true });
        }
        if (state.syncTimer == null) {
          scheduleSyncLoop(controller, state);
        }
      }
    });
  state.controlChain = next.catch(() => {});
  return next;
}

function readAvPlayPositionMs(controller, fallbackMs = 0) {
  const normalizedFallback = Math.max(0, Number(fallbackMs) || 0);
  try {
    const avplay = controller.getAvPlay?.();
    const nativeMs = Number(avplay?.getCurrentTime?.());
    if (Number.isFinite(nativeMs) && nativeMs >= 0) {
      if (nativeMs === 0 && normalizedFallback > 1000) {
        const avplayState = String(controller.getAvPlayState?.() || "").toUpperCase();
        if (
          avplayState === "IDLE" ||
          avplayState === "READY" ||
          controller.avplaySeekInFlight ||
          !controller.avplayReady
        ) {
          return normalizedFallback;
        }
      }
      return nativeMs;
    }
  } catch (_) {
    // Fall back to cached timeline.
  }
  const cached = Number(controller.avplayCurrentTimeMs);
  if (Number.isFinite(cached) && cached >= 0) {
    if (cached === 0 && normalizedFallback > 1000) {
      return normalizedFallback;
    }
    return cached;
  }
  return normalizedFallback;
}

function clearSyncTimer(state) {
  if (!state) return;
  if (state.syncTimer != null) {
    clearTimeout(state.syncTimer);
    state.syncTimer = null;
  }
}

function clearBufferingTimer(state) {
  if (!state) return;
  if (state.bufferingTimer != null) {
    clearTimeout(state.bufferingTimer);
    state.bufferingTimer = null;
  }
}

function hasNewerActiveBridge(controller) {
  const current = controller.vetroAudioBridgeState;
  return Boolean(current && !current.cancelled && !current.fallingBack);
}

function trackPendingStop(controller, promise) {
  const settled = Promise.resolve(promise)
    .catch(() => {})
    .finally(() => {
      if (controller.vetroAudioBridgePendingStop === settled) {
        controller.vetroAudioBridgePendingStop = null;
      }
    });
  controller.vetroAudioBridgePendingStop = settled;
  return settled;
}

async function awaitPendingStop(controller, timeoutMs = 1500) {
  const pending = controller.vetroAudioBridgePendingStop;
  if (!pending) {
    return;
  }
  let timer = null;
  try {
    await Promise.race([
      pending,
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      })
    ]);
  } finally {
    if (timer != null) {
      clearTimeout(timer);
    }
  }
}

function closeBridgeState(controller, state, { keepalive = false, skipRemoteStop = false } = {}) {
  if (!state) return;
  state.cancelled = true;
  clearSyncTimer(state);
  clearBufferingTimer(state);
  try {
    state.cancelReload?.();
  } catch (_) {}
  state.cancelReload = null;
  const baseUrl = state.baseUrl || null;
  if (skipRemoteStop) {
    state.sessionId = null;
    return;
  }
  if (state.sessionId) {
    const sid = state.sessionId;
    state.sessionId = null;
    trackPendingStop(controller, stopVetroAudioSession(sid, { keepalive, baseUrl }));
  } else if (state.openRequested) {
    trackPendingStop(controller, restoreVetroAudioAlsa({ keepalive, baseUrl }));
  }
}

function reloadAvPlayForBridge(
  controller,
  {
    url,
    headers,
    sourceType,
    positionMs = 0,
    disableAudio = false,
    resumePlayback = true,
    shouldResume = null,
    onReady = null
  }
) {
  const video = controller.video;
  if (!video || typeof controller.playWithAvPlay !== "function") {
    return Promise.reject(new Error("AVPlay unavailable"));
  }
  try {
    controller.vetroAudioBridgeReloadCancel?.();
  } catch (_) {}
  controller.vetroAudioBridgeReloadCancel = null;

  const normalizedPosMs = Math.max(0, Math.round(Number(positionMs) || 0));
  const playToken = controller.playRequestToken;
  const wantResume = () =>
    typeof shouldResume === "function" ? Boolean(shouldResume()) : Boolean(resumePlayback);

  return new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const cancelFn = () => fail(new Error("cancelled"));
    const cleanup = () => {
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
      video.removeEventListener?.("loadedmetadata", onLoaded);
      video.removeEventListener?.("playing", onPlaying);
      video.removeEventListener?.("error", onError);
      if (controller.vetroAudioBridgeReloadCancel === cancelFn) {
        controller.vetroAudioBridgeReloadCancel = null;
      }
      if (controller.vetroAudioBridgeState?.cancelReload === cancelFn) {
        controller.vetroAudioBridgeState.cancelReload = null;
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err || "AVPlay reload failed")));
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onLoaded = () => {
      if (playToken !== controller.playRequestToken) {
        fail(new Error("cancelled"));
        return;
      }
      video.removeEventListener?.("loadedmetadata", onLoaded);
      try {
        onReady?.();
      } catch (_) {}
      if (wantResume() || controller.startupAudioGateActive) {
        succeed();
      }
    };
    const onPlaying = () => {
      if (playToken !== controller.playRequestToken) {
        fail(new Error("cancelled"));
        return;
      }
      if (!wantResume() && !controller.startupAudioGateActive) {
        controller.pause?.();
      }
      succeed();
    };
    const onError = () => {
      if (playToken !== controller.playRequestToken) {
        fail(new Error("cancelled"));
        return;
      }
      fail(new Error("AVPlay reload error"));
    };

    controller.vetroAudioBridgeReloadCancel = cancelFn;
    if (controller.vetroAudioBridgeState) {
      controller.vetroAudioBridgeState.cancelReload = cancelFn;
    }
    video.addEventListener?.("loadedmetadata", onLoaded);
    video.addEventListener?.("playing", onPlaying);
    video.addEventListener?.("error", onError);
    timer = setTimeout(() => fail(new Error("AVPlay reload timeout")), 30_000);

    controller.vetroAudioBridgeDisabledForNextAvPlay = Boolean(disableAudio);
    const started = controller.playWithAvPlay(
      url,
      headers || {},
      sourceType || null,
      playToken,
      url
    );
    if (!started) {
      controller.vetroAudioBridgeDisabledForNextAvPlay = false;
      fail(new Error("playWithAvPlay failed"));
      return;
    }
    if (normalizedPosMs > 0 && !controller.avplayPreparedHandled) {
      controller.avplayDeferredSeekMs = normalizedPosMs;
    }
  });
}

function scheduleSyncLoop(controller, state) {
  if (
    !isStateActive(controller, state) ||
    !state.sessionId ||
    state.fallingBack ||
    state.switchingTrack
  ) {
    return;
  }
  clearSyncTimer(state);
  const usePlayingInterval = Boolean(
    (controller.isPlaying || state.playDispatched) &&
    !state.paused &&
    !state.preparing &&
    !controller.startupAudioGateActive
  );
  const delayMs = usePlayingInterval ? SYNC_PLAYING_INTERVAL_MS : SYNC_PAUSED_INTERVAL_MS;
  state.syncTimer = setTimeout(() => {
    state.syncTimer = null;
    void runSyncTick(controller, state).finally(() => {
      if (
        isStateActive(controller, state) &&
        state.sessionId &&
        !state.fallingBack &&
        !state.switchingTrack
      ) {
        scheduleSyncLoop(controller, state);
      }
    });
  }, delayMs);
}

async function runSyncTick(controller, state, { immediate = false } = {}) {
  if (
    !isStateActive(controller, state) ||
    !state.sessionId ||
    state.fallingBack ||
    state.switchingTrack
  ) {
    return;
  }
  if (Number(state.controlInFlight || 0) > 0) {
    if (immediate) {
      state.syncFollowUpNeeded = true;
    }
    return;
  }
  if (state.syncInFlight) {
    if (immediate) {
      state.syncFollowUpNeeded = true;
    }
    return;
  }
  state.syncInFlight = true;
  state.syncFollowUpNeeded = false;
  const startedAt =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  try {
    const isPreparing = Boolean(state.preparing);
    const avplayState = String(controller.getAvPlayState?.() || "").toUpperCase();
    const avplayNotPlaying = Boolean(avplayState && avplayState !== "PLAYING");
    const paused = Boolean(
      isPreparing ||
      state.paused ||
      !controller.isPlaying ||
      controller.startupAudioGateActive ||
      avplayNotPlaying
    );
    const bufferingDebouncing = Boolean(state.buffering && state.bufferingTimer != null);
    const bufferingStartedAt = Number(controller.avplayBufferingStartedAt || 0);
    const avplayBufferingSustained =
      bufferingStartedAt > 0 && Date.now() - bufferingStartedAt >= BUFFERING_DEBOUNCE_MS;
    const buffering = Boolean(
      isPreparing ||
      (state.buffering && !bufferingDebouncing) ||
      controller.avplaySeekInFlight ||
      (!controller.avplayReady && !bufferingDebouncing) ||
      avplayBufferingSustained
    );
    if (!isPreparing) {
      state.bufferingReported = buffering;
    }
    const videoTimeMs = isPreparing
      ? Math.max(0, Number(state.lastPositionMs) || 0)
      : readAvPlayPositionMs(controller, state.lastPositionMs);
    state.lastPositionMs = videoTimeMs;

    const res = await syncVetroAudioSession(state.sessionId, {
      videoTimeMs,
      buffering,
      paused,
      gainDb: state.gainDb,
      rttEstimateMs: state.lastRttMs
    });
    if (!isStateActive(controller, state)) {
      return;
    }
    const elapsed =
      (typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now()) - startedAt;
    if (Number.isFinite(elapsed) && elapsed >= 0) {
      state.lastRttMs = Math.min(2000, Math.round(elapsed));
    }
    if (res.ok) {
      state.consecutiveSyncFailures = 0;
      if (!paused && !buffering) {
        state.playDispatched = true;
        state.seekPaused = false;
      }
      return;
    }
    state.consecutiveSyncFailures += 1;
    if (res.status === 404 || state.consecutiveSyncFailures >= MAX_CONSECUTIVE_SYNC_FAILURES) {
      void fallbackFromBridge(controller, state);
    }
  } catch (_) {
    if (!isStateActive(controller, state)) {
      return;
    }
    state.consecutiveSyncFailures += 1;
    if (state.consecutiveSyncFailures >= MAX_CONSECUTIVE_SYNC_FAILURES) {
      void fallbackFromBridge(controller, state);
    }
  } finally {
    state.syncInFlight = false;
    if (
      state.syncFollowUpNeeded &&
      isStateActive(controller, state) &&
      state.sessionId &&
      !state.fallingBack &&
      !state.switchingTrack &&
      Number(state.controlInFlight || 0) === 0
    ) {
      state.syncFollowUpNeeded = false;
      void runSyncTick(controller, state, { immediate: true });
    }
  }
}

function getUnconfirmedStopDrainMs() {
  const override = Number(globalThis.__NUVIO_VETRO_UNCONFIRMED_STOP_WAIT_MS__);
  if (Number.isFinite(override) && override >= 0) {
    return override;
  }
  return UNCONFIRMED_STOP_DEC1_DRAIN_MS;
}

async function waitForUnconfirmedDec1Drain(controller, drainMs, expectedPlayToken) {
  const targetMs = Math.max(0, Number(drainMs) || 0);
  if (targetMs <= 0) {
    return Boolean(
      !controller.destroyed &&
      controller.playRequestToken === expectedPlayToken &&
      controller.vetroAudioBridgeState === null &&
      controller.isUsingAvPlay?.()
    );
  }
  const deadline = Date.now() + targetMs;
  while (Date.now() < deadline) {
    if (
      controller.destroyed ||
      controller.playRequestToken !== expectedPlayToken ||
      controller.vetroAudioBridgeState !== null ||
      !controller.isUsingAvPlay?.()
    ) {
      return false;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(50, remaining)));
  }
  return Boolean(
    !controller.destroyed &&
    controller.playRequestToken === expectedPlayToken &&
    controller.vetroAudioBridgeState === null &&
    controller.isUsingAvPlay?.()
  );
}

async function fallbackFromBridge(controller, state) {
  if (!isStateActive(controller, state) || state.fallingBack) {
    return;
  }
  const wasPreparing = Boolean(state.preparing);
  const fallbackPlayToken = controller.playRequestToken;
  state.fallingBack = true;
  state.preparing = false;
  state.reloadingAvPlay = false;
  state.switchingTrack = false;
  clearSyncTimer(state);
  clearBufferingTimer(state);
  try {
    state.cancelReload?.();
  } catch (_) {}
  state.cancelReload = null;

  if (!controller.vetroAudioBridgeFailures) {
    controller.vetroAudioBridgeFailures = new Set();
  }
  controller.vetroAudioBridgeFailures.add(`${state.originalUrl}|${state.embeddedIndex}`);

  const sid = state.sessionId;
  const baseUrl = state.baseUrl || null;
  state.sessionId = null;
  let stopConfirmed = false;
  if (sid) {
    const stopRes = await stopVetroAudioSession(sid, { baseUrl }).catch(() => null);
    stopConfirmed = Boolean(stopRes && (stopRes.ok || stopRes.status === 404));
  } else {
    const restoreRes = await restoreVetroAudioAlsa({ baseUrl }).catch(() => null);
    stopConfirmed = Boolean(restoreRes && restoreRes.ok);
  }

  if (controller.vetroAudioBridgeState === state) {
    controller.vetroAudioBridgeState = null;
  }
  controller.vetroAudioBridgeDisabledForNextAvPlay = false;
  emitBridgeChanged(controller, {
    fallback: true,
    isStartup: Boolean(state.isStartup),
    embeddedIndex: state.embeddedIndex
  });

  const emitFallbackReady = () => {
    if (typeof state.onFallback === "function") {
      state.onFallback();
      emitBridgeChanged(controller, { fallback: true, isStartup: Boolean(state.isStartup) });
      return;
    }
    emitBridgeChanged(controller, {
      fallback: true,
      fallbackReady: true,
      isStartup: Boolean(state.isStartup),
      embeddedIndex: state.embeddedIndex
    });
  };

  const needsAvPlayReload = Boolean(controller.vetroAudioBridgeAvPlayAudioDisabled);
  const positionMs = wasPreparing
    ? Math.max(0, Number(state.lastPositionMs) || 0)
    : readAvPlayPositionMs(controller, state.lastPositionMs);
  if (needsAvPlayReload && controller.isUsingAvPlay?.()) {
    if (sid && !stopConfirmed) {
      const safeToReload = await waitForUnconfirmedDec1Drain(
        controller,
        getUnconfirmedStopDrainMs(),
        fallbackPlayToken
      );
      if (!safeToReload) {
        if (!controller.destroyed && controller.vetroAudioBridgeState === null) {
          emitFallbackReady();
        }
        return;
      }
    }
    let notifiedReady = false;
    await reloadAvPlayForBridge(controller, {
      url: state.originalUrl,
      headers: state.headers,
      sourceType: state.sourceType,
      positionMs,
      disableAudio: false,
      resumePlayback: Boolean(state.resumePlayback || controller.isPlaying),
      onReady: () => {
        notifiedReady = true;
        emitFallbackReady();
      }
    }).catch(() => {});
    if (!notifiedReady) {
      emitFallbackReady();
    }
    return;
  }

  if (state.pausedForPrepare && controller.isPlaying) {
    try {
      controller.getAvPlay()?.play?.();
    } catch (_) {}
  }
  emitFallbackReady();
}

function shouldProbeUnknownContainer(url, hint = {}, requestedUrl = "", sourceType = "") {
  if (hint?.shouldProbeWithBridge === true) {
    return true;
  }
  const normalizedMime = String(sourceType || "")
    .trim()
    .toLowerCase();
  if (/matroska|audio\/(?:x-)?flac|audio\/wav|video\/mp2t/.test(normalizedMime)) {
    return true;
  }
  const combined =
    `${String(url || "")} ${String(requestedUrl || "")} ${String(hint?.filenameHint || "")} ${String(hint?.streamTitle || "")}`.toLowerCase();
  return /\.(mkv|m2ts|ts|flac|wav|mka)(?:[?#]|$)|\b(dts|dts-hd|dtshd|dtsx|truehd|mlp|flac|lpcm|remux)\b/i.test(
    combined
  );
}

export function createVetroAudioBridgeMethods() {
  return {
    isVetroAudioBridgeActive() {
      const state = this.vetroAudioBridgeState;
      return Boolean(
        state && !state.cancelled && !state.fallingBack && (state.active || state.preparing)
      );
    },
    isVetroAudioBridgePreparing() {
      const state = this.vetroAudioBridgeState;
      return Boolean(state && !state.cancelled && !state.fallingBack && state.preparing);
    },
    isVetroAudioBridgeBuffering() {
      if (this.vetroAudioBridgeReloadCancel) {
        return true;
      }
      const state = this.vetroAudioBridgeState;
      return Boolean(
        state &&
        !state.cancelled &&
        !state.fallingBack &&
        (state.preparing || state.switchingTrack || state.cancelReload)
      );
    },
    isAvPlayAudioDisabledForVetroBridge() {
      return Boolean(this.vetroAudioBridgeAvPlayAudioDisabled || this.isVetroAudioBridgeActive());
    },
    hasVetroAudioBridgeFailed(embeddedIndex) {
      if (!Platform.isTizen()) {
        return false;
      }
      const url = this.vetroAudioBridgeState?.originalUrl || this.currentPlaybackUrl;
      return Boolean(this.vetroAudioBridgeFailures?.has(`${url}|${embeddedIndex}`));
    },
    hasAnyVetroAudioBridgeFailures() {
      return Boolean(
        this.vetroAudioBridgeFailures?.size > 0 || this.tizenDtsAudioFailures?.size > 0
      );
    },
    clearVetroAudioBridgeFailure(embeddedIndex, url = null) {
      const idx = Math.max(0, Math.trunc(Number(embeddedIndex) || 0));
      const suffix = `|${idx}`;
      const candidateUrls = [
        url,
        this.vetroAudioBridgeState?.originalUrl,
        this.currentPlaybackUrl,
        this.avplayUrl
      ]
        .map((v) => String(v || "").trim())
        .filter(Boolean);
      const pruneSet = (set) => {
        if (!set || typeof set.delete !== "function") return;
        for (const u of candidateUrls) {
          set.delete(`${u}${suffix}`);
        }
        if (typeof set.forEach === "function") {
          const toDelete = [];
          set.forEach((key) => {
            if (typeof key === "string" && key.endsWith(suffix)) {
              toDelete.push(key);
            }
          });
          toDelete.forEach((key) => set.delete(key));
        }
      };
      pruneSet(this.vetroAudioBridgeFailures);
      pruneSet(this.tizenDtsAudioFailures);
    },
    clearVetroAudioBridgeFailures() {
      if (
        this.vetroAudioBridgeFailures &&
        typeof this.vetroAudioBridgeFailures.clear === "function"
      ) {
        this.vetroAudioBridgeFailures.clear();
      }
      if (this.tizenDtsAudioFailures && typeof this.tizenDtsAudioFailures.clear === "function") {
        this.tizenDtsAudioFailures.clear();
      }
    },
    getVetroAudioBridgeGainDb() {
      return clampGainDb(this.vetroAudioBridgeGainDb);
    },
    setVetroAudioBridgeGainDb(db = 0) {
      const clamped = clampGainDb(db);
      this.vetroAudioBridgeGainDb = clamped;
      const state = this.vetroAudioBridgeState;
      if (state && !state.cancelled && !state.fallingBack) {
        state.gainDb = clamped;
        if (state.sessionId && state.active) {
          void runSyncTick(this, state, { immediate: true });
        }
      }
      return clamped;
    },
    stopVetroAudioBridge({
      resetFailures = false,
      keepPendingPrecheck = false,
      keepalive = false,
      resetProbedTracks = false,
      preserveSuspended = false,
      skipRemoteStop = false
    } = {}) {
      const state = this.vetroAudioBridgeState;
      this.vetroAudioBridgeState = null;
      this.vetroAudioBridgeDisabledForNextAvPlay = false;
      if (!preserveSuspended) {
        this.vetroAudioBridgeSuspendedState = null;
      }
      try {
        this.vetroAudioBridgeReloadCancel?.();
      } catch (_) {}
      this.vetroAudioBridgeReloadCancel = null;
      if (!keepPendingPrecheck) {
        this.vetroAudioBridgeStartupPrecheck = null;
      }
      if (resetProbedTracks) {
        this.vetroAudioBridgeProbedTracks = null;
      } else if (
        state &&
        Array.isArray(state.tracks) &&
        state.tracks.length &&
        !this.vetroAudioBridgeProbedTracks?.tracks?.length
      ) {
        this.vetroAudioBridgeProbedTracks = {
          url: state.originalUrl || "",
          requestedUrl: this.currentPlaybackUrl || state.originalUrl || "",
          tracks: state.tracks.map((t) => ({ ...t }))
        };
      }
      if (state) {
        closeBridgeState(this, state, { keepalive, skipRemoteStop });
      }
      if (resetFailures || !this.vetroAudioBridgeFailures) {
        this.vetroAudioBridgeFailures = new Set();
      }
      if (state) {
        emitBridgeChanged(this);
      }
    },
    suspendVetroAudioBridge({ keepalive = true } = {}) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return false;
      }
      const positionMs = state.preparing
        ? Math.max(0, Number(state.lastPositionMs) || 0)
        : readAvPlayPositionMs(this, state.lastPositionMs);
      const snapshot = {
        originalUrl: state.originalUrl,
        headers: { ...(state.headers || {}) },
        sourceType: state.sourceType || null,
        embeddedIndex: state.embeddedIndex,
        streamIndex: state.streamIndex,
        track: state.trackInfo || null,
        tracks: Array.isArray(state.tracks) ? state.tracks.map((t) => ({ ...t })) : [],
        isStartup: Boolean(state.isStartup),
        resumePlayback: Boolean(
          state.preparing ? state.resumePlayback : !state.paused || this.isPlaying
        ),
        pausedForPrepare: Boolean(state.pausedForPrepare),
        lastPositionMs: positionMs,
        onReady: state.onReady || null,
        onFallback: state.onFallback || null
      };
      this.stopVetroAudioBridge({ keepalive, preserveSuspended: true });
      this.vetroAudioBridgeSuspendedState = snapshot;
      return true;
    },
    resumeVetroAudioBridgeFromSuspend() {
      const suspended = this.vetroAudioBridgeSuspendedState;
      this.vetroAudioBridgeSuspendedState = null;
      if (!suspended || !Platform.isTizen() || !this.video || !this.isUsingAvPlay?.()) {
        return false;
      }
      const currentState = this.vetroAudioBridgeState;
      if (currentState && !currentState.cancelled && !currentState.fallingBack) {
        return false;
      }
      if (
        this.currentPlaybackUrl &&
        suspended.originalUrl &&
        this.currentPlaybackUrl !== suspended.originalUrl
      ) {
        return false;
      }
      const resumeAfterSwitch = Boolean(suspended.resumePlayback || this.isPlaying);
      const started = this.setVetroAudioBridgeTrack({
        track: suspended.track,
        embeddedIndex: suspended.embeddedIndex,
        streamIndex: suspended.streamIndex,
        attempt: true,
        resumeAfterSwitch,
        selectNativeTrack: suspended.onReady,
        selectFallback: suspended.onFallback,
        tracks: suspended.tracks,
        originalUrl: suspended.originalUrl,
        headers: suspended.headers,
        sourceType: suspended.sourceType,
        isStartup: suspended.isStartup,
        fallbackPositionMs: suspended.lastPositionMs
      });
      if (started) {
        return true;
      }
      if (!this.vetroAudioBridgeAvPlayAudioDisabled) {
        if (suspended.pausedForPrepare && resumeAfterSwitch) {
          try {
            this.getAvPlay()?.play?.();
          } catch (_) {}
        }
        if (typeof suspended.onFallback === "function") {
          suspended.onFallback();
          emitBridgeChanged(this, { fallback: true, isStartup: suspended.isStartup });
        }
        return false;
      }
      const livePosMs = readAvPlayPositionMs(this, 0);
      const posMs = livePosMs > 0 ? livePosMs : Math.max(0, Number(suspended.lastPositionMs) || 0);
      const emitFallbackReady = () => {
        if (typeof suspended.onFallback === "function") {
          suspended.onFallback();
          emitBridgeChanged(this, { fallback: true, isStartup: suspended.isStartup });
          return;
        }
        emitBridgeChanged(this, {
          fallback: true,
          fallbackReady: true,
          isStartup: suspended.isStartup,
          embeddedIndex: suspended.embeddedIndex
        });
      };
      let notifiedReady = false;
      void reloadAvPlayForBridge(this, {
        url: suspended.originalUrl,
        headers: suspended.headers,
        sourceType: suspended.sourceType,
        positionMs: posMs,
        disableAudio: false,
        resumePlayback: resumeAfterSwitch,
        onReady: () => {
          notifiedReady = true;
          emitFallbackReady();
        }
      })
        .then(() => {
          if (!notifiedReady) {
            emitFallbackReady();
          }
        })
        .catch(() => {
          if (!notifiedReady) {
            emitFallbackReady();
          }
        });
      return true;
    },
    async prepareVetroAudioBridgeForStartup({
      playbackUrl,
      requestHeaders = {},
      sourceType = null,
      playToken = null,
      requestedUrl = playbackUrl,
      startupHint = null
    } = {}) {
      this.vetroAudioBridgeStartupPrecheck = null;
      this.vetroAudioBridgeDisabledForNextAvPlay = false;
      this.vetroAudioBridgeSuspendedState = null;

      if (
        !startupHint ||
        !Platform.isTizen() ||
        !hasAvPlayDisableAudioSupport(this) ||
        !isVetroAudioBridgeEnabledAndConfigured() ||
        !isVetroAudioBridgeSupportedUrl(playbackUrl) ||
        this.isLivePlaybackItemType?.()
      ) {
        return { useBridge: false };
      }

      const health = await checkVetroAudioBridgeHealth({ skipCache: true });
      if (!health.available || !this.isPlaybackRequestActive?.(playToken, playbackUrl)) {
        return { useBridge: false };
      }

      let tracks = Array.isArray(startupHint.tracks) ? startupHint.tracks.filter(Boolean) : [];
      const needsSampleRateProbe = hasUnprobedFlacOrPcmTrack(tracks);
      if (
        (!tracks.length &&
          shouldProbeUnknownContainer(playbackUrl, startupHint, requestedUrl, sourceType)) ||
        needsSampleRateProbe
      ) {
        const probed = await probeVetroAudioTracks(playbackUrl, requestHeaders, {
          timeoutMs: 8000
        });
        if (!this.isPlaybackRequestActive?.(playToken, playbackUrl)) {
          return { useBridge: false };
        }
        if (Array.isArray(probed) && probed.length) {
          this.vetroAudioBridgeProbedTracks = {
            url: playbackUrl,
            requestedUrl: String(requestedUrl || "").trim() || playbackUrl,
            tracks: probed.map((t) => ({ ...t }))
          };
          if (needsSampleRateProbe && tracks.length) {
            tracks = tracks.map((track, index) => {
              const idx = embeddedIndexOfTrack(track, index);
              const match = probed.find((pt, ptIdx) => embeddedIndexOfTrack(pt, ptIdx) === idx);
              if (!match) return track;
              return {
                ...track,
                sampleRate:
                  Number(track.sampleRate || 0) > 0 ? track.sampleRate : match.sampleRate || 0,
                streamIndex: track.streamIndex ?? match.streamIndex ?? null,
                codecFamily: track.codecFamily || match.codecFamily || "",
                codecName: track.codecName || match.codecName || "",
                bridgeEligible:
                  typeof match.bridgeEligible === "boolean"
                    ? match.bridgeEligible
                    : track.bridgeEligible
              };
            });
          } else {
            tracks = probed;
          }
        }
      }

      if (!tracks.length) {
        return { useBridge: false };
      }

      if (!this.vetroAudioBridgeProbedTracks?.tracks?.length) {
        this.vetroAudioBridgeProbedTracks = {
          url: playbackUrl,
          requestedUrl: String(requestedUrl || "").trim() || playbackUrl,
          tracks: tracks.map((t) => ({ ...t }))
        };
      }

      const picked = pickVetroStartupAudioTrack(tracks, {
        preferredLanguages: startupHint.preferredLanguages,
        rememberedPreference: startupHint.rememberedPreference
      });
      if (!picked || !picked.bridgeEligible) {
        return { useBridge: false };
      }

      const failKey = `${playbackUrl}|${picked.embeddedIndex}`;
      if (this.vetroAudioBridgeFailures?.has(failKey)) {
        return { useBridge: false };
      }

      const startPositionMs = Math.max(0, Math.round(Number(startupHint.startPositionMs || 0)));
      this.vetroAudioBridgeDisabledForNextAvPlay = true;
      this.vetroAudioBridgeStartupPrecheck = {
        url: playbackUrl,
        headers: { ...(requestHeaders || {}) },
        sourceType,
        playToken,
        startPositionMs,
        embeddedIndex: picked.embeddedIndex,
        streamIndex: picked.streamIndex,
        track: picked.track,
        tracks
      };
      return { useBridge: true, picked };
    },
    startPreparedStartupVetroAudioBridge() {
      const precheck = this.vetroAudioBridgeStartupPrecheck;
      this.vetroAudioBridgeStartupPrecheck = null;
      if (!precheck || !this.isUsingAvPlay?.() || !this.vetroAudioBridgeAvPlayAudioDisabled) {
        return false;
      }

      const token = Number(this.vetroAudioBridgeToken || 0) + 1;
      this.vetroAudioBridgeToken = token;
      const startPosMs = Math.max(
        0,
        Math.round(
          Number(
            this.avplayDeferredSeekMs || precheck.startPositionMs || this.avplayCurrentTimeMs || 0
          )
        )
      );
      const state = {
        token,
        isStartup: true,
        originalUrl: precheck.url,
        headers: precheck.headers || {},
        sourceType: precheck.sourceType || null,
        embeddedIndex: precheck.embeddedIndex,
        streamIndex: precheck.streamIndex,
        tracks: precheck.tracks || [],
        sessionId: null,
        baseUrl: null,
        openRequested: true,
        active: false,
        preparing: true,
        reloadingAvPlay: false,
        switchingTrack: false,
        fallingBack: false,
        cancelled: false,
        paused: false,
        playDispatched: false,
        seekPaused: false,
        buffering: false,
        bufferingReported: false,
        bufferingTimer: null,
        resumePlayback: true,
        pausedForPrepare: false,
        lastPositionMs: startPosMs,
        gainDb: this.getVetroAudioBridgeGainDb(),
        syncTimer: null,
        syncInFlight: false,
        syncFollowUpNeeded: false,
        controlChain: Promise.resolve(),
        controlInFlight: 0,
        consecutiveSyncFailures: 0,
        lastRttMs: 0,
        cancelReload: null,
        onReady: null,
        onFallback: null,
        trackInfo: precheck.track || null,
        outputFormat: null
      };
      this.vetroAudioBridgeState = state;
      this.desiredPlaybackRate = 1;
      this.applyAvPlayPlaybackRate?.(1);
      emitBridgeChanged(this);

      void (async () => {
        await awaitPendingStop(this);
        if (!isStateActive(this, state)) {
          return;
        }
        const res = await openVetroAudioSession({
          url: state.originalUrl,
          headers: state.headers,
          streamIndex: state.streamIndex,
          audioOrdinal: state.embeddedIndex,
          startPositionMs: startPosMs,
          paused: true,
          gainDb: state.gainDb
        });
        if (!isStateActive(this, state)) {
          if (!hasNewerActiveBridge(this) && res.ok && res.data?.sessionId) {
            trackPendingStop(
              this,
              stopVetroAudioSession(res.data.sessionId, { baseUrl: res.baseUrl })
            );
          }
          return;
        }
        if (!res.ok || !res.data?.sessionId) {
          await fallbackFromBridge(this, state);
          return;
        }
        state.sessionId = res.data.sessionId;
        state.baseUrl = res.baseUrl || null;
        state.trackInfo = res.data.track || state.trackInfo;
        state.outputFormat = res.data.outputFormat || null;
        state.active = true;
        this.clearVetroAudioBridgeFailure?.(state.embeddedIndex, state.originalUrl);
        state.preparing = false;
        scheduleSyncLoop(this, state);

        const avplayState = String(this.getAvPlayState?.() || "").toUpperCase();
        const shouldPlayNow = Boolean(
          !state.paused &&
          !state.playDispatched &&
          this.isPlaying &&
          !this.startupAudioGateActive &&
          !this.avplaySeekInFlight &&
          avplayState === "PLAYING"
        );
        if (shouldPlayNow) {
          state.playDispatched = true;
          const curMs = readAvPlayPositionMs(this, state.lastPositionMs);
          state.lastPositionMs = curMs;
          await enqueueBridgeControl(this, state, () =>
            playVetroAudioSession(state.sessionId, curMs)
          ).catch(() => {});
        }
        if (!isStateActive(this, state)) {
          return;
        }
        scheduleSyncLoop(this, state);
        emitBridgeChanged(this);
      })();

      return true;
    },
    setVetroAudioBridgeTrack({
      track = null,
      embeddedIndex = 0,
      streamIndex = null,
      attempt = true,
      resumeAfterSwitch = false,
      allowRetryAfterFailure = false,
      selectNativeTrack = null,
      selectFallback = null,
      tracks = null,
      originalUrl: explicitOriginalUrl = null,
      headers: explicitHeaders = null,
      sourceType: explicitSourceType = null,
      isStartup = false,
      fallbackPositionMs = 0
    } = {}) {
      if (!Platform.isTizen() || !this.video || !this.isUsingAvPlay?.()) {
        return false;
      }
      const normalizedEmbeddedIndex = Math.max(0, Math.trunc(Number(embeddedIndex) || 0));
      const previous = this.vetroAudioBridgeState;
      const originalUrl = explicitOriginalUrl || previous?.originalUrl || this.currentPlaybackUrl;
      const headers = explicitHeaders || previous?.headers || this.currentPlaybackHeaders || {};
      const sourceType =
        explicitSourceType || previous?.sourceType || this.currentPlaybackMediaSourceType || null;
      const livePositionMs = Math.round(
        Math.max(0, Number(this.getCurrentTimeSeconds?.() || 0)) * 1000
      );
      const currentPositionMs =
        livePositionMs > 0
          ? livePositionMs
          : Math.max(0, Math.round(Number(fallbackPositionMs) || 0));
      const resumePlayback = Boolean(
        resumeAfterSwitch || this.isPlaying || this.startupAudioGateActive
      );

      // Case 1: Lossless -> Native (stop bridge, restore ALSA, reload AVPlay with audio enabled)
      if (!attempt) {
        const hadDisabledAudio = Boolean(
          this.vetroAudioBridgeAvPlayAudioDisabled ||
          (previous && !previous.cancelled && !previous.fallingBack)
        );
        this.stopVetroAudioBridge();
        if (!hadDisabledAudio) {
          selectNativeTrack?.();
          return true;
        }
        const playToken = this.playRequestToken;
        let cancelledBeforeReload = false;
        const cancelPendingNativeReload = () => {
          cancelledBeforeReload = true;
        };
        this.vetroAudioBridgeReloadCancel = cancelPendingNativeReload;
        void (async () => {
          // Wait for /session/stop + AlsaControl.Restore() before AVPlay opens DEC0,
          // so late ALSA teardown cannot mute the newly started native audio stream.
          await awaitPendingStop(this, 2500);
          if (this.vetroAudioBridgeReloadCancel === cancelPendingNativeReload) {
            this.vetroAudioBridgeReloadCancel = null;
          }
          if (
            cancelledBeforeReload ||
            playToken !== this.playRequestToken ||
            hasNewerActiveBridge(this) ||
            !this.isUsingAvPlay?.()
          ) {
            return;
          }
          await reloadAvPlayForBridge(this, {
            url: originalUrl,
            headers,
            sourceType,
            positionMs: currentPositionMs,
            disableAudio: false,
            resumePlayback,
            onReady: () => {
              selectNativeTrack?.();
              emitBridgeChanged(this);
            }
          });
        })().catch(() => {
          if (
            cancelledBeforeReload ||
            playToken !== this.playRequestToken ||
            hasNewerActiveBridge(this)
          ) {
            return;
          }
          selectFallback?.();
          emitBridgeChanged(this);
        });
        return true;
      }

      if (
        !hasAvPlayDisableAudioSupport(this) ||
        !isVetroAudioBridgeEnabledAndConfigured() ||
        !isVetroAudioBridgeSupportedUrl(originalUrl)
      ) {
        return false;
      }
      const failKey = `${originalUrl}|${normalizedEmbeddedIndex}`;
      if (allowRetryAfterFailure) {
        this.clearVetroAudioBridgeFailure?.(normalizedEmbeddedIndex, originalUrl);
      } else if (this.vetroAudioBridgeFailures?.has(failKey)) {
        return false;
      }

      // Case 2: Lossless -> Lossless in-place switch (ZERO AVPlay reload!)
      if (
        previous &&
        !previous.cancelled &&
        !previous.fallingBack &&
        previous.active &&
        previous.sessionId &&
        previous.originalUrl === originalUrl &&
        this.vetroAudioBridgeAvPlayAudioDisabled
      ) {
        const switchToken = Number(previous.switchToken || 0) + 1;
        previous.switchToken = switchToken;
        previous.switchingTrack = true;
        clearSyncTimer(previous);
        previous.embeddedIndex = normalizedEmbeddedIndex;
        previous.streamIndex =
          parseOptionalNonNegativeInt(streamIndex) ?? streamIndexOfTrack(track);
        previous.onFallback = selectFallback;
        emitBridgeChanged(this);

        const initialPosMs = readAvPlayPositionMs(this, currentPositionMs);
        void enqueueBridgeControl(this, previous, async () => {
          if (previous.switchToken !== switchToken) {
            return;
          }
          const paused = Boolean(!this.isPlaying || this.startupAudioGateActive);
          const posMs = paused ? initialPosMs : readAvPlayPositionMs(this, initialPosMs);
          const res = await switchVetroAudioTrack(previous.sessionId, {
            streamIndex: previous.streamIndex,
            audioOrdinal: normalizedEmbeddedIndex,
            positionMs: posMs,
            paused
          });
          if (!isStateActive(this, previous) || previous.switchToken !== switchToken) {
            return;
          }
          if (!res.ok) {
            await fallbackFromBridge(this, previous);
            return;
          }
          previous.trackInfo = res.data?.track || track || previous.trackInfo;
          previous.outputFormat = res.data?.outputFormat || previous.outputFormat;
          previous.switchingTrack = false;
          previous.paused = paused;
          previous.lastPositionMs = posMs;
          previous.consecutiveSyncFailures = 0;
          scheduleSyncLoop(this, previous);
          emitBridgeChanged(this);
        });
        return true;
      }

      // Case 3: Native -> Lossless (or startup retry)
      this.stopTizenDtsAudioTranscode?.();
      this.stopVetroAudioBridge({ skipRemoteStop: Boolean(previous) });

      const token = Number(this.vetroAudioBridgeToken || 0) + 1;
      this.vetroAudioBridgeToken = token;
      const state = {
        token,
        isStartup: Boolean(isStartup),
        originalUrl,
        headers: { ...headers },
        sourceType,
        embeddedIndex: normalizedEmbeddedIndex,
        streamIndex: parseOptionalNonNegativeInt(streamIndex) ?? streamIndexOfTrack(track),
        tracks: Array.isArray(tracks) && tracks.length ? tracks : previous?.tracks || [],
        sessionId: null,
        baseUrl: null,
        openRequested: true,
        active: false,
        preparing: true,
        reloadingAvPlay: false,
        switchingTrack: false,
        fallingBack: false,
        cancelled: false,
        paused: !resumePlayback,
        playDispatched: false,
        seekPaused: false,
        buffering: false,
        bufferingReported: false,
        bufferingTimer: null,
        resumePlayback,
        pausedForPrepare: false,
        lastPositionMs: currentPositionMs,
        gainDb: this.getVetroAudioBridgeGainDb(),
        syncTimer: null,
        syncInFlight: false,
        syncFollowUpNeeded: false,
        controlChain: Promise.resolve(),
        controlInFlight: 0,
        consecutiveSyncFailures: 0,
        lastRttMs: 0,
        cancelReload: null,
        onReady: selectNativeTrack,
        onFallback: selectFallback,
        trackInfo: track || null,
        outputFormat: null
      };
      this.vetroAudioBridgeState = state;
      this.desiredPlaybackRate = 1;
      this.applyAvPlayPlaybackRate?.(1);

      if (this.isPlaying && !this.vetroAudioBridgeAvPlayAudioDisabled) {
        try {
          this.getAvPlay()?.pause?.();
          state.pausedForPrepare = true;
        } catch (_) {}
      }
      emitBridgeChanged(this);

      void (async () => {
        await awaitPendingStop(this);
        if (!isStateActive(this, state)) {
          return;
        }
        const res = await openVetroAudioSession({
          url: state.originalUrl,
          headers: state.headers,
          streamIndex: state.streamIndex,
          audioOrdinal: state.embeddedIndex,
          startPositionMs: currentPositionMs,
          paused: true,
          gainDb: state.gainDb,
          bypassCircuitBreaker: Boolean(allowRetryAfterFailure)
        });
        if (!isStateActive(this, state)) {
          if (!hasNewerActiveBridge(this) && res.ok && res.data?.sessionId) {
            trackPendingStop(
              this,
              stopVetroAudioSession(res.data.sessionId, { baseUrl: res.baseUrl })
            );
          }
          return;
        }
        if (!res.ok || !res.data?.sessionId) {
          await fallbackFromBridge(this, state);
          return;
        }

        state.sessionId = res.data.sessionId;
        state.baseUrl = res.baseUrl || null;
        state.trackInfo = res.data.track || state.trackInfo;
        state.outputFormat = res.data.outputFormat || null;
        state.active = true;
        this.clearVetroAudioBridgeFailure?.(state.embeddedIndex, state.originalUrl);
        // Start paused/buffering heartbeat ticks immediately so slow AVPlay reloads
        // (> 8.5s on large 4K remuxes) keep the daemon session alive past its watchdog.
        scheduleSyncLoop(this, state);

        if (!this.vetroAudioBridgeAvPlayAudioDisabled) {
          state.reloadingAvPlay = true;
          try {
            await reloadAvPlayForBridge(this, {
              url: state.originalUrl,
              headers: state.headers,
              sourceType: state.sourceType,
              positionMs: currentPositionMs,
              disableAudio: true,
              resumePlayback,
              shouldResume: () => Boolean(state.resumePlayback),
              onReady: () => {
                if (
                  isStateActive(this, state) &&
                  this.vetroAudioBridgeAvPlayAudioDisabled &&
                  state.resumePlayback
                ) {
                  state.preparing = false;
                  state.reloadingAvPlay = false;
                }
              }
            });
          } catch (_) {
            state.reloadingAvPlay = false;
            if (isStateActive(this, state)) {
              await fallbackFromBridge(this, state);
            }
            return;
          }
          state.reloadingAvPlay = false;
          if (!isStateActive(this, state)) {
            return;
          }
          if (!this.vetroAudioBridgeAvPlayAudioDisabled) {
            await fallbackFromBridge(this, state);
            return;
          }
        }

        state.preparing = false;
        const avplayState = String(this.getAvPlayState?.() || "").toUpperCase();
        if (
          !state.paused &&
          state.resumePlayback &&
          !state.playDispatched &&
          !this.startupAudioGateActive &&
          !this.avplaySeekInFlight &&
          avplayState === "PLAYING"
        ) {
          state.playDispatched = true;
          state.seekPaused = false;
          state.buffering = false;
          state.bufferingReported = false;
          const posMs = readAvPlayPositionMs(this, currentPositionMs);
          state.lastPositionMs = posMs;
          await enqueueBridgeControl(this, state, () =>
            playVetroAudioSession(state.sessionId, posMs)
          ).catch(() => {});
        }
        if (!isStateActive(this, state)) {
          return;
        }
        scheduleSyncLoop(this, state);
        emitBridgeChanged(this);
      })();

      return true;
    },
    notifyVetroAudioBridgePlay(positionMs = null, { fromAutoStart = false } = {}) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return;
      }
      if (fromAutoStart && !state.resumePlayback && (state.preparing || state.reloadingAvPlay)) {
        return;
      }
      if (state.bufferingTimer != null) {
        clearTimeout(state.bufferingTimer);
        state.bufferingTimer = null;
      }
      state.buffering = false;
      state.bufferingReported = false;
      state.seekPaused = false;
      state.resumePlayback = true;
      state.paused = false;
      if (!state.sessionId || state.reloadingAvPlay) {
        return;
      }
      if (fromAutoStart && state.playDispatched) {
        scheduleSyncLoop(this, state);
        return;
      }
      state.playDispatched = true;
      const explicitPos =
        positionMs != null && Number.isFinite(Number(positionMs))
          ? Math.max(0, Number(positionMs))
          : null;
      if (explicitPos != null) {
        state.lastPositionMs = explicitPos;
      }
      void enqueueBridgeControl(this, state, () => {
        if (state.paused) {
          return null;
        }
        const execPosMs =
          explicitPos != null ? explicitPos : readAvPlayPositionMs(this, state.lastPositionMs);
        state.lastPositionMs = execPosMs;
        return playVetroAudioSession(state.sessionId, execPosMs);
      });
      scheduleSyncLoop(this, state);
    },
    notifyVetroAudioBridgePause(positionMs = null) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return;
      }
      if (state.bufferingTimer != null) {
        clearTimeout(state.bufferingTimer);
        state.bufferingTimer = null;
      }
      state.bufferingReported = false;
      state.paused = true;
      state.playDispatched = false;
      state.resumePlayback = false;
      if (!state.sessionId) {
        return;
      }
      const explicitPos =
        positionMs != null && Number.isFinite(Number(positionMs))
          ? Math.max(0, Number(positionMs))
          : null;
      if (explicitPos != null) {
        state.lastPositionMs = explicitPos;
      }
      void enqueueBridgeControl(this, state, () => {
        const execPosMs =
          explicitPos != null ? explicitPos : readAvPlayPositionMs(this, state.lastPositionMs);
        state.lastPositionMs = execPosMs;
        return pauseVetroAudioSession(state.sessionId, execPosMs);
      });
      scheduleSyncLoop(this, state);
    },
    notifyVetroAudioBridgeBuffering(buffering) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return;
      }
      const nextBuffering = Boolean(buffering);
      if (state.buffering === nextBuffering) {
        return;
      }
      state.buffering = nextBuffering;
      if (state.bufferingTimer != null) {
        clearTimeout(state.bufferingTimer);
        state.bufferingTimer = null;
      }
      if (!state.sessionId || !state.active) {
        return;
      }
      if (nextBuffering) {
        // Debounce brief (<200 ms) AVPlay buffering blips so hardware DEC1 is not flushed unnecessarily.
        state.bufferingTimer = setTimeout(() => {
          state.bufferingTimer = null;
          if (!isStateActive(this, state) || !state.buffering) {
            return;
          }
          state.bufferingReported = true;
          void runSyncTick(this, state, { immediate: true });
        }, BUFFERING_DEBOUNCE_MS);
      } else if (state.bufferingReported) {
        state.bufferingReported = false;
        void runSyncTick(this, state, { immediate: true });
      }
    },
    setVetroAudioBridgePausedIntent(paused) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return;
      }
      const nextPaused = Boolean(paused);
      state.paused = nextPaused;
      state.resumePlayback = !nextPaused;
      if (nextPaused) {
        state.playDispatched = false;
      }
    },
    notifyVetroAudioBridgeSeekStart(targetMs = 0) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return;
      }
      clearBufferingTimer(state);
      state.seekSettleToken = Number(state.seekSettleToken || 0) + 1;
      const seekPosMs = Math.max(0, Math.round(Number(targetMs) || 0));
      state.lastPositionMs = seekPosMs;
      const avplayState = String(this.getAvPlayState?.() || "").toUpperCase();
      const daemonAlreadyPausedBeforeStart = Boolean(
        !state.playDispatched &&
        (state.preparing ||
          state.reloadingAvPlay ||
          avplayState === "READY" ||
          state.paused ||
          state.bufferingReported ||
          state.seekPaused)
      );
      state.playDispatched = false;
      state.seekPaused = true;
      state.buffering = true;
      state.bufferingReported = false;
      const candidateBaseUrl =
        trimTrailingSlash(state.baseUrl || "") ||
        activeBaseUrl ||
        lastHealthyBaseUrl ||
        getVetroAudioBridgeCandidateBaseUrls({ preferredBaseUrl: state.baseUrl })[0] ||
        null;
      const seekStartUnsupported = Boolean(
        candidateBaseUrl && seekStartUnsupportedBaseUrls.has(candidateBaseUrl)
      );
      if (
        state.sessionId &&
        state.active &&
        !state.reloadingAvPlay &&
        !(seekStartUnsupported && daemonAlreadyPausedBeforeStart)
      ) {
        return enqueueBridgeControl(this, state, () =>
          seekStartVetroAudioSession(state.sessionId, seekPosMs, {
            fallbackToPause: !daemonAlreadyPausedBeforeStart,
            preferredBaseUrl: state.baseUrl || null
          })
        );
      }
      return null;
    },
    notifyVetroAudioBridgeSeekSettled(actualMs = 0, { success = true } = {}) {
      const state = this.vetroAudioBridgeState;
      if (!state || state.cancelled || state.fallingBack) {
        return;
      }
      clearBufferingTimer(state);
      state.seekSettleToken = Number(state.seekSettleToken || 0) + 1;
      const seekSettleToken = state.seekSettleToken;
      state.buffering = false;
      state.bufferingReported = false;
      state.seekPaused = false;
      const targetMs = Math.max(0, Math.round(Number(actualMs) || 0));
      state.lastPositionMs = targetMs;
      if (!state.sessionId || !state.active) {
        return;
      }
      const avplayState = String(this.getAvPlayState?.() || "").toUpperCase();
      const awaitingPreStartPlay = Boolean(
        this.avplayStartAfterSeek || (!state.playDispatched && avplayState === "READY")
      );
      if (awaitingPreStartPlay) {
        // AVPlay has not called play() yet; startPreparedAvPlayPlayback() will invoke
        // notifyVetroAudioBridgePlay() with the settled position once playback actually begins.
        scheduleSyncLoop(this, state);
        return;
      }
      const paused = Boolean(state.paused || !this.isPlaying || this.startupAudioGateActive);
      state.playDispatched = !paused;
      if (success) {
        void enqueueBridgeControl(this, state, () => {
          if (state.seekSettleToken !== seekSettleToken) {
            return null;
          }
          const execPaused = Boolean(
            state.paused || !this.isPlaying || this.startupAudioGateActive
          );
          state.playDispatched = !execPaused;
          const execPosMs = execPaused ? targetMs : readAvPlayPositionMs(this, targetMs);
          state.lastPositionMs = execPosMs;
          return seekVetroAudioSession(state.sessionId, execPosMs, execPaused);
        });
      } else if (!paused) {
        void enqueueBridgeControl(this, state, () => {
          if (state.seekSettleToken !== seekSettleToken) {
            return null;
          }
          state.playDispatched = true;
          const execPosMs = readAvPlayPositionMs(this, targetMs);
          state.lastPositionMs = execPosMs;
          return playVetroAudioSession(state.sessionId, execPosMs);
        });
      }
      scheduleSyncLoop(this, state);
    },
    notifyVetroAudioBridgeEnded() {
      if (this.vetroAudioBridgeState) {
        this.stopVetroAudioBridge();
      }
    },
    notifyVetroAudioBridgeError() {
      if (this.vetroAudioBridgeState) {
        this.stopVetroAudioBridge();
      }
    }
  };
}
