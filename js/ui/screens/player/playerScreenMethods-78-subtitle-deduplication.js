/* eslint-disable no-unused-vars */
import * as internals from "./playerScreenContext.js";
import { SubtitleDeduplicationSettingsStore } from "../../../data/local/subtitleDeduplicationSettingsStore.js";
import {
  canonicalizeSubtitleUrl,
  computeSubtitleContentFingerprint,
  deduplicateSubtitlesPhase0,
  inspectPreSanitizeSubtitleQuality,
  mergeSubtitlesByFingerprints
} from "../../../core/player/subtitleDeduplicator.js";
import { runBackgroundSubtitleFingerprintScan, subtitleDeduplicationStore } from "../../../core/player/subtitleDeduplicationScheduler.js";

export function createPlayerScreenMethods78() {
  const { getSubtitleEntryLanguageSource, normalizeSubtitleLanguageKey, SUBTITLE_LANGUAGE_OFF_KEY, t } = internals;

  return {
    getSubtitleDeduplicationMode() {
      return SubtitleDeduplicationSettingsStore.getMode();
    },
    resolveSubtitleDedupLanguageKey(subtitle) {
      const source = getSubtitleEntryLanguageSource(subtitle);
      return normalizeSubtitleLanguageKey(source);
    },
    getSubtitleIdentityKey(subtitle, fallbackIndex = 0) {
      return subtitle?.dedupKey || subtitle?.id || subtitle?.url || `subtitle-${fallbackIndex}`;
    },
    applySubtitleDeduplicationPhase0(subtitles = [], lookupContext = null) {
      const list = Array.isArray(subtitles) ? subtitles : [];
      const mode = this.getSubtitleDeduplicationMode();
      this.subtitleDedupLookupContext = lookupContext || this.buildSubtitleLookupContext?.() || null;
      this.subtitleDedupRevision = Number(this.subtitleDedupRevision || 0) + 1;

      if (mode === "OFF" || !list.length) {
        return list.map((sub, idx) => ({
          ...sub,
          dedupKey: sub?.dedupKey || `raw:${idx}:${sub?.id || sub?.url || idx}`,
          dedupMergedCount: 0,
          dedupRank: idx,
          dedupRevision: this.subtitleDedupRevision
        }));
      }

      const resolveLanguageKey = (sub) => this.resolveSubtitleDedupLanguageKey(sub);
      const fingerprintsByUrl = subtitleDeduplicationStore.getFingerprintMap();
      const phase0 = deduplicateSubtitlesPhase0(list, {
        lookupContext: this.subtitleDedupLookupContext,
        resolveLanguageKey,
        fingerprintsByUrl
      });

      // Immediately apply any already-persisted passive/previous fingerprints (0 network cost).
      if (fingerprintsByUrl.size > 0 && phase0.length > 1) {
        const merged = mergeSubtitlesByFingerprints(phase0, fingerprintsByUrl, {
          lookupContext: this.subtitleDedupLookupContext,
          resolveLanguageKey,
          pinnedKeys: new Set(this.selectedAddonSubtitleId ? [this.selectedAddonSubtitleId] : []),
          preserveCurrentOrder: false,
          revision: this.subtitleDedupRevision
        });
        return merged.subtitles;
      }

      return phase0;
    },
    scheduleInitialBackgroundSubtitleDeduplication() {
      const mode = this.getSubtitleDeduplicationMode();
      if (mode !== "SMART_PUBLIC" && mode !== "FULL_EAGER") {
        return;
      }
      if (!Array.isArray(this.subtitles) || this.subtitles.length < 2) {
        return;
      }
      const selectedKey = this.getSelectedSubtitleLanguageKey?.();
      const preferredTargets = this.getStartupPreferredSubtitleLanguageTargets?.() || [];
      const targetLanguage =
        selectedKey && selectedKey !== SUBTITLE_LANGUAGE_OFF_KEY
          ? selectedKey
          : preferredTargets[0] || this.resolveSubtitleDedupLanguageKey(this.subtitles[0]);
      if (targetLanguage && targetLanguage !== SUBTITLE_LANGUAGE_OFF_KEY) {
        void this.startBackgroundSubtitleDeduplicationForLanguage(targetLanguage);
      }
    },
    async startBackgroundSubtitleDeduplicationForLanguage(languageKey) {
      const mode = this.getSubtitleDeduplicationMode();
      if (mode !== "SMART_PUBLIC" && mode !== "FULL_EAGER") {
        return;
      }
      const normalizedLang = String(languageKey || "")
        .trim()
        .toLowerCase();
      if (!normalizedLang || normalizedLang === SUBTITLE_LANGUAGE_OFF_KEY) {
        return;
      }
      if (!(this.subtitleDedupScannedLanguages instanceof Set)) {
        this.subtitleDedupScannedLanguages = new Set();
      }
      const scanKey = `${this.subtitleLoadToken || 0}:${mode}:${normalizedLang}`;
      if (this.subtitleDedupScannedLanguages.has(scanKey)) {
        return;
      }

      const candidates = (Array.isArray(this.subtitles) ? this.subtitles : []).filter(
        (sub) => this.resolveSubtitleDedupLanguageKey(sub) === normalizedLang
      );
      if (candidates.length < 2) {
        this.subtitleDedupScannedLanguages.add(scanKey);
        return;
      }

      this.subtitleDedupScannedLanguages.add(scanKey);
      const scanToken = (this.subtitleDedupScanToken || 0) + 1;
      this.subtitleDedupScanToken = scanToken;
      const loadToken = this.subtitleLoadToken;
      const season = this.params?.season == null ? null : Number(this.params.season);
      const episode = this.params?.episode == null ? null : Number(this.params.episode);
      const bodyCache = this.ensureSubtitleBodyCache?.() || null;

      const isCancelled = () =>
        this.playerRouteActive === false || loadToken !== this.subtitleLoadToken || scanToken !== this.subtitleDedupScanToken;

      await runBackgroundSubtitleFingerprintScan({
        candidates,
        mode,
        bodyCache,
        store: subtitleDeduplicationStore,
        isCancelled,
        fetchCandidateBody: (candidate, opts) =>
          this.fetchSubtitleRawBody(candidate.url, {
            languageHint: candidate?.lang || candidate?.language || candidate?.languageCode,
            subtitleHeaders: candidate?.headers,
            season,
            episode,
            speculative: true,
            maxBytes: opts?.maxBytes || 512 * 1024
          }),
        onBatchComplete: () => {
          if (!isCancelled()) {
            this.applySubtitleFingerprintMerge({
              preserveCurrentOrder: Boolean(this.subtitleDialogVisible),
              showPassiveCloneToast: false
            });
          }
        }
      });
    },
    applySubtitleFingerprintMerge({ preserveCurrentOrder = false, showPassiveCloneToast = false, previousSelectedKey = null } = {}) {
      const mode = this.getSubtitleDeduplicationMode();
      if (mode === "OFF" || !Array.isArray(this.subtitles) || this.subtitles.length < 2) {
        return false;
      }

      const pinnedKeys = new Set();
      if (this.selectedAddonSubtitleId) {
        pinnedKeys.add(this.selectedAddonSubtitleId);
      }
      if (previousSelectedKey) {
        pinnedKeys.add(previousSelectedKey);
      }
      // Pin currently focused option when dialog is open so D-pad cursor never disappears
      if (this.subtitleDialogVisible) {
        const selectedLang = this.getSelectedSubtitleLanguageKey?.();
        const opts = this.getSubtitleOptionsForLanguage?.(selectedLang) || [];
        const focusedOpt = opts[this.subtitleOptionRailIndex || 0];
        const focusedTrack = focusedOpt?.entry?.track;
        if (focusedTrack?.dedupKey) {
          pinnedKeys.add(focusedTrack.dedupKey);
        }
      }

      this.subtitleDedupRevision = Number(this.subtitleDedupRevision || 0) + 1;
      const result = mergeSubtitlesByFingerprints(this.subtitles, subtitleDeduplicationStore.getFingerprintMap(), {
        lookupContext: this.subtitleDedupLookupContext || this.buildSubtitleLookupContext?.() || null,
        resolveLanguageKey: (sub) => this.resolveSubtitleDedupLanguageKey(sub),
        pinnedKeys,
        preserveCurrentOrder,
        revision: this.subtitleDedupRevision
      });

      const changed = result.mergedGroups > 0 || result.subtitles.length !== this.subtitles.length;
      if (!changed) {
        return false;
      }

      // Atomically remap selectedAddonSubtitleId if merged into winner
      if (this.selectedAddonSubtitleId && result.idRemap.has(this.selectedAddonSubtitleId)) {
        this.selectedAddonSubtitleId = result.idRemap.get(this.selectedAddonSubtitleId);
      }

      // Preserve virtual scrollTop while dialog is open (Zero-Jitter UI)
      const prevScrollTop = this.subtitleDialogVisible ? this.subtitleOptionVirtualState?.scrollTop : null;
      this.subtitles = result.subtitles;
      this.invalidateTrackDialogCaches?.({ preserveScrollTop: prevScrollTop });
      if (this.subtitleDialogVisible) {
        this.syncSubtitleDialogSession?.();
        this.renderSubtitleDialog?.();
      }

      if (showPassiveCloneToast && result.mergedIntoActive) {
        this.showAspectToast?.(t("sub_dedup_merged_identical", {}, "Identical to previous subtitles — merged"), 2400);
      }
      return true;
    },
    notifyPassiveSubtitleLoaded(subtitle, previousSubtitleKey = null) {
      if (!subtitle?.url || this.getSubtitleDeduplicationMode() === "OFF") {
        return;
      }
      if (!previousSubtitleKey) {
        return;
      }
      const currentKey = this.getSubtitleIdentityKey(subtitle);
      if (currentKey === previousSubtitleKey) {
        return;
      }
      this.applySubtitleFingerprintMerge({
        preserveCurrentOrder: Boolean(this.subtitleDialogVisible),
        showPassiveCloneToast: true,
        previousSelectedKey: previousSubtitleKey
      });
    },
    async fetchSubtitleRawBodyWithFailover(subtitle, options = {}) {
      if (!subtitle?.url) {
        return { raw: null, activeCandidate: subtitle, usedMirror: false };
      }
      const candidates = [subtitle];
      if (Array.isArray(subtitle.mirrors) && subtitle.mirrors.length) {
        for (let i = 0; i < subtitle.mirrors.length; i += 1) {
          if (subtitle.mirrors[i]?.url) {
            candidates.push(subtitle.mirrors[i]);
          }
        }
      }

      let lastError = null;
      let fallbackRaw = null;
      let fallbackCandidate = subtitle;

      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i];
        try {
          const raw = await this.fetchSubtitleRawBody(candidate.url, {
            ...options,
            subtitleHeaders: candidate.headers || options.subtitleHeaders
          });
          if (!raw) {
            continue;
          }
          if (raw.body == null && raw.sourceUrl) {
            return { raw, activeCandidate: candidate, usedMirror: i > 0 };
          }
          const quality = raw.preSanitizeQuality || inspectPreSanitizeSubtitleQuality(raw.body);
          const fp = computeSubtitleContentFingerprint(raw.body, { preSanitizeQuality: quality });
          if (!fp.isBroken) {
            return { raw, activeCandidate: candidate, usedMirror: i > 0 };
          }
          // Keep as last-resort fallback if every mirror also appears broken
          if (!fallbackRaw) {
            fallbackRaw = raw;
            fallbackCandidate = candidate;
          }
        } catch (error) {
          lastError = error;
        }
      }

      if (fallbackRaw) {
        return {
          raw: fallbackRaw,
          activeCandidate: fallbackCandidate,
          usedMirror: fallbackCandidate !== subtitle
        };
      }
      if (lastError) {
        throw lastError;
      }
      return { raw: null, activeCandidate: subtitle, usedMirror: false };
    },
    cancelBackgroundSubtitleDeduplication() {
      this.subtitleDedupScanToken = Number(this.subtitleDedupScanToken || 0) + 1;
      this.subtitleDedupScannedLanguages?.clear?.();
      this.subtitleBodyCache?.clear?.();
      this.lastManualAddonSubtitleKey = null;
      subtitleDeduplicationStore.flushFingerprints();
      subtitleDeduplicationStore.flushBudgets();
    },
    subtitleMatchesMirrorPreference(track, { targetId, targetUrl, targetAddon }) {
      if (!track || !Array.isArray(track.mirrors) || !track.mirrors.length) {
        return false;
      }
      const canonTargetUrl = targetUrl ? canonicalizeSubtitleUrl(targetUrl) : "";
      return track.mirrors.some((mirror) => {
        const mId = String(mirror?.id || "").trim();
        const mUrl = String(mirror?.url || "").trim();
        const mAddon = String(mirror?.addonName || "").trim();
        const idMatches = targetId
          ? mId === targetId
          : Boolean(targetUrl && (mUrl === targetUrl || (canonTargetUrl && canonicalizeSubtitleUrl(mUrl) === canonTargetUrl)));
        return Boolean(idMatches && (!targetAddon || mAddon === targetAddon));
      });
    }
  };
}
