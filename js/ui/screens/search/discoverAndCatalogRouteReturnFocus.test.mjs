import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

const [
  discover01Source,
  discover02Source,
  discover03Source,
  discover04Source,
  discover05Source,
  catalog01Source,
  catalog02Source,
  folder01Source,
  folder02Source,
  folder03Source
] = await Promise.all(
  [
    "./discoverScreenMethods-01-clear-closing-picker.js",
    "./discoverScreenMethods-02-reload-items.js",
    "./discoverScreenMethods-03-open-picker-menu.js",
    "./discoverScreenMethods-04-restore-focused-card.js",
    "./discoverScreenMethods-05-restore-content-focus.js",
    "../catalog/catalogSeeAllScreenMethods-01-get-route-state-key.js",
    "../catalog/catalogSeeAllScreenMethods-02-handle-grid-dpad.js",
    "../collection/folderDetailScreenMethods-01-get-route-state-key.js",
    "../collection/folderDetailScreenMethods-02-load-tab.js",
    "../collection/folderDetailScreenMethods-03-render.js"
  ].map(async (relPath) => stripModule(await readFile(new URL(relPath, import.meta.url), "utf8")))
);

function loadFactories(sources, factoryNames, internals, globals = {}) {
  class MockHTMLElement {}
  const sandbox = {
    internals,
    console,
    Date,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Math,
    Set,
    Map,
    WeakMap,
    Promise,
    HTMLElement: MockHTMLElement,
    setTimeout,
    clearTimeout,
    ...globals
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const combined = [
    ...sources,
    ...factoryNames.map((name) => `globalThis.__factories.${name} = ${name};`)
  ].join("\n");
  sandbox.__factories = {};
  vm.runInContext(combined, sandbox);
  return { factories: sandbox.__factories, HTMLElement: MockHTMLElement };
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) {
        set.add(name);
      } else {
        set.delete(name);
      }
      return Boolean(force);
    }
  };
}

function makeCardNode(item, index) {
  return {
    dataset: {
      action: "openDetail",
      itemId: String(item.id),
      itemType: String(item.type || "movie"),
      itemTitle: String(item.name || "Untitled"),
      posterSrc: "",
      backdropSrc: "",
      addonBaseUrl: "",
      addonId: "",
      addonName: "",
      catalogType: String(item.type || "movie"),
      focusKey: `item:${item.id}`,
      itemIndex: String(index),
      navRow: String(Math.floor(index / 5)),
      navCol: String(index % 5)
    },
    classList: makeClassList(["seeall-card", "focusable"]),
    addEventListener() {},
    focus() {}
  };
}

