import { fetchVidaaRead, hasVidaaRuntime } from "../../../platform/vidaa/companion.js";
import * as internals from "./playerScreenContext.js";
import { decodeSubtitleBytes } from "../../../core/player/subtitleCharsetDetector.js";
import { extractSubtitleArchive } from "../../../core/player/subtitleArchive.js";
import { buildSubtitleBodyCacheKey, SubtitleBodyCache } from "../../../core/player/subtitleBodyCache.js";
import {
  computeSubtitleContentFingerprint,
  extractSubtitleHost,
  inspectPreSanitizeSubtitleQuality
} from "../../../core/player/subtitleDeduplicator.js";
import {
  readResponseWithByteCap,
  subtitleDeduplicationStore
} from "../../../core/player/subtitleDeduplicationScheduler.js";

const NON_SENSITIVE_REDIRECT_HEADERS = new Set(["accept-language", "origin", "referer", "user-agent"]);

function hasSensitiveSubtitleHeaders(headers, subtitleHeaders) {
  if (subtitleHeaders && typeof subtitleHeaders === "object" && Object.keys(subtitleHeaders).length > 0) {
    return true;
  }
  if (!headers || typeof headers !== "object") {
    return false;
  }
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (!NON_SENSITIVE_REDIRECT_HEADERS.has(String(keys[i] || "").trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

function parseRetryAfterSeconds(response) {
  const raw = response?.headers?.get?.("retry-after");
  if (!raw) return 0;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) return Math.round(num);
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.round((dateMs - Date.now()) / 1000));
  }
  return 0;
}

