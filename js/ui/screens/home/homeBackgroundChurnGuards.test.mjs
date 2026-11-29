import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

function stripModule(source) {
  return source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");
}

test("all non-Detail Home fetchEnrichment callers pass includeCredits: false", async () => {
  const [src26, src27, src06] = await Promise.all([
    readFile(new URL("./homeScreenMethods-26-build-next-up-items.js", import.meta.url), "utf8"),
    readFile(
      new URL("./homeScreenMethods-27-enrich-continue-watching.js", import.meta.url),
      "utf8"
    ),
    readFile(new URL("./homeScreenHelpers-06-resolve-trailer-source.js", import.meta.url), "utf8")
  ]);

  const fetchCalls = [];
  const tmdbMetaStub = {
    fetchEnrichment: async (params) => {
      fetchCalls.push(params);
      return { localizedTitle: "Localized", description: "Desc", backdrop: "https://img/bg.jpg" };
    },
    fetchEpisodeEnrichment: async () => new Map()
  };

  // 1. homeScreenMethods-26: enrichContinueWatchingMetaWithTmdb
  const ctx26 = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    JSON,
    Math,
    setTimeout,
    clearTimeout,
    watchedItemsShareIdentity: () => false,
    EpisodeShuffleStore: { get: () => ({ enabled: false }) },
    selectShuffleEpisode: () => null,
    episodeKey: (p) => `${p.season}:${p.episode}`,
    ProfileManager: { getActiveProfileId: () => "p1" },
    NoNextUpSeedStore: { all: () => ({}), save: () => {} },
    earliestUpcomingReleaseMs: () => null,
    isNoNextUpStillConfirmed: () => false,
    noNextUpRecheckAt: () => 0,
    isHomeCameraScrolling: () => false,
    internals: {
      watchProgressRepository: {},
      ContinueWatchingPreferences: { getDismissedNextUpKeys: () => [] },
      TmdbService: { ensureTmdbId: async () => 12345 },
      TmdbMetadataService: tmdbMetaStub,
      TmdbSettingsStore: {
        get: () => ({
          enabled: true,
          enrichContinueWatching: true,
          useBasicInfo: true,
          useArtwork: true,
          useDetails: true,
          useEpisodes: false,
          language: "pl"
        })
      },
      LocalStore: { get: () => ({}), set: () => {} },
      TMDB_API_KEY: "test-key",
      shouldKeepNextUpForAiringSetting: () => true,
      CW_DISPLAY_SNAPSHOT_KEY: "snap",
      CW_MAX_NEXT_UP_CONCURRENCY: 4,
      CW_MAX_NEXT_UP_LOOKUPS: 24,
      CW_NEXT_UP_META_TIMEOUT_MS: 1800,
      resolveNextUpCandidates: async () => [],
      shouldSurfaceNextUpForUntrackedSeries: () => true,
      firstNonEmpty: (...vals) => vals.find(Boolean) || "",
      prettyId: (v) => String(v || ""),
      resolveImdbRating: () => null,
      withTimeout: async (p) => p,
      isSeriesTypeForContinueWatching: (t) => t === "series",
      findEpisodeEntry: () => null,
      hasEpisodeAiredForContinueWatching: () => true,
      resolveNextUpReleaseState: () => ({}),
      getContinueWatchingNextUpSeedOptions: () => ({}),
      writeContinueWatchingDisplaySnapshot: () => {}
    }
  });
  ctx26.globalThis = ctx26;
  vm.runInContext(`${stripModule(src26)}\nglobalThis.api = createHomeScreenMethods26();`, ctx26);
  await ctx26.api.enrichContinueWatchingMetaWithTmdb(
    { id: "tt1", type: "series", name: "Show" },
    { contentId: "tt1", contentType: "series" }
  );

  // 2. homeScreenMethods-27: enrichHero
  const ctx27 = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    Math,
    setTimeout,
    clearTimeout,
    resolveContinueWatchingEpisodeRating: async () => null,
    dedupeContinueWatchingInProgress: (items) => items,
    isServerContentId: () => false,
    resolveContinueWatchingSeriesContentId: (id) => id,
    isHomeCameraScrolling: () => false,
    internals: {
      Router: { getCurrent: () => "home" },
      mapWithConcurrency: async (items, _c, fn) => Promise.all(items.map(fn)),
      TmdbService: { ensureTmdbId: async () => 54321 },
      TmdbMetadataService: tmdbMetaStub,
      TmdbSettingsStore: {
        get: () => ({
          enabled: true,
          modernHomeEnabled: true,
          useBasicInfo: true,
          useArtwork: true,
          language: "pl"
        })
      },
      TMDB_API_KEY: "test-key",
      CW_MAX_ENRICHMENT_CONCURRENCY: 4,
      CW_MAX_VISIBLE_ITEMS: 300,
      firstNonEmpty: (...vals) => vals.find(Boolean) || "",
      prettyId: (v) => String(v || ""),
      resolveImdbRating: () => null,
      parseRuntimeMinutes: () => 0,
      isCollectionFolderItem: () => false,
      normalizeCollectionFolderItem: (x) => x,
      normalizeHomeRowItem: (_r, x) => x,
      withTimeout: async (p) => p,
      isSeriesTypeForContinueWatching: (t) => t === "series",
      findEpisodeEntry: () => null,
      sortContinueWatchingItemsForDisplay: (x) => x,
      normalizeCatalogItem: (x) => x,
      isCloudContinueWatchingItem: () => false,
      needsContinueWatchingMetadataRefresh: () => false,
      applyCachedContinueWatchingEnrichment: (x) => x,
      saveContinueWatchingEnrichments: () => {}
    }
  });
  ctx27.globalThis = ctx27;
  vm.runInContext(`${stripModule(src27)}\nglobalThis.api = createHomeScreenMethods27();`, ctx27);
  const heroScreen = Object.assign(Object.create(ctx27.api), { layoutMode: "classic", rows: [] });
  await heroScreen.enrichHero({ id: "tt2", type: "series", name: "Classic Hero" });

  // 3. homeScreenHelpers-06: fetchModernHeroTmdbEnrichment
  const ctx06 = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Promise,
    Math,
    setTimeout,
    clearTimeout,
    TmdbSettingsStore: { get: () => ({ enabled: true, modernHomeEnabled: true, language: "pl" }) },
    TmdbService: { ensureTmdbId: async () => 99999 },
    TmdbMetadataService: tmdbMetaStub,
    TMDB_API_KEY: "test-key"
  });
  ctx06.globalThis = ctx06;
  const startIdx = src06.indexOf("export function withTimeout");
  const endIdx = src06.indexOf("export async function resolveTrailerMetaWithTmdbFallback");
  vm.runInContext(
    `${src06.slice(startIdx, endIdx).replace(/^export /gm, "")}\nglobalThis.fetchModernHeroTmdbEnrichment = fetchModernHeroTmdbEnrichment;`,
    ctx06
  );
  await ctx06.fetchModernHeroTmdbEnrichment({ id: "tt3" }, "series");

  assert.equal(fetchCalls.length, 3);
  assert.deepEqual(
    fetchCalls.map((c) => ({ tmdbId: c.tmdbId, includeCredits: c.includeCredits })),
    [
      { tmdbId: 12345, includeCredits: false },
      { tmdbId: 54321, includeCredits: false },
      { tmdbId: 99999, includeCredits: false }
    ]
  );
});

