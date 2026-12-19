import { LocalStore } from "../../core/storage/localStore.js";

const KEY = "subtitleDeduplicationSettings";

export const SUBTITLE_DEDUP_MODES = Object.freeze(["OFF", "SAVER", "SMART_PUBLIC", "FULL_EAGER"]);

const DEFAULTS = Object.freeze({
  mode: "SMART_PUBLIC"
});

export function normalizeSubtitleDedupMode(mode) {
  const normalized = String(mode || DEFAULTS.mode)
    .trim()
    .toUpperCase();
  if (SUBTITLE_DEDUP_MODES.indexOf(normalized) >= 0) {
    return normalized;
  }
  return DEFAULTS.mode;
}

function normalize(value = {}) {
  const source = value && typeof value === "object" ? value : {};
  return {
    mode: normalizeSubtitleDedupMode(source.mode)
  };
}

export const SubtitleDeduplicationSettingsStore = {
  get() {
    return normalize(LocalStore.get(KEY, DEFAULTS));
  },
  set(partial = {}) {
    const next = normalize({ ...this.get(), ...(partial || {}) });
    LocalStore.set(KEY, next);
    return next;
  },
  getMode() {
    return this.get().mode;
  },
  setMode(mode) {
    return this.set({ mode: normalizeSubtitleDedupMode(mode) });
  }
};
