import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {
  createHomeRowWindow,
  getHomeTrackScrollLeft,
  HOME_ROW_IMMEDIATE_AHEAD,
  HOME_ROW_IMMEDIATE_BEHIND,
  HOME_ROW_LOOKAHEAD_QUIET_MS,
  HOME_ROW_PARKED_CLASS,
  HOME_ROW_WINDOW_AHEAD,
  HOME_ROW_WINDOW_BEHIND,
  HOME_ROW_WINDOW_SELECTOR
} from "./homeRowWindow.js";

function createInstrumentedSection(
  index,
  { height = 392, gap = 48, getScrollTop = () => 0, onOp = null, initialTrackScrollLeft = 0 } = {}
) {
  const classes = new Set(["home-row", "home-modern-row"]);
  const stats = {
    classAdd: 0,
    classRemove: 0,
    styleHeightWrites: 0,
    rectReads: 0,
    trackQsaCalls: 0,
    scrollLeftReads: 0
  };
  let heightValue = "";
  let focused = false;
  let trackScrollLeftValue = initialTrackScrollLeft;
  const stride = height + gap;

  const track = {
    isConnected: true,
    get scrollLeft() {
      stats.scrollLeftReads += 1;
      onOp?.("read:scrollLeft", index);
      return trackScrollLeftValue;
    },
    set scrollLeft(next) {
      trackScrollLeftValue = Number(next || 0);
    },
    closest: null
  };

  let tracks = [track];

  const section = {
    index,
    isConnected: true,
    offsetHeight: height,
    dataset: { rowKey: `row-${index}` },
    style: {
      get height() {
        return heightValue;
      },
      set height(next) {
        stats.styleHeightWrites += 1;
        onOp?.("write:height", index);
        heightValue = String(next);
      }
    },
    classList: {
      add(name) {
        stats.classAdd += 1;
        onOp?.(`write:add:${name}`, index);
        classes.add(name);
      },
      remove(name) {
        stats.classRemove += 1;
        onOp?.(`write:remove:${name}`, index);
        classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      }
    },
    getBoundingClientRect() {
      stats.rectReads += 1;
      onOp?.("read:rect", index);
      const top = 500 + index * stride - getScrollTop();
      return { top, bottom: top + height, height };
    },
    querySelector(sel) {
      return sel === ".focused" && focused ? {} : null;
    },
    querySelectorAll(sel) {
      if (sel === ".home-track") {
        stats.trackQsaCalls += 1;
        return tracks;
      }
      return [];
    },
    previousElementSibling: null,
    nextElementSibling: null,
    setFocused(value) {
      focused = Boolean(value);
    },
    track,
    setTracks(nextTracks) {
      tracks = nextTracks;
    },
    stats
  };
  track.closest = (sel) =>
    sel === `.${HOME_ROW_PARKED_CLASS}` && classes.has(HOME_ROW_PARKED_CLASS) ? section : null;
  section.closest = (sel) => (sel === HOME_ROW_WINDOW_SELECTOR ? section : section);

  const card = {
    closest(sel) {
      return sel === HOME_ROW_WINDOW_SELECTOR ? section : section;
    }
  };
  section.card = card;
  return section;
}

