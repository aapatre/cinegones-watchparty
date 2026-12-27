'use strict';
// Finds, downloads and installs the helper programs CinéGones needs:
//   mpv    - plays the videos (any codec)
//   yt-dlp - lets mpv open YouTube and other web links
//   Deno   - the JavaScript runtime yt-dlp needs to read YouTube
// Everything lives in a per-user folder, so no administrator rights are needed and nothing is
// added to the system PATH. Downloads come only from official GitHub release URLs and are
// checked against the SHA-256 that GitHub publishes for every release file before they are used.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { execFile } = require('node:child_process');

const EXE = { mpv: 'mpv.exe', ytdlp: 'yt-dlp.exe', deno: 'deno.exe' };

const TOOLS = {
  mpv: {
    id: 'mpv',
    name: 'mpv',
    purpose: 'plays your videos (every codec)',
    required: true,
    repo: 'shinchiro/mpv-winbuild-cmake', // the Windows builds that mpv.io links to
    kind: '7z',
    pick: (a) => /^mpv-x86_64-\d{8}-git-[0-9a-f]+\.7z$/.test(a.name), // not the "v3" (needs AVX2) or "dev" builds
    version: (_r, a) => /-(\d{8})-git/.exec(a.name)[1],
  },
  ytdlp: {
    id: 'ytdlp',
    name: 'yt-dlp',
    purpose: 'opens YouTube and other web links',
    repo: 'yt-dlp/yt-dlp',
    kind: 'exe',
    pick: (a) => a.name === 'yt-dlp.exe',
    sums: () => 'SHA2-256SUMS',
    version: (r) => r.tag_name,
  },
  deno: {
    id: 'deno',
    name: 'Deno',
    purpose: 'lets yt-dlp read YouTube (a JavaScript runtime)',
    repo: 'denoland/deno',
    kind: 'zip',
    pick: (a) => a.name === 'deno-x86_64-pc-windows-msvc.zip',
    sums: (a) => `${a.name}.sha256sum`,
    version: (r) => r.tag_name.replace(/^v/, ''),
  },
};

const isTool = (id) => Object.prototype.hasOwnProperty.call(TOOLS, id);

// ---------- where things live ----------
function toolsDir(env = process.env) {
  return env.WATCHPARTY_TOOLS_DIR || path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'WatchParty', 'tools');
}

// Test switch: look only in CinéGones's own folder, as on a PC that has none of the tools.
const managedOnly = (env = process.env) => env.WATCHPARTY_MANAGED_ONLY === '1';

function managedPath(id, dir) {
  return id === 'mpv' ? path.join(dir, 'mpv', EXE.mpv) : path.join(dir, 'bin', EXE[id]);
}

function envPathValue(env) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  return key ? env[key] || '' : '';
}

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

function whichInPath(exe, pathValue) {
  for (const d of String(pathValue).split(path.delimiter)) {
    if (!d) continue;
    const p = path.join(d.replace(/^"|"$/g, ''), exe);
    if (isFile(p)) return p;
  }
  return null;
}

function knownLocations(id, env) {
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const local = env.LOCALAPPDATA || '';
  const home = env.USERPROFILE || os.homedir();
  const links = local && path.join(local, 'Microsoft', 'WinGet', 'Links', EXE[id]);
  const scoop = path.join(home, 'scoop', 'shims', EXE[id]);
  const list = [links, scoop];
  if (id === 'mpv') list.push(path.join(pf, 'MPV Player', 'mpv.exe'), path.join(pf, 'mpv', 'mpv.exe'), local && path.join(local, 'Programs', 'mpv', 'mpv.exe'));
  return list.filter(Boolean);
}

// macOS and Linux: the helpers come from a package manager. An app started from Finder or a menu
// does not get the terminal's PATH, so the usual folders are checked too.
const UNIX_EXE = { mpv: 'mpv', ytdlp: 'yt-dlp', deno: 'deno' };
function unixLocations(id, env) {
  const home = env.HOME || os.homedir();
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', `${home}/.local/bin`, `${home}/.deno/bin`];
  const list = dirs.map((d) => path.join(d, UNIX_EXE[id]));
  if (id === 'mpv') list.push('/Applications/mpv.app/Contents/MacOS/mpv', path.join(home, 'Applications/mpv.app/Contents/MacOS/mpv'));
  return list;
}

