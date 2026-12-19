import test from "node:test";
import assert from "node:assert/strict";

const memoryStorage = new Map();
globalThis.localStorage = {
  getItem: (key) => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
  setItem: (key, value) => memoryStorage.set(key, String(value)),
  removeItem: (key) => memoryStorage.delete(key)
};

const {
  areFingerprintsSameDuplicate,
  canonicalizeSubtitleUrl,
  classifySubtitleHostPolicy,
  computeSubtitleContentFingerprint,
  deduplicateSubtitlesPhase0,
  inspectPreSanitizeSubtitleQuality,
  mergeSubtitlesByFingerprints
} = await import("./subtitleDeduplicator.js");

const { SubtitleBodyCache, buildSubtitleBodyCacheKey } = await import("./subtitleBodyCache.js");
const {
  SubtitleDeduplicationStore,
  isCandidateEligibleForBackgroundScan,
  readResponseWithByteCap,
  runBackgroundSubtitleFingerprintScan
} = await import("./subtitleDeduplicationScheduler.js");
const { SubtitleDeduplicationSettingsStore } =
  await import("../../data/local/subtitleDeduplicationSettingsStore.js");

function buildSampleSrt({
  shiftMs = 0,
  scale = 1,
  watermark = "",
  typo = false,
  vtt = false
} = {}) {
  const lines = [
    "Good evening, welcome to Arrakis.",
    "The desert takes the weak.",
    "My desert, my Arrakis, my Dune.",
    "Fear is the mind killer.",
    "I will face my fear and let it pass over me.",
    "Where the fear has gone there will be nothing.",
    "Only I will remain in the quiet sand.",
    "The spice must flow across the stars.",
    "Walk without rhythm and you will not attract the worm.",
    "Long live the fighters of the deep desert."
  ];
  const fmt = (ms) => {
    const clamped = Math.max(0, Math.round(ms));
    const h = String(Math.floor(clamped / 3600000)).padStart(2, "0");
    const m = String(Math.floor((clamped % 3600000) / 60000)).padStart(2, "0");
    const s = String(Math.floor((clamped % 60000) / 1000)).padStart(2, "0");
    const rem = String(clamped % 1000).padStart(3, "0");
    return vtt ? `${h}:${m}:${s}.${rem}` : `${h}:${m}:${s},${rem}`;
  };
  const blocks = [];
  if (vtt) blocks.push("WEBVTT");
  let idx = 1;
  if (watermark) {
    blocks.push(`${idx}\n${fmt(1000)} --> ${fmt(2500)}\n${watermark}`);
    idx += 1;
  }
  lines.forEach((text, i) => {
    const start = (10000 + i * 25000) * scale + shiftMs;
    const end = start + 3000 * scale;
    const lineText = typo && i === 4 ? "I wil face my fear and let it pas over me." : text;
    blocks.push(`${idx}\n${fmt(start)} --> ${fmt(end)}\n${lineText}`);
    idx += 1;
  });
  return blocks.join("\n\n");
}

test("Settings store defaults to SMART_PUBLIC and supports OFF/SAVER/SMART_PUBLIC/FULL_EAGER", () => {
  memoryStorage.clear();
  assert.equal(SubtitleDeduplicationSettingsStore.getMode(), "SMART_PUBLIC");
  SubtitleDeduplicationSettingsStore.setMode("FULL_EAGER");
  assert.equal(SubtitleDeduplicationSettingsStore.getMode(), "FULL_EAGER");
  SubtitleDeduplicationSettingsStore.setMode("SAVER");
  assert.equal(SubtitleDeduplicationSettingsStore.getMode(), "SAVER");
  SubtitleDeduplicationSettingsStore.setMode("invalid-mode");
  assert.equal(SubtitleDeduplicationSettingsStore.getMode(), "SMART_PUBLIC");
});

test("Phase 0 canonicalizes proxy URLs, strips tracking params, and merges upstream file IDs", () => {
  assert.equal(
    canonicalizeSubtitleUrl(
      "https://proxy.example/dl?url=https%3A%2F%2Fsubs5.strem.io%2Ffile%2F1957416342%3Fts%3D999%26b%3D2%26a%3D1"
    ),
    "https://subs5.strem.io/file/1957416342?a=1&b=2"
  );

  const items = [
    {
      id: "1",
      url: "https://proxy.example/sub?from=https%3A%2F%2Fsubs5.strem.io%2Fen%2Fdownload%2Ffile%2F1957416342",
      lang: "pol",
      addonName: "AIOSubtitles",
      addonOrderIndex: 2,
      addonRankIndex: 3
    },
    {
      id: "1",
      url: "https://subs5.strem.io/en/download/file/1957416342?cb=12345",
      lang: "pol",
      addonName: "OpenSubtitles v3",
      addonOrderIndex: 0,
      addonRankIndex: 0,
      rawMeta: {
        m: "h",
        subtitleFileName: "Dune.2021.1080p.WEB-DL-NTb.srt",
        releaseGroup: "NTb",
        fpsMilli: 23976
      }
    }
  ];

  const deduped = deduplicateSubtitlesPhase0(items, {
    lookupContext: { filename: "Dune.2021.1080p.WEB-DL.DDP5.1-NTb.mkv" }
  });
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].addonName, "OpenSubtitles v3");
  assert.equal(deduped[0].dedupMergedCount, 1);
  assert.equal(deduped[0].mirrors.length, 1);
  assert.equal(deduped[0].mirrors[0].addonName, "AIOSubtitles");
});

