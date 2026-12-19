import { LiveDurationGrowth, isLivePlayback, nextLiveDurationGrowth } from "./livePlaybackUi.js";
import { focusWithoutScroll } from "../../navigation/focusWithoutScroll.js";
import { CONTROLS_HIDE_TRANSITION_MS, OVERLAY_LAYOUT_SETTLE_MS, syncHtmlSubtitleClearance } from "./subtitleOverlayClearance.js";
/* eslint-disable no-unused-vars */
import * as internals from "./playerScreenContext.js";

const POST_PLAY_SURFACE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const TIZEN_AVPLAY_ENTER_COVER_FALLBACK_MS = 900;
const TIZEN_AVPLAY_ENTER_REVEAL_MS = 320;
const TIZEN_AVPLAY_EXIT_COVER_MS = 140;
const TIZEN_AVPLAY_EXIT_REVEAL_MS = 220;
const TIZEN_AVPLAY_SETTLE_FRAMES = 3;
const TIZEN_AVPLAY_SURFACE_VEIL_ATTR = "data-post-play-surface-veil";

function supportsPostPlayPolygonClipPath() {
  return (
    typeof globalThis.CSS?.supports === "function" &&
    globalThis.CSS.supports("clip-path", "polygon(evenodd, 0px 0px, 100% 0px, 100% 100%, 0px 100%)")
  );
}

function prefersReducedPostPlayMotion() {
  return Boolean(
    typeof globalThis.window?.matchMedia === "function" && globalThis.window.matchMedia("(prefers-reduced-motion: reduce)")?.matches
  );
}

function buildPostPlayCutoutClipPath(rect = {}) {
  const x = Math.max(0, Math.round(Number(rect.x || 0)));
  const y = Math.max(0, Math.round(Number(rect.y || 0)));
  const width = Math.max(0, Math.round(Number(rect.width || 0)));
  const height = Math.max(0, Math.round(Number(rect.height || 0)));
  const right = x + width;
  const bottom = y + height;
  return `polygon(evenodd, 0px 0px, 100% 0px, 100% 100%, 0px 100%, 0px ${y}px, ${x}px ${y}px, ${x}px ${bottom}px, ${right}px ${bottom}px, ${right}px ${y}px, 0px ${y}px)`;
}

function removePostPlaySurfaceVeil(root, mount) {
  root?.querySelector?.(`[${TIZEN_AVPLAY_SURFACE_VEIL_ATTR}="true"]`)?.remove?.();
  mount?.querySelector?.(`[${TIZEN_AVPLAY_SURFACE_VEIL_ATTR}="true"]`)?.remove?.();
}

function createPostPlaySurfaceVeil(host, background, rect, viewportWidth, viewportHeight, initialOpacity = 1, { zIndex = "35" } = {}) {
  host?.querySelector?.(`[${TIZEN_AVPLAY_SURFACE_VEIL_ATTR}="true"]`)?.remove?.();
  if (typeof globalThis.document?.createElement !== "function" || typeof host?.appendChild !== "function") {
    return null;
  }
  const veil = globalThis.document.createElement("div");
  veil.setAttribute?.(TIZEN_AVPLAY_SURFACE_VEIL_ATTR, "true");
  veil.setAttribute?.("aria-hidden", "true");
  Object.assign(veil.style, {
    position: "absolute",
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    right: "auto",
    bottom: "auto",
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    zIndex: String(zIndex),
    overflow: "hidden",
    pointerEvents: "none",
    background: "#000",
    opacity: String(initialOpacity),
    willChange: "opacity",
    transform: "translateZ(0)"
  });
  if (background?.querySelector) {
    const inner = globalThis.document.createElement("div");
    Object.assign(inner.style, {
      position: "absolute",
      left: `${-rect.x}px`,
      top: `${-rect.y}px`,
      width: `${viewportWidth}px`,
      height: `${viewportHeight}px`,
      pointerEvents: "none"
    });
    const backdropClone = background.querySelector(".player-post-play-backdrop")?.cloneNode?.(true);
    const scrimClone = background.querySelector(".player-post-play-scrim")?.cloneNode?.(true);
    if (backdropClone) {
      if (typeof backdropClone.querySelectorAll === "function") {
        backdropClone.querySelectorAll(".is-entering:not(.is-loaded)").forEach((node) => node.remove?.());
        backdropClone.querySelectorAll("img").forEach((img) => {
          img.decoding = "sync";
          if (img.style) {
            img.style.opacity = "1";
            img.style.transition = "none";
          }
        });
      }
      inner.appendChild(backdropClone);
    }
    if (scrimClone) {
      inner.appendChild(scrimClone);
    }
    veil.appendChild(inner);
  }
  host.appendChild(veil);
  return veil;
}

function postPlayUiScale() {
  return Number(globalThis.__NUVIO_WEBOS_UI_PLANE__?.scale) || 1;
}