test("CW enrichment processes first 12 immediately, paces items.slice(12) behind quiet + !cameraScrolling, and cancels cleanly", async () => {
  const src27 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-27-enrich-continue-watching.js", import.meta.url),
      "utf8"
    )
  );

  let cameraScrolling = true;
  const enrichedIds = [];
  const savedBatches = [];
  let episodeRatingCalls = 0;

  const ctx = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    Math,
    setTimeout,
    clearTimeout,
    resolveContinueWatchingEpisodeRating: async () => {
      episodeRatingCalls += 1;
      return 8.5;
    },
    dedupeContinueWatchingInProgress: (items) => items,
    isServerContentId: () => false,
    resolveContinueWatchingSeriesContentId: (id) => id,
    isHomeCameraScrolling: () => cameraScrolling,
    internals: {
      Router: { getCurrent: () => "home" },
      mapWithConcurrency: async (items, _c, fn) => {
        const out = [];
        for (const item of items) {
          out.push(await fn(item));
        }
        return out;
      },
      TmdbService: {},
      TmdbMetadataService: {},
      TmdbSettingsStore: {},
      TMDB_API_KEY: "",
      CW_MAX_ENRICHMENT_CONCURRENCY: 4,
      CW_MAX_VISIBLE_ITEMS: 300,
      firstNonEmpty: (...vals) => vals.find((v) => v != null && v !== "") || "",
      prettyId: (v) => String(v || ""),
      resolveImdbRating: () => 7.5,
      parseRuntimeMinutes: () => 45,
      isCollectionFolderItem: () => false,
      normalizeCollectionFolderItem: (x) => x,
      normalizeHomeRowItem: (_r, x) => x,
      withTimeout: async (p) => p,
      isSeriesTypeForContinueWatching: (t) => t === "series",
      findEpisodeEntry: () => ({ title: "Ep 1", imdbRating: null }),
      sortContinueWatchingItemsForDisplay: (x) => x,
      normalizeCatalogItem: (x) => x,
      isCloudContinueWatchingItem: () => false,
      needsContinueWatchingMetadataRefresh: () => true,
      applyCachedContinueWatchingEnrichment: (x) => x,
      saveContinueWatchingEnrichments: (batch) => savedBatches.push([...batch])
    }
  });
  ctx.globalThis = ctx;
  vm.runInContext(`${src27}\nglobalThis.api = createHomeScreenMethods27();`, ctx);

  const items = Array.from({ length: 16 }, (_, idx) => ({
    contentId: `tt${2000 + idx}`,
    contentType: "series",
    season: 1,
    episode: 1,
    title: `Show ${idx}`,
    enrichedMeta: {
      id: `tt${2000 + idx}`,
      type: "series",
      name: `Show ${idx}`,
      poster: `https://img/${idx}.jpg`
    }
  }));

  const screen = Object.assign(Object.create(ctx.api), {
    layoutPrefs: {},
    lastHomeInputAt: Date.now(),
    async enrichContinueWatchingMetaWithTmdb(meta) {
      enrichedIds.push(meta.id);
      return meta;
    },
    async buildNextUpItems() {
      return [];
    }
  });

  const runPromise = screen.enrichContinueWatching(items, {
    allProgress: [],
    watchedItems: [],
    nextUpProgressCandidates: [],
    backgroundQuietMs: 80,
    backgroundPollMs: 20
  });

  // Give head 12 a moment to complete while camera is still scrolling and input is fresh.
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(
    enrichedIds.length,
    12,
    "only the first 12 visible CW items may enrich while active"
  );
  assert.equal(savedBatches.length, 1, "head 12 saves immediately");
  assert.equal(savedBatches[0].length, 12);
  assert.equal(episodeRatingCalls, 0, "must never eagerly fetch external episode ratings at boot");

  // Stop camera scroll and let quiet window expire.
  cameraScrolling = false;
  screen.lastHomeInputAt = Date.now() - 100;
  const result = await runPromise;
  assert.equal(result.length, 16);
  assert.equal(enrichedIds.length, 16, "tail items enrich once camera stops and input is quiet");
  assert.equal(savedBatches.length, 2, "tail items persist in one batch after quiet");
  assert.equal(savedBatches[1].length, 4);
  assert.equal(episodeRatingCalls, 0);

  // Cancellation while waiting for quiet drops remaining tail work immediately.
  enrichedIds.length = 0;
  savedBatches.length = 0;
  cameraScrolling = true;
  let active = true;
  const cancelledPromise = screen.enrichContinueWatching(items, {
    allProgress: [],
    watchedItems: [],
    nextUpProgressCandidates: [],
    shouldContinue: () => active,
    backgroundQuietMs: 1500,
    backgroundPollMs: 25
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(enrichedIds.length, 12);
  active = false;
  await cancelledPromise;
  assert.equal(enrichedIds.length, 12, "superseded generation must cancel tail items cleanly");
  assert.equal(savedBatches.length, 1, "cancelled tail must not write cache");
});