test("DiscoverScreen captures route state, restores focus/scroll on Back, expands window for deep items, and records landscapePostersEnabled", () => {
  const navigations = [];
  const scrollIntoViewCalls = [];
  const setScrollCalls = [];
  let currentContainer = null;

  const { factories } = loadFactories(
    [discover01Source, discover02Source, discover03Source, discover04Source, discover05Source],
    [
      "createDiscoverScreenMethods01",
      "createDiscoverScreenMethods02",
      "createDiscoverScreenMethods03",
      "createDiscoverScreenMethods04",
      "createDiscoverScreenMethods05"
    ],
    {
      Router: {
        getCurrent: () => "discover",
        navigate: (route, params) => navigations.push({ route, params })
      },
      ScreenUtils: {
        show() {},
        shouldSkipRouteEnter: () => true,
        routeEnterClass: () => "",
        indexFocusables() {}
      },
      addonRepository: { getInstalledAddons: async () => [] },
      watchedItemsRepository: { getAll: async () => [] },
      watchedTitleStateRepository: {
        getTitleWatchedItems: async (_items, { baseWatchedItems = [] } = {}) => baseWatchedItems
      },
      LayoutPreferences: {
        get: () => ({
          discoverLocation: "in_search",
          modernSidebar: false,
          modernLandscapePostersEnabled: true,
          posterLabelsEnabled: true
        })
      },
      MODERN_HOME_CONSTANTS: {},
      renderContentFilterPicker: () => "",
      PosterOptionsDialogController: class {},
      posterItemFromNode: () => null,
      buildWatchedTitleIdSet: () => new Set(),
      isTitleItemWatched: () => false,
      renderTitleWatchedBadge: () => "",
      activateLegacySidebarAction() {},
      bindRootSidebarEvents() {},
      focusWithoutAutoScroll(node) {
        node?.focus?.();
      },
      getRootSidebarNodes: () => [],
      getRootSidebarSelectedNode: () => null,
      getSidebarProfileState: async () => null,
      isRootSidebarNode: () => false,
      isSelectedSidebarAction: () => false,
      renderRootSidebar: () => "",
      setModernSidebarExpanded() {},
      setModernSidebarPillIconOnly() {},
      setLegacySidebarExpanded() {},
      renderLoadingIndicator: () => "",
      catalogSkipStep: () => 100,
      catalogSupportsExtra: () => true,
      POSTER_HOLD_DELAY_MS: 650,
      PICKER_MENU_EXIT_MS: 160,
      DISCOVER_POSTER_PREFETCH_MARGIN_PX: 640,
      formatAddonTypeLabel: (v) => String(v || "Movie"),
      formatGenreLabel: (v) => String(v || "Default"),
      escapeHtml: (v) => String(v ?? ""),
      t: (_k, _p, fallback) => String(fallback || ""),
      groupNodesByOffsetTop: (nodes) => [nodes],
      extractReleaseYear: () => "2024",
      actionForPickerKind: () => "discoverFilterType",
      setContainerScrollTop(container, top, behavior) {
        setScrollCalls.push({ container, top, behavior });
        if (container) {
          container.scrollTop = Number(top || 0);
        }
        return Number(top || 0);
      },
      scrollNodeIntoContainerView(node, container, opts) {
        scrollIntoViewCalls.push({ node, container, opts });
        return container?.scrollTop || 0;
      }
    },
    {
      customPosterForItem: (item) => item,
      posterFallbackAttributes: () => "",
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {}
    }
  );

  const items = Array.from({ length: 65 }, (_, index) => ({
    id: `tt${1000 + index}`,
    type: "movie",
    name: `Movie ${index}`,
    poster: `https://img/${index}.jpg`
  }));
  const targetIndex = 55;
  const targetCard = makeCardNode(items[targetIndex], targetIndex);
  targetCard.classList.add("focused");
  const scroller = { scrollTop: 940 };

  const screen = {
    ...factories.createDiscoverScreenMethods01(),
    ...factories.createDiscoverScreenMethods02(),
    ...factories.createDiscoverScreenMethods03(),
    ...factories.createDiscoverScreenMethods04(),
    ...factories.createDiscoverScreenMethods05(),
    selectedType: "series",
    catalogs: [
      {
        key: "https://a::series::top",
        type: "series",
        catalogId: "top",
        catalogName: "Top",
        extra: []
      }
    ],
    selectedCatalogKey: "https://a::series::top",
    selectedGenre: "Action",
    items,
    renderedItemsLimit: 40,
    nextSkip: 100,
    hasMore: true,
    lastFocusedAction: "discoverFilterGenre",
    lastFocusedKey: null,
    lastFocusedDiscoverItemId: "",
    savedScrollTop: 0,
    rowFocusedIndexByRow: { 11: 0 },
    focusZone: "content",
    sidebarExpanded: false,
    sidebarFocusIndex: 0,
    pillIconOnly: false,
    captureLoadedDiscoverPosters: () => new Map(),
    restoreLoadedDiscoverPosters() {},
    bindCardEvents() {},
    bindShellEvents() {},
    bindPointerEvents() {},
    scheduleDiscoverPosterHydration() {},
    syncOpenPickerScroll() {}
  };

  currentContainer = {
    querySelector(selector) {
      if (selector === ".discover-main") return scroller;
      if (selector === ".seeall-card.focused" || selector === ".discover-card.focused")
        return targetCard;
      return null;
    },
    querySelectorAll: () => []
  };
  screen.container = currentContainer;

  assert.equal(screen.openDetailFromNode(targetCard), true);
  assert.equal(navigations.length, 1);
  assert.equal(screen.lastFocusedAction, "openDetail");
  assert.equal(screen.lastFocusedKey, "item:tt1055");
  assert.equal(screen.lastFocusedDiscoverItemId, "tt1055");
  assert.equal(screen.savedScrollTop, 940);

  const snapshot = screen.captureRouteState();
  assert.ok(
    snapshot && typeof snapshot === "object",
    "captureRouteState must return snapshot object"
  );
  assert.equal(snapshot.selectedType, "series");
  assert.equal(snapshot.selectedCatalogKey, "https://a::series::top");
  assert.equal(snapshot.selectedGenre, "Action");
  assert.equal(snapshot.lastFocusedAction, "openDetail");
  assert.equal(snapshot.lastFocusedKey, "item:tt1055");
  assert.equal(snapshot.lastFocusedDiscoverItemId, "tt1055");
  assert.equal(snapshot.savedScrollTop, 940);

  // Simulate returning Back with a fresh screen state and a deeper item beyond the 40-item window.
  snapshot.renderedItemsLimit = 40;
  const restoredScreen = Object.create(screen);
  restoredScreen.layoutPrefs = {
    discoverLocation: "in_search",
    modernSidebar: false,
    modernLandscapePostersEnabled: true,
    posterLabelsEnabled: true
  };
  restoredScreen.items = [];
  restoredScreen.renderedItemsLimit = 40;
  restoredScreen.lastFocusedKey = null;
  restoredScreen.lastFocusedDiscoverItemId = "";
  restoredScreen.savedScrollTop = 0;

  assert.equal(restoredScreen.hydrateFromRouteState(snapshot), true);
  assert.equal(
    restoredScreen.renderedItemsLimit,
    56,
    "renderedItemsLimit must expand to include restored focused index"
  );
  assert.equal(restoredScreen.lastFocusedAction, "openDetail");
  assert.equal(restoredScreen.lastFocusedKey, "item:tt1055");
  assert.equal(restoredScreen.savedScrollTop, 940);

  const renderedCards = items
    .slice(0, restoredScreen.renderedItemsLimit)
    .map((item, idx) => makeCardNode(item, idx));
  const restoredScroller = { scrollTop: 0 };
  const mountedGrid = { children: renderedCards };
  let capturedMarkup = "";
  restoredScreen.container = {
    set innerHTML(html) {
      capturedMarkup = html;
    },
    get innerHTML() {
      return capturedMarkup;
    },
    querySelector(selector) {
      if (selector === "#discoverGridMount") return mountedGrid;
      if (selector === "#discoverLoadingMount") return {};
      if (selector === ".discover-main") return restoredScroller;
      if (selector === `.seeall-card.focusable[data-focus-key="item:tt1055"]`)
        return renderedCards[targetIndex];
      return null;
    },
    querySelectorAll(selector) {
      if (selector === ".discover-grid .seeall-card.focusable") return renderedCards;
      if (selector === ".focusable.focused")
        return renderedCards.filter((n) => n.classList.contains("focused"));
      return [];
    }
  };

  restoredScreen.render();

  assert.equal(restoredScreen._discoverRenderedGridState?.landscapePostersEnabled, true);
  assert.equal(renderedCards[targetIndex].classList.contains("focused"), true);
  assert.equal(restoredScroller.scrollTop, 940);
  assert.equal(scrollIntoViewCalls.at(-1)?.opts?.behavior, "auto");
  assert.equal(setScrollCalls.at(-1)?.top, 940);
});

