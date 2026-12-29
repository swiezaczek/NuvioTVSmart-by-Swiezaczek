import { addonRepository } from "./addonRepository.js";
import { catalogRepository } from "./catalogRepository.js";
import { metaRepository } from "./metaRepository.js";
import { ABSOLUTE_ANIME_PREFIXES } from "../../core/player/pluginModels.js";
import { SubtitleApi } from "../remote/api/subtitleApi.js";

const PER_ADDON_TIMEOUT_MS = 20000;
const ANIME_META_TIMEOUT_MS = 5000;
const TRANSIENT_SUBTITLE_RETRY_DELAY_MS = 1200;
const MAX_SUBTITLE_ADDON_ATTEMPTS = 2;
const CINEMETA_BASE_URL = "https://v3-cinemeta.strem.io";

function isRetryableSubtitleResult(result) {
  if (!result || result.status === "success") {
    return false;
  }
  if (result.status === "timeout") {
    return true;
  }
  const code = Number(result.code || result.statusCode || 0);
  if (code >= 400 && code < 500 && code !== 408 && code !== 429) {
    return false;
  }
  return true;
}

function normalizeMatchText(value = "") {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function releaseYear(value = "") {
  return String(value || "").match(/\b(19|20)\d{2}\b/)?.[0] || "";
}

export function selectCanonicalCinemetaId(items = [], { type, title, year } = {}) {
  const rawType = String(type || "")
    .trim()
    .toLowerCase();
  const normalizedType = rawType === "tv" ? "series" : rawType;
  const normalizedTitle = normalizeMatchText(title);
  const normalizedYear = releaseYear(year);
  if (!["movie", "series"].includes(normalizedType) || !normalizedTitle || !normalizedYear) {
    return "";
  }

  const matches = (items || []).filter((item) => {
    const rawItemType = String(item?.type || "")
      .trim()
      .toLowerCase();
    const itemType = rawItemType === "tv" ? "series" : rawItemType;
    return (
      /^tt\d+$/i.test(String(item?.id || "").trim()) &&
      itemType === normalizedType &&
      normalizeMatchText(item?.name) === normalizedTitle &&
      releaseYear(item?.releaseInfo || item?.year) === normalizedYear
    );
  });
  const ids = Array.from(new Set(matches.map((item) => String(item.id).trim())));
  return ids.length === 1 ? ids[0] : "";
}

export function buildSubtitleIdCandidates({
  type,
  ids = [],
  videoId = null,
  season = null,
  episode = null,
  idPrefixes = []
} = {}) {
  const candidates = [];
  const push = (value) => {
    const normalized = String(value || "").trim();
    if (!normalized || candidates.includes(normalized)) {
      return;
    }
    candidates.push(normalized);
  };
  const normalizedType = String(type || "")
    .trim()
    .toLowerCase();
  const seasonNumber = Number(season);
  const episodeNumber = Number(episode);

  if (normalizedType === "series") {
    push(videoId);
    if (
      Number.isFinite(seasonNumber) &&
      seasonNumber > 0 &&
      Number.isFinite(episodeNumber) &&
      episodeNumber > 0
    ) {
      (ids || []).forEach((id) => {
        if (/^tt\d+$/i.test(String(id || "").trim())) {
          push(`${String(id).trim()}:${seasonNumber}:${episodeNumber}`);
        }
      });
    }
    if (!candidates.length) {
      (ids || []).forEach(push);
    }
  } else {
    (ids || []).forEach(push);
  }

  const prefixes = (idPrefixes || []).map((value) => String(value || "").trim()).filter(Boolean);
  const compatible = prefixes.length
    ? candidates.filter((candidate) => prefixes.some((prefix) => candidate.startsWith(prefix)))
    : candidates;
  if (compatible.length) {
    return compatible;
  }
  return prefixes.length ? [] : candidates;
}

class SubtitleRepository {
  async getSubtitles(type, id, videoId = null, options = {}) {
    const normalizedType = this.canonicalSubtitleType(type);
    const rawId = String(id || "").trim();
    const normalizedId = this.normalizeIdForLookup(rawId);
    const contentId = String(options?.contentId || rawId).trim();
    let idCandidates;
    if (
      normalizedType === "series" &&
      ABSOLUTE_ANIME_PREFIXES.has(contentId.split(":")[0].toLowerCase())
    ) {
      const imdbEpisode = await this.resolveAnimeImdbEpisode(normalizedType, contentId, videoId);
      idCandidates = this.uniqueNonEmpty([imdbEpisode?.imdbId, contentId]);
      options = { ...options, season: imdbEpisode?.season, episode: imdbEpisode?.episode };
    } else {
      const canonicalId = /^tt\d+$/i.test(normalizedId)
        ? normalizedId
        : await this.resolveCanonicalId(normalizedType, options);
      idCandidates = this.uniqueNonEmpty([canonicalId, rawId]);
    }
    const addons = await addonRepository.getInstalledAddons({
      cacheOnly: Boolean(options?.manifestCacheOnly)
    });

    const subtitleAddons = addons
      .map((addon, addonOrderIndex) => ({ addon, addonOrderIndex }))
      .filter(({ addon }) =>
        (addon.resources || []).some((resource) => {
          if (
            !this.isSubtitleResource(resource?.name) ||
            !this.supportsType(resource, normalizedType)
          ) {
            return false;
          }
          // Same prefix rule as Android TV: the add-on owns the id it declares,
          // so compare against the real ids (raw or resolved), never the prefix alone.
          return idCandidates.some((candidateId) =>
            addonRepository.resourceSupportsId(addon, resource, candidateId)
          );
        })
      );

    const allResults = await Promise.all(
      subtitleAddons.map(({ addon, addonOrderIndex }) =>
        this.fetchSubtitlesFromAddon(addon, normalizedType, idCandidates, videoId, {
          ...options,
          addonOrderIndex
        })
      )
    );

    const mergedResults = [];
    allResults.forEach((items) => {
      if (Array.isArray(items) && items.length) {
        mergedResults.push(...items);
      }
    });
    return mergedResults;
  }

  async fetchSubtitlesFromAddon(addon, type, idCandidates = [], videoId, options = {}) {
    const candidateIds = this.buildActualIdCandidates(type, idCandidates, videoId, {
      ...options,
      idPrefixes: addon?.idPrefixes
    });
    if (!candidateIds.length) {
      return [];
    }

    const retryDelayMs =
      Number.isFinite(Number(options?.retryDelayMs)) && Number(options.retryDelayMs) >= 0
        ? Number(options.retryDelayMs)
        : TRANSIENT_SUBTITLE_RETRY_DELAY_MS;
    const maxAttempts =
      Number.isFinite(Number(options?.maxAttempts)) && Number(options.maxAttempts) >= 1
        ? Math.trunc(Number(options.maxAttempts))
        : MAX_SUBTITLE_ADDON_ATTEMPTS;
    const timeoutBudgetMs =
      Number.isFinite(Number(options?.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : PER_ADDON_TIMEOUT_MS;
    const deadlineMs = Date.now() + timeoutBudgetMs;

    const merged = [];
    const seen = new Set();
    for (const actualId of candidateIds) {
      if (Date.now() >= deadlineMs) {
        break;
      }
      const url = this.buildSubtitlesUrl(addon.baseUrl, type, actualId, options);
      let result = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 0) {
          result = { status: "timeout", message: "Request timed out" };
          break;
        }
        result = await this.withTimeout(
          (async () => {
            try {
              const data = await SubtitleApi.getSubtitles(url);
              return { status: "success", data };
            } catch (error) {
              return {
                status: "error",
                message: error?.message || "Unknown error occurred",
                code: Number(error?.status || error?.code || 0) || null
              };
            }
          })(),
          remainingMs
        );
        if (
          result?.status === "success" ||
          attempt >= maxAttempts ||
          !isRetryableSubtitleResult(result)
        ) {
          break;
        }
        const remainingAfterAttempt = deadlineMs - Date.now();
        if (remainingAfterAttempt <= retryDelayMs + 500) {
          break;
        }
        if (retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
      if (!result || result.status !== "success") {
        continue;
      }

      const addonOrderIndex = Number.isFinite(Number(options?.addonOrderIndex))
        ? Math.max(0, Math.trunc(Number(options.addonOrderIndex)))
        : 0;
      const subtitles = (result.data?.subtitles || [])
        .map((subtitle, rankIndex) => {
          const headers = subtitle.headers || subtitle.behaviorHints?.proxyHeaders?.request;
          const rawMeta = {};
          let hasRawMeta = false;
          if (subtitle && typeof subtitle === "object") {
            const keys = Object.keys(subtitle);
            for (let k = 0; k < keys.length; k += 1) {
              const prop = keys[k];
              if (
                prop === "id" ||
                prop === "url" ||
                prop === "lang" ||
                prop === "label" ||
                prop === "headers" ||
                prop === "behaviorHints"
              ) {
                continue;
              }
              const val = subtitle[prop];
              if (
                val !== undefined &&
                val !== null &&
                (typeof val === "string" || typeof val === "number" || typeof val === "boolean")
              ) {
                rawMeta[prop] = val;
                hasRawMeta = true;
              }
            }
          }
          return {
            id:
              subtitle.id ||
              `${subtitle.lang || "unk"}-${this.makeDeterministicId(subtitle.url || "")}`,
            url: subtitle.url,
            lang: subtitle.lang || "unknown",
            // Stremio subtitle label, shown as the title only (Android Subtitle.label); kept apart
            // from label so it never changes the language, forced or SDH detection.
            ...(typeof subtitle.label === "string" && subtitle.label.trim()
              ? { stremioLabel: subtitle.label.trim() }
              : {}),
            ...(headers ? { headers } : {}),
            ...(hasRawMeta ? { rawMeta } : {}),
            addonId: addon.id || "",
            addonBaseUrl: addon.baseUrl || "",
            addonOrderIndex,
            addonRankIndex: rankIndex,
            addonName: addon.displayName,
            addonLogo: addon.logo
          };
        })
        .filter((subtitle) => Boolean(subtitle.url));

      subtitles.forEach((subtitle) => {
        const key = `${subtitle.url}::${String(subtitle.lang || "").toLowerCase()}`;
        if (seen.has(key)) {
          return;
        }
        seen.add(key);
        merged.push(subtitle);
      });
    }

    return merged;
  }

  isSubtitleResource(name) {
    const resourceName = String(name || "").toLowerCase();
    return resourceName === "subtitles" || resourceName === "subtitle";
  }

  canonicalSubtitleType(type) {
    const normalized = String(type || "")
      .trim()
      .toLowerCase();
    return normalized === "tv" ? "series" : normalized;
  }

  supportsType(resource, type) {
    const supportedTypes = Array.isArray(resource?.types)
      ? resource.types.map((value) => String(value || "").toLowerCase()).filter(Boolean)
      : [];
    const compatibleTypes = this.compatibleTypes(type);
    return (
      supportedTypes.length === 0 ||
      compatibleTypes.some((candidateType) => supportedTypes.includes(candidateType))
    );
  }

  normalizeIdForLookup(id) {
    const raw = String(id || "").trim();
    if (!raw) {
      return "";
    }
    return String(raw.split(":")[0] || "").trim() || raw;
  }

  compatibleTypes(type) {
    const normalized = this.canonicalSubtitleType(type);
    if (normalized === "series" || normalized === "tv") {
      return ["series", "tv"];
    }
    return [normalized];
  }

  uniqueNonEmpty(values = []) {
    const unique = [];
    const seen = new Set();
    (values || []).forEach((value) => {
      const normalized = String(value || "").trim();
      if (!normalized || seen.has(normalized)) {
        return;
      }
      seen.add(normalized);
      unique.push(normalized);
    });
    return unique;
  }

  buildActualIdCandidates(type, ids = [], videoId = null, options = {}) {
    return buildSubtitleIdCandidates({
      type,
      ids,
      videoId,
      season: options.season,
      episode: options.episode,
      idPrefixes: options.idPrefixes
    });
  }

  // Anime catalogs restart at season 1 for each entry, so only the IMDb numbers given by the
  // episode itself name the same episode on IMDb (Android TV's imdbEquivalent).
  async resolveAnimeImdbEpisode(type, contentId, videoId) {
    const result = await this.withTimeout(
      metaRepository.getMetaFromAllAddons(type, contentId).catch(() => null),
      ANIME_META_TIMEOUT_MS
    );
    const meta = result?.status === "success" ? result.data : null;
    const video = (meta?.videos || []).find((entry) => entry?.id === videoId);
    const imdbId = String(video?.imdb_id || meta?.imdb_id || meta?.imdbId || "").trim();
    const season = Number(video?.imdbSeason);
    const episode = Number(video?.imdbEpisode);
    return /^tt\d+$/i.test(imdbId) && season > 0 && episode > 0
      ? { imdbId, season, episode }
      : null;
  }

  async resolveCanonicalId(type, options = {}) {
    const title = String(options?.title || "").trim();
    const year = releaseYear(options?.year);
    if (!["movie", "series"].includes(type) || !title || !year) {
      return "";
    }
    const result = await catalogRepository.getCatalog({
      addonBaseUrl: CINEMETA_BASE_URL,
      addonId: "org.cinemeta",
      addonName: "Cinemeta",
      catalogId: "top",
      catalogName: "Cinemeta Search",
      type,
      extraArgs: { search: title },
      supportsSkip: false
    });
    if (result?.status !== "success") {
      return "";
    }
    return selectCanonicalCinemetaId(result.data?.items || [], { type, title, year });
  }

  async withTimeout(promise, timeoutMs) {
    let timeoutId = null;
    try {
      const timeoutPromise = new Promise((resolve) => {
        timeoutId = setTimeout(
          () => {
            resolve({ status: "timeout" });
          },
          Math.max(500, Number(timeoutMs || 0))
        );
      });
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }

  buildSubtitlesUrl(baseUrl, type, id, options = {}) {
    const cleanBaseUrl = addonRepository.canonicalizeUrl(baseUrl);
    const queryStart = cleanBaseUrl.indexOf("?");
    const basePath =
      queryStart >= 0 ? cleanBaseUrl.slice(0, queryStart).replace(/\/+$/, "") : cleanBaseUrl;
    const baseQuery = queryStart >= 0 ? cleanBaseUrl.slice(queryStart) : "";
    const extraParams = this.buildExtraParams(options);
    const suffix = extraParams ? `/${extraParams}` : "";
    return `${basePath}/subtitles/${this.encode(type)}/${this.encodeSubtitleId(id)}${suffix}.json${baseQuery}`;
  }

  encode(value) {
    return encodeURIComponent(String(value || "")).replace(/\+/g, "%20");
  }

  encodeSubtitleId(value) {
    return encodeURIComponent(String(value || ""))
      .replace(/\+/g, "%20")
      .replace(/%3A/gi, ":");
  }

  makeDeterministicId(value) {
    let hash = 0;
    const str = String(value || "");
    for (let index = 0; index < str.length; index += 1) {
      hash = (hash << 5) - hash + str.charCodeAt(index);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  buildExtraParams(options = {}) {
    const params = [];
    const push = (key, value) => {
      const normalized = String(value ?? "").trim();
      if (!normalized) {
        return;
      }
      params.push(`${key}=${encodeURIComponent(normalized).replace(/\+/g, "%20")}`);
    };
    push("videoHash", options.videoHash);
    const videoSize = Number(options.videoSize || 0);
    if (Number.isFinite(videoSize) && videoSize > 0) {
      push("videoSize", Math.trunc(videoSize));
    }
    push("filename", options.filename);
    return params.join("&");
  }
}

export const subtitleRepository = new SubtitleRepository();
