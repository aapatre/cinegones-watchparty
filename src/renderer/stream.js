'use strict';
// Streaming a file from the host to friends who don't have it.
//
// The video goes directly from the host's PC to each friend's PC over a WebRTC data channel
// (never through Supabase: it only carries the small setup messages). The original file is sent
// untouched, so quality is exactly what the host has.
//   host:  answers "give me bytes a..b" requests by reading the file the host picked
//   guest: asks the host for the byte ranges mpv wants (the main process runs a tiny local
//          web server that mpv plays from, see main/streamserver.js) and hands the bytes back
// With two or more friends streaming, they also pass pieces on to each other (shared/relay.js).
// The host tells them who is sharing, and they connect to one another the same way.
// Setup messages use the room channel's "fs" event, addressed by person id.
(() => {
  const P = window.WatchPartyStreamProto;
  const R = window.WatchPartyRelay;
  const SHARE_EVERY_MS = 3000;
  const PEER_ACK_MS = 2000; // a friend must say "on it" this fast
  const PEER_PIECE_MS = 8000; // and finish the piece this fast
  const PEER_QUEUE = 32;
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
    const reports = new Map(); // host: friend id -> what they measured
    const hashes = new Map(); // host: piece -> SHA-256 of the shared file
    const digest = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    const helps = () => !opts.relayEnabled || opts.relayEnabled();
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
      if (!same) hashes.clear();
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
      reports.delete(id);
      sendRoster();
    }

    // Who is sharing, and how big a share each should take.
    function sendRoster() {
      const open = [...viewers.values()].filter((v) => v.relay && v.dc && v.dc.readyState === 'open');
      const list = open.length > 1 ? R.weights(open.map((v) => v.id), reports, Date.now()) : [];
      for (const v of viewers.values()) {
        if (v.relay && v.dc && v.dc.readyState === 'open') v.dc.send(JSON.stringify({ t: 'peers', list }));
      }
    }

    async function pieceHash(i) {
      if (hashes.has(i)) return hashes.get(i);
      const r = R.pieceRange(i, share.size);
      const buf = await api.streamRead(r.start, r.end - r.start + 1);
      if (!buf) throw new Error('could not read the file');
      const h = await digest(buf);
      hashes.set(i, h);
      return h;
    }

    function onWant(m) {
      if (!share) return signal(m.from, m.sid, { kind: 'deny', reason: 'off' });
      if (m.size !== share.size || m.name !== share.name) return signal(m.from, m.sid, { kind: 'deny', reason: 'other-file' });
      if (viewers.size >= MAX_VIEWERS && !viewers.has(m.from)) return signal(m.from, m.sid, { kind: 'deny', reason: 'full' });
      closeViewer(m.from); // they came back: replace the old connection
      const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
      const v = { id: m.from, sid: m.sid, pc, dc: null, jobs: [], cur: null, running: false, closed: false, pending: [], bytes: 0, last: 0, name: nameOf(m.from), relay: m.relay === true };
      viewers.set(v.id, v);
      v.dc = pc.createDataChannel('file', { ordered: true });
      v.dc.binaryType = 'arraybuffer';
      v.dc.bufferedAmountLowThreshold = HIGH / 2;
      v.dc.onmessage = (e) => onGuestMessage(v, e.data);
      v.dc.onopen = () => sendRoster();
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
      if (typeof data !== 'string' || data.length > 2000) return;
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
      } else if (msg.t === 'hash' && P.isId(msg.id)) {
        // small, so it jumps the queue of file data
        if (!Number.isSafeInteger(msg.i) || msg.i < 0 || msg.i >= R.pieceCount(share.size)) return sendFrame(v, msg.id, P.ERROR, 'bad request');
        pieceHash(msg.i).then((h) => {
          if (v.closed || v.dc.readyState !== 'open') return;
          v.dc.send(P.encodeFrame(msg.id, P.DATA, h));
          sendFrame(v, msg.id, P.END);
        }).catch(() => sendFrame(v, msg.id, P.ERROR, 'could not read the file'));
      } else if (msg.t === 'rates' && v.relay && msg.rates && typeof msg.rates === 'object') {
        const rates = {};
        for (const [id, rate] of Object.entries(msg.rates).slice(0, MAX_VIEWERS)) {
          if (id !== v.id && viewers.has(id) && Number.isFinite(rate)) rates[id] = rate;
        }
        reports.set(v.id, { at: Date.now(), low: msg.low === true, rates });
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
      const w = { own: new Map(), nextOwn: 0x80000000, peers: new Map(), roster: [], early: new Map(), swarm: null, order: null, gone: new Set(), lastFriends: 0, hostId, info, sid: '', pc: null, dc: null, open: false, everOpened: false, reqs: new Map(), pending: [], retries: 0, stopped: false, rx: 0, friendRx: 0, last: 0, timer: null, reconnecting: false };
      watch = w;
      return new Promise((resolve) => {
        w.firstResult = resolve;
        connectWatch(w);
        w.openTimer = setTimeout(() => { if (!w.everOpened) failFirst(w); }, OPEN_TIMEOUT_MS);
      });
    }

    // ---------- guest: sharing with friends ----------
    function setUpSharing(w) {
      w.order = R.inOrder({
        chunk: (id, data) => api.streamChunk(id, data),
        done: (id) => api.streamDone(id),
        fail: (id, text) => api.streamFail(id, text),
      });
      w.swarm = R.swarm({
        self: opts.myId,
        size: w.info.size,
        digest,
        hostPiece: (i) => {
          const r = R.pieceRange(i, w.info.size);
          return fromHost(w, { t: 'get', start: r.start, end: r.end }, r.end - r.start + 1);
        },
        hostHash: (i) => fromHost(w, { t: 'hash', i }, 32),
        peerPiece: (id, i) => askFriend(w, id, i),
        roster: () => w.roster,
        reachable: (id) => { const p = w.peers.get(id); return !!p && !!p.dc && p.dc.readyState === 'open'; },
      });
      w.shareTimer = setInterval(() => {
        if (!w.open || !w.roster.length) return;
        const low = !!opts.playbackLow && opts.playbackLow();
        w.dc.send(JSON.stringify({ t: 'rates', rates: w.swarm.rates(), low }));
        connectFriends(w); // retry any link that never opened
      }, SHARE_EVERY_MS);
    }

    // Something only the sharing needs from the host (a whole piece, or its checksum).
    function fromHost(w, msg, length) {
      return new Promise((resolve, reject) => {
        const id = w.nextOwn;
        w.nextOwn = w.nextOwn >= 0xffffffff ? 0x80000000 : w.nextOwn + 1;
        w.own.set(id, { msg, data: new Uint8Array(length), got: 0, resolve, reject });
        if (w.open) sendOwn(w, id);
      });
    }

    function sendOwn(w, id) {
      const r = w.own.get(id);
      if (!r || !w.dc || w.dc.readyState !== 'open') return;
      r.got = 0; // (again after a reconnect)
      w.dc.send(JSON.stringify({ ...r.msg, id }));
    }

    function onOwnFrame(w, id, r, f) {
      if (f.type === P.DATA) {
        if (r.got + f.payload.byteLength > r.data.byteLength) return;
        r.data.set(f.payload, r.got);
        r.got += f.payload.byteLength;
        if (r.msg.t === 'get') w.rx += f.payload.byteLength;
        return;
      }
      w.own.delete(id);
      if (f.type === P.END && r.got === r.data.byteLength) r.resolve(r.data);
      else r.reject(new Error('the host could not send that'));
    }

    function onRoster(w, text) {
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      if (!msg || msg.t !== 'peers' || !Array.isArray(msg.list)) return;
      w.roster = msg.list.slice(0, MAX_VIEWERS).filter((r) => r && typeof r.id === 'string' && Number.isFinite(r.w) && r.w >= 0 && r.w <= 1);
      // if the host doesn't list me, I'm not sharing
      if (!helps() || !w.roster.some((r) => r.id === opts.myId)) w.roster = [];
      connectFriends(w);
    }

    const listed = (w, id) => id !== opts.myId && w.roster.some((r) => r.id === id);

    function connectFriends(w) {
      for (const id of [...w.peers.keys()]) if (!listed(w, id)) closeFriend(w, id);
      for (const r of w.roster) {
        if (r.id === opts.myId) continue;
        const p = w.peers.get(r.id);
        const stuck = p && (!p.dc || p.dc.readyState !== 'open') && Date.now() - p.since > 12000;
        // of each pair exactly one offers, the other answers
        if (window.WatchPartyCallUtil.isCaller(opts.myId, r.id)) {
          if (!p || stuck) offerFriend(w, r.id);
        } else if (w.early.has(r.id)) {
          const m = w.early.get(r.id);
          w.early.delete(r.id);
          onFriendSignal(w, m);
        }
      }
    }

    function closeFriend(w, id) {
      const p = w.peers.get(id);
      if (!p) return;
      w.peers.delete(id);
      for (const a of p.asked.values()) a.reject(new Error('friend left'));
      p.asked.clear();
      try { p.pc.close(); } catch { /* closed */ }
    }

    function newFriend(w, id, sid) {
      closeFriend(w, id);
      const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
      const p = { id, sid, pc, dc: null, pending: [], asked: new Map(), nextId: 1, queue: Promise.resolve(), serving: new Set(), since: Date.now() };
      w.peers.set(id, p);
      pc.onicecandidate = (e) => { if (e.candidate) signal(id, sid, { kind: 'p-ice', candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState) && w.peers.get(id) === p) closeFriend(w, id);
      };
      return p;
    }

    function useChannel(w, p, dc) {
      p.dc = dc;
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = HIGH / 2;
      dc.onmessage = (e) => onFriendData(w, p, e.data);
      dc.onclose = () => { if (w.peers.get(p.id) === p) closeFriend(w, p.id); };
    }

    function offerFriend(w, id) {
      const p = newFriend(w, id, crypto.randomUUID());
      useChannel(w, p, p.pc.createDataChannel('share', { ordered: true }));
      p.pc.createOffer()
        .then((o) => p.pc.setLocalDescription(o))
        .then(() => signal(id, p.sid, { kind: 'p-offer', sdp: p.pc.localDescription.sdp }))
        .catch(() => closeFriend(w, id));
    }

    function onFriendSignal(w, m) {
      if (m.kind === 'p-offer') {
        if (!goodSdp(m.sdp) || window.WatchPartyCallUtil.isCaller(opts.myId, m.from)) return;
        // the offer can beat the host's list: keep it until they are on it
        if (!listed(w, m.from)) { if (w.early.size < MAX_VIEWERS) w.early.set(m.from, m); return; }
        const p = newFriend(w, m.from, m.sid);
        p.pc.ondatachannel = (e) => useChannel(w, p, e.channel);
        p.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp })
          .then(() => { flushIce(p); return p.pc.createAnswer(); })
          .then((a) => p.pc.setLocalDescription(a))
          .then(() => signal(p.id, p.sid, { kind: 'p-answer', sdp: p.pc.localDescription.sdp }))
          .catch(() => closeFriend(w, p.id));
        return;
      }
      const p = w.peers.get(m.from);
      if (!p || p.sid !== m.sid) return;
      if (m.kind === 'p-ice') return addIce(p, m.candidate);
      if (m.kind === 'p-answer' && goodSdp(m.sdp)) {
        p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).then(() => flushIce(p)).catch(() => closeFriend(w, p.id));
      }
    }

    function askFriend(w, friendId, i) {
      return new Promise((resolve, reject) => {
        const p = w.peers.get(friendId);
        if (!p || !p.dc || p.dc.readyState !== 'open') return reject(new Error('not connected'));
        const id = p.nextId++;
        const r = R.pieceRange(i, w.info.size);
        const a = { data: new Uint8Array(r.end - r.start + 1), got: 0, t0: 0 };
        const end = (err) => {
          clearTimeout(a.ack);
          clearTimeout(a.all);
          if (!p.asked.delete(id)) return;
          if (!err) return resolve({ data: a.data, rate: a.got / Math.max(0.001, (performance.now() - a.t0) / 1000) });
          if (p.dc.readyState === 'open') p.dc.send(JSON.stringify({ t: 'cancel', id }));
          reject(err);
        };
        a.end = end;
        a.reject = end;
        a.ack = setTimeout(() => end(new Error('no answer')), PEER_ACK_MS);
        a.all = setTimeout(() => end(new Error('too slow')), PEER_PIECE_MS);
        p.asked.set(id, a);
        p.dc.send(JSON.stringify({ t: 'piece', id, i }));
      });
    }

    function onFriendData(w, p, data) {
      if (w.stopped) return;
      if (typeof data === 'string') {
        if (data.length > 200) return;
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (!msg || !P.isId(msg.id)) return;
        if (msg.t === 'ack') {
          const a = p.asked.get(msg.id);
          if (a) { clearTimeout(a.ack); a.t0 = performance.now(); }
        } else if (msg.t === 'cancel') {
          p.serving.delete(msg.id);
        } else if (msg.t === 'piece') serveFriend(w, p, msg);
        return;
      }
      const f = P.decodeFrame(data);
      const a = f && p.asked.get(f.id);
      if (!a) return;
      if (f.type === P.DATA) {
        if (!a.t0) a.t0 = performance.now();
        if (a.got + f.payload.byteLength > a.data.byteLength) return a.end(new Error('too much'));
        a.data.set(f.payload, a.got);
        a.got += f.payload.byteLength;
        w.rx += f.payload.byteLength;
        w.friendRx += f.payload.byteLength;
      } else a.end(f.type === P.END && a.got === a.data.byteLength ? null : new Error('friend could not send that'));
    }

    // Pieces are fetched side by side but sent one after the other.
    function serveFriend(w, p, msg) {
      const bad = !helps() || !Number.isSafeInteger(msg.i) || msg.i < 0 || msg.i >= R.pieceCount(w.info.size) || p.serving.size >= PEER_QUEUE;
      const open = () => w.peers.get(p.id) === p && p.dc.readyState === 'open';
      if (bad) { if (open()) p.dc.send(P.encodeFrame(msg.id, P.ERROR)); return; }
      p.serving.add(msg.id);
      p.dc.send(JSON.stringify({ t: 'ack', id: msg.id }));
      const got = w.swarm.forFriend(msg.i);
      got.catch(() => {});
      p.queue = p.queue.then(async () => {
        if (!open() || !p.serving.has(msg.id)) return;
        try {
          const bytes = await got;
          for (let off = 0; off < bytes.byteLength; off += P.CHUNK) {
            await waitDrain(p.dc);
            if (!open() || !p.serving.has(msg.id)) return;
            p.dc.send(P.encodeFrame(msg.id, P.DATA, bytes.subarray(off, Math.min(bytes.byteLength, off + P.CHUNK))));
          }
          if (open()) p.dc.send(P.encodeFrame(msg.id, P.END));
        } catch {
          if (open()) p.dc.send(P.encodeFrame(msg.id, P.ERROR));
        } finally {
          p.serving.delete(msg.id);
        }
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
        dc.onmessage = (ev) => (typeof ev.data === 'string' ? onRoster(w, ev.data) : onFrame(w, ev.data));
        dc.onclose = () => onDrop(w, pc);
        dc.onopen = () => onOpen(w, pc);
        if (dc.readyState === 'open') onOpen(w, pc);
      };
      pc.onicecandidate = (e) => { if (e.candidate && w.pc === pc) signal(w.hostId, sid, { kind: 'ice', candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) onDrop(w, pc); };
      if (!w.swarm) setUpSharing(w);
      signal(w.hostId, sid, { kind: 'want', size: w.info.size, name: w.info.name, relay: helps() });
    }

    function onOpen(w, pc) {
      if (w.stopped || w.pc !== pc || w.open) return;
      w.open = true;
      w.everOpened = true;
      w.retries = 0;
      clearTimeout(w.openTimer);
      if (w.firstResult) { const f = w.firstResult; w.firstResult = null; f(true); }
      for (const id of w.reqs.keys()) sendGet(w, id); // anything that was waiting (or cut off) goes again
      for (const id of w.own.keys()) sendOwn(w, id);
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
      for (const id of w.reqs.keys()) w.order.fail(id, text);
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
      if (!f) return;
      const own = w.own.get(f.id);
      if (own) return onOwnFrame(w, f.id, own, f);
      const r = w.reqs.get(f.id);
      if (!r) return; // already cancelled
      if (f.type === P.DATA) {
        r.got += f.payload.byteLength;
        w.rx += f.payload.byteLength;
        w.order.push(f.id, f.payload.slice()); // copy: the message buffer is bigger than this piece
      } else if (f.type === P.END) {
        w.reqs.delete(f.id);
        w.order.done(f.id);
      } else {
        w.reqs.delete(f.id);
        w.order.fail(f.id, new TextDecoder().decode(f.payload) || 'the host could not send that');
      }
    }

    function stopWatching() {
      const w = watch;
      if (!w) return;
      w.stopped = true;
      watch = null;
      clearTimeout(w.openTimer);
      clearInterval(w.shareTimer);
      if (w.order) w.order.clear();
      for (const id of [...w.peers.keys()]) closeFriend(w, id);
      for (const r of w.own.values()) r.reject(new Error('stream stopped'));
      w.own.clear();
      if (w.firstResult) { const f = w.firstResult; w.firstResult = null; f(false); }
      try { if (w.pc) w.pc.close(); } catch { /* closed */ }
    }

    // mpv (through the main process) wants these bytes / no longer wants them
    api.onStreamGet(({ id, start, end }) => {
      const w = watch;
      if (!w) return api.streamFail(id, 'not connected to a host');
      w.order.add(id);
      // on my own, ask the host for exactly this range; with friends, work in shared pieces
      if (w.roster.length < 2) {
        w.reqs.set(id, { start, end, got: 0 });
        if (w.open) sendGet(w, id);
        return;
      }
      w.swarm.read(start, end, (data) => w.order.push(id, data), () => watch !== w || !w.order.has(id))
        .then(() => w.order.done(id))
        .catch((e) => w.order.fail(id, e.message));
    });
    api.onStreamCancel((id) => {
      const w = watch;
      if (!w) return;
      const asked = w.reqs.delete(id);
      w.order.cancel(id);
      if (!asked) return;
      if (w.dc && w.dc.readyState === 'open') w.dc.send(JSON.stringify({ t: 'cancel', id }));
    });

    // ================= setup messages =================
    function onSignal(m) {
      if (!m || m.to !== opts.myId || typeof m.from !== 'string' || typeof m.sid !== 'string' || typeof m.kind !== 'string') return;
      if (m.kind === 'want') return onWant(m);
      if (m.kind.startsWith('p-')) return watch && watch.swarm && helps() ? onFriendSignal(watch, m) : undefined;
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
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      if (ticks % 3 === 0) sendRoster();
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
        const friends = w.friendRx - w.lastFriends;
        w.lastFriends = w.friendRx;
        opts.onGuestStats({ rate, friends, connected: w.open, reconnecting: w.reconnecting });
      }
    }, 1000);

    const handle = {
      setShare,
      onSignal,
      startWatching,
      stopWatching,
      isWatching: () => !!watch,
      // Where the guest's bytes came from, and who it shares with (used by the tests).
      sharing: () => (watch && watch.swarm ? { ...watch.swarm.stats, rx: watch.rx, friendRx: watch.friendRx, roster: watch.roster, links: [...watch.peers.values()].filter((p) => p.dc && p.dc.readyState === 'open').length } : null),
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
