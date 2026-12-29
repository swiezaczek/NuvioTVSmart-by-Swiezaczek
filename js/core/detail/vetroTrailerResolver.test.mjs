import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { PlayerSettingsStore } from "../../data/local/playerSettingsStore.js";
import {
  __resetVetroTrailerResolverForTests,
  attachTrailerVideoStream,
  destroyTrailerVideoStream,
  resetVetroTrailerResolverCircuitBreaker,
  resolveVetroDirectTrailer
} from "./vetroTrailerResolver.js";

function createMockElement(tagName = "div") {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: String(tagName).toUpperCase(),
    children: [],
    isConnected: true,
    parentElement: null,
    autoplay: true,
    crossOrigin: "",
    textTracks: [],
    ownerDocument: null,
    _src: "",
    get src() {
      return el._src;
    },
    set src(value) {
      el._src = String(value || "");
      attrs.set("src", el._src);
    },
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
      if (k === "src") {
        el._src = String(v);
      }
    },
    removeAttribute(k) {
      attrs.delete(String(k));
      if (k === "src") {
        el._src = "";
      }
    },
    hasAttribute(k) {
      return attrs.has(String(k));
    },
    getAttribute(k) {
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    appendChild(child) {
      child.parentElement = el;
      el.children.push(child);
      if (child.tagName === "TRACK") {
        const trackObj = { mode: "disabled", srclang: child.srclang, label: child.label };
        child.track = trackObj;
        el.textTracks.push(trackObj);
      }
      return child;
    },
    querySelectorAll(sel) {
      if (sel === "track") {
        return el.children.filter((c) => c.tagName === "TRACK");
      }
      return [];
    },
    remove() {
      if (el.parentElement) {
        el.parentElement.children = el.parentElement.children.filter((c) => c !== el);
        el.parentElement = null;
      }
    },
    pause() {
      el.pauseCalls = (el.pauseCalls || 0) + 1;
    },
    load() {
      el.loadCalls = (el.loadCalls || 0) + 1;
    },
    play() {
      el.playCalls = (el.playCalls || 0) + 1;
      return Promise.resolve();
    },
    canPlayType() {
      return "";
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) {
        listeners.set(name, []);
      }
      listeners.get(name).push(fn);
    },
    removeEventListener(name, fn) {
      const list = listeners.get(name);
      if (!list) {
        return;
      }
      listeners.set(
        name,
        list.filter((entry) => entry !== fn)
      );
    },
    dispatchEvent(name, payload = {}) {
      const list = [...(listeners.get(name) || [])];
      list.forEach((fn) => fn(payload));
    }
  };
  el.ownerDocument = {
    createElement: (tag) => createMockElement(tag)
  };
  return el;
}

function resetGlobals() {
  __resetVetroTrailerResolverForTests();
  delete globalThis.__NUVIO_ENV__;
  delete globalThis.__NUVIO_PLATFORM__;
  delete globalThis.tizen;
  delete globalThis.webapis;
  delete globalThis.localStorage;
  delete globalThis.dashjs;
  delete globalThis.Hls;
  delete globalThis.fetch;
}

test("resolveVetroDirectTrailer skips network when not on Tizen and no override is set", async () => {
  resetGlobals();
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, url: "http://127.0.0.1:8102/x.mp4" })
    };
  };

  const result = await resolveVetroDirectTrailer({ ytId: "dQw4w9WgXcQ" });
  assert.equal(result, null);
  assert.equal(fetchCalls, 0);
  resetGlobals();
});

test("resolveVetroDirectTrailer caches results and deduplicates concurrent in-flight lookups", async () => {
  resetGlobals();
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.__NUVIO_ENV__ = { TRAILER_API_URL: "http://127.0.0.1:8102/" };

  let fetchCalls = 0;
  let resolveFetch;
  globalThis.fetch = () => {
    fetchCalls += 1;
    return new Promise((resolve) => {
      resolveFetch = resolve;
    });
  };

  const p1 = resolveVetroDirectTrailer({
    ytId: "abc12345678",
    captionsLanguage: "pl",
    maxHeight: 1080
  });
  const p2 = resolveVetroDirectTrailer({
    ytId: "abc12345678",
    captionsLanguage: "pl",
    maxHeight: 1080
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fetchCalls, 1, "concurrent identical requests must deduplicate in-flight");

  resolveFetch({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      streamType: "dash",
      url: "http://127.0.0.1:8102/manifest.mpd",
      subtitles: [{ lang: "pl", label: "Polski", url: "http://127.0.0.1:8102/sub.vtt" }],
      expiresInMs: 60_000
    })
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.kind, "video");
  assert.equal(r1.streamType, "dash");
  assert.equal(r1.url, "http://127.0.0.1:8102/manifest.mpd");
  assert.equal(r1.subtitles.length, 1);
  assert.equal(r2.url, r1.url);
  assert.notEqual(
    r1,
    r2,
    "cached lookups must return distinct clones so caller mutations stay isolated"
  );

  const r3 = await resolveVetroDirectTrailer({
    ytId: "abc12345678",
    captionsLanguage: "pl",
    maxHeight: 1080
  });
  assert.equal(fetchCalls, 1, "subsequent lookup within TTL must hit cache");
  assert.equal(r3.url, "http://127.0.0.1:8102/manifest.mpd");
  resetGlobals();
});

test("resolveVetroDirectTrailer opens 60s circuit breaker after unreachable endpoint failure", async () => {
  resetGlobals();
  const storage = new Map([["nuvio.trailerResolverUrl", "http://127.0.0.1:8102/"]]);
  globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null };

  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("ECONNREFUSED");
  };

  const first = await resolveVetroDirectTrailer({ ytId: "fail1234567" });
  assert.equal(first, null);
  assert.equal(fetchCalls, 1);

  const second = await resolveVetroDirectTrailer({ ytId: "other123456" });
  assert.equal(second, null);
  assert.equal(fetchCalls, 1, "circuit breaker must short-circuit subsequent requests for 60s");
  resetGlobals();
});

test("attachTrailerVideoStream binds dash.js, subtitle tracks, fatal error callback, and WeakMap cleanup", async () => {
  resetGlobals();
  const dashCalls = [];
  const dashHandlers = {};
  const mockDashPlayer = {
    updateSettings: (cfg) => dashCalls.push(["updateSettings", cfg]),
    on: (ev, fn) => {
      dashHandlers[ev] = fn;
    },
    initialize: (el, url, autoplay) => dashCalls.push(["initialize", el, url, autoplay]),
    reset: () => dashCalls.push(["reset"])
  };
  globalThis.dashjs = {
    Debug: { LOG_LEVEL_NONE: 0 },
    MediaPlayer: Object.assign(() => ({ create: () => mockDashPlayer }), {
      events: { ERROR: "error", PLAYBACK_ERROR: "playbackError" }
    })
  };

  const video = createMockElement("video");
  let fatalCalls = 0;
  await attachTrailerVideoStream(
    video,
    {
      kind: "video",
      streamType: "dash",
      url: "http://127.0.0.1:8102/manifest.mpd",
      subtitles: [{ lang: "en", label: "English", url: "http://127.0.0.1:8102/en.vtt" }]
    },
    {
      captionsEnabled: true,
      onFatalError: () => {
        fatalCalls += 1;
      }
    }
  );

  assert.equal(video.crossOrigin, "anonymous");
  assert.equal(video.querySelectorAll("track").length, 1);
  assert.equal(video.textTracks[0].mode, "showing");
  assert.equal(
    dashCalls.find((c) => c[0] === "initialize")?.[2],
    "http://127.0.0.1:8102/manifest.mpd"
  );

  dashHandlers.error?.();
  video.dispatchEvent("error");
  assert.equal(fatalCalls, 1, "fatal error callback must fire at most once");

  destroyTrailerVideoStream(video);
  assert.ok(
    dashCalls.some((c) => c[0] === "reset"),
    "destroyTrailerVideoStream must reset dash.js player"
  );
  assert.equal(video.querySelectorAll("track").length, 0);
  assert.equal(video.hasAttribute("src"), false);
  resetGlobals();
});

