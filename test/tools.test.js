'use strict';
// Tests for the installer module. Downloads are served from a local HTTP server; nothing real is fetched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const tools = require('../src/main/tools');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wp-tools-'));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });

function serve(routes) {
  const server = http.createServer((req, res) => {
    const r = routes[req.url];
    if (!r) return res.writeHead(404).end();
    if (r.redirect) return res.writeHead(302, { Location: r.redirect }).end();
    res.writeHead(200, { 'Content-Length': r.body.length });
    res.end(r.body);
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })),
  );
}

// ---------- safety rules ----------
test('only official GitHub download hosts over https are allowed', () => {
  const ok = ['https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', 'https://github.com/yt-dlp/yt-dlp/releases/download/x/yt-dlp.exe', 'https://objects.githubusercontent.com/abc', 'https://release-assets.githubusercontent.com/x'];
  const bad = ['http://github.com/x', 'https://github.com.evil.com/x', 'https://evilgithub.com/x', 'https://evilgithubusercontent.com/x', 'https://example.com/yt-dlp.exe', 'ftp://github.com/x', 'not a url', 'https://api.github.com.attacker.io/'];
  for (const u of ok) assert.ok(tools.isAllowedUrl(u), u);
  for (const u of bad) assert.ok(!tools.isAllowedUrl(u), u);
});

test('parses SHA-256 checksum files', () => {
  const h1 = 'a'.repeat(64), h2 = 'b'.repeat(64);
  assert.equal(tools.parseSha256Sums(`${h1}  yt-dlp\n${h2} *yt-dlp.exe\n`, 'yt-dlp.exe'), h2);
  assert.equal(tools.parseSha256Sums(`${h1.toUpperCase()}\n`, 'whatever.zip'), h1, 'a bare hash applies to the one file');
  assert.equal(tools.parseSha256Sums(`${h1}  other.exe\n`, 'yt-dlp.exe'), null);
  assert.equal(tools.parseSha256Sums('garbage', 'x'), null);
});

// ---------- choosing what to download ----------
const fakeApi = (release) => async () => ({ ok: true, status: 200, json: async () => release, text: async () => '' });
const asset = (name, extra = {}) => ({ name, size: 1000, browser_download_url: `https://github.com/o/r/releases/download/t/${name}`, digest: `sha256:${'c'.repeat(64)}`, ...extra });

test('picks the right mpv build (not v3, not dev) and reads its version and checksum', async () => {
  const release = { tag_name: '20261210', assets: [asset('ffmpeg-x86_64-git-a08586ab6.7z'), asset('mpv-dev-x86_64-20261210-git-afd386480c.7z'), asset('mpv-x86_64-v3-20261210-git-afd386480c.7z'), asset('mpv-x86_64-20261210-git-afd386480c.7z')] };
  const plan = await tools.getPlan('mpv', { fetchFn: fakeApi(release) });
  assert.equal(plan.assetName, 'mpv-x86_64-20261210-git-afd386480c.7z');
  assert.equal(plan.version, '20261210');
  assert.equal(plan.sha256, 'c'.repeat(64));
});

test('yt-dlp and Deno: tag as version, right asset, strips the v', async () => {
  const y = await tools.getPlan('ytdlp', { fetchFn: fakeApi({ tag_name: '2026.12.12', assets: [asset('yt-dlp'), asset('yt-dlp.exe'), asset('SHA2-256SUMS')] }) });
  assert.equal(y.assetName, 'yt-dlp.exe');
  assert.equal(y.version, '2026.12.12');
  const d = await tools.getPlan('deno', { fetchFn: fakeApi({ tag_name: 'v2.9.9', assets: [asset('denort-x86_64-pc-windows-msvc.zip'), asset('deno-x86_64-pc-windows-msvc.zip'), asset('deno-x86_64-unknown-linux-gnu.zip')] }) });
  assert.equal(d.assetName, 'deno-x86_64-pc-windows-msvc.zip');
  assert.equal(d.version, '2.9.9');
});

