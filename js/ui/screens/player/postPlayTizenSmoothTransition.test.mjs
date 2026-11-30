import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

const [m05Source, m28Source, m29Source] = await Promise.all([
  readFile(
    new URL("./playerScreenMethods-05-schedule-post-play-long-press.js", import.meta.url),
    "utf8"
  ),
  readFile(new URL("./playerScreenMethods-28-unbind-video-events.js", import.meta.url), "utf8"),
  readFile(
    new URL("./playerScreenMethods-29-sync-post-play-player-surface.js", import.meta.url),
    "utf8"
  )
]);

function makeFakeElement(tagName = "div", className = "", { supportsWaapi = false } = {}) {
  const attrs = new Map();
  const children = [];
  const classSet = new Set(className ? className.split(/\s+/).filter(Boolean) : []);
  const listeners = new Map();
  const animations = [];
  const styleFlushHistory = [];
  const dataset = {};
  const el = {
    tagName: tagName.toUpperCase(),
    style: {},
    dataset,
    children,
    parentNode: null,
    decoding: "async",
    animations,
    styleFlushHistory,
    get offsetWidth() {
      styleFlushHistory.push({ transition: el.style.transition, opacity: el.style.opacity });
      return 614;
    },
    classList: {
      add: (...names) => names.forEach((n) => classSet.add(n)),
      remove: (...names) => names.forEach((n) => classSet.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classSet.has(name)) classSet.delete(name);
          else classSet.add(name);
          return classSet.has(name);
        }
        if (force) classSet.add(name);
        else classSet.delete(name);
        return Boolean(force);
      },
      contains: (name) => classSet.has(name)
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: (eventName, fn) => {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(fn);
    },
    removeEventListener: (eventName, fn) => {
      listeners.get(eventName)?.delete(fn);
    },
    dispatchEvent: (event) => {
      const ev = { target: el, ...event };
      for (const fn of Array.from(listeners.get(ev.type) || [])) {
        fn(ev);
      }
    },
    listenerCount: (eventName) => (listeners.get(eventName) ? listeners.get(eventName).size : 0),
    appendChild: (child) => {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    remove: () => {
      if (el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      }
    },
    cloneNode: (deep = false) => {
      const clone = makeFakeElement(tagName, Array.from(classSet).join(" "), { supportsWaapi });
      clone.decoding = el.decoding;
      Object.assign(clone.dataset, dataset);
      for (const [k, v] of attrs.entries()) clone.setAttribute(k, v);
      Object.assign(clone.style, el.style);
      if (deep) {
        for (const c of children) clone.appendChild(c.cloneNode(true));
      }
      return clone;
    },
    querySelectorAll: (selector) => {
      const matches = [];
      const matchesSelector = (node) => {
        if (selector === '[data-post-play-surface-veil="true"]') {
          return node.getAttribute("data-post-play-surface-veil") === "true";
        }
        if (selector === ".is-entering:not(.is-loaded)") {
          return node.classList.contains("is-entering") && !node.classList.contains("is-loaded");
        }
        if (selector === "img") {
          return node.tagName === "IMG";
        }
        if (selector.startsWith(".")) {
          return node.classList.contains(selector.slice(1));
        }
        return false;
      };
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child)) matches.push(child);
          walk(child);
        }
      };
      walk(el);
      return matches;
    },
    querySelector: (selector) => el.querySelectorAll(selector)[0] || null
  };
  if (supportsWaapi) {
    el.animate = (keyframes, options) => {
      const anim = {
        keyframes,
        options,
        cancelled: false,
        finished: false,
        onfinish: null,
        finish() {
          if (this.cancelled || this.finished) return;
          this.finished = true;
          this.onfinish?.();
        },
        cancel() {
          this.cancelled = true;
        }
      };
      animations.push(anim);
      return anim;
    };
  }
  return el;
}

