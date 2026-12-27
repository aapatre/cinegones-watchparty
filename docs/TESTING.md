# What still needs testing

Automated tests and hidden test windows on one Windows PC cover the logic. The items below have **not** been proven on real machines. Tick them off, and note what fails.

## Windows

Last session with friends was before most of these existed.

- [ ] Install the latest `CineGones-…-Setup.exe` on your own PC and open it
- [ ] First-run setup screen on a PC without mpv, yt-dlp and Deno (only simulated so far)
- [ ] Your real webcam stays on during video chat (the test camera kept stopping)
- [ ] Mute and camera icons during a real call
- [ ] Direct sync between two different networks (hover **Connected**: *Sync: direct*)
- [ ] Seeking and pausing feel quick, from the host and from a friend
- [ ] "The host is changing the video…" appears for a friend
- [ ] You and a friend pick different audio and subtitle languages at the same time
- [ ] A shared subtitle file appears for friends
- [ ] Streaming from the host over the internet, including after a seek
- [ ] YouTube link, then change the quality
- [ ] **Use my own server** with a second, new Supabase project
- [ ] A friend joins from the copied invite
- [ ] "No host in this room" when a friend types only the code
- [ ] Update check once a GitHub release exists
- [ ] A friend's antivirus and firewall
- [ ] A strict network (may need a TURN relay)

## macOS

Nothing has run on a Mac yet. Everything above applies, plus:

- [ ] The `.dmg` installs, and the app opens after *System Settings → Privacy & Security → Open Anyway*
- [ ] The setup screen shows the Homebrew command, and **Check again** finds the helpers
- [ ] mpv installed with Homebrew is found when CinéGones is started from Finder
- [ ] The video opens in mpv's own window, and play, pause and seek there reach friends
- [ ] macOS asks for camera and microphone access, and video chat works
- [ ] YouTube links work (yt-dlp and Deno found)
- [ ] ⌘B hides the sidebar; copy and paste work in text boxes
- [ ] A Mac and a Windows PC in the same room
