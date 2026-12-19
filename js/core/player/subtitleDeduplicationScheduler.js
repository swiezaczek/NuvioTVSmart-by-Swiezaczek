import { LocalStore } from "../storage/localStore.js";
import {
  canonicalizeSubtitleUrl,
  classifySubtitleHostPolicy,
  computeSubtitleContentFingerprint,
  extractSubtitleHost,
  inspectPreSanitizeSubtitleQuality
} from "./subtitleDeduplicator.js";

export const SUBTITLE_FINGERPRINT_CACHE_KEY = "nuvio_subtitle_fingerprints_v1";
export const SUBTITLE_HOST_BUDGET_CACHE_KEY = "nuvio_subtitle_host_budget_v1";

const MAX_PERSISTED_FINGERPRINTS = 256;
const FINGERPRINT_TTL_MS = 72 * 60 * 60 * 1000;
const DAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_SPECULATIVE_BYTES = 512 * 1024;
const PERSIST_DEBOUNCE_MS = 1200;

const SMART_PUBLIC_MAX_PER_HOST_PER_VIDEO = 8;
const SMART_PUBLIC_MAX_PER_HOST_24H = 24;
const SMART_PUBLIC_CONCURRENCY = 2;
const FULL_EAGER_CONCURRENCY = 3;

function safeNow() {
  return Date.now();
}