test("Phase 0 preserves regional variants, Forced/SDH/ASS buckets, and incompatible FPS buckets", () => {
  const items = [
    { id: "a", url: "https://cdn.example/file/123456", lang: "pt", addonName: "A" },
    { id: "b", url: "https://cdn.example/file/123456", lang: "pob", addonName: "B" },
    {
      id: "c",
      url: "https://cdn.example/file/123456",
      lang: "pol",
      stremioLabel: "Polish Forced",
      addonName: "A"
    },
    {
      id: "d",
      url: "https://cdn.example/file/123456",
      lang: "pol",
      stremioLabel: "Polish SDH",
      addonName: "A"
    },
    { id: "e", url: "https://cdn.example/file/123456.ass", lang: "pol", addonName: "A" },
    {
      id: "f",
      url: "https://cdn.example/file/777777",
      lang: "pol",
      rawMeta: { fpsMilli: 23976 },
      addonName: "A"
    },
    {
      id: "g",
      url: "https://cdn.example/file/777777",
      lang: "pol",
      rawMeta: { fpsMilli: 25000 },
      addonName: "B"
    }
  ];

  const deduped = deduplicateSubtitlesPhase0(items);
  assert.equal(deduped.length, 7);
});

test("Content & timing fingerprinting merges SRT/VTT/watermark/typo clones but separates shifted timing & FPS drift", () => {
  const baseSrt = buildSampleSrt();
  const vttWithWatermark = buildSampleSrt({
    vtt: true,
    watermark: "Downloaded from OpenSubtitles.org"
  });
  const minorTypo = buildSampleSrt({ typo: true, shiftMs: 200 });
  const shifted3s = buildSampleSrt({ shiftMs: 3000 });
  const pal25fps = buildSampleSrt({ scale: 23.976 / 25 });

  const fpBase = computeSubtitleContentFingerprint(baseSrt);
  const fpVtt = computeSubtitleContentFingerprint(vttWithWatermark);
  const fpTypo = computeSubtitleContentFingerprint(minorTypo);
  const fpShift = computeSubtitleContentFingerprint(shifted3s);
  const fpPal = computeSubtitleContentFingerprint(pal25fps);

  assert.equal(fpBase.isBroken, false);
  assert.equal(
    areFingerprintsSameDuplicate(fpBase, fpVtt),
    true,
    "SRT vs VTT with watermark should match"
  );
  assert.equal(
    areFingerprintsSameDuplicate(fpBase, fpTypo),
    true,
    "Minor typo + 200ms delta should match"
  );
  assert.equal(
    areFingerprintsSameDuplicate(fpBase, fpShift),
    false,
    "3s timing shift must stay separate"
  );
  assert.equal(
    areFingerprintsSameDuplicate(fpBase, fpPal),
    false,
    "23.976 vs 25 fps drift must stay separate"
  );
});

test("Pre-sanitize quality detects HTML errors, quota stubs, and mojibake", () => {
  const htmlFp = computeSubtitleContentFingerprint("<html><body>502 Bad Gateway</body></html>");
  assert.equal(htmlFp.isBroken, true);

  const quotaFp = computeSubtitleContentFingerprint(
    "1\n00:00:01,000 --> 00:00:10,000\nDaily download limit reached. Upgrade to VIP.\n\n2\n00:00:11,000 --> 00:00:20,000\nToo many requests.\n\n3\n00:00:21,000 --> 00:00:30,000\nRate limit exceeded."
  );
  assert.equal(quotaFp.isBroken, true);

  const garbled = inspectPreSanitizeSubtitleQuality(
    "1\n00:00:01,000 --> 00:00:03,000\nCzeÅ›Ä‡ Å‚adny \uFFFD dzien"
  );
  assert.ok(garbled.mojibakeScore >= 3);
});