function createLargeScaleHarness(count = 200) {
  let scrollTop = 0;
  let opLog = [];
  const onOp = (op, idx) => {
    opLog.push({ op, idx });
  };
  const rows = Array.from({ length: count }, (_, i) =>
    createInstrumentedSection(i, { getScrollTop: () => scrollTop, onOp })
  );
  for (let i = 0; i < count; i += 1) {
    rows[i].previousElementSibling = i > 0 ? rows[i - 1] : null;
    rows[i].nextElementSibling = i < count - 1 ? rows[i + 1] : null;
  }

  let now = 1000;
  let timerSeq = 0;
  const timers = new Map();
  const docListeners = new Map();
  const rootListeners = new Map();
  const rootClasses = new Set();
  const ioStats = {
    constructed: 0,
    observeCalls: 0,
    unobserveCalls: 0,
    disconnectCalls: 0,
    instances: []
  };

  class FakeIntersectionObserver {
    constructor(callback, options) {
      ioStats.constructed += 1;
      this.callback = callback;
      this.options = options;
      this.targets = new Set();
      this.connected = true;
      ioStats.instances.push(this);
    }
    observe(target) {
      ioStats.observeCalls += 1;
      this.targets.add(target);
    }
    unobserve(target) {
      ioStats.unobserveCalls += 1;
      this.targets.delete(target);
    }
    disconnect() {
      ioStats.disconnectCalls += 1;
      this.connected = false;
    }
  }

  const root = {
    clientHeight: 580,
    getBoundingClientRect: () => ({ top: 500, bottom: 1080, height: 580 }),
    classList: {
      contains: (name) => rootClasses.has(name),
      add: (name) => rootClasses.add(name),
      remove: (name) => rootClasses.delete(name)
    },
    addEventListener(type, fn, opts) {
      rootListeners.set(type, { fn, opts });
    },
    removeEventListener(type, fn) {
      const entry = rootListeners.get(type);
      if (entry && entry.fn === fn) {
        rootListeners.delete(type);
      }
    }
  };

  const scope = {
    Date: { now: () => now },
    document: {
      addEventListener(type, fn, opts) {
        docListeners.set(type, { fn, opts });
      },
      removeEventListener(type, fn, opts) {
        const entry = docListeners.get(type);
        if (entry && entry.fn === fn && entry.opts?.capture === opts?.capture) {
          docListeners.delete(type);
        }
      }
    },
    setTimeout(fn) {
      const id = ++timerSeq;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    IntersectionObserver: FakeIntersectionObserver
  };

  const rowWindow = createHomeRowWindow({ root, selector: HOME_ROW_WINDOW_SELECTOR, scope });
  rowWindow.observe(rows);

  const resetRowStats = () => {
    opLog = [];
    rows.forEach((row) => {
      row.stats.classAdd = 0;
      row.stats.classRemove = 0;
      row.stats.styleHeightWrites = 0;
      row.stats.rectReads = 0;
      row.stats.trackQsaCalls = 0;
      row.stats.scrollLeftReads = 0;
    });
  };

  const getTotals = () =>
    rows.reduce(
      (acc, row) => {
        acc.classAdd += row.stats.classAdd;
        acc.classRemove += row.stats.classRemove;
        acc.styleHeightWrites += row.stats.styleHeightWrites;
        acc.rectReads += row.stats.rectReads;
        acc.trackQsaCalls += row.stats.trackQsaCalls;
        acc.scrollLeftReads += row.stats.scrollLeftReads;
        return acc;
      },
      {
        classAdd: 0,
        classRemove: 0,
        styleHeightWrites: 0,
        rectReads: 0,
        trackQsaCalls: 0,
        scrollLeftReads: 0
      }
    );

  const countPostWriteReads = () => {
    let sawWrite = false;
    let postWriteReads = 0;
    for (let i = 0; i < opLog.length; i += 1) {
      const { op } = opLog[i];
      if (op.startsWith("write:")) {
        sawWrite = true;
      } else if (sawWrite && op.startsWith("read:")) {
        postWriteReads += 1;
      }
    }
    return postWriteReads;
  };

  const getUnparkedIndices = () =>
    rows.filter((row) => !row.classList.contains(HOME_ROW_PARKED_CLASS)).map((row) => row.index);

  const expectedWindow = (idx) => {
    const start = Math.max(0, idx - HOME_ROW_WINDOW_BEHIND);
    const end = Math.min(count - 1, idx + HOME_ROW_WINDOW_AHEAD);
    const out = [];
    for (let i = start; i <= end; i += 1) {
      out.push(i);
    }
    return out;
  };

  const expectedImmediateWindow = (idx) => {
    const start = Math.max(0, idx - HOME_ROW_IMMEDIATE_BEHIND);
    const end = Math.min(count - 1, idx + HOME_ROW_IMMEDIATE_AHEAD);
    const out = [];
    for (let i = start; i <= end; i += 1) {
      out.push(i);
    }
    return out;
  };

  const flushTimers = () => {
    const callbacks = Array.from(timers.values());
    timers.clear();
    callbacks.forEach((fn) => fn());
  };

  return {
    rows,
    rowWindow,
    root,
    rootClasses,
    rootListeners,
    docListeners,
    ioStats,
    timers,
    flushTimers,
    getNow: () => now,
    setScrollTop: (value) => {
      scrollTop = value;
    },
    setNow: (value) => {
      now = value;
    },
    resetRowStats,
    getTotals,
    getOpLog: () => opLog.slice(),
    countPostWriteReads,
    getUnparkedIndices,
    expectedWindow,
    expectedImmediateWindow
  };
}

test("200-row Modern Home vertical walk uses O(1) park/unpark mutations, zero track QSA, zero post-write reads, and staged [idx-1, idx+2] -> [idx-3, idx+4] window", () => {
  const h = createLargeScaleHarness(200);

  // Initial observe(200) keeps [0..4] active and parks [5..199] without creating an IO over 200 targets
  // and without reading scrollLeft/rects after any DOM write.
  assert.deepEqual(h.getUnparkedIndices(), [0, 1, 2, 3, 4]);
  assert.equal(h.countPostWriteReads(), 0, "initial observe must read before any DOM writes");
  assert.equal(h.ioStats.constructed, 0, "index-window mode skips 200-target IntersectionObserver");
  assert.equal(h.ioStats.disconnectCalls, 0);

  // Walk down 0 -> 199 via ensureReady(card) + quiet lookahead flush + idempotent focusSection(section).
  let t = 2000;
  for (let idx = 0; idx < 200; idx += 1) {
    t += 750;
    h.setNow(t);
    h.resetRowStats();
    h.rowWindow.ensureReady(h.rows[idx].card);
    const stepTotals = h.getTotals();

    assert.equal(
      stepTotals.trackQsaCalls,
      0,
      `step down idx=${idx}: zero querySelectorAll('.home-track') during steady stepping`
    );
    assert.equal(
      h.countPostWriteReads(),
      0,
      `step down idx=${idx}: zero post-write scrollLeft/rect reads`
    );
    assert.ok(
      stepTotals.classAdd <= 1,
      `step down idx=${idx}: expected <= 1 park, got ${stepTotals.classAdd}`
    );
    // Steady 750ms stepping: immediate [idx-1, idx+2] is already unparked from prior quiet flush!
    assert.equal(
      stepTotals.classRemove,
      0,
      `step down idx=${idx}: expected 0 sync unparks when prior quiet lookahead flushed`
    );
    assert.ok(
      stepTotals.styleHeightWrites <= 2,
      `step down idx=${idx}: expected <= 2 style.height writes, got ${stepTotals.styleHeightWrites}`
    );
    assert.ok(
      stepTotals.rectReads <= 1,
      `step down idx=${idx}: expected <= 1 rect read, got ${stepTotals.rectReads}`
    );
    for (const visIdx of h.expectedImmediateWindow(idx)) {
      assert.equal(
        h.rows[visIdx].classList.contains(HOME_ROW_PARKED_CLASS),
        false,
        `step down idx=${idx}: immediate visible row ${visIdx} must be unparked synchronously`
      );
    }
    if (idx + HOME_ROW_WINDOW_AHEAD < 200 && idx > 0) {
      assert.equal(
        h.rows[idx + HOME_ROW_WINDOW_AHEAD].classList.contains(HOME_ROW_PARKED_CLASS),
        true,
        `step down idx=${idx}: distant lookahead row ${idx + HOME_ROW_WINDOW_AHEAD} deferred until quiet`
      );
    }

    // Calling focusSection for the same row in the same focusNode pass is a 0-mutation no-op.
    h.resetRowStats();
    assert.equal(h.rowWindow.focusSection(h.rows[idx]), false);
    assert.deepEqual(h.getTotals(), {
      classAdd: 0,
      classRemove: 0,
      styleHeightWrites: 0,
      rectReads: 0,
      trackQsaCalls: 0,
      scrollLeftReads: 0
    });

    // After >= 450ms quiet, deferred distant lookahead [idx+3, idx+4] unparks cleanly.
    h.setNow(t + HOME_ROW_LOOKAHEAD_QUIET_MS);
    h.flushTimers();
    assert.deepEqual(
      h.getUnparkedIndices(),
      h.expectedWindow(idx),
      `step down idx=${idx}: exact active window [idx-3, idx+4] after quiet flush`
    );
  }

  // Walk back up 199 -> 0 via focusSection(row).
  for (let idx = 199; idx >= 0; idx -= 1) {
    t += 750;
    h.setNow(t);
    h.resetRowStats();
    h.rowWindow.focusSection(h.rows[idx]);
    const stepTotals = h.getTotals();

    assert.equal(stepTotals.trackQsaCalls, 0);
    assert.equal(h.countPostWriteReads(), 0);
    assert.ok(
      stepTotals.classAdd <= 1 && stepTotals.classRemove <= 1,
      `step up idx=${idx}: expected <= 1 park & <= 1 unpark, got add=${stepTotals.classAdd} rem=${stepTotals.classRemove}`
    );
    h.setNow(t + HOME_ROW_LOOKAHEAD_QUIET_MS);
    h.flushTimers();
    assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(idx));
  }

  assert.equal(
    h.ioStats.disconnectCalls,
    0,
    "ensureReady/focusSection must never trigger IO disconnect storms"
  );
  assert.equal(h.ioStats.observeCalls, 0, "must never re-observe 200 rows during vertical walk");

  // Large jump 0 -> 150 synchronously unparks ONLY immediate [149..152] (4 rows) and parks
  // leaving [0..4] (5 rows) in read-before-write order; distant [147, 148, 153, 154] flush after quiet.
  t += 750;
  h.setNow(t);
  h.resetRowStats();
  assert.equal(h.rowWindow.focusSection(h.rows[150]), true);
  const jumpTotals = h.getTotals();
  assert.equal(jumpTotals.classRemove, 4, "jump immediately unparks [idx-1, idx+2]");
  assert.equal(jumpTotals.classAdd, 5, "jump parks leaving [0..4]");
  assert.equal(jumpTotals.trackQsaCalls, 0);
  assert.equal(h.countPostWriteReads(), 0, "jump must read scrollLeft/height before any writes");
  assert.deepEqual(h.getUnparkedIndices(), [149, 150, 151, 152]);

  // Before 450ms quiet, distant lookahead stays parked.
  h.setNow(t + HOME_ROW_LOOKAHEAD_QUIET_MS - 10);
  h.flushTimers();
  assert.deepEqual(h.getUnparkedIndices(), [149, 150, 151, 152]);

  // At >= 450ms quiet, distant lookahead [147, 148, 153, 154] unparks.
  h.setNow(t + HOME_ROW_LOOKAHEAD_QUIET_MS);
  h.flushTimers();
  assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(150));

  h.rowWindow.destroy();
});