function createHarness({
  usingAvPlay = true,
  reducedMotion = false,
  supportsWaapi = true,
  initialMountOpacity = "0",
  startInLoadingState = false,
  recommendationId = "rec-1"
} = {}) {
  let nowMs = 0;
  let nextTimerId = 1;
  let nextRafId = 1;
  let mountComputedOpacity = initialMountOpacity;
  const timers = new Map();
  const rafs = new Map();
  const avPlayRectCalls = [];
  const aspectCalls = [];

  const root = makeFakeElement("div", "player-ui-root", { supportsWaapi });
  const postPlayMount = makeFakeElement("div", "player-post-play-recommendation", {
    supportsWaapi
  });
  const background = makeFakeElement("div", "player-post-play-background", { supportsWaapi });
  const backdrop = makeFakeElement("div", "player-post-play-backdrop", { supportsWaapi });
  backdrop.dataset.recommendationId = recommendationId;
  const backdropImg = makeFakeElement("img", "player-post-play-backdrop-image is-current", {
    supportsWaapi
  });
  const enteringImg = makeFakeElement("img", "player-post-play-backdrop-image is-entering", {
    supportsWaapi
  });
  backdrop.appendChild(backdropImg);
  backdrop.appendChild(enteringImg);
  const scrim = makeFakeElement("div", "player-post-play-scrim", { supportsWaapi });
  background.appendChild(backdrop);
  background.appendChild(scrim);
  const playerWindow = makeFakeElement("button", "player-post-play-player-window", {
    supportsWaapi
  });
  if (startInLoadingState) {
    postPlayMount.classList.add("is-loading");
    postPlayMount.appendChild(
      makeFakeElement("div", "player-post-play-loading-content", { supportsWaapi })
    );
  } else {
    postPlayMount.appendChild(background);
    postPlayMount.appendChild(playerWindow);
  }
  root.appendChild(postPlayMount);

  const avPlayObject = makeFakeElement("object");
  const video = makeFakeElement("video");

  const ctx = vm.createContext({
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    performance: { now: () => nowMs },
    Date: { now: () => nowMs },
    CSS: { supports: () => true },
    getComputedStyle: (el) => {
      if (el === postPlayMount) {
        return { opacity: mountComputedOpacity };
      }
      return { opacity: el?.style?.opacity || "1" };
    },
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: nowMs + Number(delay || 0) });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame: (fn) => {
      const id = nextRafId++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => rafs.delete(id),
    window: {
      innerWidth: 1920,
      innerHeight: 1080,
      matchMedia: () => ({ matches: reducedMotion })
    },
    document: {
      documentElement: { dir: "ltr" },
      createElement: (tag) => makeFakeElement(tag, "", { supportsWaapi }),
      getElementById: (id) => (id === "avPlayerObject" ? avPlayObject : null)
    },
    internals: {
      PlayerController: {
        video,
        isUsingAvPlay: () => usingAvPlay,
        getAvPlayViewportSize: () => ({ width: 1920, height: 1080 }),
        setAvPlayDisplayRect: (rect, method, opts) => {
          avPlayRectCalls.push({ rect, method, opts, atMs: nowMs });
        }
      },
      Environment: {
        isTizen: () => usingAvPlay,
        isWebOS: () => false
      },
      STARTUP_PLAYBACK_ADVANCE_EPSILON_SECONDS: 0.1,
      BUFFERING_SPINNER_STALL_MS: 800,
      interpolatePostPlayRect: (from, to, progress) => ({
        x: Math.round(from.x + (to.x - from.x) * progress),
        y: Math.round(from.y + (to.y - from.y) * progress),
        width: Math.max(1, Math.round(from.width + (to.width - from.width) * progress)),
        height: Math.max(1, Math.round(from.height + (to.height - from.height) * progress))
      })
    }
  });
  ctx.globalThis = ctx;
  vm.runInContext(
    `${stripModule(m28Source)}\n${stripModule(m29Source)}\nglobalThis.api = { ...createPlayerScreenMethods28(), ...createPlayerScreenMethods29() };`,
    ctx
  );

  const screen = Object.assign(Object.create(ctx.api), {
    uiRefs: { postPlay: postPlayMount, root },
    aspectDisplayMethod: "PLAYER_DISPLAY_MODE_LETTER_BOX",
    postPlayPlayerSurfaceStateKey: "",
    postPlayPlayerSurfaceAnimationFrame: null,
    postPlayPlayerSurfaceAnimationUsesRaf: false,
    postPlayPlayerSurfaceRect: null,
    postPlayPlayerSurfaceCleanup: null,
    postPlayAvPlayCoverActive: false,
    postPlayAvPlayRevealActive: false,
    postPlayAvPlayExitActive: false,
    postPlayAvPlayActiveVeil: null,
    postPlayAvPlayVeilRecommendationId: "",
    postPlayAvPlayRevealWindowSync: null,
    postPlayManualDialogVisible: false,
    postPlaySynopsisVisible: false,
    applyAspectMode: (opts) => aspectCalls.push(opts),
    getPostPlayState: () => ({
      isVisible: false,
      isTrailerPlaying: false,
      hasAutoPlayedTrailer: false
    })
  });

  const advanceTime = (ms) => {
    const target = nowMs + ms;
    while (true) {
      let next = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.runAt <= target && (!next || entry.runAt < next.runAt)) {
          next = { id, ...entry };
        }
      }
      if (!next) break;
      timers.delete(next.id);
      nowMs = next.runAt;
      next.fn();
    }
    nowMs = target;
  };

  const flushRafStep = (stepMs = 16) => {
    nowMs += stepMs;
    const batch = Array.from(rafs.entries());
    rafs.clear();
    for (const [, fn] of batch) fn();
  };

  const setMountOpacity = (value) => {
    mountComputedOpacity = String(value);
  };

  const simulateMountInnerHtmlRerender = ({ nextRecommendationId = recommendationId } = {}) => {
    postPlayMount.classList.remove("is-loading");
    postPlayMount.children.length = 0;
    const newBg = makeFakeElement("div", "player-post-play-background", { supportsWaapi });
    const newBackdrop = makeFakeElement("div", "player-post-play-backdrop", { supportsWaapi });
    newBackdrop.dataset.recommendationId = nextRecommendationId;
    newBackdrop.appendChild(
      makeFakeElement("img", "player-post-play-backdrop-image is-current", { supportsWaapi })
    );
    newBg.appendChild(newBackdrop);
    newBg.appendChild(makeFakeElement("div", "player-post-play-scrim", { supportsWaapi }));
    const newWindow = makeFakeElement("button", "player-post-play-player-window", {
      supportsWaapi
    });
    postPlayMount.appendChild(newBg);
    postPlayMount.appendChild(newWindow);
    return { newBg, newWindow };
  };

  const simulateClearMountInnerHtml = () => {
    postPlayMount.classList.remove("is-rendered", "is-exiting", "is-loading");
    postPlayMount.children.length = 0;
  };

  return {
    screen,
    root,
    postPlayMount,
    background,
    video,
    avPlayRectCalls,
    aspectCalls,
    advanceTime,
    flushRafStep,
    setMountOpacity,
    simulateMountInnerHtmlRerender,
    simulateClearMountInnerHtml,
    getPendingCounts: () => ({
      timers: timers.size,
      rafs: rafs.size,
      mountListeners: postPlayMount.listenerCount("transitionend")
    })
  };
}