test("imdbEpisodeRatingsRepository trips 15m circuit breaker after 3 consecutive network/CORS failures and resets on success", async () => {
  globalThis.__NUVIO_ENV__ = {
    IMDB_RATINGS_API_BASE_URL: "https://seriesgraph.com/"
  };
  const {
    imdbEpisodeRatingsRepository,
    __resetImdbEpisodeRatingsRepositoryForTests,
    resetImdbEpisodeRatingsCircuitBreaker
  } = await import("../../../data/repository/imdbEpisodeRatingsRepository.js");

  const previousFetch = globalThis.fetch;
  const previousDateNow = Date.now;
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;

  let fetchCalls = 0;
  let mode = "cors-error";
  globalThis.fetch = async () => {
    fetchCalls += 1;
    if (mode === "cors-error") {
      throw new TypeError("Failed to fetch");
    }
    return {
      ok: true,
      json: async () => [
        {
          season_number: 1,
          episodes: [
            { season_number: 1, episode_number: 1, vote_average: 8.7, air_date: "2024-01-01" }
          ]
        }
      ]
    };
  };

  try {
    __resetImdbEpisodeRatingsRepositoryForTests();

    // 2 failures -> 1 success resets streak -> 2 more failures must NOT open circuit.
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 101 });
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 102 });
    assert.equal(fetchCalls, 2);

    mode = "ok";
    const okRes = await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 103 });
    assert.equal(okRes[1]?.[0]?.rating, 8.7);
    assert.equal(fetchCalls, 3);

    mode = "cors-error";
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 104 });
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 105 });
    assert.equal(fetchCalls, 5, "two failures after a success keep circuit closed");

    // 3rd consecutive failure opens circuit for 15 minutes.
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 106 });
    assert.equal(fetchCalls, 6);

    // Subsequent distinct shows short-circuit with 0 network calls.
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 107 });
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 108 });
    assert.equal(fetchCalls, 6, "circuit breaker must stop doomed CORS request storm");

    // Still open at 14m 59s.
    fakeNow += 15 * 60 * 1000 - 1000;
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 109 });
    assert.equal(fetchCalls, 6);

    // Closes after 15 minutes cooldown.
    fakeNow += 2000;
    mode = "ok";
    const recovered = await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 109 });
    assert.equal(fetchCalls, 7);
    assert.equal(recovered[1]?.[0]?.rating, 8.7);

    // Explicit reset helper also closes an open circuit immediately.
    mode = "cors-error";
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 201 });
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 202 });
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 203 });
    assert.equal(fetchCalls, 10);
    await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 204 });
    assert.equal(fetchCalls, 10);

    resetImdbEpisodeRatingsCircuitBreaker();
    mode = "ok";
    const afterReset = await imdbEpisodeRatingsRepository.getEpisodeRatings({ tmdbId: 204 });
    assert.equal(fetchCalls, 11);
    assert.equal(afterReset[1]?.[0]?.rating, 8.7);
  } finally {
    __resetImdbEpisodeRatingsRepositoryForTests();
    globalThis.fetch = previousFetch;
    Date.now = previousDateNow;
  }
});

