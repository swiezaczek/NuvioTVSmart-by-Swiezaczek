import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const CACHE_KEY = "homeContinueWatchingEnrichmentCache";

function installLocalStorage() {
  const storage = new Map();
  const previousLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  };
  return {
    storage,
    restore() {
      if (previousLocalStorage === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = previousLocalStorage;
      }
    }
  };
}

const strip = (source) =>
  source
    .replace(/^import [\s\S]*?";$/gm, "")
    .replace(/^import [^;]+;$/gm, "")
    .replace(/^export /gm, "");

test("movie progress with null season/episode hits CW enrichment cache, migrates legacy :0:0 keys, and preserves series specials", async () => {
  const localStorage = installLocalStorage();
  try {
    const { normalizeContinueWatchingItem, continueWatchingEnrichmentCacheKey } =
      await import("./homeScreenHelpers-09-normalize-continue-watching-item.js");
    const { saveContinueWatchingEnrichments, getCachedContinueWatchingEnrichment } =
      await import("./homeScreenHelpers-10-get-cached-continue-watching-enrichment.js");

    const rawMovie = {
      contentId: "tt28535715",
      contentType: "movie",
      season: null,
      episode: null,
      title: "Whalefall",
      poster: "https://img/whalefall-poster.jpg",
      backdrop: "https://img/whalefall-bg.jpg"
    };

    const normalizedMovie = normalizeContinueWatchingItem(rawMovie);
    assert.equal(normalizedMovie.season, null, "movie season must remain null, not 0");
    assert.equal(normalizedMovie.episode, null, "movie episode must remain null, not 0");
    assert.equal(continueWatchingEnrichmentCacheKey(normalizedMovie), "movie:tt28535715::");
    assert.equal(continueWatchingEnrichmentCacheKey(rawMovie), "movie:tt28535715::");

    // Series specials (season 0) must still preserve 0.
    const special = normalizeContinueWatchingItem({
      contentId: "tt12345",
      contentType: "series",
      season: 0,
      episode: 1,
      title: "Special Show",
      poster: "https://img/special.jpg"
    });
    assert.equal(special.season, 0);
    assert.equal(special.episode, 1);
    assert.equal(continueWatchingEnrichmentCacheKey(special), "series:tt12345:0:1");

    // Pre-seed legacy :0:0 cache entry (as written by older builds).
    localStorage.storage.set(
      CACHE_KEY,
      JSON.stringify({
        "movie:tt28535715:0:0": {
          cachedAt: Date.now(),
          title: "Whalefall (Legacy)",
          poster: "https://img/whalefall-legacy.jpg",
          continueWatchingMetaResolved: true
        }
      })
    );
    assert.equal(
      getCachedContinueWatchingEnrichment(rawMovie)?.title,
      "Whalefall (Legacy)",
      "legacy :0:0 cache entries must still hit on read"
    );

    // Re-saving migrates to canonical :: key and removes legacy :0:0 duplicate.
    saveContinueWatchingEnrichments([rawMovie]);
    const cacheAfterSave = JSON.parse(localStorage.storage.get(CACHE_KEY));
    assert.ok(cacheAfterSave["movie:tt28535715::"], "canonical :: key must be written");
    assert.equal(
      Object.prototype.hasOwnProperty.call(cacheAfterSave, "movie:tt28535715:0:0"),
      false,
      "legacy :0:0 key must be removed on migration"
    );
    assert.equal(getCachedContinueWatchingEnrichment(rawMovie)?.title, "Whalefall");
  } finally {
    localStorage.restore();
  }
});

test("enrichContinueWatching bounds full-tier enrichment to 50 items and invokes onHeadReady before tail quiet wait", async () => {
  const enrichSource = strip(
    await readFile(
      new URL("./homeScreenMethods-27-enrich-continue-watching.js", import.meta.url),
      "utf8"
    )
  );
  const fetched = [];
  let cameraScrolling = true;
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    Date,
    isHomeCameraScrolling: () => cameraScrolling,
    internals: {
      Router: {},
      mapWithConcurrency: async (items, _limit, worker) =>
        Promise.all(items.map((item) => worker(item))),
      TmdbService: {},
      TmdbMetadataService: {},
      TmdbSettingsStore: {},
      TMDB_API_KEY: "",
      CW_MAX_ENRICHMENT_CONCURRENCY: 4,
      CW_MAX_VISIBLE_ITEMS: 300,
      firstNonEmpty: (...values) => values.find((value) => value != null && value !== ""),
      prettyId: (value) => String(value || ""),
      resolveImdbRating: () => null,
      parseRuntimeMinutes: () => 0,
      isCollectionFolderItem: () => false,
      normalizeCollectionFolderItem: (item) => item,
      normalizeHomeRowItem: (_row, item) => item,
      withTimeout: async (promise) => promise,
      isSeriesTypeForContinueWatching: () => false,
      findEpisodeEntry: () => null,
      sortContinueWatchingItemsForDisplay: (items) => items,
      normalizeCatalogItem: (item) => item,
      isCloudContinueWatchingItem: () => false,
      needsContinueWatchingMetadataRefresh: () => true,
      applyCachedContinueWatchingEnrichment: (item) => item,
      saveContinueWatchingEnrichments: () => {}
    },
    resolveContinueWatchingSeriesContentId: (contentId) => contentId,
    resolveContinueWatchingEpisodeRating: async () => null,
    isServerContentId: () => false,
    dedupeContinueWatchingInProgress: (items) => items
  });
  context.globalThis = context;
  vm.runInContext(`${enrichSource}\nglobalThis.api = createHomeScreenMethods27();`, context);

  const items = Array.from({ length: 60 }, (_, index) => ({
    contentId: `tt${3000 + index}`,
    contentType: "movie",
    season: null,
    episode: null,
    title: `Movie ${index}`,
    poster: `https://img/${index}.jpg`
  }));

  const screen = Object.assign(Object.create(context.api), {
    layoutPrefs: { continueWatchingSortMode: "default" },
    isPerformanceConstrained: () => false,
    lastHomeInputAt: Date.now(),
    async fetchMetaForContinueWatching(_type, contentId) {
      fetched.push(contentId);
      return {
        id: contentId,
        type: "movie",
        name: `Meta ${contentId}`,
        poster: "https://img/p.jpg"
      };
    },
    async enrichContinueWatchingMetaWithTmdb(meta) {
      return meta;
    },
    async buildNextUpItems() {
      return [];
    }
  });

  const headPublishes = [];
  const runPromise = screen.enrichContinueWatching(items, {
    allProgress: [],
    watchedItems: [],
    nextUpProgressCandidates: [],
    backgroundQuietMs: 60,
    backgroundPollMs: 15,
    onHeadReady: (partial) => headPublishes.push(partial)
  });

  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(headPublishes.length, 1, "onHeadReady must fire as soon as head 12 finish");
  assert.equal(headPublishes[0].length, 60);
  assert.equal(headPublishes[0][0].title, "Meta tt3000");
  assert.equal(fetched.length, 12, "tail must still be paused while camera is scrolling");

  cameraScrolling = false;
  screen.lastHomeInputAt = Date.now() - 100;
  const finalResult = await runPromise;
  assert.equal(finalResult.length, 60);
  assert.equal(fetched.length, 50, "full-tier progressive enrichment must cap at 50 items");
});

