'use strict';
// Direct sync: one WebRTC data channel between the host and each friend. Play, pause, seek and media
// updates travel over it; Supabase only carries the two setup messages, and takes over again for
// anyone whose direct connection is not up.
(() => {
  const RETRY_MS = [3000, 8000, 20000, 60000]; // then give up until that person rejoins
  const OPEN_TIMEOUT_MS = 15000;
  const GATHER_MS = 2000;
  const MAX_MESSAGE = 10000;

  function create(opts) {
    // opts: { myId, isHost, members(), iceServers, signal(payload), onMessage(fromId, event, payload), onChange() }
    const links = new Map(); // other person's id -> link
    const tries = new Map(); // friend side: host id -> failed attempts

    const isOpen = (id) => {
      const l = links.get(id);
      return !!l && !!l.dc && l.dc.readyState === 'open' && l.pc.connectionState === 'connected';
    };

    function drop(id) {
      const l = links.get(id);
      if (!l) return;
      links.delete(id);
      clearTimeout(l.timer);
      l.pc.onconnectionstatechange = null;
      try { l.pc.close(); } catch { /* already closed */ }
      opts.onChange();
    }

    function newLink(id, sid) {
      const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
      const l = { id, sid, pc, dc: null, timer: null };
      links.set(id, l);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') return lost(l);
        opts.onChange();
      };
      l.timer = setTimeout(() => { if (!isOpen(id)) lost(l); }, OPEN_TIMEOUT_MS);
      return l;
    }

    function wire(l, dc) {
      l.dc = dc;
      dc.onopen = () => {
        clearTimeout(l.timer);
        tries.delete(l.id);
        opts.onChange();
      };
      dc.onclose = () => lost(l);
      dc.onmessage = (e) => {
        if (links.get(l.id) !== l || typeof e.data !== 'string' || e.data.length > MAX_MESSAGE) return;
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m && typeof m.e === 'string') opts.onMessage(l.id, m.e, m.p);
      };
    }

    // The friend reconnects; the host just waits for the next offer.
    function lost(l) {
      if (links.get(l.id) !== l) return;
      drop(l.id);
      if (opts.isHost) return;
      const n = tries.get(l.id) || 0;
      tries.set(l.id, n + 1);
      if (n < RETRY_MS.length) setTimeout(refresh, RETRY_MS[n]);
    }

    // Both sides send one message with all their network addresses in it, instead of a trickle.
    async function gathered(pc) {
      if (pc.iceGatheringState === 'complete') return;
      await new Promise((resolve) => {
        const done = () => { if (pc.iceGatheringState === 'complete') resolve(); };
        pc.addEventListener('icegatheringstatechange', done);
        setTimeout(resolve, GATHER_MS);
      });
    }

    async function describe(l) {
      await l.pc.setLocalDescription();
      await gathered(l.pc);
      if (links.get(l.id) === l) opts.signal({ to: l.id, from: opts.myId, sid: l.sid, description: l.pc.localDescription });
    }

    async function connectTo(id) {
      const l = newLink(id, crypto.randomUUID());
      wire(l, l.pc.createDataChannel('sync', { ordered: true }));
      try { await describe(l); } catch { lost(l); }
    }

    // Follow the room's presence list: connect to a host that appeared, forget people who left.
    function refresh() {
      const members = opts.members();
      const present = new Set(members.map((m) => m.id));
      for (const id of [...links.keys()]) if (!present.has(id)) drop(id);
      for (const id of [...tries.keys()]) if (!present.has(id)) tries.delete(id);
      if (opts.isHost) return;
      const host = members.find((m) => m.host && m.id !== opts.myId);
      if (host && !links.has(host.id) && (tries.get(host.id) || 0) <= RETRY_MS.length) connectTo(host.id);
    }

    async function onSignal(msg) {
      if (!msg || msg.to !== opts.myId || typeof msg.from !== 'string' || typeof msg.sid !== 'string') return;
      const d = msg.description;
      if (!d) return;
      try {
        if (opts.isHost && d.type === 'offer') {
          drop(msg.from); // they came back: replace the old connection
          const l = newLink(msg.from, msg.sid);
          l.pc.ondatachannel = (e) => wire(l, e.channel);
          await l.pc.setRemoteDescription(d);
          await describe(l);
        } else if (!opts.isHost && d.type === 'answer') {
          const l = links.get(msg.from);
          if (l && l.sid === msg.sid) await l.pc.setRemoteDescription(d);
        }
      } catch (err) {
        console.warn('direct sync setup failed', err);
      }
    }

    function send(id, event, payload) {
      if (!isOpen(id)) return false;
      try {
        links.get(id).dc.send(JSON.stringify({ e: event, p: payload }));
        return true;
      } catch {
        return false;
      }
    }

    return { refresh, onSignal, send, isOpen };
  }

  window.WatchPartyDirect = { create };
})();
