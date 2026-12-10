import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import vm from "node:vm";

const originalLocalStorage = globalThis.localStorage;
const storage = new Map();

function resetMemoryStorage() {
  storage.clear();
  globalThis.localStorage = {
    get length() {
      return storage.size;
    },
    key: (index) => Array.from(storage.keys())[index] ?? null,
    getItem: (key) => (storage.has(String(key)) ? storage.get(String(key)) : null),
    setItem: (key, value) => storage.set(String(key), String(value)),
    removeItem: (key) => storage.delete(String(key)),
    clear: () => storage.clear()
  };
}

resetMemoryStorage();

const { AuthManager } = await import("../../../core/auth/authManager.js");
const { AuthState } = await import("../../../core/auth/authState.js");
const { SupabaseApi } = await import("../../../data/remote/supabase/supabaseApi.js");
const { TraktSettingsStore, WatchProgressSource } =
  await import("../../../data/local/traktSettingsStore.js");
const { watchProgressRepository } =
  await import("../../../data/repository/watchProgressRepository.js");
const { WatchProgressSyncService } =
  await import("../../../core/profile/watchProgressSyncService.js");
const { watchedItemsShareIdentity } = await import("../../../data/repository/watchedIdentity.js");

const originalRpc = SupabaseApi.rpc;
const originalGetAll = watchProgressRepository.getAll;

beforeEach(() => {
  resetMemoryStorage();
  AuthManager.setState(AuthState.AUTHENTICATED);
  TraktSettingsStore.setWatchProgressSource(WatchProgressSource.NUVIO_SYNC);
  SupabaseApi.rpc = originalRpc;
  watchProgressRepository.getAll = originalGetAll;
});

after(() => {
  SupabaseApi.rpc = originalRpc;
  watchProgressRepository.getAll = originalGetAll;
  globalThis.localStorage = originalLocalStorage;
});

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

test("WatchProgressSyncService.push syncs synthetic 100/100 completed markers while filtering short unfinished playback", async () => {
  const pushedPayloads = [];
  SupabaseApi.rpc = async (fn, body) => {
    if (fn === "sync_push_watch_progress") {
      pushedPayloads.push(body);
      return true;
    }
    return [];
  };
  watchProgressRepository.getAll = async () => [
    {
      contentId: "tt28535715",
      contentType: "movie",
      positionMs: 100,
      durationMs: 100,
      updatedAt: 1796897000000
    },
    {
      contentId: "tt99999999",
      contentType: "movie",
      positionMs: 5000,
      durationMs: 30000,
      updatedAt: 1796897000000
    }
  ];

  const pushed = await WatchProgressSyncService.push("1");
  assert.equal(pushed, true);
  assert.equal(pushedPayloads.length, 1);
  const pushedIds = pushedPayloads[0].p_entries.map((row) => row.content_id);
  assert.deepEqual(pushedIds, ["tt28535715"]);
});

test("isContinueWatchingItemWatched compares season and episode so prior watched episodes do not match next episode", async () => {
  const src06 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-06-get-hero-source-from-focus-state.js", import.meta.url),
      "utf8"
    )
  );
  const ctx = vm.createContext({
    resolveContinueWatchingHeroForFocusedCard: () => null,
    internals: {
      watchedItemsShareIdentity
    }
  });
  ctx.globalThis = ctx;
  vm.runInContext(`${src06}\nglobalThis.api = createHomeScreenMethods06();`, ctx);

  const screen = Object.assign(Object.create(ctx.api), {
    watchedItems: [
      { contentId: "tt0773262", contentType: "series", season: 7, episode: 3 },
      { contentId: "tt28535715", contentType: "movie", season: null, episode: null }
    ]
  });

  assert.equal(
    screen.isContinueWatchingItemWatched({
      contentId: "tt0773262",
      type: "series",
      season: 7,
      episode: 3
    }),
    true
  );
  assert.equal(
    screen.isContinueWatchingItemWatched({
      contentId: "tt0773262",
      type: "series",
      season: 7,
      episode: 4
    }),
    false
  );
  assert.equal(
    screen.isContinueWatchingItemWatched({ contentId: "tt28535715", type: "movie" }),
    true
  );
});

