// Android TV's LazyColumn composes only the rows near the viewport. The DOM
// Home kept every catalog row laid out, so each frame walked the paint layers
// of ~34 rows: measured on a 2019 Tizen set, ~100 ms of layer-tree work per
// D-pad press with ~1.5 rows on screen. Rows outside the margin keep their box
// height (scroll geometry is unchanged) and drop their children from layout.
export const HOME_ROW_PARKED_CLASS = "home-row-parked";
export const HOME_ROW_WINDOW_SELECTOR = ".home-row-continue, .home-modern-row";
// Classic and Grid scroll .home-main (Android: LazyColumn / LazyVerticalGrid).
export const HOME_LEGACY_ROW_WINDOW_SELECTOR = ".home-row, .home-grid-section";
export const HOME_ROW_WINDOW_BEHIND = 3;
export const HOME_ROW_WINDOW_AHEAD = 4;
// Immediate visible neighborhood unparked synchronously on focusSection();
// distant offscreen lookahead rows (idx-3..-2, idx+3..+4) wait for input quiet.
export const HOME_ROW_IMMEDIATE_BEHIND = 1;
export const HOME_ROW_IMMEDIATE_AHEAD = 2;
// Once row count exceeds the sliding window width (3 behind + current + 4 ahead
// = 8 rows), drive parking via O(1) index windowing instead of observing every
// row in IntersectionObserver on every scroll frame.
const INDEX_WINDOW_MIN_SECTIONS = HOME_ROW_WINDOW_BEHIND + 1 + HOME_ROW_WINDOW_AHEAD + 1;
// Search results scroll .search-content (Android: LazyColumn).
export const SEARCH_ROW_WINDOW_SELECTOR = ".search-results-row";
// 150% of the rows viewport on each side keeps about two rows mounted ahead so
// vertical D-pad moves rarely force synchronous ensureReady()/refresh() rebuilds.
const DEFAULT_ROOT_MARGIN = "150% 0px";
const DEFERRED_SCROLL_POLL_MS = 80;
const DEFERRED_SCROLL_MAX_WAIT_MS = 650;
const DEFERRED_KEYDOWN_QUIET_MS = 395;
export const HOME_ROW_LOOKAHEAD_QUIET_MS = 450;

export function isHomeRowWindowSupported(scope = globalThis) {
  return (
    typeof scope.IntersectionObserver === "function" && scope.__NUVIO_HOME_ROW_WINDOW__ !== false
  );
}

// Grid rows are grouped by card index (chunkHomeGridCards), which needs equal
// CSS grid cells; the flex fallback of older engines keeps every row laid out.
export function supportsHomeGridRowWindow(scope = globalThis) {
  return !scope.document?.documentElement?.classList?.contains("no-css-grid");
}

// Without content-visibility (webOS 6 / Chromium 79) a parked track has no
// box and reads scrollLeft as 0, although the engine restores the offset on
// unpark. The offset is kept at parking time for the Home return state.
const PARKED_SCROLL_LEFT = "__nuvioParkedScrollLeft";
const sectionTracksCache = new WeakMap();

function primeSectionTracks(section) {
  if (!section || !section.isConnected || typeof section.querySelectorAll !== "function") {
    return;
  }
  const list = section.querySelectorAll(".home-track");
  sectionTracksCache.set(section, list ? Array.from(list) : []);
}

function getSectionTracks(section) {
  if (!section || !section.isConnected) {
    return [];
  }
  const cached = sectionTracksCache.get(section);
  if (cached) {
    let allConnected = true;
    for (let i = 0; i < cached.length; i += 1) {
      if (cached[i]?.isConnected === false) {
        allConnected = false;
        break;
      }
    }
    if (allConnected) {
      return cached;
    }
  }
  if (typeof section.querySelectorAll !== "function") {
    return [];
  }
  const list = section.querySelectorAll(".home-track");
  const tracks = list ? Array.from(list) : [];
  sectionTracksCache.set(section, tracks);
  return tracks;
}

