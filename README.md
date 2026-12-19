> [!NOTE]
>
> ## NuvioTVSmart by Swiezaczek (`build/samsung-vetro`)
>
> Public community custom build of `NuvioMedia/NuvioTVSmart` maintained for **Samsung Tizen** and **Samsung Tizen + Vetro** users (while `main` remains a clean mirror of `upstream/main`).
>
> **Download:** [Latest unsigned Tizen `.wgt` Release](https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/latest) (sign with your TV certificate via Nuvio TV Installer, Apps2Samsung, or Tizen Studio).
>
> ### Changes & Benefits for Samsung Tizen Users (no Vetro required)
>
> - **Smoother UI navigation & fewer micro-stutters**: self-contained Hero artwork Blob Worker, `FileReaderSync` data-URL poster/logo commits, camera-scroll-aware poster & row hydration pacing, vertical fast-scroll guard, bounded artwork caching, and `Home`-scoped `watchTvFramePace` (with burst/repeat protection) + Tizen 9 EngineFS loopback hardening.
> - **Hardened TV frame-pace detection & Back recovery**: keeps automatic `performance-constrained` detection active for slower TVs while filtering false triggers (directional Home D-pad only, O(1) burst/repeat/modal/sidebar/trailer guards, outlier discard, 2-window hysteresis), honors an ironclad `nuvio.debug.forceTvTier="full"` override that clears stale measurements and never demotes, and hardens Back navigation recovery across Home, Search, FolderDetail, Detail, and Stream screens.
> - **Large-library Home, FolderDetail & Detail responsiveness**: fast-scroll clamp with deferred focus/hero work, paginated row preservation across background refreshes with `itemIdentity` hero/CW sync and deadlock-free horizontal pagination, large-scale Home row windowing and WebP collection pacing, preserved-screen background churn guards, and smoother FolderDetail/Detail/Stream scrolling and artwork hydration.
> - **Frame-synced trailer unmute (zero audio-before-video)**: keeps trailer audio muted until `firstFrame` / `requestVideoFrameCallback` visual reveal (`0 ms` reveal delay) with an autoplay-policy pause fallback.
> - **OLED-friendly HDR & subtitle upgrades**: instant flicker-free HDR UI dimming before the first HDR frame (including the loading overlay and buffering spinner), linear HDR bitmap subtitle dimming, accurate SDR/HDR stream detection (avoiding false HDR triggers on tone-mapped/HLS SDR), live `hdrTextColor` editing during HDR playback, calibrated `75%–150%` line spacing aligned with Android TV (`1.15`), and subtitle outline thickness.
> - **Extra UX & session hygiene**: Modern Hero displays up to two localized genres (e.g. `Action, Comedy`), accurate `Hide unreleased content` filtering across same-year future `released` dates and collection folders, Discover filtering for non-browsable required extras, Profile edit/copy PIN gate, FolderDetail poster hold-menu & top-header scroll snap, and cleaner sign-out/worker/cache teardown.
> - **Reliable subtitle autoload**: activates pre-selected Tizen AVPlay subtitle tracks and peer addon fallbacks without mounting dead `<video><track>` tags, honors remembered per-series tracks even when global subtitles are `off`, retries fast transient addon subtitle errors within the existing 20 s per-addon timeout budget plus bounded empty VOD retries, and prevents secondary built-in subtitles from latching before primary-language addon subtitles finish loading.
> - **Universal quota-safe subtitle deduplicator & failover mirrors**: merges duplicate addon/sidecar subtitles across any Stremio addons while preserving language/Forced/SDH/ASS/FPS boundaries, ranks best matches first using preserved addon metadata (`fpsMilli`, release group, `videoHash`) with `+N` merged-source badges, silently fails over across backup `mirrors[]` on AVPlay/webOS/HTML5, fixes redirect/CORS double-fetch quota leaks with a shared `SubtitleBodyCache` + bounded AutoSync V2 startup search, and adds a 4-mode TV-local setting in **Settings → Playback → Subtitles (`Subtitle deduplication`: `Off` / `Saver` / `Smart` default / `Full`)** with passive/background content+timing hashing (64-bit FNV-1a + MinHash32 + 512 KB chunked cap + per-host `429` cooldown).
> - **Fork-scoped in-app update checks**: checks `swiezaczek/NuvioTVSmart-by-Swiezaczek` GitHub Releases (on startup and in **Settings → About → Check for updates**) using the full fork build version (e.g. `1.6.5-samsung-vetro.1`) instead of upstream `NuvioMedia/NuvioTVSmart`.
> - **60 FPS Tizen post-play mini-player transition**: Fixes the Tizen 9 AVPlay corner-cutout regression (`setDisplayMethod` before `setDisplayRect`), replaces choppy per-frame hardware resize loops on AVPlay with a 60 FPS crossfade + cloned-backdrop corner veil reveal (single hidden `setDisplayRect`), and animates HTML `<video>` post-play transitions via GPU `transform: translate3d(...) scale(...)`.

