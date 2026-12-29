import { PlayerController } from "../../../core/player/playerController.js";
import {
  formatAudioCodecName,
  getAudioCodecFamily,
  getAuthoritativeAudioCodecValue
} from "../../../core/player/audioTrackCodecMetadata.js";
import { canUseTizenDtsAudioConversion } from "../../../platform/tizen/tizenDtsAudioTranscoder.js";
import {
  checkVetroAudioBridgeHealth,
  getCachedVetroAudioBridgeAvailability,
  isVetroAudioBridgeEnabledAndConfigured,
  isVetroAudioBridgeRecentlyHealthy,
  isVetroLosslessBridgeTrack
} from "../../../platform/tizen/vetroAudioBridge.js";
import { formatAudioTrackDisplay } from "./playerScreenHelpers-07-detect-track-language-variant.js";
import { getWebOsAudioTrackCompatibilityText } from "./playerScreenHelpers-04-format-subtitle-codec-label.js";

// Tizen AVPlay omits DTS and TrueHD tracks on TVs that cannot decode them. As
// on webOS, those tracks are listed from the Matroska header and played through
// the Vetro Lossless Audio Bridge (when available) or AC3 conversion; every
// other track keeps its AVPlay entry.
const canonicalCodec = (track) => formatAudioCodecName(getAuthoritativeAudioCodecValue(track));
const AC3 = canonicalCodec({ codec: "A_AC3" });