test("attachTrailerVideoStream binds hls.js and cleans up on re-attach or destroy", async () => {
  resetGlobals();
  const hlsInstances = [];
  class MockHls {
    static Events = { ERROR: "hlsError", MANIFEST_PARSED: "hlsManifestParsed" };
    static isSupported() {
      return true;
    }
    constructor(cfg) {
      this.cfg = cfg;
      this.handlers = {};
      this.destroyed = false;
      this.loadedUrl = "";
      hlsInstances.push(this);
    }
    on(ev, fn) {
      this.handlers[ev] = fn;
    }
    loadSource(url) {
      this.loadedUrl = url;
    }
    attachMedia(el) {
      this.attachedVideo = el;
    }
    startLoad() {
      this.started = true;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  globalThis.Hls = MockHls;

  const video = createMockElement("video");
  let fatalCalls = 0;
  await attachTrailerVideoStream(
    video,
    {
      kind: "video",
      streamType: "hls",
      url: "http://127.0.0.1:8102/master.m3u8",
      subtitles: [{ lang: "en", label: "English", url: "http://127.0.0.1:8102/en.vtt" }]
    },
    {
      captionsEnabled: false,
      onFatalError: () => {
        fatalCalls += 1;
      }
    }
  );

  assert.equal(hlsInstances.length, 1);
  assert.equal(hlsInstances[0].loadedUrl, "http://127.0.0.1:8102/master.m3u8");
  assert.equal(video.textTracks[0].mode, "disabled");

  hlsInstances[0].handlers.hlsError({}, { fatal: false });
  assert.equal(fatalCalls, 0);
  hlsInstances[0].handlers.hlsError({}, { fatal: true });
  assert.equal(fatalCalls, 1);

  // Re-attaching MP4 must destroy the previous hls.js instance via WeakMap.
  await attachTrailerVideoStream(
    video,
    { kind: "video", streamType: "mp4", url: "http://127.0.0.1:8102/video.mp4" },
    { captionsEnabled: false }
  );
  assert.equal(hlsInstances[0].destroyed, true);
  assert.equal(video.src, "http://127.0.0.1:8102/video.mp4");

  destroyTrailerVideoStream(video);
  assert.equal(video.hasAttribute("src"), false);
  resetGlobals();
});

test("attachTrailerVideoStream invokes onFatalError once so callers can fall back to fallbackYoutube", async () => {
  resetGlobals();
  const video = createMockElement("video");
  const fallbackYoutube = {
    kind: "youtube",
    ytId: "dQw4w9WgXcQ",
    embedUrl: "https://proxy.example.test/?v=dQw4w9WgXcQ"
  };
  const source = {
    kind: "video",
    streamType: "mp4",
    url: "http://127.0.0.1:8102/broken.mp4",
    ytId: "dQw4w9WgXcQ",
    subtitles: [],
    fallbackYoutube
  };

  let activeSource = source;
  let fallbackUsed = 0;
  await attachTrailerVideoStream(video, source, {
    captionsEnabled: false,
    onFatalError: () => {
      if (activeSource.fallbackYoutube) {
        fallbackUsed += 1;
        activeSource = activeSource.fallbackYoutube;
      }
    }
  });

  video.dispatchEvent("error");
  video.dispatchEvent("error");
  assert.equal(fallbackUsed, 1);
  assert.equal(activeSource.kind, "youtube");
  assert.equal(activeSource.ytId, "dQw4w9WgXcQ");

  destroyTrailerVideoStream(video);
  resetGlobals();
});

test("resolveVetroDirectTrailer respects PlayerSettingsStore.vetroDirectTrailersEnabled and resetVetroTrailerResolverCircuitBreaker", async () => {
  resetGlobals();
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  };
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.__NUVIO_ENV__ = { TRAILER_API_URL: "http://127.0.0.1:8102" };

  let fetchCalls = 0;
  let shouldFail = false;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    if (shouldFail) {
      throw new Error("ECONNREFUSED");
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, streamType: "mp4", url: "http://127.0.0.1:8102/ok.mp4" })
    };
  };

  assert.equal(PlayerSettingsStore.get().vetroDirectTrailersEnabled, true);
  PlayerSettingsStore.set({ vetroDirectTrailersEnabled: false }, { silentSync: true });
  assert.equal(PlayerSettingsStore.get().vetroDirectTrailersEnabled, false);

  const disabledResult = await resolveVetroDirectTrailer({ ytId: "toggleOff111" });
  assert.equal(disabledResult, null);
  assert.equal(fetchCalls, 0, "must skip network request when vetroDirectTrailersEnabled is false");

  // Trip the circuit breaker while enabled, then confirm resetVetroTrailerResolverCircuitBreaker clears it.
  PlayerSettingsStore.set({ vetroDirectTrailersEnabled: true }, { silentSync: true });
  shouldFail = true;
  assert.equal(await resolveVetroDirectTrailer({ ytId: "toggleOn2222" }), null);
  assert.equal(fetchCalls, 1);

  shouldFail = false;
  assert.equal(
    await resolveVetroDirectTrailer({ ytId: "toggleOn3333" }),
    null,
    "circuit breaker should still be open"
  );
  assert.equal(fetchCalls, 1);

  resetVetroTrailerResolverCircuitBreaker();
  const enabledResult = await resolveVetroDirectTrailer({ ytId: "toggleOn3333" });
  assert.equal(fetchCalls, 2);
  assert.equal(enabledResult?.kind, "video");
  assert.equal(enabledResult?.url, "http://127.0.0.1:8102/ok.mp4");

  resetGlobals();
});

test("resolveVetroDirectTrailer falls back from unreachable loopback to webapis.network.getIp() and pins activeBaseUrl", async () => {
  resetGlobals();
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.webapis = {
    network: {
      getIp: () => "192.168.55.42"
    }
  };

  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).startsWith("http://127.0.0.1:8102/")) {
      throw new Error("ERR_ADDRESS_UNREACHABLE");
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        streamType: "dash",
        url: "http://192.168.55.42:8102/mpd?v=test"
      })
    };
  };

  const first = await resolveVetroDirectTrailer({ ytId: "tizenFallback1" });
  assert.equal(first?.kind, "video");
  assert.equal(first?.url, "http://192.168.55.42:8102/mpd?v=test");
  assert.deepEqual(requestedUrls, [
    "http://127.0.0.1:8102/trailer?v=tizenFallback1&lang=&maxHeight=1080",
    "http://192.168.55.42:8102/trailer?v=tizenFallback1&lang=&maxHeight=1080"
  ]);

  // Subsequent uncached lookup must hit the pinned TV LAN IP directly (0ms loopback probe overhead).
  requestedUrls.length = 0;
  const second = await resolveVetroDirectTrailer({ ytId: "tizenFallback2" });
  assert.equal(second?.kind, "video");
  assert.deepEqual(requestedUrls, [
    "http://192.168.55.42:8102/trailer?v=tizenFallback2&lang=&maxHeight=1080"
  ]);

  // Resetting clears pinned activeBaseUrl so loopback is tried first again.
  resetVetroTrailerResolverCircuitBreaker();
  requestedUrls.length = 0;
  const third = await resolveVetroDirectTrailer({ ytId: "tizenFallback3" });
  assert.equal(third?.kind, "video");
  assert.equal(requestedUrls.length, 2);

  resetGlobals();
});

