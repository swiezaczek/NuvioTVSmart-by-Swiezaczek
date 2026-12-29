import * as internals from "./homeScreenContext.js";
import { withResolvedTrailerSource } from "../../../core/media/trailerApi.js";
import { isVetroDirectTrailerEnabledAndConfigured, wasVetroTrailerUnavailable } from "../../../core/detail/vetroTrailerResolver.js";
import { applyTrailerLetterboxZoom } from "../../../core/media/trailerLetterbox.js";
import { attachTrailerVideoSource, detachTrailerVideoSource } from "../../../core/media/trailerVideoSource.js";
import { isHomeCameraScrolling } from "./homeScreenMethods-02-restore-modern-focus-state.js";
import { buildClassicExpandedPosterCopy } from "./classicExpandedPosterCopy.js";
import { createHeroDescriptionAutoScroller } from "./heroDescriptionAutoScroll.js";
import { showHomeRatings } from "../../../core/util/imdbRatingVisibility.js";

// YouTube draws its own startup chrome (title, share, transport controls) even
// with controls=0 and only hides it a few seconds after playback starts. Keep
// the layer covered by the backdrop until then so Home previews stay as clean
// as Android's chromeless trailer player.
const YOUTUBE_TRAILER_CHROME_SETTLE_MS = 4500;
// The raw fallback embed has no API signal: its window starts at the iframe
// load state, which arrives before the player paints.
const YOUTUBE_FALLBACK_CHROME_SETTLE_MS = 5000;
// When Vetro Shard explicitly returns HTTP 422, wait until input has been quiet
// for >= 2000ms and camera scroll has stopped before mounting the heavier
// YouTube iframe fallback on Home/FolderDetail inline previews.
const VETRO_UNAVAILABLE_YOUTUBE_FALLBACK_QUIET_MS = 2000;
const VETRO_UNAVAILABLE_YOUTUBE_FALLBACK_POLL_MS = 200;

function isTrailerCameraScrolling(screen) {
  if (typeof isHomeCameraScrolling === "function" && isHomeCameraScrolling()) {
    return true;
  }
  if (Number(globalThis?.__nuvioActiveCameraScrollCount || 0) > 0) {
    return true;
  }
  if (screen?.modernVerticalFastScrollState) {
    return true;
  }
  if (typeof screen?.isModernHydrationScrollActive === "function" && screen.isModernHydrationScrollActive()) {
    return true;
  }
  if (typeof screen?.isModernVerticalScrollActive === "function" && screen.isModernVerticalScrollActive()) {
    return true;
  }
  return false;
}

function getOwnPendingDeferredTrailerMounts(screen, { create = false } = {}) {
  if (!screen) {
    return null;
  }
  const hasOwn = Object.prototype.hasOwnProperty.call(screen, "pendingDeferredTrailerMounts");
  if (hasOwn && screen.pendingDeferredTrailerMounts instanceof Map) {
    return screen.pendingDeferredTrailerMounts;
  }
  if (!create) {
    return null;
  }
  const map = new Map();
  screen.pendingDeferredTrailerMounts = map;
  return map;
}

function cancelDeferredTrailerMountEntry(screen, container) {
  if (!screen || !container) {
    return false;
  }
  const pendingMap = getOwnPendingDeferredTrailerMounts(screen);
  const entry = pendingMap?.get(container);
  if (!entry) {
    return false;
  }
  entry.cancelled = true;
  if (entry.timerId && typeof clearTimeout === "function") {
    clearTimeout(entry.timerId);
  }
  entry.timerId = 0;
  pendingMap.delete(container);
  if (!container.firstElementChild && !container.classList?.contains?.("is-active")) {
    screen.mountedHomeTrailerLayers?.delete(container);
  }
  return true;
}

function cancelAllDeferredTrailerMountEntries(screen) {
  const pendingMap = getOwnPendingDeferredTrailerMounts(screen);
  if (!pendingMap || pendingMap.size === 0) {
    return;
  }
  const entries = Array.from(pendingMap.entries());
  pendingMap.clear();
  entries.forEach(([container, entry]) => {
    entry.cancelled = true;
    if (entry.timerId && typeof clearTimeout === "function") {
      clearTimeout(entry.timerId);
    }
    entry.timerId = 0;
    if (container && !container.firstElementChild && !container.classList?.contains?.("is-active")) {
      screen.mountedHomeTrailerLayers?.delete(container);
    }
  });
}

function setTrailerFrameMuted(frame, muted) {
  try {
    frame.contentWindow?.postMessage(
      {
        source: "nuvio-detail-trailer",
        type: "command",
        command: "setMuted",
        payload: { muted: Boolean(muted) }
      },
      "*"
    );
  } catch (_) {}
}

function getOwnExpandedPosterCards(screen, { create = false } = {}) {
  if (!screen) {
    return null;
  }
  const hasOwn = Object.prototype.hasOwnProperty.call(screen, "activeExpandedPosterCards");
  if (hasOwn && screen.activeExpandedPosterCards instanceof Set) {
    return screen.activeExpandedPosterCards;
  }
  if (!create) {
    return null;
  }
  const set = new Set();
  screen.activeExpandedPosterCards = set;
  return set;
}