function embeddedIndexOf(track, fallback) {
  const index = Number(track?.embeddedTrackIndex ?? track?.audioOrdinal);
  return Number.isFinite(index) && index >= 0 ? index : fallback;
}
function isConvertible(track) {
  return /dts|true[\s_-]*hd/i.test(getWebOsAudioTrackCompatibilityText(track));
}
function isVetroBridgeAvailable() {
  if (!isVetroAudioBridgeEnabledAndConfigured()) return false;
  return Boolean(
    PlayerController.isVetroAudioBridgeActive?.() ||
    getCachedVetroAudioBridgeAvailability() === true ||
    isVetroAudioBridgeRecentlyHealthy()
  );
}
function canRouteViaVetroBridge(track, embeddedIndex, bridgeAvailable) {
  if (!bridgeAvailable) return false;
  if (!isVetroLosslessBridgeTrack(track)) return false;
  return !PlayerController.hasVetroAudioBridgeFailed?.(embeddedIndex);
}
function embeddedEntry(track, index, selected, convertible, { vetroLosslessBridge = false } = {}) {
  const display = formatAudioTrackDisplay(track, index);
  const embeddedIdx = embeddedIndexOf(track, index);
  const support = vetroLosslessBridge
    ? {
        supported: true,
        canTryAudioConversion: false,
        unsupportedReason: null,
        vetroLosslessBridge: true
      }
    : convertible
      ? {
          supported: false,
          canTryAudioConversion: true,
          unsupportedReason: "codec",
          vetroLosslessBridge: false
        }
      : {
          supported: true,
          canTryAudioConversion: false,
          unsupportedReason: null,
          vetroLosslessBridge: false
        };
  return {
    id: `audio-embedded-${embeddedIdx}`,
    label: display.label,
    secondary: display.secondary,
    languageText: display.languageText,
    metadata: display.metadata,
    selected,
    ...support,
    embeddedAudioTrackIndex: embeddedIdx,
    track: { ...track, ...support }
  };
}
function convertedPlayback() {
  const state = PlayerController.tizenDtsAudioState;
  return Boolean(
    state?.mediaUrl && !state.fallingBack && PlayerController.avplayUrl === state.mediaUrl
  );
}
function getProbedTracksForCurrentSource(screen = null) {
  const probed = PlayerController.vetroAudioBridgeProbedTracks;
  if (!probed || !Array.isArray(probed.tracks) || !probed.tracks.length) {
    return [];
  }
  const probedUrls = [probed.url, probed.requestedUrl]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  const activeUrls = [
    PlayerController.vetroAudioBridgeState?.originalUrl,
    PlayerController.avplayUrl,
    PlayerController.currentPlaybackUrl,
    screen?.activePlaybackUrl
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  if (probedUrls.length && activeUrls.length && !probedUrls.some((u) => activeUrls.includes(u))) {
    return [];
  }
  return probed.tracks;
}
function getContainerTracks(screen) {
  const probedTracks = getProbedTracksForCurrentSource(screen);
  const screenEmbedded =
    Array.isArray(screen?.embeddedAudioTracks) && screen.embeddedAudioTracks.length
      ? screen.embeddedAudioTracks
      : [];
  if (screenEmbedded.length) {
    if (!probedTracks.length) {
      return screenEmbedded;
    }
    return screenEmbedded.map((track, index) => {
      const idx = embeddedIndexOf(track, index);
      const match = probedTracks.find((pt, ptIdx) => embeddedIndexOf(pt, ptIdx) === idx);
      if (!match) return track;
      return {
        ...track,
        sampleRate: Number(track.sampleRate || 0) > 0 ? track.sampleRate : match.sampleRate || 0,
        streamIndex: track.streamIndex ?? match.streamIndex ?? null,
        codecFamily: track.codecFamily || match.codecFamily || "",
        codecName: track.codecName || match.codecName || "",
        bridgeEligible:
          typeof match.bridgeEligible === "boolean" ? match.bridgeEligible : track.bridgeEligible
      };
    });
  }
  if (probedTracks.length) {
    return probedTracks;
  }
  const bridgeTracks =
    PlayerController.vetroAudioBridgeState?.tracks ||
    PlayerController.vetroAudioBridgeStartupPrecheck?.tracks ||
    [];
  return Array.isArray(bridgeTracks) ? bridgeTracks : [];
}

export function withTizenConvertibleAudioEntries(screen, avplayEntries) {
  const embedded = getContainerTracks(screen);
  const bridgeAvailable = isVetroBridgeAvailable();
  const dtsConversionAvailable = canUseTizenDtsAudioConversion();
  if (!embedded.length || (!dtsConversionAvailable && !bridgeAvailable)) return avplayEntries;

  const bridgeState = PlayerController.vetroAudioBridgeState;
  const bridgeActive = Boolean(
    bridgeState &&
    !bridgeState.cancelled &&
    !bridgeState.fallingBack &&
    (bridgeState.active || bridgeState.preparing)
  );
  const state = PlayerController.tizenDtsAudioState;

  if (convertedPlayback()) {
    // AVPlay lists the projected track as AC3; keep the source list, like webOS.
    return embedded.map((track, index) => {
      const idx = embeddedIndexOf(track, index);
      const viaBridge = canRouteViaVetroBridge(track, idx, bridgeAvailable);
      return embeddedEntry(track, index, idx === state.targetIndex, isConvertible(track), {
        vetroLosslessBridge: viaBridge
      });
    });
  }

  const avplayTracks = PlayerController.getAvPlayAudioTracks?.() || [];
  const avplayCodecFamilies = new Set(
    avplayTracks
      .map((track) => getAudioCodecFamily(getWebOsAudioTrackCompatibilityText(track)))
      .filter(Boolean)
  );
  const isNativelyExposedByAvPlay = (track) => {
    const family = getAudioCodecFamily(getWebOsAudioTrackCompatibilityText(track));
    return Boolean(family && avplayCodecFamilies.has(family));
  };
  const canConvertTrack = (track) =>
    dtsConversionAvailable && isConvertible(track) && !isNativelyExposedByAvPlay(track);
  const pending = state && !state.fallingBack ? state.targetIndex : -1;
  if (!avplayTracks.length && embedded.some(isConvertible)) {
    // AVPlay lists nothing while it opens a file: show the whole source list
    // instead of only the tracks added here (#2103).
    return embedded.map((track, index) =>
      embeddedEntry(track, index, embeddedIndexOf(track, index) === pending, isConvertible(track))
    );
  }
  const byEmbedded = new Map();
  const byEmbeddedIndex = new Map();
  avplayEntries.forEach((entry, index) => {
    const match = screen.getEmbeddedAudioTrackForAvPlayTrack?.(avplayTracks[index], index);
    if (match) {
      if (!byEmbedded.has(match)) byEmbedded.set(match, entry);
      const matchIdx = embeddedIndexOf(match, -1);
      if (matchIdx >= 0 && !byEmbeddedIndex.has(matchIdx)) byEmbeddedIndex.set(matchIdx, entry);
    }
  });
  const matchedEntryFor = (track, index) =>
    byEmbedded.get(track) || byEmbeddedIndex.get(embeddedIndexOf(track, index)) || null;

  const hasHiddenConvertible = embedded.some(
    (track, index) =>
      !matchedEntryFor(track, index) &&
      (canConvertTrack(track) ||
        canRouteViaVetroBridge(track, embeddedIndexOf(track, index), bridgeAvailable))
  );
  const hasVisibleBridgeEligible =
    bridgeAvailable &&
    embedded.some(
      (track, index) =>
        Boolean(matchedEntryFor(track, index)) &&
        canRouteViaVetroBridge(track, embeddedIndexOf(track, index), bridgeAvailable)
    );
  if (!bridgeActive && !hasHiddenConvertible && !hasVisibleBridgeEligible) {
    return avplayEntries;
  }

  const pendingDts = state && !state.fallingBack ? state.targetIndex : -1;
  const activeBridgeIndex = bridgeActive ? Number(bridgeState.embeddedIndex) : -1;
  const externalSelectionActive = activeBridgeIndex >= 0 || pendingDts >= 0;
  const entries = [];
  const listed = new Set();
  embedded.forEach((track, index) => {
    const embeddedIdx = embeddedIndexOf(track, index);
    const viaBridge = canRouteViaVetroBridge(track, embeddedIdx, bridgeAvailable);
    const entry = matchedEntryFor(track, index);
    if (entry) {
      listed.add(entry);
      const selected =
        activeBridgeIndex >= 0
          ? embeddedIdx === activeBridgeIndex
          : pendingDts >= 0
            ? false
            : entry.selected;
      if (viaBridge || bridgeActive) {
        entries.push({
          ...entry,
          selected,
          supported: viaBridge ? true : entry.supported,
          canTryAudioConversion: viaBridge ? false : entry.canTryAudioConversion,
          vetroLosslessBridge: viaBridge,
          embeddedAudioTrackIndex: embeddedIdx,
          track: { ...entry.track, ...track, vetroLosslessBridge: viaBridge }
        });
      } else {
        entries.push(externalSelectionActive ? { ...entry, selected } : entry);
      }
    } else if (viaBridge) {
      entries.push(
        embeddedEntry(
          track,
          index,
          embeddedIdx === activeBridgeIndex || embeddedIdx === pendingDts,
          isConvertible(track),
          {
            vetroLosslessBridge: true
          }
        )
      );
    } else if (canConvertTrack(track)) {
      entries.push(embeddedEntry(track, index, embeddedIdx === pendingDts, true));
    } else if (bridgeActive) {
      // When AVPlay audio is disabled for Vetro Bridge, AVPlay may omit native
      // tracks from getTotalTrackInfo(); still expose them so Lossless -> Native works.
      entries.push(embeddedEntry(track, index, false, false));
    }
  });
  avplayEntries.forEach((entry) => {
    if (!listed.has(entry)) {
      entries.push(externalSelectionActive ? { ...entry, selected: false } : entry);
    }
  });
  return entries;
}

// AVPlay omits unsupported codecs and renumbers the rest, so a track is found
// by codec occurrence; on the converted file the target counts as AC3.
export function findTizenAvPlayAudioTrackIndex(
  screen,
  embeddedIndex,
  convertedIndex = -1,
  tracksOverride = null
) {
  const embedded =
    Array.isArray(tracksOverride) && tracksOverride.length
      ? tracksOverride
      : getContainerTracks(screen);
  const codecOf = (track, index) =>
    embeddedIndexOf(track, index) === convertedIndex ? AC3 : canonicalCodec(track);
  const targetPosition = embedded.findIndex(
    (track, index) => embeddedIndexOf(track, index) === embeddedIndex
  );
  if (targetPosition < 0) return -1;
  const codec = codecOf(embedded[targetPosition], targetPosition);
  const sameCodec = embedded.filter((track, index) => codecOf(track, index) === codec);
  const allAvPlayTracks = PlayerController.getAvPlayAudioTracks?.() || [];
  const avplayTracks = allAvPlayTracks.filter((track) => canonicalCodec(track) === codec);
  if (codec && sameCodec.length === avplayTracks.length) {
    const index = Number(
      avplayTracks[sameCodec.indexOf(embedded[targetPosition])]?.avplayTrackIndex
    );
    return Number.isFinite(index) ? index : -1;
  }
  const familyOf = (track, index) => getAudioCodecFamily(codecOf(track, index));
  const family = familyOf(embedded[targetPosition], targetPosition);
  if (!family) return -1;
  const sameFamily = embedded.filter((track, index) => familyOf(track, index) === family);
  const avplayFamilyTracks = allAvPlayTracks.filter(
    (track) => getAudioCodecFamily(canonicalCodec(track)) === family
  );
  if (sameFamily.length !== avplayFamilyTracks.length) return -1;
  const index = Number(
    avplayFamilyTracks[sameFamily.indexOf(embedded[targetPosition])]?.avplayTrackIndex
  );
  return Number.isFinite(index) ? index : -1;
}

export function applyTizenConvertibleAudioTrack(screen, entry, { rememberSelection = false } = {}) {
  const embeddedIndex = Number.isFinite(Number(entry.embeddedAudioTrackIndex))
    ? Number(entry.embeddedAudioTrackIndex)
    : -1;
  const embeddedTrack =
    (embeddedIndex >= 0 ? screen.getEmbeddedAudioTrackByEmbeddedIndex?.(embeddedIndex) : null) ||
    entry.track;
  const previousIndex = PlayerController.getSelectedAvPlayAudioTrackIndex?.();
  const refresh = () => {
    screen.invalidateTrackDialogCaches();
    screen.refreshTrackDialogs();
  };
  // Already playing converted: starting again would drop everything converted.
  if (convertedPlayback() && PlayerController.tizenDtsAudioState.targetIndex === embeddedIndex) {
    if (rememberSelection)
      screen.rememberAudioTrackSelection(screen.getAudioTrackPreference(entry));
    refresh();
    return true;
  }
  // The original file is still opening for an earlier choice: replacing it now
  // would find no AVPlay track to select and lose both choices.
  const opening = PlayerController.tizenDtsAudioState;
  if (
    !entry.canTryAudioConversion &&
    opening?.preparing &&
    !opening.id &&
    !PlayerController.getAvPlayAudioTracks?.().length
  )
    return true;
  const select = (avplayIndex) => {
    if (
      Number.isFinite(avplayIndex) &&
      avplayIndex >= 0 &&
      PlayerController.setAvPlayAudioTrack(avplayIndex)
    ) {
      screen.selectedAudioTrackIndex = avplayIndex;
    }
    refresh();
  };

  const containerTracksSnapshot = getContainerTracks(screen);
  const resolveNativeIndex = () => {
    if (Number.isFinite(entry.avplayAudioTrackIndex) && entry.avplayAudioTrackIndex >= 0) {
      return entry.avplayAudioTrackIndex;
    }
    return embeddedIndex >= 0
      ? findTizenAvPlayAudioTrackIndex(screen, embeddedIndex, -1, containerTracksSnapshot)
      : -1;
  };

  const tryApplyVetroBridge = ({ allowRetryAfterFailure = Boolean(rememberSelection) } = {}) => {
    const appliedBridge = PlayerController.setVetroAudioBridgeTrack?.({
      track: embeddedTrack,
      embeddedIndex,
      streamIndex: embeddedTrack?.streamIndex ?? null,
      attempt: true,
      resumeAfterSwitch: Boolean(rememberSelection),
      allowRetryAfterFailure,
      selectNativeTrack: () => select(resolveNativeIndex()),
      selectFallback: () => {
        if (isConvertible(embeddedTrack) && canUseTizenDtsAudioConversion()) {
          PlayerController.setTizenAudioTrackWithDtsConversion?.({
            track: embeddedTrack,
            embeddedIndex,
            attempt: true,
            resumeAfterSwitch: Boolean(rememberSelection),
            selectTrack: (converted) =>
              select(
                findTizenAvPlayAudioTrackIndex(
                  screen,
                  embeddedIndex,
                  converted ? embeddedIndex : -1
                )
              ),
            selectFallback: () => select(previousIndex)
          });
          return;
        }
        const nativeIdx = resolveNativeIndex();
        select(nativeIdx >= 0 ? nativeIdx : previousIndex);
      }
    });
    if (appliedBridge) {
      if (rememberSelection) {
        screen.rememberAudioTrackSelection(screen.getAudioTrackPreference(entry));
      }
      refresh();
      return true;
    }
    return false;
  };

  if (entry.vetroLosslessBridge && embeddedIndex >= 0 && tryApplyVetroBridge()) {
    return true;
  }

  if (!entry.vetroLosslessBridge && PlayerController.isAvPlayAudioDisabledForVetroBridge?.()) {
    const appliedNative = PlayerController.setVetroAudioBridgeTrack?.({
      track: embeddedTrack,
      embeddedIndex: embeddedIndex >= 0 ? embeddedIndex : 0,
      attempt: false,
      resumeAfterSwitch: Boolean(rememberSelection),
      selectNativeTrack: () => select(resolveNativeIndex()),
      selectFallback: () => select(previousIndex)
    });
    if (appliedNative) {
      if (rememberSelection) {
        screen.rememberAudioTrackSelection(screen.getAudioTrackPreference(entry));
      }
      refresh();
      return true;
    }
  }

  const runConversionFallback = () => {
    const applied = PlayerController.setTizenAudioTrackWithDtsConversion({
      track: embeddedTrack,
      embeddedIndex,
      attempt: Boolean(entry.canTryAudioConversion),
      resumeAfterSwitch: Boolean(rememberSelection),
      selectTrack: (converted) =>
        select(
          findTizenAvPlayAudioTrackIndex(screen, embeddedIndex, converted ? embeddedIndex : -1)
        ),
      // The original file has no audible DTS track: keep the track that played.
      selectFallback: () =>
        select(
          entry.canTryAudioConversion
            ? previousIndex
            : findTizenAvPlayAudioTrackIndex(screen, embeddedIndex)
        )
    });
    if (applied && rememberSelection)
      screen.rememberAudioTrackSelection(screen.getAudioTrackPreference(entry));
    refresh();
    return applied;
  };

  if (
    !entry.vetroLosslessBridge &&
    (entry.canTryAudioConversion || rememberSelection) &&
    embeddedIndex >= 0 &&
    isVetroAudioBridgeEnabledAndConfigured() &&
    isVetroLosslessBridgeTrack(embeddedTrack) &&
    (rememberSelection || !PlayerController.hasVetroAudioBridgeFailed?.(embeddedIndex))
  ) {
    const playToken = PlayerController.playRequestToken;
    void checkVetroAudioBridgeHealth({ force: true }).then(
      (health) => {
        if (PlayerController.playRequestToken !== playToken) return;
        if (health?.available) {
          if (rememberSelection) {
            PlayerController.clearVetroAudioBridgeFailure?.(embeddedIndex);
          }
          if (tryApplyVetroBridge({ allowRetryAfterFailure: Boolean(rememberSelection) })) return;
        }
        runConversionFallback();
      },
      () => {
        if (PlayerController.playRequestToken !== playToken) return;
        runConversionFallback();
      }
    );
    return true;
  }

  return runConversionFallback();
}
