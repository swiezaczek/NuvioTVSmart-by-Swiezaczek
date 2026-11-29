import { LiveDurationGrowth, isLivePlayback, nextLiveDurationGrowth } from "./livePlaybackUi.js";
import { focusWithoutScroll } from "../../navigation/focusWithoutScroll.js";
import { CONTROLS_HIDE_TRANSITION_MS, syncHtmlSubtitleClearance } from "./subtitleOverlayClearance.js";
/* eslint-disable no-unused-vars */
import * as internals from "./playerScreenContext.js";

const POST_PLAY_SURFACE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const TIZEN_AVPLAY_ENTER_COVER_MS = 360;
const TIZEN_AVPLAY_ENTER_REVEAL_MS = 280;
const TIZEN_AVPLAY_EXIT_COVER_MS = 140;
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

function removePostPlaySurfaceVeil(mount) {
  mount?.querySelector?.(`[${TIZEN_AVPLAY_SURFACE_VEIL_ATTR}="true"]`)?.remove?.();
}

function createPostPlaySurfaceVeil(mount, background, rect, viewportWidth, viewportHeight, initialOpacity = 1) {
  removePostPlaySurfaceVeil(mount);
  if (typeof globalThis.document?.createElement !== "function" || typeof mount?.appendChild !== "function") {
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
    zIndex: "3",
    overflow: "hidden",
    pointerEvents: "none",
    background: "#000",
    opacity: String(initialOpacity),
    willChange: "opacity"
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
      inner.appendChild(backdropClone);
    }
    if (scrimClone) {
      inner.appendChild(scrimClone);
    }
    veil.appendChild(inner);
  }
  mount.appendChild(veil);
  return veil;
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
      const viewportWidth = Math.max(1, Math.round(Number(window.innerWidth || 1920)));
      const viewportHeight = Math.max(1, Math.round(Number(window.innerHeight || 1080)));
      const fullRect = { x: 0, y: 0, width: viewportWidth, height: viewportHeight };
      const hidden = Boolean(state.isVisible && (state.isTrailerPlaying || state.hasAutoPlayedTrailer));
      const mode = hidden ? "hidden" : state.isVisible ? "mini" : "normal";
      const key = `${mode}:${usingAvPlay}:${viewportWidth}x${viewportHeight}:${document.documentElement?.dir || "ltr"}`;
      const targetRect = { ...fullRect };
      if (mode === "mini") {
        targetRect.width = Math.round(viewportWidth * 0.32);
        targetRect.height = Math.round(targetRect.width * (9 / 16));
        targetRect.x = document.documentElement?.dir === "rtl" ? 32 : viewportWidth - targetRect.width - 32;
        targetRect.y = 32;
      }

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
        const bgKey = `${mode}:${usePolygonClipPath}:${this.postPlayAvPlayCoverActive}:${rect.x},${rect.y},${rect.width}x${rect.height}`;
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
        if (mode === "hidden" || (mode === "mini" && this.postPlayAvPlayCoverActive)) {
          if (mode === "mini" && this.postPlayAvPlayCoverActive && playerWindow?.style) {
            playerWindow.style.transition = "";
            playerWindow.style.opacity = "0";
            playerWindow.style.transform = "scale(0.94)";
          }
          clearBackgroundCutout(currentBg);
          return;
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
      const enteringAvPlayMini =
        usingAvPlay &&
        mode === "mini" &&
        key !== this.postPlayPlayerSurfaceStateKey &&
        !prefersReducedPostPlayMotion() &&
        !["x", "y", "width", "height"].every((field) => (this.postPlayPlayerSurfaceRect || fullRect)[field] === targetRect[field]);
      if (enteringAvPlayMini) {
        this.postPlayAvPlayCoverActive = true;
      }
      const initialMaskRect = mode === "mini" ? targetRect : this.postPlayPlayerSurfaceRect;
      if (mode !== "hidden" && initialMaskRect) {
        syncBackground(initialMaskRect);
      } else {
        clearBackgroundCutout(background);
      }
      if (avPlayObject?.style) {
        avPlayObject.style.visibility = hidden ? "hidden" : "visible";
      }
      if (mode === "normal" && !this.postPlayPlayerSurfaceStateKey) {
        // A previous trailer can leave the reused player element hidden/rounded.
        if (video?.style) video.style.borderRadius = "";
        return;
      }
      if (key === this.postPlayPlayerSurfaceStateKey) {
        if (this.postPlayAvPlayActiveVeil && this.uiRefs?.postPlay && !this.postPlayAvPlayActiveVeil.parentNode) {
          this.uiRefs.postPlay.appendChild(this.postPlayAvPlayActiveVeil);
        }
        return;
      }
      this.postPlayPlayerSurfaceStateKey = key;
      this.cancelPostPlayPlayerSurfaceAnimation();
      if (hidden) {
        this.postPlayPlayerSurfaceRect = null;
        return;
      }

      const currentRect = this.postPlayPlayerSurfaceRect || fullRect;
      const nativeViewport = PlayerController.getAvPlayViewportSize?.() || { width: 1920, height: 1080 };
      // Android resizes the player surface and keeps the selected aspect mode
      // inside it; the mini window must not force a stretched picture.
      const avPlayDisplayMethod = this.aspectDisplayMethod || "PLAYER_DISPLAY_MODE_LETTER_BOX";
      const applyRect = (rect, { transformOnly = false } = {}) => {
        this.postPlayPlayerSurfaceRect = { ...rect };
        if (usingAvPlay) {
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
        // On the way in, keep the opening on the final mini rect so the
        // recommendation backdrop stays visible while the video shrinks.
        // On the way back, keep it on the live video rect.
        syncBackground(mode === "mini" ? targetRect : rect);
      };
      const finish = () => {
        this.postPlayPlayerSurfaceAnimationFrame = null;
        if (mode === "normal") {
          this.postPlayPlayerSurfaceRect = null;
          clearBackgroundCutout(this.uiRefs?.postPlay?.querySelector(".player-post-play-background") || background);
          this.applyAspectMode({ showToast: false });
        }
      };
      if (["x", "y", "width", "height"].every((field) => currentRect[field] === targetRect[field]) || prefersReducedPostPlayMotion()) {
        applyRect(targetRect);
        finish();
        return;
      }
      const schedule = (callback) => {
        this.postPlayPlayerSurfaceAnimationUsesRaf = typeof requestAnimationFrame === "function";
        return this.postPlayPlayerSurfaceAnimationUsesRaf ? requestAnimationFrame(callback) : setTimeout(callback, 16);
      };
      if (usingAvPlay) {
        const postPlayMount = this.uiRefs?.postPlay;
        const scheduleAfterPaint = (callback) => {
          this.postPlayAvPlayRevealFrame = schedule(() => {
            this.postPlayAvPlayRevealFrame = null;
            if (this.postPlayPlayerSurfaceStateKey !== key) return;
            this.postPlayAvPlayRevealFrame = schedule(() => {
              this.postPlayAvPlayRevealFrame = null;
              if (this.postPlayPlayerSurfaceStateKey !== key) return;
              callback();
            });
          });
        };
        if (mode === "mini") {
          this.postPlayAvPlayCoverActive = true;
          syncBackground(targetRect);
          this.postPlayAvPlayTransitionTimer = setTimeout(() => {
            this.postPlayAvPlayTransitionTimer = null;
            if (this.postPlayPlayerSurfaceStateKey !== key) return;
            const liveBg = postPlayMount?.querySelector?.(".player-post-play-background") || background;
            const veil = createPostPlaySurfaceVeil(postPlayMount, liveBg, targetRect, viewportWidth, viewportHeight, 1);
            this.postPlayAvPlayActiveVeil = veil;
            this.postPlayAvPlayCoverActive = false;
            applyRect(targetRect);
            const liveWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
            if (liveWindow?.style) {
              liveWindow.style.transition = "";
              liveWindow.style.opacity = "0";
              liveWindow.style.transform = "scale(0.94)";
            }
            if (!veil) {
              if (liveWindow?.style) {
                liveWindow.style.opacity = "";
                liveWindow.style.transform = "";
              }
              finish();
              return;
            }
            scheduleAfterPaint(() => {
              veil.style.transition = `opacity ${TIZEN_AVPLAY_ENTER_REVEAL_MS}ms ${POST_PLAY_SURFACE_EASING}`;
              veil.style.opacity = "0";
              const revealWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
              if (revealWindow?.style) {
                revealWindow.style.transition = `opacity ${TIZEN_AVPLAY_ENTER_REVEAL_MS}ms ${POST_PLAY_SURFACE_EASING}, transform ${TIZEN_AVPLAY_ENTER_REVEAL_MS}ms ${POST_PLAY_SURFACE_EASING}`;
                revealWindow.style.opacity = "1";
                revealWindow.style.transform = "scale(1)";
              }
              this.postPlayAvPlayRevealTimer = setTimeout(() => {
                this.postPlayAvPlayRevealTimer = null;
                if (this.postPlayPlayerSurfaceStateKey !== key) return;
                removePostPlaySurfaceVeil(postPlayMount);
                this.postPlayAvPlayActiveVeil = null;
                const doneWindow = postPlayMount?.querySelector?.(".player-post-play-player-window");
                if (doneWindow?.style) {
                  doneWindow.style.transition = "";
                  doneWindow.style.opacity = "";
                  doneWindow.style.transform = "";
                }
                finish();
              }, TIZEN_AVPLAY_ENTER_REVEAL_MS + 40);
            });
          }, TIZEN_AVPLAY_ENTER_COVER_MS);
          return;
        }
        const liveBg = postPlayMount?.querySelector?.(".player-post-play-background") || background;
        const veil = createPostPlaySurfaceVeil(postPlayMount, liveBg, currentRect, viewportWidth, viewportHeight, 0);
        this.postPlayAvPlayActiveVeil = veil;
        if (veil) {
          scheduleAfterPaint(() => {
            veil.style.transition = `opacity ${TIZEN_AVPLAY_EXIT_COVER_MS}ms ${POST_PLAY_SURFACE_EASING}`;
            veil.style.opacity = "1";
          });
        }
        this.postPlayAvPlayTransitionTimer = setTimeout(() => {
          this.postPlayAvPlayTransitionTimer = null;
          if (this.postPlayPlayerSurfaceStateKey !== key) return;
          applyRect(targetRect);
          removePostPlaySurfaceVeil(postPlayMount);
          this.postPlayAvPlayActiveVeil = null;
          finish();
        }, TIZEN_AVPLAY_EXIT_COVER_MS + 40);
        return;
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
      const startedAt = typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();
      const animate = () => {
        if (this.postPlayPlayerSurfaceStateKey !== key) return;
        const now = typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();
        const progress = Math.max(0, Math.min(1, (now - startedAt) / 420));
        const frameRect = progress >= 1 ? targetRect : interpolatePostPlayRect(currentRect, targetRect, progress);
        applyRect(frameRect, { transformOnly: progress < 1 });
        if (progress >= 1) {
          finish();
        } else {
          this.postPlayPlayerSurfaceAnimationFrame = schedule(animate);
        }
      };
      animate();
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
        if (this.lastActionOverlayBottomPx !== null || this.lastActionOverlayMeasureKey) {
          root.style.removeProperty("--player-action-controls-open-bottom");
        }
        this.lastActionOverlayBottomPx = null;
        this.lastActionOverlayMeasureKey = "";
        this.lastActionOverlayRoot = null;
        return;
      }

      const viewportWidth = Math.max(0, Math.round(Number(globalThis.window?.innerWidth || root.clientWidth || 0)));
      const viewportHeight = Math.max(0, Math.round(Number(globalThis.window?.innerHeight || root.clientHeight || 0)));
      const badgesVisible = Boolean(this.uiRefs?.playbackBadges && !this.uiRefs.playbackBadges.hidden);
      const chapterVisible = Boolean(this.uiRefs?.chapterTitle && !this.uiRefs.chapterTitle.classList?.contains?.("hidden"));
      const progressHidden = Boolean(this.uiRefs?.progressShell?.classList?.contains?.("hidden"));
      const progressFocused = Boolean(this.uiRefs?.progressShell?.classList?.contains?.("focused"));
      const measureKey = [
        this.renderedControlSignature || "",
        badgesVisible ? 1 : 0,
        chapterVisible ? 1 : 0,
        progressHidden ? 1 : 0,
        progressFocused ? 1 : 0,
        viewportWidth,
        viewportHeight
      ].join("|");
      if (
        this.lastActionOverlayRoot === root &&
        this.lastActionOverlayMeasureKey === measureKey &&
        Number.isFinite(this.lastActionOverlayBottomPx) &&
        this.lastActionOverlayBottomPx > 0
      ) {
        return;
      }

      const measuredBottom = this.measurePlayerActionOverlayOffset();
      if (!Number.isFinite(measuredBottom) || measuredBottom <= 0) {
        return;
      }
      this.lastActionOverlayRoot = root;
      this.lastActionOverlayMeasureKey = measureKey;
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
      if ((Environment.isWebOS() && PlayerController.isWebOsDtsAudioBuffering?.()) || PlayerController.isTizenDtsAudioBuffering?.()) {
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
      const baselineSeconds = Number(this.bufferingSpinnerBaselineSeconds);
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