test("Tizen AVPlay enter waits for actual overlay opacity=1 transitionend (never snaps at 360ms while translucent), mounts sibling veil on root, settles VDP, and dissolves via WAAPI", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "0.05" });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // At t=0..500ms while overlay is still fading in (e.g. opacity 0.78 on Tizen 9),
  // AVPlay MUST NOT snap yet and cutout stays off.
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.setMountOpacity("0.78");
  h.advanceTime(450);
  assert.equal(h.avPlayRectCalls.length, 0, "must not snap AVPlay while overlay opacity < 1");
  assert.equal(h.screen.postPlayAvPlayCoverActive, true);
  assert.equal(h.background.style.clipPath || "", "");
  assert.equal(h.postPlayMount.querySelector(".player-post-play-player-window").style.opacity, "0");

  // Stale/low-opacity transitionend and non-opacity transitionend are ignored.
  h.postPlayMount.dispatchEvent({ type: "transitionend", propertyName: "transform" });
  h.postPlayMount.dispatchEvent({ type: "transitionend", propertyName: "opacity" });
  assert.equal(h.avPlayRectCalls.length, 0);

  // Overlay finishes fading to opacity=1 at 560ms -> transitionend fires.
  h.setMountOpacity("1");
  h.postPlayMount.dispatchEvent({ type: "transitionend", propertyName: "opacity" });
  // 1 confirmation rAF so opaque frame is presented before creating sibling veil.
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  h.flushRafStep(16);

  // Sibling veil is mounted on #playerUiRoot (zIndex 35) BEFORE cutout or AVPlay resize.
  const veil = h.root.querySelector('[data-post-play-surface-veil="true"]');
  assert.ok(veil, "veil should mount on root");
  assert.equal(veil.parentNode, h.root, "veil is a sibling of postPlayMount");
  assert.equal(veil.style.zIndex, "35");
  assert.equal(veil.style.opacity, "1");
  assert.equal(h.avPlayRectCalls.length, 0, "waits 1 rAF for veil to paint before resizing AVPlay");
  // Cloned backdrop forces sync decoding and strips unloaded entering images.
  const clonedImgs = veil.querySelectorAll("img");
  assert.equal(clonedImgs.length, 1);
  assert.equal(clonedImgs[0].decoding, "sync");
  assert.equal(clonedImgs[0].style.opacity, "1");

  // Next rAF: cutout punches behind opaque veil + 1 atomic AVPlay setDisplayRect.
  h.flushRafStep(16);
  assert.equal(h.avPlayRectCalls.length, 1);
  assert.deepEqual({ ...h.avPlayRectCalls[0].rect }, { x: 1274, y: 32, width: 614, height: 345 });
  assert.equal(h.avPlayRectCalls[0].opts.honorRect, true);
  assert.equal(h.screen.postPlayAvPlayCoverActive, false);
  assert.equal(h.screen.postPlayAvPlayRevealActive, true);
  assert.ok(String(h.background.style.clipPath).startsWith("polygon(evenodd,"));

  // Mid-settle / mid-reveal enrichment re-render wipes postPlayMount.innerHTML:
  // sibling veil on #playerUiRoot stays completely attached and uninterrupted!
  const { newBg } = h.simulateMountInnerHtmlRerender();
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(veil.parentNode, h.root, "veil survives mount.innerHTML re-render");
  assert.ok(String(newBg.style.clipPath).startsWith("polygon(evenodd,"));

  // 3 VDP settle rAFs keep veil at opacity 1 before WAAPI dissolve begins.
  h.flushRafStep(16);
  h.flushRafStep(16);
  assert.equal(veil.animations.length, 0);
  h.flushRafStep(16);
  assert.equal(veil.animations.length, 1, "WAAPI dissolve starts after VDP settle frames");
  assert.equal(veil.animations[0].options.duration, 320);

  // Finish WAAPI dissolve -> veil removed, cleanup complete.
  veil.animations[0].finish();
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.equal(h.screen.postPlayAvPlayRevealActive, false);
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay enter works with CSS transition fallback when Web Animations API is unavailable and recovers via 900ms fallback if transitionend never fires", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: false, initialMountOpacity: "0.2" });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // Never dispatch transitionend -> 900ms safety fallback triggers cleanly.
  h.advanceTime(899);
  assert.equal(h.avPlayRectCalls.length, 0);
  h.advanceTime(1);
  h.flushRafStep(16); // opaque confirm rAF -> creates veil
  const veil = h.root.querySelector('[data-post-play-surface-veil="true"]');
  assert.ok(veil);
  h.flushRafStep(16); // veil painted -> atomic AVPlay resize
  assert.equal(h.avPlayRectCalls.length, 1);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16); // 3 settle rAFs -> CSS transition reveal with style flush
  assert.equal(veil.styleFlushHistory.length, 1, "flushes style before CSS transition");
  assert.equal(veil.styleFlushHistory[0].transition, "none");
  assert.equal(veil.styleFlushHistory[0].opacity, "1");
  assert.match(veil.style.transition, /opacity 320ms/);
  assert.equal(veil.style.opacity, "0");

  h.advanceTime(400);
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay enter proceeds immediately after 2 rAFs when overlay is already opaque", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  // 2 check rAFs + 1 confirm rAF + 1 veil-paint rAF = 4 rAFs without waiting 900ms
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  assert.equal(h.avPlayRectCalls.length, 1);
});

