import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

const [m28Source, m29Source] = await Promise.all([
  readFile(new URL("./playerScreenMethods-28-unbind-video-events.js", import.meta.url), "utf8"),
  readFile(
    new URL("./playerScreenMethods-29-sync-post-play-player-surface.js", import.meta.url),
    "utf8"
  )
]);

function makeFakeElement(tagName = "div", className = "") {
  const attrs = new Map();
  const children = [];
  const classSet = new Set(className ? className.split(/\s+/).filter(Boolean) : []);
  const el = {
    tagName: tagName.toUpperCase(),
    style: {},
    children,
    parentNode: null,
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
      const clone = makeFakeElement(tagName, Array.from(classSet).join(" "));
      for (const [k, v] of attrs.entries()) clone.setAttribute(k, v);
      Object.assign(clone.style, el.style);
      if (deep) {
        for (const c of children) clone.appendChild(c.cloneNode(true));
      }
      return clone;
    },
    querySelector: (selector) => {
      const walk = (node) => {
        for (const child of node.children) {
          if (
            selector === '[data-post-play-surface-veil="true"]' &&
            child.getAttribute("data-post-play-surface-veil") === "true"
          ) {
            return child;
          }
          if (selector.startsWith(".") && child.classList.contains(selector.slice(1))) {
            return child;
          }
          const nested = walk(child);
          if (nested) return nested;
        }
        return null;
      };
      return walk(el);
    }
  };
  return el;
}

function createHarness({ usingAvPlay = true, reducedMotion = false } = {}) {
  let nowMs = 0;
  let nextTimerId = 1;
  let nextRafId = 1;
  const timers = new Map();
  const rafs = new Map();
  const avPlayRectCalls = [];
  const aspectCalls = [];

  const postPlayMount = makeFakeElement("div", "player-post-play-recommendation");
  const background = makeFakeElement("div", "player-post-play-background");
  const backdrop = makeFakeElement("div", "player-post-play-backdrop");
  const scrim = makeFakeElement("div", "player-post-play-scrim");
  background.appendChild(backdrop);
  background.appendChild(scrim);
  const playerWindow = makeFakeElement("button", "player-post-play-player-window");
  postPlayMount.appendChild(background);
  postPlayMount.appendChild(playerWindow);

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
    performance: { now: () => nowMs },
    Date: { now: () => nowMs },
    CSS: { supports: () => true },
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
      createElement: (tag) => makeFakeElement(tag),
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
    uiRefs: { postPlay: postPlayMount, root: makeFakeElement("div") },
    aspectDisplayMethod: "PLAYER_DISPLAY_MODE_LETTER_BOX",
    postPlayPlayerSurfaceStateKey: "",
    postPlayPlayerSurfaceAnimationFrame: null,
    postPlayPlayerSurfaceAnimationUsesRaf: false,
    postPlayPlayerSurfaceRect: null,
    postPlayAvPlayTransitionTimer: null,
    postPlayAvPlayRevealTimer: null,
    postPlayAvPlayRevealFrame: null,
    postPlayAvPlayCoverActive: false,
    postPlayAvPlayActiveVeil: null,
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

  return {
    screen,
    postPlayMount,
    background,
    video,
    avPlayRectCalls,
    aspectCalls,
    advanceTime,
    flushRafStep,
    getPendingCounts: () => ({ timers: timers.size, rafs: rafs.size })
  };
}

