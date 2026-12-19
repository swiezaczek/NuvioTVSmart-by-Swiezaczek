import { stripSubtitleSdh } from "./subtitleSdhFilter.js";
import { normalizeAutoSyncCues } from "./subtitleAutoSyncEngine.js";

const PROXY_WRAPPER_PARAMS = ["url", "from", "u", "target", "src", "link", "sub"];
const TRACKING_QUERY_PARAMS = new Set([
  "_",
  "cb",
  "cache",
  "cachebust",
  "cachebuster",
  "nocache",
  "rand",
  "random",
  "t",
  "ts",
  "timestamp",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content"
]);

const AUTH_QUERY_PARAM_RE =
  /^(?:api[_-]?key|token|auth|access[_-]?token|key|secret|password|pass|email|user|username|uid|jwt|session|sig|signature)$/i;
const AI_TRANSLATOR_RE =
  /(?:^|[/._-])(?:translate|translator|translated|deepl|openai|chatgpt|gpt4|gpt-4|llm|gemini|claude|ai[_-]?sub|aisub|autosub-ai|machine[_-]?translated)(?:$|[/._-])/i;
const FORCED_MARKER_RE =
  /(?:^|[\s._\-[(/])(?:forced|foreign(?:\s*only)?|signs(?:\s*(?:&|and)\s*songs)?|only\s*foreign)(?:$|[\s._\-)/\]])/i;
const SDH_MARKER_RE =
  /(?:^|[\s._\-[(/])(?:sdh|hi|cc|hearing[\s._-]*impaired|closed[\s._-]*caption(?:s)?|deaf|hoerbehinderte|nieslyszacych|niesłyszących)(?:$|[\s._\-)/\]])/i;