test("200-row index window defers parking and distant lookahead unparking during keydown quiet window and camera scroll", () => {
  const h = createLargeScaleHarness(200);
  const keydown = h.docListeners.get("keydown");
  assert.ok(keydown, "keydown listener must be attached in index-window mode");

  // Step to idx=5 while inside keydown quiet window (t=1000..1050).
  h.setNow(1000);
  keydown.fn();
  h.setNow(1050);

  // Move 0 -> 1 -> 2 -> 3 -> 4 -> 5 during quiet window.
  for (let idx = 1; idx <= 5; idx += 1) {
    h.rowWindow.focusSection(h.rows[idx]);
  }
  // Immediate [4, 5, 6, 7] were unparked synchronously; distant lookahead [8, 9] and leaving [0, 1] are deferred!
  assert.equal(h.rows[7].classList.contains(HOME_ROW_PARKED_CLASS), false);
  assert.equal(
    h.rows[8].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "distant lookahead row idx+3 deferred mid-keydown"
  );
  assert.equal(
    h.rows[9].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "distant lookahead row idx+4 deferred mid-keydown"
  );
  assert.equal(
    h.rows[0].classList.contains(HOME_ROW_PARKED_CLASS),
    false,
    "leaving row 0 deferred mid-keydown"
  );
  assert.equal(
    h.rows[1].classList.contains(HOME_ROW_PARKED_CLASS),
    false,
    "leaving row 1 deferred mid-keydown"
  );
  assert.equal(h.timers.size, 1);

  // Reversing back to idx=4 brings row 1 back inside [1..8], canceling its deferred park!
  h.rowWindow.focusSection(h.rows[4]);
  h.setNow(1400); // >= 395ms keydown quiet elapsed (parks flush), 350ms < 450ms lookahead quiet
  h.flushTimers();
  assert.equal(
    h.rows[0].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "row 0 parked on quiet flush"
  );
  assert.equal(
    h.rows[1].classList.contains(HOME_ROW_PARKED_CLASS),
    false,
    "row 1 stayed unparked after reversal"
  );
  assert.equal(
    h.rows[8].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "lookahead row 8 waits for full 450ms quiet"
  );
  assert.equal(h.timers.size, 1, "poll timer stays armed for pending lookahead");

  // At t=1500 (>= 450ms after t=1050 focusSection), distant lookahead flushes cleanly.
  h.setNow(1500);
  h.flushTimers();
  assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(4));

  // Verify camera scroll also defers both parking and distant lookahead until scroll class clears.
  h.rootClasses.add("is-camera-scrolling");
  h.setNow(2000);
  h.rowWindow.focusSection(h.rows[5]);
  assert.equal(h.rows[7].classList.contains(HOME_ROW_PARKED_CLASS), false);
  assert.equal(
    h.rows[9].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "lookahead row 9 deferred while camera scrolling"
  );
  assert.equal(
    h.rows[1].classList.contains(HOME_ROW_PARKED_CLASS),
    false,
    "park deferred while camera scrolling"
  );
  h.rootClasses.delete("is-camera-scrolling");
  h.setNow(2000 + HOME_ROW_LOOKAHEAD_QUIET_MS);
  h.resetRowStats();
  h.flushTimers();
  assert.equal(
    h.countPostWriteReads(),
    0,
    "deferred flush reads parks before any lookahead unparks"
  );
  assert.equal(
    h.rows[1].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "row 1 parked once camera scroll ends"
  );
  assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(5));

  h.rowWindow.destroy();
  assert.equal(h.docListeners.has("keydown"), false);
  assert.equal(h.rootListeners.has("wheel"), false);
});

