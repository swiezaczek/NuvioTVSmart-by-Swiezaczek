import * as internals from "./metaDetailsScreenContext.js";
import { shouldContinueTrailerInBackgroundOnBack } from "../../../core/detail/trailerBackPolicy.js";
import { withResolvedTrailerSource } from "../../../core/media/trailerApi.js";
import { attachTrailerVideoSource, detachTrailerVideoSource, resolveTrailerManifestKind } from "../../../core/media/trailerVideoSource.js";
import { focusWithoutScroll } from "../../navigation/focusWithoutScroll.js";

export function createMetaDetailsScreenMethods19() {
  const {
    Router,
    t,
    escapeHtml,
    buildInlineYoutubePlayerUrl,
    buildYoutubeEmbedUrl,
    resolveTrailerItems,
    LayoutPreferences,
    PlayerSettingsStore,
    attachTrailerVideoStream,
    destroyTrailerVideoStream,
    upgradeTrailerSourceWithVetroResolver
  } = internals;

  return {
    toggleActiveTrailerPlayback() {
      if (!this.isTrailerPlaying || !this.trailerSource || this.trailerPlaybackMode !== "manual") {
        return;
      }
      this.restartTrailerControlsTimer();
      if (this.trailerSource.kind === "video") {
        const video = this.trailerUiRefs?.video;
        if (!video) {
          return;
        }
        if (video.paused) {
          const playAttempt = video.play?.();
          if (playAttempt?.catch) {
            playAttempt.catch(() => {});
          }
        } else {
          video.pause?.();
        }
        this.updateTrailerOverlay();
        return;
      }
      if (!this.trailerProxyState || this.trailerYoutubeFallbackActive) {
        return;
      }
      if (this.trailerProxyState.paused) {
        this.postTrailerProxyCommand("play");
      } else {
        this.postTrailerProxyCommand("pause");
      }
      this.updateTrailerOverlay();
    },
    applyTrailerVideoSubtitleState(video = null) {
      const target = video || this.trailerUiRefs?.video || null;
      if (!target) {
        return;
      }
      const tracks = target.textTracks || target.webkitTextTracks || target.mozTextTracks || null;
      if (!tracks) {
        return;
      }
      const enabled = Boolean(this.trailerSubtitlesEnabled);
      if (target.dataset) {
        target.dataset.trailerSubtitlesEnabled = enabled ? "1" : "0";
      }
      Array.from(tracks).forEach((track) => {
        try {
          track.mode = enabled ? "showing" : "disabled";
        } catch (_) {}
      });
    },
    seekTrailerBy(deltaSeconds) {
      const delta = Number(deltaSeconds || 0);
      if (!delta || !this.isTrailerPlaying || !this.trailerSource || this.trailerPlaybackMode !== "manual") {
        return;
      }
      if (this.trailerSource.kind === "video") {
        const video = this.trailerUiRefs?.video;
        if (!video) {
          return;
        }
        const duration = Number.isFinite(video.duration) ? Number(video.duration) : 0;
        if (duration <= 0) {
          return;
        }
        video.currentTime = Math.max(0, Math.min(duration, Number(video.currentTime || 0) + delta));
        this.updateTrailerOverlay();
        return;
      }
      if (!this.trailerProxyState || this.trailerYoutubeFallbackActive) {
        return;
      }
      const duration = Number(this.trailerProxyState.duration || 0);
      if (duration <= 0) {
        return;
      }
      const currentTime = Number(this.trailerProxyState.currentTime || 0);
      const target = Math.max(0, Math.min(duration, currentTime + delta));
      this.postTrailerProxyCommand("seekTo", { seconds: target });
      this.updateTrailerOverlay();
    },
    setActiveTrailerPausedState(paused) {
      if (!this.isTrailerPlaying || !this.trailerSource || this.trailerPlaybackMode !== "manual") {
        return;
      }
      const shouldPause = Boolean(paused);
      const playback = this.getTrailerPlaybackSnapshot();
      if (Boolean(playback.paused) === shouldPause) {
        this.restartTrailerControlsTimer();
        this.updateTrailerOverlay();
        return;
      }
      this.toggleActiveTrailerPlayback();
    },
    /** Android pauseBackgroundTrailerOnScroll: the background trailer waits while the page is scrolled past the hero. */
    setBackgroundTrailerPaused(paused) {
      if (!this.isTrailerPlaying || this.trailerPlaybackMode !== "background" || !this.trailerSource) return;
      const shouldPause = Boolean(paused);
      if (Boolean(this.trailerBackgroundPaused) === shouldPause) return;
      this.trailerBackgroundPaused = shouldPause;
      if (this.trailerSource.kind !== "video") {
        this.postTrailerProxyCommand(shouldPause ? "pause" : "play");
        return;
      }
      const video = this.trailerUiRefs?.video;
      if (!video) return;
      if (shouldPause) {
        video.pause?.();
      } else {
        video.play?.()?.catch?.(() => {});
      }
    },
    handOffTrailerToBackground() {
      if (!this.isTrailerPlaying || !this.trailerSource || this.trailerPlaybackMode !== "manual") {
        return false;
      }
      const settings = PlayerSettingsStore.get() || {};
      if (
        !shouldContinueTrailerInBackgroundOnBack({
          isTrailerPlaying: this.isTrailerPlaying,
          autoplayEnabled: settings.trailerAutoplay !== false,
          playInBackground: LayoutPreferences.get().trailerPlayInBackground === true
        })
      ) {
        return false;
      }
      // Keep the same media element: switching mode must not rebuild the trailer or
      // it would restart from the beginning.
      this.trailerPlaybackMode = "background";
      this.trailerBackgroundPaused = false;
      this.trailerHasAutoplayed = true;
      if (this.trailerAutoplayTimer) {
        clearTimeout(this.trailerAutoplayTimer);
        this.trailerAutoplayTimer = null;
      }
      this.stopTrailerControlsTimer();
      this.stopTrailerProgressTimer();
      const shell = this.container?.querySelector(".series-detail-shell");
      const layer = this.container?.querySelector(".detail-trailer-layer");
      if (shell) {
        shell.classList.remove("detail-trailer-manual");
        shell.classList.add("detail-trailer-background");
      }
      layer?.querySelector?.(".detail-trailer-controls-overlay")?.remove?.();
      if (this.trailerUiRefs) {
        this.trailerUiRefs.overlay = null;
      }
      this.trailerControlsVisible = false;
      if (this.trailerSource.kind !== "video") {
        // The proxy keeps playing; only the full-screen controls go away.
        if (this.trailerProxyState?.paused) {
          this.postTrailerProxyCommand("play");
        }
      } else {
        const video = this.trailerUiRefs?.video;
        if (video?.paused) {
          const playAttempt = video.play?.();
          if (playAttempt?.catch) {
            playAttempt.catch(() => {});
          }
        }
      }
      const restore = this.trailerFocusRestore || {
        selector: '.series-detail-actions [data-action="playDefault"]'
      };
      this.trailerFocusRestore = null;
      const focus = () => this.focusDetailDescriptor(restore);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(focus);
      } else {
        setTimeout(focus, 0);
      }
      return true;
    },
    syncTrailerDom() {
      const shell = this.container?.querySelector(".series-detail-shell");
      const layer = this.container?.querySelector(".detail-trailer-layer");
      if (!shell || !layer) {
        return;
      }
      shell.classList.toggle("detail-trailer-active", Boolean(this.isTrailerPlaying));
      shell.classList.toggle("detail-trailer-autoplay", this.isTrailerPlaying && this.trailerPlaybackMode === "autoplay");
      shell.classList.toggle("detail-trailer-manual", this.isTrailerPlaying && this.trailerPlaybackMode === "manual");
      shell.classList.toggle("detail-trailer-background", this.isTrailerPlaying && this.trailerPlaybackMode === "background");
      shell.classList.toggle("detail-trailer-ready", this.isTrailerPlaying && this.trailerVisualReady);
      if (!this.isTrailerPlaying || !this.trailerSource) {
        this.stopTrailerProgressTimer();
        this.detachTrailerMediaListeners();
        this.destroyYoutubeTrailerPlayer();
        const existingDetailVideo = layer.querySelector(".detail-trailer-video");
        if (typeof destroyTrailerVideoStream === "function") {
          destroyTrailerVideoStream(existingDetailVideo);
        }
        if (typeof detachTrailerVideoSource === "function") {
          detachTrailerVideoSource(existingDetailVideo);
        }
        this.trailerUiRefs = null;
        layer.innerHTML = "";
        return;
      }
      const title = escapeHtml(this.meta?.name || this.params?.fallbackTitle || this.params?.itemId || "Trailer");
      this.trailerDomGeneration = Number(this.trailerDomGeneration || 0) + 1;
      const trailerHint = escapeHtml(t("hero_press_back_trailer", {}, "Press back to exit trailer"));
      const controlsMarkup =
        this.trailerPlaybackMode === "manual"
          ? `
          <div class="detail-trailer-controls-overlay" tabindex="-1">
            <div class="detail-trailer-controls-gradient detail-trailer-controls-gradient-top"></div>
            <div class="detail-trailer-controls-gradient detail-trailer-controls-gradient-bottom"></div>
            <div class="detail-trailer-controls-top">
              <div class="detail-trailer-meta">
                <div class="detail-trailer-title">${title}</div>
                <div class="detail-trailer-subtitle">${trailerHint}</div>
              </div>
              <div class="detail-trailer-status" data-trailer-status aria-live="polite"></div>
            </div>
            <div class="detail-trailer-controls-bottom">
              <div class="detail-trailer-progress">
                <div class="detail-trailer-progress-track">
                  <div class="detail-trailer-progress-fill" data-trailer-progress-fill></div>
                </div>
              </div>
              <div class="detail-trailer-controls-row">
                <div class="detail-trailer-time" data-trailer-time-label>0:00 / 0:00</div>
              </div>
            </div>
          </div>
        `
          : "";
      const previousDetailVideo = layer.querySelector(".detail-trailer-video");
      if (typeof destroyTrailerVideoStream === "function") {
        destroyTrailerVideoStream(previousDetailVideo);
      }
      if (typeof detachTrailerVideoSource === "function") {
        detachTrailerVideoSource(previousDetailVideo);
      }
      if (this.trailerSource.kind === "youtube") {
        const captionOptions = {
          captionsEnabled: Boolean(this.trailerSubtitlesEnabled),
          captionsLanguage: String(
            PlayerSettingsStore.get().subtitleStyle?.preferredLanguage || PlayerSettingsStore.get().subtitleLanguage || ""
          ).trim()
        };
        const youtubeFrameUrl =
          buildInlineYoutubePlayerUrl(this.trailerSource.ytId, {
            muted: this.trailerMuted,
            loop: false,
            statePollMs: this.trailerPlaybackMode === "manual" ? 500 : 0,
            ...captionOptions
          }) ||
          this.trailerSource.embedUrl ||
          "";
        layer.innerHTML = `
            <div class="detail-trailer-media detail-trailer-youtube" data-trailer-media inert>
              <iframe
                class="detail-trailer-frame"
                src="${youtubeFrameUrl}"
                title="Trailer"
                allow="autoplay; encrypted-media; picture-in-picture"
                referrerpolicy="origin-when-cross-origin"
                allowfullscreen
                scrolling="no"
                tabindex="-1"
                aria-hidden="true"
                inert
              ></iframe>
            </div>
            ${controlsMarkup}
          `;
        this.cacheTrailerRefs();
        if (this.trailerPlaybackMode === "manual") {
          focusWithoutScroll(this.trailerUiRefs?.overlay);
          this.startTrailerProgressTimer();
        }
        this.initYoutubeTrailerPlayer();
        return;
      }
      layer.innerHTML = `
          <div class="detail-trailer-media" data-trailer-media>
            <video class="detail-trailer-video" crossorigin="anonymous" autoplay muted playsinline preload="auto"></video>
          </div>
          ${controlsMarkup}
        `;
      this.cacheTrailerRefs();
      this.cropBackgroundTrailerLetterbox?.();
      const mountedVideo = this.trailerUiRefs?.video || null;
      if (mountedVideo) {
        mountedVideo.defaultMuted = true;
        mountedVideo.muted = true;
        mountedVideo.controls = false;
        mountedVideo.removeAttribute?.("controls");
        try {
          mountedVideo.disableRemotePlayback = true;
        } catch (_) {}
      }
      if (this.trailerPlaybackMode === "manual") {
        focusWithoutScroll(this.trailerUiRefs?.overlay);
      }
      const pendingSeek = Math.max(0, Number(this.trailerPendingSeekSeconds || 0));
      this.trailerPendingSeekSeconds = 0;
      this.trailerPendingRevealSeekSeconds = pendingSeek;
      let handledSeekByStream = false;
      if (mountedVideo) {
        const domGeneration = this.trailerDomGeneration;
        const isVetroSource = Boolean(
          this.trailerSource?.streamType || this.trailerSource?.fallbackYoutube || Array.isArray(this.trailerSource?.subtitles)
        );
        if (isVetroSource && typeof attachTrailerVideoStream === "function") {
          handledSeekByStream = true;
          if (typeof detachTrailerVideoSource === "function") {
            detachTrailerVideoSource(mountedVideo);
          }
          void attachTrailerVideoStream(mountedVideo, this.trailerSource, {
            startTime: pendingSeek,
            captionsEnabled: Boolean(this.trailerSubtitlesEnabled),
            onFatalError: () => {
              if (!this.isTrailerPlaying || Number(this.trailerDomGeneration || 0) !== domGeneration) {
                return;
              }
              if (!this.trailerVisualReady && this.trailerSource?.fallbackYoutube) {
                this.trailerSource = this.trailerSource.fallbackYoutube;
                this.syncTrailerDom();
                return;
              }
              this.stopTrailerPlayback();
            }
          });
        } else {
          if (typeof destroyTrailerVideoStream === "function") {
            destroyTrailerVideoStream(mountedVideo);
          }
          if (typeof attachTrailerVideoSource === "function") {
            handledSeekByStream = Boolean(resolveTrailerManifestKind(this.trailerSource.url));
            attachTrailerVideoSource(mountedVideo, String(this.trailerSource.url || ""), { startTime: pendingSeek });
          } else {
            mountedVideo.setAttribute?.("src", String(this.trailerSource.url || ""));
          }
        }
      }
      this.applyTrailerVideoSubtitleState(mountedVideo);
      this.bindTrailerVideoEvents(mountedVideo);
      if (pendingSeek > 0 && mountedVideo && !handledSeekByStream) {
        const applySeek = () => {
          try {
            mountedVideo.currentTime = pendingSeek;
          } catch (_) {}
        };
        if (mountedVideo.readyState >= 1) {
          applySeek();
        } else {
          mountedVideo.addEventListener("loadedmetadata", applySeek, { once: true });
        }
      }
      if (this.trailerSource.streamType !== "dash" && this.trailerSource.streamType !== "hls") {
        const playAttempt = mountedVideo?.play?.();
        if (playAttempt?.catch) {
          playAttempt.catch(() => {});
        }
      }
      if (this.trailerPlaybackMode === "manual") {
        this.startTrailerProgressTimer();
      }
    },
    playNextTrailerCandidate() {
      const source = this.trailerSource;
      if (!source || source.kind !== "youtube") {
        return false;
      }
      const tried = new Set([...(Array.isArray(source.tried) ? source.tried : []), String(source.ytId || "").trim()].filter(Boolean));
      if (tried.size >= 3) {
        return false;
      }
      const queued = Array.isArray(source.candidates) ? source.candidates.filter(Boolean) : [];
      const pool = queued.length
        ? queued
        : resolveTrailerItems(this.meta)
            .map((item) => String(item.ytId || "").trim())
            .filter(Boolean);
      const nextId = pool.find((ytId) => ytId && !tried.has(ytId));
      if (!nextId) {
        return false;
      }
      // Detach the failing iframe's proxy listener before awaiting async
      // resolution for the next candidate so follow-up error/state messages
      // cannot skip candidates or launch concurrent playTrailer() calls.
      this.destroyYoutubeTrailerPlayer?.();
      const settings = PlayerSettingsStore.get() || {};
      this.trailerSource = {
        kind: "youtube",
        ytId: nextId,
        embedUrl: buildYoutubeEmbedUrl(nextId, {
          muted: Boolean(this.trailerMuted),
          captionsEnabled: Boolean(settings.trailerSubtitles),
          captionsLanguage: String(settings.subtitleStyle?.preferredLanguage || settings.subtitleLanguage || "").trim()
        }),
        candidates: pool.filter((ytId) => ytId !== nextId),
        tried: [...tried]
      };
      this.playTrailer({
        muted: Boolean(this.trailerMuted),
        restart: true,
        initiatedByUser: this.trailerPlaybackMode === "manual",
        preserveSource: true,
        preserveFocusRestore: true
      });
      return true;
    },
    async playTrailer({
      muted = null,
      restart = false,
      initiatedByUser = true,
      preserveSource = false,
      startAtSeconds = 0,
      preserveFocusRestore = false
    } = {}) {
      const token = this.detailLoadToken;
      const playRequestToken = Number(this.trailerPlayRequestToken || 0) + 1;
      this.trailerPlayRequestToken = playRequestToken;
      const startDomGeneration = Number(this.trailerDomGeneration || 0);
      const isStalePlayRequest = () =>
        token !== this.detailLoadToken ||
        this.trailerPlayRequestToken !== playRequestToken ||
        Number(this.trailerDomGeneration || 0) !== startDomGeneration ||
        !this.container ||
        (Router?.getCurrent && Router.getCurrent() !== "detail");
      const requestedFocusRestore = preserveFocusRestore
        ? this.trailerFocusRestore || null
        : initiatedByUser
          ? this.captureDetailFocus()
          : null;
      // Android TV resolves TMDB first and only then falls back to the catalog
      // trailer. Re-check here as well so a fast user action cannot use the
      // addon trailer while the background resolution is still in flight.
      if (!preserveSource) {
        const preferredSource = await this.resolvePreferredTrailerSource(this.meta);
        if (isStalePlayRequest()) {
          return;
        }
        if (preferredSource) {
          this.trailerSource = preferredSource;
        }
      } else if (this.trailerSource?.kind === "youtube") {
        // Shared trailers come straight from the catalog and skip
        // resolvePreferredTrailerSource; give them the same resolver path.
        let resolvedSource = await withResolvedTrailerSource(this.trailerSource, {
          title: String(this.meta?.name || "").trim(),
          year: String(this.meta?.releaseInfo || "").match(/\b(19|20)\d{2}\b/)?.[0] || ""
        });
        if (resolvedSource?.kind === "youtube" && typeof upgradeTrailerSourceWithVetroResolver === "function") {
          resolvedSource = await upgradeTrailerSourceWithVetroResolver(resolvedSource);
        }
        if (isStalePlayRequest()) {
          return;
        }
        this.trailerSource = resolvedSource;
      }
      if (!this.trailerSource) {
        return;
      }
      if (muted != null) {
        this.trailerMuted = Boolean(muted);
      } else if (!this.isTrailerPlaying && initiatedByUser) {
        this.trailerMuted = false;
      }
      if (this.isTrailerPlaying && !restart) {
        if (this.trailerPlaybackMode === "manual") {
          this.toggleActiveTrailerPlayback();
        }
        return;
      }
      this.stopTrailerPlayback({
        keepDom: false,
        restartAutoplay: false,
        restoreFocus: false
      });
      this.trailerSubtitlesEnabled = PlayerSettingsStore.get().trailerSubtitles === true;
      this.trailerPendingSeekSeconds = Math.max(0, Number(startAtSeconds || 0));
      // Android: with "Play in Background" the autoplayed trailer replaces the backdrop and the page stays usable.
      this.trailerPlaybackMode = initiatedByUser
        ? "manual"
        : LayoutPreferences.get().trailerPlayInBackground === true
          ? "background"
          : "autoplay";
      this.trailerBackgroundPaused = false;
      this.trailerFocusRestore =
        initiatedByUser && requestedFocusRestore?.selector?.includes(".series-detail-actions")
          ? { selector: '.series-detail-actions [data-action="playDefault"]' }
          : requestedFocusRestore;
      this.trailerVisualReady = false;
      if (!initiatedByUser) {
        this.trailerHasAutoplayed = true;
      }
      this.isTrailerPlaying = true;
      this.syncTrailerDom();
      if (this.trailerPlaybackMode === "manual") {
        this.stopTrailerControlsTimer();
        this.setTrailerControlsVisible(false);
      }
    },
    playSharedTrailerFromNode(node) {
      const ytId = String(node?.dataset?.trailerYtId || "").trim();
      const url = String(node?.dataset?.trailerUrl || "").trim();
      if (!ytId && !url) {
        return false;
      }
      this.trailerSource = url
        ? {
            kind: "video",
            url,
            ytId: "",
            name: String(node?.dataset?.trailerTitle || ""),
            thumbnail: String(node?.dataset?.trailerThumbnail || "") || null,
            candidates: []
          }
        : {
            kind: "youtube",
            ytId,
            embedUrl: buildYoutubeEmbedUrl(ytId, { muted: false }),
            name: String(node?.dataset?.trailerTitle || ""),
            thumbnail: String(node?.dataset?.trailerThumbnail || "") || null
          };
      this.playTrailer({
        muted: false,
        restart: true,
        initiatedByUser: true,
        preserveSource: true
      });
      return true;
    },
    openTrailerInPlayer() {
      this.playTrailer({ restart: true, initiatedByUser: true });
    }
  };
}
