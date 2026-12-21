'use strict';
// Small pure helpers for video chat, shared by the main process (config check) and the page.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyCallUtil = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Everyone sends a copy of their camera to every friend, so more people means more upload.
  const MAX_PEOPLE = 6;

  // Free public STUN lets most home networks connect directly. Add TURN relays in config.json
  // ("iceServers") for the ones that cannot.
  const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

  // For every pair of people exactly one is the "caller" (smaller id): only the caller ever sends
  // an offer, the other side only answers. That rules out both sides offering at once.
  const isCaller = (myId, otherId) => String(myId) < String(otherId);

  // Camera bitrate per connection in bits/s. One copy goes to each friend, so shrink as the group grows.
  function videoBitrate(remotePeers) {
    if (remotePeers <= 1) return 1200000;
    if (remotePeers === 2) return 800000;
    if (remotePeers === 3) return 550000;
    return 400000;
  }

  // Keeps only well-formed STUN/TURN entries from config.json. A TURN server needs credentials.
  function validIceServers(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const s of list.slice(0, 8)) {
      if (!s || typeof s !== 'object') continue;
      const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => typeof u === 'string' && u.length < 200 && /^(stun|turn|turns):[^\s]+$/i.test(u));
      if (!urls.length) continue;
      const entry = { urls };
      if (urls.some((u) => /^turns?:/i.test(u))) {
        if (typeof s.username !== 'string' || typeof s.credential !== 'string') continue;
        entry.username = s.username;
        entry.credential = s.credential;
      }
      out.push(entry);
    }
    return out;
  }

  // Speaker view: which tile gets the big picture. Whoever spoke most recently; if nobody has spoken
  // yet, the current one stays, else the first. candidates: [{ id, lastSpoke }] (ms timestamps, 0 = never).
  function pickMain(candidates, currentId) {
    if (!Array.isArray(candidates) || !candidates.length) return null;
    let best = null;
    for (const c of candidates) if (c.lastSpoke > 0 && (!best || c.lastSpoke > best.lastSpoke)) best = c;
    if (best) return best.id;
    return candidates.some((c) => c.id === currentId) ? currentId : candidates[0].id;
  }

  const LAYOUTS = ['stack', 'speaker', 'grid'];
  const DEFAULT_LAYOUT = 'stack';
  const validLayout = (name) => (LAYOUTS.includes(name) ? name : DEFAULT_LAYOUT);

  return { MAX_PEOPLE, DEFAULT_ICE, isCaller, videoBitrate, validIceServers, pickMain, LAYOUTS, DEFAULT_LAYOUT, validLayout };
});
