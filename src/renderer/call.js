'use strict';
// Video chat: every person who joins connects directly to every other person (WebRTC "mesh").
// Setup messages travel over the room's existing channel; camera and microphone never do.
// Camera/mic only start when the user clicks "Join video chat".
(() => {
  const U = window.WatchPartyCallUtil;
  const $ = (id) => document.getElementById(id);

  function create(opts) {
    // opts: { myId, myName, send(payload), setPresence(callState), members(), iceServers, notify(text) }
    const peers = new Map(); // remote id -> { pc, polite, tile, stream, ... }
    const local = { joined: false, audio: null, video: null, micOn: true, tile: null, stopLevel: null };
    let ctx = null; // shared AudioContext for speaking detection
    let levelStoppers = [];

    // ---------- small helpers ----------
    const inCallMembers = (members) => members.filter((m) => m.call && m.call.in);
    const nameOf = (id) => {
      const m = opts.members().find((x) => x.id === id);
      return (m && m.name) || 'Guest';
    };
    // Every setup message carries the id of this particular connection ("sid"), so leftovers of an
    // older connection with the same person (they left and came back) can never confuse a new one.
    const signal = (p, body) => opts.send({ to: p.id, from: opts.myId, sid: p.sid, ...body });

    function publish() {
      opts.setPresence({ in: true, mic: !!local.audio && local.micOn, cam: !!local.video });
    }

    // ---------- layouts ----------
    // Stack (one face above the other), Speaker (whoever talks last is big) or Grid (two columns).
    // The choice is personal and remembered on this PC.
    const LAYOUT_KEY = 'wp.callLayout';
    let layout = U.validLayout(localStorage.getItem(LAYOUT_KEY));
    let mainId = null; // speaker layout: the tile with the big picture
    const allTiles = new Map(); // person id -> tile (remote ones and our own)

    function refreshMain() {
      const remote = [...allTiles.values()].filter((t) => !t.local);
      const pool = remote.length ? remote : [...allTiles.values()]; // alone: you are the big picture
      mainId = U.pickMain(pool.map((t) => ({ id: t.id, lastSpoke: t.lastSpoke })), mainId);
      for (const t of allTiles.values()) t.el.classList.toggle('main', t.id === mainId);
    }

    function setLayout(name) {
      layout = U.validLayout(name);
      localStorage.setItem(LAYOUT_KEY, layout);
      $('tiles').className = 'layout-' + layout;
      for (const b of $('layoutBtns').querySelectorAll('button')) b.classList.toggle('active', b.dataset.layout === layout);
      refreshMain();
    }

    const hostOf = (id) => {
      const m = opts.members().find((x) => x.id === id);
      return !!(m && m.host);
    };
    // "Ann (host, you)": name plus who is the host / who is you.
    const labelFor = (name, host, isLocal) => {
      const tags = [host ? 'host' : '', isLocal ? 'you' : ''].filter(Boolean).join(', ');
      return tags ? `${name} (${tags})` : name;
    };

    // ---------- tiles ----------
    function makeTile(id, name, isLocal) {
      const el = document.createElement('div');
      el.className = 'tile off' + (isLocal ? ' local' : '');
      el.dataset.id = id;
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = isLocal; // never play your own microphone back to yourself
      const ph = document.createElement('span');
      ph.className = 'ph';
      ph.textContent = (name || '?').trim().charAt(0).toUpperCase() || '?';
      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = labelFor(name, hostOf(id), isLocal);
      const badge = document.createElement('span');
      badge.className = 'badge hidden';
      badge.textContent = 'muted';
      el.append(video, ph, nm, badge);
      $('tiles').appendChild(el);
      const tile = { id, local: isLocal, lastSpoke: 0, el, video, ph, nm, badge };
      allTiles.set(id, tile);
      refreshMain();
      return tile;
    }

    function removeTile(tile) {
      allTiles.delete(tile.id);
      tile.el.remove();
      refreshMain();
    }

    function setTileState(tile, { mic, cam }) {
      tile.el.classList.toggle('off', !cam);
      tile.badge.classList.toggle('hidden', !!mic);
    }

    function watchLevel(track, tile) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return () => {};
      ctx = ctx || new AC();
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const buf = new Uint8Array(an.fftSize);
      let loud = 0;
      const timer = setInterval(() => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        const speaking = Math.sqrt(sum / buf.length) > 0.04;
        tile.el.classList.toggle('speaking', speaking);
        // Speaker view only follows real speech: two loud readings in a row, so a cough or a click doesn't steal the big picture.
        loud = speaking ? loud + 1 : 0;
        if (loud >= 2) {
          tile.lastSpoke = Date.now();
          if (mainId !== tile.id) refreshMain();
        }
      }, 150);
      const stop = () => {
        clearInterval(timer);
        try { src.disconnect(); } catch { /* already gone */ }
        tile.el.classList.remove('speaking');
      };
      levelStoppers.push(stop);
      return stop;
    }

    // ---------- peers ----------
    function createPeer(id, sid) {
      const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
      const tile = makeTile(id, nameOf(id), false);
      const p = {
        id, pc, tile, createdAt: Date.now(), caller: U.isCaller(opts.myId, id),
        sid: sid || crypto.randomUUID(), chain: Promise.resolve(),
        pending: [], outCandidates: [], flushTimer: null, stream: new MediaStream(), route: '', restarts: 0,
        audioSender: null, videoSender: null,
      };
      peers.set(id, p);
      tile.video.srcObject = p.stream;
      // Their offer can arrive before (or after) their presence update, so take the current muted /
      // camera state from the people list right away instead of waiting for the next change.
      const known = opts.members().find((m) => m.id === id);
      if (known && known.call) setTileState(tile, known.call);

      // The caller makes one audio and one video slot per connection, once. Switching the camera
      // on or off later only swaps the track in the slot, so nothing has to be renegotiated.
      // The other side gets its slots from the caller's offer (see handleSignal).
      if (p.caller) {
        p.audioSender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
        p.videoSender = pc.addTransceiver('video', { direction: 'sendrecv' }).sender;
        if (local.audio) p.audioSender.replaceTrack(local.audio).catch(() => {});
        if (local.video) p.videoSender.replaceTrack(local.video).catch(() => {});
      }

      pc.ontrack = ({ track }) => {
        for (const old of p.stream.getTracks().filter((t) => t.kind === track.kind)) p.stream.removeTrack(old);
        p.stream.addTrack(track);
        if (track.kind === 'audio') levelStoppers.push(watchLevel(track, tile));
      };
      pc.onicecandidate = ({ candidate }) => {
        if (candidate) p.outCandidates.push(candidate.toJSON());
        // Candidates are sent in small batches: the channel limits how many messages per second.
        if (!candidate) flushCandidates(p);
        else if (!p.flushTimer) p.flushTimer = setTimeout(() => flushCandidates(p), 80);
      };
      pc.onnegotiationneeded = async () => {
        if (!p.caller) return; // only the caller ever offers
        try {
          await pc.setLocalDescription();
          signal(p, { description: pc.localDescription });
        } catch (err) {
          console.warn('offer failed', err);
        }
      };
      pc.onconnectionstatechange = () => {
        tile.el.dataset.state = pc.connectionState;
        if (pc.connectionState === 'connected') {
          applyBitrate();
          findRoute(p);
        } else if (pc.connectionState === 'failed' && p.restarts < 3) {
          p.restarts++;
          if (p.caller) pc.restartIce(); // makes a fresh offer
          else signal(p, { restart: true }); // ask the caller to
        } else if (pc.connectionState === 'failed') {
          opts.notify(`Could not connect video to ${nameOf(id)}. Their network may need a TURN relay (see README).`);
        }
      };
      applyBitrate();
      return p;
    }

    function flushCandidates(p) {
      clearTimeout(p.flushTimer);
      p.flushTimer = null;
      if (!p.outCandidates.length) return;
      signal(p, { candidates: p.outCandidates });
      p.outCandidates = [];
    }

    function closePeer(id) {
      const p = peers.get(id);
      if (!p) return;
      peers.delete(id);
      clearTimeout(p.flushTimer);
      p.pc.onnegotiationneeded = p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null;
      p.pc.close();
      removeTile(p.tile);
      applyBitrate();
    }

    function applyBitrate() {
      const bps = U.videoBitrate(peers.size);
      for (const p of peers.values()) {
        if (!p.videoSender) continue; // the answering side gets its slot with the first offer
        const params = p.videoSender.getParameters();
        if (!params.encodings || !params.encodings.length) continue; // before the first negotiation
        if (params.encodings[0].maxBitrate === bps) continue;
        params.encodings[0].maxBitrate = bps;
        p.videoSender.setParameters(params).catch(() => {});
      }
    }

    // "direct" or "relay": useful to know, because a relay is slow and costs the relay's quota.
    async function findRoute(p) {
      try {
        const stats = await p.pc.getStats();
        let pair = null;
        stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId); });
        const local2 = pair && stats.get(pair.localCandidateId);
        p.route = local2 && local2.candidateType === 'relay' ? 'relay' : 'direct';
        p.tile.el.title = `${nameOf(p.id)}: ${p.route} connection`;
      } catch { /* stats are optional */ }
    }

    // ---------- incoming setup messages ----------
    function onSignal(msg) {
      if (!msg || msg.to !== opts.myId || !local.joined || typeof msg.from !== 'string' || typeof msg.sid !== 'string') return;
      let p = peers.get(msg.from);
      if (p && p.sid !== msg.sid) {
        // A new offer with another sid means they left and came back: start over with them.
        // Anything else with a foreign sid is a leftover of an old connection.
        if (!(msg.description && msg.description.type === 'offer' && !p.caller)) return;
        closePeer(msg.from);
        p = null;
      }
      if (!p) {
        if (U.isCaller(opts.myId, msg.from)) return; // we are the caller for them: we start connections, not they
        p = createPeer(msg.from, msg.sid);
      }
      const peer = p;
      peer.chain = peer.chain.then(() => handleSignal(peer, msg)).catch((err) => console.warn('signal failed', err));
    }

    async function handleSignal(p, msg) {
      const { pc } = p;
      if (msg.restart && p.caller) pc.restartIce();
      if (msg.description) {
        const d = msg.description;
        if ((d.type === 'offer') === p.caller) return; // the caller only receives answers, the other only offers
        await pc.setRemoteDescription(d);
        for (const c of p.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (d.type === 'offer') {
          // The offer created our audio/video slots: send our camera and microphone through them.
          for (const t of pc.getTransceivers()) {
            t.direction = 'sendrecv';
            if (t.receiver.track.kind === 'audio') p.audioSender = t.sender;
            else p.videoSender = t.sender;
          }
          if (local.audio && p.audioSender) await p.audioSender.replaceTrack(local.audio);
          if (local.video && p.videoSender) await p.videoSender.replaceTrack(local.video);
          await pc.setLocalDescription();
          signal(p, { description: pc.localDescription });
          applyBitrate();
        }
      }
      if (Array.isArray(msg.candidates)) {
        for (const c of msg.candidates) {
          if (!pc.remoteDescription) p.pending.push(c);
          else await pc.addIceCandidate(c).catch((err) => console.warn('candidate rejected', err));
        }
      }
    }

    // ---------- who is in the call (from the room's presence list) ----------
    function onPresence(members) {
      const others = members.filter((m) => m.id !== opts.myId);
      const inCall = inCallMembers(others);
      $('callCount').textContent = `${inCall.length} in the video chat`;
      $('callCount').classList.toggle('hidden', local.joined || !inCall.length);
      if (!local.joined) return;
      const present = new Set(others.map((m) => m.id));
      const want = new Set(inCall.map((m) => m.id));
      for (const m of inCall) {
        const p = peers.get(m.id) || createPeer(m.id);
        p.tile.nm.textContent = labelFor(m.name || 'Guest', m.host, false);
        p.tile.ph.textContent = (m.name || '?').trim().charAt(0).toUpperCase() || '?';
        setTileState(p.tile, m.call);
      }
      for (const [id, p] of [...peers]) {
        if (want.has(id)) continue;
        // A person who just joined may reach us by signal a moment before their presence update does.
        if (present.has(id) && Date.now() - p.createdAt < 4000) continue;
        closePeer(id);
      }
    }

    // ---------- my own camera and microphone ----------
    const deviceConstraint = (sel) => (sel && $(sel).value ? { deviceId: { exact: $(sel).value } } : {});

    async function getAudio() {
      return (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...deviceConstraint('callMicSel') } })).getAudioTracks()[0];
    }
    async function getVideo() {
      const t = (await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 }, ...deviceConstraint('callCamSel') } })).getVideoTracks()[0];
      // "ended" fires only when the device itself goes away (unplugged, taken by another app, the
      // browser's capture service crashed); our own stop() calls never fire it.
      t.addEventListener('ended', () => recoverCamera(t));
      return t;
    }

    // The camera stopped by itself: try to restart it, a few times at most, then tell the user.
    const camFailures = [];
    async function recoverCamera(dead) {
      if (!local.joined || local.video !== dead) return;
      local.video = null;
      const now = Date.now();
      camFailures.push(now);
      while (camFailures.length && now - camFailures[0] > 60000) camFailures.shift();
      try {
        if (camFailures.length > 3) throw new Error('keeps stopping');
        const track = await getVideo();
        if (!local.joined) { track.stop(); return; }
        local.video = track;
        for (const p of peers.values()) if (p.videoSender) p.videoSender.replaceTrack(track).catch(() => {});
      } catch {
        for (const p of peers.values()) if (p.videoSender) p.videoSender.replaceTrack(null).catch(() => {});
        opts.notify('Your camera stopped. Click the camera button to start it again.');
      }
      if (!local.joined) return;
      setLocalPreview();
      buttons();
      publish();
    }

    function setLocalPreview() {
      const stream = new MediaStream([local.video].filter(Boolean));
      local.tile.video.srcObject = stream;
      setTileState(local.tile, { mic: !!local.audio && local.micOn, cam: !!local.video });
    }

    async function fillDevices() {
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        for (const [sel, kind] of [['callMicSel', 'audioinput'], ['callCamSel', 'videoinput']]) {
          const el = $(sel);
          const current = el.value;
          el.textContent = '';
          devs.filter((d) => d.kind === kind).forEach((d, i) => {
            const o = document.createElement('option');
            o.value = d.deviceId;
            o.textContent = d.label || `${kind === 'audioinput' ? 'Microphone' : 'Camera'} ${i + 1}`;
            el.appendChild(o);
          });
          if (current) el.value = current;
        }
      } catch { /* the lists are a convenience */ }
    }

    function buttons() {
      $('callJoin').classList.toggle('hidden', local.joined);
      for (const id of ['callMic', 'callCam', 'callLeave', 'layoutCycle']) $(id).classList.toggle('hidden', !local.joined);
      $('callDevices').classList.toggle('hidden', !local.joined);
      // Once you're in, the faces are the message.
      if (local.joined) $('callCount').classList.add('hidden');
      // Icons: a line through them (and a red button) means off.
      const toggle = (id, off, text) => {
        $(id).classList.toggle('off', off);
        $(id).title = text;
        $(id).setAttribute('aria-label', text);
      };
      toggle('callMic', !local.audio || !local.micOn, !local.audio ? 'No microphone' : local.micOn ? 'Mute' : 'Unmute');
      $('callMic').disabled = !local.audio;
      toggle('callCam', !local.video, local.video ? 'Turn camera off' : 'Turn camera on');
    }

    async function join() {
      if (local.joined) return;
      const inCall = inCallMembers(opts.members().filter((m) => m.id !== opts.myId));
      if (inCall.length + 1 > U.MAX_PEOPLE) return opts.notify(`The video chat is full (${U.MAX_PEOPLE} people).`);
      local.joined = true;
      $('callJoin').disabled = true;
      const missing = [];
      try { local.audio = await getAudio(); } catch { missing.push('a microphone'); }
      try { local.video = await getVideo(); } catch { missing.push('a camera'); }
      local.micOn = true;
      if (missing.length) opts.notify(`No access to ${missing.join(' or ')}. You joined to watch and listen.`);
      await fillDevices();
      local.tile = makeTile(opts.myId, opts.myName, true);
      setLocalPreview();
      if (local.audio) local.stopLevel = watchLevel(local.audio, local.tile);
      $('callJoin').disabled = false;
      buttons();
      publish();
      onPresence(opts.members());
    }

    function leave() {
      if (!local.joined) return;
      local.joined = false;
      for (const id of [...peers.keys()]) closePeer(id);
      for (const stop of levelStoppers) stop();
      levelStoppers = [];
      for (const t of [local.audio, local.video]) if (t) t.stop();
      local.audio = local.video = null;
      if (local.tile) removeTile(local.tile);
      local.tile = null;
      opts.setPresence(null);
      buttons();
      onPresence(opts.members());
    }

    function toggleMic() {
      if (!local.audio) return;
      local.micOn = !local.micOn;
      local.audio.enabled = local.micOn; // keeps the device open, sends silence
      setLocalPreview();
      buttons();
      publish();
    }

    async function toggleCam() {
      if (local.video) {
        local.video.stop(); // really releases the camera (its light goes off)
        local.video = null;
        for (const p of peers.values()) p.videoSender.replaceTrack(null).catch(() => {});
      } else {
        try {
          local.video = await getVideo();
          for (const p of peers.values()) p.videoSender.replaceTrack(local.video).catch(() => {});
        } catch {
          opts.notify('Could not start the camera.');
        }
      }
      setLocalPreview();
      buttons();
      publish();
    }

    async function switchDevice(kind) {
      if (!local.joined) return;
      try {
        if (kind === 'audio') {
          const track = await getAudio();
          track.enabled = local.micOn;
          if (local.audio) local.audio.stop();
          if (local.stopLevel) local.stopLevel();
          local.audio = track;
          local.stopLevel = watchLevel(track, local.tile);
          for (const p of peers.values()) p.audioSender.replaceTrack(track).catch(() => {});
        } else if (local.video) {
          const track = await getVideo();
          local.video.stop();
          local.video = track;
          for (const p of peers.values()) p.videoSender.replaceTrack(track).catch(() => {});
          setLocalPreview();
        }
      } catch {
        opts.notify('Could not switch to that device.');
      }
    }

    for (const b of $('layoutBtns').querySelectorAll('button')) b.onclick = () => setLayout(b.dataset.layout);
    setLayout(layout);
    $('callJoin').onclick = join;
    $('callLeave').onclick = leave;
    $('callMic').onclick = toggleMic;
    $('callCam').onclick = toggleCam;
    $('callMicSel').onchange = () => switchDevice('audio');
    $('callCamSel').onchange = () => switchDevice('video');
    buttons();

    // Numbers for the self-tests (and a handy debugging view).
    async function stats() {
      const out = [];
      for (const p of peers.values()) {
        const s = { id: p.id, state: p.pc.connectionState, route: p.route, videoBytes: 0, audioBytes: 0, framesDecoded: 0, audioEnergy: 0, maxBitrate: null };
        (await p.pc.getStats()).forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video') { s.videoBytes = r.bytesReceived; s.framesDecoded = r.framesDecoded || 0; }
          if (r.type === 'inbound-rtp' && r.kind === 'audio') { s.audioBytes = r.bytesReceived; s.audioEnergy = r.totalAudioEnergy || 0; }
        });
        const enc = p.videoSender ? p.videoSender.getParameters().encodings : null;
        s.maxBitrate = enc && enc[0] ? enc[0].maxBitrate || null : null;
        s.hasRemoteVideo = p.stream.getVideoTracks().length > 0;
        out.push(s);
      }
      return out;
    }

    const api = { onSignal, onPresence, join, leave, stats, get joined() { return local.joined; }, get peerCount() { return peers.size; } };
    create.current = api;
    return api;
  }

  window.WatchPartyCall = { create };
})();