const ASS_MARKER_RE = /\.(?:ass|ssa)(?:$|[?#&])/i;
const ZIP_MARKER_RE = /\.(?:zip|gz|rar)(?:$|[?#&])/i;
const HTML_ERROR_RE = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<\?xml\b|<title\b)/i;
const QUOTA_STUB_RE =
  /(?:daily\s+limit|download\s+limit|quota\s+exceeded|too\s+many\s+requests|rate\s+limit|vip\s+only|upgrade\s+to\s+vip|limit\s+reached|invalid\s+api\s+key|subscription\s+required|429\s+too\s+many)/i;
const WATERMARK_CUE_RE =
  /(?:opensubtitles|subdl|subsource|napiprojekt|napisy24|napisy\.org|podnapisi|addic7ed|subscene|yifysubtitles|synced\s*(?:and|&)?\s*corrected|sync(?:ed)?\s+by|translated\s+by|subtitles?\s+by|caption(?:s|ed)?\s+by|corrected\s+by|ripped\s+by|advertise\s+your\s+product|support\s+us\s+and\s+become\s+vip|www\.|https?:\/\/)/i;
const MOJIBAKE_RE = /(?:\uFFFD|Ã[³±¼½¾¿\x80-\xBF]|Å[‚›¼º„‡]|Ä[…™‡]|â€[™œ”–—])/g;

const UPSTREAM_FILE_ID_PATH_RE = /\/(?:file|sub|subtitle|download\/file)\/(\d{5,14})(?:\/|$|[.?])/i;
const UPSTREAM_HASH_PARAM_KEYS = [
  "subhash",
  "sub_hash",
  "file_md5",
  "filemd5",
  "sub_id",
  "subid",
  "file_id",
  "fileid",
  "idsubtitlefile",
  "subtitle_id"
];

const RELEASE_SOURCE_RE =
  /\b(remux|bluray|blu-ray|bdrip|brrip|web-dl|webdl|webrip|hdtv|dvdrip|hdrip|uhd)\b/i;

const FNV_OFFSET_1 = 0x811c9dc5;
const FNV_OFFSET_2 = 0x050c5d1f;
const FNV_PRIME = 0x01000193;

const MINHASH_SIZE = 32;
const MINHASH_MIN_JACCARD = 0.78;
const TIMING_MAX_MEDIAN_DELTA_MS = 500;
const TIMING_MIN_SCALE = 0.995;
const TIMING_MAX_SCALE = 1.005;
const MIN_HEALTHY_CUES = 3;

function avalanche32(value) {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function fnv1a32(str, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return avalanche32(hash);
}

export function hash64Hex(str) {
  const input = String(str || "");
  const hi = fnv1a32(input, FNV_OFFSET_1).toString(16);
  const lo = fnv1a32(input + "\u0000" + input.length, FNV_OFFSET_2).toString(16);
  return ("00000000" + hi).slice(-8) + ("00000000" + lo).slice(-8);
}

export function computeMinHash32(tokens) {
  const sig = new Array(MINHASH_SIZE);
  for (let k = 0; k < MINHASH_SIZE; k += 1) {
    sig[k] = 0xffffffff;
  }
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return sig;
  }
  const shingleCount = Math.max(1, tokens.length - 1);
  for (let i = 0; i < shingleCount; i += 1) {
    const shingle = tokens.length >= 2 ? tokens[i] + " " + tokens[i + 1] : tokens[0];
    const h1 = fnv1a32(shingle, FNV_OFFSET_1);
    const h2 = fnv1a32(shingle + "\u0001", FNV_OFFSET_2) | 1;
    for (let k = 0; k < MINHASH_SIZE; k += 1) {
      const mixed = avalanche32((h1 + Math.imul(k + 1, h2)) >>> 0);
      if (mixed < sig[k]) {
        sig[k] = mixed;
      }
    }
  }
  return sig;
}

export function minHashJaccardSimilarity(a, b) {
  if (
    !Array.isArray(a) ||
    !Array.isArray(b) ||
    a.length !== MINHASH_SIZE ||
    b.length !== MINHASH_SIZE
  ) {
    return 0;
  }
  let matches = 0;
  for (let i = 0; i < MINHASH_SIZE; i += 1) {
    if (a[i] === b[i]) {
      matches += 1;
    }
  }
  return matches / MINHASH_SIZE;
}

export function extractSubtitleHost(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    return String(parsed.hostname || "").toLowerCase();
  } catch (_) {
    return "";
  }
}

export function canonicalizeSubtitleUrl(rawUrl, maxUnwrapDepth = 2) {
  let current = String(rawUrl || "").trim();
  if (!current) return "";

  for (let depth = 0; depth < maxUnwrapDepth; depth += 1) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch (_) {
      return current;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return current;
    }
    let unwrapped = "";
    for (let i = 0; i < PROXY_WRAPPER_PARAMS.length; i += 1) {
      const candidate = parsed.searchParams.get(PROXY_WRAPPER_PARAMS[i]);
      if (candidate && /^https?:\/\//i.test(candidate.trim())) {
        unwrapped = candidate.trim();
        break;
      }
    }
    if (!unwrapped || unwrapped === current) {
      break;
    }
    current = unwrapped;
  }

  let parsed;
  try {
    parsed = new URL(current);
  } catch (_) {
    return current;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return current;
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const port =
    (protocol === "http:" && parsed.port === "80") ||
    (protocol === "https:" && parsed.port === "443")
      ? ""
      : parsed.port;
  const host = port ? `${hostname}:${port}` : hostname;
  const pathname = parsed.pathname.replace(/\/{2,}/g, "/") || "/";

  const entries = [];
  parsed.searchParams.forEach((value, key) => {
    const lowerKey = String(key || "").toLowerCase();
    if (!lowerKey || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      return;
    }
    entries.push([lowerKey, String(value ?? "")]);
  });
  entries.sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
  );

  const query = entries.length
    ? "?" +
      entries
        .map((pair) => `${encodeURIComponent(pair[0])}=${encodeURIComponent(pair[1])}`)
        .join("&")
    : "";

  return `${protocol}//${host}${pathname}${query}`;
}

export function normalizeFpsBucket(rawMeta) {
  if (!rawMeta || typeof rawMeta !== "object") {
    return "";
  }
  let fps = 0;
  const fpsMilli = Number(rawMeta.fpsMilli ?? rawMeta.fps_milli ?? rawMeta.MovieFPSMilli);
  if (Number.isFinite(fpsMilli) && fpsMilli >= 15000 && fpsMilli <= 120000) {
    fps = fpsMilli / 1000;
  } else {
    const rawFps = Number(rawMeta.fps ?? rawMeta.MovieFPS ?? rawMeta.framerate);
    if (Number.isFinite(rawFps) && rawFps >= 15 && rawFps <= 120) {
      fps = rawFps;
    }
  }
  if (!fps) return "";
  if (Math.abs(fps - 23.976) <= 0.03) return "23.976";
  if (Math.abs(fps - 24.0) <= 0.03) return "24";
  if (Math.abs(fps - 25.0) <= 0.05) return "25";
  if (Math.abs(fps - 29.97) <= 0.05) return "29.97";
  if (Math.abs(fps - 30.0) <= 0.05) return "30";
  return String(Math.round(fps * 10) / 10);
}

export function extractUpstreamSubtitleFileId(subtitle, canonicalUrl = "") {
  const url = canonicalUrl || canonicalizeSubtitleUrl(subtitle?.url || "");
  const rawMeta = subtitle?.rawMeta && typeof subtitle.rawMeta === "object" ? subtitle.rawMeta : {};

  // Explicit upstream file/sub hash metadata (never moviehash/videoHash).
  const metaHashCandidates = [
    rawMeta.subHash,
    rawMeta.sub_hash,
    rawMeta.fileMd5,
    rawMeta.file_md5,
    rawMeta.SubHash
  ];
  for (let i = 0; i < metaHashCandidates.length; i += 1) {
    const val = String(metaHashCandidates[i] || "")
      .trim()
      .toLowerCase();
    if (/^[a-f0-9]{16,64}$/.test(val)) {
      return `hash:${val}`;
    }
  }

  const metaFileId = String(
    rawMeta.fileId ??
      rawMeta.file_id ??
      rawMeta.IDSubtitleFile ??
      rawMeta.subId ??
      rawMeta.sub_id ??
      ""
  ).trim();
  if (/^\d{5,14}$/.test(metaFileId)) {
    return `fileid:${metaFileId}`;
  }

  if (url) {
    const pathMatch = UPSTREAM_FILE_ID_PATH_RE.exec(url);
    if (pathMatch && pathMatch[1]) {
      return `fileid:${pathMatch[1]}`;
    }
    try {
      const parsed = new URL(url);
      for (let i = 0; i < UPSTREAM_HASH_PARAM_KEYS.length; i += 1) {
        const paramKey = UPSTREAM_HASH_PARAM_KEYS[i];
        const value = parsed.searchParams.get(paramKey);
        if (value && /^[a-z0-9_-]{6,64}$/i.test(value.trim())) {
          return `param:${paramKey}:${value.trim().toLowerCase()}`;
        }
      }
    } catch (_) {
      // Ignore unparseable URLs.
    }
  }

  return "";
}

function defaultResolveLanguageKey(subtitle) {
  const raw = String(subtitle?.lang || subtitle?.language || subtitle?.languageCode || "")
    .trim()
    .toLowerCase();
  if (!raw) return "unknown";
  if (raw === "pob" || raw === "pt-br" || raw === "pt_br" || raw === "pb") return "pt-br";
  if (raw === "spl" || raw === "es-419" || raw === "es-la" || raw === "es_419") return "es-419";
  if (raw === "zht" || raw === "zh-tw" || raw === "zh-hant") return "zh-tw";
  if (raw === "yue" || raw === "zh-ca") return "zh-ca";
  return raw;
}

export function classifySubtitleHostPolicy(subtitle) {
  const url = String(subtitle?.url || "").trim();
  const baseUrl = String(subtitle?.addonBaseUrl || "").trim();
  const addonName = String(subtitle?.addonName || "").trim();
  const rawMeta = subtitle?.rawMeta && typeof subtitle.rawMeta === "object" ? subtitle.rawMeta : {};

  const hasCustomHeaders = Boolean(subtitle?.headers && Object.keys(subtitle.headers).length > 0);
  const isAiTranslator = Boolean(
    rawMeta.aiTranslated === true ||
    rawMeta.ai_translated === true ||
    rawMeta.machineTranslated === true ||
    rawMeta.machine_translated === true ||
    AI_TRANSLATOR_RE.test(url) ||
    AI_TRANSLATOR_RE.test(baseUrl) ||
    AI_TRANSLATOR_RE.test(addonName) ||
    AI_TRANSLATOR_RE.test(String(subtitle?.stremioLabel || ""))
  );

  let hasAuthQuery = false;
  let hasConfiguredPath = false;
  try {
    if (url) {
      const parsed = new URL(url);
      parsed.searchParams.forEach((_value, key) => {
        if (AUTH_QUERY_PARAM_RE.test(String(key || ""))) {
          hasAuthQuery = true;
        }
      });
    }
  } catch (_) {
    // Ignore parse error.
  }

  try {
    if (baseUrl) {
      const parsedBase = new URL(baseUrl);
      parsedBase.searchParams.forEach((_value, key) => {
        if (AUTH_QUERY_PARAM_RE.test(String(key || ""))) {
          hasAuthQuery = true;
        }
      });
      const segments = parsedBase.pathname
        .split("/")
        .map((s) => s.trim())
        .filter((s) => s && s.toLowerCase() !== "manifest.json");
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        // Stremio configured addons encode API keys/JSON/key=val blobs in a path segment.
        if (
          seg.length >= 24 &&
          (/[=|%7C%3D]|eyJ/i.test(seg) || /^[A-Za-z0-9+/_-]{32,}$/.test(seg))
        ) {
          hasConfiguredPath = true;
          break;
        }
      }
    }
  } catch (_) {
    // Ignore parse error.
  }

  return {
    host: extractSubtitleHost(url),
    isAiTranslator,
    hasCustomHeaders,
    hasAuthQuery,
    hasConfiguredPath,
    isMeteredOrConfigured: hasCustomHeaders || hasAuthQuery || hasConfiguredPath
  };
}