// -> { found, path, source: 'config' | 'managed' | 'system' }
function findTool(id, { cfg = {}, env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') {
    const own = id === 'mpv' && (env.MPV_PATH || cfg.mpvPath);
    if (own && path.isAbsolute(own) && isFile(own)) return { found: true, path: own, source: 'config' };
    const hit = whichInPath(UNIX_EXE[id], envPathValue(env)) || unixLocations(id, env).find(isFile);
    return hit ? { found: true, path: hit, source: 'system' } : { found: false };
  }
  const managed = managedPath(id, toolsDir(env));
  if (managedOnly(env)) return isFile(managed) ? { found: true, path: managed, source: 'managed' } : { found: false };
  if (id === 'mpv') {
    const explicit = env.MPV_PATH || cfg.mpvPath;
    if (explicit && path.isAbsolute(explicit) && isFile(explicit)) return { found: true, path: explicit, source: 'config' };
  }
  if (isFile(managed)) return { found: true, path: managed, source: 'managed' };
  const onPath = whichInPath(EXE[id], envPathValue(env));
  if (onPath) return { found: true, path: onPath, source: 'system' };
  for (const p of knownLocations(id, env)) if (isFile(p)) return { found: true, path: p, source: 'system' };
  return { found: false };
}

function resolveAll(cfg = {}, env = process.env, platform = process.platform) {
  const out = {};
  for (const id of Object.keys(TOOLS)) out[id] = findTool(id, { cfg, env, platform });
  return out;
}

// An environment for mpv whose PATH starts with the folders of yt-dlp and Deno, so mpv finds
// yt-dlp and yt-dlp finds Deno wherever they are installed.
function buildEnv(resolved, baseEnv = process.env) {
  const env = { ...baseEnv };
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const dirs = [];
  for (const id of ['ytdlp', 'deno']) {
    if (resolved[id] && resolved[id].found) {
      const d = path.dirname(resolved[id].path);
      if (!dirs.includes(d)) dirs.push(d);
    }
  }
  if (dirs.length) env[key] = [...dirs, env[key] || ''].filter(Boolean).join(path.delimiter);
  return env;
}

// ---------- installed-version bookkeeping ----------
const versionsFile = (dir) => path.join(dir, 'versions.json');

function readVersions(dir) {
  try {
    return JSON.parse(fs.readFileSync(versionsFile(dir), 'utf8'));
  } catch {
    return {};
  }
}

function writeVersions(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(versionsFile(dir), JSON.stringify(data, null, 2));
}

function status(cfg = {}, env = process.env, platform = process.platform) {
  const versions = readVersions(toolsDir(env));
  return Object.values(TOOLS).map((t) => ({
    id: t.id,
    name: t.name,
    purpose: t.purpose,
    required: !!t.required,
    ...findTool(t.id, { cfg, env, platform }),
    version: (versions[t.id] && versions[t.id].version) || null,
  }));
}

// ---------- download safety ----------
// Only GitHub's release hosts are ever contacted (the file host is a redirect from github.com).
function isAllowedUrl(u) {
  let x;
  try {
    x = new URL(u);
  } catch {
    return false;
  }
  if (x.protocol !== 'https:') return false;
  const h = x.hostname.toLowerCase();
  return h === 'api.github.com' || h === 'github.com' || h.endsWith('.githubusercontent.com');
}

const HEADERS = { 'User-Agent': 'CineGones', Accept: 'application/vnd.github+json' };

async function fetchJson(url, ctx) {
  const { fetchFn = fetch, isAllowed = isAllowedUrl, signal } = ctx;
  if (!isAllowed(url)) throw new Error('Blocked: not an official download address');
  const res = await fetchFn(url, { headers: HEADERS, signal });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${new URL(url).pathname}`);
  return res.json();
}

async function fetchText(url, ctx) {
  const { fetchFn = fetch, isAllowed = isAllowedUrl, signal } = ctx;
  if (!isAllowed(url)) throw new Error('Blocked: not an official download address');
  const res = await fetchFn(url, { headers: { 'User-Agent': 'CineGones' }, signal });
  if (!res.ok) throw new Error(`Could not read the checksum file (${res.status})`);
  if (!isAllowed(res.url || url)) throw new Error('Blocked: redirected away from the official host');
  return res.text();
}

// "<hash>  <file>" lines (or a bare hash for a single-file checksum). -> hex or null
function parseSha256Sums(text, filename) {
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})(?:\s+\*?(.+?))?\s*$/.exec(raw.trim());
    if (m && (!m[2] || m[2] === filename)) return m[1].toLowerCase();
  }
  return null;
}

// What would be downloaded for a tool: version, size, URL and the expected SHA-256.
async function getPlan(id, ctx = {}) {
  const tool = TOOLS[id];
  const release = await fetchJson(`https://api.github.com/repos/${tool.repo}/releases/latest`, ctx);
  const asset = (release.assets || []).find(tool.pick);
  if (!asset) throw new Error(`${tool.name}: no Windows download in the latest release`);
  const url = asset.browser_download_url;
  let sha256 = (/^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '') || [])[1] || null;
  if (!sha256 && tool.sums) {
    // Older releases carry no digest in the API; fall back to the project's own checksum file.
    const sumsAsset = release.assets.find((a) => a.name === tool.sums(asset));
    if (sumsAsset) sha256 = parseSha256Sums(await fetchText(sumsAsset.browser_download_url, ctx), asset.name);
  }
  if (!sha256) throw new Error(`${tool.name}: no checksum is published for this release, so it cannot be verified`);
  return { id, name: tool.name, version: tool.version(release, asset), assetName: asset.name, url, size: asset.size, sha256: sha256.toLowerCase() };
}

