import { BoundedCache } from "../util/boundedCache.js";

const DEFAULT_MAX_ENTRIES = 24;
const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

function serializeHeaderKey(headers) {
  if (!headers || typeof headers !== "object") {
    return "";
  }
  const keys = Object.keys(headers)
    .map((key) =>
      String(key || "")
        .trim()
        .toLowerCase()
    )
    .filter(Boolean)
    .sort();
  if (!keys.length) {
    return "";
  }
  return keys.map((key) => `${key}:${String(headers[key] ?? "").trim()}`).join("|");
}

export function buildSubtitleBodyCacheKey(
  url,
  { season = null, episode = null, headers = null } = {}
) {
  const normalizedUrl = String(url || "").trim();
  const seasonPart = season == null ? "" : String(Number(season));
  const episodePart = episode == null ? "" : String(Number(episode));
  const headerPart = serializeHeaderKey(headers);
  return `${normalizedUrl}\u0001${seasonPart}\u0001${episodePart}\u0001${headerPart}`;
}

export class SubtitleBodyCache {
  constructor({ maxEntries = DEFAULT_MAX_ENTRIES, maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES } = {}) {
    this.maxEntries = Math.max(1, Number(maxEntries) || DEFAULT_MAX_ENTRIES);
    this.maxTotalBytes = Math.max(64 * 1024, Number(maxTotalBytes) || DEFAULT_MAX_TOTAL_BYTES);
    this.entries = new BoundedCache(this.maxEntries);
    this.inFlight = new Map();
    this.corsBlockedHosts = new Set();
    this.totalBytes = 0;
  }

  get(key) {
    if (!key) return null;
    const entry = this.entries.get(key);
    return entry || null;
  }

  set(key, value) {
    if (!key || !value || typeof value.body !== "string") {
      return null;
    }
    const byteLength = Math.max(Number(value.rawByteLength) || 0, value.body.length * 2);
    if (byteLength > this.maxTotalBytes) {
      return value;
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - (existing._cacheBytes || 0));
      this.entries.delete(key);
    }
    const stored = {
      ...value,
      _cacheBytes: byteLength,
      fetchedAt: value.fetchedAt || Date.now()
    };
    while (
      this.entries.size >= this.maxEntries ||
      (this.totalBytes + byteLength > this.maxTotalBytes && this.entries.size > 0)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.totalBytes = Math.max(0, this.totalBytes - (oldest?._cacheBytes || 0));
    }
    this.entries.set(key, stored);
    this.totalBytes += byteLength;
    return stored;
  }

  getInFlight(key) {
    return key ? this.inFlight.get(key) || null : null;
  }

  setInFlight(key, promise) {
    if (!key || !promise) return promise;
    this.inFlight.set(key, promise);
    const cleanup = () => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  markHostCorsBlocked(host) {
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    if (normalized) {
      this.corsBlockedHosts.add(normalized);
    }
  }

  isHostCorsBlocked(host) {
    const normalized = String(host || "")
      .trim()
      .toLowerCase();
    return Boolean(normalized && this.corsBlockedHosts.has(normalized));
  }

  clear() {
    this.entries.clear();
    this.inFlight.clear();
    this.corsBlockedHosts.clear();
    this.totalBytes = 0;
  }
}