export function extractSubtitleVariantBucket(
  subtitle,
  { resolveLanguageKey = defaultResolveLanguageKey, fingerprint = null } = {}
) {
  const languageKey =
    String(resolveLanguageKey(subtitle) || "unknown")
      .trim()
      .toLowerCase() || "unknown";
  const rawMeta = subtitle?.rawMeta && typeof subtitle.rawMeta === "object" ? subtitle.rawMeta : {};
  const haystack = [
    subtitle?.url || "",
    subtitle?.id || "",
    subtitle?.stremioLabel || "",
    rawMeta.subtitleFileName || "",
    rawMeta.movieReleaseName || "",
    rawMeta.name || "",
    rawMeta.filename || ""
  ].join(" ");

  const forced = Boolean(
    rawMeta.forced === true ||
    rawMeta.SubForeignPartsOnly === "1" ||
    rawMeta.foreignPartsOnly === true ||
    FORCED_MARKER_RE.test(haystack)
  );
  const sdh = Boolean(
    rawMeta.sdh === true ||
    rawMeta.hearingImpaired === true ||
    rawMeta.hearing_impaired === true ||
    rawMeta.SubHearingImpaired === "1" ||
    rawMeta.hi === true ||
    SDH_MARKER_RE.test(haystack) ||
    fingerprint?.detectedSdh === true
  );
  const formatHint = String(rawMeta.format || rawMeta.SubFormat || "").toLowerCase();
  const formatClass =
    formatHint === "ass" ||
    formatHint === "ssa" ||
    ASS_MARKER_RE.test(haystack) ||
    fingerprint?.isAss === true
      ? "ass"
      : "text";
  const fpsBucket = normalizeFpsBucket(rawMeta);

  return {
    languageKey,
    forced,
    sdh,
    formatClass,
    fpsBucket,
    baseBucketKey: `${languageKey}|f:${forced ? 1 : 0}|s:${sdh ? 1 : 0}|t:${formatClass}`
  };
}