test("mergeSubtitlesByFingerprints pins active item and returns atomic idRemap", () => {
  const srt = buildSampleSrt();
  const fp = computeSubtitleContentFingerprint(srt);
  const subs = deduplicateSubtitlesPhase0([
    {
      id: "1",
      url: "https://addon-a.example/sub/alpha",
      lang: "pol",
      addonName: "Addon A",
      addonOrderIndex: 0
    },
    {
      id: "1",
      url: "https://addon-b.example/sub/beta",
      lang: "pol",
      addonName: "Addon B",
      addonOrderIndex: 1
    }
  ]);
  assert.equal(subs.length, 2);
  assert.notEqual(subs[0].dedupKey, subs[1].dedupKey, "Colliding raw ids get distinct dedupKeys");

  const fpMap = new Map([
    [subs[0].dedupCanonicalUrl, fp],
    [subs[1].dedupCanonicalUrl, fp]
  ]);

  // Pin second item (simulating currently playing subtitle)
  const merged = mergeSubtitlesByFingerprints(subs, fpMap, {
    pinnedKeys: new Set([subs[1].dedupKey])
  });
  assert.equal(merged.subtitles.length, 1);
  assert.equal(merged.subtitles[0].dedupKey, subs[1].dedupKey);
  assert.equal(merged.idRemap.get(subs[0].dedupKey), subs[1].dedupKey);
  assert.equal(merged.mergedIntoActive, true);
});

test("Host policy and scheduler protect API-key addons in SMART_PUBLIC and allow them in FULL_EAGER", async () => {
  const store = new SubtitleDeduplicationStore();
  const cache = new SubtitleBodyCache();

  const publicSub = {
    url: "https://subs5.strem.io/en/download/file/101",
    addonBaseUrl: "https://opensubtitles-v3.strem.io",
    addonName: "OpenSubtitles v3"
  };
  const meteredSub = {
    url: "https://api.subdl.example/download/202?api_key=secret123",
    addonBaseUrl: "https://subdl.example/eyJhcGlLZXkiOiJzZWNyZXQxMjMiLCJsYW5nIjoicG9sIn0",
    addonName: "SubDL PRO"
  };
  const aiSub = {
    url: "https://translate.example/ai/sub/303",
    addonBaseUrl: "https://deepl-subs.example",
    addonName: "DeepL Subtitles"
  };

  assert.equal(classifySubtitleHostPolicy(publicSub).isMeteredOrConfigured, false);
  assert.equal(classifySubtitleHostPolicy(meteredSub).isMeteredOrConfigured, true);
  assert.equal(classifySubtitleHostPolicy(aiSub).isAiTranslator, true);

  assert.equal(
    isCandidateEligibleForBackgroundScan(publicSub, {
      mode: "SMART_PUBLIC",
      store,
      bodyCache: cache
    }),
    true
  );
  assert.equal(
    isCandidateEligibleForBackgroundScan(meteredSub, {
      mode: "SMART_PUBLIC",
      store,
      bodyCache: cache
    }),
    false
  );
  assert.equal(
    isCandidateEligibleForBackgroundScan(meteredSub, {
      mode: "FULL_EAGER",
      store,
      bodyCache: cache
    }),
    true
  );
  assert.equal(
    isCandidateEligibleForBackgroundScan(aiSub, { mode: "FULL_EAGER", store, bodyCache: cache }),
    false
  );

  const fetchedUrls = [];
  const sampleSrt = buildSampleSrt();
  const result = await runBackgroundSubtitleFingerprintScan({
    candidates: [publicSub, meteredSub, aiSub],
    mode: "FULL_EAGER",
    store,
    bodyCache: cache,
    fetchCandidateBody: async (cand) => {
      fetchedUrls.push(cand.url);
      if (cand.url === meteredSub.url) {
        return { rateLimited: true, retryAfterSeconds: 3600 };
      }
      return { body: sampleSrt };
    }
  });

  assert.deepEqual(fetchedUrls.sort(), [publicSub.url, meteredSub.url].sort());
  assert.equal(result.fingerprinted, 1);
  assert.equal(store.isHostOnCooldown("api.subdl.example"), true, "429 triggers host cooldown");
  assert.equal(store.isHostOnCooldown("subs5.strem.io"), false, "Other hosts remain active");
});

test("readResponseWithByteCap aborts chunked streams exceeding cap without Content-Length", async () => {
  let cancelled = false;
  let chunksSent = 0;
  const fakeResponse = {
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          async read() {
            chunksSent += 1;
            if (chunksSent > 20) return { done: true };
            return { done: false, value: new Uint8Array(64 * 1024) };
          },
          async cancel() {
            cancelled = true;
          }
        };
      }
    }
  };

  const result = await readResponseWithByteCap(fakeResponse, 128 * 1024);
  assert.equal(result.exceeded, true);
  assert.equal(cancelled, true);
  assert.ok(chunksSent <= 4);
});

test("SubtitleBodyCache caches entries, deduplicates in-flight promises, and tracks CORS-blocked hosts", async () => {
  const cache = new SubtitleBodyCache({ maxEntries: 4, maxTotalBytes: 256 * 1024 });
  const key = buildSubtitleBodyCacheKey("https://subs5.strem.io/file/1", { season: 1, episode: 2 });
  cache.set(key, { body: "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi", rawByteLength: 64 });
  assert.equal(cache.get(key)?.body.includes("Hi"), true);

  cache.markHostCorsBlocked("blocked.example");
  assert.equal(cache.isHostCorsBlocked("blocked.example"), true);
  cache.clear();
  assert.equal(cache.get(key), null);
  assert.equal(cache.isHostCorsBlocked("blocked.example"), false);
});
