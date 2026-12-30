'use strict';
// Friends passing the host's film on to each other.
//
// The file is cut into pieces. Every piece has one "owner" among the friends who are sharing: the
// owner gets it from the host and the others get it from the owner, so the host uploads each piece
// about once instead of once per friend. How many pieces someone owns follows how fast they have
// been uploading, and someone with little upload to spare owns none (they only receive).
// Anything a friend cannot deliver comes straight from the host, as before.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyRelay = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const PIECE = 1024 * 1024;
  const CACHE_PIECES = 128; // kept in memory to pass on
  const WINDOW = 4; // pieces fetched at once for one request
  const MIN_RATE = 150 * 1024; // bytes/s: below this a friend is not asked to pass anything on
  const MIN_WEIGHT = 0.1;
  const STRIKES = 3;
  const BAN_MS = 30000;
  const REPORT_TTL_MS = 60000; // old measurements are forgotten, so a friend gets another chance

  const pieceCount = (size) => Math.ceil(size / PIECE);
  const pieceRange = (i, size) => ({ start: i * PIECE, end: Math.min(size, (i + 1) * PIECE) - 1 });

  // Who fetches piece i from the host? roster: [{ id, w }], the same list on every PC.
  function owner(i, roster) {
    const list = roster.filter((r) => r.w > 0).sort((a, b) => (a.id < b.id ? -1 : 1));
    const total = list.reduce((n, r) => n + r.w, 0);
    if (!total) return null;
    // the golden ratio spreads neighbouring pieces evenly over the weights
    let at = ((i * 0.6180339887498949) % 1) * total;
    for (const r of list) {
      at -= r.w;
      if (at < 0) return r.id;
    }
    return list[list.length - 1].id;
  }

  // Host side: turn what friends measured into shares.
  // ids: friends who share. reports: Map(reporter -> { at, low, rates: { friend: bytes per second } })
  function weights(ids, reports, now) {
    const fresh = [...reports].filter(([, r]) => now - r.at < REPORT_TTL_MS);
    const best = new Map();
    for (const [, r] of fresh) {
      for (const [id, rate] of Object.entries(r.rates)) {
        if (Number.isFinite(rate) && rate >= 0) best.set(id, Math.max(rate, best.get(id) || 0));
      }
    }
    const top = Math.max(0, ...ids.map((id) => best.get(id) || 0));
    return ids.map((id) => {
      const own = reports.get(id);
      // their own film is about to stall: let them only receive for now
      if (own && own.low && now - own.at < 10000) return { id, w: 0 };
      if (!best.has(id)) return { id, w: 1 }; // not measured yet
      const rate = best.get(id);
      if (rate < MIN_RATE) return { id, w: 0 };
      return { id, w: Math.round(Math.max(MIN_WEIGHT, rate / top) * 100) / 100 };
    });
  }

  // The local web server writes data in the order it arrives, so requests must be answered oldest
  // first even when a later one is ready sooner.
  function inOrder({ chunk, done, fail }) {
    const queue = new Map(); // request id -> { held: [], end: null }
    function flush() {
      for (const [id, q] of queue) {
        for (const c of q.held.splice(0)) chunk(id, c);
        if (!q.end) return;
        queue.delete(id);
        if (q.end.error) fail(id, q.end.error);
        else done(id);
      }
    }
    const head = () => queue.keys().next().value;
    return {
      add(id) { queue.set(id, { held: [], end: null }); },
      has: (id) => queue.has(id),
      push(id, data) {
        const q = queue.get(id);
        if (!q) return;
        if (head() === id) chunk(id, data);
        else q.held.push(data);
      },
      done(id) { const q = queue.get(id); if (q) { q.end = {}; flush(); } },
      fail(id, error) { const q = queue.get(id); if (q) { q.end = { error: error || 'stream failed' }; flush(); } },
      cancel(id) { if (queue.delete(id)) flush(); },
      clear() { queue.clear(); },
    };
  }

  // One friend's view of the sharing.
  //   hostPiece(i), hostHash(i)  -> Promise of the piece / its SHA-256, from the host
  //   peerPiece(friend, i)       -> Promise of { data, rate } from a friend
  //   digest(data)               -> Promise of the SHA-256
  //   roster()                   -> [{ id, w }] friends sharing right now, including me
  //   reachable(friend)          -> is there an open connection to them?
  function swarm({ self, size, hostPiece, hostHash, peerPiece, digest, roster, reachable, now = Date.now }) {
    const cache = new Map();
    const fromHostNow = new Map();
    const wanted = new Map();
    const peers = new Map(); // friend id -> { rate, strikes, until }
    const stats = { host: 0, friends: 0 };

    const peer = (id) => {
      if (!peers.has(id)) peers.set(id, { rate: null, strikes: 0, until: 0 });
      return peers.get(id);
    };
    function keep(i, data) {
      cache.delete(i);
      cache.set(i, data);
      while (cache.size > CACHE_PIECES) cache.delete(cache.keys().next().value);
    }
    function once(map, i, make) {
      if (!map.has(i)) map.set(i, make().finally(() => map.delete(i)));
      return map.get(i);
    }
    const length = (i) => { const r = pieceRange(i, size); return r.end - r.start + 1; };
    const same = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);

    function viaHost(i) {
      return once(fromHostNow, i, async () => {
        const data = await hostPiece(i);
        if (data.byteLength !== length(i)) throw new Error('The host sent a short piece');
        stats.host += data.byteLength;
        keep(i, data);
        return data;
      });
    }

    async function viaFriend(id, i) {
      const p = peer(id);
      try {
        const [got, hash] = await Promise.all([peerPiece(id, i), hostHash(i)]);
        if (got.data.byteLength !== length(i) || !same(await digest(got.data), hash)) throw new Error('bad piece');
        p.rate = p.rate === null ? got.rate : p.rate * 0.7 + got.rate * 0.3;
        p.strikes = 0;
        stats.friends += got.data.byteLength;
        keep(i, got.data);
        return got.data;
      } catch {
        p.strikes += 1;
        if (p.strikes >= STRIKES) {
          p.strikes = 0;
          p.until = now() + BAN_MS;
          p.rate = 0;
        }
        return viaHost(i);
      }
    }

    // A piece for my own player.
    function piece(i) {
      if (cache.has(i)) return Promise.resolve(cache.get(i));
      return once(wanted, i, () => {
        const who = owner(i, roster());
        if (who && who !== self && reachable(who) && peer(who).until <= now()) return viaFriend(who, i);
        return viaHost(i);
      });
    }

    return {
      piece,
      // A piece for a friend: never asks another friend, so two PCs can't wait on each other.
      forFriend: (i) => (cache.has(i) ? Promise.resolve(cache.get(i)) : viaHost(i)),
      rates: () => Object.fromEntries([...peers].filter(([, p]) => p.rate !== null).map(([id, p]) => [id, Math.round(p.rate)])),
      stats,
      // Bytes start..end for the player, handed over in order.
      async read(start, end, push, cancelled) {
        const first = Math.floor(start / PIECE);
        const last = Math.floor(end / PIECE);
        const ahead = new Map();
        for (let i = first; i <= last; i += 1) {
          for (let k = i; k <= Math.min(last, i + WINDOW - 1); k += 1) {
            if (ahead.has(k)) continue;
            const p = piece(k);
            p.catch(() => {}); // handled when its turn comes
            ahead.set(k, p);
          }
          const data = await ahead.get(i);
          ahead.delete(i);
          if (cancelled()) return;
          const base = i * PIECE;
          push(data.slice(Math.max(0, start - base), Math.min(data.byteLength, end - base + 1)));
        }
      },
    };
  }

  return { PIECE, CACHE_PIECES, MIN_RATE, BAN_MS, REPORT_TTL_MS, pieceCount, pieceRange, owner, weights, inOrder, swarm };
});
