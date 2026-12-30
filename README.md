<p align="center">
  <img src="docs/images/banner.png" alt="CinéGones. Movie night with the gang." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-E0366F?style=flat-square&labelColor=1E1838"></a>
  <img alt="Platforms: Windows and macOS" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-FFB547?style=flat-square&labelColor=1E1838">
  <img alt="Player: mpv" src="https://img.shields.io/badge/player-mpv-FFF4E6?style=flat-square&labelColor=1E1838">
</p>

# CinéGones: open-source watch party app

**CinéGones** is a free desktop app for watching movies together online. Play your own video files or a YouTube link **in sync with friends**, see each other on **video chat**, and type in the room chat. It runs on **Windows**, with a **macOS** alpha, and plays almost any format through [mpv](https://mpv.io), including MKV and x265.

**[Download](#download)** · **[Features](#features)** · **[How to host a watch party](#how-to-host-a-watch-party)** · **[FAQ](#frequently-asked-questions)**

![CinéGones watch party: a film playing beside three friends on video chat (pets standing in) and the room chat](docs/images/call.jpg)

<p align="center"><img src="docs/images/info-lyon.png" alt="Made in the spirit of Lyon. Cine, French for cinema, plus Gones, Lyon's word for its kids, means the gang's cinema. The arch is a traboule, a hidden passageway. The letter i is Fourviere's metal tower. The Lumiere brothers filmed in Lyon in 1895. Colours: Nuit, Praline, Lanterne and Creme." width="100%"></p>

The name means "the gang's cinema": *ciné* is French for cinema, and *gones* is what Lyon calls its kids.

## Features

- **Synchronised playback:** play, pause and seek stay together, sent directly between host and friends.
- **Plays your files:** MKV, x265/HEVC, AV1, DTS, styled subtitles and YouTube links.
- **Stream from your PC:** friends without the file can watch yours, up to 5 at once. With two or more, they pass pieces on to each other, so you upload less.
- **Video and voice chat:** cameras and mics for up to 6 people, in stack, grid or speaker view.
- **Your own audio and subtitles:** everyone picks their language, and a subtitle file can be shared with the room.
- **Your own server:** plug in a free Supabase project from inside the app.

## Download

Get the **alpha** for Windows or macOS from the [releases page](https://github.com/aapatre/cinegones-watchparty/releases). It has no server inside, so the host [connects one](#connect-a-server) first. The macOS build hasn't been tried on a real Mac yet.

## How to host a watch party

1. **Start a room:** type your name and create a room.
2. **Invite friends:** click **Invite** and send what it copies.
3. **Pick a film:** choose a file or paste a link. Friends open their own copy or watch your stream.
4. **Say hello:** join the video chat.

| Start screen | Waiting for a film |
|---|---|
| ![CinéGones start screen: create or join a watch party room](docs/images/start.png) | ![A new watch party room waiting for a film](docs/images/room.png) |

![Video chat in speaker view beside the synced film](docs/images/speaker.jpg)

## Connect a server

Only the host sets anything up. Friends just paste the invite.

1. Create a free [Supabase](https://supabase.com) project. No database tables are needed.
2. In CinéGones, choose **Use my own server** and paste the project URL and **publishable** key.
3. Click **Test and save**. Never use the secret key: the app refuses it.

## How it works

<p align="center"><img src="docs/images/info-how.png" alt="Sync, the film stream, cameras and mics travel directly between host and friends over WebRTC. Supabase helps them find each other, carries chat and is the fallback for sync." width="100%"></p>

Sync, the film stream, cameras and mics travel directly between host and friends over **WebRTC**. **Supabase Realtime** helps them find each other, carries chat and is the fallback for sync. The app is built with **Electron** and **mpv**.

## Run it from source

On Windows, with [Node.js](https://nodejs.org) installed:

```powershell
git clone https://github.com/aapatre/cinegones-watchparty.git
cd cinegones-watchparty
npm install
npm start
```

The app then offers to download **mpv**, **yt-dlp** and **Deno** from their official releases.

**Installer for friends:** put your URL and publishable key in `config.json` (copy `config.example.json`), run `npm run dist`, and **share it privately**. Set `$env:WP_GENERIC_BUILD=1` first to leave your server out.

See the [detailed guide](docs/DEVELOPMENT.md). Run tests with `npm test`. Issues and pull requests are welcome.

## Good to know

- **Wear headphones**, or friends hear the film twice in video chat.
- **Invite people you trust.** Anyone with the code or invite can join, and an invite also lets them use your server.
- **Streaming uses the host's upload.**
- **Strict networks** may need a relay (TURN) server for video chat and streaming.

## Frequently asked questions

### Is CinéGones free?
Yes, and it's open source. The free Supabase plan is plenty for a group of friends.

### Do my friends need an account?
No. Only someone hosting on their own server needs a free Supabase account.

### Can we watch together if only I have the movie?
Yes, friends can watch your stream. If they have their own copy, it saves your upload.

### Is my video uploaded anywhere?
It goes to your friends' computers, or through your relay server if you set one up and a direct connection fails.

### Why does it say "No host in this room"?
Check the code. If the host uses their own server, restart the app and paste their whole invite.

### What can other people in the room see?
Your name, messages, camera and mic. Direct connections can also reveal your IP address.

### Does it work on macOS or Linux?
There is a macOS alpha that hasn't been tried on a real Mac yet. There's no Linux build.

### Why does Windows say "unknown publisher"?
The installer isn't code-signed yet.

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
