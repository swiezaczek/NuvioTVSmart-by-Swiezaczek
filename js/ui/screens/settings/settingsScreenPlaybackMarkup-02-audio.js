/* eslint-disable no-unused-vars */
import * as internals from "./settingsScreenContext.js";

export function renderPlaybackAudioBody(model) {
  const { t, labelForPlaybackLanguage } = internals;
  return `
          <div class="settings-stack">
            ${this.renderToggleRow({
              focusKey: "playback:vetroDirectTrailers",
              title: t("settings.playback.vetroDirectTrailers.title", {}, "Direct Ad-Free Trailers (Vetro)"),
              subtitle: t(
                "settings.playback.vetroDirectTrailers.subtitle",
                {},
                "Use local Vetro trailer resolver (local port 8102) when available"
              ),
              checked: model.player.vetroDirectTrailersEnabled !== false
            })}
            ${this.renderToggleRow({
              focusKey: "playback:vetroLosslessAudio",
              title: t("settings.playback.vetroLosslessAudio.title", {}, "Lossless Audio Bridge (Vetro — Legacy)"),
              subtitle: t(
                "settings.playback.vetroLosslessAudio.subtitle",
                {},
                "Legacy port 8103 DEC1 bridge for v0.2.x. Not needed with Audio Bridge v1.0.0+ (native system-wide playback)."
              ),
              checked: model.player.vetroLosslessAudioEnabled === true
            })}
            ${this.renderToggleRow({
              focusKey: "playback:tizenDtsAudioConversion",
              title: t("settings.playback.tizenDtsAudioConversion.title", {}, "Built-in DTS/TrueHD → AC-3 Transcoder"),
              subtitle: t(
                "settings.playback.tizenDtsAudioConversion.subtitle",
                {},
                "Software-transcode unsupported DTS/TrueHD tracks on Tizen (port 2715). Turn off when using Vetro Audio Bridge v1.0.0+ (native lossless playback)."
              ),
              checked: model.player.tizenDtsAudioConversionEnabled !== false
            })}
            ${this.renderActionRow({
              focusKey: "playback:audioLanguage",
              title: t("settings.playback.preferredAudio.title"),
              subtitle: t("settings.playback.preferredAudio.subtitle"),
              value: labelForPlaybackLanguage(model.player.preferredAudioLanguage)
            })}
            ${this.renderActionRow({
              focusKey: "playback:secondaryAudioLanguage",
              title: t("sub_secondary_lang", {}, "Secondary Preferred Language"),
              subtitle: t("settings.playback.preferredAudio.subtitle", {}, "Choose the audio language to prefer when it is available."),
              value: labelForPlaybackLanguage(model.player.secondaryPreferredAudioLanguage)
            })}
          </div>
        `;
}