test("on-demand CW Hero episode rating resolves when focused, patches hero & display, and deduplicates", async () => {
  const src27 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-27-enrich-continue-watching.js", import.meta.url),
      "utf8"
    )
  );

  let ratingLookups = 0;
  let applyHeroCalls = 0;
  const saved = [];

  const ctx = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    Math,
    resolveContinueWatchingEpisodeRating: async () => {
      ratingLookups += 1;
      return 9.1;
    },
    dedupeContinueWatchingInProgress: (items) => items,
    isServerContentId: () => false,
    resolveContinueWatchingSeriesContentId: (id) => id,
    isHomeCameraScrolling: () => false,
    internals: {
      Router: { getCurrent: () => "home" },
      mapWithConcurrency: async (items, _c, fn) => Promise.all(items.map(fn)),
      TmdbService: {},
      TmdbMetadataService: {},
      TmdbSettingsStore: {},
      TMDB_API_KEY: "",
      CW_MAX_ENRICHMENT_CONCURRENCY: 4,
      CW_MAX_VISIBLE_ITEMS: 300,
      firstNonEmpty: (...vals) => vals.find(Boolean) || "",
      prettyId: (v) => String(v || ""),
      resolveImdbRating: () => null,
      parseRuntimeMinutes: () => 0,
      isCollectionFolderItem: () => false,
      normalizeCollectionFolderItem: (x) => x,
      normalizeHomeRowItem: (_r, x) => x,
      withTimeout: async (p) => p,
      isSeriesTypeForContinueWatching: (t) => t === "series",
      findEpisodeEntry: () => null,
      sortContinueWatchingItemsForDisplay: (x) => x,
      normalizeCatalogItem: (x) => x,
      isCloudContinueWatchingItem: () => false,
      needsContinueWatchingMetadataRefresh: () => false,
      applyCachedContinueWatchingEnrichment: (x) => x,
      saveContinueWatchingEnrichments: (items) => saved.push(...items)
    }
  });
  ctx.globalThis = ctx;
  vm.runInContext(`${src27}\nglobalThis.api = createHomeScreenMethods27();`, ctx);

  const cwSeriesHero = {
    heroSource: "continueWatching",
    contentId: "tt0944947",
    id: "tt0944947",
    contentType: "series",
    type: "series",
    season: 1,
    episode: 2,
    title: "Game of Thrones",
    episodeImdbRating: null
  };
  const screen = Object.assign(Object.create(ctx.api), {
    homeLoadToken: 7,
    heroItem: cwSeriesHero,
    continueWatchingDisplay: [cwSeriesHero],
    applyHeroToDom: () => {
      applyHeroCalls += 1;
    }
  });

  const [r1, r2] = await Promise.all([
    screen.ensureContinueWatchingHeroEpisodeRating(cwSeriesHero),
    screen.ensureContinueWatchingHeroEpisodeRating(cwSeriesHero)
  ]);
  assert.equal(r1, 9.1);
  assert.equal(r2, 9.1);
  assert.equal(ratingLookups, 1, "concurrent hero rating lookups must deduplicate");
  assert.equal(screen.heroItem.episodeImdbRating, 9.1);
  assert.equal(screen.continueWatchingDisplay[0].episodeImdbRating, 9.1);
  assert.equal(applyHeroCalls, 1);
  assert.equal(saved.length, 1);

  // Subsequent focus on the updated hero uses existing rating without re-fetching.
  const r3 = await screen.ensureContinueWatchingHeroEpisodeRating(screen.heroItem);
  assert.equal(r3, 9.1);
  assert.equal(ratingLookups, 1);
});

