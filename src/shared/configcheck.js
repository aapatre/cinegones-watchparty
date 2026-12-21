'use strict';
// Checks the Supabase settings before the app uses them or an installer bakes them in.
// The app only ever needs the *publishable* (anon) key. A secret / service_role key must never be
// shipped inside an app or an installer, so it is refused here, in the app itself and at build time.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyConfigCheck = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // 'publishable' | 'secret' | 'invalid'
  function keyKind(key) {
    if (typeof key !== 'string' || !key.trim()) return 'invalid';
    key = key.trim();
    if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return 'publishable';
    if (/^sb_secret_/.test(key)) return 'secret';
    const parts = key.split('.');
    if (parts.length === 3) {
      try {
        const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const json = typeof Buffer !== 'undefined' ? Buffer.from(b64, 'base64').toString('utf8') : atob(b64);
        const role = JSON.parse(json).role;
        if (role === 'anon') return 'publishable';
        if (role === 'service_role') return 'secret';
      } catch { /* not a token we understand */ }
    }
    return 'invalid';
  }

  function validUrl(url) {
    return typeof url === 'string' && /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url.trim());
  }

  // A list of things that are wrong (empty = fine), phrased for the person who has to fix them.
  function problems(cfg) {
    const out = [];
    if (!cfg || typeof cfg !== 'object') return ['The settings file is empty or not valid JSON.'];
    if (!cfg.supabaseUrl || String(cfg.supabaseUrl).startsWith('https://YOUR-')) out.push('supabaseUrl is missing: put your project URL (https://<ref>.supabase.co) in config.json.');
    else if (!validUrl(cfg.supabaseUrl)) out.push('supabaseUrl should look like https://<project-ref>.supabase.co.');
    const kind = keyKind(cfg.supabaseAnonKey);
    if (!cfg.supabaseAnonKey || String(cfg.supabaseAnonKey).startsWith('YOUR-')) out.push('supabaseAnonKey is missing: put your publishable key in config.json.');
    else if (kind === 'secret') out.push('supabaseAnonKey holds a SECRET key. Never use that in the app: use the publishable (anon) key from Supabase > Project Settings > API Keys.');
    else if (kind === 'invalid') out.push('supabaseAnonKey is not a publishable key (it should start with sb_publishable_ or be the legacy anon JWT).');
    return out;
  }

  return { keyKind, validUrl, problems };
});