test('without an API digest it falls back to the checksum file; with none it refuses', async () => {
  const hex = 'd'.repeat(64);
  const release = { tag_name: '1', assets: [asset('yt-dlp.exe', { digest: null }), asset('SHA2-256SUMS', { digest: null })] };
  const fetchFn = async (url) => (url.endsWith('releases/latest') ? { ok: true, json: async () => release } : { ok: true, url, text: async () => `${hex}  yt-dlp.exe\n` });
  assert.equal((await tools.getPlan('ytdlp', { fetchFn })).sha256, hex);
  const noSums = { tag_name: '1', assets: [asset('mpv-x86_64-20261210-git-abc123.7z', { digest: null })] };
  await assert.rejects(tools.getPlan('mpv', { fetchFn: fakeApi(noSums) }), /no checksum is published/);
  await assert.rejects(tools.getPlan('mpv', { fetchFn: fakeApi({ tag_name: '1', assets: [] }) }), /no Windows download/);
});

test('getPlans reports failures per tool instead of failing everything', async () => {
  const fetchFn = async (url) => (url.includes('yt-dlp') ? { ok: false, status: 500 } : { ok: true, json: async () => ({ tag_name: 'v2.0.0', assets: [asset('deno-x86_64-pc-windows-msvc.zip')] }) });
  const plans = await tools.getPlans(['ytdlp', 'deno'], { fetchFn });
  assert.match(plans[0].error, /500/);
  assert.equal(plans[1].plan.version, '2.0.0');
});

// ---------- finding tools ----------
test('lookup order: config path, then CinéGones copy, then PATH; test switch ignores the rest', () => {
  const dir = tmpDir(), sys = tmpDir();
  const win = { platform: 'win32' };
  try {
    // Point every well-known location at an empty temp folder so the real PC cannot leak in.
    const env = { WATCHPARTY_TOOLS_DIR: dir, Path: sys, ProgramFiles: dir, LOCALAPPDATA: dir, USERPROFILE: dir };
    assert.equal(tools.findTool('ytdlp', { env, ...win }).found, false);
    fs.writeFileSync(path.join(sys, 'yt-dlp.exe'), 'x');
    assert.deepEqual(tools.findTool('ytdlp', { env, ...win }), { found: true, path: path.join(sys, 'yt-dlp.exe'), source: 'system' });
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'yt-dlp.exe'), 'x');
    assert.equal(tools.findTool('ytdlp', { env, ...win }).source, 'managed', 'our own copy beats the one on PATH');
    const cfgMpv = path.join(sys, 'mine.exe');
    fs.writeFileSync(cfgMpv, 'x');
    assert.deepEqual(tools.findTool('mpv', { env, ...win, cfg: { mpvPath: cfgMpv } }), { found: true, path: cfgMpv, source: 'config' });
    assert.equal(tools.findTool('mpv', { env: { ...env, MPV_PATH: cfgMpv }, ...win }).source, 'config');
    // a bare "mpv" in config means "look on PATH", not an explicit file
    assert.equal(tools.findTool('mpv', { env, ...win, cfg: { mpvPath: 'mpv' } }).found, false);
    const only = { ...env, WATCHPARTY_MANAGED_ONLY: '1' };
    assert.equal(tools.findTool('ytdlp', { env: only, ...win }).source, 'managed');
    fs.rmSync(path.join(dir, 'bin', 'yt-dlp.exe'));
    assert.equal(tools.findTool('ytdlp', { env: only, ...win }).found, false, 'PATH is ignored in managed-only mode');
  } finally {
    rm(dir);
    rm(sys);
  }
});