function areFpsBucketsCompatible(bucketA, bucketB) {
  if (!bucketA || !bucketB) return true;
  return bucketA === bucketB;
}

function extractReleaseTokens(text) {
  const normalized = String(text || "")
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!normalized) return [];
  return normalized.split(/\s+/).filter((token) => token.length >= 2);
}

function extractReleaseGroup(text) {
  const clean = String(text || "")
    .trim()
    .replace(/\.(?:srt|vtt|ass|ssa|sub|zip|mkv|mp4|avi|mov)$/i, "");
  const match = /-([A-Za-z0-9]{2,16})(?:\[[^\]]*\])?$/.exec(clean);
  return match ? match[1].toLowerCase() : "";
}

export function computeSubtitleQualityScore(
  subtitle,
  { lookupContext = null, fingerprint = null } = {}
) {
  const rawMeta = subtitle?.rawMeta && typeof subtitle.rawMeta === "object" ? subtitle.rawMeta : {};
  const policy = classifySubtitleHostPolicy(subtitle);
  let score = 0;

  // 1. Verified content health (dominant tier)
  if (fingerprint) {
    if (fingerprint.isBroken) {
      score -= 10000;
    } else if (fingerprint.cueCount >= MIN_HEALTHY_CUES) {
      score += 500;
    }
    if (fingerprint.mojibakeScore > 0) {
      score -= Math.min(400, fingerprint.mojibakeScore * 80);
    }
  }

  // 2. Explicit video hash & release match against current stream
  const lookupVideoHash = String(lookupContext?.videoHash || "")
    .trim()
    .toLowerCase();
  const metaMatchType = String(rawMeta.m || rawMeta.matchType || "")
    .trim()
    .toLowerCase();
  const metaMovieHash = String(rawMeta.movieHash || rawMeta.moviehash || rawMeta.MovieHash || "")
    .trim()
    .toLowerCase();
  if (
    metaMatchType === "h" ||
    rawMeta.moviehash_match === true ||
    rawMeta.hashMatch === true ||
    (lookupVideoHash && metaMovieHash && lookupVideoHash === metaMovieHash)
  ) {
    score += 320;
  }

  const lookupFilename = String(lookupContext?.filename || "").trim();
  const subtitleReleaseText = [
    rawMeta.subtitleFileName || "",
    rawMeta.movieReleaseName || "",
    rawMeta.filename || "",
    subtitle?.stremioLabel || ""
  ]
    .filter(Boolean)
    .join(" ");

  if (lookupFilename && subtitleReleaseText) {
    const streamGroup = extractReleaseGroup(lookupFilename);
    const subGroup =
      String(rawMeta.releaseGroup || "")
        .trim()
        .toLowerCase() ||
      extractReleaseGroup(
        rawMeta.subtitleFileName || rawMeta.movieReleaseName || subtitle?.stremioLabel || ""
      );
    if (streamGroup && subGroup && streamGroup === subGroup) {
      score += 220;
    }

    const streamSource = RELEASE_SOURCE_RE.exec(lookupFilename);
    const subSource = RELEASE_SOURCE_RE.exec(
      [rawMeta.releaseFormat || "", subtitleReleaseText].join(" ")
    );
    if (
      streamSource &&
      subSource &&
      streamSource[1].toLowerCase().replace("-", "") === subSource[1].toLowerCase().replace("-", "")
    ) {
      score += 90;
    }

    const streamTokens = new Set(extractReleaseTokens(lookupFilename));
    const subTokens = extractReleaseTokens(subtitleReleaseText);
    let overlap = 0;
    for (let i = 0; i < subTokens.length; i += 1) {
      if (streamTokens.has(subTokens[i])) {
        overlap += 1;
      }
    }
    score += Math.min(120, overlap * 18);
  }

  // 3. Direct file vs ZIP & human vs AI
  if (ZIP_MARKER_RE.test(String(subtitle?.url || ""))) {
    score -= 45;
  } else {
    score += 25;
  }
  if (policy.isAiTranslator) {
    score -= 180;
  }

  // 4. Current-stream sidecar boost (never cross-stream sidecar)
  if (subtitle?.isCurrentStreamSidecar === true) {
    score += 110;
  }

  // 5. Preserve addon's own internal relevance ranking (addonRankIndex)
  const addonRankIndex = Number(subtitle?.addonRankIndex);
  if (Number.isFinite(addonRankIndex) && addonRankIndex >= 0) {
    score += Math.max(0, 60 - Math.min(60, addonRankIndex * 3));
  }

  // 6. Richer metadata & user's installed addon order
  if (subtitle?.stremioLabel || rawMeta.subtitleFileName) {
    score += 20;
  }
  const addonOrderIndex = Number(subtitle?.addonOrderIndex);
  if (Number.isFinite(addonOrderIndex) && addonOrderIndex >= 0) {
    score += Math.max(0, 30 - Math.min(30, addonOrderIndex * 2));
  }

  return score;
}

function makeMirrorEntry(subtitle, score) {
  return {
    id: subtitle.id || subtitle.url || "",
    dedupKey: subtitle.dedupKey || "",
    url: subtitle.url,
    lang: subtitle.lang || subtitle.language || "unknown",
    addonName: subtitle.addonName || "",
    addonId: subtitle.addonId || "",
    addonBaseUrl: subtitle.addonBaseUrl || "",
    ...(subtitle.headers ? { headers: subtitle.headers } : {}),
    ...(subtitle.stremioLabel ? { stremioLabel: subtitle.stremioLabel } : {}),
    ...(subtitle.rawMeta ? { rawMeta: subtitle.rawMeta } : {}),
    score
  };
}