export function createPlayerScreenMethods29() {
  const { PlayerController, Environment, STARTUP_PLAYBACK_ADVANCE_EPSILON_SECONDS, BUFFERING_SPINNER_STALL_MS, interpolatePostPlayRect } =
    internals;

  return {
    setPostPlaySubtitleOutputHidden(hidden) {
      const next = Boolean(hidden);
      if (next === this.postPlaySubtitleOutputHidden) {
        return;
      }
      this.postPlaySubtitleOutputHidden = next;
      // Android hides the subtitle renderers while the post-play window owns
      // the player. Mute only the output so the selected track survives.
      // HTML text tracks are muted too: hidden keeps the track alive without
      // painting it, so an HLS/MP4 source cannot leak cues into the mini.
      const textTracks = this.getVideoTextTrackList?.();
      const tracks = textTracks ? Array.from(textTracks).filter(Boolean) : [];
      if (next) {
        this.postPlayHiddenTextTrackIndexes = tracks
          .map((track, index) => (track.mode === "showing" ? index : -1))
          .filter((index) => index >= 0);
        this.postPlayHiddenTextTrackIndexes.forEach((index) => {
          try {
            tracks[index].mode = "hidden";
          } catch (_) {
            // Best effort on older engines.
          }
        });
      } else {
        (this.postPlayHiddenTextTrackIndexes || []).forEach((index) => {
          try {
            const track = tracks[index];
            if (track && track.mode !== "disabled") {
              track.mode = "showing";
            }
          } catch (_) {
            // Best effort on older engines.
          }
        });
        this.postPlayHiddenTextTrackIndexes = [];
      }
      if (Environment.isTizen() && PlayerController.isUsingAvPlay?.()) {
        if (PlayerController.avplaySeekInFlight) {
          // Samsung rejects other AVPlay calls until seekTo() reports back.
          // Clear the memo so the next overlay sync retries the mute.
          this.postPlaySubtitleOutputHidden = undefined;
          return;
        }
        try {
          PlayerController.getAvPlay?.()?.setSilentSubtitle?.(next ? true : PlayerController.avplaySubtitleRenderMode === "html");
        } catch (_) {
          // Best effort on older AVPlay builds.
        }
        return;
      }
      if (Environment.isWebOS() && PlayerController.isUsingNativePlayback?.()) {
        const mediaId = PlayerController.syncNativeMediaId?.();
        if (!mediaId) {
          return;
        }
        PlayerController.requestWebOsMediaCommand?.("setSubtitleEnable", {
          mediaId,
          enable: !next
        }).catch(() => {
          // Ignore Luna subtitle output failures.
        });
      }
    },
    syncPostPlayPlayerSurface(state = this.getPostPlayState()) {
      const usingAvPlay = Boolean(Environment.isTizen() && PlayerController.isUsingAvPlay?.());
      const video = PlayerController.video;
      // Reading this native object can force style updates even on webOS.
      // Only Tizen uses the AVPlay surface; retain its visibility lifecycle.
      const avPlayObject = Environment.isTizen() ? document.getElementById("avPlayerObject") : null;
      const background = this.uiRefs?.postPlay?.querySelector(".player-post-play-background");
      const hidden = Boolean(state.isVisible && (state.isTrailerPlaying || state.hasAutoPlayedTrailer));
      const hasBackground = Boolean(background);
      const loadingMini = Boolean(usingAvPlay && !hidden && state.isVisible && (state.isLoadingRecommendation || !hasBackground));
      const mode = hidden ? "hidden" : loadingMini ? "mini-loading" : state.isVisible ? "mini" : "normal";
      const isMiniMode = mode === "mini" || mode === "mini-loading";
      const syncAvPlayVisibility = () => {
        if (!avPlayObject?.style) {
          return;
        }
        if (this.postPlayAvPlaySurfaceNode === avPlayObject && this.postPlayAvPlaySurfaceHidden === hidden) {
          return;
        }
        this.postPlayAvPlaySurfaceNode = avPlayObject;
        this.postPlayAvPlaySurfaceHidden = hidden;
        const visibility = hidden ? "hidden" : "visible";
        if (avPlayObject.style.visibility !== visibility) {
          avPlayObject.style.visibility = visibility;
        }
      };
      if (mode === "normal" && !this.postPlayPlayerSurfaceStateKey) {
        // The UI tick runs this several times a second. While the post-play
        // window is away, only clear state a previous trailer could have left
        // behind, and skip the unchanged writes on every later tick.
        if (background?.classList?.contains?.("has-player-window")) {
          background.classList.remove("has-player-window");
        }
        if (background?.style?.clipPath) {
          background.style.clipPath = "";
          background.style.webkitClipPath = "";
        }
        syncAvPlayVisibility();
        // A previous trailer can leave the reused player element hidden/rounded.
        if (video?.style?.borderRadius) video.style.borderRadius = "";
        return;
      }
      const viewportWidth = Math.max(1, Math.round(Number(window.innerWidth || 1920)));
      const viewportHeight = Math.max(1, Math.round(Number(window.innerHeight || 1080)));
      const fullRect = { x: 0, y: 0, width: viewportWidth, height: viewportHeight };
      const key = `${mode}:${usingAvPlay}:${viewportWidth}x${viewportHeight}:${document.documentElement?.dir || "ltr"}`;
      const targetRect = { ...fullRect };
      if (isMiniMode) {
        const miniInset = Math.round(32 * postPlayUiScale());
        targetRect.width = Math.round(viewportWidth * 0.32);
        targetRect.height = Math.round(targetRect.width * (9 / 16));
        targetRect.x = document.documentElement?.dir === "rtl" ? miniInset : viewportWidth - targetRect.width - miniInset;
        targetRect.y = miniInset;
      }

      const nativeViewport = PlayerController.getAvPlayViewportSize?.() || { width: 1920, height: 1080 };
      // Android resizes the player surface and keeps the selected aspect mode
      // inside it; the mini window must not force a stretched picture.
      const avPlayDisplayMethod = this.aspectDisplayMethod || "PLAYER_DISPLAY_MODE_LETTER_BOX";
      const applyAvPlayDisplayRect = (rect) => {
        this.postPlayPlayerSurfaceRect = { ...rect };
        // AVPlay uses 1920x1080 coordinates, independently of the CSS viewport.
        PlayerController.setAvPlayDisplayRect?.(
          {
            x: (rect.x * nativeViewport.width) / viewportWidth,
            y: (rect.y * nativeViewport.height) / viewportHeight,
            width: (rect.width * nativeViewport.width) / viewportWidth,
            height: (rect.height * nativeViewport.height) / viewportHeight
          },
          avPlayDisplayMethod,
          { honorRect: true }
        );
      };

      // The background is re-created when recommendations/focus change. Reapply
      // its opening even when the playback surface is already in the right mode.
      // While entering the mini window the opening must sit on the final rect:
      // following the still-fullscreen video plane would expose the ending
      // movie across the recommendation backdrop for the whole tween.
      const usePolygonClipPath = supportsPostPlayPolygonClipPath();
      const clearBackgroundCutout = (node) => {
        if (!node) return;
        node.classList?.remove?.("has-player-window");
        if (node.style) {
          node.style.webkitClipPath = "";
          node.style.clipPath = "";
        }
      };
      let lastBackgroundNode = null;
      let lastPlayerWindowNode = null;
      let lastBackgroundKey = "";
      const syncBackground = (rect) => {
        const currentBg = this.uiRefs?.postPlay?.querySelector(".player-post-play-background");
        const playerWindow = this.uiRefs?.postPlay?.querySelector(".player-post-play-player-window");
        const bgKey = `${mode}:${usePolygonClipPath}:${this.postPlayAvPlayCoverActive}:${this.postPlayAvPlayRevealActive}:${rect.x},${rect.y},${rect.width}x${rect.height}`;
        if (currentBg === lastBackgroundNode && playerWindow === lastPlayerWindowNode && bgKey === lastBackgroundKey) {
          return;
        }
        lastBackgroundNode = currentBg;
        lastPlayerWindowNode = playerWindow;
        lastBackgroundKey = bgKey;
        if (playerWindow?.style) {
          Object.assign(playerWindow.style, {
            left: `${rect.x}px`,
            right: "auto",
            top: `${rect.y}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`
          });
        }
        if (!currentBg) return;
        if (mode === "hidden" || mode === "mini-loading" || (mode === "mini" && this.postPlayAvPlayCoverActive)) {
          if (mode === "mini" && this.postPlayAvPlayCoverActive && playerWindow?.style) {
            playerWindow.style.transition = "";
            playerWindow.style.opacity = "0";
            playerWindow.style.transform = "scale(0.96)";
          }
          clearBackgroundCutout(currentBg);
          return;
        }
        if (mode === "mini" && this.postPlayAvPlayRevealActive && playerWindow?.style) {
          if (typeof this.postPlayAvPlayRevealWindowSync === "function") {
            this.postPlayAvPlayRevealWindowSync(playerWindow);
          } else if (!playerWindow.style.opacity) {
            playerWindow.style.opacity = "0";
            playerWindow.style.transform = "scale(0.96)";
          }
        }
        if (usePolygonClipPath && currentBg.style) {
          const clipPath = buildPostPlayCutoutClipPath(rect);
          currentBg.style.webkitClipPath = clipPath;
          currentBg.style.clipPath = clipPath;
          currentBg.classList?.remove?.("has-player-window");
          return;
        }
        const size = `100% 100%, ${rect.width}px ${rect.height}px`;
        const position = `0px 0px, ${rect.x}px ${rect.y}px`;
        currentBg.style.webkitMaskSize = size;
        currentBg.style.maskSize = size;
        currentBg.style.webkitMaskPosition = position;
        currentBg.style.maskPosition = position;
        currentBg.classList.toggle("has-player-window", true);
      };
      syncAvPlayVisibility();
      if (key === this.postPlayPlayerSurfaceStateKey) {
        if (usingAvPlay && this.postPlayAvPlayExitActive) {
          return;
        }
        const dialogOpen = Boolean(this.postPlayManualDialogVisible || this.postPlaySynopsisVisible);
        const liveRecId = String(background?.querySelector?.(".player-post-play-backdrop")?.dataset?.recommendationId || "");
        const veilStaleRecommendation = Boolean(
          this.postPlayAvPlayActiveVeil &&
          this.postPlayAvPlayVeilRecommendationId &&
          liveRecId &&
          liveRecId !== this.postPlayAvPlayVeilRecommendationId
        );
        if (usingAvPlay && (dialogOpen || veilStaleRecommendation) && (this.postPlayAvPlayRevealActive || this.postPlayAvPlayActiveVeil)) {
          const needsRectSnap = Boolean(this.postPlayAvPlayCoverActive);
          this.cancelPostPlayPlayerSurfaceAnimation();
          if (needsRectSnap && mode === "mini") {
            applyAvPlayDisplayRect(targetRect);
          }
        }
        const sameModeMaskRect = mode === "mini" ? targetRect : this.postPlayPlayerSurfaceRect;
        if (mode !== "hidden" && mode !== "mini-loading" && sameModeMaskRect) {
          syncBackground(sameModeMaskRect);
        } else {
          clearBackgroundCutout(background);
        }
        return;
      }
      const previousMode = String(this.postPlayPlayerSurfaceStateKey || "").split(":")[0];
      this.postPlayPlayerSurfaceStateKey = key;
      this.cancelPostPlayPlayerSurfaceAnimation();
      if (hidden) {
        this.postPlayPlayerSurfaceRect = null;
        clearBackgroundCutout(background);
        return;
      }

      const currentRect = this.postPlayPlayerSurfaceRect || fullRect;
      const rectChanged = !["x", "y", "width", "height"].every((field) => currentRect[field] === targetRect[field]);
      const cameFromLoadingMini = previousMode === "mini-loading";
      const applyRect = (rect, { transformOnly = false, skipBackgroundSync = false } = {}) => {
        this.postPlayPlayerSurfaceRect = { ...rect };
        if (usingAvPlay) {
          applyAvPlayDisplayRect(rect);
        } else if (video?.style) {
          if (transformOnly) {
            const scaleX = rect.width / viewportWidth;
            const scaleY = rect.height / viewportHeight;
            video.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0) scale(${scaleX}, ${scaleY})`;
          } else {
            // Keep the native video plane rectangular: a border-radius on the
            // video forces webOS through GPU compositing and stutters the mini
            // window. The rounded border lives on .player-post-play-player-window.
            Object.assign(video.style, {
              position: "fixed",
              left: `${rect.x}px`,
              top: `${rect.y}px`,
              right: "auto",
              bottom: "auto",
              width: `${rect.width}px`,
              height: `${rect.height}px`,
              maxWidth: "none",
              maxHeight: "none",
              objectFit: "cover",
              transformOrigin: "",
              willChange: "",
              transform: "none",
              borderRadius: "0px"
            });
          }
        }
        if (!skipBackgroundSync) {
          // On the way in, keep the opening on the final mini rect so the
          // recommendation backdrop stays visible while the video shrinks.
          // On the way back, keep it on the live video rect.
          syncBackground(mode === "mini" ? targetRect : rect);
        }
      };
      const finish = () => {
        this.postPlayPlayerSurfaceAnimationFrame = null;
        if (mode === "normal") {
          this.postPlayPlayerSurfaceRect = null;
          clearBackgroundCutout(this.uiRefs?.postPlay?.querySelector(".player-post-play-background") || background);
          this.applyAspectMode({ showToast: false });
        }
      };
      if ((!rectChanged && !(usingAvPlay && mode === "mini" && cameFromLoadingMini)) || prefersReducedPostPlayMotion()) {
        applyRect(targetRect, { skipBackgroundSync: mode === "mini-loading" });
        finish();
        return;
      }
      const schedule = (callback) => {
        this.postPlayPlayerSurfaceAnimationUsesRaf = typeof requestAnimationFrame === "function";
        return this.postPlayPlayerSurfaceAnimationUsesRaf ? requestAnimationFrame(callback) : setTimeout(callback, 16);
      };
      if (usingAvPlay) {
        const postPlayMount = this.uiRefs?.postPlay;
        const veilHost = this.uiRefs?.root || postPlayMount;
        const veilZIndex = this.uiRefs?.root ? "35" : "3";
        const pendingTimers = new Set();
        const pendingRafs = new Set();
        const pendingListeners = [];
        const pendingAnimations = new Set();
        let disposed = false;
        const isActive = () => !disposed && this.postPlayPlayerSurfaceStateKey === key;
        const getNow = () => (typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now());
        const scheduleTimer = (fn, delayMs) => {
          const id = setTimeout(() => {
            pendingTimers.delete(id);
            if (isActive()) fn();
          }, delayMs);
          pendingTimers.add(id);
          return id;
        };
        const scheduleFrames = (count, fn) => {
          if (count <= 0) {
            if (isActive()) fn();
            return;
          }
          if (typeof requestAnimationFrame === "function") {
            const id = requestAnimationFrame(() => {
              pendingRafs.delete(id);
              if (isActive()) scheduleFrames(count - 1, fn);
            });
            pendingRafs.add(id);
            return;
          }
          scheduleTimer(() => scheduleFrames(count - 1, fn), 16);
        };
        const addTrackedListener = (target, eventName, handler) => {
          if (!target || typeof target.addEventListener !== "function") return () => {};
          target.addEventListener(eventName, handler);
          const entry = { target, eventName, handler };
          pendingListeners.push(entry);
          return () => {
            target.removeEventListener?.(eventName, handler);
            const idx = pendingListeners.indexOf(entry);
            if (idx >= 0) pendingListeners.splice(idx, 1);
          };
        };
        const animateLayer = (node, keyframes, durationMs, onFinish) => {
          if (!node || !node.style) {
            onFinish?.();
            return;
          }
          const startFrame = keyframes[0] || {};
          const finalFrame = keyframes[keyframes.length - 1] || {};
          let finished = false;
          let removeEndListener = () => {};
          let fallbackTimer = null;
          let anim = null;
          const finishOnce = () => {
            if (finished) return;
            finished = true;
            removeEndListener();
            if (fallbackTimer != null) {
              clearTimeout(fallbackTimer);
              pendingTimers.delete(fallbackTimer);
              fallbackTimer = null;
            }
            if (finalFrame.opacity !== undefined) {
              node.style.opacity = String(finalFrame.opacity);
            }
            if (finalFrame.transform !== undefined) {
              node.style.transform = String(finalFrame.transform);
            }
            if (anim) {
              pendingAnimations.delete(anim);
              try {
                anim.onfinish = null;
                anim.cancel?.();
              } catch (_) {}
              anim = null;
            }
            if (isActive()) onFinish?.();
          };
          if (typeof node.animate === "function") {
            node.style.transition = "";
            try {
              anim = node.animate(keyframes, {
                duration: durationMs,
                easing: POST_PLAY_SURFACE_EASING,
                fill: "forwards"
              });
              pendingAnimations.add(anim);
              anim.onfinish = finishOnce;
              fallbackTimer = scheduleTimer(finishOnce, durationMs + 120);
              return;
            } catch (_) {
              anim = null;
            }
          }
          // CSS transition fallback (e.g. legacy Tizen runtimes without WAAPI):
          // commit the starting state and force a style flush before applying
          // the transition and final state so the browser actually animates.
          node.style.transition = "none";
          if (startFrame.opacity !== undefined) {
            node.style.opacity = String(startFrame.opacity);
          }
          if (startFrame.transform !== undefined) {
            node.style.transform = String(startFrame.transform);
          }
          void node.offsetWidth;
          const props = [];
          if (finalFrame.opacity !== undefined) props.push(`opacity ${durationMs}ms ${POST_PLAY_SURFACE_EASING}`);
          if (finalFrame.transform !== undefined) props.push(`transform ${durationMs}ms ${POST_PLAY_SURFACE_EASING}`);
          node.style.transition = props.join(", ");
          if (finalFrame.opacity !== undefined) {
            node.style.opacity = String(finalFrame.opacity);
          }
          if (finalFrame.transform !== undefined) {
            node.style.transform = String(finalFrame.transform);
          }
          removeEndListener = addTrackedListener(node, "transitionend", (event) => {
            if (event && event.target && event.target !== node) return;
            if (event && event.propertyName && event.propertyName !== "opacity") return;
            finishOnce();
          });
          fallbackTimer = scheduleTimer(finishOnce, durationMs + 60);
        };
        const waitForOverlayCoverOpaque = (mountNode, onOpaque) => {
          if (!mountNode) {
            scheduleFrames(1, onOpaque);
            return;
          }
          let done = false;
          let removeListener = () => {};
          let fallbackTimer = null;
          const complete = () => {
            if (done || !isActive()) return;
            done = true;
            removeListener();
            if (fallbackTimer != null) {
              clearTimeout(fallbackTimer);
              pendingTimers.delete(fallbackTimer);
              fallbackTimer = null;
            }
            // Wait one extra frame so the fully opaque compositor frame is
            // presented on the TV panel before AVPlay mutates its display rect.
            scheduleFrames(1, onOpaque);
          };
          removeListener = addTrackedListener(mountNode, "transitionend", (event) => {
            if (event && event.target && event.target !== mountNode) return;
            if (event && event.propertyName && event.propertyName !== "opacity") return;
            if (typeof globalThis.getComputedStyle === "function") {
              const op = Number(globalThis.getComputedStyle(mountNode)?.opacity);
              if (Number.isFinite(op) && op < 0.98) return;
            }
            complete();
          });
          // If the overlay was already opaque or had a 0ms transition, avoid
          // waiting for the fallback timeout.
          scheduleFrames(2, () => {
            if (done || typeof globalThis.getComputedStyle !== "function") return;
            const op = Number(globalThis.getComputedStyle(mountNode)?.opacity);
            if (Number.isFinite(op) && op >= 0.99) {
              complete();
            }
          });
          fallbackTimer = scheduleTimer(complete, TIZEN_AVPLAY_ENTER_COVER_FALLBACK_MS);
        };
        const clearPendingHandles = () => {
          pendingTimers.forEach((id) => clearTimeout(id));
          pendingTimers.clear();
          pendingRafs.forEach((id) => globalThis.cancelAnimationFrame?.(id));
          pendingRafs.clear();
          while (pendingListeners.length) {
            const { target, eventName, handler } = pendingListeners.pop();
            target?.removeEventListener?.(eventName, handler);
          }
          pendingAnimations.forEach((anim) => {
            try {
              anim.onfinish = null;
              anim.cancel?.();
            } catch (_) {}
          });
          pendingAnimations.clear();
        };
        const cleanupTransition = () => {
          disposed = true;
          clearPendingHandles();
          removePostPlaySurfaceVeil(this.uiRefs?.root, this.uiRefs?.postPlay);
          this.postPlayAvPlayActiveVeil = null;
          this.postPlayAvPlayVeilRecommendationId = "";
          this.postPlayAvPlayRevealWindowSync = null;
          this.postPlayAvPlayCoverActive = false;
          this.postPlayAvPlayRevealActive = false;
          this.postPlayAvPlayExitActive = false;
          if (postPlayMount?.style) {
            postPlayMount.style.transition = "";
            postPlayMount.style.opacity = "";
          }
          const currentWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
          if (currentWindow?.style) {
            currentWindow.style.transition = "";
            currentWindow.style.opacity = "";
            currentWindow.style.transform = "";
          }
        };
        this.postPlayPlayerSurfaceCleanup = cleanupTransition;

        if (mode === "mini-loading") {
          this.postPlayAvPlayCoverActive = true;
          this.postPlayAvPlayRevealActive = false;
          clearBackgroundCutout(background);
          waitForOverlayCoverOpaque(postPlayMount, () => {
            this.postPlayAvPlayCoverActive = false;
            applyRect(targetRect, { skipBackgroundSync: true });
            this.postPlayPlayerSurfaceCleanup = null;
            finish();
          });
          return;
        }

        if (mode === "mini") {
          this.postPlayAvPlayCoverActive = true;
          this.postPlayAvPlayRevealActive = false;
          syncBackground(targetRect);
          waitForOverlayCoverOpaque(postPlayMount, () => {
            if (this.postPlayManualDialogVisible || this.postPlaySynopsisVisible) {
              this.postPlayAvPlayCoverActive = false;
              if (rectChanged) {
                applyRect(targetRect);
              } else {
                syncBackground(targetRect);
              }
              const doneWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
              if (doneWindow?.style) {
                doneWindow.style.transition = "";
                doneWindow.style.opacity = "";
                doneWindow.style.transform = "";
              }
              this.postPlayPlayerSurfaceCleanup = null;
              finish();
              return;
            }
            const liveBg = postPlayMount?.querySelector?.(".player-post-play-background") || background;
            const recId = String(liveBg?.querySelector?.(".player-post-play-backdrop")?.dataset?.recommendationId || "");
            // Mount the corner veil as a sibling on #playerUiRoot so async
            // enrichment re-renders (postPlayMount.innerHTML) never detach it
            // or abort its compositor opacity animation.
            const veil = createPostPlaySurfaceVeil(veilHost, liveBg, targetRect, viewportWidth, viewportHeight, 1, {
              zIndex: veilZIndex
            });
            this.postPlayAvPlayActiveVeil = veil;
            this.postPlayAvPlayVeilRecommendationId = recId;
            if (!veil) {
              this.postPlayAvPlayCoverActive = false;
              if (rectChanged) {
                applyRect(targetRect);
              } else {
                syncBackground(targetRect);
              }
              const liveWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
              if (liveWindow?.style) {
                liveWindow.style.transition = "";
                liveWindow.style.opacity = "";
                liveWindow.style.transform = "";
              }
              this.postPlayPlayerSurfaceCleanup = null;
              finish();
              return;
            }
            // Wait 1 rAF so the veil paints opaque on GPU before punching the
            // cutout behind it and resizing AVPlay.
            scheduleFrames(1, () => {
              this.postPlayAvPlayCoverActive = false;
              this.postPlayAvPlayRevealActive = true;
              let revealStartedAt = null;
              let revealWindowNode = null;
              this.postPlayAvPlayRevealWindowSync = (win) => {
                if (!win?.style || win === revealWindowNode) return;
                revealWindowNode = win;
                if (revealStartedAt == null) {
                  win.style.transition = "";
                  win.style.opacity = "0";
                  win.style.transform = "scale(0.96)";
                  return;
                }
                const elapsed = Math.max(0, getNow() - revealStartedAt);
                const remainingMs = Math.max(16, TIZEN_AVPLAY_ENTER_REVEAL_MS - elapsed);
                const fraction = Math.max(0, Math.min(1, elapsed / TIZEN_AVPLAY_ENTER_REVEAL_MS));
                const startOpacity = Number(fraction.toFixed(3));
                const startScale = Number((0.96 + 0.04 * fraction).toFixed(4));
                animateLayer(
                  win,
                  [
                    { opacity: startOpacity, transform: `scale(${startScale})` },
                    { opacity: 1, transform: "scale(1)" }
                  ],
                  remainingMs
                );
              };
              if (rectChanged) {
                applyRect(targetRect);
              } else {
                syncBackground(targetRect);
              }
              const liveWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
              if (liveWindow) {
                this.postPlayAvPlayRevealWindowSync(liveWindow);
              }
              // Allow Samsung's hardware video scaler (VDP) ~3 VSyncs to settle
              // at targetRect behind the opaque veil before starting the dissolve.
              const settleFrames = rectChanged ? TIZEN_AVPLAY_SETTLE_FRAMES : 1;
              scheduleFrames(settleFrames, () => {
                revealStartedAt = getNow();
                const revealWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
                if (revealWindow?.style) {
                  revealWindowNode = revealWindow;
                  animateLayer(
                    revealWindow,
                    [
                      { opacity: 0, transform: "scale(0.96)" },
                      { opacity: 1, transform: "scale(1)" }
                    ],
                    TIZEN_AVPLAY_ENTER_REVEAL_MS
                  );
                }
                animateLayer(veil, [{ opacity: 1 }, { opacity: 0 }], TIZEN_AVPLAY_ENTER_REVEAL_MS, () => {
                  clearPendingHandles();
                  removePostPlaySurfaceVeil(this.uiRefs?.root, postPlayMount);
                  this.postPlayAvPlayActiveVeil = null;
                  this.postPlayAvPlayVeilRecommendationId = "";
                  this.postPlayAvPlayRevealWindowSync = null;
                  this.postPlayAvPlayRevealActive = false;
                  const doneWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
                  if (doneWindow?.style) {
                    doneWindow.style.transition = "";
                    doneWindow.style.opacity = "";
                    doneWindow.style.transform = "";
                  }
                  this.postPlayPlayerSurfaceCleanup = null;
                  finish();
                });
              });
            });
          });
          return;
        }

        // Returning to fullscreen (mini -> normal):
        // If the overlay DOM was already cleared (e.g. clearInactiveState() on
        // backward seek), snap fullscreen immediately without a floating veil.
        const liveBg = postPlayMount?.querySelector?.(".player-post-play-background") || background;
        if (!liveBg) {
          this.postPlayPlayerSurfaceCleanup = null;
          applyRect(targetRect);
          finish();
          return;
        }
        // Hold the overlay opaque while the corner veil covers the mini window,
        // issue ONE atomic fullscreen AVPlay snap + clear cutout behind the
        // opaque veil, wait for VDP settle, remove the veil, then dissolve the
        // single unclipped overlay layer at 60 fps with zero corner seam.
        this.postPlayAvPlayExitActive = true;
        syncBackground(currentRect);
        if (postPlayMount?.style) {
          postPlayMount.style.transition = "none";
          postPlayMount.style.opacity = "1";
        }
        const veil = createPostPlaySurfaceVeil(veilHost, liveBg, currentRect, viewportWidth, viewportHeight, 0, {
          zIndex: veilZIndex
        });
        this.postPlayAvPlayActiveVeil = veil;
        const runFullscreenSwapAndDissolve = () => {
          applyRect(targetRect, { skipBackgroundSync: true });
          clearBackgroundCutout(postPlayMount?.querySelector?.(".player-post-play-background") || liveBg);
          scheduleFrames(2, () => {
            removePostPlaySurfaceVeil(this.uiRefs?.root, postPlayMount);
            this.postPlayAvPlayActiveVeil = null;
            const onExitDissolveDone = () => {
              clearPendingHandles();
              if (postPlayMount?.style) {
                postPlayMount.style.transition = "";
                postPlayMount.style.opacity = "";
              }
              const doneWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
              if (doneWindow?.style) {
                doneWindow.style.transition = "";
                doneWindow.style.opacity = "";
                doneWindow.style.transform = "";
              }
              removePostPlaySurfaceVeil(this.uiRefs?.root, postPlayMount);
              this.postPlayAvPlayActiveVeil = null;
              this.postPlayAvPlayExitActive = false;
              this.postPlayPlayerSurfaceCleanup = null;
              finish();
            };
            if (postPlayMount?.style) {
              animateLayer(postPlayMount, [{ opacity: 1 }, { opacity: 0 }], TIZEN_AVPLAY_EXIT_REVEAL_MS, onExitDissolveDone);
            } else {
              scheduleTimer(onExitDissolveDone, TIZEN_AVPLAY_EXIT_REVEAL_MS);
            }
          });
        };
        if (!veil) {
          runFullscreenSwapAndDissolve();
          return;
        }
        scheduleFrames(1, () => {
          const exitWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
          if (exitWindow?.style) {
            animateLayer(exitWindow, [{ opacity: 1 }, { opacity: 0 }], TIZEN_AVPLAY_EXIT_COVER_MS);
          }
          animateLayer(veil, [{ opacity: 0 }, { opacity: 1 }], TIZEN_AVPLAY_EXIT_COVER_MS, () => {
            scheduleFrames(1, runFullscreenSwapAndDissolve);
          });
        });
        return;
      }
      if (mode !== "hidden" && mode !== "mini-loading") {
        const initialMaskRect = mode === "mini" ? targetRect : this.postPlayPlayerSurfaceRect;
        if (initialMaskRect) {
          syncBackground(initialMaskRect);
        }
      }
      if (video?.style) {
        Object.assign(video.style, {
          position: "fixed",
          left: "0px",
          top: "0px",
          right: "auto",
          bottom: "auto",
          width: `${viewportWidth}px`,
          height: `${viewportHeight}px`,
          maxWidth: "none",
          maxHeight: "none",
          objectFit: "cover",
          transformOrigin: "0 0",
          willChange: "transform",
          borderRadius: "0px"
        });
      }
      let startedAt = null;
      const animate = () => {
        if (this.postPlayPlayerSurfaceStateKey !== key) return;
        const now = typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();
        if (startedAt == null) {
          startedAt = now;
          applyRect(currentRect, { transformOnly: true });
          this.postPlayPlayerSurfaceAnimationFrame = schedule(animate);
          return;
        }
        const progress = Math.max(0, Math.min(1, (now - startedAt) / 420));
        const frameRect = progress >= 1 ? targetRect : interpolatePostPlayRect(currentRect, targetRect, progress);
        applyRect(frameRect, { transformOnly: progress < 1 });
        if (progress >= 1) {
          finish();
        } else {
          this.postPlayPlayerSurfaceAnimationFrame = schedule(animate);
        }
      };
      this.postPlayPlayerSurfaceAnimationFrame = schedule(animate);
    },
    measurePlayerActionOverlayOffset() {
      const root = this.uiRefs?.root;
      const controlsBottom = this.uiRefs?.controlsBottom;
      if (!root || !controlsBottom || !this.controlsVisible || this.isExternalFrameMode()) {
        return null;
      }

      const rootRect = root.getBoundingClientRect?.();
      const controlsRect = controlsBottom.getBoundingClientRect?.();
      if (!rootRect || !controlsRect) {
        return null;
      }

      const rootBottom = Number(rootRect.bottom);
      const controlsTop = Number(controlsRect.top);
      const rootHeight = Number(rootRect.height);
      if (!Number.isFinite(rootBottom) || !Number.isFinite(controlsTop) || !Number.isFinite(rootHeight) || rootHeight <= 0) {
        return null;
      }

      const controlsHeightFromBottom = Math.max(0, rootBottom - controlsTop);
      const safetyGap = Math.max(18, Math.min(48, rootHeight * 0.03));
      return Math.ceil(controlsHeightFromBottom + safetyGap);
    },
    syncPlayerActionOverlayOffset() {
      const root = this.uiRefs?.root;
      if (!root) {
        return;
      }

      if (!this.controlsVisible || this.isExternalFrameMode()) {
        if (this.playerActionOverlayLayoutKey !== "hidden") {
          root.style.removeProperty("--player-action-controls-open-bottom");
          this.playerActionOverlayLayoutKey = "hidden";
          this.playerActionOverlaySettle = null;
        }
        this.lastActionOverlayBottomPx = null;
        return;
      }

      // The playback tick runs this several times a second, but the controls
      // bar only changes size when its buttons, title, focus, orientation or
      // viewport change. Reuse the last measurement instead of forcing two
      // layout reads on every tick, but refresh once after its transition ends.
      const layoutKey = [
        String(this.renderedControlSignature || ""),
        String(this.params?.playerTitle || ""),
        String(this.params?.playerSubtitle || ""),
        String(this.params?.playerEpisodeTitle || ""),
        String(this.controlFocusZone || ""),
        this.livePlaybackLatched ? 1 : 0,
        this.postPlayVisibleForLayout ? 1 : 0,
        Number(globalThis.innerWidth || 0),
        Number(globalThis.innerHeight || 0)
      ].join("|");
      const now = Date.now();
      const layoutSettle = this.playerActionOverlaySettle;
      if (layoutKey === this.playerActionOverlayLayoutKey && (!layoutSettle || layoutSettle.settled || now < layoutSettle.until)) {
        return;
      }

      const measuredBottom = this.measurePlayerActionOverlayOffset();
      if (!Number.isFinite(measuredBottom) || measuredBottom <= 0) {
        return;
      }
      const layoutChanged = layoutKey !== this.playerActionOverlayLayoutKey;
      this.playerActionOverlayLayoutKey = layoutKey;
      if (!layoutChanged && layoutSettle && now >= layoutSettle.until) {
        layoutSettle.settled = true;
      } else {
        this.playerActionOverlaySettle = { until: now + OVERLAY_LAYOUT_SETTLE_MS, settled: false };
      }
      if (Math.abs(Number(this.lastActionOverlayBottomPx || 0) - measuredBottom) < 1) {
        return;
      }

      this.lastActionOverlayBottomPx = measuredBottom;
      root.style.setProperty("--player-action-controls-open-bottom", `${measuredBottom}px`);
    },
    setControlsVisible(visible, { focus = false } = {}) {
      const wasControlsVisible = this.controlsVisible;
      this.controlsVisible = Boolean(visible);
      if (this.controlsVisible) {
        this.controlsHideUntil = 0;
      } else if (wasControlsVisible) {
        // Keep subtitle clearance until the 200ms fade finishes.
        this.controlsHideUntil = Date.now() + CONTROLS_HIDE_TRANSITION_MS;
      }
      if (this.isExternalFrameMode()) {
        return;
      }
      const overlay = this.uiRefs?.controlsOverlay;
      if (!overlay) {
        return;
      }
      if (this.controlsVisible) {
        // Android hides the seek overlay when opening controls, keeping any pending seek.
        if (this.seekOverlayTimer) {
          clearTimeout(this.seekOverlayTimer);
          this.seekOverlayTimer = null;
        }
        this.seekOverlayVisible = false;
        this.renderSeekOverlay();
      }
      overlay.classList.toggle("hidden", !this.controlsVisible);
      this.renderPartyPill?.();
      this.syncPlayerOverlayLayoutState();
      this.updateSkipIntroCountdown(Date.now());
      this.renderSkipIntroButton();
      if (this.controlsVisible) {
        this.renderControlButtons();
        if (focus) {
          this.focusFirstControl();
        }
        this.resetControlsAutoHide();
      } else {
        this.clearControlsAutoHide();
        // Android transfers focus to the visible next-episode overlay as part
        // of the same controls-hidden state update. Smart manages focus
        // manually, so waiting for the next playback tick leaves the DOM card
        // selected while the logical focus remains on the player root.
        if (wasControlsVisible) {
          this.renderNextEpisodeCard();
        }
        if (this.controlFocusZone === "nextEpisode" && this.isNextEpisodeCardFocusable()) {
          this.syncNextEpisodeCardFocusState();
        } else {
          this.focusPlayerRootForHiddenControls();
        }
      }
      syncHtmlSubtitleClearance(this);
    },
    focusPlayerRootForHiddenControls() {
      if (this.isExternalFrameMode() || this.controlsVisible || this.isDialogOpen()) {
        return;
      }
      const root = this.uiRefs?.root;
      if (!root || typeof root.focus !== "function") {
        return;
      }
      focusWithoutScroll(root);
    },
    focusFirstControl() {
      this.stickyProgressFocus = false;
      this.autoHideControlsAfterSeek = false;
      this.controlFocusZone = "buttons";
      this.controlFocusIndex = 0;
      this.syncControlFocusDom();
      const firstButton = this.container.querySelector(".player-control-btn[data-action]");
      firstButton?.focus?.();
    },
    focusProgressBar() {
      if (!this.isSeekBarAvailable()) {
        this.stickyProgressFocus = false;
        this.autoHideControlsAfterSeek = false;
        this.controlFocusZone = "buttons";
        this.syncControlFocusDom();
        return;
      }
      const activeElement = document.activeElement;
      if (activeElement && activeElement !== document.body && typeof activeElement.blur === "function") {
        activeElement.blur();
      }
      this.stickyProgressFocus = true;
      this.controlFocusZone = "progress";
      this.syncControlFocusDom();
      this.uiRefs?.progressShell?.focus?.();
      this.scheduleProgressBarRefocus();
    },
    scheduleProgressBarRefocus() {
      if (!this.controlsVisible || this.controlFocusZone !== "progress") {
        return;
      }
      const run = () => {
        if (!this.controlsVisible || this.controlFocusZone !== "progress") {
          return;
        }
        const buttons = Array.from(this.uiRefs?.controlButtons?.querySelectorAll?.(".player-control-btn") || []);
        buttons.forEach((button) => {
          button.classList.remove("focused");
          if (typeof button.blur === "function") {
            button.blur();
          }
        });
        this.uiRefs?.progressShell?.classList?.add("focused");
        this.uiRefs?.progressShell?.focus?.();
      };
      run();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(run);
      }
      setTimeout(run, 0);
    },
    isStartupLoadingVisible() {
      // Android also shows the loading overlay while an episode picked in the panel finds its source.
      return Boolean((this.loadingVisible && !this.hasPresentedPlaybackFrame) || this.episodeAutoPlaySearching);
    },
    isBufferingSpinnerVisible() {
      if (
        (Environment.isWebOS() && PlayerController.isWebOsDtsAudioBuffering?.()) ||
        PlayerController.isTizenDtsAudioBuffering?.() ||
        PlayerController.isVetroAudioBridgeBuffering?.()
      ) {
        return !this.isStartupLoadingVisible() && !this.isExternalFrameMode() && !this.isStartupErrorVisible();
      }
      if (this.seekLoading) {
        if (this.isStartupLoadingVisible() || this.seekLoadingVisualComplete) {
          return false;
        }
        return !this.isExternalFrameMode() && !this.isStartupErrorVisible();
      }
      if (
        (!this.loadingVisible && !this.bufferingActive) ||
        !this.hasPresentedPlaybackFrame ||
        this.isExternalFrameMode() ||
        this.isStartupErrorVisible()
      ) {
        return false;
      }
      const currentSeconds = Number(this.getPlaybackCurrentSeconds());
      const rawBaselineSeconds = this.bufferingSpinnerBaselineSeconds;
      const baselineSeconds = rawBaselineSeconds == null ? NaN : Number(rawBaselineSeconds);
      if (Number.isFinite(currentSeconds) && Number.isFinite(baselineSeconds)) {
        if (currentSeconds > baselineSeconds + STARTUP_PLAYBACK_ADVANCE_EPSILON_SECONDS) {
          return false;
        }
      }
      const stalledForMs = Date.now() - Number(this.lastPlaybackProgressAt || 0);
      return stalledForMs >= BUFFERING_SPINNER_STALL_MS;
    },
    isLivePlayback() {
      const mediaKey = this.activePlaybackUrl || PlayerController.video?.currentSrc || "";
      const durationMs = Number(this.getPlaybackDurationSeconds?.() || 0) * 1000;
      this.liveDurationGrowth = nextLiveDurationGrowth(
        this.liveDurationGrowth,
        mediaKey,
        durationMs,
        Boolean(this.hasPresentedPlaybackFrame)
      );
      const live = isLivePlayback(this, PlayerController) || this.liveDurationGrowth.grew;
      PlayerController.currentPlaybackIsLive = live;
      return live;
    },
    resetLivePlaybackState() {
      this.livePlaybackLatched = false;
      this.livePlaybackAvPlayProbeKey = null;
      this.livePlaybackAvPlayProbeRetryAt = 0;
      this.liveDurationGrowth = new LiveDurationGrowth();
      // Keep the controller flag until the next tick: playStreamByUrl() runs
      // before the outgoing stream's final flush, which must still see whether
      // that stream was live.
    },
    isSeekBarAvailable() {
      return !this.isLivePlayback() && (!this.loadingVisible || this.hasPresentedPlaybackFrame || this.seekLoading);
    },
    isSeekOverlaySuppressingControls() {
      return Date.now() < Number(this.seekOverlaySuppressControlsUntil || 0);
    },
    suppressControlsForHiddenSeek(durationMs = 2500) {
      if (this.controlsVisible) {
        return;
      }
      this.seekOverlaySuppressControlsUntil = Math.max(
        Number(this.seekOverlaySuppressControlsUntil || 0),
        Date.now() + Math.max(0, Number(durationMs || 0))
      );
    },
    clearLoadingCompletionTimer() {
      if (this.loadingCompletionTimer) {
        clearTimeout(this.loadingCompletionTimer);
        this.loadingCompletionTimer = null;
      }
    },
    clearBufferingSpinnerTimer() {
      if (this.bufferingSpinnerTimer) {
        clearTimeout(this.bufferingSpinnerTimer);
        this.bufferingSpinnerTimer = null;
      }
    }
  };
}