export class SubtitleDeduplicationStore {
  constructor() {
    this.fingerprints = new Map();
    this.hostBudgets = new Map();
    this.loaded = false;
    this.fpWriteTimer = null;
    this.budgetWriteTimer = null;
  }

  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    const now = safeNow();
    try {
      const savedFp = LocalStore.get(SUBTITLE_FINGERPRINT_CACHE_KEY, null);
      if (savedFp && Array.isArray(savedFp.entries)) {
        for (let i = 0; i < savedFp.entries.length; i += 1) {
          const item = savedFp.entries[i];
          if (!item || !item.key || !item.fp) continue;
          if (now - Number(item.at || 0) > FINGERPRINT_TTL_MS) continue;
          this.fingerprints.set(item.key, { fp: item.fp, at: Number(item.at || now) });
        }
      }
    } catch (_) {
      // Ignore corrupt cache
    }
    try {
      const savedBudget = LocalStore.get(SUBTITLE_HOST_BUDGET_CACHE_KEY, null);
      if (savedBudget && typeof savedBudget === "object") {
        const hosts = Object.keys(savedBudget);
        for (let i = 0; i < hosts.length; i += 1) {
          const host = hosts[i];
          const rec = savedBudget[host];
          if (!rec || typeof rec !== "object") continue;
          const windowStart = Number(rec.windowStart || 0);
          const cooldownUntil = Number(rec.cooldownUntil || 0);
          if (now - windowStart > DAY_WINDOW_MS && cooldownUntil <= now) continue;
          this.hostBudgets.set(host, {
            windowStart: now - windowStart > DAY_WINDOW_MS ? now : windowStart,
            count24h:
              now - windowStart > DAY_WINDOW_MS ? 0 : Math.max(0, Number(rec.count24h || 0)),
            cooldownUntil: cooldownUntil > now ? cooldownUntil : 0,
            consecutiveErrors: Math.max(0, Number(rec.consecutiveErrors || 0))
          });
        }
      }
    } catch (_) {
      // Ignore corrupt budget cache
    }
  }

  getFingerprint(url) {
    this.ensureLoaded();
    const key = canonicalizeSubtitleUrl(url);
    if (!key) return null;
    const entry = this.fingerprints.get(key);
    if (!entry) return null;
    if (safeNow() - entry.at > FINGERPRINT_TTL_MS) {
      this.fingerprints.delete(key);
      return null;
    }
    // LRU touch
    this.fingerprints.delete(key);
    this.fingerprints.set(key, entry);
    return entry.fp;
  }

  setFingerprint(url, fp) {
    this.ensureLoaded();
    const key = canonicalizeSubtitleUrl(url);
    if (!key || !fp) return;
    this.fingerprints.delete(key);
    this.fingerprints.set(key, { fp, at: safeNow() });
    while (this.fingerprints.size > MAX_PERSISTED_FINGERPRINTS) {
      const oldest = this.fingerprints.keys().next().value;
      if (oldest === undefined) break;
      this.fingerprints.delete(oldest);
    }
    this.scheduleFingerprintPersist();
  }

  getFingerprintMap() {
    this.ensureLoaded();
    const map = new Map();
    const now = safeNow();
    this.fingerprints.forEach((entry, key) => {
      if (now - entry.at <= FINGERPRINT_TTL_MS) {
        map.set(key, entry.fp);
      }
    });
    return map;
  }

  isHostOnCooldown(host) {
    this.ensureLoaded();
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (!normalized) return false;
    const rec = this.hostBudgets.get(normalized);
    return Boolean(rec && rec.cooldownUntil > safeNow());
  }

  getHostCount24h(host) {
    this.ensureLoaded();
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (!normalized) return 0;
    const rec = this.hostBudgets.get(normalized);
    if (!rec) return 0;
    if (safeNow() - rec.windowStart > DAY_WINDOW_MS) {
      rec.windowStart = safeNow();
      rec.count24h = 0;
      return 0;
    }
    return rec.count24h;
  }

  recordHostProbe(host) {
    this.ensureLoaded();
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (!normalized) return;
    const now = safeNow();
    const existing = this.hostBudgets.get(normalized) || {
      windowStart: now,
      count24h: 0,
      cooldownUntil: 0,
      consecutiveErrors: 0
    };
    if (now - existing.windowStart > DAY_WINDOW_MS) {
      existing.windowStart = now;
      existing.count24h = 0;
    }
    existing.count24h += 1;
    this.hostBudgets.set(normalized, existing);
    this.scheduleBudgetPersist();
  }

  recordHostSuccess(host) {
    this.ensureLoaded();
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (!normalized) return;
    const existing = this.hostBudgets.get(normalized);
    if (existing && existing.consecutiveErrors > 0) {
      existing.consecutiveErrors = 0;
      this.scheduleBudgetPersist();
    }
  }

  recordHostRateLimit(host, retryAfterSeconds = 0) {
    this.ensureLoaded();
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (!normalized) return;
    const now = safeNow();
    const cooldownMs =
      Number.isFinite(Number(retryAfterSeconds)) && Number(retryAfterSeconds) > 0
        ? Math.max(60 * 1000, Math.min(DEFAULT_COOLDOWN_MS, Number(retryAfterSeconds) * 1000))
        : DEFAULT_COOLDOWN_MS;
    const existing = this.hostBudgets.get(normalized) || {
      windowStart: now,
      count24h: 0,
      cooldownUntil: 0,
      consecutiveErrors: 0
    };
    existing.cooldownUntil = Math.max(existing.cooldownUntil || 0, now + cooldownMs);
    this.hostBudgets.set(normalized, existing);
    this.scheduleBudgetPersist();
  }

  recordHostError(host) {
    this.ensureLoaded();
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (!normalized) return;
    const now = safeNow();
    const existing = this.hostBudgets.get(normalized) || {
      windowStart: now,
      count24h: 0,
      cooldownUntil: 0,
      consecutiveErrors: 0
    };
    existing.consecutiveErrors += 1;
    if (existing.consecutiveErrors >= 2) {
      existing.cooldownUntil = Math.max(existing.cooldownUntil || 0, now + DEFAULT_COOLDOWN_MS);
    }
    this.hostBudgets.set(normalized, existing);
    this.scheduleBudgetPersist();
  }

  scheduleFingerprintPersist() {
    if (this.fpWriteTimer) return;
    this.fpWriteTimer = setTimeout(() => {
      this.fpWriteTimer = null;
      this.flushFingerprints();
    }, PERSIST_DEBOUNCE_MS);
  }

  flushFingerprints() {
    if (this.fpWriteTimer) {
      clearTimeout(this.fpWriteTimer);
      this.fpWriteTimer = null;
    }
    try {
      const entries = [];
      this.fingerprints.forEach((entry, key) => {
        entries.push({ key, at: entry.at, fp: entry.fp });
      });
      LocalStore.set(SUBTITLE_FINGERPRINT_CACHE_KEY, { version: 1, entries });
    } catch (_) {
      // Best effort on constrained TV storage
    }
  }

  scheduleBudgetPersist() {
    if (this.budgetWriteTimer) return;
    this.budgetWriteTimer = setTimeout(() => {
      this.budgetWriteTimer = null;
      this.flushBudgets();
    }, PERSIST_DEBOUNCE_MS);
  }

  flushBudgets() {
    if (this.budgetWriteTimer) {
      clearTimeout(this.budgetWriteTimer);
      this.budgetWriteTimer = null;
    }
    try {
      const payload = {};
      this.hostBudgets.forEach((rec, host) => {
        payload[host] = rec;
      });
      LocalStore.set(SUBTITLE_HOST_BUDGET_CACHE_KEY, payload);
    } catch (_) {
      // Best effort
    }
  }
}