function collectUniqueMirrors(winner, losers) {
  const existing = [];
  const normalizeRawUrl = (raw) => canonicalizeSubtitleUrl(raw, 0);
  const seenRawUrls = new Set([normalizeRawUrl(winner.url || "")]);
  const pushMirror = (entry) => {
    if (!entry?.url) return;
    const rawKey = normalizeRawUrl(entry.url);
    if (!rawKey || seenRawUrls.has(rawKey)) return;
    seenRawUrls.add(rawKey);
    existing.push(entry);
  };

  if (Array.isArray(winner.mirrors)) {
    winner.mirrors.forEach(pushMirror);
  }
  losers.forEach((loser) => {
    pushMirror(makeMirrorEntry(loser, Number(loser.dedupScore) || 0));
    if (Array.isArray(loser.mirrors)) {
      loser.mirrors.forEach(pushMirror);
    }
  });

  existing.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  return existing;
}

function buildDedupKey(subtitle, index) {
  if (subtitle?.dedupKey) {
    return String(subtitle.dedupKey);
  }
  const identity = [
    subtitle?.addonId || subtitle?.addonName || "addon",
    subtitle?.id || "",
    subtitle?.url || "",
    subtitle?.lang || "",
    String(index)
  ].join("\u0001");
  return `dd:${hash64Hex(identity)}`;
}

/**
 * Phase 0: Instant, zero-network deduplication & intelligent ranking.
 * Merges ONLY high-precision matches (canonical URL / unwrapped proxy / explicit upstream file ID)
 * within strict variant+language+FPS buckets. Never merges on videoHash or blind release name.
 */
export function deduplicateSubtitlesPhase0(
  subtitles = [],
  {
    lookupContext = null,
    resolveLanguageKey = defaultResolveLanguageKey,
    fingerprintsByUrl = null
  } = {}
) {
  if (!Array.isArray(subtitles) || !subtitles.length) {
    return [];
  }

  const prepared = subtitles
    .filter((sub) => Boolean(sub && sub.url))
    .map((sub, index) => {
      const canonicalUrl = canonicalizeSubtitleUrl(sub.url);
      const upstreamFileId = extractUpstreamSubtitleFileId(sub, canonicalUrl);
      const fp =
        fingerprintsByUrl && typeof fingerprintsByUrl.get === "function"
          ? fingerprintsByUrl.get(canonicalUrl) || fingerprintsByUrl.get(sub.url) || null
          : null;
      const bucket = extractSubtitleVariantBucket(sub, { resolveLanguageKey, fingerprint: fp });
      const dedupKey = buildDedupKey(sub, index);
      const score = computeSubtitleQualityScore(sub, { lookupContext, fingerprint: fp });
      return {
        subtitle: {
          ...sub,
          dedupKey,
          dedupCanonicalUrl: canonicalUrl,
          dedupBucketKey: bucket.baseBucketKey,
          dedupFpsBucket: bucket.fpsBucket,
          dedupScore: score
        },
        canonicalUrl,
        upstreamFileId,
        bucket,
        score,
        originalIndex: index
      };
    });

  // Union-Find over high-precision keys inside compatible buckets
  const parent = prepared.map((_, i) => i);
  const find = (x) => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const urlGroups = new Map();
  const fileIdGroups = new Map();

  for (let i = 0; i < prepared.length; i += 1) {
    const item = prepared[i];
    if (item.canonicalUrl) {
      const key = `${item.bucket.baseBucketKey}|url:${item.canonicalUrl}`;
      const prev = urlGroups.get(key);
      if (
        prev !== undefined &&
        areFpsBucketsCompatible(prepared[prev].bucket.fpsBucket, item.bucket.fpsBucket)
      ) {
        union(prev, i);
      } else if (prev === undefined) {
        urlGroups.set(key, i);
      }
    }
    if (item.upstreamFileId) {
      const key = `${item.bucket.baseBucketKey}|fid:${item.upstreamFileId}`;
      const prev = fileIdGroups.get(key);
      if (
        prev !== undefined &&
        areFpsBucketsCompatible(prepared[prev].bucket.fpsBucket, item.bucket.fpsBucket)
      ) {
        union(prev, i);
      } else if (prev === undefined) {
        fileIdGroups.set(key, i);
      }
    }
  }

  const clusters = new Map();
  for (let i = 0; i < prepared.length; i += 1) {
    const root = find(i);
    if (!clusters.has(root)) {
      clusters.set(root, []);
    }
    clusters.get(root).push(prepared[i]);
  }

  const winners = [];
  clusters.forEach((members) => {
    members.sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex);
    const best = members[0];
    const losers = members.slice(1).map((m) => m.subtitle);
    const mirrors = collectUniqueMirrors(best.subtitle, losers);
    winners.push({
      ...best.subtitle,
      mirrors,
      dedupMergedCount: mirrors.length,
      dedupRevision: 1
    });
  });

  // Sort globally by score (preserving deterministic order) and assign dedupRank
  winners.sort((a, b) => (Number(b.dedupScore) || 0) - (Number(a.dedupScore) || 0));
  return winners.map((winner, rankIndex) => ({
    ...winner,
    dedupRank: rankIndex
  }));
}