test("ensureRowKeysReady wakes targeted row in O(1) without IO storms and wheel fallback reconnects lazily", () => {
  const h = createLargeScaleHarness(200);
  h.resetRowStats();

  assert.equal(h.rowWindow.ensureRowKeysReady(["row-120"]), true);
  assert.equal(h.rows[120].classList.contains(HOME_ROW_PARKED_CLASS), false);
  assert.equal(h.ioStats.disconnectCalls, 0);
  assert.equal(h.getTotals().classRemove, 1);

  // Moving D-pad focus cleanly re-parks the out-of-window row-120.
  h.rowWindow.focusSection(h.rows[1]);
  assert.equal(h.rows[120].classList.contains(HOME_ROW_PARKED_CLASS), true);

  // Native wheel scrolling lazily connects IO and unparks distant rows;
  // subsequent D-pad focusSection disconnects IO AND re-parks wheel-unparked rows (zero leak).
  const wheel = h.rootListeners.get("wheel");
  assert.ok(wheel, "wheel fallback listener attached on root");
  wheel.fn();
  assert.equal(h.ioStats.constructed, 1);
  assert.equal(h.ioStats.instances[0].connected, true);

  h.ioStats.instances[0].callback([
    { target: h.rows[80], isIntersecting: true, boundingClientRect: { height: 392 } },
    { target: h.rows[81], isIntersecting: true, boundingClientRect: { height: 392 } }
  ]);
  assert.equal(h.rows[80].classList.contains(HOME_ROW_PARKED_CLASS), false);
  assert.equal(h.rows[81].classList.contains(HOME_ROW_PARKED_CLASS), false);

  h.setNow(3000);
  h.rowWindow.focusSection(h.rows[2]);
  assert.equal(h.ioStats.instances[0].connected, false);
  assert.equal(
    h.rows[80].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "wheel-unparked row 80 re-parked when D-pad resumes"
  );
  assert.equal(
    h.rows[81].classList.contains(HOME_ROW_PARKED_CLASS),
    true,
    "wheel-unparked row 81 re-parked when D-pad resumes"
  );
  h.setNow(3000 + HOME_ROW_LOOKAHEAD_QUIET_MS);
  h.flushTimers();
  assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(2));

  h.rowWindow.destroy();
});