export function getHomeTrackScrollLeft(track) {
  const section = track?.closest?.(`.${HOME_ROW_PARKED_CLASS}`);
  return section && Number.isFinite(track[PARKED_SCROLL_LEFT])
    ? track[PARKED_SCROLL_LEFT]
    : Number(track?.scrollLeft || 0);
}

function keepTrackScrollLeft(section) {
  if (!section || !section.isConnected || isParked(section)) {
    return;
  }
  const tracks = getSectionTracks(section);
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    if (!track) {
      continue;
    }
    const scrollLeft = Number(track.scrollLeft || 0);
    if (scrollLeft > 0) {
      track[PARKED_SCROLL_LEFT] = scrollLeft;
    } else if (PARKED_SCROLL_LEFT in track) {
      track[PARKED_SCROLL_LEFT] = 0;
    }
  }
}

function isParked(section) {
  return Boolean(section?.classList?.contains(HOME_ROW_PARKED_CLASS));
}

function unpark(section) {
  if (!isParked(section)) {
    return false;
  }
  section.classList.remove(HOME_ROW_PARKED_CLASS);
  if (section.style && section.style.height !== "") {
    section.style.height = "";
  }
  return true;
}

function holdsFocus(section) {
  return Boolean(section?.querySelector?.(".focused"));
}

function measureSectionHeight(section, entry = null) {
  const entryHeight = Number(entry?.boundingClientRect?.height || 0);
  if (entryHeight > 0) {
    return entryHeight;
  }
  return Number(section?.getBoundingClientRect?.().height || section?.offsetHeight || 0);
}

// Before Chromium 58 (Tizen 4, webOS 4) an observer stays silent about a row
// that starts outside the margin. isIntersecting arrived in the same version.
function skipsInitialOutsideEntries(scope) {
  const prototype = scope.IntersectionObserverEntry?.prototype;
  return Boolean(prototype) && !("isIntersecting" in prototype);
}

