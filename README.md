<p align="center">
  <img src="docs/images/banner.png" alt="CinéGones. Movie night with the gang." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-E0366F?style=flat-square&labelColor=1E1838"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-FFB547?style=flat-square&labelColor=1E1838">
  <img alt="Player: mpv" src="https://img.shields.io/badge/player-mpv-FFF4E6?style=flat-square&labelColor=1E1838">
</p>

**CinéGones** is a desktop watch party for you and your friends. Play a film from your own PC or a link, stay in sync, chat and see each other, all in one window. *Gones* is what people from Lyon call their kids, and by extension each other.

![A film playing next to the room sidebar with chat](docs/images/watching.png)

## What it does

| | |
|---|---|
| 🎬 **Plays anything** | MKV, x265/HEVC, AV1, DTS, styled subtitles and YouTube links, powered by [mpv](https://mpv.io) |
| ⏱️ **Stays in sync** | Play, pause and seek travel directly between the host and each friend |
| 📡 **Streams from your PC** | A friend without the file watches yours, untouched, with every audio and subtitle track |
| 🎧 **Your own tracks** | Everyone picks their own audio language and subtitles |
| 💬 **Subtitles for the room** | Add a subtitle file and share it with everyone |
| 📹 **Video chat** | Cameras and mics for up to 6 people, peer to peer |

## Movie night in three steps

**1. Start.** Type your name, then create a room or enter a friend's code.

![The start screen](docs/images/start.png)

**2. Invite.** Send the 5-character room code to your friends.

**3. Pick a film.** Choose a file or paste a link. Friends with their own copy open it; the others click *Watch the host's stream*.

![A new room waiting for a film](docs/images/room.png)

<sub>Screenshots are from the app. The film is an original sample picture, placed where the player window sits.</sub>

## Run it yourself

There is no public installer yet, so build it from source. You need Windows, [Node.js](https://nodejs.org) and a free [Supabase](https://supabase.com) project (no database tables needed).

```powershell
git clone https://github.com/aapatre/watchparty.git
cd watchparty
npm install
copy config.example.json config.json   # add your Project URL and publishable key
npm start
```

On first start the app offers to download **mpv**, **yt-dlp** and **Deno** from their official releases.

To make an installer for your friends, run `npm run dist`. It contains your Supabase settings, so **share it privately** and never attach it to a public release. It isn't code-signed yet, so Windows shows an "unknown publisher" warning.

## Good to know

- **Use headphones** during video chat, or friends hear the film twice.
- **Anyone with the room code can join.** Share it only with people you trust.
- **Streaming uses the host's upload speed**, with up to 5 friends at once.
- **Strict networks** may need a relay (TURN) server for video chat and streaming.

## How it works

```text
host  <──  WebRTC: sync, film stream, cameras  ──>  friends
  │                                                    │
  └──────────  Supabase: finding each other, chat  ────┘
```

Electron for the window, mpv for playback, WebRTC between friends and Supabase Realtime to bring everyone into the same room. More in the [detailed guide](docs/DEVELOPMENT.md).

## Contributing

Issues and pull requests are welcome. Run the tests with `npm test`.

## License

Copyright © 2026 aapatre. CinéGones is free software under the [GNU General Public License v3.0 or later](LICENSE), with no warranty.

The bundled [Barlow](src/renderer/fonts/OFL.txt) font is under the SIL Open Font License. mpv, yt-dlp and Deno are separate projects with their own licenses, downloaded on your request.