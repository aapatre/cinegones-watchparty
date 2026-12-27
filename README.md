<p align="center">
  <img src="docs/images/banner.png" alt="CinéGones. Movie night with the gang." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-E0366F?style=flat-square&labelColor=1E1838"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-FFB547?style=flat-square&labelColor=1E1838">
  <img alt="Player: mpv" src="https://img.shields.io/badge/player-mpv-FFF4E6?style=flat-square&labelColor=1E1838">
</p>

**CinéGones** is a desktop watch party for you and your friends: one film, in sync, with faces and chat beside it.

![A film playing beside three friends on video chat (pets standing in) and the room chat](docs/images/call.jpg)

<p align="center"><img src="docs/images/info-lyon.png" alt="Made in the spirit of Lyon. Cine, French for cinema, plus Gones, Lyon's word for its kids, means the gang's cinema. The arch is a traboule, a hidden passageway. The letter i is Fourviere's metal tower. The Lumiere brothers filmed in Lyon in 1895. Colours: Nuit, Praline, Lanterne and Creme." width="100%"></p>

## What it does

<p align="center"><img src="docs/images/info-features.png" alt="Plays any format through mpv, stays in sync, streams from the host's PC, lets everyone pick audio and subtitles, shares subtitle files, has video chat for up to 6, and can use your own server." width="100%"></p>

## Movie night

<p align="center"><img src="docs/images/info-night.png" alt="Start a room, send the invite, pick a film, then join the video chat." width="100%"></p>

| Start | Waiting for a film |
|---|---|
| ![The start screen](docs/images/start.png) | ![A new room waiting for a film](docs/images/room.png) |

![Speaker layout, with one friend shown large](docs/images/speaker.jpg)

## Download

Get the **alpha** for Windows or macOS from the [releases page](https://github.com/aapatre/cinegones-watchparty/releases). It has no server inside, so the host [connects one](#connect-a-server) first. The macOS build hasn't been tried on a real Mac yet.

## Run it yourself

To run from source on Windows, you need [Node.js](https://nodejs.org):

```powershell
git clone https://github.com/aapatre/cinegones-watchparty.git
cd cinegones-watchparty
npm install
npm start
```

The app then offers to download **mpv**, **yt-dlp** and **Deno** from their official releases.

## Connect a server

<p align="center"><img src="docs/images/info-server.png" alt="Only the host creates a free Supabase project, pastes its URL and publishable key into Use my own server, and tests and saves. Friends just paste the invite." width="100%"></p>

**Installer for friends:** put your URL and publishable key in `config.json` (copy `config.example.json`), run `npm run dist`, and **share it privately**. Set `$env:WP_GENERIC_BUILD=1` first to leave your server out.

## How it works

<p align="center"><img src="docs/images/info-how.png" alt="Sync, the film stream, cameras and mics travel directly between host and friends over WebRTC. Supabase helps them find each other, carries chat and is the fallback for sync." width="100%"></p>

Built with Electron, mpv, WebRTC and Supabase Realtime. [Detailed guide](docs/DEVELOPMENT.md) · Run tests with `npm test` · Issues and pull requests welcome.

## Good to know

<p align="center"><img src="docs/images/info-know.png" alt="Wear headphones. Invite only people you trust. Streaming uses the host's upload, for up to 5 friends. Strict networks may need a relay server." width="100%"></p>

## FAQ

<p align="center"><img src="docs/images/info-faq.png" alt="Free and open source. Friends need no account or copy of the film. Films go only to friends, or through your relay. No host in this room: paste the whole invite. Others see your name, messages, camera, mic and possibly IP address. Windows only for now. Unknown publisher: not code-signed yet." width="100%"></p>

## License

Copyright © 2026 [Antariksh Patre](https://antariksh.me) · [LinkedIn](https://linkedin.com/in/aapatre) · [GitHub](https://github.com/aapatre)

CinéGones is free software under the [GNU General Public License v3.0 or later](LICENSE), with no warranty.

The bundled [Barlow](src/renderer/fonts/OFL.txt) font is under the SIL Open Font License. mpv, yt-dlp and Deno are separate projects with their own licenses, downloaded on your request.

## Screenshot credits

The screenshots show the real app with a still placed where the player window sits, and pets standing in for friends' cameras. Images from Pexels, under the [Pexels License](https://www.pexels.com/license/):

- Film: [Basilica Notre-Dame de Fourvière](https://www.pexels.com/video/scenic-view-of-basilica-notre-dame-de-fourviere-39398455/) by Hamza Yaich
- Cat: [brown tabby](https://www.pexels.com/photo/selective-focus-photography-of-brown-tabby-cat-290260/) by Pixabay
- Poodle: [poodle with brown eyes](https://www.pexels.com/photo/poodle-with-brown-eyes-and-fluffy-coat-6947364/) by Skyler Ewing
- Collie: [border collie](https://www.pexels.com/photo/black-and-white-border-collie-3523317/) by Alotrobo

These images are not covered by the project's GPL license.