test("activateContinueWatchingMenuOption still saves completed 100/100 progress when item was already watched (rewatch)", async () => {
  const src09 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-09-toggle-continue-watching-watched.js", import.meta.url),
      "utf8"
    )
  );
  const saved = [];
  const ctx = vm.createContext({
    console,
    Date,
    internals: {
      Router: { getCurrentScreen: () => screen },
      watchProgressRepository: {
        saveProgress: async (payload) => {
          saved.push(payload);
          return true;
        },
        removeProgress: async () => true
      },
      CloudLibraryPlaybackProgressStore: { removeForContinueWatching: () => {} },
      watchedItemsRepository: {
        mark: async () => true,
        unmark: async () => true,
        isWatched: async () => true,
        getAll: async () => []
      },
      watchedItemsShareIdentity,
      watchedSeriesReconciliationService: {
        markSeriesWatched: async () => true,
        unmarkSeriesWatched: async () => true
      },
      savedLibraryRepository: { toggle: async () => true },
      ContinueWatchingPreferences: { addDismissedNextUpKey: () => {} },
      buildWatchedTitleIdSet: () => new Set(),
      isTitleItemWatched: () => false,
      isSeriesTypeForContinueWatching: () => false,
      normalizeContinueWatchingItem: (item) => item,
      isCloudContinueWatchingItem: () => false
    }
  });
  ctx.globalThis = ctx;
  vm.runInContext(`${src09}\nglobalThis.api = createHomeScreenMethods09();`, ctx);

  const item = { contentId: "tt28535715", type: "movie", title: "Whalefall" };
  const screen = Object.assign(Object.create(ctx.api), {
    homeLoadToken: 1,
    container: {},
    continueWatchingDisplay: [item],
    continueWatchingMenu: {
      contentId: "tt28535715",
      index: 0,
      rowKey: "continue_watching",
      optionIndex: 0,
      item
    },
    isContinueWatchingItemWatched: () => true,
    getContinueWatchingMenuItem: () => item,
    getContinueWatchingMenuOptions: () => [{ action: "markWatched", label: "Mark as watched" }],
    destroyHomeHoldDialog() {},
    unlockHomeHoldFocus() {},
    pruneContinueWatchingItem() {
      this.continueWatchingDisplay = [];
    },
    render() {}
  });

  assert.equal(await screen.activateContinueWatchingMenuOption(), true);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].contentId, "tt28535715");
  assert.equal(saved[0].positionMs, 100);
  assert.equal(saved[0].durationMs, 100);
});

test("scheduleReturnFocusRestore accepts explicit focusState after clearStoredReturnFocusState", async () => {
  const src01 = stripModule(
    await readFile(
      new URL("./homeScreenMethods-01-get-route-state-key.js", import.meta.url),
      "utf8"
    )
  );
  const rafs = [];
  const applied = [];
  const ctx = vm.createContext({
    requestAnimationFrame: (fn) => {
      rafs.push(fn);
      return rafs.length;
    },
    setTimeout: () => 1,
    getHomeTrackScrollLeft: () => 0,
    internals: {
      Router: { getCurrent: () => "home" },
      HOME_RETURN_FOCUS_STATE_KEY: "nuvioHomeReturnFocusState",
      findHomeFocusIdentityMatch: () => null,
      getHomeFocusIdentity: () => null
    }
  });
  ctx.globalThis = ctx;
  vm.runInContext(`${src01}\nglobalThis.api = createHomeScreenMethods01();`, ctx);

  const screen = Object.assign(Object.create(ctx.api), {
    pendingBackFocusState: null,
    isRestoringFocusFromBack: false,
    hasUserInteractedSinceHomePaint: false,
    applyReturnFocusStateNow(state) {
      applied.push(state);
      return true;
    }
  });

  const explicit = {
    layoutMode: "modern",
    rowKey: "row-3",
    itemIndex: 8,
    trackStates: { "row-3": 1400 }
  };
  screen.scheduleReturnFocusRestore(explicit);
  assert.equal(rafs.length, 1);
  rafs[0]();
  assert.equal(applied.length, 1);
  assert.equal(applied[0].itemIndex, 8);
});