export const subtitleDeduplicationStore = new SubtitleDeduplicationStore();

export async function readResponseWithByteCap(
  response,
  maxBytes = MAX_SPECULATIVE_BYTES,
  abortController = null
) {
  const contentLengthHeader = response?.headers?.get?.("content-length");
  const declaredLength = contentLengthHeader != null ? Number(contentLengthHeader) : NaN;
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    try {
      abortController?.abort?.();
    } catch (_) {
      // Ignore
    }
    return { exceeded: true, bytes: null, byteLength: declaredLength };
  }

  if (response?.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        const value = step.value;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch (_) {
            // Ignore
          }
          try {
            abortController?.abort?.();
          } catch (_) {
            // Ignore
          }
          return { exceeded: true, bytes: null, byteLength: total };
        }
        chunks.push(value);
      }
    } catch (error) {
      if (total > maxBytes) {
        return { exceeded: true, bytes: null, byteLength: total };
      }
      throw error;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      merged.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return { exceeded: false, bytes: merged, byteLength: total };
  }

  // Legacy Chromium 38 fallback (no ReadableStream reader)
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return { exceeded: true, bytes: null, byteLength: buffer.byteLength };
  }
  return { exceeded: false, bytes: new Uint8Array(buffer), byteLength: buffer.byteLength };
}

export function isCandidateEligibleForBackgroundScan(
  subtitle,
  {
    mode = "SMART_PUBLIC",
    store = subtitleDeduplicationStore,
    bodyCache = null,
    perVideoHostCounts = null
  } = {}
) {
  if (mode !== "SMART_PUBLIC" && mode !== "FULL_EAGER") {
    return false;
  }
  if (!subtitle || !subtitle.url) return false;
  const canonicalUrl = subtitle.dedupCanonicalUrl || canonicalizeSubtitleUrl(subtitle.url);
  if (!canonicalUrl || !/^https?:\/\//i.test(canonicalUrl)) {
    return false;
  }
  if (store.getFingerprint(canonicalUrl)) {
    return false;
  }

  const policy = classifySubtitleHostPolicy(subtitle);
  if (!policy.host) return false;
  // Never speculatively probe AI translators (burns paid translation credits / stalls)
  if (policy.isAiTranslator) return false;
  // Never speculatively probe known non-CORS hosts (would hit broken /subtitles.vtt proxy)
  if (bodyCache && bodyCache.isHostCorsBlocked(policy.host)) return false;
  if (store.isHostOnCooldown(policy.host)) return false;

  if (mode === "SMART_PUBLIC") {
    if (policy.isMeteredOrConfigured) {
      return false;
    }
    const videoCount = perVideoHostCounts ? Number(perVideoHostCounts.get(policy.host) || 0) : 0;
    if (videoCount >= SMART_PUBLIC_MAX_PER_HOST_PER_VIDEO) {
      return false;
    }
    if (store.getHostCount24h(policy.host) >= SMART_PUBLIC_MAX_PER_HOST_24H) {
      return false;
    }
  }

  return true;
}