test("syncToViewport uses O(log N) binary search for held-key fast scroll and immediate landing", () => {
  const h = createLargeScaleHarness(200);
  h.rootClasses.add("is-camera-scrolling");

  // Fast-scroll viewport directly to row 120 (stride = 392 + 48 = 440px).
  h.setScrollTop(120 * 440);
  h.resetRowStats();
  assert.equal(h.rowWindow.syncToViewport(), true);
  assert.ok(
    h.getTotals().rectReads <= 10,
    `binary search must read <= 10 rects for 200 rows, got ${h.getTotals().rectReads}`
  );
  // Immediate visible window [119..122] unparked synchronously; distant lookahead and leaving [0..4] deferred during camera scroll.
  for (let i = 119; i <= 122; i += 1) {
    assert.equal(
      h.rows[i].classList.contains(HOME_ROW_PARKED_CLASS),
      false,
      `immediate visible row ${i} must be unparked during fast scroll`
    );
  }
  assert.equal(h.rows[117].classList.contains(HOME_ROW_PARKED_CLASS), true);
  assert.equal(h.rows[124].classList.contains(HOME_ROW_PARKED_CLASS), true);
  assert.equal(h.rows[0].classList.contains(HOME_ROW_PARKED_CLASS), false);

  // Land at row 160 with { immediate: true } -> unparks [157..164] and parks leaving rows immediately (read-before-write).
  h.setScrollTop(160 * 440);
  h.resetRowStats();
  assert.equal(h.rowWindow.syncToViewport({ immediate: true }), true);
  assert.equal(h.countPostWriteReads(), 0, "immediate syncToViewport must read before writing");
  assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(160));
  assert.equal(h.ioStats.disconnectCalls, 0);

  h.rowWindow.destroy();
});

test("<= 8 rows stay in IO mode across focusSection and observe without mode flip-flopping", () => {
  const h = createLargeScaleHarness(5);
  assert.equal(h.ioStats.constructed, 1, "small list starts in IO mode");
  assert.equal(h.ioStats.disconnectCalls, 0);

  // Park all 5 rows via IO, then focusSection(rows[2]) keeps IO connected and unparks neighbors.
  h.ioStats.instances[0].callback(
    h.rows.map((target) => ({ target, isIntersecting: false, boundingClientRect: { height: 392 } }))
  );
  assert.deepEqual(h.getUnparkedIndices(), []);

  assert.equal(h.rowWindow.focusSection(h.rows[2]), true);
  assert.deepEqual(h.getUnparkedIndices(), [1, 2, 3]);
  assert.equal(h.ioStats.disconnectCalls, 0, "focusSection must not disconnect IO for <= 8 rows");
  assert.equal(h.ioStats.instances[0].connected, true);

  // Repeated observe() + focusSection() cycles must not reconnect or recreate IO.
  h.rowWindow.observe(h.rows);
  h.rowWindow.focusSection(h.rows[3]);
  h.rowWindow.observe(h.rows);
  assert.equal(h.ioStats.constructed, 1);
  assert.equal(h.ioStats.disconnectCalls, 0);
  assert.equal(h.ioStats.instances[0].connected, true);

  h.rowWindow.destroy();
});

test("SearchScreen.renderLoading syncs sidebar state classes after :has() removal", async () => {
  const searchSrc = await readFile(
    new URL("../search/searchScreenMethods-01-get-route-state-key.js", import.meta.url),
    "utf8"
  );
  const loadingBlock = searchSrc.match(/renderLoading\(\)\s*\{[\s\S]*?\n\s{4}\},/)?.[0] || "";
  assert.match(loadingBlock, /syncSidebarStateClasses\(this\.container\)/);
});

