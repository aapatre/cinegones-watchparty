'use strict';
// An invite from someone who uses their own server: it carries the room code and the server, so
// friends have nothing to set up. Looks like CG1:ROOM1:projectref:publishable-key
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./configcheck.js'));
  else root.WatchPartyInvite = factory(root.WatchPartyConfigCheck);
})(this, (Check) => {
  const PATTERN = /CG1:([A-Z0-9]{5}):([a-z0-9-]{1,63}):([A-Za-z0-9_.-]{10,600})/;

  const refOf = (url) => {
    const m = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/i.exec(String(url || '').trim());
    return m ? m[1].toLowerCase() : null;
  };

  // null when the settings must not be handed to anyone (not a publishable key, odd address).
  function make(code, url, key) {
    const ref = refOf(url);
    if (!ref || Check.keyKind(key) !== 'publishable') return null;
    const invite = `CG1:${code}:${ref}:${String(key).trim()}`;
    return PATTERN.test(invite) ? invite : null;
  }

  // Finds an invite anywhere in the pasted text, so pasting the whole message works too.
  function parse(text) {
    const m = PATTERN.exec(String(text || ''));
    if (!m) return null;
    const key = m[3].replace(/\.+$/, ''); // a full stop typed after it
    if (Check.keyKind(key) !== 'publishable') return null;
    return { code: m[1], server: { supabaseUrl: `https://${m[2]}.supabase.co`, supabaseAnonKey: key } };
  }

  return { make, parse, refOf };
});