test("resolveVetroDirectTrailer keeps activeBaseUrl pinned and circuit closed on HTTP 422/429/503 misses and pinned timeouts", async () => {
  resetGlobals();
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.webapis = {
    network: {
      getIp: () => "192.168.55.42"
    }
  };

  const requestedUrls = [];
  const nextBehavior = new Map([
    [
      "primeOk11111",
      async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          streamType: "dash",
          url: "http://192.168.55.42:8102/mpd?v=primeOk11111"
        })
      })
    ],
    [
      "miss422video",
      async () => ({
        ok: false,
        status: 422,
        json: async () => ({
          ok: false,
          fallback: true,
          reason: "LOGIN_REQUIRED",
          retryable: false
        })
      })
    ],
    [
      "miss429video",
      async () => ({
        ok: false,
        status: 429,
        json: async () => ({
          ok: false,
          fallback: true,
          reason: "rate_limited",
          retryable: true,
          retryAfterMs: 60_000
        })
      })
    ],
    [
      "miss503video",
      async () => ({
        ok: false,
        status: 503,
        json: async () => ({
          ok: false,
          fallback: true,
          reason: "upstream_error",
          retryable: true
        })
      })
    ],
    [
      "slowTimeout1",
      async () => {
        const err = new Error("Request timed out after 8000ms");
        err.code = "REQUEST_TIMEOUT";
        err.name = "TimeoutError";
        throw err;
      }
    ],
    [
      "afterMissOk2",
      async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          streamType: "hls",
          url: "http://192.168.55.42:8102/hls/afterMissOk2/master.m3u8"
        })
      })
    ]
  ]);

  globalThis.fetch = async (url) => {
    const str = String(url);
    requestedUrls.push(str);
    if (str.startsWith("http://127.0.0.1:8102/")) {
      throw new Error("ERR_ADDRESS_UNREACHABLE");
    }
    const id = new URL(str).searchParams.get("v");
    const handler = nextBehavior.get(id);
    return handler();
  };

  // Pin activeBaseUrl to TV LAN IP.
  const primed = await resolveVetroDirectTrailer({ ytId: "primeOk11111" });
  assert.equal(primed?.kind, "video");
  requestedUrls.length = 0;

  // Per-video 422, 429, 503, and a pinned timeout must all return null WITHOUT probing 127.0.0.1 or opening circuit breaker.
  assert.equal(await resolveVetroDirectTrailer({ ytId: "miss422video" }), null);
  assert.equal(await resolveVetroDirectTrailer({ ytId: "miss429video" }), null);
  assert.equal(await resolveVetroDirectTrailer({ ytId: "miss503video" }), null);
  assert.equal(await resolveVetroDirectTrailer({ ytId: "slowTimeout1" }), null);

  const recovered = await resolveVetroDirectTrailer({ ytId: "afterMissOk2" });
  assert.equal(recovered?.kind, "video");
  assert.equal(recovered?.streamType, "hls");
  assert.deepEqual(requestedUrls, [
    "http://192.168.55.42:8102/trailer?v=miss422video&lang=&maxHeight=1080",
    "http://192.168.55.42:8102/trailer?v=miss429video&lang=&maxHeight=1080",
    "http://192.168.55.42:8102/trailer?v=miss503video&lang=&maxHeight=1080",
    "http://192.168.55.42:8102/trailer?v=slowTimeout1&lang=&maxHeight=1080",
    "http://192.168.55.42:8102/trailer?v=afterMissOk2&lang=&maxHeight=1080"
  ]);

  resetGlobals();
});

test("attachTrailerVideoStream attaches hls.js before loading source, enforces controls=false, and recovers once on MEDIA_ERROR", async () => {
  resetGlobals();
  const callOrder = [];
  let recoveryCalls = 0;
  let fatalCalls = 0;
  let activeInstance = null;

  class MockHls {
    static Events = { ERROR: "hlsError", MANIFEST_PARSED: "hlsManifestParsed" };
    static ErrorTypes = { MEDIA_ERROR: "mediaError", NETWORK_ERROR: "networkError" };
    static isSupported() {
      return true;
    }
    constructor() {
      this.handlers = {};
      activeInstance = this;
    }
    on(ev, fn) {
      this.handlers[ev] = fn;
    }
    attachMedia() {
      callOrder.push("attachMedia");
    }
    loadSource() {
      callOrder.push("loadSource");
    }
    recoverMediaError() {
      recoveryCalls += 1;
    }
    destroy() {}
  }
  globalThis.Hls = MockHls;

  const video = createMockElement("video");
  video.controls = true;
  await attachTrailerVideoStream(
    video,
    { kind: "video", streamType: "hls", url: "http://127.0.0.1:8102/hls/test/master.m3u8" },
    {
      onFatalError: () => {
        fatalCalls += 1;
      }
    }
  );

  assert.equal(video.controls, false);
  assert.equal(video.disableRemotePlayback, true);
  assert.deepEqual(callOrder, ["attachMedia", "loadSource"]);

  // First fatal MEDIA_ERROR should attempt recoverMediaError without firing onFatalError.
  activeInstance.handlers.hlsError({}, { fatal: true, type: "mediaError" });
  assert.equal(recoveryCalls, 1);
  assert.equal(fatalCalls, 0);

  // Second fatal MEDIA_ERROR fires onFatalError once.
  activeInstance.handlers.hlsError({}, { fatal: true, type: "mediaError" });
  assert.equal(fatalCalls, 1);

  destroyTrailerVideoStream(video);
  resetGlobals();
});

