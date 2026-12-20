// Pure sync logic: decides how a guest should correct its player to follow the host.
// Works both in Node (require) and in the renderer (<script> -> window.WatchPartySync).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartySync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULTS = {
    pausedThreshold: 0.1, // seconds: when paused, snap if off by more than this
    softThreshold: 0.3, // seconds: below this, ignore drift
    hardThreshold: 2, // seconds: above this, seek instead of nudging speed
    nudge: 0.05, // +/-5% playback speed to catch up or fall back
  };

  // local/remote: { pos: seconds|null, pause: boolean, speed: number }
  // returns the minimal set of changes: { pause?, seek?, speed? }
  function computeAction(local, remote, options) {
    const o = Object.assign({}, DEFAULTS, options);
    const action = {};
    if (local.pos == null || remote.pos == null) return action;

    if (local.pause !== remote.pause) action.pause = remote.pause;

    const diff = remote.pos - local.pos; // > 0 means we are behind the host
    const abs = Math.abs(diff);
    let wantedSpeed = remote.speed;

    if (remote.pause) {
      if (abs > o.pausedThreshold) action.seek = remote.pos;
    } else if (abs > o.hardThreshold) {
      action.seek = remote.pos;
    } else if (abs > o.softThreshold) {
      wantedSpeed = remote.speed * (diff > 0 ? 1 + o.nudge : 1 - o.nudge);
    }

    if (Math.abs(wantedSpeed - local.speed) > 0.001) action.speed = wantedSpeed;
    return action;
  }

  return { computeAction, DEFAULTS };
});
