'use strict';
// Rules for subtitle files: which kinds are accepted, how names are cleaned, and what may be
// shared with the room. Used by the main process (reads/writes files) and the page (validates
// what friends send).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartySubs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const EXTENSIONS = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'sup'];
  const MAX_FILE = 10 * 1024 * 1024; // the most we will load into the player
  const MAX_SHARE = 150 * 1024; // the most we send to the room (a broadcast message is limited to 256 KB)
  const MAX_B64 = Math.ceil(MAX_SHARE / 3) * 4 + 4;

  const extOf = (name) => {
    const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  };
  const validExt = (name) => EXTENSIONS.includes(extOf(name));

  // A safe file name: no folders, no odd characters, never empty, keeps its extension.
  function cleanName(name) {
    let base = String(name || '').split(/[\\/]/).pop().replace(/[^\w .()\-\[\]]/g, '_').replace(/^[. ]+/, '').slice(0, 80);
    if (!base) base = 'subtitles';
    return base;
  }

  // What a friend sends: { name, data } with data = base64 of the file.
  function validShare(p) {
    return !!p && typeof p === 'object' && typeof p.name === 'string' && p.name.length <= 200 && validExt(p.name) &&
      typeof p.data === 'string' && p.data.length > 0 && p.data.length <= MAX_B64 && /^[A-Za-z0-9+/]+={0,2}$/.test(p.data);
  }

  return { EXTENSIONS, MAX_FILE, MAX_SHARE, MAX_B64, extOf, validExt, cleanName, validShare };
});