test("Tizen AVPlay rapid cancel before cover completes emits 0 stray setDisplayRect calls and cleans up listeners/timers", () => {
  const h = createHarness({ usingAvPlay: true, initialMountOpacity: "0.3" });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.avPlayRectCalls.length, 0);
  assert.equal(h.getPendingCounts().mountListeners, 1);

  h.advanceTime(100);
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: true,
    hasAutoPlayedTrailer: false
  });
  h.advanceTime(1200);

  assert.equal(h.avPlayRectCalls.length, 0);
  assert.equal(h.screen.postPlayAvPlayCoverActive, false);
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay return to fullscreen covers mini window with sibling veil, snaps fullscreen + clears cutout behind opaque veil, removes veil, and dissolves single overlay layer with zero seam", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });

  // Complete enter first
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  const enterVeil = h.root.querySelector('[data-post-play-surface-veil="true"]');
  enterVeil.animations[0].finish();
  assert.equal(h.avPlayRectCalls.length, 1);

  // Simulate returnToPlayerFromPostPlay rebuilding mount.innerHTML (fresh background without clip-path)
  const { newBg } = h.simulateMountInnerHtmlRerender();
  h.screen.syncPostPlayPlayerSurface({
    isVisible: false,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.postPlayMount.style.opacity, "1", "overlay held opaque during exit cover");
  assert.ok(
    String(newBg.style.clipPath).startsWith("polygon(evenodd,"),
    "freshly rendered background preserves mini cutout while exit veil fades in"
  );
  const exitVeil = h.root.querySelector('[data-post-play-surface-veil="true"]');
  assert.ok(exitVeil, "exit veil covers mini window before fullscreen resize");
  assert.equal(h.avPlayRectCalls.length, 1, "fullscreen resize waits for exit veil cover");

  // 1 rAF commits opacity 0 -> WAAPI exit cover (0 -> 1 over 140ms)
  h.flushRafStep(16);
  assert.equal(exitVeil.animations.length, 1);
  assert.equal(exitVeil.animations[0].options.duration, 140);
  exitVeil.animations[0].finish();

  // 1 confirm rAF -> atomic fullscreen setDisplayRect AND cutout cleared BEHIND opaque veil
  h.flushRafStep(16);
  assert.equal(h.avPlayRectCalls.length, 2);
  assert.deepEqual({ ...h.avPlayRectCalls[1].rect }, { x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(newBg.style.clipPath, "", "cutout cleared behind opaque veil before dissolve");
  assert.equal(exitVeil.parentNode, h.root, "veil stays opaque through VDP settle frames");

  // Mid-exit uiTick sync must not disturb exit transition.
  h.screen.syncPostPlayPlayerSurface({
    isVisible: false,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // 2 VDP settle rAFs -> veil removed cleanly and ONLY postPlayMount dissolves (single layer, zero seam).
  h.flushRafStep(16);
  h.flushRafStep(16);
  assert.equal(
    h.root.querySelector('[data-post-play-surface-veil="true"]'),
    null,
    "veil removed before single-layer dissolve"
  );
  assert.equal(h.postPlayMount.animations.length, 1);
  assert.equal(h.postPlayMount.animations[0].options.duration, 220);

  // Finish dissolve -> overlay inline styles cleared, applyAspectMode called.
  h.postPlayMount.animations[0].finish();
  assert.equal(h.aspectCalls.length, 1);
  assert.equal(newBg.style.clipPath, "");
  assert.equal(h.postPlayMount.style.opacity, "");
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay mid-dissolve mount.innerHTML re-render resumes playerWindow reveal animation smoothly instead of freezing at opacity 0", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  // 2 opaque checks + 1 confirm + 1 veil paint + 3 settle = 7 rAFs -> reveal starts
  for (let i = 0; i < 7; i++) h.flushRafStep(16);
  const veil = h.root.querySelector('[data-post-play-surface-veil="true"]');
  assert.equal(veil.animations.length, 1);

  // Advance halfway through the 320ms dissolve (160ms), then enrichment wipes mount.innerHTML
  h.advanceTime(160);
  const { newWindow } = h.simulateMountInnerHtmlRerender();
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // New playerWindow must seamlessly resume reveal animation over remaining ~160ms (not stuck at opacity 0!)
  assert.equal(newWindow.animations.length, 1, "re-rendered playerWindow resumes WAAPI reveal");
  assert.ok(newWindow.animations[0].keyframes[0].opacity > 0.4);
  assert.equal(newWindow.animations[0].keyframes[1].opacity, 1);
  assert.ok(newWindow.animations[0].options.duration <= 160);

  veil.animations[0].finish();
  assert.equal(newWindow.style.opacity, "");
  assert.equal(newWindow.style.transform, "");
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay loading state resizes behind opaque .is-loading with 0 black veil, then smoothly reveals with cloned backdrop veil when recommendation loads", () => {
  const h = createHarness({
    usingAvPlay: true,
    supportsWaapi: true,
    initialMountOpacity: "0.1",
    startInLoadingState: true
  });

  // 1) Enter while recommendation is still loading
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isLoadingRecommendation: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.avPlayRectCalls.length, 0);
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);

  // 2) Loading overlay reaches opacity=1 -> AVPlay resizes behind opaque #000 spinner, NO veil mounted
  h.setMountOpacity("1");
  h.postPlayMount.dispatchEvent({ type: "transitionend", propertyName: "opacity" });
  h.flushRafStep(16);
  assert.equal(h.avPlayRectCalls.length, 1, "resizes AVPlay once behind opaque loading screen");
  assert.equal(
    h.root.querySelector('[data-post-play-surface-veil="true"]'),
    null,
    "never mounts a black veil during .is-loading"
  );

  // 3) Recommendation arrives -> mount renders real backdrop + playerWindow -> transitions mini-loading -> mini
  const { newBg } = h.simulateMountInnerHtmlRerender();
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isLoadingRecommendation: false,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  // Cutout stays closed until backdrop veil paints (no abrupt pop-in!)
  assert.equal(newBg.style.clipPath || "", "");
  assert.equal(h.screen.postPlayAvPlayCoverActive, true);

  // 2 opaque checks + 1 confirm -> mounts backdrop veil with cloned <img>
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  const veil = h.root.querySelector('[data-post-play-surface-veil="true"]');
  assert.ok(veil, "backdrop veil mounted after loading completes");
  assert.equal(
    veil.querySelectorAll("img").length,
    1,
    "veil clones the real recommendation backdrop"
  );

  // 1 paint rAF -> punches cutout without redundant setAvPlayDisplayRect
  h.flushRafStep(16);
  assert.equal(
    h.avPlayRectCalls.length,
    1,
    "skips redundant setAvPlayDisplayRect when already at targetRect"
  );
  assert.ok(String(newBg.style.clipPath).startsWith("polygon(evenodd,"));

  // 1 settle rAF -> WAAPI dissolve starts
  h.flushRafStep(16);
  assert.equal(veil.animations.length, 1);
  veil.animations[0].finish();
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay clearInactiveState exit (empty postPlayMount) snaps fullscreen immediately with zero floating black veil", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });

  // Complete enter first
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  for (let i = 0; i < 7; i++) h.flushRafStep(16);
  h.root.querySelector('[data-post-play-surface-veil="true"]').animations[0].finish();
  assert.equal(h.avPlayRectCalls.length, 1);

  // clearInactiveState() wipes mount.innerHTML = "" BEFORE syncPostPlayPlayerSurface runs
  h.simulateClearMountInnerHtml();
  h.screen.syncPostPlayPlayerSurface({
    isVisible: false,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // Immediately restores fullscreen with 0 floating veil and 0 pending timers
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.equal(h.avPlayRectCalls.length, 2);
  assert.deepEqual({ ...h.avPlayRectCalls[1].rect }, { x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(h.aspectCalls.length, 1);
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay interrupted exit -> re-enter mini still hides playerWindow during cover (cleanup never poisons syncBackground cache)", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });

  // Complete enter
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  for (let i = 0; i < 7; i++) h.flushRafStep(16);
  h.root.querySelector('[data-post-play-surface-veil="true"]').animations[0].finish();

  // Start exit, then interrupt mid-exit by re-entering mini
  h.screen.syncPostPlayPlayerSurface({
    isVisible: false,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  h.flushRafStep(16);
  assert.equal(h.screen.postPlayAvPlayExitActive, true);

  // Interrupt exit: pretend AVPlay already returned to fullscreen before re-enter
  h.screen.postPlayPlayerSurfaceRect = { x: 0, y: 0, width: 1920, height: 1080 };
  h.setMountOpacity("0.1");
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // playerWindow MUST be hidden (opacity "0") during cover, NOT left visible by a stale cache
  const win = h.postPlayMount.querySelector(".player-post-play-player-window");
  assert.equal(win.style.opacity, "0");
  assert.equal(win.style.transform, "scale(0.96)");
  assert.equal(h.background.style.clipPath || "", "");
});

test("Tizen AVPlay dialog open during 1-rAF veil paint removes veil immediately and snaps AVPlay to mini rect behind dialog", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  // 2 opaque checks + 1 confirm -> veil mounted, AVPlay NOT resized yet (1-rAF paint window)
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  assert.ok(h.root.querySelector('[data-post-play-surface-veil="true"]'));
  assert.equal(h.avPlayRectCalls.length, 0);

  // Open synopsis dialog during the 1-rAF veil-paint window
  h.screen.postPlaySynopsisVisible = true;
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
  assert.equal(h.avPlayRectCalls.length, 1, "still snaps AVPlay to mini rect behind dialog");
  assert.deepEqual({ ...h.avPlayRectCalls[0].rect }, { x: 1274, y: 32, width: 614, height: 345 });
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("Tizen AVPlay recommendation switch mid-reveal immediately dismisses stale recommendation veil", () => {
  const h = createHarness({
    usingAvPlay: true,
    supportsWaapi: true,
    initialMountOpacity: "1",
    recommendationId: "rec-1"
  });
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  for (let i = 0; i < 7; i++) h.flushRafStep(16);
  assert.ok(h.root.querySelector('[data-post-play-surface-veil="true"]'));

  // User switches to recommendation #2 while rec-1 veil is still dissolving
  h.simulateMountInnerHtmlRerender({ nextRecommendationId: "rec-2" });
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(
    h.root.querySelector('[data-post-play-surface-veil="true"]'),
    null,
    "stale rec-1 veil dismissed immediately on rec-2 switch"
  );
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("playerScreenMethods-05 dialog open/close actions sync post-play surface immediately", () => {
  const ctx = vm.createContext({
    internals: {},
    setTimeout,
    clearTimeout
  });
  vm.runInContext(
    `${stripModule(m05Source)}\nglobalThis.m05 = createPlayerScreenMethods05();`,
    ctx
  );
  let surfaceSyncs = 0;
  const fakeScreen = Object.assign(Object.create(ctx.m05), {
    postPlaySynopsisVisible: false,
    postPlayManualDialogVisible: false,
    postPlayFocusedAction: "primary",
    postPlayRenderedSignature: "sig",
    getPostPlayState: () => ({
      isVisible: true,
      recommendation: { id: "rec-1", contentType: "movie" }
    }),
    isPostPlayManualPlayOptionEnabled: () => true,
    renderPostPlayRecommendation: () => {},
    syncPostPlayPlayerSurface: () => {
      surfaceSyncs += 1;
    },
    focusPostPlaySynopsisContent: () => {},
    clearPostPlaySynopsisScrollAnimation: () => {},
    focusPostPlayAction: () => {}
  });
  fakeScreen.invokePostPlayAction("synopsis");
  fakeScreen.invokePostPlayAction("synopsisClose");
  fakeScreen.openPostPlayManualDialog();
  fakeScreen.invokePostPlayAction("manualCancel");
  assert.equal(surfaceSyncs, 4);
});

test("Tizen AVPlay removes sibling veil immediately if a post-play dialog opens during reveal", () => {
  const h = createHarness({ usingAvPlay: true, supportsWaapi: true, initialMountOpacity: "1" });
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.flushRafStep(16);
  assert.ok(h.root.querySelector('[data-post-play-surface-veil="true"]'));

  h.screen.postPlaySynopsisVisible = true;
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.root.querySelector('[data-post-play-surface-veil="true"]'), null);
});

test("Tizen AVPlay reduced-motion snaps immediately with 0 transition timers", () => {
  const h = createHarness({ usingAvPlay: true, reducedMotion: true });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.avPlayRectCalls.length, 1);
  assert.deepEqual({ ...h.avPlayRectCalls[0].rect }, { x: 1274, y: 32, width: 614, height: 345 });
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0, mountListeners: 0 });
});

test("HTML <video> post-play transition anchors clock on frame 1 and animates via GPU translate3d/scale without mid-tween layout mutations", () => {
  const h = createHarness({ usingAvPlay: false });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  // Initial lock at fullscreen 1920x1080
  assert.equal(h.video.style.width, "1920px");
  assert.equal(h.video.style.height, "1080px");
  assert.equal(h.video.style.transformOrigin, "0 0");

  // Even after a 150ms mount stall before frame 1, frame 1 anchors startedAt at progress 0 (no frame-1 jump).
  h.flushRafStep(150);
  assert.equal(h.video.style.transform, "translate3d(0px, 0px, 0) scale(1, 1)");

  // Mid-tween rAF frames update transform only, keeping width/height untouched.
  h.flushRafStep(100);
  assert.match(h.video.style.transform, /^translate3d\(/);
  assert.match(h.video.style.transform, /scale\(/);
  assert.equal(h.video.style.width, "1920px");

  // Final frame settles to exact mini rect and clears transform.
  h.flushRafStep(420);
  assert.equal(h.video.style.left, "1274px");
  assert.equal(h.video.style.top, "32px");
  assert.equal(h.video.style.width, "614px");
  assert.equal(h.video.style.height, "345px");
  assert.equal(h.video.style.transform, "none");
});