test("buildNextUpItems resolves first 12 immediately, paces candidates.slice(12) behind quiet + !cameraScrolling, keeps inline rating, and cancels cleanly", async () => {
  const src26 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-26-build-next-up-items.js", import.meta.url),
      "utf8"
    )
  );
  let cameraScrolling = true;
  const lookedUpIds = [];

  const ctx26 = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    Promise,
    Object,
    JSON,
    Math,
    setTimeout,
    clearTimeout,
    watchedItemsShareIdentity: () => false,
    EpisodeShuffleStore: { get: () => ({ enabled: false }) },
    selectShuffleEpisode: () => null,
    episodeKey: (p) => `${p.season}:${p.episode}`,
    ProfileManager: { getActiveProfileId: () => "p1" },
    NoNextUpSeedStore: { all: () => ({}), save: () => {} },
    earliestUpcomingReleaseMs: () => null,
    isNoNextUpStillConfirmed: () => false,
    noNextUpRecheckAt: () => 0,
    isHomeCameraScrolling: () => cameraScrolling,
    internals: {
      watchProgressRepository: {
        isHiddenForContinueWatching: () => false,
        isTrackedAsWatching: () => true
      },
      ContinueWatchingPreferences: { getDismissedNextUpKeys: () => [] },
      TmdbService: {},
      TmdbMetadataService: {},
      TmdbSettingsStore: { get: () => ({ enabled: false }) },
      LocalStore: { get: () => ({}), set: () => {} },
      TMDB_API_KEY: "",
      shouldKeepNextUpForAiringSetting: () => true,
      CW_DISPLAY_SNAPSHOT_KEY: "snap",
      CW_MAX_NEXT_UP_CONCURRENCY: 4,
      CW_MAX_NEXT_UP_LOOKUPS: 24,
      CW_NEXT_UP_META_TIMEOUT_MS: 1800,
      resolveNextUpCandidates: async (candidates, resolver, { maxLookups }) => {
        const out = [];
        for (const candidate of candidates.slice(0, maxLookups)) {
          const res = await resolver(candidate);
          if (res) out.push(res);
        }
        return out;
      },
      shouldSurfaceNextUpForUntrackedSeries: () => true,
      firstNonEmpty: (...vals) => vals.find(Boolean) || "",
      prettyId: (v) => String(v || ""),
      resolveImdbRating: () => 8.0,
      withTimeout: async (p) => p,
      isSeriesTypeForContinueWatching: (t) => t === "series",
      findEpisodeEntry: (videos, s, e) =>
        (videos || []).find((v) => v.season === s && v.episode === e) || null,
      hasEpisodeAiredForContinueWatching: () => true,
      resolveNextUpReleaseState: () => ({ hasAired: true }),
      getContinueWatchingNextUpSeedOptions: () => ({}),
      writeContinueWatchingDisplaySnapshot: () => {}
    }
  });
  ctx26.globalThis = ctx26;
  vm.runInContext(`${src26}\nglobalThis.api = createHomeScreenMethods26();`, ctx26);

  const candidates = Array.from({ length: 15 }, (_, idx) => ({
    contentId: `tt${3000 + idx}`,
    contentType: "series",
    season: 1,
    episode: 1,
    updatedAt: 1000 + idx
  }));
  const screen = Object.assign(Object.create(ctx26.api), {
    shuffleVisit: 1,
    layoutPrefs: { showUnairedNextUp: true },
    lastHomeInputAt: Date.now(),
    buildWatchedEpisodeIndex: () => new Map(),
    fetchMetaForContinueWatching: async (_type, contentId) => {
      lookedUpIds.push(contentId);
      return {
        id: contentId,
        type: "series",
        name: `Series ${contentId}`,
        poster: "https://img/p.jpg",
        videos: [
          {
            id: `${contentId}:1:2`,
            season: 1,
            episode: 2,
            title: "Episode 2",
            imdbRating: contentId === "tt3000" ? 8.4 : null,
            released: "2024-01-01T00:00:00.000Z"
          }
        ]
      };
    },
    resolveNextUpEpisode: (meta) => meta.videos[0],
    enrichContinueWatchingMetaWithTmdb: async (meta) => meta
  });

  const pending = screen.buildNextUpItems({
    nextUpProgressCandidates: candidates,
    backgroundQuietMs: 60,
    backgroundPollMs: 15
  });
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(
    lookedUpIds.length,
    12,
    "only the first 12 next-up candidates resolve while camera is scrolling"
  );

  cameraScrolling = false;
  screen.lastHomeInputAt = Date.now() - 100;
  const items = await pending;
  assert.equal(items.length, 15);
  assert.equal(lookedUpIds.length, 15);
  assert.equal(
    items.find((i) => i.contentId === "tt3000")?.episodeImdbRating,
    8.4,
    "inline addon episode imdbRating must be preserved without external network lookup"
  );
  assert.equal(items.find((i) => i.contentId === "tt3001")?.episodeImdbRating, null);
});

test("ensureHeroMdbListRatings triggers on-demand ensureContinueWatchingHeroEpisodeRating even when MDBList is disabled", async () => {
  const { ensureHeroMdbListRatings } = await import("./homeHeroMdbListLoad.js");
  const calledWith = [];
  const cwHero = {
    heroSource: "continueWatching",
    id: "tt0944947",
    contentId: "tt0944947",
    type: "series",
    season: 1,
    episode: 1
  };
  ensureHeroMdbListRatings.call({
    heroItem: cwHero,
    ensureContinueWatchingHeroEpisodeRating(hero) {
      calledWith.push(hero);
      return Promise.resolve(null);
    }
  });
  assert.deepEqual(calledWith, [cwHero]);
});

test("normalizeContinueWatchingItem is O(1) idempotent via non-enumerable symbol and selectContinueWatchingDisplayItems runs in one pass", async () => {
  const {
    NORMALIZED_CW_SYMBOL,
    normalizeContinueWatchingItem,
    buildVisibleContinueWatchingItems,
    selectContinueWatchingDisplayItems,
    needsContinueWatchingMetadataRefresh
  } = await import("./homeScreenHelpers-09-normalize-continue-watching-item.js");

  const raw = {
    contentId: "tt1234567",
    contentType: "movie",
    title: "Inception",
    poster: "https://img/poster.jpg",
    backdrop: "https://img/backdrop.jpg",
    description: "A dream heist.",
    genres: ["Sci-Fi"],
    positionMs: 120000,
    durationMs: 600000
  };

  const first = normalizeContinueWatchingItem(raw);
  assert.equal(first[NORMALIZED_CW_SYMBOL], true);
  assert.equal(Object.keys(first).includes(NORMALIZED_CW_SYMBOL), false);
  assert.equal(JSON.parse(JSON.stringify(first)).title, "Inception");

  // Re-normalizing returns exact same object reference (zero cloning!).
  const second = normalizeContinueWatchingItem(first);
  assert.strictEqual(second, first);

  // Shallow clone with updated field strips non-enumerable symbol and re-normalizes cleanly.
  const mutatedClone = { ...first, title: "Inception (Director's Cut)" };
  const third = normalizeContinueWatchingItem(mutatedClone);
  assert.notStrictEqual(third, first);
  assert.equal(third.title, "Inception (Director's Cut)");
  assert.equal(third.name, "Inception (Director's Cut)");

  // buildVisibleContinueWatchingItems & selectContinueWatchingDisplayItems reuse already-normalized objects.
  const visible = buildVisibleContinueWatchingItems([first], { requireArtwork: true });
  assert.strictEqual(visible[0], first);

  const selectedStrict = selectContinueWatchingDisplayItems([first]);
  assert.equal(selectedStrict.length, 1);
  assert.strictEqual(selectedStrict[0], first);

  // When an item lacks artwork but has title, selectContinueWatchingDisplayItems falls back to loose (matching prior 3-pass semantics).
  const noArt = normalizeContinueWatchingItem({
    contentId: "tt7654321",
    contentType: "movie",
    title: "Title Only"
  });
  const selectedLoose = selectContinueWatchingDisplayItems([first, noArt]);
  assert.equal(selectedLoose.length, 2);
  assert.strictEqual(selectedLoose[0], first);
  assert.strictEqual(selectedLoose[1], noArt);

  assert.equal(needsContinueWatchingMetadataRefresh([first]), false);
  assert.equal(needsContinueWatchingMetadataRefresh([noArt]), true);
});