test("191-row CSS containment, :has() removal, and block vertical row layout invariants", async () => {
  const [css07, css08, css14, css17] = await Promise.all([
    readFile(new URL("../../../../css/components-07.css", import.meta.url), "utf8"),
    readFile(new URL("../../../../css/components-08.css", import.meta.url), "utf8"),
    readFile(new URL("../../../../css/components-14.css", import.meta.url), "utf8"),
    readFile(new URL("../../../../css/components-17.css", import.meta.url), "utf8")
  ]);

  assert.doesNotMatch(css07, /\.home-shell:has\(/);
  assert.match(css07, /\.home-shell\.has-expanded-sidebar::before\s*\{[^}]*opacity:\s*1;/);

  assert.doesNotMatch(css08, /\.home-shell:has\(/);
  assert.match(
    css08,
    /\.home-shell\.has-collapsible-sidebar\s+\.home-main\s*\{[^}]*margin-left:\s*0;/
  );

  const rowRule14 = css14.match(/\.home-screen-shell \.home-row \{[^}]*\}/)?.[0] || "";
  assert.match(rowRule14, /contain:\s*layout style;/);
  assert.doesNotMatch(rowRule14, /contain:[^;]*paint/);

  const parkedRule14 =
    css14.match(
      /\.home-screen-shell \.home-row\.home-row-parked,\s*\.home-screen-shell \.home-grid-section\.home-row-parked(?:,\s*\.search-results-row\.home-row-parked)? \{[^}]*\}/
    )?.[0] || "";
  assert.match(parkedRule14, /contain:\s*strict;/);
  assert.match(parkedRule14, /content-visibility:\s*hidden;/);

  const scrollRule17 =
    css17.match(
      /\.home-screen-shell\.home-layout-modern \.home-modern-rows-scroll \{[^}]*\}/
    )?.[0] || "";
  assert.match(scrollRule17, /display:\s*block;/);
  assert.doesNotMatch(scrollRule17, /display:\s*flex;/);

  const catalogsRule17 =
    css17.match(/\.home-screen-shell\.home-layout-modern \.home-modern-catalogs \{[^}]*\}/)?.[0] ||
    "";
  assert.match(catalogsRule17, /display:\s*block;/);
  assert.doesNotMatch(catalogsRule17, /display:\s*flex;/);

  const modernRowRule17 =
    css17.match(/\.home-screen-shell\.home-layout-modern \.home-row \{[^}]*\}/)?.[0] || "";
  assert.match(modernRowRule17, /margin-bottom:\s*48px;/);
  assert.match(
    css17,
    /\.home-screen-shell\.home-layout-modern \.home-modern-catalogs > \.home-row:last-child\s*\{[^}]*margin-bottom:\s*0;/
  );
  assert.match(
    css17,
    /\.home-screen-shell\.home-layout-modern\.home-modern-landscape-posters \.home-row-continue\s*\{[^}]*margin-bottom:\s*66px;/
  );
});

test("homeRowWindow caches .home-track via WeakMap, preserves scrolled offsets, skips unscrolled writes, and invalidates disconnected tracks", () => {
  const h = createLargeScaleHarness(16);

  // Row 0 is scrolled to 420px; row 1 stays at 0px.
  h.rows[0].track.scrollLeft = 420;
  h.rows[1].track.scrollLeft = 0;

  // Jump to row 10 -> parks rows 0..4 (read-before-write) with zero querySelectorAll('.home-track').
  h.resetRowStats();
  h.rowWindow.focusSection(h.rows[10]);
  assert.equal(h.getTotals().trackQsaCalls, 0, "must use cached tracks during parking");
  assert.equal(h.countPostWriteReads(), 0, "must read scrollLeft/height before unpark/park writes");

  // Row 0 preserved 420 even when parked track reads 0; row 1 did not attach an expando.
  h.rows[0].track.scrollLeft = 0;
  assert.equal(getHomeTrackScrollLeft(h.rows[0].track), 420);
  assert.equal("__nuvioParkedScrollLeft" in h.rows[1].track, false);

  // Unpark row 0 via jump back -> replace track (old track disconnected) -> re-park refreshes cache once.
  h.rowWindow.focusSection(h.rows[0]);
  assert.equal(h.rows[0].classList.contains(HOME_ROW_PARKED_CLASS), false);
  h.rows[0].track.isConnected = false;
  let replacementScrollLeft = 640;
  const replacementTrack = {
    isConnected: true,
    get scrollLeft() {
      return replacementScrollLeft;
    },
    set scrollLeft(next) {
      replacementScrollLeft = Number(next || 0);
    },
    closest: (sel) =>
      sel === `.${HOME_ROW_PARKED_CLASS}` && h.rows[0].classList.contains(HOME_ROW_PARKED_CLASS)
        ? h.rows[0]
        : null
  };
  h.rows[0].setTracks([replacementTrack]);

  h.resetRowStats();
  h.rowWindow.focusSection(h.rows[10]);
  assert.equal(h.rows[0].stats.trackQsaCalls, 1, "disconnected track invalidates cache once");
  assert.equal(h.countPostWriteReads(), 0);
  replacementTrack.scrollLeft = 0;
  assert.equal(getHomeTrackScrollLeft(replacementTrack), 640);

  // Re-observing existing rows does not re-query cached tracks.
  h.resetRowStats();
  h.rowWindow.observe(h.rows);
  assert.equal(h.getTotals().trackQsaCalls, 0);

  // Arm deferred lookahead + park timers via keydown quiet window, then verify observe()
  // cancels stale timers both in index-window mode (>= 9 rows) and when shrinking to IO mode (<= 8 rows).
  const keydown = h.docListeners.get("keydown");
  h.setNow(5000);
  keydown.fn();
  h.setNow(5050);
  h.rowWindow.focusSection(h.rows[6]);
  assert.equal(h.timers.size, 1, "deferred lookahead/park timer armed before observe()");

  h.rowWindow.observe(h.rows);
  assert.equal(h.timers.size, 0, "index-window observe() clears stale deferred flush timer");
  assert.deepEqual(h.getUnparkedIndices(), h.expectedWindow(6));

  h.setNow(5100);
  keydown.fn();
  h.rowWindow.focusSection(h.rows[7]);
  assert.equal(
    h.timers.size,
    1,
    "deferred timer armed before shrinking below index-window threshold"
  );

  h.rowWindow.observe(h.rows.slice(0, 5));
  assert.equal(
    h.timers.size,
    0,
    "shrinking from index-window to IO mode clears deferred flush timer"
  );

  h.rowWindow.destroy();
});