test("Detail screen trailer lifecycle preserves direct handoff, does not downgrade video to youtube on enrichment, and ignores stale video error listeners", async () => {
  const stripModule = (source) =>
    source
      .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
      .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
      .replace(/^export /gm, "");

  const [src03, src06, src16, src17, src18, src19] = await Promise.all(
    [
      "../../ui/screens/detail/metaDetailsScreenMethods-03-load-detail.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-06-enrich-meta.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-16-render-comments-section.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-17-capture-detail-focus.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-18-stop-trailer-progress-timer.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-19-toggle-active-trailer-playback.js"
    ].map(async (rel) => stripModule(await readFile(new URL(rel, import.meta.url), "utf8")))
  );

  let addonTrailersLookup = null;
  const context = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Math,
    Map,
    Set,
    Promise,
    HTMLElement: function HTMLElement() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    shouldContinueTrailerInBackgroundOnBack: () => false,
    focusWithoutScroll: () => {},
    withResolvedTrailerSource: async (src) => src,
    addonEpisodeAirDates: () => [],
    internals: new Proxy(
      {
        Router: { getCurrent: () => "detail" },
        PlayerSettingsStore: {
          get: () => ({
            trailerAutoplay: true,
            trailerDelaySeconds: 7,
            vetroDirectTrailersEnabled: true
          })
        },
        LayoutPreferences: { get: () => ({}) },
        TmdbSettingsStore: { get: () => ({ enabled: true, useTrailers: true, language: "en" }) },
        TMDB_API_KEY: "test-tmdb-key",
        escapeHtml: (v) => String(v || ""),
        t: (_k, _p, fallback) => fallback,
        formatPlaybackTime: (s) => String(Math.floor(Number(s || 0))),
        buildInlineYoutubePlayerUrl: (id) => `https://proxy.example.test/?v=${id}`,
        resolveTrailerSource: (meta) =>
          meta?.ytId
            ? {
                kind: "youtube",
                ytId: meta.ytId,
                embedUrl: `https://proxy.example.test/?v=${meta.ytId}`
              }
            : null,
        resolveTmdbTrailerSource: async (meta) =>
          addonTrailersLookup
            ? addonTrailersLookup(meta)
            : meta?.ytId
              ? { kind: "youtube", ytId: meta.ytId }
              : null,
        upgradeTrailerSourceWithVetroResolver: async (src) =>
          src?.ytId
            ? {
                kind: "video",
                streamType: "dash",
                url: `http://192.168.55.42:8102/mpd?v=${src.ytId}`,
                ytId: src.ytId,
                fallbackYoutube: src
              }
            : src,
        attachTrailerVideoStream: async (video, _source, { onFatalError } = {}) => {
          video.addEventListener("error", () => onFatalError?.());
          return () => {};
        },
        metaRepository: {
          getMetaFromAllAddons: async () => ({
            status: "success",
            data: { id: "tt1", type: "movie", ytId: "abc12345678" }
          })
        },
        savedLibraryRepository: { isSaved: async () => false },
        watchProgressRepository: { getResumeByContentId: async () => null },
        watchedItemsRepository: { isWatched: async () => false, getAll: async () => [] },
        getDetailAllProgressPromise: async () => [],
        isDetailTitleWatched: async () => false,
        buildResumeContentIds: () => ["tt1"],
        buildDetailContentReference: () => ({ id: "tt1" }),
        hasInProgressSimklMovieProgress: () => false,
        hasCompletedSimklMovieProgress: () => false,
        normalizeEpisodes: () => [],
        extractCast: () => [],
        isSeriesDetailMeta: () => false,
        isSimklProgressSourceSelected: () => false,
        withTimeout: (p) => p,
        mdbListRepository: { getRatingsForMeta: async () => null }
      },
      {
        get(target, prop) {
          return prop in target ? target[prop] : () => ({});
        }
      }
    )
  });
  context.globalThis = context;
  vm.runInContext(
    `${src03}\n${src06}\n${src16}\n${src17}\n${src18}\n${src19}\nglobalThis.api = Object.assign(createMetaDetailsScreenMethods03(), createMetaDetailsScreenMethods06(), createMetaDetailsScreenMethods16(), createMetaDetailsScreenMethods17(), createMetaDetailsScreenMethods18(), createMetaDetailsScreenMethods19());`,
    context
  );

  // 1. Home -> Detail handoff with direct URL starts direct <video> with preserveSource=true without YouTube lookup.
  const playCalls = [];
  const handoffScreen = Object.assign(Object.create(context.api), {
    isTrailerPlaying: false,
    trailerSource: {
      kind: "youtube",
      ytId: "abc12345678",
      embedUrl: "https://proxy.example.test/?v=abc12345678"
    },
    trailerHandoff: {
      ytId: "abc12345678",
      url: "http://192.168.55.42:8102/mpd?v=abc12345678",
      streamType: "dash",
      currentTime: 3.5,
      muted: false
    },
    getDetailContentScroller: () => ({ scrollTop: 0 }),
    container: {
      querySelector: (sel) =>
        sel === ".focusable.focused" ? { matches: (q) => q.includes("playDefault") } : null
    },
    playTrailer: (opts) => {
      playCalls.push(opts);
    }
  });
  handoffScreen.restartTrailerAutoplayTimer();
  assert.equal(playCalls.length, 1);
  assert.equal(playCalls[0].preserveSource, true);
  assert.equal(playCalls[0].startAtSeconds, 3.5);
  assert.equal(handoffScreen.trailerSource.kind, "video");
  assert.equal(handoffScreen.trailerSource.streamType, "dash");
  assert.equal(handoffScreen.trailerSource.fallbackYoutube.kind, "youtube");

  // 2. Active trailer playback: bindDetailChrome must NOT call syncTrailerDom; and video error fallback must NOT get killed by stale handleError.
  let activeVideo = null;
  let renderedFrameSrc = "";
  let syncDomCalls = 0;
  const shell = createMockElement("div");
  shell.style = { setProperty() {}, removeProperty() {} };
  shell.classList = { add() {}, remove() {}, toggle() {} };
  const layer = {
    set innerHTML(html) {
      if (String(html).includes("<video")) {
        activeVideo = createMockElement("video");
      } else {
        activeVideo = null;
        const m = String(html).match(/src="([^"]+)"/);
        renderedFrameSrc = m ? m[1] : "";
      }
    },
    querySelector(sel) {
      if (sel === ".detail-trailer-video") return activeVideo;
      if (sel === ".detail-trailer-frame")
        return renderedFrameSrc ? { src: renderedFrameSrc } : null;
      return null;
    }
  };
  let stopCalls = 0;
  const fallbackScreen = Object.assign(Object.create(context.api), {
    detailLoadToken: 1,
    isTrailerPlaying: true,
    trailerPlaybackMode: "autoplay",
    trailerVisualReady: false,
    trailerMuted: true,
    trailerSource: {
      kind: "video",
      streamType: "mp4",
      url: "http://192.168.55.42:8102/broken.mp4",
      ytId: "abc12345678",
      fallbackYoutube: {
        kind: "youtube",
        ytId: "abc12345678",
        embedUrl: "https://proxy.example.test/?v=abc12345678"
      }
    },
    container: {
      querySelector(sel) {
        if (sel === ".series-detail-shell") return shell;
        if (sel === ".detail-trailer-layer") return layer;
        if (sel === ".series-detail-content")
          return { addEventListener() {}, removeEventListener() {}, scrollTop: 0 };
        return null;
      },
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {}
    },
    detachTrailerMediaListeners() {
      (this.trailerMediaListeners || []).forEach(({ target, eventName, handler }) => {
        target?.removeEventListener?.(eventName, handler);
      });
      this.trailerMediaListeners = [];
    },
    stopTrailerPlayback() {
      stopCalls += 1;
    },
    initYoutubeTrailerPlayer() {},
    refreshPreviewWatchedBadges() {},
    observeEpisodeThumbnails() {},
    restoreChromeState() {},
    restorePendingFocus() {},
    syncEpisodeTitleMarquee() {}
  });
  fallbackScreen.syncTrailerDom();
  const origSync = fallbackScreen.syncTrailerDom.bind(fallbackScreen);
  fallbackScreen.syncTrailerDom = () => {
    syncDomCalls += 1;
    return origSync();
  };
  fallbackScreen.bindDetailChrome();
  assert.equal(syncDomCalls, 0, "bindDetailChrome must not tear down active trailer DOM");

  assert.ok(activeVideo, "direct <video> must mount first");
  const failingVideo = activeVideo;
  failingVideo.dispatchEvent("error");
  assert.equal(
    fallbackScreen.trailerSource.kind,
    "youtube",
    "onFatalError must fall back to YouTube"
  );
  assert.equal(
    stopCalls,
    0,
    "stale handleError on previous <video> must NOT kill the newly mounted YouTube fallback"
  );

  // 3. resolvePreferredTrailerSource invalidates resolutionKey when enriched meta adds trailers.
  addonTrailersLookup = (meta) => (meta?.ytId ? { kind: "youtube", ytId: meta.ytId } : null);
  const enrichScreen = Object.assign(Object.create(context.api), {
    detailLoadToken: 2,
    params: { itemId: "tt1", itemType: "movie" }
  });
  const preEnrich = await enrichScreen.resolvePreferredTrailerSource({ id: "tt1", type: "movie" });
  assert.equal(preEnrich, null);
  const postEnrich = await enrichScreen.resolvePreferredTrailerSource({
    id: "tt1",
    type: "movie",
    ytId: "enrichedId11"
  });
  assert.equal(postEnrich?.kind, "video");
  assert.equal(postEnrich?.ytId, "enrichedId11");
});