> ### Additional Benefits for Samsung Tizen + Vetro Users
>
> Paired with the **[vetro-trailer-resolver](https://github.com/swiezaczek/vetro-trailer-resolver/releases/latest)** Vetro Shard (`v0.1.4`):
>
> - **Instant ad-free 1080p trailers from `0:00`**: plays clean MPEG-DASH (`SegmentBase` H.264 + default-track AAC with `dash.js` stall/pruning guards), HLS (full local playlist & segment proxy), or MP4 streams directly inside Home Hero, Detail backdrop, and Post-Play with zero YouTube buttons or pre-roll ads, serialized endpoint discovery, canceled-queue pruning, non-tripping per-video miss handling, strict stopped-video teardown, and seamless Home-to-Detail `<video>` handoff.
> - **WebVTT trailer subtitles**: automatic `<track>` subtitles synchronized with Nuvio's trailer subtitle setting.
> - **Tizen 9+ self-only LAN discovery & security**: automatically discovers the TV's LAN IP via `webapis.network.getIp()` when Tizen 9 WRT blocks `127.0.0.1`, while the Shard rejects external LAN devices with HTTP `403` and runs with zero root permissions (`permissions: []`).
> - **Instant live controls**: toggle in **Nuvio Settings → Playback → Audio (`Direct Ad-Free Trailers (Vetro)`)** or **Vetro Dashboard (`Trailers` tab)**, with seamless fallback to standard YouTube playback whenever turned off.
>
> Paired with the **[vetro-audio-bridge](https://github.com/swiezaczek/vetro-audio-bridge/releases/latest)** Vetro Shard (`v1.0.0+`):
>
> - **Native system-wide lossless audio on Samsung Tizen (`v1.0.0+`)**: decodes **DTS / DTS-HD MA / DTS:X**, **Dolby TrueHD / MLP**, and **hi-res FLAC / PCM (`> 48 kHz`)** directly at the TV system layer (`muse-server` + `mmpcmsink` + live DSP) — **zero port `8103` and zero Nuvio configuration needed**. Nuvio automatically recognizes Layer-0A AVPlay DTS/TrueHD tracks without launching its built-in WASM→AC-3 transcoder, and adds a **Settings → Playback → Audio (`Built-in DTS/TrueHD → AC-3 Transcoder`)** toggle so you can hard-disable port `2715` software transcoding completely.
> - **Legacy port `8103` opt-in for `v0.2.x`**: the **Nuvio Settings → Playback → Audio (`Lossless Audio Bridge (Vetro — Legacy)`)** toggle (disabled by default) and `Vetro Lossless (Legacy)` picker badges are kept only as an opt-in fallback for older `v0.2.x` (`DEC1` `:8103`) installations, with transparent fallback to WASM→AC-3 or native AVPlay whenever disabled or unavailable.
>
> Paired with the **[vetro-nuvio-updater](https://github.com/swiezaczek/vetro-nuvio-updater/releases/latest)** Vetro Shard (local port `8104`):
>
> - **Automatic background & 1-click in-app TV updates**: polls `swiezaczek/NuvioTVSmart-by-Swiezaczek` GitHub Releases, verifies `NuvioTV-Tizen-*.wgt` SHA-256 digests, and applies updates in place on your TV without a PC or re-signing certificate (automatically when Nuvio is idle, or via the **`Install`** button inside Nuvio's Update dialog) with atomic backup and rollback.

<div align="center">

  <img src="assets/brand/app_logo_wordmark.png" alt="Nuvio" width="300" />

  <p>
    A free, open-source media app for your phone, your desktop, and the TV you already own.
    <br />
    Bring your own sources. Nuvio turns them into a library with artwork, ratings, subtitles, and your place saved on every screen.
  </p>

[Website](https://nuvio.tv) · [GitHub releases](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) · [Support Nuvio](https://nuvio.tv/support)

</div>

## Get Nuvio TV

Nuvio TV supports **Samsung Tizen TVs from 2017 onward (Tizen 3+)** and **LG webOS TVs from 2016 onward (webOS 3+)**.
The startup compatibility baseline is Samsung Tizen 3.0 / Chromium 47 and LG webOS 3.0 / Chromium 38 when the platform reports those versions.

The package ships two application bundles built from the same source: the current bundle for Chromium 56 and newer, and an ES5 bundle for older engines. The boot guard selects the correct one before the app starts, so the package, app id, data and UI are the same on every supported TV. Only the JavaScript engine target changes.

Platform capabilities are intentionally version-dependent:

- **LG webOS 3.x** — the app, direct playback and external subtitles are supported. The companion service (embedded track metadata and torrent/P2P) and plugins are unavailable because the runtime has neither Node 8 nor WebAssembly; trailers are unavailable because Chromium 38 cannot run the trailer embed.
- **LG webOS 4.x** — the app, direct playback and external subtitles are supported. The companion service (embedded track metadata and torrent/P2P) is unavailable because webOS 4 runs Node 0.12; plugin execution requires webOS 5.
- **Samsung Tizen 3.x** — the app and direct playback are supported, but torrent/P2P and plugins are unavailable by design.
- **Samsung Tizen 4.x** — the app and direct playback are supported, but torrent/P2P playback is unavailable by design. Some advanced audio and subtitle features may also be limited.
- **Samsung Tizen 5.x** — torrent/P2P playback is supported through the bundled local EngineFS service. The packaged PluginService, plugin execution and remote plugin synchronization also run on Tizen 5.x, including the Node 4.4.3 service runtime of Tizen 5.5.
- **Samsung Tizen 6+** — torrent/P2P and the packaged PluginService are supported. Plugin execution requires the packaged service plus the TV runtime's Worker and WebAssembly support. Tizen 6 and later use the same current Tizen service pipeline.
- **LG webOS 5.x** — torrent/P2P and the packaged plugin service are supported, with the limited plugin resource quotas used by the older webOS runtime.
- **LG webOS 6+** — torrent/P2P and the packaged plugin service are supported with the modern plugin resource quotas.

On Tizen 5+ and LG webOS, torrent/P2P uses only the bundled local companion service; no external torrent streaming server is configured or required.

- [Nuvio TV Installer](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for Windows, macOS, and Linux
- [Nuvio TV Installer for iPhone and iPad](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) as an unsigned IPA, also available as an [AltStore/SideStore source](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest/download/NuvioTVSmart-Installer-AltStore.json)
- [Nuvio TV Installer for Android](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) as an APK for phones and tablets

Each release carries the latest [Nuvio TV Installer](https://github.com/NuvioMedia/NuvioTVSmart-Installer/releases/latest), which has its own versions and updates itself.
- [Samsung Tizen WGT](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for manual installation
- [LG webOS Homebrew repository](https://raw.githubusercontent.com/NuvioMedia/NuvioTVWebOS/main/webosbrew/apps.json)
- [LG webOS IPK](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for manual installation

### Tizen and webOS self-updates

Both Samsung Tizen and LG webOS builds include the in-app self-update flow. The app checks GitHub Releases in the background and shows a banner when a newer version is available. `Settings > About` exposes the shared controls: **Automatic update banner** (on by default), **Install updates automatically** (off by default, so updates stay manual unless enabled), **Notify after automatic updates** (shown when automatic installs are on) and **Check for updates**. With automatic installs off, the banner offers manual **Download** and **Install** actions with the release size and notes.

> **First manual update required:** builds up to 1.6.1 do not include the complete self-update flow. Install **1.6.2 or newer once manually** with Nuvio TV Installer or the release package for your TV. After that, future releases can be installed directly from the TV; the installer is needed again only for structural updates or downgrades.

### Tizen updates

On Samsung Tizen, the updater reads the release WGT and its `update.json` manifest, downloads only changed files with SHA-256 verification into the app's `wgt-private` update directory, and applies the staged update automatically on the next app start. It pauses while video is playing, resumes interrupted downloads, verifies the packaged services, and falls back to the installed package if an update cannot be applied. The ordinary flow uses the shell 2 updater; TVs on an older build or without shell 2 need the one manual update to 1.6.2 described above. When installing an older version, turn off **Install updates automatically** first; the installer asks for confirmation and the new loader turns automatic installs off on the first start after a downgrade.

### webOS updates

On LG webOS 5+, the app checks GitHub Releases and updates itself without Homebrew Channel or any other third-party app. The packaged companion service downloads the release IPK into the developer staging area, verifies its SHA-256 against the GitHub release digest, and installs it through LG's own `com.webos.appInstallService/dev/install` service via `luna-send-pub`. The app closes during the install and the detached updater reopens it when the new version is ready. Automatic installs wait until the app is idle, and the next launch shows the release notes when **Notify after automatic updates** is enabled. A Developer Mode or rooted setup is still required to install the app in the first place. Builds up to 1.6.1 do not contain the direct updater, so the one-time manual update to 1.6.2 is required; after that, later releases update directly on the TV.

On webOS 3/4, where the companion service is unavailable, the app uses Homebrew Channel when it is present and otherwise keeps the manual installer prompt and the IPK from GitHub Releases. Updating once from an older build to a build with the direct updater still uses the previous Homebrew/manual route; later updates work directly on the TV.

See [`docs/webos-updates.md`](docs/webos-updates.md) for the API compatibility notes and sources checked on GitHub and LG documentation.

On webOS 5+, the Developer Mode session is renewed automatically, with no setting (Android TV has none). The packaged companion service schedules an hourly system activity and, through LG's official Developer Mode endpoint, renews the session when less than 40 days of its 1000 hours remain. Every app launch also checks it right away, without opening other apps; a session renewed in the last 12 hours is left alone. The session token is read locally from `/var/luna/preferences/devmode_enabled`, is only sent to `developer.lge.com`, and is never stored in app state, logs or third-party services. Rooted TVs without a Developer Mode session token are left untouched. Renewal cannot revive an already expired session or a TV that stays offline.

## Build from source

```bash
git clone https://github.com/NuvioMedia/NuvioTVSmart.git NuvioTVSmart
cd NuvioTVSmart
npm install
npm run build
```

Build TV packages with:

```bash
npm run package:tizen
npm run package:tizen:store
npm run package:webos
```

`npm run build` emits the modern `app.bundle.js` and the ES5 `app.bundle.legacy.js`; the boot guard loads the matching bundle at runtime. Both are included in the same WGT/IPK.

`package:tizen` creates the unsigned WGT used by development and the Nuvio TV Installer. The installer signs it locally for the target TV before installation. `package:tizen:store` is a separate Seller Office build: it requires Tizen Studio/Web CLI and a configured security profile, and creates the signed Store package with the local EngineFS service included so Tizen 5+ retains torrent/P2P playback. Tizen 4 still reports P2P as unsupported at runtime. Nuvio TV is built with JavaScript, HTML, CSS, and platform TV APIs. Building requires Node.js and npm; package installation additionally requires the relevant Tizen or webOS tools.

## License

[GNU General Public License v3.0](./LICENSE)