function parseTimestampMs(raw) {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(String(raw || "").trim());
  if (!match) {
    const shortMatch = /^(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(String(raw || "").trim());
    if (!shortMatch) return NaN;
    const mins = Number(shortMatch[1]);
    const secs = Number(shortMatch[2]);
    const ms = Number((shortMatch[3] + "00").slice(0, 3));
    return (mins * 60 + secs) * 1000 + ms;
  }
  const hrs = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const ms = Number((match[4] + "00").slice(0, 3));
  return ((hrs * 60 + mins) * 60 + secs) * 1000 + ms;
}

function parseAssTimestampMs(raw) {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})\.(\d{1,3})$/.exec(String(raw || "").trim());
  if (!match) return NaN;
  const hrs = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const cs = Number(match[4]);
  const ms = match[4].length === 2 ? cs * 10 : match[4].length === 1 ? cs * 100 : cs;
  return ((hrs * 60 + mins) * 60 + secs) * 1000 + ms;
}

export function parseLightweightSubtitleCues(rawBody) {
  const text = String(rawBody || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  if (!text.trim()) {
    return { cues: [], isAss: false };
  }

  // ASS/SSA detection
  if (/^\s*\[Script Info\]/im.test(text) || /^\s*Dialogue\s*:/im.test(text)) {
    const cues = [];
    const lines = text.split("\n");
    let startIdx = 1;
    let endIdx = 2;
    let textIdx = 9;
    let inEvents = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const sec = /^\s*\[([^\]]+)\]/.exec(line);
      if (sec) {
        inEvents = sec[1].toLowerCase() === "events";
        continue;
      }
      if (inEvents && /^\s*Format\s*:/i.test(line)) {
        const fields = line
          .replace(/^\s*Format\s*:/i, "")
          .split(",")
          .map((f) => f.trim().toLowerCase());
        const s = fields.indexOf("start");
        const e = fields.indexOf("end");
        const tx = fields.indexOf("text");
        if (s >= 0 && e >= 0 && tx >= 0) {
          startIdx = s;
          endIdx = e;
          textIdx = tx;
        }
        continue;
      }
      if (!/^\s*Dialogue\s*:/i.test(line)) continue;
      const payload = line.replace(/^\s*Dialogue\s*:/i, "");
      const parts = [];
      let cursor = 0;
      for (let f = 0; f < textIdx; f += 1) {
        const comma = payload.indexOf(",", cursor);
        if (comma < 0) {
          cursor = -1;
          break;
        }
        parts.push(payload.slice(cursor, comma));
        cursor = comma + 1;
      }
      if (cursor < 0) continue;
      const dialogueText = payload.slice(cursor);
      const startTimeMs = parseAssTimestampMs(parts[startIdx]);
      const endTimeMs = parseAssTimestampMs(parts[endIdx]);
      if (Number.isFinite(startTimeMs)) {
        cues.push({
          startTimeMs,
          endTimeMs: Number.isFinite(endTimeMs) ? endTimeMs : startTimeMs + 2000,
          text: dialogueText
        });
      }
    }
    return { cues: normalizeAutoSyncCues(cues), isAss: true };
  }

  // SRT / WebVTT
  const blocks = text.split(/\n{2,}/);
  const cues = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i].split("\n");
    let timingIdx = -1;
    for (let j = 0; j < lines.length; j += 1) {
      if (lines[j].indexOf("-->") >= 0) {
        timingIdx = j;
        break;
      }
    }
    if (timingIdx < 0) continue;
    const timingLine = lines[timingIdx];
    const arrowIdx = timingLine.indexOf("-->");
    const leftRaw = timingLine.slice(0, arrowIdx).trim();
    const rightRaw = timingLine
      .slice(arrowIdx + 3)
      .trim()
      .split(/\s+/)[0];
    const startTimeMs = parseTimestampMs(leftRaw);
    const endTimeMs = parseTimestampMs(rightRaw);
    if (!Number.isFinite(startTimeMs)) continue;
    const cueText = lines
      .slice(timingIdx + 1)
      .join("\n")
      .trim();
    if (!cueText) continue;
    cues.push({
      startTimeMs,
      endTimeMs: Number.isFinite(endTimeMs) ? endTimeMs : startTimeMs + 2000,
      text: cueText
    });
  }
  return { cues: normalizeAutoSyncCues(cues), isAss: false };
}