test("attachTrailerVideoStream omits default attribute and keeps tracks disabled when captionsEnabled is false", async () => {
  resetGlobals();
  const video = createMockElement("video");
  await attachTrailerVideoStream(
    video,
    {
      kind: "video",
      streamType: "mp4",
      url: "http://127.0.0.1:8102/trailer.mp4",
      subtitles: [{ lang: "en", label: "English", url: "http://127.0.0.1:8102/en.vtt" }]
    },
    { captionsEnabled: false }
  );

  const tracks = video.querySelectorAll("track");
  assert.equal(tracks.length, 1);
  assert.notEqual(tracks[0].default, true);
  assert.equal(video.textTracks[0].mode, "disabled");

  // Simulate Chromium auto-enabling a track on loadedmetadata; listener must re-disable it.
  video.textTracks[0].mode = "showing";
  video.dispatchEvent("loadedmetadata");
  assert.equal(video.textTracks[0].mode, "disabled");

  destroyTrailerVideoStream(video);
  resetGlobals();
});

test("homeScreenContext re-exports homeTrailerCaptionOptions so Home Vetro trailers receive caption preferences", async () => {
  resetGlobals();
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  };
  const homeCtx = await import("../../ui/screens/home/homeScreenContext.js");
  assert.equal(
    typeof homeCtx.homeTrailerCaptionOptions,
    "function",
    "homeScreenContext must re-export homeTrailerCaptionOptions for homeScreenMethods-13"
  );
  PlayerSettingsStore.set(
    {
      trailerSubtitles: true,
      subtitleStyle: { preferredLanguage: "pl" }
    },
    { silentSync: true }
  );
  assert.deepEqual(homeCtx.homeTrailerCaptionOptions(), {
    captionsEnabled: true,
    captionsLanguage: "pl"
  });
  PlayerSettingsStore.set({ trailerSubtitles: false }, { silentSync: true });
  resetGlobals();
});

