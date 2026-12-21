'use strict';
// Streaming a file from the host to friends who don't have it.
//
// The video goes directly from the host's PC to each friend's PC over a WebRTC data channel
// (never through Supabase: it only carries the small setup messages). The original file is sent
// untouched, so quality is exactly what the host has.
//   host:  answers "give me bytes a..b" requests by reading the file the host picked
//   guest: asks the host for the byte ranges mpv wants (the main process runs a tiny local
//          web server that mpv plays from, see main/streamserver.js) and hands the bytes back
// Setup messages use the room channel's "fs" event, addressed by person id.
(() => {
  const P = window.WatchPartyStreamProto;
  const MAX_VIEWERS = 5;
  const READ = 256 * 1024; // bytes read from disk at once
  const HIGH = 1024 * 1024; // pause sending while this much is queued on the channel
  const RETRY_MS = 2000;
  const MAX_RETRIES = 8;
  const OPEN_TIMEOUT_MS = 25000;
  const DENY_TEXT = {
    off: 'The host is not sharing this file right now.',
    'other-file': 'The host switched to another file.',
    full: 'The host is already streaming to as many friends as they can.',
  };

  function create(opts) {
    // opts: { myId, send(payload), members(), iceServers, onHostStats(list), onGuestStats(stats), onLost(text) }
    const api = window.api;
    let share = null; // host: { name, size } or null
    const viewers = new Map(); // host: friend id -> viewer
    let watch = null; // guest: the connection to the host
    const signal = (to, sid, body) => opts.send({ to, from: opts.myId, sid, ...body });
    const nameOf = (id) => {
      const m = opts.members().find((x) => x.id === id);
      return (m && m.name) || 'A friend';
    };
    const goodCandidate = (c) => !!c && typeof c === 'object' && typeof c.candidate === 'string' && c.candidate.length < 2000;
    const goodSdp = (s) => typeof s === 'string' && s.length > 0 && s.length < 30000;

    // Candidates can arrive before the description they belong to: hold them until it is set.
    function addIce(peer, cand) {
      if (!goodCandidate(cand)) return;
      if (peer.pc.remoteDescription) peer.pc.addIceCandidate(cand).catch(() => {});
      else peer.pending.push(cand);
    }
    function flushIce(peer) {
      for (const c of peer.pending.splice(0)) peer.pc.addIceCandidate(c).catch(() => {});
    }

    // ================= host =================
    // Share this file (or nothing). Changing it ends every current stream: friends ask again.
    function setShare(info) {
      const next = info ? { name: String(info.name), size: info.size } : null;
      const same = share && next && share.name === next.name && share.size === next.size;
      share = next;
      if (!same) for (const id of [...viewers.keys()]) closeViewer(id);
    }

    function closeViewer(id) {
      const v = viewers.get(id);
      if (!v) return;
      viewers.delete(id);
      v.closed = true;
      for (const j of v.jobs) j.cancelled = true;
      if (v.cur) v.cur.cancelled = true;
      try { v.pc.close(); } catch { /* already closed */ }
    }

    function onWant(m) {
      if (!share) return signal(m.from, m.sid, { kind: 'deny', reason: 'off' });
      if (m.size !== share.size || m.name !== share.name) return signal(m.from, m.sid, { kind: 'deny', reason: 'other-file' });
      if (viewers.size >= MAX_VIEWERS && !viewers.has(m.from)) return signal(m.from, m.sid, { kind: 'deny', reason: 'full' });
      closeViewer(m.from); // they came back: replace the old connection
      const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
      const v = { id: m.from, sid: m.sid, pc, dc: null, jobs: [], cur: null, running: false, closed: false, pending: [], bytes: 0, last: 0, name: nameOf(m.from) };
      viewers.set(v.id, v);
      v.dc = pc.createDataChannel('file', { ordered: true });
      v.dc.binaryType = 'arraybuffer';
      v.dc.bufferedAmountLowThreshold = HIGH / 2;
      v.dc.onmessage = (e) => onGuestMessage(v, e.data);
      v.dc.onclose = () => { if (viewers.get(v.id) === v) closeViewer(v.id); };
      pc.onicecandidate = (e) => { if (e.candidate) signal(v.id, v.sid, { kind: 'ice', candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState) && viewers.get(v.id) === v) closeViewer(v.id);
      };
      pc.createOffer()
        .then((o) => pc.setLocalDescription(o))
        .then(() => signal(v.id, v.sid, { kind: 'offer', sdp: pc.localDescription.sdp }))
        .catch(() => closeViewer(v.id));
    }

    function onGuestMessage(v, data) {
      if (typeof data !== 'string' || data.length > 500) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || !share) return;
      if (msg.t === 'get') {
        if (!P.validGet(msg, share.size)) {
          if (P.isId(msg.id)) sendFrame(v, msg.id, P.ERROR, 'bad request');
          return;
        }
        v.jobs.push({ id: msg.id, start: msg.start, end: msg.end, cancelled: false });
        runJobs(v);
      } else if (msg.t === 'cancel' && P.isId(msg.id)) {
        for (const j of v.jobs) if (j.id === msg.id) j.cancelled = true;
        if (v.cur && v.cur.id === msg.id) v.cur.cancelled = true;
      }
    }

    function sendFrame(v, id, type, text) {
      if (v.dc.readyState !== 'open') return;
      v.dc.send(P.encodeFrame(id, type, text ? new TextEncoder().encode(text) : undefined));
    }

    // Requests are answered strictly one after the other, so the guest gets bytes in order.
    async function runJobs(v) {
      if (v.running) return;
      v.running = true;
      while (v.jobs.length && !v.closed) {
        const j = v.jobs.shift();
        if (j.cancelled) continue;
        v.cur = j;
        try { await serve(v, j); } catch { sendFrame(v, j.id, P.ERROR, 'could not read the file'); }
      }
      v.cur = null;
      v.running = false;
    }

    function waitDrain(dc) {
      return (async () => {
        while (dc.readyState === 'open' && dc.bufferedAmount > HIGH) {
          await new Promise((resolve) => {
            const t = setTimeout(done, 1000);
            function done() { clearTimeout(t); dc.onbufferedamountlow = null; resolve(); }
            dc.onbufferedamountlow = done;
          });
        }
      })();
    }

    async function serve(v, j) {
      let pos = j.start;
      while (pos <= j.end && !j.cancelled && !v.closed) {
        const len = Math.min(READ, j.end - pos + 1);
        const buf = await api.streamRead(pos, len);
        if (j.cancelled || v.closed) return;
        if (!buf || buf.byteLength !== len) return sendFrame(v, j.id, P.ERROR, 'could not read the file');
        for (let off = 0; off < len; off += P.CHUNK) {
          await waitDrain(v.dc);
          if (j.cancelled || v.closed || v.dc.readyState !== 'open') return;
          v.dc.send(P.encodeFrame(j.id, P.DATA, buf.subarray(off, Math.min(len, off + P.CHUNK))));
        }
        pos += len;
        v.bytes += len;
      }
      if (!j.cancelled && !v.closed) sendFrame(v, j.id, P.END);
    }

    // ================= guest =================
    // Resolves true once the channel to the host is open, false if the host can't or won't.
    function startWatching(hostId, info) {
      stopWatching();
      const w = { hostId, info, sid: '', pc: null, dc: null, open: false, everOpened: false, reqs: new Map(), pending: [], retries: 0, stopped: false, rx: 0, last: 0, timer: null, reconnecting: false };
      watch = w;
      return new Promise((resolve) => {
        w.firstResult = resolve;
        connectWatch(w);
        w.openTimer = setTimeout(() => { if (!w.everOpened) failFirst(w); }, OPEN_TIMEOUT_MS);
      });
    }

    function failFirst(w) {
      if (w.firstResult) { const f = w.firstResult; w.firstResult = null; f(false); }
      if (watch === w) stopWatching();
    }

    function connectWatch(w) {
      if (w.stopped) return;
      if (w.pc) { try { w.pc.close(); } catch { /* closed */ } }
      const sid = crypto.randomUUID();
      const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
      w.sid = sid;
      w.pc = pc;
      w.dc = null;
      w.open = false;
      w.pending = [];
      w.reconnecting = false;
      pc.ondatachannel = (e) => {
        if (w.pc !== pc) return;
        const dc = e.channel;
        dc.binaryType = 'arraybuffer';
        w.dc = dc;
        dc.onmessage = (ev) => onFrame(w, ev.data);
        dc.onclose = () => onDrop(w, pc);
        dc.onopen = () => onOpen(w, pc);
        if (dc.readyState === 'open') onOpen(w, pc);
      };
      pc.onicecandidate = (e) => { if (e.candidate && w.pc === pc) signal(w.hostId, sid, { kind: 'ice', candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) onDrop(w, pc); };
      signal(w.hostId, sid, { kind: 'want', size: w.info.size, name: w.info.name });
    }

    function onOpen(w, pc) {
      if (w.stopped || w.pc !== pc || w.open) return;
      w.open = true;
      w.everOpened = true;
      w.retries = 0;
      clearTimeout(w.openTimer);
      if (w.firstResult) { const f = w.firstResult; w.firstResult = null; f(true); }
      for (const id of w.reqs.keys()) sendGet(w, id); // anything that was waiting (or cut off) goes again
    }

    function onDrop(w, pc) {
      if (w.stopped || w.pc !== pc || w.reconnecting) return;
      w.open = false;
      if (!w.everOpened) return failFirst(w);
      if (w.retries >= MAX_RETRIES) return lost(w, 'The connection to the host was lost.');
      w.retries += 1;
      w.reconnecting = true;
      setTimeout(() => connectWatch(w), RETRY_MS);
    }

    function lost(w, text) {
      if (watch !== w) return;
      for (const id of w.reqs.keys()) api.streamFail(id, text);
      w.reqs.clear();
      stopWatching();
      opts.onLost(text);
    }

    function sendGet(w, id) {
      const r = w.reqs.get(id);
      if (!r || !w.dc || w.dc.readyState !== 'open') return;
      w.dc.send(JSON.stringify({ t: 'get', id, start: r.start + r.got, end: r.end }));
    }

    function onFrame(w, data) {
      if (typeof data === 'string' || w.stopped) return;
      const f = P.decodeFrame(data);
      const r = f && w.reqs.get(f.id);
      if (!r) return; // already cancelled
      if (f.type === P.DATA) {
        r.got += f.payload.byteLength;
        w.rx += f.payload.byteLength;
        api.streamChunk(f.id, f.payload.slice()); // copy: the message buffer is bigger than this piece
      } else if (f.type === P.END) {
        w.reqs.delete(f.id);
        api.streamDone(f.id);
      } else {
        w.reqs.delete(f.id);
        api.streamFail(f.id, new TextDecoder().decode(f.payload) || 'the host could not send that');
      }
    }

    function stopWatching() {
      const w = watch;
      if (!w) return;
      w.stopped = true;
      watch = null;
      clearTimeout(w.openTimer);
      if (w.firstResult) { const f = w.firstResult; w.firstResult = null; f(false); }
      try { if (w.pc) w.pc.close(); } catch { /* closed */ }
    }

    // mpv (through the main process) wants these bytes / no longer wants them
    api.onStreamGet(({ id, start, end }) => {
      const w = watch;
      if (!w) return api.streamFail(id, 'not connected to a host');
      w.reqs.set(id, { start, end, got: 0 });
      if (w.open) sendGet(w, id);
    });
    api.onStreamCancel((id) => {
      const w = watch;
      if (!w || !w.reqs.delete(id)) return;
      if (w.dc && w.dc.readyState === 'open') w.dc.send(JSON.stringify({ t: 'cancel', id }));
    });

    // ================= setup messages =================
    function onSignal(m) {
      if (!m || m.to !== opts.myId || typeof m.from !== 'string' || typeof m.sid !== 'string') return;
      if (m.kind === 'want') return onWant(m);
      if (m.kind === 'answer') {
        const v = viewers.get(m.from);
        if (!v || v.sid !== m.sid || !goodSdp(m.sdp)) return;
        v.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).then(() => flushIce(v)).catch(() => closeViewer(v.id));
      } else if (m.kind === 'offer') {
        const w = watch;
        if (!w || w.hostId !== m.from || w.sid !== m.sid || !goodSdp(m.sdp)) return;
        const pc = w.pc;
        pc.setRemoteDescription({ type: 'offer', sdp: m.sdp })
          .then(() => { flushIce(w); return pc.createAnswer(); })
          .then((a) => pc.setLocalDescription(a))
          .then(() => signal(w.hostId, w.sid, { kind: 'answer', sdp: pc.localDescription.sdp }))
          .catch(() => onDrop(w, pc));
      } else if (m.kind === 'ice') {
        const v = viewers.get(m.from);
        if (v && v.sid === m.sid) return addIce(v, m.candidate);
        const w = watch;
        if (w && w.hostId === m.from && w.sid === m.sid) addIce(w, m.candidate);
      } else if (m.kind === 'deny') {
        const w = watch;
        if (!w || w.hostId !== m.from || w.sid !== m.sid) return;
        const text = DENY_TEXT[m.reason] || 'The host can\'t stream this file.';
        if (!w.everOpened) { failFirst(w); return opts.onLost(text); }
        lost(w, text);
      }
    }

    // ================= speed readouts =================
    const timer = setInterval(() => {
      if (viewers.size) {
        opts.onHostStats([...viewers.values()].map((v) => {
          const rate = v.bytes - v.last;
          v.last = v.bytes;
          return { name: v.name, rate };
        }));
      } else if (opts.hostStatsShown) {
        opts.onHostStats([]);
      }
      opts.hostStatsShown = viewers.size > 0;
      if (watch) {
        const w = watch;
        const rate = w.rx - w.last;
        w.last = w.rx;
        opts.onGuestStats({ rate, connected: w.open, reconnecting: w.reconnecting });
      }
    }, 1000);

    const handle = {
      setShare,
      onSignal,
      startWatching,
      stopWatching,
      isWatching: () => !!watch,
      // Cut every friend's connection, as a network drop would (used by the tests).
      dropViewers() {
        for (const id of [...viewers.keys()]) closeViewer(id);
      },
      destroy() {
        clearInterval(timer);
        stopWatching();
        for (const id of [...viewers.keys()]) closeViewer(id);
      },
    };
    window.WatchPartyStream.current = handle;
    return handle;
  }

  window.WatchPartyStream = { create, current: null, lastUrl: null };
})();