/**
 * Runs background fingerprinting for a target language's subtitles according to mode:
 * - SMART_PUBLIC: eagerly scans all public, unauthenticated CORS hosts (gentle IP protection caps).
 * - FULL_EAGER: eagerly scans ALL eligible addons (including PRO/VIP API-key addons) without artificial per-video caps.
 * Every downloaded file is stored into shared `bodyCache` so playback/AutoSync never downloads it twice.
 */
export async function runBackgroundSubtitleFingerprintScan({
  candidates = [],
  mode = "SMART_PUBLIC",
  fetchCandidateBody,
  bodyCache = null,
  store = subtitleDeduplicationStore,
  isCancelled = () => false,
  onBatchComplete = null,
  maxBytes = MAX_SPECULATIVE_BYTES
} = {}) {
  if (
    (mode !== "SMART_PUBLIC" && mode !== "FULL_EAGER") ||
    !Array.isArray(candidates) ||
    candidates.length < 2
  ) {
    return { scanned: 0, fingerprinted: 0 };
  }
  if (typeof fetchCandidateBody !== "function") {
    return { scanned: 0, fingerprinted: 0 };
  }

  const concurrency = mode === "FULL_EAGER" ? FULL_EAGER_CONCURRENCY : SMART_PUBLIC_CONCURRENCY;
  const perVideoHostCounts = new Map();
  const queue = candidates.slice();
  let cursor = 0;
  let scanned = 0;
  let fingerprinted = 0;
  let pendingCallbackCount = 0;

  const worker = async () => {
    while (!isCancelled()) {
      const idx = cursor;
      cursor += 1;
      if (idx >= queue.length) break;

      const candidate = queue[idx];
      if (
        !isCandidateEligibleForBackgroundScan(candidate, {
          mode,
          store,
          bodyCache,
          perVideoHostCounts
        })
      ) {
        continue;
      }

      const host = extractSubtitleHost(candidate.url);
      if (host) {
        perVideoHostCounts.set(host, (perVideoHostCounts.get(host) || 0) + 1);
        store.recordHostProbe(host);
      }
      scanned += 1;

      try {
        const result = await fetchCandidateBody(candidate, { maxBytes, speculative: true });
        if (isCancelled()) break;

        if (!result) {
          if (host) store.recordHostError(host);
          continue;
        }
        if (result.rateLimited) {
          if (host) store.recordHostRateLimit(host, result.retryAfterSeconds || 0);
          continue;
        }
        if (result.corsBlocked) {
          if (host && bodyCache) bodyCache.markHostCorsBlocked(host);
          if (host) store.recordHostError(host);
          continue;
        }
        if (result.sizeExceeded) {
          if (host) store.recordHostSuccess(host);
          continue;
        }
        if (typeof result.body === "string") {
          if (host) store.recordHostSuccess(host);
          const preQuality =
            result.preSanitizeQuality || inspectPreSanitizeSubtitleQuality(result.body);
          const fp = computeSubtitleContentFingerprint(result.body, {
            preSanitizeQuality: preQuality
          });
          store.setFingerprint(candidate.url, fp);
          fingerprinted += 1;
          pendingCallbackCount += 1;
          if (typeof onBatchComplete === "function" && pendingCallbackCount >= 2) {
            pendingCallbackCount = 0;
            onBatchComplete();
          }
        }
      } catch (error) {
        const status = Number(error?.status || error?.httpStatus || 0);
        if (status === 429 || status === 402 || status === 403) {
          if (host) store.recordHostRateLimit(host, Number(error?.retryAfterSeconds || 0));
        } else if (host) {
          store.recordHostError(host);
        }
      }
    }
  };

  const workers = [];
  const workerCount = Math.min(concurrency, queue.length);
  for (let i = 0; i < workerCount; i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);

  if (!isCancelled() && pendingCallbackCount > 0 && typeof onBatchComplete === "function") {
    onBatchComplete();
  }

  return { scanned, fingerprinted };
}