test("focusNode reads track.scrollLeft before homeRowWindow.focusSection (no redundant ensureReady) and uses adaptive 380ms/850ms TV collection focusGifUrl dwell", async () => {
  const source18 = (
    await readFile(new URL("./homeScreenMethods-18-focus-node.js", import.meta.url), "utf8")
  )
    .replace(/^import [\s\S]*?";$/gm, "")
    .replace(/^import [^;]+;$/gm, "")
    .replace(/^export /gm, "");

  let fakeNow = 5000;
  let nextTimerId = 1;
  const timers = new Map();
  let isTizen = true;
  let isTvRuntime = true;
  const ops = [];

  const ctx18 = vm.createContext({
    Date: { now: () => fakeNow },
    createHomeRowWindow: () => ({}),
    isHomeRowWindowSupported: () => false,
    supportsHomeGridRowWindow: () => false,
    HOME_LEGACY_ROW_WINDOW_SELECTOR: "",
    HOME_ROW_WINDOW_SELECTOR: "",
    chunkHomeGridCards: () => [],
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    internals: {
      HOME_PERF_DEBUG: false,
      homePerfNow: () => 0,
      logHomePerf: () => {},
      groupNodesByOffsetTop: () => [],
      Platform: {
        isTizen: () => isTizen,
        isWebOS: () => false
      },
      getTvRuntimePerformanceProfile: () => ({ isTvRuntime })
    }
  });
  ctx18.globalThis = ctx18;
  vm.runInContext(`${source18}\nglobalThis.api = createHomeScreenMethods18();`, ctx18);

  const makeRowCard = (id, navRow, collectionFolder = true) => {
    const rowClasses = new Set(["home-modern-row"]);
    const cardClasses = new Set();
    const rowSection = {
      id: `section-${id}`,
      classList: {
        contains: (name) => rowClasses.has(name),
        add: (name) => rowClasses.add(name),
        remove: (name) => rowClasses.delete(name)
      }
    };
    const track = {
      get scrollLeft() {
        ops.push(`read:scrollLeft:${id}`);
        return 0;
      }
    };
    const card = {
      id,
      isConnected: true,
      collectionFolder,
      dataset: { navZone: "main", navRow: String(navRow), navCol: "0" },
      classList: {
        add: (name) => {
          ops.push(`write:add:${name}:${id}`);
          cardClasses.add(name);
        },
        remove: (name) => {
          ops.push(`write:remove:${name}:${id}`);
          cardClasses.delete(name);
        },
        contains: (name) => cardClasses.has(name)
      },
      closest: (sel) => {
        if (sel.includes(".home-modern-row")) return rowSection;
        if (sel === ".home-track") return track;
        return null;
      }
    };
    return { rowSection, track, card };
  };

  const row0 = makeRowCard("netflix", 0, true);
  const row1 = makeRowCard("action", 1, true);
  const row2 = makeRowCard("cartoon", 2, true);
  let activeFocus = row0.card;
  const ensureReadyCalls = [];
  const focusSectionCalls = [];
  const hydratedGifs = [];

  const screen = Object.assign(Object.create(ctx18.api), {
    layoutMode: "modern",
    navModel: {
      rows: [
        [row0.card, {}],
        [row1.card, {}],
        [row2.card, {}]
      ]
    },
    homeRowWindow: {
      ensureReady: (node) => {
        ensureReadyCalls.push(node.id);
        ops.push(`call:ensureReady:${node.id}`);
      },
      focusSection: (sec) => {
        focusSectionCalls.push(sec.id);
        ops.push(`call:focusSection:${sec.id}`);
        return true;
      }
    },
    refreshPendingHomeTrailerCleanup() {},
    getExpandedPosterScrollAdjustments: () => ({ horizontal: 0, vertical: 0 }),
    shouldUseImmediateFocusScroll: () => false,
    focusWithoutAutoScroll() {},
    getCurrentFocusedNode: () => activeFocus,
    setCurrentFocusedNode(node) {
      activeFocus = node;
    },
    isPerformanceConstrained: () => false,
    isLegacyTvRuntime: () => false,
    shouldUseBoundedHomeImageHydration: () => true,
    scheduleHomeLazyImageHydration() {},
    isCollectionFolderNode: (node) => Boolean(node?.collectionFolder),
    hydrateCollectionFocusGif(node, active) {
      hydratedGifs.push({ id: node.id, active });
    },
    setSidebarExpanded() {},
    isSidebarNode: () => false,
    isMainNode: () => true,
    rememberMainRowFocus() {},
    shouldDeferContinueWatchingFocusEffects: () => false,
    scheduleModernCameraFollow: () => false,
    ensureTrackHorizontalVisibility() {},
    ensureMainVerticalVisibility() {},
    scheduleModernTrackPaginationForFocus() {},
    ensureContinueWatchingRenderAhead() {},
    scheduleModernHeroUpdate() {},
    cancelFocusedPosterFlow() {},
    clearFocusedPosterFlowState() {},
    scheduleFocusedPosterFlow() {}
  });

  // 1. Single isolated move onto Action: scrollLeft read BEFORE focusSection and .focused writes,
  // zero redundant ensureReady calls, and snappy 380ms TV collection GIF dwell delay.
  screen.focusNode(row0.card, row1.card, "down", { repeat: false });
  assert.deepEqual(ensureReadyCalls, [], "focusNode must not redundantly call ensureReady");
  assert.deepEqual(focusSectionCalls, ["section-action"]);
  assert.ok(
    ops.indexOf("read:scrollLeft:action") < ops.indexOf("call:focusSection:section-action"),
    `scrollLeft must be read before focusSection, got ${JSON.stringify(ops)}`
  );
  assert.equal(timers.size, 1);
  assert.equal(
    Array.from(timers.values())[0].delay,
    380,
    "TV runtime single isolated focus move must keep snappy 380ms dwell delay"
  );

  // 2. Consecutive browsing (< 1200ms gap, e.g. 750ms vertical stepping) onto Cartoon cancels
  // Action's timer and upgrades to the 850ms TV dwell delay so passing rows never decode WebP.
  fakeNow += 750;
  screen.focusNode(row1.card, row2.card, "down", { repeat: false });
  assert.equal(hydratedGifs.length, 0, "passed collection row must not fire animated WebP");
  assert.equal(timers.size, 1);
  assert.equal(
    Array.from(timers.values())[0].delay,
    850,
    "consecutive TV browsing (< 1200ms) must use 850ms dwell delay"
  );

  // Pausing >= 850ms on Cartoon hydrates Cartoon's animated WebP cleanly.
  const entries = Array.from(timers.values());
  timers.clear();
  entries.forEach((entry) => entry.fn());
  assert.deepEqual(hydratedGifs, [{ id: "cartoon", active: true }]);

  // 3. After >= 1200ms quiet, a single isolated move returns to 380ms.
  fakeNow += 1200;
  screen.focusNode(row2.card, row1.card, "up", { repeat: false });
  assert.equal(timers.size, 1);
  assert.equal(
    Array.from(timers.values())[0].delay,
    380,
    "isolated TV move after >= 1200ms pause must return to 380ms dwell"
  );
  timers.clear();

  // 4. Held-key repeat uses 850ms even after >= 1200ms pause.
  fakeNow += 1500;
  screen.focusNode(row1.card, row2.card, "down", { repeat: true });
  assert.equal(timers.size, 1);
  assert.equal(
    Array.from(timers.values())[0].delay,
    850,
    "repeat: true TV move must use 850ms dwell delay"
  );
  timers.clear();

  // 5. FolderDetailScreen prototype isolation: first isolated move on an inheriting
  // FolderDetailScreen MUST NOT inherit HomeScreen.lastHomeFocusMoveAt!
  const folderRow0 = makeRowCard("folder-0", 0, true);
  const folderRow1 = makeRowCard("folder-1", 1, true);
  let folderFocus = folderRow0.card;
  const folderScreen = Object.assign(Object.create(screen), {
    collectionFocusGifTimer: null,
    collectionFocusGifRaf: 0,
    getCurrentFocusedNode: () => folderFocus,
    setCurrentFocusedNode(node) {
      folderFocus = node;
    }
  });
  assert.equal(Object.prototype.hasOwnProperty.call(folderScreen, "lastHomeFocusMoveAt"), false);
  folderScreen.focusNode(folderRow0.card, folderRow1.card, "down", { repeat: false });
  assert.equal(
    Array.from(timers.values())[0].delay,
    380,
    "FolderDetailScreen first isolated move must use 380ms, isolated from HomeScreen.lastHomeFocusMoveAt"
  );
  assert.equal(Object.prototype.hasOwnProperty.call(folderScreen, "lastHomeFocusMoveAt"), true);
  fakeNow += 500;
  folderScreen.focusNode(folderRow1.card, folderRow0.card, "up", { repeat: false });
  assert.equal(
    Array.from(timers.values())[0].delay,
    850,
    "FolderDetailScreen consecutive browsing (< 1200ms) upgrades to 850ms on its own state"
  );
  timers.clear();

  // 6. Non-TV bounded fallback preserves the 380ms delay even on consecutive moves.
  isTizen = false;
  isTvRuntime = false;
  fakeNow += 400;
  screen.focusNode(row2.card, row1.card, "up", { repeat: false });
  assert.equal(timers.size, 1);
  assert.equal(Array.from(timers.values())[0].delay, 380);
});
