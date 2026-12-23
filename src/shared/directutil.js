'use strict';
// Pure helpers for the direct (WebRTC) sync connection.
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyDirectUtil = factory();
})(this, () => {
  // How the host sends an update. Never twice: either everyone gets it directly, or everyone gets it
  // through Supabase. With no friends in the room there is nothing to send.
  function hostRoute(guestIds, isOpen) {
    if (!guestIds.length) return 'none';
    return guestIds.every((id) => isOpen(id)) ? 'direct' : 'cloud';
  }

  // Run at once, then at most once per "ms", always ending with the newest value (seek bar dragging).
  function throttle(fn, ms, clock = { now: () => Date.now(), later: (f, t) => setTimeout(f, t) }) {
    let last = -Infinity;
    let waiting = false;
    let value;
    return (v) => {
      value = v;
      if (waiting) return;
      const wait = last + ms - clock.now();
      if (wait <= 0) {
        last = clock.now();
        fn(value);
        return;
      }
      waiting = true;
      clock.later(() => {
        waiting = false;
        last = clock.now();
        fn(value);
      }, wait);
    };
  }

  return { hostRoute, throttle };
});