test("Detail playNextTrailerCandidate detaches failing YouTube iframe before async Vetro upgrade and stopTrailerPlayback cancels in-flight playTrailer", async () => {
  const stripModule = (source) =>
    source
      .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
      .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
      .replace(/^export /gm, "");

  const [src01, src19, src20] = await Promise.all(
    [
      "../../ui/screens/detail/metaDetailsScreenMethods-01-get-route-state-key.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-19-toggle-active-trailer-playback.js",
      "../../ui/screens/detail/metaDetailsScreenMethods-20-stop-trailer-playback.js"
    ].map(async (rel) => stripModule(await readFile(new URL(rel, import.meta.url), "utf8")))
  );

  const pendingResolvers = [];
  const messageListeners = new Set();
  const fakeFrameWindow = { postMessage() {} };
  const fakeWindow = {
    addEventListener(type, fn) {
      if (type === "message") {
        messageListeners.add(fn);
      }
    },
    removeEventListener(type, fn) {
      if (type === "message") {
        messageListeners.delete(fn);
      }
    }
  };

  const context = vm.createContext({
    console,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Math,
    Map,
    Set,
    Promise,
    window: fakeWindow,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    shouldContinueTrailerInBackgroundOnBack: () => false,
    focusWithoutScroll: () => {},
    withResolvedTrailerSource: async (src) => src,
    attachTrailerVideoSource: () => {},
    detachTrailerVideoSource: () => {},
    resolveTrailerManifestKind: () => "",
    internals: {
      Router: { getCurrent: () => "detail" },
      t: (_k, _p, fallback) => fallback || "",
      escapeHtml: (v) => String(v || ""),
      buildInlineYoutubePlayerUrl: (id) => `https://proxy.example.test/?v=${id}`,
      buildYoutubeEmbedUrl: (id) => `https://proxy.example.test/?v=${id}`,
      resolveTrailerItems: () => [
        { ytId: "ytFirst00001" },
        { ytId: "ytSecond0002" },
        { ytId: "ytThird00003" }
      ],
      resolveTrailerTrustedProxyOrigin: () => "https://proxy.example.test",
      normalizeTrailerProxyStatePayload: (data) => ({
        currentTime: Number(data?.currentTime || 0),
        duration: Number(data?.duration || 0),
        paused: Boolean(data?.paused),
        muted: Boolean(data?.muted),
        captionsEnabled: Boolean(data?.captionsEnabled),
        loading: Boolean(data?.loading),
        controllable: data?.controllable !== false
      }),
      LayoutPreferences: { get: () => ({}) },
      PlayerSettingsStore: {
        get: () => ({
          trailerAutoplay: true,
          trailerSubtitles: false,
          subtitleStyle: { preferredLanguage: "en" }
        })
      },
      attachTrailerVideoStream: async () => () => {},
      destroyTrailerVideoStream: () => {},
      upgradeTrailerSourceWithVetroResolver: (src) =>
        new Promise((resolve) => {
          pendingResolvers.push({ src, resolve });
        }),
      ScreenUtils: { indexFocusables() {} },
      localizedGenreLabel: (g) => g,
      contentTextDirection: () => "ltr",
      renderLoadingIndicator: () => "",
      detectQuality: () => "",
      renderStreamAddonIcon: () => ""
    }
  });
  context.globalThis = context;
  vm.runInContext(
    `${src01}\n${src19}\n${src20}\nglobalThis.api = Object.assign(createMetaDetailsScreenMethods01(), createMetaDetailsScreenMethods19(), createMetaDetailsScreenMethods20());`,
    context
  );

  const createScreen = () => {
    const syncSources = [];
    const screen = Object.assign(Object.create(context.api), {
      detailLoadToken: 7,
      container: { querySelector: () => null },
      meta: { name: "Test Movie", releaseInfo: "2024" },
      isTrailerPlaying: true,
      trailerPlaybackMode: "manual",
      trailerMuted: false,
      trailerDomGeneration: 1,
      trailerVisualReady: false,
      trailerProxyReadyReceived: true,
      trailerUiRefs: { frame: { contentWindow: fakeFrameWindow } },
      trailerSource: {
        kind: "youtube",
        ytId: "ytFirst00001",
        embedUrl: "https://proxy.example.test/?v=ytFirst00001",
        candidates: ["ytSecond0002", "ytThird00003"]
      },
      captureDetailFocus: () => ({ selector: '[data-action="playDefault"]' }),
      stopTrailerProgressTimer() {},
      stopTrailerControlsTimer() {},
      stopTrailerProxyLoadingTimer() {},
      detachTrailerMediaListeners() {},
      startTrailerProgressTimer() {},
      setTrailerControlsVisible() {},
      restartTrailerAutoplayTimer() {},
      postTrailerProxyCommand() {},
      focusDetailDescriptor() {},
      destroyYoutubeTrailerPlayer() {
        if (this.trailerProxyMessageHandler) {
          fakeWindow.removeEventListener("message", this.trailerProxyMessageHandler);
          this.trailerProxyMessageHandler = null;
        }
        this.trailerProxyReadyReceived = false;
      },
      syncTrailerDom() {
        syncSources.push(this.trailerSource);
      }
    });
    screen.bindTrailerProxyMessaging();
    return { screen, syncSources };
  };

  // Case 1: Dead yt1 iframe emits error followed immediately by controllable:false state while Vetro resolves yt2.
  const { screen: _s1, syncSources: sync1 } = createScreen();
  for (const listener of Array.from(messageListeners)) {
    listener({
      source: fakeFrameWindow,
      origin: "https://proxy.example.test",
      data: { source: "nuvio-youtube-proxy", type: "error", videoId: "ytFirst00001" }
    });
  }
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(pendingResolvers.length, 1, "should start Vetro resolution for ytSecond0002");
  assert.equal(pendingResolvers[0].src.ytId, "ytSecond0002");

  // Follow-up state message from dead yt1 iframe while yt2 is still resolving must be ignored (no double-skip to yt3).
  for (const listener of Array.from(messageListeners)) {
    listener({
      source: fakeFrameWindow,
      origin: "https://proxy.example.test",
      data: { source: "nuvio-youtube-proxy", type: "state", controllable: false }
    });
  }
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    pendingResolvers.length,
    1,
    "stale iframe controllable:false message must not skip ytSecond0002 or start a second Vetro resolution"
  );

  // Resolve yt2 via Vetro -> mounts direct video with fallbackYoutube preserving candidates/tried.
  const first = pendingResolvers.shift();
  first.resolve({
    kind: "video",
    streamType: "dash",
    url: "http://127.0.0.1:8102/mpd?v=ytSecond0002",
    ytId: "ytSecond0002",
    fallbackYoutube: first.src
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sync1.length, 1);
  assert.equal(sync1[0].kind, "video");
  assert.equal(sync1[0].ytId, "ytSecond0002");
  assert.deepEqual(Array.from(sync1[0].fallbackYoutube.candidates), ["ytThird00003"]);
  assert.deepEqual(Array.from(sync1[0].fallbackYoutube.tried), ["ytFirst00001"]);

  // Case 2: User presses Back (stopTrailerPlayback) while Vetro is still resolving yt2 -> must NOT resurrect trailer.
  const { screen: s2, syncSources: sync2 } = createScreen();
  assert.equal(s2.playNextTrailerCandidate(), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(pendingResolvers.length, 1);

  s2.stopTrailerPlayback({ restartAutoplay: false, restoreFocus: false });
  assert.equal(s2.isTrailerPlaying, false);

  const cancelled = pendingResolvers.shift();
  cancelled.resolve({
    kind: "video",
    streamType: "dash",
    url: "http://127.0.0.1:8102/mpd?v=ytSecond0002",
    ytId: "ytSecond0002",
    fallbackYoutube: cancelled.src
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    s2.isTrailerPlaying,
    false,
    "in-flight playTrailer must not resurrect after stopTrailerPlayback"
  );
  assert.equal(sync2.length, 0, "aborted playTrailer must not call syncTrailerDom");
});

test("resolveVetroDirectTrailer single-flights endpoint discovery, prevents 127.0.0.1 stampede, and honors AbortSignal without tripping circuit", async () => {
  resetGlobals();
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.webapis = {
    network: {
      getIp: () => "192.0.2.10"
    }
  };

  const requestedUrls = [];
  let releaseLanProbe;
  globalThis.fetch = (url, init = {}) => {
    const str = String(url);
    requestedUrls.push(str);
    if (str.startsWith("http://127.0.0.1:8102/")) {
      return Promise.reject(new Error("ERR_ADDRESS_UNREACHABLE"));
    }
    if (str.includes("v=probeFirst01")) {
      return new Promise((resolve) => {
        releaseLanProbe = () =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              streamType: "dash",
              url: "http://192.0.2.10:8102/mpd?token=p1"
            })
          });
      });
    }
    if (str.includes("v=abortable001")) {
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener?.("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        streamType: "dash",
        url: `http://192.0.2.10:8102/mpd?token=${new URL(str).searchParams.get("v")}`
      })
    });
  };

  // Fire 5 concurrent requests while activeBaseUrl is unknown.
  const p1 = resolveVetroDirectTrailer({ ytId: "probeFirst01" });
  const p2 = resolveVetroDirectTrailer({ ytId: "probeNext002" });
  const p3 = resolveVetroDirectTrailer({ ytId: "probeNext003" });
  await new Promise((r) => setTimeout(r, 10));

  // Only ONE loopback probe and ONE LAN discovery probe may be in flight.
  assert.equal(
    requestedUrls.filter((u) => u.startsWith("http://127.0.0.1:8102/")).length,
    1,
    "concurrent callers must not stampede unreachable 127.0.0.1:8102"
  );
  assert.equal(requestedUrls.length, 2);

  releaseLanProbe();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1?.kind, "video");
  assert.equal(r2?.kind, "video");
  assert.equal(r3?.kind, "video");
  assert.equal(
    requestedUrls.filter((u) => u.startsWith("http://127.0.0.1:8102/")).length,
    1,
    "subsequent callers must use pinned LAN IP without retrying loopback"
  );

  // Aborting an in-flight request via AbortSignal must NOT clear activeBaseUrl or open the circuit breaker.
  const ac = new AbortController();
  const abortedLookup = resolveVetroDirectTrailer({ ytId: "abortable001", signal: ac.signal });
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  assert.equal(await abortedLookup, null);

  const afterAbort = await resolveVetroDirectTrailer({ ytId: "afterAbort01" });
  assert.equal(afterAbort?.kind, "video");
  assert.equal(
    requestedUrls.filter((u) => u.startsWith("http://127.0.0.1:8102/")).length,
    1,
    "caller abort must preserve pinned activeBaseUrl"
  );

  // When both loopback and LAN fail on discovery, concurrent waiters must short-circuit on the opened circuit breaker.
  resetVetroTrailerResolverCircuitBreaker();
  requestedUrls.length = 0;
  let rejectLanFail;
  globalThis.fetch = (url) => {
    const str = String(url);
    requestedUrls.push(str);
    if (str.startsWith("http://127.0.0.1:8102/")) {
      return Promise.reject(new Error("ERR_ADDRESS_UNREACHABLE"));
    }
    return new Promise((_, reject) => {
      rejectLanFail = () => reject(new Error("ERR_CONNECTION_TIMED_OUT"));
    });
  };
  const f1 = resolveVetroDirectTrailer({ ytId: "deadProbe001" });
  const f2 = resolveVetroDirectTrailer({ ytId: "deadProbe002" });
  const f3 = resolveVetroDirectTrailer({ ytId: "deadProbe003" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requestedUrls.length, 2, "only single discovery probe must touch network");
  rejectLanFail();
  assert.deepEqual(await Promise.all([f1, f2, f3]), [null, null, null]);
  assert.equal(
    requestedUrls.length,
    2,
    "waiters must see opened circuit breaker and make 0 additional requests"
  );

  resetGlobals();
});

