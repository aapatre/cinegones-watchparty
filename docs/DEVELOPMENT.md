# CinéGones: detailed guide

Setup, installer, features, internals and security notes. For the short version see the [README](../README.md).

## Setup

1. Install [Node.js](https://nodejs.org). **mpv, yt-dlp and Deno are installed by the app itself** the first time it runs (Windows): it asks first, see *Helper programs* below. You can still use your own: mpv from `mpvPath` in `config.json`, PATH or the usual install folders; yt-dlp and Deno from PATH.
2. `npm install`
3. Optional: copy `config.example.json` to `config.json` and fill in your Supabase **Project URL** and **publishable** key, or enter them in the app (*Use my own server*). Never use the secret / `service_role` key. `config.json` is git-ignored.
4. `npm start`

No database tables are needed: rooms are Realtime Broadcast/Presence channels named by room code.

## macOS (experimental, never run on a Mac yet)

The video plays in mpv's own window. Helpers come from [Homebrew](https://brew.sh): `brew install mpv yt-dlp deno`.

The `macos` workflow on GitHub builds `.dmg` files for Apple Silicon (`arm64`) and Intel (`x64`) Macs, with no server inside: hosts add their own, friends join by invite. The app is only ad-hoc signed, so macOS blocks it the first time: allow it under *System Settings → Privacy & Security → Open Anyway*. See [TESTING.md](TESTING.md).

## Using your own server

No rebuild is needed to use another Supabase project. On the start screen, choose **Use my own server**, paste the Project URL and the **publishable** key, and click **Test and save** (secret keys are refused). It is stored in `server.json` in the app's data folder and overrides the built-in one; *Use the built-in server* removes it.

**Invite** then copies a message containing `CG1:<room>:<project ref>:<publishable key>`. Friends paste the whole message into *Room code or invite*. The server in an invite is used for that room only and is not saved. Only `*.supabase.co` projects work. Anyone who receives the invite can use your project, so send it only to people you trust.

## Installer for friends (Windows)

```powershell
npm run dist
```

builds `dist\CineGones-<version>-Setup.exe`. Send that one file to your friends: they double-click it, CinéGones installs for them (no admin rights needed, no Node, no Git, no setup) and starts. On first launch it offers to download mpv, yt-dlp and Deno (see below).

- **Your Supabase settings are baked in.** The build reads your local `config.json`, checks it, and packs **only** the project URL, the publishable key and any relay servers into the installer (`build/baked-config.json`, git-ignored). Nothing secret goes into the repository, and your own `mpvPath` stays on your PC. The build **refuses a secret / service_role key**, and the app refuses to start with one.
- The publishable key is built to be public (it is what any app ships), but anyone who gets the installer can read it, so only send the installer to people you trust, and don't upload it to a public page unless you accept that. Its power is limited to what your Supabase project allows; you can rotate the key in Supabase any time and rebuild. Relay (TURN) credentials, if you added any, are inside the installer too.
- Friends can override a single setting (for example add a relay server) with a `config.json` in `%APPDATA%\watchparty`.
- **Windows warns "unknown publisher"** because the installer isn't code-signed (a certificate costs money). Click *More info*, then *Run anyway*. Friends update by installing a newer `CineGones-<version>-Setup.exe` over the old one; bump `version` in `package.json` first.
- **Antivirus and firewalls:** unsigned installers are a common false positive. Some antivirus programs (Bitdefender did this on the build PC) block or delete a freshly built unsigned `.exe`, or refuse the new program's first internet connection. If the build fails with "Can't open output file", or a file in `dist` disappears, add the project folder to the antivirus exclusions (or restore the file from quarantine). If a friend's copy says "Connection problem", it's almost always a firewall/antivirus prompt that has to be allowed: *CinéGones* needs internet access (Supabase, plus direct connections for video chat and streaming).
- **Code signing** is the real fix for antivirus false positives and the "unknown publisher" warning. The build already signs automatically when a certificate is available; set these before `npm run dist` and nothing else changes:

  ```powershell
  $env:CSC_LINK = "C:\path\to\certificate.pfx"      # or a base64 string
  $env:CSC_KEY_PASSWORD = "the certificate password"
  npm run dist
  ```

  Where to get one: **SignPath Foundation** gives free certificates to open-source projects (this repo is public, so it may qualify; their CI-based flow is different from the two lines above), **Azure Trusted Signing** is the cheapest paid route (about $10 a month, needs a verified identity), and a classic OV/EV certificate from a certificate authority also works. Keep the certificate and its password out of the repository. A brand-new certificate still has to build reputation with SmartScreen; EV certificates skip that wait.
- **Free signing through SignPath Foundation (planned).** `.github/workflows/release.yml` builds the installer on GitHub's runners and submits it to SignPath. It does nothing until these are done:
  1. Apply at signpath.org (Foundation, for open source). As I understand their rules, the project needs an OSI-approved license (this project is GPL-3.0), a public repo, a code-signing policy page, and two-factor sign-in for everyone with access. Check their current requirements before applying.
  2. After approval, add the repository variable `SIGNPATH_ORGANIZATION_ID` and the secret `SIGNPATH_API_TOKEN`, and match the project and policy names in the workflow (`cinegones`, `release-signing`).
  3. The signed public build has **no Supabase project inside it** (`WP_GENERIC_BUILD=1`), and each person sets up their own server in the app, or joins with an invite.
  Friends' private installer, with your project baked in, stays a local `npm run dist` and can't be signed this way.
- **If an antivirus quarantines `koffi`** (the small library that attaches mpv's window inside the app), the app still works: the video just opens in its own window and a note in the chat says why. Restoring the file and excluding CinéGones's folder brings the attached window back.
- `npm run dist:dir` builds the unpacked app only (faster, for testing, in `dist\win-unpacked`).

## Using it

- **Host:** enter a name, click *Create room*, share the 5-character code, then open a file or paste a URL.
- **Guests:** enter a name and the code (or paste the host's invite), click *Join*. If the host opened a local file, open **your own copy of the same file**; the app warns if size or duration differ. URLs load automatically.
- Pause, seek and speed changes on the host's mpv window are mirrored to everyone. Guests are also checked every 2 s: small drift is fixed by nudging playback speed +/-5%, drift over 2 s by seeking.
- **Shared control:** by default **everyone** can pause, resume, seek and change the speed with mpv's own controls and keys; the whole room follows, and the chat shows who did what ("Bea paused the video"). The host can switch this off with the *Let everyone control playback* checkbox, after which only the host's player steers the room and guests are put back in sync. Volume, subtitles and audio tracks always stay personal.
- **Video quality** (YouTube and other web links): everyone picks their own in Settings (the gear icon), from 360p up to 2160p or *Best available*; the default is **1080p**. If the exact height isn't offered, the next lower one is used. It's personal: your choice is remembered on your PC and never changes anyone else's picture. Changing it mid-video reloads your own player at the same spot (the sidebar shows what you're actually playing). If the *host* changes quality, the room pauses at that spot until they press play. Up to 1080p the app asks for H.264 (decodes on any GPU); above that it prefers VP9 over AV1, which is slow to decode on many PCs.
- **Direct sync:** play, pause, seek and video changes go straight between the host and each friend (WebRTC). Supabase carries the setup, presence and chat, and takes over the sync if a direct connection cannot be made. Hover *Connected* to see which way it is going.
- **Changing the video:** as soon as the host picks another one, everyone sees *The host is changing the video* in the sidebar and on the video, until it is playing.
- **Sync now** (guests; the button appears only when you have stayed out of step): jump to exactly where the host is, right away, instead of waiting for the next update. It also un-pauses you if you paused locally, and re-sends the host's link if you missed it.

## Subtitles

- Subtitles **inside** the video file (typical for MKV) always work: mpv lists every embedded track, and each person picks their own with mpv's controls or the `j` key (audio tracks: `#`). With *Watch the host's stream* they come along too, because the file is sent untouched.
- Subtitles in a **separate file** (`.srt`, `.ass`, `.ssa`, `.vtt`, `.sub`, `.sup`): once a video is open, choose **Add a subtitle file…** in the sidebar's *Subtitles* menu (the *Audio* menu next to it switches language tracks). It's added to your player and switched on.
- **Share mine with the room** (in Settings, the gear icon; on by default) also sends a copy (files up to 150 KB, which covers normal subtitles) to everyone, who gets it as an extra track, switched on. Friends can untick **Load subtitles friends share** to ignore them. If a friend's video isn't open yet, it loads as soon as it is. The host keeps the latest shared subtitles and sends them to friends who join later. Larger files load for you only.
- Subtitle choice and timing stay personal; only the file itself is shared. Sharing uses a single small message, so it costs nothing in Supabase limits.

## Streaming a file from the host

If the host opens a file that friends don't have, they can **watch it straight from the host's PC**: a *Watch the host's stream* button appears in the middle of their window (the host's *Let friends stream this file from me* checkbox is on by default; untick it to stop).

- The file travels **directly from the host's PC to each friend's PC** (WebRTC), **untouched**: friends see exactly the quality of the file. Nothing goes through Supabase, which only carries the small setup messages, so its bandwidth limits don't matter.
- Friends play it in mpv like any local file, so seeking, subtitles, audio tracks and every codec work. mpv reads ahead into a big cache (up to ~400 MB) to ride out slow moments; the sidebar shows the current speed and how many seconds are buffered ahead.
- **The limit is the host's upload speed**, because every streaming friend gets their own copy. As a rule of thumb the host needs about the file's bitrate times the number of friends (a 10 GB two-hour movie is about 12 Mbit/s per friend). Up to 5 friends can stream at once. Friends with their own copy of the file never need this.
- If the connection drops it reconnects by itself and playback continues. If the host picks another file, switches streaming off, or leaves, friends are told.
- Safety: friends can only ever read the one file the host picked, and only while streaming is on. On a friend's PC the video is served on `127.0.0.1` behind a random address, reachable from that PC only.

## Video chat

Click **Join video chat** in the sidebar. Your camera and microphone start **only then**, and everyone who has joined sees and hears each other in small tiles. Mute, turn the camera off, switch devices, or leave any time; the speaking person's tile gets a green outline.

- **Use headphones.** The movie plays in mpv, which the microphone can't cancel out, so without headphones friends hear the movie twice.
- Cameras and microphones go **directly between everyone's PCs** (WebRTC); only the small setup messages use the room channel. Nothing goes through Supabase, so its limits don't matter here.
- Everyone connects to everyone, so each person uploads one copy of their camera per friend. The picture quality adapts to the group size, and rooms are limited to **6 people** in the video chat (the room itself can be larger).
- Hover a tile to see whether that friend is connected **direct** or through a **relay**.
- **Friends who can't connect:** about 1 in 10 home networks need a relay server (TURN). Add one to `config.json` (this file is never uploaded to GitHub), for example from a free plan at metered.ca or Cloudflare Realtime:

  ```json
  "iceServers": [
    { "urls": ["turn:YOUR-TURN-HOST:443?transport=tcp"], "username": "...", "credential": "..." }
  ]
  ```

  Only `stun:`, `turn:` and `turns:` addresses are accepted. Never put these credentials in a file that is committed.
- Only CinéGones's own page can use the camera and microphone; every other permission request is refused.

### Layouts and the sidebar

- The **Layout** button (during a video chat) cycles through **Stack / Speaker / Grid**. *Stack* puts faces one above the other (the default, like a Zoom call), *Speaker* shows whoever talks last as the big picture with the others small underneath, *Grid* uses two columns. Your pick is saved on your PC and never changes what friends see.
- **Resize the sidebar** by dragging its left edge (double-click the edge to reset). The movie area follows. The width is limited so the video always keeps room.
- **Hide the sidebar** with the arrow button or **Ctrl+B**; a thin strip stays so you can bring it back, and the movie gets the whole window.
- Tiles show names, with *(host)* and *(you)*. Before a video is open, the file and link picker sits in the middle of the window; afterwards it is behind *Change video*. Everything else is behind the gear icon.

## Possible future plans

- **Download first** for streaming guests on slow connections: copy the file to their PC while it's still streamed, then switch to the local copy.
- **Faces over the movie:** a floating overlay (separate always-on-top window above mpv) and a pop-out video chat window.
- **Multi-monitor support:** video on one screen, chat and faces on another.
- **Code signing** for the installer (removes the "unknown publisher" warning) and **automatic updates**.
- **Relay server (TURN)** shipped by default for friends behind strict networks.

## Updates

At each start, and from *Settings → Updates*, CinéGones asks GitHub for the number of the latest release. If it is newer, a banner says so. Nothing is downloaded or installed by itself.

To announce a new version: raise `version` in `package.json`, send friends the new installer, then publish a GitHub release tagged `v` plus that number (for example `v0.1.9`). **Do not attach an installer to the release**: it has your Supabase settings inside.

## Helper programs (mpv, yt-dlp, Deno)

Everyone sets up their own PC. When something is missing, a **Set up CinéGones** screen covers the window at every start and lists what is needed with real sizes and versions; *Create* and *Join* stay locked until it is installed, and **nothing is downloaded until you click *Download and install***. If a download fails but the player (mpv) is already there, you can continue without web links for that run. *Settings (gear icon) → Helper tools* opens the card any time.

- **mpv** plays the videos. **yt-dlp** opens YouTube and other web links. **Deno** is the JavaScript runtime yt-dlp needs to read YouTube. Only mpv is needed for local files.
- Files go to `%LOCALAPPDATA%\WatchParty\tools`: no administrator rights, nothing added to your system PATH. Your own installs are used when found (an mpv path in `config.json` wins, then CinéGones's copy, then PATH and the usual folders).
- Downloads come **only from the projects' official GitHub releases** (mpv: the Windows builds mpv.io links to, `shinchiro/mpv-winbuild-cmake`; `yt-dlp/yt-dlp`; `denoland/deno`). Any other host, or a redirect away from GitHub, is refused. Every file is checked against the SHA-256 GitHub publishes for it before it is used, and a failed or tampered download never replaces a working install. After installing, each program is started once to prove it works.
- CinéGones's own yt-dlp updates itself at most once a day (YouTube breaks old versions); *Settings → Helper tools → Update* also updates mpv and Deno. A yt-dlp you installed yourself is never touched.
- Windows only for now. On other systems the card explains what to install with your package manager.
- Tests/CI: set `WATCHPARTY_TOOLS_DIR` to use another folder, and `WATCHPARTY_MANAGED_ONLY=1` to ignore tools installed elsewhere (simulates a fresh PC).

## How it works

```
+--------------------------- app window -----------------------------+
| mpv's own window, glued here        |  sidebar (Electron web UI)    |
| (its built-in controls)             |  room, people, chat, cameras  |
+-------------------------------------+-------------------------------+
        ^ JSON IPC pipe                          |
        +------------ main process -------------+--- Supabase Realtime channel "watchparty:<code>"
```

mpv keeps its normal window, so you get its own on-screen controls (move the mouse over the video), keyboard shortcuts, right-click menu and double-click fullscreen. On Windows the app makes that window borderless, *owned* by the app window (always above it, minimizes with it, no taskbar button) and moves/resizes it over the video area whenever the app window moves (`src/main/videohost.js`, `layoutVideo()` in `src/main/main.js`). `SIDEBAR_W` there must match `--side-w` in `src/renderer/style.css`. Chromium never paints under mpv, so there is no flicker.

Why not embed mpv with `--wid`: tested on Windows, an embedded mpv is input-transparent, so its controls, mouse and keyboard never work (mpv reports the mouse at 0,0), and Electron's own windows cannot host another process's child window at all (the area stays blank). `videohost.js` uses `koffi` (FFI to `user32.dll`, prebuilt, no compiler needed) for the window glue.

Windows only; other systems fall back to mpv's normal separate window.

- Host: play, pause, seek and speed changes made with mpv's controls are shared with the room.
- Guests: the host wins. Your own pause or seek is corrected on the next 2 s heartbeat. Volume, subtitles and audio track stay yours.
- Closing mpv (`q`) closes the video; loading another file starts it again.
## Security notes

- Only `http(s)` URLs and existing absolute file paths are passed to mpv.
- Anyone with the room code can join, and the host's URL is opened automatically on guests' mpv. Share codes only with people you trust.

## Tests

`npm test` (sync logic and the mpv controller against a fake mpv).