function normalizeCueDialogueText(text, isAss) {
  let clean = String(text || "");
  if (isAss) {
    clean = clean
      .replace(/\{[^}]*\}/g, " ")
      .replace(/\\[Nn]/g, " ")
      .replace(/\\h/g, " ");
  }
  clean = clean
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .toLowerCase()
    // Keep ASCII + Latin-1/Latin-Extended/Cyrillic/Greek letters and digits (Chromium 38 safe, no \p{})
    .replace(
      /[^a-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
  return clean;
}

export function inspectPreSanitizeSubtitleQuality(rawBody) {
  const text = String(rawBody || "");
  const trimmed = text.trim();
  if (!trimmed) {
    return { isHtml: false, isQuotaStub: false, mojibakeScore: 0, isEmpty: true };
  }
  const isHtml = HTML_ERROR_RE.test(trimmed);
  const sample = trimmed.slice(0, 4096);
  const mojibakeMatches = sample.match(MOJIBAKE_RE);
  const mojibakeScore = mojibakeMatches ? mojibakeMatches.length : 0;
  const isQuotaStub = trimmed.length < 2400 && QUOTA_STUB_RE.test(trimmed);
  return {
    isHtml,
    isQuotaStub,
    mojibakeScore,
    isEmpty: false
  };
}

/**
 * Pure-JS, Chromium 38 safe content + timing fingerprint.
 * Pass `preSanitizeQuality` if computed on the decoded body BEFORE sanitizeSubtitleMojibake().
 */
export function computeSubtitleContentFingerprint(rawBody, { preSanitizeQuality = null } = {}) {
  const quality = preSanitizeQuality || inspectPreSanitizeSubtitleQuality(rawBody);
  const { cues, isAss } = parseLightweightSubtitleCues(rawBody);

  if (quality.isHtml || quality.isEmpty || cues.length < MIN_HEALTHY_CUES) {
    return {
      version: 1,
      isAss,
      isBroken: true,
      brokenReason: quality.isHtml ? "html" : quality.isQuotaStub ? "quota" : "too_few_cues",
      mojibakeScore: quality.mojibakeScore || 0,
      cueCount: cues.length,
      detectedSdh: false,
      exactHash: "",
      minHash: null,
      firstCueMs: 0,
      lastCueMs: 0,
      quantilesMs: []
    };
  }

  // Filter addon watermark/credit lines from first 2 and last 2 cues
  const dialogueCues = [];
  let sdhChangedCues = 0;
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    const isEdgeCue = i < 2 || i >= cues.length - 2;
    if (isEdgeCue && WATERMARK_CUE_RE.test(cue.text)) {
      continue;
    }
    const stripped = stripSubtitleSdh(cue.text, { ass: isAss });
    if (stripped.trim() !== cue.text.trim()) {
      sdhChangedCues += 1;
    }
    const normalized = normalizeCueDialogueText(cue.text, isAss);
    if (!normalized) continue;
    dialogueCues.push({
      startTimeMs: cue.startTimeMs,
      endTimeMs: cue.endTimeMs,
      normalized
    });
  }

  const joinedText = dialogueCues.map((c) => c.normalized).join(" ");
  const isQuotaStub =
    quality.isQuotaStub || (dialogueCues.length <= 6 && QUOTA_STUB_RE.test(joinedText));

  if (isQuotaStub || dialogueCues.length < MIN_HEALTHY_CUES) {
    return {
      version: 1,
      isAss,
      isBroken: true,
      brokenReason: isQuotaStub ? "quota" : "too_few_cues",
      mojibakeScore: quality.mojibakeScore || 0,
      cueCount: dialogueCues.length,
      detectedSdh: false,
      exactHash: "",
      minHash: null,
      firstCueMs: 0,
      lastCueMs: 0,
      quantilesMs: []
    };
  }

  const tokens = joinedText.split(" ").filter(Boolean);
  const exactHash = hash64Hex(joinedText);
  const minHash = computeMinHash32(tokens);

  const quantilesMs = [];
  for (let q = 1; q <= 9; q += 1) {
    const idx = Math.min(dialogueCues.length - 1, Math.floor((dialogueCues.length * q) / 10));
    quantilesMs.push(dialogueCues[idx].startTimeMs);
  }

  const detectedSdh = sdhChangedCues >= 4 && sdhChangedCues / cues.length >= 0.12;

  return {
    version: 1,
    isAss,
    isBroken: false,
    brokenReason: "",
    mojibakeScore: quality.mojibakeScore || 0,
    cueCount: dialogueCues.length,
    detectedSdh,
    exactHash,
    minHash,
    firstCueMs: dialogueCues[0].startTimeMs,
    lastCueMs: dialogueCues[dialogueCues.length - 1].startTimeMs,
    quantilesMs
  };
}

