<p align="center">
  <img src="docs/images/banner.png" alt="CinéGones. Movie night with the gang." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-E0366F?style=flat-square&labelColor=1E1838"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-FFB547?style=flat-square&labelColor=1E1838">
  <img alt="Player: mpv" src="https://img.shields.io/badge/player-mpv-FFF4E6?style=flat-square&labelColor=1E1838">
</p>

**CinéGones** is a desktop watch party for you and your friends. Play a film from your own PC or a link, stay in sync, chat and see each other, all in one window. *Gones* is what people from Lyon call their kids, and by extension each other.

![A film playing beside three friends on video chat (pets standing in) and the room chat](docs/images/call.jpg)

## What it does

| | |
|---|---|
| 🎬 **Plays anything** | MKV, x265/HEVC, AV1, DTS, styled subtitles and YouTube links, powered by [mpv](https://mpv.io) |
| ⏱️ **Stays in sync** | Play, pause and seek travel directly between the host and each friend |
| 📡 **Streams from your PC** | A friend without the file watches yours, untouched, with every audio and subtitle track |
| 🎧 **Your own tracks** | Everyone picks their own audio language and subtitles |
| 💬 **Subtitles for the room** | Add a subtitle file and share it with everyone |
| 📹 **Video chat** | Cameras and mics for up to 6 people, peer to peer |

## Movie night, step by step

**1. Start.** Type your name, then create a room or enter a friend's code.

![The start screen](docs/images/start.png)

**2. Invite.** Send the 5-character room code to your friends.

**3. Pick a film.** Choose a file or paste a link. Friends with their own copy open it; the others click *Watch the host's stream*.

![A new room waiting for a film](docs/images/room.png)

**4. See each other.** Join the video chat; faces sit beside the film, in a stack, a grid or with the speaker shown large.

![Speaker layout, with one friend shown large](docs/images/speaker.jpg)

## Run it yourself

There is no public installer yet, so build it from source. You need Windows, [Node.js](https://nodejs.org) and a free [Supabase](https://supabase.com) project (no database tables needed).

```powershell
git clone https://github.com/aapatre/cinegones-watchparty.git
cd cinegones-watchparty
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

## FAQ

<details>
<summary><b>Why "CinéGones"?</b></summary>
<br>

*Ciné* is French for the cinema, and *gones* is Lyon slang for kids, so it reads as "the gang's cinema". Lyon is where the Lumière brothers made their first films. The arch in the logo is a *traboule*, one of the city's hidden passageways, and the "i" is the metal tower of Fourvière.

</details>

<details>
<summary><b>Is it free?</b></summary>
<br>

Yes, and open source. Running it yourself uses a Supabase project, and the free plan is plenty for a group of friends.

</details>

<details>
<summary><b>Do I need an account?</b></summary>
<br>

Friends don't: they enter a name and a room code. Whoever builds the app needs a Supabase project.

</details>

<details>
<summary><b>Do my friends need the film too?</b></summary>
<br>

No. They can watch the host's stream. If they have the same file, they can open their own copy and save your upload.

</details>

<details>
<summary><b>Does my film get uploaded anywhere?</b></summary>
<br>

Not to a server of ours. It goes directly to your friends' PCs, or through a relay (TURN) server if you configured one and a direct connection fails.

</details>

<details>
<summary><b>What can others see about me?</b></summary>
<br>

People in your room see your name and messages, and your camera and mic if you join the video chat. Direct connections can reveal your IP address to each other, so only join people you trust.

</details>

<details>
<summary><b>Can we watch Netflix or other subscription services?</b></summary>
<br>

No. Copy-protected streams don't play.

</details>

<details>
<summary><b>Does it work on macOS or Linux?</b></summary>
<br>

Windows is the only supported platform for now.

</details>

<details>
<summary><b>Why does Windows say "unknown publisher"?</b></summary>
<br>

The installer isn't code-signed yet.

</details>