test("startHomeContinueWatchingLoad publishes newly started movie via onHeadReady even if user leaves Home before tail finishes", async () => {
  const loadSource = strip(
    await readFile(new URL("./homeContinueWatchingLoad.js", import.meta.url), "utf8")
  );
  const { continueWatchingCardsAwaitingNextUp, mergeOlderNextUpItems, selectOlderNextUpItems } =
    await import("./continueWatchingStability.js");

  let currentRoute = "home";
  const persistedSnapshots = [];
  let renderCalls = 0;

  const context = vm.createContext({
    continueWatchingCardsAwaitingNextUp,
    mergeOlderNextUpItems,
    selectOlderNextUpItems,
    stabilizeImmediateContinueWatchingItems: ({ rawItems }) => rawItems,
    selectContinueWatchingDisplayItems: (items) => items,
    splitNextUpCandidates: (items) => ({ recent: items, older: [] }),
    startHomeOlderNextUpPass: () => null,
    TraktSettingsStore: { get: () => ({ continueWatchingDaysCap: 0 }) },
    internals: {
      Router: { getCurrent: () => currentRoute },
      watchProgressRepository: {
        getContinueWatchingSourceKey: () => "1:nuvio_sync",
        getContinueWatchingRemoteProgressState: () => ({ sourceKey: "1:nuvio_sync", loaded: true }),
        isHiddenForContinueWatching: () => false
      },
      watchedItemsRepository: { getAll: async () => [] },
      StartupSyncService: {
        isCurrentProfilePullPending: () => false,
        getCurrentProfilePullPromise: () => null
      },
      WatchProgressSource: { NUVIO_SYNC: "nuvio_sync" },
      buildWatchedTitleIdSet: () => new Set(),
      shouldApplyLateContinueWatchingFocus: () => false,
      shouldProtectContinueWatchingDisplay: () => false,
      CW_MAX_VISIBLE_ITEMS: 300,
      buildVisibleContinueWatchingItems: (items) => items,
      buildContinueWatchingSignature: (items) =>
        (items || []).map((i) => `${i.contentId}:${i.positionMs || 0}`).join("|"),
      buildHeroIdentity: () => "",
      sortContinueWatchingItemsForDisplay: (items) => items,
      ContinueWatchingPreferences: { getDismissedNextUpKeys: () => [] }
    }
  });
  context.globalThis = context;
  vm.runInContext(`${loadSource}\nglobalThis.startLoad = startHomeContinueWatchingLoad;`, context);

  const staleMovie = {
    contentId: "tt35866986",
    contentType: "movie",
    title: "How to Rob a Bank",
    positionMs: 4270000
  };
  const newMovie = {
    contentId: "tt28535715",
    contentType: "movie",
    title: "Whalefall",
    positionMs: 3880723
  };

  let releaseTail;
  const tailBlocked = new Promise((resolve) => {
    releaseTail = resolve;
  });

  const screen = {
    homeLoadToken: 1,
    homeContinueWatchingLoadGeneration: 0,
    homeContinueWatchingSyncRefreshGeneration: 1,
    continueWatchingDisplay: [staleMovie],
    continueWatchingInitialResolved: true,
    hasLoadedOnce: true,
    layoutMode: "modern",
    layoutPrefs: { continueWatchingEnabled: true, continueWatchingSortMode: "default" },
    selectNextUpProgressCandidates: () => [],
    refreshWatchedTitleState: async () => {},
    releaseInitialHomeLoading: () => {},
    maybeStartPendingHomeBackgroundRefresh: () => {},
    persistContinueWatchingSnapshot() {
      persistedSnapshots.push(this.continueWatchingDisplay.map((i) => i.contentId));
    },
    requestBackgroundRender() {
      renderCalls += 1;
    },
    async enrichContinueWatching(items, options) {
      options.onHeadReady(items);
      await tailBlocked;
      return items;
    }
  };

  const loadPromise = context.startLoad.call(screen, {
    token: 1,
    refreshGeneration: 1,
    watchedItemsPromise: Promise.resolve([]),
    progressAllPromise: Promise.resolve([newMovie, staleMovie]),
    recentProgressPromise: Promise.resolve([newMovie, staleMovie]),
    progressErrors: { all: null, recent: null },
    continueWatchingSourceKey: "1:nuvio_sync",
    continueWatchingSource: "nuvio_sync",
    startupSyncPendingAtLoad: false,
    startupSyncPullPromiseAtLoad: null,
    nextUpSeedOptions: { applyDaysCap: false },
    prefs: { showUnairedNextUp: false, nextUpFromFurthestEpisode: true },
    background: true,
    preserveHomeReturnState: true,
    suppressContinueWatchingLoading: true,
    hasExistingContinueWatchingDisplay: true
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  // User navigates away before tail enrichment finishes.
  currentRoute = "detail";
  releaseTail();
  await loadPromise;

  assert.equal(screen.continueWatchingDisplay[0].contentId, "tt28535715");
  assert.deepEqual(persistedSnapshots[0], ["tt28535715", "tt35866986"]);
  assert.ok(renderCalls >= 1, "UI must repaint when head items publish");
});