test("Vetro HTTP 422 negative-caches by cleanYtId for 5m and defers YouTube iframe fallback on Home/FolderDetail behind >=2000ms quiet + !cameraScrolling while keeping disabled/unreachable immediate fallback", async () => {
  const {
    resolveVetroDirectTrailer,
    wasVetroTrailerUnavailable,
    isVetroDirectTrailerEnabledAndConfigured,
    clearVetroTrailerUnavailableCache,
    __resetVetroTrailerResolverForTests
  } = await import("../../../core/detail/vetroTrailerResolver.js");

  const previousFetch = globalThis.fetch;
  const previousDateNow = Date.now;
  const previousPlatform = globalThis.__NUVIO_PLATFORM__;
  const previousEnv = globalThis.__NUVIO_ENV__;
  const previousStorage = globalThis.localStorage;

  let fakeNow = 2_000_000;
  Date.now = () => fakeNow;

  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  };
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.__NUVIO_ENV__ = { TRAILER_API_URL: "http://127.0.0.1:8102" };

  let fetchCalls = 0;
  let fetchMode = "422";
  globalThis.fetch = async () => {
    fetchCalls += 1;
    if (fetchMode === "422") {
      return {
        ok: false,
        status: 422,
        json: async () => ({ ok: false, reason: "LOGIN_REQUIRED" })
      };
    }
    if (fetchMode === "unreachable") {
      throw new Error("ECONNREFUSED");
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        streamType: "mp4",
        url: "http://127.0.0.1:8102/trailer.mp4"
      })
    };
  };

  try {
    __resetVetroTrailerResolverForTests();

    // 1. FolderDetail fetches with lang="" -> HTTP 422 -> returns null and records 5m negative cache.
    assert.equal(
      await resolveVetroDirectTrailer({ ytId: "m8vcBN8uza8", captionsLanguage: "" }),
      null
    );
    assert.equal(fetchCalls, 1);
    assert.equal(wasVetroTrailerUnavailable("m8vcBN8uza8"), true);

    // 2. Detail fetches same video with lang="pl" -> hits negative cache, 0 extra HTTP requests!
    assert.equal(
      await resolveVetroDirectTrailer({ ytId: "m8vcBN8uza8", captionsLanguage: "pl" }),
      null
    );
    assert.equal(fetchCalls, 1, "negative cache must key by cleanYtId across languages");

    // 3. Home/FolderDetail getTrailerSourceForItem returns a quiet-deferred YouTube fallback
    // on Vetro 422 (zero lost coverage) and mountTrailerLayer gates iframe creation behind
    // >= 2000ms input quiet + !isHomeCameraScrolling() with clean cancellation.
    const [src12, src13] = await Promise.all([
      readFile(
        new URL("./homeScreenMethods-12-sync-collection-hero-media.js", import.meta.url),
        "utf8"
      ),
      readFile(new URL("./homeScreenMethods-13-mount-trailer-layer.js", import.meta.url), "utf8")
    ]);
    let cameraScrolling = false;
    let nextTimerId = 1;
    const timers = new Map();
    const createdFrames = [];
    const flushDueTimers = () => {
      const entries = Array.from(timers.entries());
      timers.clear();
      entries.forEach(([, entry]) => entry.fn());
    };
    const makeHome13 = ({ globalOverrides = {}, ...overrides } = {}) => {
      const ctx13 = vm.createContext({
        console,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Map,
        Set,
        WeakMap,
        Promise,
        Object,
        HTMLElement: class FakeHTMLElement {},
        setTimeout: (fn, delay = 0) => {
          const id = nextTimerId++;
          timers.set(id, { id, fn, delay: Number(delay || 0) });
          return id;
        },
        clearTimeout: (id) => {
          timers.delete(id);
        },
        cancelIdleCallback: () => {},
        getTrailerCleanupDelayMs: () => 5000,
        window: {
          addEventListener: () => {},
          removeEventListener: () => {}
        },
        document: {
          activeElement: null,
          createElement: (tag) => {
            const el = {
              tagName: String(tag || "").toUpperCase(),
              dataset: {},
              isConnected: true,
              parentElement: null,
              contentWindow: { postMessage: () => {} },
              setAttribute: () => {},
              removeAttribute: () => {},
              addEventListener: () => {},
              remove: () => {
                el.isConnected = false;
              },
              blur: () => {}
            };
            if (tag === "iframe") {
              createdFrames.push(el);
            }
            return el;
          }
        },
        withResolvedTrailerSource: async (src) => src,
        wasVetroTrailerUnavailable,
        isVetroDirectTrailerEnabledAndConfigured,
        isHomeCameraScrolling: () => cameraScrolling,
        ...globalOverrides,
        internals: {
          metaRepository: { getMetaFromAllAddons: async () => ({ status: "error" }) },
          isCollectionFolderItem: () => false,
          normalizeCollectionFolderItem: (item) => item,
          firstNonEmpty: (...vals) => vals.find(Boolean) || "",
          getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
          resolveTrailerSource: (meta) =>
            meta?.ytId
              ? { kind: "youtube", ytId: meta.ytId, embedUrl: `https://proxy.test/?v=${meta.ytId}` }
              : null,
          withTimeout: async (p) => p,
          resolveTrailerMetaWithTmdbFallback: async (meta) =>
            meta?.ytId
              ? { kind: "youtube", ytId: meta.ytId, embedUrl: `https://proxy.test/?v=${meta.ytId}` }
              : null,
          extractYear: () => "2025",
          LayoutPreferences: { get: () => ({}) },
          homeTrailerCaptionOptions: () => ({ captionsLanguage: "" }),
          applyTrailerAudioPreferences: (src) => src,
          resolveVetroDirectTrailer,
          attachTrailerVideoStream: async () => () => {},
          ...overrides
        }
      });
      ctx13.globalThis = ctx13;
      vm.runInContext(
        `${stripModule(src12)}\n${stripModule(src13)}\nglobalThis.api = Object.assign(createHomeScreenMethods12(), createHomeScreenMethods13());`,
        ctx13
      );
      return ctx13.api;
    };

    const makeLayer = () => {
      const classes = new Set();
      let child = null;
      return {
        isConnected: true,
        classList: {
          add: (...names) => names.forEach((n) => classes.add(n)),
          remove: (...names) => names.forEach((n) => classes.delete(n)),
          contains: (n) => classes.has(n)
        },
        closest: () => null,
        querySelector: (sel) => (sel === "iframe" && child?.tagName === "IFRAME" ? child : null),
        get firstElementChild() {
          return child;
        },
        appendChild(node) {
          child = node;
          node.parentElement = this;
        },
        set innerHTML(v) {
          if (v === "") {
            child = null;
          }
        }
      };
    };

    const api13 = makeHome13();
    const focusedCard = {
      id: "card-1",
      isConnected: true,
      classList: { contains: (c) => c === "focused" }
    };
    const makeHomeScreen = (proto = api13) => {
      const heroLayer = makeLayer();
      const screen = Object.assign(Object.create(proto), {
        focusedPosterFlowToken: 1,
        homeLoadToken: 1,
        folderLoadToken: 0,
        lastHomeInputAt: fakeNow,
        homeDomPreserved: false,
        mountedHomeTrailerLayers: new Set(),
        isPerformanceConstrained: () => false,
        getCurrentFocusedNode: () => focusedCard,
        container: {
          querySelector: (sel) => (sel === ".home-hero-trailer-layer" ? heroLayer : null)
        }
      });
      return { screen, heroLayer };
    };

    const { screen: home13, heroLayer } = makeHomeScreen();
    const deferredOn422 = await home13.getTrailerSourceForItem({
      id: "tt10",
      type: "movie",
      ytId: "m8vcBN8uza8"
    });
    assert.equal(
      deferredOn422?.kind,
      "youtube",
      "Vetro 422 must preserve YouTube fallback coverage instead of returning null"
    );
    assert.equal(deferredOn422?.vetroUnavailableFallback, true);
    assert.equal(deferredOn422?.deferYoutubeFallbackQuietMs, 2000);
    assert.equal(fetchCalls, 1);

    // 3a. While browsing (0ms quiet) -> 0 iframe mounted, 2000ms quiet timer armed.
    home13.mountTrailerLayer(heroLayer, deferredOn422);
    assert.equal(createdFrames.length, 0, "must not mount YouTube iframe while actively browsing");
    assert.equal(timers.size, 1);
    assert.equal(Array.from(timers.values())[0].delay, 2000);

    // 3b. At +1900ms (still < 2000ms quiet) -> still 0 iframe mounted, re-scheduled for remaining 100ms.
    fakeNow += 1900;
    flushDueTimers();
    assert.equal(createdFrames.length, 0, "must not mount before full 2000ms input quiet");
    assert.equal(timers.size, 1);
    assert.equal(Array.from(timers.values())[0].delay, 100);

    // 3c. At +2000ms quiet BUT camera is still scrolling -> still 0 iframe mounted, polls at 200ms.
    fakeNow += 100;
    cameraScrolling = true;
    flushDueTimers();
    assert.equal(createdFrames.length, 0, "must wait while isHomeCameraScrolling() is true");
    assert.equal(timers.size, 1);
    assert.equal(Array.from(timers.values())[0].delay, 200);

    // 3d. Once camera stops and >= 2000ms quiet -> mounts YouTube iframe cleanly!
    cameraScrolling = false;
    flushDueTimers();
    assert.equal(
      createdFrames.length,
      1,
      "must mount YouTube iframe once >= 2000ms quiet and camera stopped"
    );
    assert.equal(createdFrames[0].dataset.trailerSrc, deferredOn422.embedUrl);
    home13.clearTrailerLayer(heroLayer);
    timers.clear();
    createdFrames.length = 0;

    // 3e. Cancellation on focus change (cancelPendingDeferredTrailerMounts) -> 0 iframe mounted.
    home13.lastHomeInputAt = fakeNow;
    home13.mountTrailerLayer(heroLayer, deferredOn422);
    assert.equal(timers.size, 1);
    home13.cancelPendingDeferredTrailerMounts();
    assert.equal(
      timers.size,
      0,
      "focus change must cancel pending deferred YT fallback timer immediately"
    );
    fakeNow += 3000;
    flushDueTimers();
    assert.equal(createdFrames.length, 0);

    // 3f. Cancellation on cancelFocusedPosterFlow (focusedPosterFlowToken bump) -> 0 iframe mounted.
    home13.lastHomeInputAt = fakeNow;
    home13.mountTrailerLayer(heroLayer, deferredOn422);
    home13.focusedPosterFlowToken += 1;
    fakeNow += 3000;
    flushDueTimers();
    assert.equal(
      createdFrames.length,
      0,
      "focusedPosterFlowToken change must abort deferred YT fallback"
    );

    // 3g. Cancellation on clearTrailerLayer(container) -> 0 iframe mounted.
    home13.lastHomeInputAt = fakeNow;
    home13.mountTrailerLayer(heroLayer, deferredOn422);
    home13.clearTrailerLayer(heroLayer);
    fakeNow += 3000;
    flushDueTimers();
    assert.equal(createdFrames.length, 0, "clearTrailerLayer must abort deferred YT fallback");

    // 3h. Cancellation on collapseFocusedPoster / cleanup -> clears timer immediately, 0 iframe mounted.
    home13.lastHomeInputAt = fakeNow;
    home13.mountTrailerLayer(heroLayer, deferredOn422);
    assert.equal(timers.size, 1);
    home13.collapseFocusedPoster();
    assert.equal(
      timers.size,
      0,
      "collapseFocusedPoster/cleanup must clear deferred YT fallback timer"
    );
    fakeNow += 3000;
    flushDueTimers();
    assert.equal(createdFrames.length, 0);

    // 3i. Prototype isolation: FolderDetailScreen inheriting from HomeScreen keeps isolated deferred mount state.
    const { screen: folder13, heroLayer: folderLayer } = makeHomeScreen(home13);
    home13.lastHomeInputAt = fakeNow;
    home13.mountTrailerLayer(heroLayer, deferredOn422);
    folder13.lastHomeInputAt = fakeNow;
    folder13.mountTrailerLayer(folderLayer, deferredOn422);
    assert.equal(timers.size, 2);
    folder13.cancelPendingDeferredTrailerMounts();
    assert.equal(
      timers.size,
      1,
      "cancelling FolderDetail deferred fallback must not cancel HomeScreen's timer"
    );
    home13.cancelPendingDeferredTrailerMounts();
    assert.equal(timers.size, 0);

    // 4. When Vetro is unreachable (not 422), immediate YouTube fallback IS preserved!
    fetchMode = "unreachable";
    const fallbackOnUnreachable = await home13.getTrailerSourceForItem({
      id: "tt11",
      type: "movie",
      ytId: "unreach1234"
    });
    assert.equal(
      fallbackOnUnreachable?.kind,
      "youtube",
      "unreachable Vetro must still fall back to YouTube"
    );
    assert.equal(
      fallbackOnUnreachable?.deferYoutubeFallbackQuietMs,
      undefined,
      "unreachable Vetro must keep immediate YouTube fallback without 2000ms quiet gate"
    );
    assert.equal(wasVetroTrailerUnavailable("unreach1234"), false);

    // 5. When Vetro direct trailers are disabled, immediate YouTube fallback IS preserved even for a previously 422'd id!
    const home13Disabled = makeHome13({
      globalOverrides: {
        isVetroDirectTrailerEnabledAndConfigured: () => false
      }
    });
    const fallbackOnDisabled = await home13Disabled.getTrailerSourceForItem({
      id: "tt10",
      type: "movie",
      ytId: "m8vcBN8uza8"
    });
    assert.equal(
      fallbackOnDisabled?.kind,
      "youtube",
      "disabled Vetro must preserve YouTube fallback"
    );
    assert.equal(
      fallbackOnDisabled?.deferYoutubeFallbackQuietMs,
      undefined,
      "disabled Vetro must keep immediate YouTube fallback without 2000ms quiet gate"
    );

    // 6. After 5-minute TTL expiry, negative cache expires and re-fetches cleanly.
    __resetVetroTrailerResolverForTests();
    fetchMode = "422";
    fetchCalls = 0;
    await resolveVetroDirectTrailer({ ytId: "expireTest11" });
    assert.equal(wasVetroTrailerUnavailable("expireTest11"), true);
    fakeNow += 5 * 60 * 1000 + 1;
    assert.equal(wasVetroTrailerUnavailable("expireTest11"), false);
    fetchMode = "200";
    const directAfterExpiry = await resolveVetroDirectTrailer({ ytId: "expireTest11" });
    assert.equal(directAfterExpiry?.kind, "video");
    assert.equal(fetchCalls, 2);

    clearVetroTrailerUnavailableCache();
  } finally {
    __resetVetroTrailerResolverForTests();
    globalThis.fetch = previousFetch;
    Date.now = previousDateNow;
    if (previousPlatform === undefined) delete globalThis.__NUVIO_PLATFORM__;
    else globalThis.__NUVIO_PLATFORM__ = previousPlatform;
    if (previousEnv === undefined) delete globalThis.__NUVIO_ENV__;
    else globalThis.__NUVIO_ENV__ = previousEnv;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});