test("Tizen AVPlay enter uses 0 setDisplayRect calls during 360ms cover, then 1 hidden resize + double-rAF cloned-backdrop veil reveal", () => {
  const h = createHarness({ usingAvPlay: true });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });

  // Cover phase: 0 hardware resize calls, cutout held off, corner border hidden.
  assert.equal(h.avPlayRectCalls.length, 0);
  assert.equal(h.screen.postPlayAvPlayCoverActive, true);
  assert.equal(h.background.style.clipPath || "", "");
  assert.equal(h.postPlayMount.querySelector(".player-post-play-player-window").style.opacity, "0");

  // Advance past 360ms cover -> single hidden setDisplayRect + cutout + veil created at opacity 1.
  h.advanceTime(360);
  assert.equal(h.avPlayRectCalls.length, 1);
  assert.deepEqual({ ...h.avPlayRectCalls[0].rect }, { x: 1274, y: 32, width: 614, height: 345 });
  assert.equal(h.avPlayRectCalls[0].opts.honorRect, true);
  assert.equal(h.screen.postPlayAvPlayCoverActive, false);
  assert.ok(String(h.background.style.clipPath).startsWith("polygon(evenodd,"));

  const veil = h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]');
  assert.ok(veil, "veil should exist during reveal");
  assert.equal(veil.style.opacity, "1");
  assert.ok(veil.querySelector(".player-post-play-backdrop"), "veil clones backdrop");

  // Simulate mid-reveal mount.innerHTML re-render detaching veil -> sync re-attaches it.
  veil.remove();
  assert.equal(h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]'), null);
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.ok(
    h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]'),
    "active veil is re-attached"
  );

  // 1st rAF commits initial opacity: 1; 2nd rAF starts opacity 1 -> 0 reveal transition.
  h.flushRafStep(16);
  assert.equal(veil.style.opacity, "1");
  h.flushRafStep(16);
  assert.equal(veil.style.opacity, "0");
  assert.equal(h.postPlayMount.querySelector(".player-post-play-player-window").style.opacity, "1");
  h.advanceTime(330);
  assert.equal(h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]'), null);
});

test("Tizen AVPlay rapid cancel before cover completes emits 0 stray setDisplayRect calls and cleans up", () => {
  const h = createHarness({ usingAvPlay: true });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  assert.equal(h.avPlayRectCalls.length, 0);

  // Trailer takes over / hidden before 240ms expires.
  h.advanceTime(100);
  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: true,
    hasAutoPlayedTrailer: false
  });
  h.advanceTime(300);

  assert.equal(h.avPlayRectCalls.length, 0);
  assert.equal(h.screen.postPlayAvPlayCoverActive, false);
  assert.equal(h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]'), null);
});

test("Tizen AVPlay return to fullscreen covers mini window first, then issues 1 fullscreen setDisplayRect + applyAspectMode", () => {
  const h = createHarness({ usingAvPlay: true });

  h.screen.syncPostPlayPlayerSurface({
    isVisible: true,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  h.advanceTime(360);
  h.flushRafStep(16);
  h.flushRafStep(16);
  h.advanceTime(330);
  assert.equal(h.avPlayRectCalls.length, 1);

  h.screen.syncPostPlayPlayerSurface({
    isVisible: false,
    isTrailerPlaying: false,
    hasAutoPlayedTrailer: false
  });
  const veil = h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]');
  assert.ok(veil, "exit veil covers mini window before fullscreen resize");
  assert.equal(h.avPlayRectCalls.length, 1, "fullscreen resize waits for exit veil cover");

  h.flushRafStep(16);
  assert.equal(veil.style.opacity, "0");
  h.flushRafStep(16);
  assert.equal(veil.style.opacity, "1");
  h.advanceTime(190);

  assert.equal(h.avPlayRectCalls.length, 2);
  assert.deepEqual({ ...h.avPlayRectCalls[1].rect }, { x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(h.aspectCalls.length, 1);
  assert.equal(h.postPlayMount.querySelector('[data-post-play-surface-veil="true"]'), null);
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
  assert.deepEqual(h.getPendingCounts(), { timers: 0, rafs: 0 });
});

test("HTML <video> post-play transition animates via GPU translate3d/scale without mid-tween layout mutations", () => {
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

  // Mid-tween rAF frames update transform only, keeping width/height untouched.
  h.flushRafStep(16);
  h.flushRafStep(100);
  assert.match(h.video.style.transform, /^translate3d\(/);
  assert.match(h.video.style.transform, /scale\(/);
  assert.equal(h.video.style.width, "1920px");

  // Final frame settles to exact mini rect and clears transform.
  h.flushRafStep(400);
  assert.equal(h.video.style.left, "1274px");
  assert.equal(h.video.style.top, "32px");
  assert.equal(h.video.style.width, "614px");
  assert.equal(h.video.style.height, "345px");
  assert.equal(h.video.style.transform, "none");
});