test("CatalogSeeAllScreen captures focus and scroll on detail navigation and restores deep items beyond 48-card window", () => {
  const navigations = [];
  const scrollIntoViewCalls = [];

  const { factories } = loadFactories(
    [catalog01Source, catalog02Source],
    ["createCatalogSeeAllScreenMethods01", "createCatalogSeeAllScreenMethods02"],
    {
      Router: {
        getCurrent: () => "catalogSeeAll",
        navigate: (route, params) => navigations.push({ route, params })
      },
      ScreenUtils: {
        show() {},
        shouldSkipRouteEnter: () => true,
        indexFocusables() {},
        setInitialFocus() {}
      },
      catalogRepository: { getCatalog: async () => ({ status: "error" }) },
      watchedItemsRepository: { getAll: async () => [] },
      watchedTitleStateRepository: {
        getTitleWatchedItems: async (_items, { baseWatchedItems = [] } = {}) => baseWatchedItems
      },
      LayoutPreferences: { get: () => ({ posterLabelsEnabled: true }) },
      filterReleasedItems: (items) => items,
      mergeCatalogPage: (items) => ({ items, addedCount: 0, nextSkip: 0, hasMore: false }),
      focusWithoutAutoScroll(node) {
        node?.focus?.();
      },
      posterItemFromNode: () => null,
      PosterOptionsDialogController: class {},
      buildWatchedTitleIdSet: () => new Set(),
      isTitleItemWatched: () => false,
      renderTitleWatchedBadge: () => "",
      renderLoadingIndicator: () => "",
      POSTER_HOLD_DELAY_MS: 650,
      escapeHtml: (v) => String(v ?? ""),
      escapeSelectorValue: (v) => String(v ?? "").replace(/["\\]/g, "\\$&"),
      t: (_k, _p, fallback) => String(fallback || ""),
      extractReleaseYear: () => "2024",
      groupNodesByOffsetTop: (nodes) => [nodes],
      setContainerScrollTop(container, top) {
        if (container) {
          container.scrollTop = Number(top || 0);
        }
        return Number(top || 0);
      },
      scrollNodeIntoContainerView(node, container, opts) {
        scrollIntoViewCalls.push({ node, container, opts });
        return container?.scrollTop || 0;
      }
    }
  );

  const items = Array.from({ length: 80 }, (_, index) => ({
    id: `tt2000${index}`,
    type: "movie",
    name: `Catalog Item ${index}`,
    poster: `https://img/${index}.jpg`
  }));
  const targetIndex = 60;
  const targetCard = makeCardNode(items[targetIndex], targetIndex);
  const shell = { scrollTop: 1420 };

  const screen = {
    ...factories.createCatalogSeeAllScreenMethods01(),
    ...factories.createCatalogSeeAllScreenMethods02(),
    params: {
      addonBaseUrl: "https://addon",
      catalogId: "popular",
      type: "movie",
      supportsSkip: true
    },
    items,
    renderedItemsLimit: 48,
    nextSkip: 100,
    hasMore: true,
    lastFocusedKey: "item:tt20000",
    savedScrollTop: 0,
    container: {
      querySelector(selector) {
        if (selector === ".seeall-shell") return shell;
        if (selector === ".seeall-card.focused") return targetCard;
        return null;
      },
      querySelectorAll: () => []
    }
  };

  assert.equal(screen.openDetailFromNode(targetCard), true);
  assert.equal(navigations.length, 1);
  assert.equal(screen.savedScrollTop, 1420);
  assert.equal(screen.lastFocusedKey, "item:tt200060");

  const snapshot = screen.captureRouteState();
  snapshot.renderedItemsLimit = 48;

  const restored = Object.create(screen);
  restored.items = [];
  restored.renderedItemsLimit = 48;
  restored.lastFocusedKey = null;
  restored.savedScrollTop = 0;

  assert.equal(restored.hydrateFromRouteState(snapshot, screen.params), true);
  assert.equal(restored.renderedItemsLimit, 61, "renderedItemsLimit must include focused index 60");
  assert.equal(restored.savedScrollTop, 1420);
  assert.equal(restored.lastFocusedKey, "item:tt200060");

  const renderedCards = items
    .slice(0, restored.renderedItemsLimit)
    .map((item, idx) => makeCardNode(item, idx));
  const restoredShell = { scrollTop: 0 };
  restored.container = {
    querySelector(selector) {
      if (selector === ".seeall-shell") return restoredShell;
      if (selector === `.seeall-card[data-focus-key="item:tt200060"]`)
        return renderedCards[targetIndex];
      return null;
    },
    querySelectorAll: () => []
  };

  restored.restoreFocusedCard({ scrollMode: "center" });

  assert.equal(restoredShell.scrollTop, 1420);
  assert.equal(renderedCards[targetIndex].classList.contains("focused"), true);
  assert.equal(scrollIntoViewCalls.at(-1)?.opts?.behavior, "auto");
});

test("FolderDetailScreen follow-layout passes restored focus state to renderModernHomeLayout and prioritizes restoreModernFocusState on Back", async () => {
  const renderPayloads = [];
  const restoreModernCalls = [];
  const setFocusedCalls = [];
  const ensureVerticalCalls = [];
  let currentScreenQuery = null;

  const { factories } = loadFactories(
    [folder01Source, folder02Source, folder03Source],
    [
      "createFolderDetailScreenMethods01",
      "createFolderDetailScreenMethods02",
      "createFolderDetailScreenMethods03"
    ],
    {
      Router: { getCurrent: () => "folderDetail" },
      ScreenUtils: {
        show() {},
        routeEnterClass: () => "",
        indexFocusables() {},
        setInitialFocus() {}
      },
      addonRepository: { getInstalledAddons: async () => [] },
      watchedItemsRepository: { getAll: async () => [] },
      watchedTitleStateRepository: {
        getTitleWatchedItems: async (_items, { baseWatchedItems = [] } = {}) => baseWatchedItems
      },
      CollectionsStore: {
        get: () => [
          {
            id: "c1",
            title: "Col",
            viewMode: "FOLLOW_LAYOUT",
            showAllTab: false,
            folders: [
              {
                id: "f1",
                title: "Folder",
                sources: [{ provider: "addon", addonId: "a1", type: "movie", catalogId: "cat1" }]
              }
            ]
          }
        ]
      },
      LayoutPreferences: { get: () => ({ homeLayout: "modern" }) },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime: false }),
      HomeScreen: {
        ensureDelegatedEventsBound() {},
        flushDeferredNativeFocus() {},
        captureCurrentContentFocusState: () => null,
        getRowItemLimit: () => 15,
        cancelModernCameraFollow() {},
        teardownModernTrackScrollPagination() {},
        cancelFocusedPosterFlow() {},
        buildNavigationModel() {},
        bindHomeViewportEvents() {},
        applyCachedModernPortraitPosterMetrics() {},
        applyCachedModernLandscapePosterMetrics() {},
        scheduleHomeLazyImageHydration() {},
        applyHeroToDom() {},
        ensureHomeTruncationObservers() {},
        scheduleHomeTruncationUpdate() {},
        getInitialFocusSelector: () => ".focusable",
        restoreModernFocusState(state) {
          restoreModernCalls.push(state);
          return this.__modernRestoreResult !== false;
        },
        setFocusedNode(node) {
          setFocusedCalls.push(node);
        },
        rememberMainRowFocus() {},
        ensureTrackHorizontalVisibility() {},
        ensureMainVerticalVisibility(node) {
          ensureVerticalCalls.push(node);
        },
        scheduleModernHeroUpdate() {},
        scheduleFocusedPosterFlow() {}
      },
      buildModernHomeSizingStyle: () => "",
      buildModernHeroPresentation: () => ({}),
      createPosterCardMarkup: () => "",
      createSeeAllCardMarkup: () => "",
      formatCatalogRowTitle: () => "Row",
      renderContinueWatchingSection: () => "",
      renderModernHomeLayout(options) {
        renderPayloads.push(options);
        return {
          markup: "<div></div>",
          domMarkup: "<div></div>",
          rowMarkups: new Map(),
          catalogSeeAllMap: new Map()
        };
      },
      isTitleItemWatched: () => false,
      renderTitleWatchedBadge: () => "",
      buildWatchedTitleIdSet: () => new Set(),
      renderLoadingIndicator: () => "",
      escapeHtml: (v) => String(v ?? ""),
      escapeAttribute: (v) => String(v ?? ""),
      escapeFolderHtml: (v) => String(v ?? ""),
      folderPosterLoadingMode: () => "lazy",
      buildHeroDisplay: () => null,
      buildFolderHeroSeed: (f) => ({ id: f?.id || "seed", name: f?.title || "Folder" }),
      buildFallbackStreamingSources: () => [],
      roundRobinMerge: (lists) => lists.flat(),
      buildAddonTabLabel: () => "Cat",
      buildTmdbTabLabel: () => "TMDB",
      buildTraktTabLabel: () => "Trakt",
      buildFolderSourceKey: (_s, i) => `source_${i}`,
      normalizeCollectionFolderItem: (f) => ({
        id: `folder:${f.id}`,
        type: "collection",
        name: f.title
      }),
      normalizeItem: (x) => x,
      sourceType: () => "movie",
      buildFolderSourceRows: (tabs) =>
        tabs.map((tab) => ({
          homeCatalogKey: tab.key,
          result: { data: { items: tab.items || [] } }
        })),
      FOLDER_SOURCE_RENDER_BATCH_MS: 10,
      I18n: { t: (_k, _p, opts) => opts?.fallback || "" },
      groupNodesByOffsetTop: (nodes) => [nodes],
      fetchSourceItems: async () => ({ items: [], hasMore: false })
    },
    {
      hasMountedHomeDom: () => false,
      updateHomeDom: () => false,
      shouldDeferHomeRowImages: () => false,
      MODERN_HOME_CONSTANTS: {},
      document: {
        getElementById: () => currentScreenQuery
      }
    }
  );

  currentScreenQuery = {
    innerHTML: "",
    querySelector: () => null,
    querySelectorAll: () => []
  };

  const screen = {
    ...factories.createFolderDetailScreenMethods01(),
    ...factories.createFolderDetailScreenMethods02(),
    ...factories.createFolderDetailScreenMethods03(),
    setupModernTrackScrollPagination() {},
    __modernRestoreResult: true
  };

  const followFocusState = {
    layoutMode: "modern",
    mainScrollTop: 520,
    rowKey: "source_0",
    itemIndex: 22,
    itemIdentity: "movie:tt999",
    focusKind: "item",
    trackStates: { source_0: 680 }
  };

  await screen.mount(
    { collectionId: "c1", folderId: "f1" },
    {
      isBackNavigation: true,
      previousRoute: "detail",
      restoredState: {
        params: { collectionId: "c1", folderId: "f1" },
        selectedTabIndex: 0,
        lastFocusedKey: "row:0:item:tt999",
        focusedItemId: "tt999",
        focusedItemType: "movie",
        focusedRowKey: "source_0",
        savedScrollTop: 520,
        trackScrollStates: { source_0: 680 },
        tabs: [
          {
            key: "source_0",
            items: [{ id: "tt999", type: "movie", name: "Target" }],
            hasMore: false,
            page: 1
          }
        ],
        heroItem: { id: "tt999", type: "movie", name: "Target" },
        followLayoutFocusState: followFocusState
      }
    }
  );
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  assert.equal(renderPayloads.length, 1);
  assert.equal(renderPayloads[0].focusedRowKey, "source_0");
  assert.equal(renderPayloads[0].focusedItemIndex, 22);
  assert.equal(restoreModernCalls.length, 1);
  assert.deepEqual(restoreModernCalls[0], followFocusState);
  assert.equal(screen.restoredFollowLayoutFocusState, null);
  assert.equal(screen.restoredFocusedItem, null);
  assert.equal(screen.isRestoringFocusFromBack, false);

  // Fallback path when restoreModernFocusState returns false: must focus identityTarget and keep vertical visibility.
  const fallbackNode = { dataset: { itemId: "tt999", itemType: "movie" } };
  screen.__modernRestoreResult = false;
  screen.restoredFollowLayoutFocusState = followFocusState;
  screen.restoredFocusedItem = { itemId: "tt999", itemType: "movie", rowKey: "source_0" };
  screen.isRestoringFocusFromBack = true;
  screen.findRestoredFocusedItem = () => fallbackNode;
  screen.restoreFocus();

  assert.equal(setFocusedCalls.at(-1), fallbackNode);
  assert.equal(ensureVerticalCalls.at(-1), fallbackNode);
  assert.equal(screen.isRestoringFocusFromBack, false);
});
