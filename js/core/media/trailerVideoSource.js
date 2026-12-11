import { Platform } from "../../platform/index.js";
import { loadStreamingLibs } from "../../runtime/loadStreamingLibs.js";
import { dashJsEngine } from "../player/engines/dashJsEngine.js";
import { hlsJsEngine } from "../player/engines/hlsJsEngine.js";

// Android's ExoPlayer detects HLS/DASH from the resolved trailer URL itself.
// Chromium on Tizen/webOS can only play progressive files from a bare <video>,
// so manifest URLs get the same MSE pipelines the player already uses.
const attachedEngines = new WeakMap();

export function resolveTrailerManifestKind(url = "") {
  const raw = String(url || "").trim();
  if (!raw) {
    return "";
  }
  let path = raw.split(/[?#]/)[0].toLowerCase();
  try {
    path = new URL(raw).pathname.toLowerCase();
  } catch (_) {}
  if (path.endsWith(".m3u8")) {
    return "hls";
  }
  if (path.endsWith(".mpd")) {
    return "dash";
  }
  return "";
}

function playQuietly(video) {
  try {
    const attempt = video?.play?.();
    attempt?.catch?.(() => {});
  } catch (_) {}
}

function applyNativeSource(video, source, startTime = 0) {
  video.setAttribute("src", source);
  if (startTime > 0) {
    const applySeek = () => {
      try {
        video.currentTime = startTime;
      } catch (_) {}
    };
    if (video.readyState >= 1) {
      applySeek();
    } else {
      video.addEventListener?.("loadedmetadata", applySeek, { once: true });
    }
  }
  try {
    video.load?.();
  } catch (_) {}
}

export function detachTrailerVideoSource(video) {
  const state = video ? attachedEngines.get(video) : null;
  if (!state) {
    return;
  }
  attachedEngines.delete(video);
  state.destroy();
}

export function attachTrailerVideoSource(video, url = "", { startTime = 0 } = {}) {
  const source = String(url || "").trim();
  const normalizedStartTime =
    Number.isFinite(Number(startTime)) && Number(startTime) > 0 ? Number(startTime) : 0;
  if (!video || !source) {
    return;
  }
  detachTrailerVideoSource(video);
  const kind = resolveTrailerManifestKind(source);
  if (!kind) {
    applyNativeSource(video, source, normalizedStartTime);
    return;
  }
  let instance = null;
  let destroyed = false;
  let manualLoop = false;
  let lastLoopRestartAt = 0;
  const isVideoStopped = () =>
    Boolean(
      destroyed ||
      video.isConnected === false ||
      video.__nuvioTrailerStopped ||
      video.parentElement?.__nuvioTrailerPaused
    );
  const restartManualLoop = () => {
    if (!manualLoop || isVideoStopped()) {
      return;
    }
    const now = Date.now();
    if (now - lastLoopRestartAt < 400) {
      return;
    }
    lastLoopRestartAt = now;
    try {
      if (instance && typeof instance.seek === "function") {
        instance.seek(0);
      } else {
        video.currentTime = 0;
      }
    } catch (_) {}
    playQuietly(video);
  };
  if (video.loop) {
    manualLoop = true;
    try {
      video.loop = false;
      video.removeAttribute?.("loop");
    } catch (_) {}
    video.addEventListener?.("ended", restartManualLoop);
  }
  const destroy = () => {
    if (destroyed) {
      return;
    }
    destroyed = true;
    video.removeEventListener?.("ended", restartManualLoop);
    try {
      instance?.reset?.();
    } catch (_) {}
    try {
      instance?.destroy?.();
    } catch (_) {}
    instance = null;
  };
  attachedEngines.set(video, { destroy });
  void loadStreamingLibs({ hls: kind === "hls", dash: kind === "dash" }).then(() => {
    if (isVideoStopped()) {
      destroy();
      return;
    }
    if (kind === "hls" && hlsJsEngine.isSupported()) {
      const Hls = hlsJsEngine.getConstructor();
      const hls = hlsJsEngine.create({
        enableWorker: !Platform.isWebOS(),
        lowLatencyMode: false,
        maxBufferLength: 8,
        maxMaxBufferLength: 14,
        backBufferLength: 4,
        ...(normalizedStartTime > 0 ? { startPosition: normalizedStartTime } : {})
      });
      if (!hls) {
        applyNativeSource(video, source, normalizedStartTime);
        if (!isVideoStopped()) {
          playQuietly(video);
        }
        return;
      }
      instance = hls;
      hls.on(Hls.Events.ERROR, (_event, data = {}) => {
        if (data?.fatal) {
          destroy();
        }
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!isVideoStopped()) {
          playQuietly(video);
        }
      });
      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        if (isVideoStopped()) {
          return;
        }
        try {
          hls.loadSource(source);
        } catch (_) {
          destroy();
        }
      });
      hls.attachMedia(video);
      return;
    }
    if (kind === "dash" && dashJsEngine.isSupported()) {
      const player = dashJsEngine.createPlayer();
      if (!player) {
        applyNativeSource(video, source, normalizedStartTime);
        if (!isVideoStopped()) {
          playQuietly(video);
        }
        return;
      }
      instance = player;
      player.updateSettings?.({
        streaming: {
          fragmentRequestTimeout: 8000,
          manifestRequestTimeout: 6000,
          buffer: {
            fastSwitchEnabled: false,
            avoidCurrentTimeRangePruning: true,
            bufferTimeDefault: 6,
            bufferTimeAtTopQuality: 8,
            bufferTimeAtTopQualityLongForm: 8,
            bufferToKeep: 4,
            bufferPruningInterval: 5,
            stallThreshold: 0.3
          },
          gaps: {
            jumpGaps: true,
            jumpLargeGaps: true,
            enableStallFix: true,
            smallGapLimit: 1.5
          },
          scheduling: { scheduleWhilePaused: false },
          liveCatchup: { enabled: false }
        }
      });
      const shouldAutoplay = video.autoplay !== false && !isVideoStopped();
      if (normalizedStartTime > 0) {
        player.initialize(video, source, shouldAutoplay, normalizedStartTime);
      } else {
        player.initialize(video, source, shouldAutoplay);
      }
      return;
    }
    // No MSE pipeline available: keep the previous native element behavior.
    applyNativeSource(video, source, normalizedStartTime);
    if (!isVideoStopped()) {
      playQuietly(video);
    }
  });
}
