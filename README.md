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

Nuvio TV supports **Samsung Tizen TVs from 2017 onward (Tizen 3+)**, **LG webOS TVs from 2016 onward (webOS 3+)**, **Vega OS 2.0** and **Hisense VIDAA TVs** through the guided Nuvio TV Installer flow.
The startup compatibility baseline is Samsung Tizen 3.0 / Chromium 47 and LG webOS 3.0 / Chromium 38 when the platform reports those versions.

The package ships two application bundles built from the same source: the current bundle for Chromium 56 and newer, and an ES5 bundle for older engines. The boot guard selects the correct one before the app starts, so the package, app id, data and UI are the same on every supported TV. Only the JavaScript engine target changes.

Platform capabilities are intentionally version-dependent:

- **Hisense VIDAA** — the app and its local service run on the TV's own Node runtime from `/APPS/nuvio-app/`; the local companion provides torrent/P2P through the bundled engine, Usenet, plugins, embedded subtitle extraction and the loopback media relay. Installation uses the TV Browser page served by Nuvio TV Installer; after that the TV needs no computer, phone, root, DNS or router change. The stock launcher still requires an active network link, and the internal VIDAA interfaces used for installation may change with a firmware update.
- **Amazon Fire TV Stick with Vega OS 2.0** — Fire TV Stick 4K Select (2025), Fire TV Stick HD (2nd Gen, 2026) and Fire TV Stick 4K (3rd Gen, 2026). Check **Settings → My Fire TV → About** and [Amazon's device list](https://developer.amazon.com/docs/vega/2.0/vega-release-notes). For Fire OS devices, including earlier Android-based Sticks, use [Nuvio for Android TV](https://github.com/NuvioMedia/NuvioTV).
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

- [Nuvio TV VIDAA package](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for Nuvio TV Installer (`NuvioTV-VIDAA-<version>.zip`)
- [Samsung Tizen WGT](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for manual installation
- [LG webOS Homebrew repository](https://raw.githubusercontent.com/NuvioMedia/NuvioTVWebOS/main/webosbrew/apps.json)
- [LG webOS IPK](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for manual installation: `NuvioTV-webOS-<version>.ipk` for 4K/8K TVs, `NuvioTV-webOS-FullHD-<version>.ipk` for Full HD and HD TVs, where the other one fills only part of the screen

Nuvio TV is not in the TV app stores. Install it from a computer or phone on the same network as the TV; on VIDAA the Installer opens one guided page in TV Browser to transfer the package.

### Samsung Tizen

1. On the TV, open **Apps** and press `12345` on the remote.
2. Turn on **Developer Mode** and enter the IP address of your computer or phone as **Host PC IP**.
3. Restart the TV.
4. Open Nuvio TV Installer, choose the Samsung TV, enter its IP address or find it with the magnifier, then press **Install / Update**.

### LG webOS

1. On the TV, install the **Developer Mode** app from the LG store and sign in with an LG developer account.
2. Turn on **Developer Mode** and **Key Server**, and note the passphrase.
3. Open Nuvio TV Installer, choose **LG TV**, enter the TV's IP address and the passphrase, then press **Install / Update**.

### Hisense VIDAA

1. Open Nuvio TV Installer 2.3.0 or later on Windows, macOS, Linux, Android, iPhone or iPad on the same trusted home network as the TV.
2. Choose **VIDAA**, pick this device's network address and a GitHub release (or a local `NuvioTV-VIDAA-<version>.zip`), then press **Install Nuvio TV**.
3. Open the displayed address in the TV's built-in browser and press the single **Install Nuvio TV** button. The Installer shows live progress while the TV verifies the package, writes `/APPS/nuvio-app/`, registers the local service and adds the **Nuvio** tile.
4. Restart the TV (power button → Restart, or unplug briefly) and open the **Nuvio** tile on the home screen. No root, DNS or router change is needed, and the computer or phone is only used for this one-time step. Updates and removal use the same Installer page; a TV restart applies them.

The internal VIDAA service and launcher interfaces are undocumented and can change with a firmware update. The flow is tested locally and in the Android emulator/iOS simulator; physical-TV reports are tracked in issue #790.

The [Installer guide](https://github.com/NuvioMedia/NuvioTVSmart-Installer#use-it) covers errors, certificates and updates.

### Amazon Fire TV Stick · Vega OS

1. Update to Vega OS 2.0. On the same trusted network, open Nuvio TV Installer 2.2.0 or later on Windows, macOS, Linux, Android, iPhone or iPad. Select **Vega OS** and choose a GitHub version or a local ARMv7 `.vpkg`. The IP address is optional.
2. Choose **Install**. If the Stick is ready, the installation starts at once. If Developer Mode is off, a guided setup turns it on during the installation, without the Vega SDK: sign in with a free [Amazon developer account](https://developer.amazon.com/dashboard), type the code shown by the TV and set Connection Mode to TCP/IP. The Installer finds the Stick, installs Nuvio TV and opens it. **Logs** exports the last 128 KiB of available Nuvio logs. Review the file before sharing it.
3. For updates, install the newer package over the existing app. Uninstalling first can erase local data. Disable network debugging after use. Never forward port 5555 to the internet.

The app checks for newer stable GitHub releases at startup and in **Settings → About**. It prompts only when the matching ARMv7 package is available. Sideloaded builds use the Installer for installation and for native package updates; web-interface updates install on the TV itself as described below. An external scheduler can run the [Installer CLI](https://github.com/NuvioMedia/NuvioTVSmart-Installer) while VDA is reachable. See [Vega build and test notes](vega/README.md) for limitations and [Vega update notes](docs/vega-updates.md) for the update design and sources.

### Tizen, webOS and Vega self-updates

Samsung Tizen, LG webOS and Vega OS builds include the in-app self-update flow. The app checks GitHub Releases in the background and shows a banner when a newer version is available. `Settings > About` exposes the shared controls: **Automatic update banner** (on by default), **Install updates automatically** (off by default, so updates stay manual unless enabled), **Notify after automatic updates** (shown when automatic installs are on) and **Check for updates**. With automatic installs off, the banner offers manual **Download** and **Install** actions with the release size and notes. Vega uses the same flow for the web interface; its native package still uses Nuvio TV Installer (see below).

> **First manual update required:** builds up to 1.6.1 do not include the complete self-update flow, and Vega OS support starts with **Smart 1.7.0** and **Installer 2.1.0**. Universal Vega zoom and adaptive audio AutoSync arrive with **Smart 1.8.0** and **Installer 2.1.1**. LG TVs that are not 4K get their own package with **Smart 1.8.1** and **Installer 2.1.2**. Guided Developer Mode setup for Vega OS arrives with **Installer 2.2.0**. Install a build with the updater **once manually** with Nuvio TV Installer or the release package for your TV. After that, compatible interface updates install directly on the TV. Use the Installer for native package changes and downgrades.

### Vega updates

For the first installation, select **Vega OS** in Installer 2.2.0 or later. Choose the GitHub release or its ARMv7 `.vpkg`; the Installer guides you if Developer Mode is off. Leave the UI ZIP to the app. Installing a lower native version than the previous package or active interface pauses automatic updates. To resume, enable **Install updates automatically** in **Settings → About**.

On Vega OS 2.0 the native shell (`.vpkg`) cannot replace itself. Each release publishes the ARMv7 package together with a shell-matched web-interface archive (`NuvioTV-Vega-UI-<version>-<shell>.zip`) containing the app bundle, player chunk, CSS and translations. The in-app updater verifies the archive SHA-256 against the GitHub release digest, checks its manifest against the installed shell, stores it in IndexedDB and activates it on the next launch. A failed launch rolls back to the previous web interface or to the package's bundled UI. Updates that change native code, packaged assets or the loader get a new shell hash and are not offered as web updates: download and install those with Nuvio TV Installer (or from Amazon Appstore where available).

### Tizen updates

On Samsung Tizen, the updater reads the release WGT and its `update.json` manifest, downloads only changed files with SHA-256 verification into the app's `wgt-private` update directory, and applies the staged update automatically on the next app start. It pauses while video is playing, resumes interrupted downloads, verifies the packaged services, and falls back to the installed package if an update cannot be applied. The ordinary flow uses the shell 2 updater; TVs on an older build or without shell 2 need the one manual update to 1.6.2 described above. When installing an older version, turn off **Install updates automatically** first; the installer asks for confirmation and the new loader turns automatic installs off on the first start after a downgrade.

### webOS updates

On LG webOS 5+, the app checks GitHub Releases and updates itself without Homebrew Channel or any other third-party app. The packaged companion service downloads the release IPK into the developer staging area, verifies its SHA-256 against the GitHub release digest, and installs it through LG's own `com.webos.appInstallService/dev/install` service via `luna-send-pub`. The app closes during the install and the detached updater reopens it when the new version is ready. Full HD and HD TVs get the release's Full HD package. Automatic installs wait until the app is idle, and the next launch shows the release notes when **Notify after automatic updates** is enabled. A Developer Mode or rooted setup is still required to install the app in the first place. Builds up to 1.6.1 do not contain the direct updater, so the one-time manual update to 1.6.2 is required; after that, later releases update directly on the TV.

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

Before a pull request, run what CI runs:

```bash
npm ci --prefix vega --ignore-scripts
npm run lint
npm test
```

Build TV packages with:

```bash
npm run package:tizen
npm run package:tizen:store
npm run package:webos
npm run package:vidaa:zip
# Vega SDK 2.0 on PATH
npm ci --prefix vega
npm run package:vega
```

`npm run build` emits the modern `app.bundle.js` and the ES5 `app.bundle.legacy.js`; the boot guard loads the matching bundle at runtime. Both are included in the same WGT/IPK.

`package:vidaa:zip` creates the `NuvioTV-VIDAA-<version>.zip` asset used by Nuvio TV Installer. `package:tizen` creates the unsigned WGT used by development and the Nuvio TV Installer. The installer signs it locally for the target TV before installation. `package:tizen:store` is a separate Seller Office build: it requires Tizen Studio/Web CLI and a configured security profile, and creates the signed Store package with the local EngineFS service included so Tizen 5+ retains torrent/P2P playback. Tizen 4 still reports P2P as unsupported at runtime. Nuvio TV is built with JavaScript, HTML, CSS, and platform TV APIs. Building requires Node.js and npm; package installation additionally requires the relevant Tizen or webOS tools.

## License

[GNU General Public License v3.0](./LICENSE)