test("attachTrailerVideoStream respects stopped videos, configures bounded DASH buffer + manual loop, and recovers/fails stalled playback", async () => {
  resetGlobals();
  const dashHandlers = {};
  let initCalls = 0;
  let lastSettings = null;
  let seekCalls = [];
  let resetCalls = 0;
  let destroyCalls = 0;
  const mockDashPlayer = {
    updateSettings: (cfg) => {
      lastSettings = cfg;
    },
    on: (ev, fn) => {
      dashHandlers[ev] = fn;
    },
    initialize: () => {
      initCalls += 1;
    },
    seek: (t) => {
      seekCalls.push(t);
    },
    reset: () => {
      resetCalls += 1;
    },
    destroy: () => {
      destroyCalls += 1;
    }
  };
  globalThis.dashjs = {
    Debug: { LOG_LEVEL_NONE: 0 },
    MediaPlayer: Object.assign(() => ({ create: () => mockDashPlayer }), {
      events: {
        ERROR: "error",
        PLAYBACK_ERROR: "playbackError",
        CAN_PLAY: "canPlay",
        PLAYBACK_ENDED: "playbackEnded"
      }
    })
  };

  // 1. Stopped video must not be played when CAN_PLAY arrives.
  const stoppedVideo = createMockElement("video");
  stoppedVideo.loop = true;
  stoppedVideo.paused = true;
  stoppedVideo.currentTime = 0;
  await attachTrailerVideoStream(
    stoppedVideo,
    { kind: "video", streamType: "dash", url: "http://192.0.2.10:8102/mpd?token=1" },
    { watchdogPollMs: 5000 }
  );
  assert.equal(initCalls, 1);
  assert.equal(lastSettings?.streaming?.buffer?.bufferTimeDefault, 6);
  assert.equal(lastSettings?.streaming?.gaps?.jumpGaps, true);
  assert.equal(
    stoppedVideo.loop,
    false,
    "DASH must disable native HTML loop to prevent MSE EOF deadlock"
  );

  stoppedVideo.__nuvioTrailerStopped = true;
  dashHandlers.canPlay?.();
  assert.equal(stoppedVideo.playCalls || 0, 0, "CAN_PLAY must never resume a stopped trailer");

  // Manual loop on ended (when not stopped) seeks back to 0 and plays.
  stoppedVideo.__nuvioTrailerStopped = false;
  dashHandlers.playbackEnded?.();
  assert.deepEqual(seekCalls, [0]);
  assert.equal(stoppedVideo.playCalls, 1);

  destroyTrailerVideoStream(stoppedVideo);
  assert.equal(resetCalls, 1);
  assert.equal(destroyCalls, 1);

  // 2. Startup stall watchdog fires onFatalError when playback never advances.
  const stalledStartupVideo = createMockElement("video");
  stalledStartupVideo.paused = false;
  stalledStartupVideo.currentTime = 0;
  let startupFatals = 0;
  await attachTrailerVideoStream(
    stalledStartupVideo,
    { kind: "video", streamType: "dash", url: "http://192.0.2.10:8102/mpd?token=2" },
    {
      startupTimeoutMs: 220,
      watchdogPollMs: 50,
      onFatalError: () => {
        startupFatals += 1;
      }
    }
  );
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(
    startupFatals,
    1,
    "startup watchdog must fire onFatalError when trailer hangs at 0s"
  );
  destroyTrailerVideoStream(stalledStartupVideo);

  // 3. Mid-playback freeze watchdog attempts gap/seek recovery first, then fires onFatalError if still frozen.
  const frozenVideo = createMockElement("video");
  frozenVideo.paused = false;
  frozenVideo.currentTime = 0;
  frozenVideo.buffered = {
    length: 1,
    start: () => 2.5,
    end: () => 8.0
  };
  seekCalls = [];
  let frozenFatals = 0;
  await attachTrailerVideoStream(
    frozenVideo,
    { kind: "video", streamType: "dash", url: "http://192.0.2.10:8102/mpd?token=3" },
    {
      startupTimeoutMs: 500,
      stallRecoverMs: 120,
      stallFatalMs: 260,
      watchdogPollMs: 50,
      onFatalError: () => {
        frozenFatals += 1;
      }
    }
  );
  // Advance to 2.0s so playback is marked started, then freeze at 2.0s.
  frozenVideo.currentTime = 2.0;
  frozenVideo.dispatchEvent("timeupdate");
  await new Promise((r) => setTimeout(r, 170));
  assert.ok(
    seekCalls.some((t) => t > 2.5 && t < 2.6),
    "mid-playback watchdog must try jumping small buffered gap before giving up"
  );
  assert.equal(frozenFatals, 0, "must allow recovery window before firing fatal");
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(frozenFatals, 1, "unrecoverable mid-playback freeze must fire onFatalError");
  destroyTrailerVideoStream(frozenVideo);

  resetGlobals();
});