test('on macOS the helpers are found on PATH or where Homebrew and Deno put them', () => {
  const home = tmpDir(), sys = tmpDir();
  try {
    const env = { HOME: home, PATH: sys };
    const mac = { platform: 'darwin' };
    fs.writeFileSync(path.join(sys, 'mpv'), 'x');
    assert.deepEqual(tools.findTool('mpv', { env, ...mac }), { found: true, path: path.join(sys, 'mpv'), source: 'system' });
    fs.mkdirSync(path.join(home, '.deno', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.deno', 'bin', 'deno'), 'x');
    const deno = tools.findTool('deno', { env: { HOME: home, PATH: '' }, ...mac });
    assert.equal(deno.found, true); // a Deno installed by Homebrew on this computer counts too
    assert.equal(tools.status({}, env, 'darwin').find((t) => t.id === 'mpv').source, 'system');
  } finally {
    rm(home);
    rm(sys);
  }
});

test('buildEnv puts the yt-dlp and Deno folders first on PATH (keeping the key spelling)', () => {
  const bin = path.join(path.sep, 't', 'bin');
  const system = path.join(path.sep, 'sys');
  const env = tools.buildEnv(
    { mpv: { found: true, path: path.join(path.sep, 'm', 'mpv') }, ytdlp: { found: true, path: path.join(bin, 'yt-dlp') }, deno: { found: true, path: path.join(bin, 'deno') } },
    { Path: system, Other: '1' },
  );
  assert.equal(env.Path, [bin, system].join(path.delimiter));
  assert.equal(env.PATH, undefined, 'no second PATH key that could shadow the first');
  assert.equal(env.Other, '1');
  assert.deepEqual(tools.buildEnv({ ytdlp: { found: false } }, { Path: 'x' }), { Path: 'x' });
});

// ---------- downloading ----------
test('download streams to disk, reports progress and verifies the checksum', async () => {
  const body = crypto.randomBytes(300000);
  const srv = await serve({ '/f.bin': { body } });
  const dir = tmpDir();
  try {
    const dest = path.join(dir, 'f.bin');
    const ticks = [];
    await tools.download(`${srv.base}/f.bin`, dest, { sha256: sha(body), isAllowed: () => true, onProgress: (r, t) => ticks.push([r, t]) });
    assert.deepEqual(fs.readFileSync(dest), body);
    assert.deepEqual(ticks.at(-1), [body.length, body.length]);
    assert.ok(!fs.existsSync(`${dest}.part`));
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('a download with the wrong checksum is discarded and leaves nothing behind', async () => {
  const srv = await serve({ '/f.bin': { body: Buffer.from('tampered') } });
  const dir = tmpDir();
  try {
    const dest = path.join(dir, 'f.bin');
    await assert.rejects(tools.download(`${srv.base}/f.bin`, dest, { sha256: sha(Buffer.from('original')), isAllowed: () => true }), /does not match its published checksum/);
    assert.deepEqual(fs.readdirSync(dir), [], 'no .part and no final file');
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('download refuses: no checksum, a non-official host, or a redirect away from one', async () => {
  const srv = await serve({ '/ok': { body: Buffer.from('x') }, '/redir': { redirect: '/evil' }, '/evil': { body: Buffer.from('x') } });
  const dir = tmpDir();
  try {
    const dest = path.join(dir, 'f');
    await assert.rejects(tools.download(`${srv.base}/ok`, dest, { isAllowed: () => true }), /without a checksum/);
    await assert.rejects(tools.download(`${srv.base}/ok`, dest, { sha256: sha(Buffer.from('x')) }), /not an official download address/);
    const allowOnlyOk = (u) => u.endsWith('/ok') || u.endsWith('/redir');
    await assert.rejects(tools.download(`${srv.base}/redir`, dest, { sha256: sha(Buffer.from('x')), isAllowed: allowOnlyOk }), /redirected away/);
    assert.ok(!fs.existsSync(dest));
  } finally {
    await srv.close();
    rm(dir);
  }
});

// ---------- installing ----------
const planFor = (id, assetName, body, srv) => ({ id, name: id, version: '9', assetName, url: `${srv.base}/${assetName}`, size: body.length, sha256: sha(body) });
const ctxFor = (dir, extra = {}) => ({ dir, isAllowed: () => true, check: async () => 'fake 1.0', ...extra });

test('installs a single .exe (yt-dlp) and records its version', async () => {
  const body = Buffer.from('yt-dlp-binary');
  const srv = await serve({ '/yt-dlp.exe': { body } });
  const dir = tmpDir();
  try {
    const events = [];
    const r = await tools.installTool(planFor('ytdlp', 'yt-dlp.exe', body, srv), ctxFor(dir, { onProgress: (e) => events.push(e.phase) }));
    assert.equal(r.ok, true);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'bin', 'yt-dlp.exe')), body);
    assert.equal(tools.readVersions(dir).ytdlp.version, '9');
    assert.deepEqual([...new Set(events)], ['download', 'install', 'check', 'done']);
    assert.ok(!fs.readdirSync(path.join(dir, '.tmp')).length, 'temporary files are cleaned up');
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('a failed or tampered update leaves the existing install untouched', async () => {
  const srv = await serve({ '/yt-dlp.exe': { body: Buffer.from('evil') } });
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'yt-dlp.exe'), 'OLD');
    const plan = planFor('ytdlp', 'yt-dlp.exe', Buffer.from('the real one'), srv); // checksum of something else
    await assert.rejects(tools.installTool(plan, ctxFor(dir)), /checksum/);
    assert.equal(fs.readFileSync(path.join(dir, 'bin', 'yt-dlp.exe'), 'utf8'), 'OLD');
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('installs mpv from an archive, replacing the old folder completely', async () => {
  const body = Buffer.from('fake-7z');
  const srv = await serve({ '/mpv-x86_64-20261210-git-abc.7z': { body } });
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'mpv'));
    fs.writeFileSync(path.join(dir, 'mpv', 'mpv.exe'), 'old');
    fs.writeFileSync(path.join(dir, 'mpv', 'stale.dll'), 'old');
    // the archive holds mpv one folder down; the installer must find it
    const run7z = async (_a, stage) => {
      fs.mkdirSync(path.join(stage, 'mpv-build'));
      fs.writeFileSync(path.join(stage, 'mpv-build', 'mpv.exe'), 'new');
      fs.writeFileSync(path.join(stage, 'mpv-build', 'fresh.dll'), 'new');
    };
    await tools.installTool(planFor('mpv', 'mpv-x86_64-20261210-git-abc.7z', body, srv), ctxFor(dir, { run7z }));
    assert.equal(fs.readFileSync(path.join(dir, 'mpv', 'mpv.exe'), 'utf8'), 'new');
    assert.ok(fs.existsSync(path.join(dir, 'mpv', 'fresh.dll')));
    assert.ok(!fs.existsSync(path.join(dir, 'mpv', 'stale.dll')), 'nothing of the old version is left');
    assert.ok(!fs.existsSync(path.join(dir, 'mpv.old')));
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('installs Deno from a zip into the shared bin folder; rejects an archive without the program', async () => {
  const body = Buffer.from('fake-zip');
  const srv = await serve({ '/deno-x86_64-pc-windows-msvc.zip': { body } });
  const dir = tmpDir();
  try {
    const plan = planFor('deno', 'deno-x86_64-pc-windows-msvc.zip', body, srv);
    await tools.installTool(plan, ctxFor(dir, { run7z: async (_a, stage) => fs.writeFileSync(path.join(stage, 'deno.exe'), 'deno!') }));
    assert.equal(fs.readFileSync(path.join(dir, 'bin', 'deno.exe'), 'utf8'), 'deno!');
    await assert.rejects(tools.installTool(plan, ctxFor(dir, { run7z: async () => {} })), /did not contain deno\.exe/);
    assert.equal(fs.readFileSync(path.join(dir, 'bin', 'deno.exe'), 'utf8'), 'deno!', 'the earlier install survives');
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('an installed program that does not start is reported as a failure', async () => {
  const body = Buffer.from('x');
  const srv = await serve({ '/yt-dlp.exe': { body } });
  const dir = tmpDir();
  try {
    const check = async () => { throw new Error('It was installed but does not start: boom'); };
    await assert.rejects(tools.installTool(planFor('ytdlp', 'yt-dlp.exe', body, srv), ctxFor(dir, { check })), /does not start/);
  } finally {
    await srv.close();
    rm(dir);
  }
});

test('installMany keeps going after one fails and honours cancel', async () => {
  const dir = tmpDir();
  try {
    const fetchFn = async (url) => (url.includes('yt-dlp') ? { ok: false, status: 503 } : { ok: false, status: 500 });
    const res = await tools.installMany(['ytdlp', 'deno'], { dir, fetchFn });
    assert.deepEqual(res.map((r) => r.ok), [false, false]);
    assert.match(res[0].error, /503/);
    const ac = new AbortController();
    ac.abort();
    const cancelled = await tools.installMany(['ytdlp'], { dir, fetchFn: async () => ({ ok: true, json: async () => ({ tag_name: '1', assets: [asset('yt-dlp.exe')] }) }), signal: ac.signal });
    assert.deepEqual(cancelled, [{ id: 'ytdlp', ok: false, error: 'Cancelled' }]);
  } finally {
    rm(dir);
  }
});

test('the bundled 7-Zip really unpacks an archive', { skip: process.platform !== 'win32' && 'only the Windows installer unpacks archives' }, async () => {
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.txt'), 'hello');
    const sz = require('7zip-bin').path7za;
    for (const ext of ['7z', 'zip']) {
      execFileSync(sz, ['a', path.join(dir, `t.${ext}`), path.join(dir, 'src', 'a.txt')], { stdio: 'ignore' });
      const out = path.join(dir, `out-${ext}`);
      await tools.runSevenZip(path.join(dir, `t.${ext}`), out);
      assert.equal(fs.readFileSync(path.join(out, 'a.txt'), 'utf8'), 'hello', ext);
    }
    await assert.rejects(tools.runSevenZip(path.join(dir, 'missing.7z'), path.join(dir, 'x')), /Could not unpack/);
  } finally {
    rm(dir);
  }
});

// ---------- keeping yt-dlp current ----------
test('yt-dlp auto-update: only our own copy, at most once a day', async () => {
  const dir = tmpDir();
  try {
    const env = { WATCHPARTY_TOOLS_DIR: dir };
    let calls = 0;
    const update = async () => { calls++; return { ok: true, version: '2' }; };
    assert.equal(await tools.maybeAutoUpdateYtdlp({ env, update }), null, 'not installed by us: leave it alone');
    assert.deepEqual(await tools.updateYtdlp({ env }), { ok: false, skipped: true, message: 'yt-dlp was not installed by CinéGones' });
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'yt-dlp.exe'), 'x');
    const day = 24 * 3600 * 1000;
    assert.deepEqual(await tools.maybeAutoUpdateYtdlp({ env, update, now: 5 * day }), { ok: true, version: '2' });
    assert.equal(calls, 1);
    fs.writeFileSync(path.join(dir, 'versions.json'), JSON.stringify({ lastYtdlpCheck: 5 * day }));
    assert.equal(await tools.maybeAutoUpdateYtdlp({ env, update, now: 5 * day + 1000 }), null, 'checked an hour ago: skip');
    assert.equal(calls, 1);
    await tools.maybeAutoUpdateYtdlp({ env, update, now: 7 * day });
    assert.equal(calls, 2);
    // a failed attempt is remembered too, so a bad network does not retry on every launch
    await tools.maybeAutoUpdateYtdlp({ env, update: async () => ({ ok: false, message: 'offline' }), now: 9 * day });
    assert.equal(tools.readVersions(dir).lastYtdlpCheck, 9 * day);
  } finally {
    rm(dir);
  }
});