export function createHomeScreenMethods13() {
  const {
    metaRepository,
    isCollectionFolderItem,
    resolveTrailerSource,
    withTimeout,
    resolveTrailerMetaWithTmdbFallback,
    extractYear,
    LayoutPreferences,
    homeTrailerCaptionOptions,
    applyTrailerAudioPreferences,
    resolveVetroDirectTrailer,
    attachTrailerVideoStream,
    destroyTrailerVideoStream
  } = internals;

  // Android ModernHomeHero autoCropLetterbox = fullScreen: the windowed hero has its fixed overscan instead.
  const cropFullScreenHeroLetterbox = (container, element, source, video = null) => {
    if (container.classList?.contains?.("home-hero-trailer-layer") && container.closest?.(".home-modern-fullscreen-backdrop")) {
      void applyTrailerLetterboxZoom(element, source.ytId, { video });
    }
  };

  return {
    cancelDeferredTrailerMount(container) {
      return cancelDeferredTrailerMountEntry(this, container);
    },
    cancelPendingDeferredTrailerMounts() {
      cancelAllDeferredTrailerMountEntries(this);
    },
    mountTrailerLayer(container, source, onReady = null) {
      if (!container || !source) {
        return;
      }
      if (this.mountedHomeTrailerLayers instanceof Set && this.mountedHomeTrailerLayers.size > 0) {
        Array.from(this.mountedHomeTrailerLayers).forEach((otherLayer) => {
          if (otherLayer && otherLayer !== container) {
            cancelDeferredTrailerMountEntry(this, otherLayer);
            this.clearTrailerLayer(otherLayer);
          }
        });
      }
      cancelDeferredTrailerMountEntry(this, container);
      this.cancelTrailerLayerCleanup?.(container);
      const pendingHide = this.homeTrailerLayerHideTimers?.get?.(container);
      if (pendingHide) {
        clearTimeout(pendingHide);
        this.homeTrailerLayerHideTimers.delete(container);
      }
      container.classList.remove("is-trailer-layer-idle-hidden");
      container.__nuvioTrailerPaused = false;
      if (source.kind === "youtube" && source.embedUrl) {
        const existingFrame = container.querySelector("iframe");
        // A trailer left before its reveal would come back with YouTube's startup chrome.
        if (existingFrame?.dataset?.trailerSrc === source.embedUrl && existingFrame.dataset.trailerBootDrop !== "true") {
          existingFrame.__nuvioTrailerStopped = false;
          delete existingFrame.dataset.ambientTrailerPlaying;
          // Same trailer already mounted: reveal it instead of clearing and
          // rebuilding the YouTube iframe, whose teardown is expensive on TV.
          try {
            existingFrame.contentWindow?.postMessage(
              {
                source: "nuvio-detail-trailer",
                type: "command",
                command: "play",
                payload: {}
              },
              "*"
            );
          } catch (_) {}
          // The proxy holds audio until a reveal; a re-focused trailer has
          // already been revealed once, so restore its sound here.
          if (source.muted === false) {
            setTrailerFrameMuted(existingFrame, false);
          }
          container.classList.add("is-active");
          (this.mountedHomeTrailerLayers ||= new Set()).add(container);
          const posterCard = container.closest?.(".home-poster-card");
          if (posterCard) {
            getOwnExpandedPosterCards(this, { create: true })?.add(posterCard);
          }
          onReady?.();
          return;
        }
      }
      this.clearTrailerLayer(container);
      if (source.kind === "youtube" && source.embedUrl) {
        const deferQuietMs = Math.max(0, Number(source.deferYoutubeFallbackQuietMs || 0));
        if (deferQuietMs > 0 && typeof setTimeout === "function") {
          const getOwnLastInputAt = () =>
            Object.prototype.hasOwnProperty.call(this, "lastHomeInputAt") ? Number(this.lastHomeInputAt || 0) : 0;
          const isQuietNow = () => {
            if (isTrailerCameraScrolling(this)) {
              return false;
            }
            const lastInputAt = getOwnLastInputAt();
            if (lastInputAt <= 0) {
              return true;
            }
            return Date.now() - lastInputAt >= deferQuietMs;
          };
          if (!isQuietNow()) {
            const pendingMap = getOwnPendingDeferredTrailerMounts(this, { create: true });
            const capturedFlowToken = Number(this.focusedPosterFlowToken || 0);
            const capturedHomeLoadToken = Number(this.homeLoadToken || 0);
            const capturedFolderLoadToken = Number(this.folderLoadToken || 0);
            const capturedFocusedNode = typeof this.getCurrentFocusedNode === "function" ? this.getCurrentFocusedNode() : null;
            const posterCard = container.closest?.(".home-poster-card") || null;
            // Track container in mountedHomeTrailerLayers so clearTrailerLayer(container)
            // or clearHomeTrailerLayers() immediately invalidates this deferred mount.
            (this.mountedHomeTrailerLayers ||= new Set()).add(container);
            const entry = {
              timerId: 0,
              cancelled: false
            };
            const isCancelled = () => {
              if (entry.cancelled || pendingMap.get(container) !== entry) {
                return true;
              }
              if (this.mountedHomeTrailerLayers && !this.mountedHomeTrailerLayers.has(container)) {
                return true;
              }
              if (this.homeDomPreserved) {
                return true;
              }
              if (container.isConnected === false) {
                return true;
              }
              if (Number(this.focusedPosterFlowToken || 0) !== capturedFlowToken) {
                return true;
              }
              if (Number(this.homeLoadToken || 0) !== capturedHomeLoadToken) {
                return true;
              }
              if (Number(this.folderLoadToken || 0) !== capturedFolderLoadToken) {
                return true;
              }
              if (posterCard && (posterCard.isConnected === false || !posterCard.classList?.contains?.("focused"))) {
                return true;
              }
              if (capturedFocusedNode) {
                const liveFocused = typeof this.getCurrentFocusedNode === "function" ? this.getCurrentFocusedNode() : null;
                if (
                  liveFocused !== capturedFocusedNode ||
                  capturedFocusedNode.isConnected === false ||
                  (capturedFocusedNode.classList && !capturedFocusedNode.classList.contains("focused"))
                ) {
                  return true;
                }
              }
              return false;
            };
            const computeDelayMs = () => {
              if (isTrailerCameraScrolling(this)) {
                return VETRO_UNAVAILABLE_YOUTUBE_FALLBACK_POLL_MS;
              }
              const lastInputAt = getOwnLastInputAt();
              const remaining = lastInputAt > 0 ? deferQuietMs - (Date.now() - lastInputAt) : 0;
              return Math.min(deferQuietMs, Math.max(20, remaining));
            };
            const pollQuiet = () => {
              entry.timerId = 0;
              if (isCancelled()) {
                if (pendingMap.get(container) === entry) {
                  pendingMap.delete(container);
                }
                if (!container.firstElementChild && !container.classList?.contains?.("is-active")) {
                  this.mountedHomeTrailerLayers?.delete(container);
                }
                return;
              }
              if (!isQuietNow()) {
                entry.timerId = setTimeout(pollQuiet, computeDelayMs());
                return;
              }
              pendingMap.delete(container);
              this.mountTrailerLayer(
                container,
                {
                  ...source,
                  deferYoutubeFallbackQuietMs: 0
                },
                onReady
              );
            };
            pendingMap.set(container, entry);
            entry.timerId = setTimeout(pollQuiet, computeDelayMs());
            return;
          }
        }
        const frame = document.createElement("iframe");
        frame.__nuvioTrailerStopped = false;
        frame.className = "home-inline-trailer-frame";
        frame.dataset.trailerSrc = source.embedUrl;
        frame.src = source.embedUrl;
        frame.title = "Trailer preview";
        frame.allow = "autoplay; encrypted-media; picture-in-picture";
        frame.allowFullscreen = true;
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        frame.tabIndex = -1;
        frame.inert = true;
        frame.setAttribute?.("tabindex", "-1");
        frame.setAttribute?.("aria-hidden", "true");
        frame.setAttribute?.("inert", "");
        let revealTimer = 0;
        let fallbackTimer = 0;
        let revealed = false;
        let proxyReadyReceived = false;
        let focusReclaimTimer = 0;
        const reclaimHomeFocusFromFrame = () => {
          if (focusReclaimTimer || typeof document === "undefined" || document.activeElement !== frame) {
            return;
          }
          // A cross-origin iframe keeps keyboard routing until the focus change
          // completes, so blur() synchronously here is silently ignored. Defer
          // the reclaim by one task, otherwise the TV remote stays captured.
          focusReclaimTimer = setTimeout(() => {
            focusReclaimTimer = 0;
            if (typeof document === "undefined" || document.activeElement !== frame) {
              return;
            }
            try {
              frame.blur?.();
            } catch (_) {}
            const focused = this.container?.querySelector?.(".focusable.focused") || this.container?.querySelector?.(".focusable") || null;
            if (focused) {
              try {
                focused.focus?.({ preventScroll: true });
              } catch (_) {
                focused.focus?.();
              }
            }
          }, 0);
        };
        const tryNextTrailerCandidate = () => {
          if (frame.__nuvioTrailerStopped || container.__nuvioTrailerPaused) {
            return false;
          }
          const candidates = Array.isArray(source.candidates) ? source.candidates.filter(Boolean) : [];
          const nextId = candidates[0];
          if (!nextId) {
            return false;
          }
          const nextSource = applyTrailerAudioPreferences(
            { kind: "youtube", ytId: nextId, candidates: candidates.slice(1) },
            this.layoutPrefs || {}
          );
          if (!nextSource?.embedUrl) {
            return false;
          }
          if (this.heroTrailerPlaybackState && container.classList?.contains?.("home-hero-trailer-layer")) {
            this.heroTrailerPlaybackState.source = nextSource;
          }
          this.mountTrailerLayer(container, nextSource, onReady);
          return true;
        };
        const abortFailedTrailer = () => {
          if (tryNextTrailerCandidate()) {
            return;
          }
          frame.dataset.ambientTrailerPlaying = "false";
          if (container.classList?.contains?.("home-hero-trailer-layer")) {
            this.setHeroTrailerActive?.(false);
            this.heroTrailerPlaybackState = null;
          } else {
            const posterCard = container.closest?.(".home-poster-card");
            if (posterCard) {
              posterCard.classList?.remove?.("is-trailer-active");
              if (!posterCard.classList?.contains?.("is-expanded")) {
                getOwnExpandedPosterCards(this)?.delete(posterCard);
              }
            }
          }
          this.clearTrailerLayer(container);
        };
        const reveal = (delayMs = 0) => {
          if (revealed || revealTimer || frame.__nuvioTrailerStopped || container.__nuvioTrailerPaused) {
            return;
          }
          revealTimer = setTimeout(() => {
            revealTimer = 0;
            if (revealed || !frame.isConnected || frame.parentElement !== container) {
              return;
            }
            // Focus moved away while the startup chrome was settling: the layer
            // was paused and hidden, so a late reveal would bring back a still.
            if (frame.__nuvioTrailerStopped || container.__nuvioTrailerPaused || frame.dataset.ambientTrailerPlaying === "false") {
              return;
            }
            revealed = true;
            frame.dataset.trailerRevealed = "true";
            if (fallbackTimer) {
              clearTimeout(fallbackTimer);
              fallbackTimer = 0;
            }
            container.classList.add("is-active");
            // Home keeps the layer covered until YouTube's startup chrome
            // settles, so the proxy holds its audio until this reveal.
            if (source.muted === false) {
              setTrailerFrameMuted(frame, false);
            }
            onReady?.();
          }, delayMs);
        };
        let lastTrailerTime = 0;
        const handleProxyMessage = (event) => {
          if (event?.source !== frame.contentWindow) {
            return;
          }
          const data = event?.data;
          if (!data || typeof data !== "object" || data.source !== "nuvio-youtube-proxy") {
            return;
          }
          if (frame.__nuvioTrailerStopped || container.__nuvioTrailerPaused) {
            frame.dataset.ambientTrailerPlaying = "false";
            const stoppedState = data.type === "state" && data.state && typeof data.state === "object" ? data.state : null;
            if (data.type === "firstFrame" || (stoppedState && stoppedState.paused === false)) {
              try {
                frame.contentWindow?.postMessage(
                  {
                    source: "nuvio-detail-trailer",
                    type: "command",
                    command: "pause",
                    payload: {}
                  },
                  "*"
                );
              } catch (_) {}
            }
            return;
          }
          if (data.type === "ready") {
            proxyReadyReceived = true;
            frame.dataset.trailerPlayerReady = "true";
            return;
          }
          if (data.type === "error") {
            abortFailedTrailer();
            return;
          }
          if (data.type === "ended") {
            frame.dataset.ambientTrailerPlaying = "false";
          }
          if (data.type === "firstFrame") {
            frame.dataset.ambientTrailerPlaying = String(frame.dataset.ambientTrailerLooped !== "true");
            reveal(YOUTUBE_TRAILER_CHROME_SETTLE_MS);
            return;
          }
          const state = data.type === "state" && data.state && typeof data.state === "object" ? data.state : null;
          if (state && proxyReadyReceived && state.controllable === false) {
            abortFailedTrailer();
            return;
          }
          if (state) {
            this.trackHomeTrailerHandoff?.(container, source, state);
            // The embed loops; Android plays a trailer once and then lets the
            // idle period start, so only the first pass counts as playing.
            const time = Number(state.currentTime || 0);
            if (time + 1 < lastTrailerTime) {
              frame.dataset.ambientTrailerLooped = "true";
            }
            lastTrailerTime = time;
            frame.dataset.ambientTrailerPlaying = String(
              frame.dataset.ambientTrailerLooped !== "true" && state.paused === false && state.loading === false
            );
          }
          if (state && Number(state.currentTime || 0) > 0 && state.paused === false) {
            reveal(YOUTUBE_TRAILER_CHROME_SETTLE_MS);
          } else if (state && state.controllable === false && state.loading === false) {
            reveal(YOUTUBE_FALLBACK_CHROME_SETTLE_MS);
          }
        };
        const cleanup = () => {
          window.removeEventListener("message", handleProxyMessage);
          window.removeEventListener?.("blur", reclaimHomeFocusFromFrame);
          if (focusReclaimTimer) {
            clearTimeout(focusReclaimTimer);
            focusReclaimTimer = 0;
          }
          if (revealTimer) {
            clearTimeout(revealTimer);
            revealTimer = 0;
          }
          if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = 0;
          }
        };
        this.homeTrailerFrameCleanup ||= new WeakMap();
        this.homeTrailerFrameCleanup.set(frame, cleanup);
        window.addEventListener("message", handleProxyMessage);
        window.addEventListener?.("blur", reclaimHomeFocusFromFrame);
        frame.addEventListener(
          "load",
          () => {
            if (!revealed && !frame.__nuvioTrailerStopped && !container.__nuvioTrailerPaused) {
              fallbackTimer = setTimeout(() => reveal(), 7000);
            }
          },
          { once: true }
        );
        container.appendChild(frame);
        cropFullScreenHeroLetterbox(container, frame, source);
        (this.mountedHomeTrailerLayers ||= new Set()).add(container);
        const framePosterCard = container.closest?.(".home-poster-card");
        if (framePosterCard) {
          getOwnExpandedPosterCards(this, { create: true })?.add(framePosterCard);
        }
        return;
      }
      if (source.kind === "video" && source.url) {
        const shouldMute = source.muted !== false;
        const video = document.createElement("video");
        video.__nuvioTrailerStopped = false;
        video.className = "home-inline-trailer-video";
        video.autoplay = true;
        video.controls = false;
        video.loop = true;
        video.playsInline = true;
        video.defaultMuted = true;
        video.muted = true;
        video.preload = "auto";
        video.removeAttribute?.("controls");
        video.setAttribute("autoplay", "");
        video.setAttribute("loop", "");
        video.setAttribute("playsinline", "");
        video.setAttribute("webkit-playsinline", "");
        video.setAttribute("muted", "");
        try {
          video.disableRemotePlayback = true;
        } catch (_) {}

        let didActivate = false;
        let fatalFallbackTriggered = false;
        const handleFatalVideoFailure = () => {
          if (fatalFallbackTriggered || video.__nuvioTrailerStopped || container.__nuvioTrailerPaused || container.isConnected === false) {
            return;
          }
          if (video.parentElement && video.parentElement !== container) {
            return;
          }
          fatalFallbackTriggered = true;
          const isHeroLayer = Boolean(container.classList?.contains?.("home-hero-trailer-layer"));
          const failedPosterCard = isHeroLayer ? null : container.closest?.(".home-poster-card") || null;
          const failedFlowKey = isHeroLayer
            ? String(this.heroTrailerPlaybackState?.key || "")
            : failedPosterCard && typeof this.getFocusedPosterFlowKey === "function"
              ? String(this.getFocusedPosterFlowKey(failedPosterCard) || "")
              : "";
          if (
            failedFlowKey &&
            Object.prototype.hasOwnProperty.call(this, "focusedPosterTrailerSourcePromises") &&
            this.focusedPosterTrailerSourcePromises instanceof Map
          ) {
            this.focusedPosterTrailerSourcePromises.delete(failedFlowKey);
          }
          if (!didActivate && source.fallbackYoutube) {
            const fallbackSource =
              typeof applyTrailerAudioPreferences === "function"
                ? applyTrailerAudioPreferences(source.fallbackYoutube, this.layoutPrefs)
                : source.fallbackYoutube;
            if (fallbackSource) {
              if (this.heroTrailerPlaybackState && isHeroLayer) {
                this.heroTrailerPlaybackState.source = fallbackSource;
              }
              this.mountTrailerLayer(container, fallbackSource, onReady);
              return;
            }
          }
          if (isHeroLayer) {
            this.setHeroTrailerActive?.(false);
            this.heroTrailerPlaybackState = null;
          } else if (failedPosterCard) {
            failedPosterCard.classList?.remove?.("is-trailer-active");
            if (!failedPosterCard.classList?.contains?.("is-expanded")) {
              getOwnExpandedPosterCards(this)?.delete(failedPosterCard);
            }
          }
          this.clearTrailerLayer(container);
        };
        const activate = () => {
          if (
            didActivate ||
            video.__nuvioTrailerStopped ||
            container.__nuvioTrailerPaused ||
            video.isConnected === false ||
            (video.parentElement && video.parentElement !== container)
          ) {
            return;
          }
          didActivate = true;
          container.classList.add("is-active");
          if (!shouldMute) {
            const settleUnmute = () => {
              if (video.muted || video.isConnected === false || !container.classList?.contains?.("is-active")) {
                return;
              }
              // Autoplay policy paused the unmuted trailer: resume it muted so
              // the reveal never lands on a frozen frame.
              if (!video.paused) {
                return;
              }
              video.muted = true;
              video.setAttribute?.("muted", "");
              const retryPlay = video.play?.();
              if (retryPlay?.catch) {
                retryPlay.catch(() => {});
              }
            };
            video.muted = false;
            video.removeAttribute?.("muted");
            if (video.paused) {
              settleUnmute();
            } else {
              setTimeout(settleUnmute, 120);
            }
          }
          onReady?.();
        };
        const tryActivateOnPlaybackFrame = () => {
          if (didActivate) {
            return;
          }
          if (Number(video.readyState || 0) >= 2 && !video.paused) {
            activate();
          }
        };
        if (typeof video.requestVideoFrameCallback === "function") {
          video.requestVideoFrameCallback(() => {
            activate();
          });
        } else {
          video.addEventListener("playing", tryActivateOnPlaybackFrame);
        }
        let lastVideoTime = 0;
        const syncTrailerState = () => {
          if (video.__nuvioTrailerStopped || container.__nuvioTrailerPaused) {
            try {
              video.pause?.();
            } catch (_) {}
            return;
          }
          if (Number(video.currentTime || 0) > 0) {
            tryActivateOnPlaybackFrame();
          }
          if (video.currentTime + 1 < lastVideoTime) {
            video.dataset.ambientTrailerLooped = "true";
          }
          lastVideoTime = video.currentTime;
          this.trackHomeTrailerHandoff?.(container, source, {
            currentTime: Number(video.currentTime || 0),
            muted: shouldMute || Boolean(video.muted),
            paused: Boolean(video.paused)
          });
        };
        ["timeupdate", "play", "pause"].forEach((eventName) => {
          video.addEventListener(eventName, syncTrailerState);
        });
        video.addEventListener(
          "error",
          () => {
            console.warn("Home inline MP4 hero video failed", {
              url: String(source.url || ""),
              code: video.error?.code || 0,
              message: video.error?.message || ""
            });
            handleFatalVideoFailure();
          },
          { once: true }
        );
        container.appendChild(video);
        cropFullScreenHeroLetterbox(container, video, source, video);
        (this.mountedHomeTrailerLayers ||= new Set()).add(container);
        const videoPosterCard = container.closest?.(".home-poster-card");
        if (videoPosterCard) {
          getOwnExpandedPosterCards(this, { create: true })?.add(videoPosterCard);
        }
        const isVetroSource = Boolean(source?.streamType || source?.fallbackYoutube || Array.isArray(source?.subtitles));
        const captionOptions = typeof homeTrailerCaptionOptions === "function" ? homeTrailerCaptionOptions() : {};
        if (isVetroSource && typeof attachTrailerVideoStream === "function") {
          if (typeof detachTrailerVideoSource === "function") {
            detachTrailerVideoSource(video);
          }
          void attachTrailerVideoStream(video, source, {
            captionsEnabled: captionOptions.captionsEnabled === true,
            onFatalError: handleFatalVideoFailure
          });
        } else {
          if (typeof destroyTrailerVideoStream === "function") {
            destroyTrailerVideoStream(video);
          }
          if (typeof attachTrailerVideoSource === "function") {
            attachTrailerVideoSource(video, String(source.url || ""));
          } else {
            video.setAttribute("src", String(source.url || ""));
            try {
              video.load?.();
            } catch (_) {}
          }
        }
        if (!isVetroSource || (source.streamType !== "dash" && source.streamType !== "hls")) {
          const playAttempt = video.play?.();
          if (playAttempt?.catch) {
            playAttempt.catch((error) => {
              console.warn("Home inline MP4 hero video autoplay failed", error);
            });
          } else {
            setTimeout(() => {
              if (
                video.isConnected &&
                !didActivate &&
                !video.__nuvioTrailerStopped &&
                !container.__nuvioTrailerPaused &&
                Number(video.readyState || 0) >= 2 &&
                !video.paused
              ) {
                activate();
              }
            }, 500);
          }
        }
      }
    },
    releaseFocusedPosterArtwork(target) {
      if (!(target instanceof HTMLElement)) {
        return;
      }
      target.querySelectorAll?.(".home-poster-expanded-backdrop, .home-poster-expanded-logo").forEach((image) => {
        if (!image || typeof image.getAttribute !== "function") {
          return;
        }
        const source = String(image.dataset?.src || image.getAttribute("src") || "").trim();
        if (source) {
          image.dataset.src = source;
        }
        image.removeAttribute("src");
        if (image.dataset) {
          delete image.dataset.loadState;
          delete image.dataset.loadBound;
        }
      });
    },
    collapseFocusedPoster(node = this.expandedPosterNode, options = {}) {
      // Avoid overlapping flex-size transitions that leave stale poster layers on
      // constrained TV generations and low-end devices.
      const instant = Boolean(options?.instant || this.isPerformanceConstrained());
      const preserveHeroMedia = Boolean(options?.preserveHeroMedia);
      const excludeNode = options?.excludeNode instanceof HTMLElement ? options.excludeNode : null;
      const targets = new Set();
      if (node instanceof HTMLElement && node !== excludeNode) {
        targets.add(node);
      }
      if (this.expandedPosterNode instanceof HTMLElement && this.expandedPosterNode !== excludeNode) {
        targets.add(this.expandedPosterNode);
      }
      const expandedSet = getOwnExpandedPosterCards(this);
      if (expandedSet) {
        expandedSet.forEach((card) => {
          if (!card?.isConnected) {
            expandedSet.delete(card);
            return;
          }
          if (card !== excludeNode) {
            targets.add(card);
          }
        });
      }
      targets.forEach((target) => {
        const frame = target?.querySelector?.(".home-poster-frame") || null;
        const previousCardTransition = instant && target instanceof HTMLElement ? target.style.transition : "";
        const previousFrameTransition = instant && frame instanceof HTMLElement ? frame.style.transition : "";
        if (instant && target instanceof HTMLElement) {
          target.style.setProperty("transition", "none", "important");
        }
        if (instant && frame instanceof HTMLElement) {
          frame.style.setProperty("transition", "none", "important");
        }
        target.classList.remove("is-expanded", "is-trailer-active", "is-expanded-backdrop-ready");
        expandedSet?.delete(target);
        this.removeClassicExpandedPosterCopy(target);
        this.releaseFocusedPosterArtwork(target);
        const trailerLayer = target.querySelector(".home-poster-trailer-layer");
        cancelDeferredTrailerMountEntry(this, trailerLayer);
        // Tearing down a YouTube frame blocks the main thread for ~0.4s on TVs;
        // pause and hide now, destroy after the collapse/sidebar animation.
        this.scheduleTrailerLayerCleanup(trailerLayer);
        if (instant && target instanceof HTMLElement) {
          // Restore transitions asynchronously after the collapsed frame paints
          // instead of forcing a synchronous layout reflow inside keydown.
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (target.isConnected) {
                target.style.transition = previousCardTransition;
              }
              if (frame instanceof HTMLElement && frame.isConnected) {
                frame.style.transition = previousFrameTransition;
              }
            });
          });
        }
      });
      if (!preserveHeroMedia) {
        const heroLayer = this.container?.querySelector(".home-hero-trailer-layer");
        cancelDeferredTrailerMountEntry(this, heroLayer);
        if (!excludeNode) {
          cancelAllDeferredTrailerMountEntries(this);
        }
        this.scheduleTrailerLayerCleanup(heroLayer);
        this.setHeroTrailerActive(false);
        this.heroTrailerPlaybackState = null;
      }
      if (!this.expandedPosterNode?.isConnected || !this.expandedPosterNode?.classList?.contains("is-expanded")) {
        this.expandedPosterNode = null;
      }
      this.scheduleModernRowFadeUpdate?.({ refreshMetrics: true });
    },
    expandFocusedPoster(node) {
      if (!this.isExpandablePosterNode(node)) {
        return;
      }
      let hasOtherExpandedPosters = false;
      const expandedSet = getOwnExpandedPosterCards(this);
      if (expandedSet) {
        for (const card of expandedSet) {
          if (!card?.isConnected) {
            expandedSet.delete(card);
            continue;
          }
          if (card !== node) {
            hasOtherExpandedPosters = true;
            break;
          }
        }
      }
      if ((this.expandedPosterNode && this.expandedPosterNode !== node) || hasOtherExpandedPosters) {
        this.collapseFocusedPoster(this.expandedPosterNode, { excludeNode: node });
      }
      node.classList.add("is-expanded");
      getOwnExpandedPosterCards(this, { create: true })?.add(node);
      this.mountClassicExpandedPosterCopy(node);
      this.hydrateFocusedPosterAssets(node);
      this.expandedPosterNode = node;
      this.scheduleModernRowFadeUpdate?.({ refreshMetrics: true });
      requestAnimationFrame(() => {
        if (node.classList.contains("focused")) {
          this.revealExpandedPosterTrailingEdge(node);
        }
      });
    },
    // Android ContentCard swaps the Classic title and year for the expanded label while expanded.
    mountClassicExpandedPosterCopy(node) {
      const copy = node?.querySelector?.(".home-poster-copy");
      if (this.layoutMode !== "classic" || !(copy instanceof HTMLElement) || copy.querySelector(".home-poster-expanded-copy")) {
        return;
      }
      const item = this.getNodeHeroSource?.(node);
      if (!item) {
        return;
      }
      const { markup } = buildClassicExpandedPosterCopy(item, {
        showImdbRatings: showHomeRatings(this.layoutPrefs?.homeImdbRatingsVisibility)
      });
      copy.insertAdjacentHTML("beforeend", markup);
      copy.classList.add("has-expanded-copy");
      const description = copy.querySelector(".home-poster-expanded-description");
      if (!description || !this.layoutPrefs?.heroDescriptionAutoScrollEnabled) {
        return;
      }
      this.classicExpandedDescriptionScroller ||= createHeroDescriptionAutoScroller({
        isPaused: () => this.pauseOverlayVisible === true
      });
      requestAnimationFrame(() => {
        if (description.isConnected && node.classList.contains("is-expanded")) {
          this.classicExpandedDescriptionScroller.apply(description, true);
        }
      });
    },
    removeClassicExpandedPosterCopy(node) {
      const copy = node?.querySelector?.(".home-poster-copy");
      const expandedCopy = copy?.querySelector?.(".home-poster-expanded-copy");
      if (!expandedCopy) {
        return;
      }
      this.classicExpandedDescriptionScroller?.stop?.();
      expandedCopy.remove();
      copy.classList.remove("has-expanded-copy");
    },
    getExpandedPosterWidth(node) {
      if (this.layoutMode === "classic") {
        // Classic expands to a 16:9 backdrop of the poster's height.
        return Math.round((Number(node?.querySelector?.(".home-poster-frame")?.offsetHeight || 0) * 16) / 9);
      }
      if (!node?.classList?.contains("is-landscape") && !node?.classList?.contains("is-shape-landscape")) {
        const shell = this.container?.querySelector(".home-screen-shell");
        const metrics = shell ? this.getCachedModernPortraitPosterMetrics(shell) : null;
        if (Number(metrics?.expandedWidth) > 0) {
          return Number(metrics.expandedWidth);
        }
      }
      return Number(node?.offsetWidth || 0);
    },
    revealExpandedPosterTrailingEdge(node) {
      const track = node?.closest?.(".home-track");
      if (!track) {
        return;
      }
      // Android reveals only the expanded card's trailing edge, plus a small
      // margin. Realigning the card instead would drag the whole row under a
      // hovering pointer and turn the expansion into another hover target.
      const metrics = this.getTrackViewportMetrics(track);
      const trackRect = track.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const visibleRight = trackRect.left + Number(track.clientWidth || 0) - metrics.safeRightPadding;
      const overshoot = nodeRect.left + this.getExpandedPosterWidth(node) - visibleRight;
      if (overshoot <= 0) {
        return;
      }
      this.animateScroll(track, "x", Number(track.scrollLeft || 0) + overshoot + 30, this.getScrollDuration(160));
    },
    async getTrailerSourceForItem(item, { signal = null, isStale = null } = {}) {
      if (isCollectionFolderItem(item)) {
        return null;
      }
      const isAborted = () => Boolean(signal?.aborted || isStale?.());
      if (isAborted()) {
        return null;
      }
      const itemId = String(item?.id || item?.contentId || "").trim();
      const itemType = String(item?.type || item?.apiType || "movie").trim() || "movie";
      if (!itemId) {
        return null;
      }
      try {
        const itemMeta = { ...(item || {}), id: itemId, type: itemType };
        const inlineFallbackSource = resolveTrailerSource(itemMeta);
        const addonMetaPromise = inlineFallbackSource
          ? Promise.resolve({ status: "error" })
          : withTimeout(metaRepository.getMetaFromAllAddons(itemType, itemId), 3200, {
              status: "error",
              message: "timeout"
            });
        const [inlineSource, result] = await Promise.all([
          withTimeout(resolveTrailerMetaWithTmdbFallback(itemMeta, itemType), 2200, null),
          addonMetaPromise
        ]);
        if (isAborted()) {
          return null;
        }
        const youtubeSource =
          inlineSource ||
          inlineFallbackSource ||
          (result?.status === "success" ? resolveTrailerSource({ ...(result?.data || {}), id: itemId, type: itemType }) : null);
        const apiResolved = await withResolvedTrailerSource(youtubeSource, {
          title: String(itemMeta.name || "").trim(),
          year: typeof extractYear === "function" ? extractYear(itemMeta) : ""
        });
        if (isAborted()) {
          return null;
        }
        if (apiResolved?.kind === "video" && apiResolved.url) {
          return apiResolved;
        }
        if (youtubeSource?.kind === "youtube" && youtubeSource.ytId && typeof resolveVetroDirectTrailer === "function") {
          const captionOptions = typeof homeTrailerCaptionOptions === "function" ? homeTrailerCaptionOptions() : {};
          const directSource = await resolveVetroDirectTrailer({
            ytId: youtubeSource.ytId,
            captionsLanguage: captionOptions.captionsLanguage || "",
            ...(signal ? { signal } : {})
          });
          if (isAborted()) {
            return null;
          }
          if (directSource?.kind === "video" && directSource.url) {
            return {
              ...directSource,
              fallbackYoutube: youtubeSource
            };
          }
          const checkVetroUnavailable = typeof wasVetroTrailerUnavailable === "function" ? wasVetroTrailerUnavailable : null;
          const checkVetroActive =
            typeof isVetroDirectTrailerEnabledAndConfigured === "function" ? isVetroDirectTrailerEnabledAndConfigured : null;
          // When the local Vetro Shard is enabled/reachable and explicitly returned
          // HTTP 422 (restricted/unavailable video), keep full YouTube fallback
          // coverage on Home/FolderDetail inline previews, but defer mounting the
          // heavy YouTube iframe until input is quiet for >= 2000ms and camera
          // scrolling has stopped. Disabled/unreachable Vetro and Detail keep
          // immediate fallback unchanged.
          if (checkVetroUnavailable?.(youtubeSource.ytId) && (checkVetroActive ? checkVetroActive() : true)) {
            const fallbackSource = apiResolved?.kind === "youtube" ? apiResolved : youtubeSource;
            if (!fallbackSource) {
              return null;
            }
            return {
              ...fallbackSource,
              vetroUnavailableFallback: true,
              deferYoutubeFallbackQuietMs: VETRO_UNAVAILABLE_YOUTUBE_FALLBACK_QUIET_MS
            };
          }
        }
        return apiResolved;
      } catch (error) {
        console.warn("Home trailer preview lookup failed", error);
        return null;
      }
    },
    prefetchFocusedPosterTrailer(node, { flowToken = null } = {}) {
      if (!this.isExpandablePosterNode(node) || this.isCollectionFolderNode(node)) {
        return Promise.resolve(null);
      }
      const flowKey = this.getFocusedPosterFlowKey(node);
      if (!flowKey) {
        return Promise.resolve(null);
      }
      if (
        !Object.prototype.hasOwnProperty.call(this, "focusedPosterTrailerSourcePromises") ||
        !(this.focusedPosterTrailerSourcePromises instanceof Map)
      ) {
        this.focusedPosterTrailerSourcePromises = new Map();
      }
      const cache = this.focusedPosterTrailerSourcePromises;
      const cached = cache.get(flowKey);
      if (cached && !cached.__nuvioAbortController?.signal?.aborted) {
        return cached;
      }
      if (cached) {
        cache.delete(flowKey);
      }
      if (Object.prototype.hasOwnProperty.call(this, "focusedPosterPrefetchAbortController")) {
        try {
          this.focusedPosterPrefetchAbortController?.abort?.();
        } catch (_) {}
      }
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      this.focusedPosterPrefetchAbortController = controller;
      const expectedToken = Number(flowToken ?? this.focusedPosterFlowToken ?? 0);
      const isStale = () =>
        Boolean(controller?.signal?.aborted) || (expectedToken > 0 && Number(this.focusedPosterFlowToken || 0) !== expectedToken);
      const sourceItem = this.getNodeHeroSource(node);
      let promise = null;
      promise = this.getTrailerSourceForItem(sourceItem, {
        signal: controller?.signal || null,
        isStale
      })
        .catch((error) => {
          console.warn("Home trailer preview prefetch failed", error);
          return null;
        })
        .then((resolved) => {
          if (this.focusedPosterPrefetchAbortController === controller) {
            this.focusedPosterPrefetchAbortController = null;
          }
          if (!resolved && cache.get(flowKey) === promise) {
            cache.delete(flowKey);
          }
          return resolved;
        });
      promise.__nuvioAbortController = controller;
      cache.set(flowKey, promise);
      // Keep this session cache bounded while retaining the Android-style
      // focus prefetch for recently visited cards.
      while (cache.size > 32) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
      }
      return promise;
    },
    trackHomeTrailerHandoff(container, source, state) {
      const card = container?.closest?.(".home-poster-card") || null;
      const heroState = this.heroTrailerPlaybackState;
      const itemKey = card ? this.getFocusedPosterFlowKey(card) : String(heroState?.key || "");
      const ytId = String(source?.ytId || "");
      const url = String(source?.url || "");
      if (!itemKey || (!ytId && !url)) {
        // Direct <video> trailers have no YouTube id, but their progress feeds
        // the same Home-to-detail handoff.
        return;
      }
      this.homeTrailerHandoff = {
        itemKey,
        ytId,
        url,
        streamType: String(source?.streamType || "").trim(),
        subtitles: Array.isArray(source?.subtitles) ? source.subtitles.map((entry) => ({ ...entry })) : [],
        currentTime: Math.max(0, Number(state?.currentTime || 0)),
        muted: state?.muted === true,
        paused: state?.paused !== false,
        updatedAt: Date.now()
      };
    },
    getTrailerHandoffForNode(node, item = {}) {
      if (LayoutPreferences.get().focusedPosterTrailerContinueInDetails !== true) {
        return null;
      }
      const handoff = this.homeTrailerHandoff;
      if (!handoff || handoff.paused || !(handoff.currentTime > 0) || Date.now() - Number(handoff.updatedAt || 0) > 3000) {
        return null;
      }
      const key = item.itemId ? `${String(item.itemType || "movie").toLowerCase()}:${item.itemId}` : this.getFocusedPosterFlowKey(node);
      if (key && handoff.itemKey && handoff.itemKey !== key) {
        return null;
      }
      return {
        ytId: handoff.ytId,
        ...(handoff.url ? { url: handoff.url } : {}),
        ...(handoff.streamType ? { streamType: handoff.streamType } : {}),
        ...(Array.isArray(handoff.subtitles) && handoff.subtitles.length ? { subtitles: handoff.subtitles } : {}),
        currentTime: handoff.currentTime,
        muted: handoff.muted === true
      };
    }
  };
}