function medianOfSorted(values) {
  if (!values.length) return Infinity;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

/**
 * Returns true ONLY when both dialogue content AND timing/FPS match closely.
 * Same translation with shifted timing (>500ms) or different FPS (23.976 vs 25) returns false.
 */
export function areFingerprintsSameDuplicate(fpA, fpB) {
  if (!fpA || !fpB || fpA.isBroken || fpB.isBroken) {
    return false;
  }
  if (!fpA.exactHash || !fpB.exactHash) {
    return false;
  }

  // 1. Dialogue similarity check
  let textMatches = fpA.exactHash === fpB.exactHash;
  if (!textMatches) {
    const countRatio = fpA.cueCount / Math.max(1, fpB.cueCount);
    if (countRatio >= 0.85 && countRatio <= 1.18) {
      textMatches = minHashJaccardSimilarity(fpA.minHash, fpB.minHash) >= MINHASH_MIN_JACCARD;
    }
  }
  if (!textMatches) {
    return false;
  }

  // 2. Timing & FPS check (9 quantiles)
  const qA = Array.isArray(fpA.quantilesMs) ? fpA.quantilesMs : [];
  const qB = Array.isArray(fpB.quantilesMs) ? fpB.quantilesMs : [];
  if (qA.length < 5 || qA.length !== qB.length) {
    return false;
  }

  const absDeltas = [];
  for (let i = 0; i < qA.length; i += 1) {
    absDeltas.push(Math.abs(qA[i] - qB[i]));
  }
  absDeltas.sort((a, b) => a - b);
  const medianDelta = medianOfSorted(absDeltas);
  if (medianDelta > TIMING_MAX_MEDIAN_DELTA_MS) {
    return false;
  }

  const spanA = qA[qA.length - 1] - qA[0];
  const spanB = qB[qB.length - 1] - qB[0];
  if (spanA > 15000 && spanB > 15000) {
    const scale = spanA / spanB;
    if (scale < TIMING_MIN_SCALE || scale > TIMING_MAX_SCALE) {
      return false;
    }
  }

  return true;
}

/**
 * Merges subtitles using available content+timing fingerprints while respecting:
 * - strict variant+language buckets (Forced, SDH, ASS vs text),
 * - pinning active/selected item (or returning atomic idRemap),
 * - Zero-Jitter UI rule (optional preserveOrderAboveIndex to avoid shifting rows above TV focus),
 * - non-empty list safety guarantee.
 */
export function mergeSubtitlesByFingerprints(
  subtitles = [],
  fingerprintsByUrl = new Map(),
  {
    lookupContext = null,
    resolveLanguageKey = defaultResolveLanguageKey,
    pinnedKeys = new Set(),
    preserveCurrentOrder = false,
    revision = 2
  } = {}
) {
  if (!Array.isArray(subtitles) || !subtitles.length) {
    return { subtitles: [], mergedGroups: 0, idRemap: new Map(), mergedIntoActive: false };
  }

  const items = subtitles.map((sub, index) => {
    const canonicalUrl = sub.dedupCanonicalUrl || canonicalizeSubtitleUrl(sub.url || "");
    const fp = fingerprintsByUrl.get(canonicalUrl) || fingerprintsByUrl.get(sub.url) || null;
    const bucket = extractSubtitleVariantBucket(sub, { resolveLanguageKey, fingerprint: fp });
    const score = computeSubtitleQualityScore(sub, { lookupContext, fingerprint: fp });
    return {
      sub: {
        ...sub,
        dedupCanonicalUrl: canonicalUrl,
        dedupBucketKey: bucket.baseBucketKey,
        dedupScore: score,
        ...(fp ? { dedupFingerprintVerified: true, dedupBroken: Boolean(fp.isBroken) } : {})
      },
      fp,
      bucket,
      score,
      index,
      pinned: pinnedKeys.has(sub.dedupKey) || pinnedKeys.has(sub.id) || pinnedKeys.has(sub.url)
    };
  });

  const parent = items.map((_, i) => i);
  const find = (x) => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Group fingerprinted candidates by baseBucketKey
  const byBucket = new Map();
  for (let i = 0; i < items.length; i += 1) {
    if (!items[i].fp || items[i].fp.isBroken) continue;
    const key = items[i].bucket.baseBucketKey;
    if (!byBucket.has(key)) byBucket.set(key, []);
    byBucket.get(key).push(i);
  }

  byBucket.forEach((indices) => {
    for (let i = 0; i < indices.length; i += 1) {
      const idxA = indices[i];
      for (let j = i + 1; j < indices.length; j += 1) {
        const idxB = indices[j];
        if (find(idxA) === find(idxB)) continue;
        if (areFingerprintsSameDuplicate(items[idxA].fp, items[idxB].fp)) {
          union(idxA, idxB);
        }
      }
    }
  });

  const clusters = new Map();
  for (let i = 0; i < items.length; i += 1) {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(items[i]);
  }

  const idRemap = new Map();
  let mergedGroups = 0;
  let mergedIntoActive = false;
  const output = [];

  clusters.forEach((members) => {
    if (members.length > 1) {
      mergedGroups += 1;
    }
    members.sort((a, b) => {
      // Keep pinned healthy item as winner to avoid focus/playback jump
      if (a.pinned !== b.pinned) {
        if (a.pinned && !a.fp?.isBroken) return -1;
        if (b.pinned && !b.fp?.isBroken) return 1;
      }
      return b.score - a.score || a.index - b.index;
    });
    const best = members[0];
    const losers = members.slice(1);
    if (losers.length) {
      if (best.pinned || losers.some((l) => l.pinned)) {
        mergedIntoActive = true;
      }
      losers.forEach((loser) => {
        if (loser.sub.dedupKey) idRemap.set(loser.sub.dedupKey, best.sub.dedupKey);
        if (loser.sub.url) idRemap.set(loser.sub.url, best.sub.url);
      });
    }
    const mirrors = collectUniqueMirrors(
      best.sub,
      losers.map((l) => l.sub)
    );
    const minIndex = members.reduce((min, m) => Math.min(min, m.index), best.index);
    output.push({
      sortIndex: preserveCurrentOrder ? minIndex : best.index,
      score: best.score,
      subtitle: {
        ...best.sub,
        mirrors,
        dedupMergedCount: mirrors.length,
        dedupRevision: revision
      }
    });
  });

  if (preserveCurrentOrder) {
    output.sort((a, b) => a.sortIndex - b.sortIndex);
  } else {
    output.sort((a, b) => b.score - a.score || a.sortIndex - b.sortIndex);
  }

  return {
    subtitles: output.map((entry, idx) => ({
      ...entry.subtitle,
      dedupRank: idx
    })),
    mergedGroups,
    idRemap,
    mergedIntoActive
  };
}
