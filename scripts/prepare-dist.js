'use strict';
// Runs before the installer is built (npm run dist). Reads config.json, refuses anything unsafe
// and writes build/baked-config.json: only the settings a friend's copy needs (project URL,
// publishable key, optional relay servers). The installer then carries that file, so friends
// don't have to set anything up. Your own mpvPath etc. stay on your PC.
const fs = require('node:fs');
const path = require('node:path');
const { problems } = require('../src/shared/configcheck');
const { validIceServers } = require('../src/shared/callutil');

const root = path.join(__dirname, '..');
const src = path.join(root, 'config.json');
const out = path.join(root, 'build', 'baked-config.json');

function fail(lines) {
  console.error('\nCannot build the installer:\n  - ' + lines.join('\n  - ') + '\n');
  process.exit(1);
}

// A generic build (a public release made in CI) carries no project settings at all.
if (process.env.WP_GENERIC_BUILD === '1') {
  fs.rmSync(out, { force: true });
  console.log('Generic build: no Supabase settings are baked in. The app asks for them on first start.');
  process.exit(0);
}

let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(src, 'utf8'));
} catch (err) {
  fail([`config.json could not be read (${err.message}). Copy config.example.json to config.json and fill it in.`]);
}
const bad = problems(cfg);
if (bad.length) fail(bad);

const baked = { supabaseUrl: cfg.supabaseUrl.trim(), supabaseAnonKey: cfg.supabaseAnonKey.trim() };
const ice = validIceServers(cfg.iceServers);
if (ice.length) baked.iceServers = ice;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(baked, null, 2) + '\n');
console.log(`Baked settings written (${Object.keys(baked).join(', ')}). Project: ${baked.supabaseUrl}`);
console.log(process.env.CSC_LINK
  ? 'Code signing: certificate found (CSC_LINK), the installer will be signed.'
  : 'Code signing: no certificate (CSC_LINK not set), the installer will be UNSIGNED. See README, "Code signing".');
if (ice.length) console.log('Note: relay (TURN) credentials are included. Anyone who gets the installer can read them.');