export function createPlayerScreenMethods42() {
  const { localMediaSubtitleRepository, Environment, TizenEngineFsService, isAssSubtitle, convertAssBodyToVtt, sanitizeSubtitleMojibake } =
    internals;

  return {
    createSubtitleObjectUrl(body, sourceUrl = "", contentType = "") {
      const normalizedContentType = String(contentType || "").toLowerCase();
      const assBody = isAssSubtitle(body, { sourceUrl, contentType: normalizedContentType });
      const shouldConvertToVtt =
        this.isLikelySrtSubtitleUrl(sourceUrl) ||
        normalizedContentType.includes("subrip") ||
        (!normalizedContentType.includes("vtt") && !/^\s*WEBVTT/i.test(body));
      const vttText = assBody
        ? convertAssBodyToVtt(body)
        : shouldConvertToVtt
          ? this.convertSrtToVtt(body)
          : this.applySubtitleAssAlignmentToVtt(body);
      const objectUrl = URL.createObjectURL(new Blob([vttText], { type: "text/vtt" }));
      this.externalSubtitleObjectUrls.push(objectUrl);
      return objectUrl;
    },
    sanitizeSubtitleText(content, { preserveBasicStyle = false } = {}) {
      const source = String(content || "");
      const openTags = [];
      const closeTag = (tag) => {
        const output = [];
        for (let index = openTags.length - 1; index >= 0; index -= 1) {
          const activeTag = openTags[index];
          output.push(`</${activeTag}>`);
          openTags.splice(index, 1);
          if (activeTag === tag) {
            break;
          }
        }
        return output.join("");
      };
      const openTag = (tag) => {
        if (openTags.includes(tag)) {
          return "";
        }
        openTags.push(tag);
        return `<${tag}>`;
      };

      const normalized = source.replace(/\\[Nn]/g, "\n").replace(/\\h/g, " ");

      const converted = normalized.replace(/\{[^}]*\}/g, (block) => {
        if (!preserveBasicStyle) {
          return "";
        }
        let output = "";
        const commandPattern = /\\([ibu])([01])\b|\\r\b/gi;
        let match;
        while ((match = commandPattern.exec(block)) !== null) {
          if (match[0].toLowerCase() === "\\r") {
            output += closeTag("u") + closeTag("i") + closeTag("b");
            continue;
          }
          const tag = String(match[1] || "").toLowerCase();
          const enabled = String(match[2] || "") === "1";
          if (tag === "i") {
            output += enabled ? openTag("i") : closeTag("i");
          } else if (tag === "b") {
            output += enabled ? openTag("b") : closeTag("b");
          } else if (tag === "u") {
            output += enabled ? openTag("u") : closeTag("u");
          }
        }
        return output;
      });

      return `${converted}${closeTag("u")}${closeTag("i")}${closeTag("b")}`;
    },
    buildVttAlignmentSettings(alignment) {
      const settings = this.getSubtitleAssAlignmentSettings(alignment);
      if (!settings) {
        return "";
      }
      return `line:${settings.line}% align:${settings.align}`;
    },
    applySubtitleAssAlignmentToVtt(content) {
      const normalized = String(content || "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
      if (!this.hasSubtitleAssSyntax(normalized)) {
        return normalized;
      }
      return normalized
        .split(/\n{2,}/)
        .map((block) => {
          const alignment = this.getSubtitleAssAlignment(block);
          const settings = this.buildVttAlignmentSettings(alignment);
          if (!settings) {
            return this.sanitizeSubtitleText(block, { preserveBasicStyle: true });
          }

          const lines = block.split("\n");
          const timingIndex = lines.findIndex((line) => line.includes("-->"));
          if (timingIndex < 0) {
            return this.sanitizeSubtitleText(block, { preserveBasicStyle: true });
          }

          const timingLine = lines[timingIndex];
          const alignmentSettings = this.getSubtitleAssAlignmentSettings(alignment);
          const nextTimingLine = [
            /\sline:/i.test(timingLine) ? "" : `line:${alignmentSettings.line}%`,
            /\salign:/i.test(timingLine) ? "" : `align:${alignmentSettings.align}`
          ]
            .filter(Boolean)
            .join(" ");
          if (nextTimingLine) {
            lines[timingIndex] = `${timingLine} ${nextTimingLine}`;
          }
          return this.sanitizeSubtitleText(lines.join("\n"), { preserveBasicStyle: true });
        })
        .join("\n\n");
    },
    convertSrtToVtt(content) {
      const raw = String(content || "")
        .replace(/^\uFEFF/, "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
      if (!raw.trim()) {
        return "WEBVTT\n\n";
      }
      if (/^\s*WEBVTT/i.test(raw)) {
        return this.applySubtitleAssAlignmentToVtt(raw);
      }
      const withHours = raw.replace(/(\b\d{1,2}:\d{2}:\d{2}),(\d{3}\b)/g, "$1.$2");
      const normalized = withHours.replace(/(\b\d{1,2}:\d{2}),(\d{3}\b)/g, "00:$1.$2");
      return this.applySubtitleAssAlignmentToVtt(`WEBVTT\n\n${normalized}`);
    },
    ensureSubtitleBodyCache() {
      if (!this.subtitleBodyCache) {
        this.subtitleBodyCache = new SubtitleBodyCache();
      }
      return this.subtitleBodyCache;
    },
    async fetchSubtitleRawBody(
      url,
      {
        timeoutMs = 0,
        languageHint = "",
        subtitleHeaders = {},
        originalSubtitleUrl = url,
        season = null,
        episode = null,
        speculative = false,
        maxBytes = 0
      } = {}
    ) {
      const original = String(url || "").trim();
      if (!original) {
        return null;
      }
      if (/^(blob:|data:)/i.test(original)) {
        return { body: null, sourceUrl: original, contentType: "", resolvedUrl: original };
      }
      const cache = this.ensureSubtitleBodyCache();
      const cacheKey = buildSubtitleBodyCacheKey(original, { season, episode, headers: subtitleHeaders });
      const cached = cache.get(cacheKey);
      if (cached) {
        return cached;
      }
      const inFlight = cache.getInFlight(cacheKey);
      if (inFlight && !speculative) {
        return inFlight;
      }
      const host = extractSubtitleHost(original);

      const loadTask = (async () => {
        if (!speculative && Environment.isWebOS() && host && cache.isHostCorsBlocked(host)) {
          try {
            const resolved = await localMediaSubtitleRepository.getExternalSubtitleText(original);
            const preSanitizeQuality = inspectPreSanitizeSubtitleQuality(resolved.body);
            const entry = {
              body: sanitizeSubtitleMojibake(resolved.body),
              preSanitizeQuality,
              sourceUrl: original,
              contentType: resolved.contentType,
              resolvedUrl: resolved.resolvedUrl || original
            };
            cache.set(cacheKey, entry);
            subtitleDeduplicationStore.setFingerprint(
              original,
              computeSubtitleContentFingerprint(entry.body, { preSanitizeQuality })
            );
            return entry;
          } catch (_) {
            return null;
          }
        }

        const effectiveTimeoutMs =
          Number(timeoutMs) > 0 ? Number(timeoutMs) : speculative ? 6000 : Environment.isWebOS() ? 5000 : 0;
        const requestController =
          typeof AbortController === "function" && (effectiveTimeoutMs > 0 || (speculative && maxBytes > 0))
            ? new AbortController()
            : null;
        let requestTimeoutId = null;
        try {
          const performRequest = async () => {
            const initialHeaders = this.getSubtitleRequestHeaders(original, {
              subtitleHeaders,
              originalSubtitleUrl
            });
            const needsManualRedirect = hasSensitiveSubtitleHeaders(initialHeaders, subtitleHeaders);
            const load = hasVidaaRuntime() ? fetchVidaaRead : fetch;
            if (!needsManualRedirect) {
              return load(original, {
                mode: "cors",
                redirect: "follow",
                ...(requestController ? { signal: requestController.signal } : {})
              });
            }

            const requestOptions = {
              mode: "cors",
              redirect: "manual",
              ...(requestController ? { signal: requestController.signal } : {})
            };
            let currentUrl = original;
            for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
              const response = await load(currentUrl, {
                ...requestOptions,
                headers:
                  redirectCount === 0
                    ? initialHeaders
                    : this.getSubtitleRequestHeaders(currentUrl, {
                        subtitleHeaders,
                        originalSubtitleUrl
                      })
              });
              if (response.type === "opaqueredirect" || response.status === 0) {
                // Some TV browsers hide Location for a cross-origin redirect.
                // Retry with no custom headers so unknown redirect targets never
                // receive stream or subtitle credentials.
                return load(original, {
                  ...requestOptions,
                  redirect: "follow",
                  headers: {}
                });
              }
              if (response.status < 300 || response.status >= 400) {
                return response;
              }
              const location = response.headers?.get?.("location") || "";
              if (!location || redirectCount === 3) {
                return load(original, {
                  ...requestOptions,
                  redirect: "follow",
                  headers: {}
                });
              }
              try {
                currentUrl = new URL(location, currentUrl).toString();
              } catch (_) {
                return load(original, {
                  ...requestOptions,
                  redirect: "follow",
                  headers: {}
                });
              }
            }
            throw new Error("Subtitle redirect chain exceeded the safe limit");
          };
          const response =
            effectiveTimeoutMs > 0
              ? await Promise.race([
                  performRequest(),
                  new Promise((_, reject) => {
                    requestTimeoutId = setTimeout(() => {
                      try {
                        requestController?.abort();
                      } catch (_) {
                        // Ignore abort failures.
                      }
                      reject(new Error("Subtitle request timed out"));
                    }, effectiveTimeoutMs);
                  })
                ])
              : await performRequest();
          if (response.status === 429 || response.status === 402 || response.status === 403) {
            const retryAfterSeconds = parseRetryAfterSeconds(response);
            if (host) {
              subtitleDeduplicationStore.recordHostRateLimit(host, retryAfterSeconds);
            }
            if (speculative) {
              return { rateLimited: true, status: response.status, retryAfterSeconds };
            }
          }
          if (!response.ok) {
            const err = new Error(`Subtitle request failed with HTTP ${response.status}`);
            err.httpStatus = response.status;
            throw err;
          }
          const contentType = String(response.headers?.get("content-type") || "").toLowerCase();
          let rawBytes = null;
          let rawByteLength = 0;
          if (speculative && maxBytes > 0) {
            const capped = await readResponseWithByteCap(response, maxBytes, requestController);
            if (capped.exceeded) {
              return { sizeExceeded: true, byteLength: capped.byteLength };
            }
            rawBytes = capped.bytes;
            rawByteLength = capped.byteLength;
          } else {
            const buffer = await response.arrayBuffer();
            rawBytes = new Uint8Array(buffer);
            rawByteLength = buffer.byteLength;
          }
          const archive = extractSubtitleArchive(rawBytes, { season, episode });
          const decodedBody =
            typeof TextDecoder === "function"
              ? decodeSubtitleBytes(archive?.bytes || rawBytes, { languageHint, contentType })
              : null;
          const rawDecoded = decodedBody ?? "";
          const preSanitizeQuality = inspectPreSanitizeSubtitleQuality(rawDecoded);
          const body = sanitizeSubtitleMojibake(rawDecoded);
          const entry = {
            body,
            rawByteLength,
            preSanitizeQuality,
            sourceUrl: original,
            contentType,
            resolvedUrl: response.url || original,
            archiveName: archive?.name || null
          };
          cache.set(cacheKey, entry);
          if (!speculative) {
            subtitleDeduplicationStore.setFingerprint(
              original,
              computeSubtitleContentFingerprint(body, { preSanitizeQuality })
            );
          }
          return entry;
        } catch (directError) {
          if (speculative) {
            const isTypeError = directError && directError.name === "TypeError";
            return {
              corsBlocked: Boolean(isTypeError),
              error: directError?.message || String(directError || "")
            };
          }
          if (host && directError && directError.name === "TypeError") {
            cache.markHostCorsBlocked(host);
          }
          if (Environment.isWebOS()) {
            try {
              const resolved = await localMediaSubtitleRepository.getExternalSubtitleText(original);
              const preSanitizeQuality = inspectPreSanitizeSubtitleQuality(resolved.body);
              const entry = {
                body: sanitizeSubtitleMojibake(resolved.body),
                preSanitizeQuality,
                sourceUrl: original,
                contentType: resolved.contentType,
                resolvedUrl: resolved.resolvedUrl || original
              };
              cache.set(cacheKey, entry);
              subtitleDeduplicationStore.setFingerprint(
                original,
                computeSubtitleContentFingerprint(entry.body, { preSanitizeQuality })
              );
              return entry;
            } catch (proxyError) {
              console.warn("webOS subtitle resolver failed", {
                subtitleUrl: original,
                directError: directError?.message || String(directError || ""),
                proxyError: proxyError?.message || String(proxyError || "")
              });
              return null;
            }
          }
          throw directError;
        } finally {
          if (requestTimeoutId) {
            clearTimeout(requestTimeoutId);
          }
        }
      })();

      if (!speculative) {
        return cache.setInFlight(cacheKey, loadTask);
      }
      return loadTask;
    },
    async resolveSubtitlePlaybackUrl(
      url,
      { timeoutMs = 0, languageHint = "", subtitleHeaders = {}, originalSubtitleUrl = url, season = null, episode = null } = {}
    ) {
      const original = String(url || "").trim();
      if (!original) {
        return "";
      }
      if (/^(blob:|data:)/i.test(original)) {
        return original;
      }
      try {
        const raw = await this.fetchSubtitleRawBody(url, {
          timeoutMs,
          languageHint,
          subtitleHeaders,
          originalSubtitleUrl,
          season,
          episode
        });
        if (!raw) {
          return "";
        }
        return this.createSubtitleObjectUrl(raw.body, raw.sourceUrl, raw.contentType);
      } catch (error) {
        // An archive with no subtitle for this episode must stay a miss, not
        // fall back to the raw ZIP URL (which would show another episode).
        if (error?.name === "SubtitleArchiveError") {
          throw error;
        }
        // Direct fetch failed on a non-webOS platform: fall back to the
        // original URL so the browser <track> can try it directly.
        return original;
      }
    },
    async resolveTizenAvPlaySubtitleUrl(url) {
      const original = String(url || "").trim();
      if (!original || !Environment.isTizen()) {
        return "";
      }
      if (!/^https?:\/\//i.test(original)) {
        return original;
      }
      try {
        const service = await TizenEngineFsService.ensureStarted();
        const baseUrl = String(service?.baseUrl || "").replace(/\/+$/, "");
        if (service?.status !== "success" || !baseUrl) {
          return original;
        }
        return `${baseUrl}/subtitles.vtt?from=${encodeURIComponent(original)}`;
      } catch (error) {
        console.warn("Tizen subtitle proxy unavailable", {
          subtitleUrl: original,
          error: error?.message || String(error || "")
        });
        return original;
      }
    },
    parseSubtitleTimestamp(value = "") {
      const match = String(value || "")
        .trim()
        .match(/(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/);
      if (!match) {
        return NaN;
      }
      const hours = Number(match[1] || 0);
      const minutes = Number(match[2] || 0);
      const seconds = Number(match[3] || 0);
      const milliseconds = Number(
        String(match[4] || "0")
          .padEnd(3, "0")
          .slice(0, 3)
      );
      return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000;
    },
    decodeSubtitleEntities(value = "") {
      const text = String(value || "");
      if (!text.includes("&")) {
        return text;
      }
      try {
        const textarea = document.createElement("textarea");
        textarea.innerHTML = text;
        return textarea.value;
      } catch (_) {
        return text
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'");
      }
    },
    parseSubtitleCueText(text = "") {
      return this.decodeSubtitleEntities(
        this.sanitizeSubtitleText(String(text || ""), { preserveBasicStyle: false }).replace(/<[^>]*>/g, "")
      ).trim();
    }
  };
}