test("resolveVetroDirectTrailer serializes discovery after probe abort, ignores aborted in-flight revisit, and invalidates cache on fatal stream error", async () => {
  resetGlobals();
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.webapis = {
    network: {
      getIp: () => "192.0.2.10"
    }
  };

  const lanInFlight = [];
  let lanCalls = 0;
  globalThis.fetch = (url, init = {}) => {
    const str = String(url);
    if (str.startsWith("http://127.0.0.1:8102/")) {
      return Promise.reject(new Error("ERR_ADDRESS_UNREACHABLE"));
    }
    lanCalls += 1;
    const vid = new URL(str).searchParams.get("v");
    return new Promise((resolve, reject) => {
      const entry = {
        vid,
        resolve: () =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              streamType: "dash",
              url: `http://192.0.2.10:8102/mpd?token=${vid}_${lanCalls}`
            })
          })
      };
      lanInFlight.push(entry);
      init?.signal?.addEventListener?.("abort", () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  };

  // 1. First discovery caller aborts mid-probe while 2 other callers are waiting;
  //    only ONE of the awakened callers may start the next discovery probe.
  const ac1 = new AbortController();
  const d1 = resolveVetroDirectTrailer({ ytId: "discAbort01", signal: ac1.signal });
  const d2 = resolveVetroDirectTrailer({ ytId: "discWait002" });
  const d3 = resolveVetroDirectTrailer({ ytId: "discWait003" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(lanInFlight.length, 1);

  ac1.abort();
  assert.equal(await d1, null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    lanInFlight.length,
    2,
    "only one waiter may run the replacement discovery probe (no stampede)"
  );

  lanInFlight[1].resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(lanInFlight.length, 3, "second waiter runs after activeBaseUrl is pinned");
  lanInFlight[2].resolve();
  const [res2, res3] = await Promise.all([d2, d3]);
  assert.equal(res2?.kind, "video");
  assert.equal(res3?.kind, "video");

  // 2. Synchronous abort + immediate revisit of the same ytId must NOT reuse aborted inFlight entry.
  const acBounce = new AbortController();
  const firstBounce = resolveVetroDirectTrailer({ ytId: "bounceVid01", signal: acBounce.signal });
  acBounce.abort();
  const secondBounce = resolveVetroDirectTrailer({ ytId: "bounceVid01" });
  await new Promise((r) => setTimeout(r, 10));
  const latestBounceReq = lanInFlight.findLast((e) => e.vid === "bounceVid01");
  assert.ok(latestBounceReq, "immediate revisit must launch a fresh request");
  latestBounceReq.resolve();
  assert.equal(await firstBounce, null);
  const secondBounceRes = await secondBounce;
  assert.equal(secondBounceRes?.kind, "video");

  // 3. Fatal playback error invalidates resolvedTrailerCache for that ytId so next lookup fetches fresh.
  const cachedBeforeFatal = await resolveVetroDirectTrailer({ ytId: "bounceVid01" });
  assert.equal(cachedBeforeFatal?.url, secondBounceRes?.url);
  const fatalVideo = createMockElement("video");
  await attachTrailerVideoStream(fatalVideo, secondBounceRes, {
    watchdogPollMs: 5000,
    onFatalError: () => {}
  });
  fatalVideo.dispatchEvent("error");
  destroyTrailerVideoStream(fatalVideo);

  const countBeforeRefresh = lanCalls;
  const refreshedPromise = resolveVetroDirectTrailer({ ytId: "bounceVid01" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    lanCalls,
    countBeforeRefresh + 1,
    "fatal stream error must evict dead cached URL so revisit re-resolves"
  );
  lanInFlight.at(-1).resolve();
  const refreshed = await refreshedPromise;
  assert.notEqual(refreshed?.url, secondBounceRes?.url);

  resetGlobals();
});

test("attachTrailerVideoStream handles startTime handoff stall vs intentional pause and coalesces DASH EOF loop restarts", async () => {
  resetGlobals();
  const dashHandlers = {};
  let lastSettings = null;
  let seekCalls = [];
  const mockDashPlayer = {
    updateSettings: (cfg) => {
      lastSettings = cfg;
    },
    on: (ev, fn) => {
      dashHandlers[ev] = fn;
    },
    initialize: () => {},
    seek: (t) => {
      seekCalls.push(t);
    },
    reset: () => {},
    destroy: () => {}
  };
  globalThis.dashjs = {
    Debug: { LOG_LEVEL_NONE: 0 },
    MediaPlayer: Object.assign(() => ({ create: () => mockDashPlayer }), {
      events: {
        ERROR: "error",
        PLAYBACK_ERROR: "playbackError",
        CAN_PLAY: "canPlay",
        PLAYBACK_ENDED: "playbackEnded"
      }
    })
  };

  // 1. Hand-off seek to startTime=15 that stays stuck at 15.0 (paused) must NOT falsely set startedPlayback.
  const handoffVideo = createMockElement("video");
  handoffVideo.paused = true;
  handoffVideo.currentTime = 0;
  let handoffFatals = 0;
  await attachTrailerVideoStream(
    handoffVideo,
    { kind: "video", streamType: "dash", url: "http://192.0.2.10:8102/mpd?token=h1" },
    {
      startTime: 15,
      startupTimeoutMs: 220,
      watchdogPollMs: 50,
      onFatalError: () => {
        handoffFatals += 1;
      }
    }
  );
  assert.equal(lastSettings?.streaming?.buffer?.avoidCurrentTimeRangePruning, true);
  assert.equal(lastSettings?.streaming?.gaps?.enableStallFix, true);
  assert.equal(lastSettings?.streaming?.fragmentRequestTimeout, 8000);

  // Seek lands at 15.0 but never plays past 15.0.
  handoffVideo.currentTime = 15.0;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(
    handoffFatals,
    1,
    "handoff stuck at startTime=15 must trigger startup fatal instead of falsely marking started"
  );
  destroyTrailerVideoStream(handoffVideo);

  // 2. Intentional manual pause AFTER playback advances past startTime must NOT trigger onFatalError.
  const manualPauseVideo = createMockElement("video");
  manualPauseVideo.paused = false;
  manualPauseVideo.currentTime = 15.0;
  let pauseFatals = 0;
  await attachTrailerVideoStream(
    manualPauseVideo,
    { kind: "video", streamType: "dash", url: "http://192.0.2.10:8102/mpd?token=h2" },
    {
      startTime: 15,
      startupTimeoutMs: 220,
      stallRecoverMs: 100,
      stallFatalMs: 220,
      watchdogPollMs: 50,
      onFatalError: () => {
        pauseFatals += 1;
      }
    }
  );
  manualPauseVideo.currentTime = 16.2;
  manualPauseVideo.dispatchEvent("timeupdate");
  manualPauseVideo.paused = true;
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(pauseFatals, 0, "intentional pause after playback starts must not trigger fatal");
  destroyTrailerVideoStream(manualPauseVideo);

  // 3. Native ended + dash.js PLAYBACK_ENDED back-to-back must coalesce into a single seek(0) + play().
  seekCalls = [];
  const loopVideo = createMockElement("video");
  loopVideo.loop = true;
  loopVideo.paused = false;
  loopVideo.currentTime = 30;
  await attachTrailerVideoStream(
    loopVideo,
    { kind: "video", streamType: "dash", url: "http://192.0.2.10:8102/mpd?token=h3" },
    { watchdogPollMs: 5000 }
  );
  loopVideo.dispatchEvent("ended");
  dashHandlers.playbackEnded?.();
  assert.deepEqual(seekCalls, [0], "native ended + PLAYBACK_ENDED must only issue seek(0) once");
  assert.equal(loopVideo.playCalls, 1, "manual loop restart must only call play() once");
  destroyTrailerVideoStream(loopVideo);

  resetGlobals();
});

test("stopPostPlayTrailer marks <video> stopped and clears autoplay immediately during exit fade", async () => {
  const src05 = (
    await readFile(
      new URL(
        "../../ui/screens/player/playerScreenMethods-05-schedule-post-play-long-press.js",
        import.meta.url
      ),
      "utf8"
    )
  )
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

  const ctx = vm.createContext({
    setTimeout,
    clearTimeout,
    internals: {
      destroyTrailerVideoStream: () => {}
    },
    attachTrailerVideoSource: () => {},
    detachTrailerVideoSource: () => {}
  });
  vm.runInContext(src05, ctx);
  const methods = ctx.createPlayerScreenMethods05();
  const video = createMockElement("video");
  video.autoplay = true;
  let pauseCalls = 0;
  video.pause = () => {
    pauseCalls += 1;
    video.paused = true;
  };
  const screen = {
    ...methods,
    postPlayTrailerGeneration: 1,
    postPlayTrailerMedia: { kind: "direct", node: video, auto: true },
    postPlayTrailerPendingNode: null,
    postPlayTrailerExitTimer: null,
    postPlayPendingCleanupFn: null,
    uiRefs: { postPlay: { querySelector: () => null } }
  };
  screen.stopPostPlayTrailer();
  assert.equal(video.__nuvioTrailerStopped, true);
  assert.equal(video.autoplay, false);
  assert.equal(pauseCalls, 1);
  screen.clearPostPlayTrailerExitTimer();
});