export function createHomeRowWindow({
  root,
  rootMargin = DEFAULT_ROOT_MARGIN,
  selector = HOME_ROW_WINDOW_SELECTOR,
  scope = globalThis,
  onRowsRevealed = null
} = {}) {
  const observed = new Set();
  let observedList = [];
  const observedIndex = new Map();
  const observedByRowKey = new Map();
  const deferredEntries = new Map();
  const pendingParkSet = new Set();
  const pendingUnparkSet = new Set();
  const unparkedOutsideWindow = new Set();
  const unreported = new Set();
  let indexWindowActive = false;
  let focusedSection = null;
  let activeWindowStart = -1;
  let activeWindowEnd = -1;
  let observer = null;
  let deferredFlushTimer = null;
  let deferredFlushDeadline = 0;
  let lastKeydownAt = 0;
  let lastFocusShiftAt = 0;
  let keyListenerAttached = false;
  let wheelListenerAttached = false;
  let destroyed = false;

  const getNow = () => (typeof scope?.Date?.now === "function" ? scope.Date.now() : Date.now());
  const keyTarget =
    typeof scope?.document?.addEventListener === "function"
      ? scope.document
      : typeof scope?.addEventListener === "function"
        ? scope
        : null;

  const scheduleTimer =
    typeof scope.setTimeout === "function" ? scope.setTimeout.bind(scope) : setTimeout;
  const cancelTimer =
    typeof scope.clearTimeout === "function" ? scope.clearTimeout.bind(scope) : clearTimeout;

  const onKeydown = () => {
    lastKeydownAt = getNow();
  };

  const attachKeyListener = () => {
    if (!keyListenerAttached && keyTarget && typeof keyTarget.addEventListener === "function") {
      keyTarget.addEventListener("keydown", onKeydown, { capture: true, passive: true });
      keyListenerAttached = true;
    }
  };

  const detachKeyListener = () => {
    if (keyListenerAttached && keyTarget && typeof keyTarget.removeEventListener === "function") {
      keyTarget.removeEventListener("keydown", onKeydown, { capture: true });
    }
    keyListenerAttached = false;
  };

  const disconnectObserver = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    deferredEntries.clear();
  };

  const onWheel = () => {
    if (destroyed || !indexWindowActive || observer) {
      return;
    }
    if (typeof scope?.IntersectionObserver === "function") {
      connect();
    }
  };

  const attachWheelListener = () => {
    if (!wheelListenerAttached && root && typeof root.addEventListener === "function") {
      root.addEventListener("wheel", onWheel, { passive: true });
      wheelListenerAttached = true;
    }
  };

  const detachWheelListener = () => {
    if (wheelListenerAttached && root && typeof root.removeEventListener === "function") {
      root.removeEventListener("wheel", onWheel);
    }
    wheelListenerAttached = false;
  };

  const clearDeferredFlush = () => {
    if (deferredFlushTimer !== null) {
      cancelTimer(deferredFlushTimer);
      deferredFlushTimer = null;
    }
    deferredFlushDeadline = 0;
    deferredEntries.clear();
  };

  const isCameraScrolling = () => Boolean(root?.classList?.contains?.("is-camera-scrolling"));
  const shouldDeferEntries = () =>
    isCameraScrolling() ||
    (lastKeydownAt > 0 && getNow() - lastKeydownAt < DEFERRED_KEYDOWN_QUIET_MS);
  const shouldDeferLookahead = () => {
    if (isCameraScrolling()) {
      return true;
    }
    const lastActivityAt = Math.max(lastKeydownAt, lastFocusShiftAt);
    return lastActivityAt > 0 && getNow() - lastActivityAt < HOME_ROW_LOOKAHEAD_QUIET_MS;
  };

  // Pure read-only pass: call BEFORE any DOM writes (park/unpark) so reading
  // track.scrollLeft and section heights never triggers forced sync layout.
  const measureSectionsToPark = (sections, { trackFocusedOutside = false } = {}) => {
    const toPark = [];
    for (let i = 0; i < sections.length; i += 1) {
      const section = sections[i];
      if (!section || !section.isConnected || isParked(section)) {
        continue;
      }
      if (holdsFocus(section)) {
        if (trackFocusedOutside) {
          unparkedOutsideWindow.add(section);
        }
        continue;
      }
      keepTrackScrollLeft(section);
      const height = measureSectionHeight(section);
      if (height > 0) {
        toPark.push([section, height]);
      }
    }
    return toPark;
  };

  const commitParkedSections = (toPark) => {
    for (let i = 0; i < toPark.length; i += 1) {
      const [section, height] = toPark[i];
      const nextHeight = `${height}px`;
      if (section.style && section.style.height !== nextHeight) {
        section.style.height = nextHeight;
      }
      section.classList.add(HOME_ROW_PARKED_CLASS);
      unparkedOutsideWindow.delete(section);
    }
    return toPark.length > 0;
  };

  const parkSections = (sections, options) => {
    const toPark = measureSectionsToPark(sections, options);
    return commitParkedSections(toPark);
  };

  const flushPendingParks = () => {
    if (!pendingParkSet.size) {
      return false;
    }
    const candidates = [];
    pendingParkSet.forEach((section) => {
      const idx = observedIndex.get(section);
      if (
        idx !== undefined &&
        (activeWindowStart === -1 || idx < activeWindowStart || idx > activeWindowEnd)
      ) {
        candidates.push(section);
      }
    });
    pendingParkSet.clear();
    return candidates.length ? parkSections(candidates, { trackFocusedOutside: true }) : false;
  };

  const flushPendingLookaheadUnparks = () => {
    if (!pendingUnparkSet.size) {
      return false;
    }
    let changed = false;
    pendingUnparkSet.forEach((section) => {
      const idx = observedIndex.get(section);
      if (
        idx !== undefined &&
        activeWindowStart !== -1 &&
        idx >= activeWindowStart &&
        idx <= activeWindowEnd &&
        unpark(section)
      ) {
        changed = true;
      }
    });
    pendingUnparkSet.clear();
    if (changed && typeof onRowsRevealed === "function") {
      onRowsRevealed();
    }
    return changed;
  };

  const applyEntries = (entries) => {
    const leaving = [];
    const entering = [];
    entries.forEach((entry) => {
      // A row touching the margin has ratio 0 but a non-empty intersection width.
      const visible = Boolean(
        entry.isIntersecting || entry.intersectionRatio > 0 || entry.intersectionRect?.width > 0
      );
      if (visible) {
        entering.push(entry.target);
      } else {
        leaving.push(entry);
      }
    });
    // Read every height and track scrollLeft before the first write so parking
    // costs at most one layout; prefer entry.boundingClientRect when supplied.
    const parked = leaving
      .filter((entry) => {
        const section = entry.target;
        return section.isConnected && !isParked(section) && !holdsFocus(section);
      })
      // Fractional height: Grid sections are not whole pixels, and pinning the
      // rounded offsetHeight shifted everything below by up to half a pixel each.
      .map((entry) => {
        const section = entry.target;
        keepTrackScrollLeft(section);
        return [section, measureSectionHeight(section, entry)];
      })
      .filter(([, height]) => height > 0);
    commitParkedSections(parked);
    const revealed = entering.map(unpark).some(Boolean);
    if (revealed && typeof onRowsRevealed === "function") {
      onRowsRevealed();
    }
  };

  const scheduleDeferredFlush = () => {
    if (deferredFlushTimer !== null) {
      return;
    }
    if ((pendingParkSet.size || deferredEntries.size) && !deferredFlushDeadline) {
      deferredFlushDeadline = getNow() + DEFERRED_SCROLL_MAX_WAIT_MS;
    }
    const onFlushTimer = () => {
      deferredFlushTimer = null;
      if (destroyed || (!observer && !indexWindowActive)) {
        clearDeferredFlush();
        pendingParkSet.clear();
        pendingUnparkSet.clear();
        return;
      }
      const now = getNow();
      const deferParks =
        shouldDeferEntries() && (deferredFlushDeadline === 0 || now < deferredFlushDeadline);
      const deferLookahead = shouldDeferLookahead();

      // Commit pending parks FIRST (read scrollLeft/height before any unpark writes).
      if (!deferParks) {
        deferredFlushDeadline = 0;
        if (pendingParkSet.size) {
          flushPendingParks();
        }
        if (deferredEntries.size) {
          const queued = Array.from(deferredEntries.values());
          deferredEntries.clear();
          applyEntries(queued);
        }
      }

      // Unpark deferred offscreen lookahead rows once input and camera scroll settle.
      if (!deferLookahead && pendingUnparkSet.size) {
        flushPendingLookaheadUnparks();
      }

      if (pendingParkSet.size || deferredEntries.size || pendingUnparkSet.size) {
        if ((pendingParkSet.size || deferredEntries.size) && !deferredFlushDeadline) {
          deferredFlushDeadline = now + DEFERRED_SCROLL_MAX_WAIT_MS;
        }
        deferredFlushTimer = scheduleTimer(onFlushTimer, DEFERRED_SCROLL_POLL_MS);
      }
    };
    deferredFlushTimer = scheduleTimer(onFlushTimer, DEFERRED_SCROLL_POLL_MS);
  };

  const onEntries = (entries) => {
    if (!entries?.length) {
      return;
    }
    entries.forEach((entry) => unreported.delete(entry?.target));
    if (shouldDeferEntries()) {
      entries.forEach((entry) => {
        if (entry?.target) {
          deferredEntries.set(entry.target, entry);
        }
      });
      scheduleDeferredFlush();
      return;
    }
    if (deferredEntries.size) {
      entries.forEach((entry) => {
        if (entry?.target) {
          deferredEntries.set(entry.target, entry);
        }
      });
      const queued = Array.from(deferredEntries.values());
      clearDeferredFlush();
      applyEntries(queued);
      return;
    }
    applyEntries(entries);
  };

  const watch = (sections) => {
    sections.forEach((section) => observer.observe(section));
    if (!sections.length || !skipsInitialOutsideEntries(scope)) {
      return;
    }
    sections.forEach((section) => unreported.add(section));
    const current = observer;
    // The frame after observe() computes the intersections; the rows it did not
    // report are outside the margin.
    scope.requestAnimationFrame(() => {
      scheduleTimer(() => {
        if (observer !== current) {
          return;
        }
        onEntries(current.takeRecords());
        onEntries(
          sections
            .filter((section) => unreported.has(section))
            .map((target) => ({ target, isIntersecting: false }))
        );
      }, 0);
    });
  };

  const connect = () => {
    attachKeyListener();
    observer = new scope.IntersectionObserver(onEntries, { root: root || null, rootMargin });
    watch(Array.from(observed));
  };

  const resolveSection = (sectionOrNode) => {
    if (!sectionOrNode) {
      return null;
    }
    if (observedIndex.has(sectionOrNode)) {
      return sectionOrNode;
    }
    return sectionOrNode.closest?.(selector) || null;
  };

  const applyFocusWindow = (targetIndex, { allowDefer = true, stageLookahead = false } = {}) => {
    if (!observedList.length) {
      return false;
    }
    const clampedIndex = Math.max(0, Math.min(observedList.length - 1, targetIndex));
    const nextStart = Math.max(0, clampedIndex - HOME_ROW_WINDOW_BEHIND);
    const nextEnd = Math.min(observedList.length - 1, clampedIndex + HOME_ROW_WINDOW_AHEAD);
    const immediateStart = stageLookahead
      ? Math.max(nextStart, clampedIndex - HOME_ROW_IMMEDIATE_BEHIND)
      : nextStart;
    const immediateEnd = stageLookahead
      ? Math.min(nextEnd, clampedIndex + HOME_ROW_IMMEDIATE_AHEAD)
      : nextEnd;
    const prevStart = activeWindowStart;
    const prevEnd = activeWindowEnd;
    focusedSection = observedList[clampedIndex] || null;
    activeWindowStart = nextStart;
    activeWindowEnd = nextEnd;

    // 1. Collect entering rows and pending lookahead rows without DOM writes.
    const rowsToUnparkNow = [];
    for (let i = nextStart; i <= nextEnd; i += 1) {
      const row = observedList[i];
      if (!row) {
        continue;
      }
      pendingParkSet.delete(row);
      unparkedOutsideWindow.delete(row);
      if (i >= immediateStart && i <= immediateEnd) {
        pendingUnparkSet.delete(row);
        if (isParked(row)) {
          rowsToUnparkNow.push(row);
        }
      } else if (isParked(row)) {
        pendingUnparkSet.add(row);
      } else {
        pendingUnparkSet.delete(row);
      }
    }

    if (pendingUnparkSet.size) {
      Array.from(pendingUnparkSet).forEach((row) => {
        const idx = observedIndex.get(row);
        if (idx === undefined || idx < nextStart || idx > nextEnd || !isParked(row)) {
          pendingUnparkSet.delete(row);
        }
      });
    }

    // Queue only rows leaving the previous active window (<= 8 rows) plus any
    // rows woken out-of-band (e.g. ensureRowKeysReady / prior focused jump).
    if (prevStart !== -1 && prevEnd !== -1) {
      for (let i = prevStart; i <= prevEnd; i += 1) {
        if (i < nextStart || i > nextEnd) {
          const row = observedList[i];
          if (row && !isParked(row)) {
            pendingParkSet.add(row);
          }
        }
      }
    }
    if (unparkedOutsideWindow.size) {
      Array.from(unparkedOutsideWindow).forEach((row) => {
        const idx = observedIndex.get(row);
        if (idx === undefined) {
          unparkedOutsideWindow.delete(row);
        } else if (idx < nextStart || idx > nextEnd) {
          if (!isParked(row)) {
            pendingParkSet.add(row);
          } else {
            unparkedOutsideWindow.delete(row);
          }
        } else {
          unparkedOutsideWindow.delete(row);
        }
      });
    }

    // 2. READ-ONLY PASS before ANY DOM writes: measure leaving sections while
    // layout is clean so track.scrollLeft / getBoundingClientRect never trigger
    // forced synchronous layout of newly unparked subtrees.
    const shouldDeferParks = allowDefer && shouldDeferEntries();
    let measuredParks = null;
    if (pendingParkSet.size && !shouldDeferParks) {
      const candidates = [];
      pendingParkSet.forEach((section) => {
        const idx = observedIndex.get(section);
        if (
          idx !== undefined &&
          (activeWindowStart === -1 || idx < activeWindowStart || idx > activeWindowEnd)
        ) {
          candidates.push(section);
        }
      });
      pendingParkSet.clear();
      if (candidates.length) {
        measuredParks = measureSectionsToPark(candidates, { trackFocusedOutside: true });
      }
    }

    // 3. WRITE-ONLY PASS after all reads have completed.
    let changed = false;
    for (let i = 0; i < rowsToUnparkNow.length; i += 1) {
      if (unpark(rowsToUnparkNow[i])) {
        changed = true;
      }
    }
    if (measuredParks && measuredParks.length) {
      if (commitParkedSections(measuredParks)) {
        changed = true;
      }
    }

    if (pendingParkSet.size || pendingUnparkSet.size) {
      scheduleDeferredFlush();
    } else if (!deferredEntries.size && deferredFlushTimer !== null) {
      clearDeferredFlush();
    }

    return changed;
  };

  const queueUnparkedOutsideWindow = (targetIndex) => {
    const nextStart = Math.max(0, targetIndex - HOME_ROW_WINDOW_BEHIND);
    const nextEnd = Math.min(observedList.length - 1, targetIndex + HOME_ROW_WINDOW_AHEAD);
    for (let i = 0; i < observedList.length; i += 1) {
      if (i < nextStart || i > nextEnd) {
        const row = observedList[i];
        if (row && !isParked(row)) {
          pendingParkSet.add(row);
        }
      }
    }
  };

  const focusSection = (sectionOrNode) => {
    const section = resolveSection(sectionOrNode);
    if (!section) {
      return false;
    }
    const idx = observedIndex.get(section);
    if (idx === undefined) {
      return false;
    }
    destroyed = false;
    if (!indexWindowActive && observedList.length < INDEX_WINDOW_MIN_SECTIONS) {
      focusedSection = section;
      const targets = [section.previousElementSibling, section, section.nextElementSibling];
      targets.forEach((target) => {
        if (target) {
          deferredEntries.delete(target);
        }
      });
      if (!deferredEntries.size && deferredFlushTimer !== null) {
        clearDeferredFlush();
      }
      return targets.map(unpark).some(Boolean);
    }
    indexWindowActive = true;
    attachKeyListener();
    attachWheelListener();
    const reconnectedFromObserver = Boolean(observer);
    if (observer) {
      disconnectObserver();
      activeWindowStart = -1;
      activeWindowEnd = -1;
    }
    if (activeWindowStart === -1) {
      queueUnparkedOutsideWindow(idx);
    }
    const isSameFocusedWindow =
      !reconnectedFromObserver &&
      focusedSection === section &&
      activeWindowStart !== -1 &&
      !isParked(section);
    if (!isSameFocusedWindow) {
      lastFocusShiftAt = getNow();
    }
    return applyFocusWindow(idx, { allowDefer: true, stageLookahead: true });
  };

  // O(log N) viewport sync for held-key fast scroll in index-window mode: finds
  // the first row overlapping the viewport and shifts [idx - 3, idx + 4] there.
  const syncToViewport = ({ immediate = false } = {}) => {
    if (
      destroyed ||
      !indexWindowActive ||
      !observedList.length ||
      !root ||
      typeof root.getBoundingClientRect !== "function"
    ) {
      return false;
    }
    const rootRect = root.getBoundingClientRect();
    const viewTop = Number(rootRect?.top || 0);
    const viewBottom = Number(
      rootRect?.bottom ?? viewTop + Number(rootRect?.height || root.clientHeight || 0)
    );
    if (viewBottom <= viewTop) {
      return false;
    }

    let low = 0;
    let high = observedList.length - 1;
    let candidate = observedList.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const rect = observedList[mid]?.getBoundingClientRect?.();
      const bottom = Number(rect?.bottom ?? 0);
      if (bottom > viewTop) {
        candidate = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }

    if (observer) {
      disconnectObserver();
      activeWindowStart = -1;
      activeWindowEnd = -1;
    }
    if (activeWindowStart === -1) {
      queueUnparkedOutsideWindow(candidate);
    }
    if (!immediate) {
      lastFocusShiftAt = getNow();
    }
    return applyFocusWindow(candidate, { allowDefer: !immediate, stageLookahead: !immediate });
  };

  return {
    // Idempotent: called after every navigation-model rebuild.
    observe(sections = []) {
      destroyed = false;
      const nextList = Array.from(sections || []).filter(Boolean);
      const next = new Set(nextList);

      observedList = nextList;
      observedIndex.clear();
      observedByRowKey.clear();
      for (let i = 0; i < observedList.length; i += 1) {
        const section = observedList[i];
        observedIndex.set(section, i);
        const rowKey = String(section.dataset?.rowKey || "");
        if (rowKey) {
          observedByRowKey.set(rowKey, section);
        }
      }

      if (pendingParkSet.size) {
        Array.from(pendingParkSet).forEach((section) => {
          if (!next.has(section)) {
            pendingParkSet.delete(section);
          }
        });
      }
      if (pendingUnparkSet.size) {
        Array.from(pendingUnparkSet).forEach((section) => {
          if (!next.has(section)) {
            pendingUnparkSet.delete(section);
          }
        });
      }
      if (unparkedOutsideWindow.size) {
        Array.from(unparkedOutsideWindow).forEach((section) => {
          if (!next.has(section)) {
            unparkedOutsideWindow.delete(section);
          }
        });
      }

      if (observedList.length >= INDEX_WINDOW_MIN_SECTIONS) {
        for (let i = 0; i < nextList.length; i += 1) {
          const section = nextList[i];
          if (!observed.has(section) || !sectionTracksCache.has(section)) {
            primeSectionTracks(section);
          }
        }
        observed.clear();
        nextList.forEach((section) => observed.add(section));
        indexWindowActive = true;
        if (observer) {
          disconnectObserver();
        }
        attachKeyListener();
        attachWheelListener();

        let initialIdx =
          focusedSection && observedIndex.has(focusedSection)
            ? observedIndex.get(focusedSection)
            : -1;
        if (initialIdx === -1) {
          for (let i = 0; i < observedList.length; i += 1) {
            if (holdsFocus(observedList[i])) {
              initialIdx = i;
              break;
            }
          }
        }
        if (initialIdx === -1) {
          initialIdx = 0;
        }

        const start = Math.max(0, initialIdx - HOME_ROW_WINDOW_BEHIND);
        const end = Math.min(observedList.length - 1, initialIdx + HOME_ROW_WINDOW_AHEAD);
        focusedSection = observedList[initialIdx] || null;
        activeWindowStart = start;
        activeWindowEnd = end;

        const outsideToPark = [];
        for (let i = 0; i < observedList.length; i += 1) {
          if (i >= start && i <= end) {
            continue;
          }
          const row = observedList[i];
          if (row && !isParked(row) && !unparkedOutsideWindow.has(row)) {
            outsideToPark.push(row);
          }
        }
        // Measure leaving rows BEFORE any unpark writes (zero forced reflow).
        const measuredOutsideParks = outsideToPark.length
          ? measureSectionsToPark(outsideToPark, { trackFocusedOutside: true })
          : null;

        for (let i = start; i <= end; i += 1) {
          const row = observedList[i];
          pendingParkSet.delete(row);
          pendingUnparkSet.delete(row);
          unparkedOutsideWindow.delete(row);
          unpark(row);
        }
        if (measuredOutsideParks && measuredOutsideParks.length) {
          commitParkedSections(measuredOutsideParks);
        }
        pendingParkSet.clear();
        pendingUnparkSet.clear();
        if (!deferredEntries.size && deferredFlushTimer !== null) {
          clearDeferredFlush();
        }
        return;
      }

      if (indexWindowActive) {
        indexWindowActive = false;
        activeWindowStart = -1;
        activeWindowEnd = -1;
        clearDeferredFlush();
        pendingParkSet.clear();
        pendingUnparkSet.clear();
        unparkedOutsideWindow.clear();
        detachWheelListener();
      }

      if (!observer) {
        connect();
      }
      observed.forEach((section) => {
        if (!next.has(section)) {
          observer.unobserve(section);
          observed.delete(section);
          unreported.delete(section);
          deferredEntries.delete(section);
        }
      });
      const added = Array.from(next).filter((section) => !observed.has(section));
      added.forEach((section) => {
        primeSectionTracks(section);
        observed.add(section);
      });
      watch(added);
    },
    // O(1) index-driven sliding window [focusedIdx - 3, focusedIdx + 4].
    focusSection,
    // O(log N) binary-search viewport sync for held-key fast scroll.
    syncToViewport,
    // Focus moves and geometry reads must see real boxes in the same task; the
    // observer only reports on the next frame.
    ensureReady(node) {
      const section = resolveSection(node);
      if (!section) {
        return false;
      }
      if (indexWindowActive || observedList.length >= INDEX_WINDOW_MIN_SECTIONS) {
        if (observedIndex.has(section)) {
          return focusSection(section);
        }
        const targets = [section.previousElementSibling, section, section.nextElementSibling];
        return targets.map(unpark).some(Boolean);
      }
      const targets = [section.previousElementSibling, section, section.nextElementSibling];
      targets.forEach((target) => {
        if (target) {
          deferredEntries.delete(target);
        }
      });
      if (!deferredEntries.size && deferredFlushTimer !== null) {
        clearDeferredFlush();
      }
      const changed = targets.map(unpark).some(Boolean);
      if (changed) {
        this.refresh();
      }
      return changed;
    },
    // Restoring a saved Home position touches the focused row and the rows the
    // user had scrolled sideways; the others can stay parked.
    ensureRowKeysReady(rowKeys = []) {
      const wanted = new Set(rowKeys.map((rowKey) => String(rowKey || "")).filter(Boolean));
      if (!wanted.size) {
        return false;
      }
      let changed = false;
      wanted.forEach((key) => {
        const section = observedByRowKey.get(key);
        if (!section) {
          return;
        }
        deferredEntries.delete(section);
        pendingParkSet.delete(section);
        pendingUnparkSet.delete(section);
        const didUnpark = unpark(section);
        if (didUnpark) {
          changed = true;
          if (indexWindowActive) {
            const idx = observedIndex.get(section);
            if (idx !== undefined && (idx < activeWindowStart || idx > activeWindowEnd)) {
              unparkedOutsideWindow.add(section);
            }
          }
        }
      });
      if (changed && !indexWindowActive && observedList.length < INDEX_WINDOW_MIN_SECTIONS) {
        this.refresh();
      }
      return changed;
    },
    unparkAll() {
      clearDeferredFlush();
      pendingParkSet.clear();
      pendingUnparkSet.clear();
      unparkedOutsideWindow.clear();
      activeWindowStart = -1;
      activeWindowEnd = -1;
      let changed = false;
      observed.forEach((section) => {
        changed = unpark(section) || changed;
      });
      if (changed && !indexWindowActive && observedList.length < INDEX_WINDOW_MIN_SECTIONS) {
        this.refresh();
      }
      return changed;
    },
    // A row unparked by hand outside the margin gets no further observer entry;
    // reconnecting re-reports every row on the next frame.
    refresh() {
      if (indexWindowActive) {
        clearDeferredFlush();
        pendingUnparkSet.clear();
        if (focusedSection && observedIndex.has(focusedSection)) {
          applyFocusWindow(observedIndex.get(focusedSection), {
            allowDefer: false,
            stageLookahead: false
          });
        }
        return;
      }
      if (!observer) {
        return;
      }
      clearDeferredFlush();
      observer.disconnect();
      connect();
    },
    // Rows stay parked: Home keeps its DOM while another screen is open, and
    // waking 30 rows only to hide them restyled ~1900 elements on the way out.
    destroy() {
      destroyed = true;
      clearDeferredFlush();
      pendingParkSet.clear();
      pendingUnparkSet.clear();
      unparkedOutsideWindow.clear();
      detachKeyListener();
      detachWheelListener();
      lastKeydownAt = 0;
      lastFocusShiftAt = 0;
      disconnectObserver();
      observed.clear();
      observedList = [];
      observedIndex.clear();
      observedByRowKey.clear();
      unreported.clear();
      focusedSection = null;
      activeWindowStart = -1;
      activeWindowEnd = -1;
      indexWindowActive = false;
    }
  };
}