async function getPlans(ids, ctx = {}) {
  return Promise.all(
    ids.map(async (id) => {
      try {
        return { id, plan: await getPlan(id, ctx) };
      } catch (err) {
        return { id, error: err.message };
      }
    }),
  );
}

// Streams a file to disk, hashing as it goes; the file only appears at `dest` if the hash matches.
async function download(url, dest, { sha256, onProgress = () => {}, ...ctx }) {
  const { fetchFn = fetch, isAllowed = isAllowedUrl, signal } = ctx;
  if (!sha256) throw new Error('Refusing to download without a checksum');
  if (!isAllowed(url)) throw new Error('Blocked: not an official download address');
  const res = await fetchFn(url, { headers: { 'User-Agent': 'CineGones' }, signal, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  if (!isAllowed(res.url || url)) throw new Error('Blocked: redirected away from the official host');
  const total = Number(res.headers.get('content-length')) || 0;
  const part = `${dest}.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const out = fs.createWriteStream(part);
  const hash = crypto.createHash('sha256');
  let received = 0;
  let lastTick = 0;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk)) await once(out, 'drain');
      const now = Date.now();
      if (now - lastTick > 120) {
        lastTick = now;
        onProgress(received, total);
      }
    }
    out.end();
    await once(out, 'finish');
    onProgress(received, total || received);
    const got = hash.digest('hex');
    if (got !== sha256.toLowerCase()) throw new Error('The download does not match its published checksum, so it was discarded');
    fs.renameSync(part, dest);
  } catch (err) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw err;
  }
}

// ---------- unpacking & swapping ----------
function sevenZipPath() {
  const p = require('7zip-bin').path7za;
  return p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep); // when packaged
}

function runSevenZip(archive, destDir) {
  return new Promise((resolve, reject) => {
    execFile(sevenZipPath(), ['x', archive, `-o${destDir}`, '-y'], { windowsHide: true, timeout: 180000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`Could not unpack the download: ${(stderr || err.message).toString().trim().split('\n')[0]}`));
      else resolve();
    });
  });
}

// The folder (the extract root or one level down) that holds `exe`.
function findRoot(dir, exe, depth = 2) {
  if (isFile(path.join(dir, exe))) return dir;
  if (depth === 0) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const hit = findRoot(path.join(dir, e.name), exe, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

const inUseMessage = (name) => `${name} is in use right now. Close the video window and try again.`;

function replaceFile(from, to, name) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    fs.rmSync(from, { force: true });
    throw new Error(['EBUSY', 'EPERM', 'EACCES'].includes(err.code) ? inUseMessage(name) : err.message);
  }
}

function swapDir(from, to, name) {
  const old = `${to}.old`;
  fs.rmSync(old, { recursive: true, force: true });
  try {
    if (fs.existsSync(to)) fs.renameSync(to, old);
    fs.renameSync(from, to);
  } catch (err) {
    if (!fs.existsSync(to) && fs.existsSync(old)) fs.renameSync(old, to); // put the previous copy back
    throw new Error(['EBUSY', 'EPERM', 'EACCES'].includes(err.code) ? inUseMessage(name) : err.message);
  }
  fs.rmSync(old, { recursive: true, force: true });
}

// Run the program once to prove it works. -> its first output line
function runVersion(exePath) {
  return new Promise((resolve, reject) => {
    execFile(exePath, ['--version'], { windowsHide: true, timeout: 30000 }, (err, stdout) => {
      if (err) reject(new Error(`It was installed but does not start: ${err.message.split('\n')[0]}`));
      else resolve(String(stdout).trim().split(/\r?\n/)[0]);
    });
  });
}

// ---------- installing ----------
async function installTool(plan, ctx = {}) {
  const tool = TOOLS[plan.id];
  const dir = ctx.dir || toolsDir();
  const emit = (e) => (ctx.onProgress || (() => {}))({ id: plan.id, ...e });
  const run7z = ctx.run7z || runSevenZip;
  const check = ctx.check || runVersion;
  const tmp = path.join(dir, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const archive = path.join(tmp, plan.assetName);
  const stage = path.join(tmp, `${plan.id}-stage`);
  try {
    emit({ phase: 'download', received: 0, total: plan.size });
    await download(plan.url, archive, {
      ...ctx,
      sha256: plan.sha256,
      onProgress: (received, total) => emit({ phase: 'download', received, total: total || plan.size }),
    });
    emit({ phase: 'install' });
    const target = managedPath(plan.id, dir);
    if (tool.kind === 'exe') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const next = `${target}.new`;
      fs.copyFileSync(archive, next);
      replaceFile(next, target, tool.name);
    } else {
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      await run7z(archive, stage);
      const root = findRoot(stage, EXE[plan.id]);
      if (!root) throw new Error(`${tool.name}: the download did not contain ${EXE[plan.id]}`);
      if (plan.id === 'mpv') {
        swapDir(root, path.join(dir, 'mpv'), tool.name);
      } else {
        const next = `${target}.new`;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(root, EXE[plan.id]), next);
        replaceFile(next, target, tool.name);
      }
    }
    emit({ phase: 'check' });
    const output = await check(target, plan.id);
    const versions = readVersions(dir);
    versions[plan.id] = { version: plan.version, installedAt: new Date().toISOString(), output };
    writeVersions(dir, versions);
    emit({ phase: 'done', message: output });
    return { id: plan.id, ok: true, version: plan.version };
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmSync(`${archive}.part`, { force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Plan and install several tools one after another; one failing does not stop the others.
async function installMany(ids, ctx = {}) {
  const results = [];
  const plans = await getPlans(ids, ctx);
  for (const p of plans) {
    const emit = (e) => (ctx.onProgress || (() => {}))({ id: p.id, ...e });
    if (ctx.signal && ctx.signal.aborted) {
      results.push({ id: p.id, ok: false, error: 'Cancelled' });
      continue;
    }
    try {
      if (p.error) throw new Error(p.error);
      results.push(await installTool(p.plan, ctx));
    } catch (err) {
      const message = ctx.signal && ctx.signal.aborted ? 'Cancelled' : err.message;
      emit({ phase: 'error', message });
      results.push({ id: p.id, ok: false, error: message });
    }
  }
  return results;
}

// ---------- keeping yt-dlp current ----------
// YouTube changes often and breaks old yt-dlp versions, so CinéGones's own copy updates itself
// (at most once a day, and on demand). A yt-dlp you installed yourself is left alone.
function updateYtdlp({ env = process.env, run = execFile } = {}) {
  const dir = toolsDir(env);
  const exe = managedPath('ytdlp', dir);
  if (!isFile(exe)) return Promise.resolve({ ok: false, skipped: true, message: 'yt-dlp was not installed by CinéGones' });
  return new Promise((resolve) => {
    run(exe, ['-U'], { windowsHide: true, timeout: 120000 }, (err, stdout, stderr) => {
      const output = `${stdout || ''}${stderr || ''}`.trim();
      if (err) return resolve({ ok: false, message: output.split('\n').pop() || err.message });
      runVersion(exe)
        .then((version) => {
          const versions = readVersions(dir);
          versions.ytdlp = { ...(versions.ytdlp || {}), version, updatedAt: new Date().toISOString() };
          versions.lastYtdlpCheck = Date.now();
          writeVersions(dir, versions);
          resolve({ ok: true, version, message: output.split('\n').pop() });
        })
        .catch((e) => resolve({ ok: false, message: e.message }));
    });
  });
}

const DAY_MS = 24 * 3600 * 1000;

async function maybeAutoUpdateYtdlp({ env = process.env, now = Date.now(), update = updateYtdlp } = {}) {
  const dir = toolsDir(env);
  if (!isFile(managedPath('ytdlp', dir))) return null;
  const last = readVersions(dir).lastYtdlpCheck || 0;
  if (now - last < DAY_MS) return null;
  const res = await update({ env });
  if (!res.ok) {
    // Remember the attempt so a flaky network does not retry on every launch.
    const versions = readVersions(dir);
    versions.lastYtdlpCheck = now;
    writeVersions(dir, versions);
  }
  return res;
}

module.exports = {
  TOOLS,
  isTool,
  toolsDir,
  managedPath,
  findTool,
  resolveAll,
  buildEnv,
  status,
  readVersions,
  isAllowedUrl,
  parseSha256Sums,
  getPlan,
  getPlans,
  download,
  installTool,
  installMany,
  updateYtdlp,
  maybeAutoUpdateYtdlp,
  findRoot,
  whichInPath,
  runSevenZip,
};
