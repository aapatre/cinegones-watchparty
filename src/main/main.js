'use strict';
const { app, BrowserWindow, ipcMain, clipboard, dialog, screen, session, systemPreferences, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { MpvController, isValidQuality, DEFAULT_QUALITY } = require('./mpv');
const tools = require('./tools');
const callUtil = require('../shared/callutil');
const { attachWindow, isSupported } = require('./videohost');
const { StreamServer } = require('./streamserver');
const ConfigCheck = require('../shared/configcheck');

// Layout: [ video area | sidebar ]. The sidebar is the web UI. On Windows, mpv's own window is
// glued over the video area (owned by the app window, moved/resized with it - see videohost.js),
// so mpv keeps its on-screen controls, keyboard shortcuts and native fullscreen. Chromium never
// paints under mpv, so there is no flicker. The sidebar can be resized or collapsed; the page tells
// us (layout:set) and the sizing rules live in shared/layout.js so both sides always agree.
const Layout = require('../shared/layout');
let sidebarW = Layout.DEFAULT_SIDE;
let sidebarCollapsed = false;
let lastSentLayout = '';

let win = null; // UI window
let mpv = null;
let mpvWin = null; // glue handle for mpv's window (null = not attached / unsupported platform)
let mpvFullscreen = false;
let quality = DEFAULT_QUALITY; // this person's max video height for web links (0 = best); personal, never shared

const MPV_LOG = () => path.join(app.getPath('userData'), 'mpv.log');

// The server a person set up themselves in the app. Kept apart from config.json, which is theirs to edit.
const ownServerFile = () => path.join(app.getPath('userData'), 'server.json');
function readOwnServer() {
  try {
    const s = JSON.parse(fs.readFileSync(ownServerFile(), 'utf8'));
    const own = { supabaseUrl: s.supabaseUrl, supabaseAnonKey: s.supabaseAnonKey };
    return ConfigCheck.problems(own).length ? null : own;
  } catch {
    return null;
  }
}
function hasBuiltInServer() {
  const base = app.isPackaged ? path.join(process.resourcesPath, 'config.json') : path.join(app.getAppPath(), 'config.json');
  try {
    return !ConfigCheck.problems(JSON.parse(fs.readFileSync(base, 'utf8'))).length;
  } catch {
    return false;
  }
}

// Settings come from the installer (resources/config.json, written by `npm run dist`) or, when
// running from source, from config.json next to the code. A config.json in this app's data folder
// (%APPDATA%\watchparty) overrides single entries, e.g. to add a relay server.
function readConfig() {
  const base = app.isPackaged ? path.join(process.resourcesPath, 'config.json') : path.join(app.getAppPath(), 'config.json');
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  let cfg = null;
  let readError = null;
  try {
    cfg = readJson(base);
  } catch (err) {
    readError = err;
  }
  try {
    cfg = { ...(cfg || {}), ...readJson(path.join(app.getPath('userData'), 'config.json')) };
  } catch {
    /* no personal overrides */
  }
  const own = readOwnServer();
  if (own) cfg = { ...(cfg || {}), ...own };
  if (!cfg) {
    return {
      error: app.isPackaged
        ? 'This copy of CinéGones has no server settings built in. Ask for a newer installer.'
        : `Could not read config.json (copy config.example.json and fill it in): ${readError && readError.message}`,
    };
  }
  const bad = ConfigCheck.problems(cfg);
  return bad.length ? { error: bad[0] } : cfg;
}

function send(payload) {
  if (win && !win.isDestroyed()) win.webContents.send('mpv', payload);
}

function sendTools(payload) {
  if (win && !win.isDestroyed()) win.webContents.send('tools', payload);
}

// config.json may be missing or broken; tool lookup should still work then.
function toolsConfig() {
  const cfg = readConfig();
  return cfg.error ? {} : cfg;
}

// ---------- video area ----------
// Electron reports DIPs; Win32 wants physical pixels.
function videoRect() {
  const cb = win.getContentBounds();
  return screen.dipToScreenRect(win, {
    x: cb.x,
    y: cb.y,
    width: Math.max(cb.width - Layout.sideTotal(sidebarW, sidebarCollapsed, cb.width), 1),
    height: cb.height,
  });
}

// Tell the page the width it really gets (a smaller window can force the sidebar narrower).
function notifyLayout() {
  if (!win || win.isDestroyed()) return;
  const width = Layout.clampSidebar(sidebarW, win.getContentBounds().width);
  const key = `${width}|${sidebarCollapsed}`;
  if (key === lastSentLayout) return;
  lastSentLayout = key;
  win.webContents.send('layout', { width, collapsed: sidebarCollapsed });
}

ipcMain.on('layout:set', (_e, s) => {
  if (!s || typeof s !== 'object') return;
  if (Number.isFinite(s.width)) sidebarW = Layout.clampSidebar(s.width, win ? win.getContentBounds().width : undefined);
  sidebarCollapsed = s.collapsed === true;
  lastSentLayout = ''; // the page asked, so always answer with the final numbers
  layoutVideo();
  notifyLayout();
});

function layoutVideo() {
  if (!mpvWin || mpvFullscreen || !win || win.isDestroyed()) return;
  mpvWin.setBounds(videoRect());
}

async function attachVideo() {
  if (mpvWin || !mpv || !isSupported()) return;
  const id = await mpv.windowId();
  if (!id || !win || win.isDestroyed()) return;
  mpvWin = attachWindow(id, win.getNativeWindowHandle().readUInt32LE(0));
  if (mpvWin) {
    layoutVideo();
    mpvWin.show();
  }
}

// ---------- mpv ----------
function getMpv() {
  if (mpv) return mpv;
  const cfg = readConfig();
  const found = tools.resolveAll(toolsConfig());
  mpv = new MpvController({
    // Your own mpv (config / MPV_PATH), else CinéGones's installed copy, else one on this PC.
    mpvPath: found.mpv.found ? found.mpv.path : process.env.MPV_PATH || cfg.mpvPath || 'mpv',
    env: tools.buildEnv(found), // so mpv finds yt-dlp and yt-dlp finds Deno, wherever they are
    logFile: MPV_LOG(),
    rect: isSupported() ? videoRect() : null,
    quality,
  });
  // mpv reports time-pos every frame; the UI only needs a few updates per second. The throttle
  // must never drop the *last* value (e.g. right after loading or pausing, when no further
  // update comes), so a trailing timer always delivers the newest one.
  const TIME_POS_MS = 250;
  let lastTimePosSent = 0;
  let lastCacheSent = 0;
  let pendingTimePos;
  let timePosTimer = null;
  const flushTimePos = () => {
    timePosTimer = null;
    lastTimePosSent = Date.now();
    send({ kind: 'prop', name: 'time-pos', data: pendingTimePos });
  };
  mpv.once('exit', () => {
    if (timePosTimer) clearTimeout(timePosTimer);
    timePosTimer = null;
  });
  mpv.on('property', (name, data) => {
    if (name === 'fullscreen') {
      // While mpv is fullscreen it owns the whole screen; afterwards we put it back.
      mpvFullscreen = data === true;
      if (!mpvFullscreen) layoutVideo();
      return;
    }
    if (name === 'demuxer-cache-duration') {
      // seconds buffered ahead: changes constantly, the page only needs it about once a second
      if (Date.now() - lastCacheSent < 1000) return;
      lastCacheSent = Date.now();
    }
    if (name === 'time-pos') {
      pendingTimePos = data;
      const wait = TIME_POS_MS - (Date.now() - lastTimePosSent);
      if (wait <= 0 && !timePosTimer) flushTimePos();
      else if (!timePosTimer) timePosTimer = setTimeout(flushTimePos, Math.max(wait, 0));
      return;
    }
    send({ kind: 'prop', name, data });
  });
  mpv.on('mpvevent', (event, msg) => {
    if (event === 'playback-restart') send({ kind: 'restart' });
    if (event === 'seek') {
      // While seeking, time-pos already reads as the destination.
      mpv.command('get_property', 'time-pos').then((pos) => send({ kind: 'seeking', pos }), () => {});
    }
    if (event === 'end-file' && msg.reason === 'error') {
      send({ kind: 'error', message: `mpv could not play this file (${msg.file_error || 'unknown error'}). Log: ${MPV_LOG()}` });
    }
  });
  mpv.on('exit', () => {
    mpv = null;
    mpvWin = null;
    mpvFullscreen = false;
    send({ kind: 'exit' });
  });
  mpv.on('error', (err) => send({ kind: 'error', message: err.message }));
  return mpv;
}

// Accept http(s) URLs and absolute paths of existing files only.
function validateTarget(target) {
  if (typeof target !== 'string' || !target) return 'No media given';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    return /^https?:\/\//i.test(target) ? null : 'Only http(s) URLs are allowed';
  }
  if (!path.isAbsolute(target) || !fs.existsSync(target)) return 'File not found';
  return null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 760,
    minWidth: 760,
    minHeight: 480,
    title: 'CinéGones',
    icon: path.join(__dirname, '..', 'renderer', 'icon.ico'), // title bar and taskbar
    backgroundColor: '#13101f',
    show: false, // shown on ready-to-show to avoid a white flash
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize', 'restore', 'show', 'enter-full-screen', 'leave-full-screen']) {
    win.on(ev, layoutVideo);
  }
  for (const ev of ['resize', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
    win.on(ev, notifyLayout);
  }
  win.on('closed', () => {
    win = null;
  });
  // The window only ever shows our own page: no pop-ups, no navigating elsewhere.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

// ---------- permissions ----------
// Only our own page may use the camera and microphone (video chat); every other permission
// (location, notifications, screen capture, ...) is always refused.
const PAGE_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href.toLowerCase();
const isOurPage = (u) => typeof u === 'string' && u.split(/[?#]/)[0].toLowerCase() === PAGE_URL;

function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler(async (_wc, permission, callback, details) => {
    const types = (details && details.mediaTypes) || [];
    const ok = permission === 'media' && isOurPage(details && details.requestingUrl) && types.every((t) => t === 'audio' || t === 'video');
    // macOS also has to allow the camera and microphone; this shows its question the first time.
    if (ok && process.platform === 'darwin') {
      for (const t of types) await systemPreferences.askForMediaAccess(t === 'video' ? 'camera' : 'microphone').catch(() => {});
    }
    callback(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => permission === 'media' && isOurPage(details && details.requestingUrl));
}

ipcMain.on('clipboard:write', (_e, text) => {
  if (typeof text === 'string' && text.length <= 1000) clipboard.writeText(text); // an invite can be long
});

ipcMain.handle('server:info', () => {
  const own = readOwnServer();
  const cfg = readConfig();
  return { own: !!own, builtIn: hasBuiltInServer(), url: cfg.error ? '' : cfg.supabaseUrl };
});
ipcMain.handle('server:save', (_e, url, key) => {
  const own = { supabaseUrl: String(url || '').trim().replace(/\/$/, ''), supabaseAnonKey: String(key || '').trim() };
  const bad = ConfigCheck.problems(own);
  if (bad.length) return { error: bad[0] };
  try {
    fs.writeFileSync(ownServerFile(), JSON.stringify(own, null, 2));
    return { ok: true };
  } catch (err) {
    return { error: `Could not save: ${err.message}` };
  }
});
ipcMain.handle('server:clear', () => {
  fs.rmSync(ownServerFile(), { force: true });
  return true;
});

ipcMain.handle('config:get', () => {
  const cfg = readConfig();
  if (cfg.error) return cfg;
  return {
    own: !!readOwnServer(),
    supabaseUrl: cfg.supabaseUrl,
    supabaseAnonKey: cfg.supabaseAnonKey,
    iceServers: callUtil.validIceServers(cfg.iceServers), // optional TURN relays for video chat
  };
});

ipcMain.handle('dialog:openFile', async () => {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [
      { name: 'Video', extensions: ['mkv', 'mp4', 'avi', 'mov', 'webm', 'm4v', 'ts', 'flv', 'wmv'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const p = res.filePaths[0];
  const size = fs.statSync(p).size;
  setSharedFile(p, size); // the only file friends can ever stream from this PC
  return { path: p, name: path.basename(p), size };
});

// ---------- subtitles ----------
// Anyone can add a subtitle file to their own player; a copy (up to 150 KB) can be sent to the room.
// Shared ones arrive as text, are written to our own folder under a clean name and then loaded.
const Subs = require('../shared/subs');
const subsDir = () => path.join(app.getPath('userData'), 'subs');

ipcMain.handle('sub:pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Subtitles', extensions: Subs.EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
  const p = res.filePaths[0];
  const name = Subs.cleanName(path.basename(p));
  if (!Subs.validExt(name)) return { ok: false, error: 'That is not a subtitle file (.srt, .ass, .ssa, .vtt, .sub or .sup).' };
  let size;
  try { size = fs.statSync(p).size; } catch { return { ok: false, error: 'Could not read that file.' }; }
  if (size > Subs.MAX_FILE) return { ok: false, error: 'That subtitle file is too big (over 10 MB).' };
  try {
    if (!mpv) throw new Error('No video is open yet.');
    await mpv.addSubtitle(p, name);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  // Small enough to share? Send the bytes; the page decides whether to.
  return { ok: true, name, size, data: size <= Subs.MAX_SHARE ? fs.readFileSync(p).toString('base64') : null };
});

ipcMain.handle('sub:add', async (_e, payload) => {
  if (!Subs.validShare(payload)) return { ok: false, error: 'bad subtitles' };
  if (!mpv) return { ok: false, error: 'No video is open yet.' };
  try {
    const dir = subsDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${Date.now().toString(36)}-${Subs.cleanName(payload.name)}`);
    fs.writeFileSync(file, Buffer.from(payload.data, 'base64'));
    await mpv.addSubtitle(file, Subs.cleanName(payload.name));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Subtitles received from friends are temporary: clear the old ones on every start.
app.whenReady().then(() => fs.rmSync(subsDir(), { recursive: true, force: true }));

// ---------- streaming a file to friends who don't have it ----------
// Host: the page may only read the one file the host picked in the dialog above (and only while
// it lets friends stream). Guest: a local server feeds mpv; the bytes come from the host over
// WebRTC, handled by the page (renderer/stream.js), which we reach through these messages.
let shared = null; // { path, size, handle }

function setSharedFile(p, size) {
  const old = shared;
  shared = { path: p, size, handle: null };
  if (old && old.handle) old.handle.close().catch(() => {});
}

ipcMain.handle('stream:read', async (_e, start, length) => {
  if (!shared || !Number.isSafeInteger(start) || !Number.isSafeInteger(length)) return null;
  if (start < 0 || length <= 0 || length > 1024 * 1024 || start + length > shared.size) return null;
  const s = shared;
  try {
    if (!s.handle) s.handle = await fs.promises.open(s.path, 'r');
    const buf = Buffer.allocUnsafe(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await s.handle.read(buf, got, length - got, start + got);
      if (!bytesRead) return null; // the file got shorter
      got += bytesRead;
    }
    return buf;
  } catch {
    return null;
  }
});

ipcMain.on('stream:unshare', () => {
  if (shared && shared.handle) shared.handle.close().catch(() => {});
  shared = null;
});

const streamReqs = new Map(); // request id -> { onData, onDone, onError }
let nextStreamReq = 1;
const streamServer = new StreamServer({
  fetchRange: ({ start, end, onData, onDone, onError }) => {
    const id = nextStreamReq++;
    streamReqs.set(id, { onData, onDone, onError });
    setImmediate(() => {
      if (streamReqs.has(id) && win && !win.isDestroyed()) win.webContents.send('stream:get', { id, start, end });
    });
    return () => {
      if (!streamReqs.delete(id)) return;
      if (win && !win.isDestroyed()) win.webContents.send('stream:cancel', id);
    };
  },
});

ipcMain.on('stream:chunk', (_e, id, data) => {
  const r = streamReqs.get(id);
  if (r && data) r.onData(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
});
ipcMain.on('stream:done', (_e, id) => {
  const r = streamReqs.get(id);
  if (r) { streamReqs.delete(id); r.onDone(); }
});
ipcMain.on('stream:fail', (_e, id, message) => {
  const r = streamReqs.get(id);
  if (r) { streamReqs.delete(id); r.onError(new Error(String(message || 'stream failed'))); }
});

function endStream() {
  streamServer.stop();
  for (const [id, r] of streamReqs) { streamReqs.delete(id); r.onError(new Error('stream stopped')); }
}

ipcMain.handle('stream:play', async (_e, info) => {
  const size = info && info.size;
  if (!Number.isSafeInteger(size) || size <= 0) return { ok: false, error: 'The host did not say how big the file is.' };
  try {
    const url = await streamServer.open({ size, name: info.name });
    await getMpv().loadStream(url);
    await attachVideo();
    return { ok: true, url, glued: !!mpvWin };
  } catch (err) {
    if (mpv && err.code === 'ENOENT') {
      mpv.kill();
      mpv = null;
      mpvWin = null;
    }
    const missing = err.code === 'ENOENT';
    return { ok: false, needTools: missing, error: missing ? 'mpv was not found. Install it from Settings (gear icon) → Helper tools.' : err.message };
  }
});

ipcMain.handle('stream:stop', () => { endStream(); return true; });

ipcMain.handle('mpv:load', async (_e, target) => {
  const bad = validateTarget(target);
  if (bad) return { ok: false, error: bad };
  if (/^https?:\/\//i.test(target) && !tools.findTool('ytdlp', { cfg: toolsConfig() }).found) {
    return { ok: false, needTools: true, error: 'Web links need yt-dlp (and Deno for YouTube). Install them from Settings (gear icon) → Helper tools.' };
  }
  try {
    endStream(); // loading something else ends a stream from the host
    await getMpv().load(target);
    await attachVideo();
    return { ok: true, glued: !!mpvWin };
  } catch (err) {
    // Drop the failed controller so the next attempt re-reads config and starts fresh.
    if (mpv) {
      mpv.kill();
      mpv = null;
      mpvWin = null;
    }
    const missing = err.code === 'ENOENT';
    return {
      ok: false,
      needTools: missing,
      error: missing
        ? 'mpv was not found. Install it from Settings (gear icon) → Helper tools, or set mpvPath in config.json.'
        : err.message,
    };
  }
});

// A message on the video while it is being changed. Fixed texts only (show-text expands ${...}).
const NOTICES = { host: 'Changing the video…', guest: 'The host is changing the video…' };
ipcMain.on('mpv:notice', (_e, role) => {
  if (!mpv || !mpv.running) return;
  const text = Object.hasOwn(NOTICES, role) ? NOTICES[role] : '';
  mpv.command('show-text', text, text ? 60000 : 1).catch(() => {});
});

function validSetting(name, value) {
  if (name === 'pause') return typeof value === 'boolean';
  if (name === 'speed') return typeof value === 'number' && value >= 0.1 && value <= 4;
  if (name === 'aid' || name === 'sid') return value === 'no' || (Number.isInteger(value) && value >= 1 && value < 1000);
  return false;
}

ipcMain.handle('mpv:set', async (_e, name, value) => {
  if (!mpv || !validSetting(name, value)) return false;
  try {
    await mpv.setProperty(name, value);
    return true;
  } catch {
    return false;
  }
});

// Quality for web links. Applies to the next load, and to the current web link right away
// (reloaded at the same position, paused).
ipcMain.handle('mpv:quality', async (_e, height) => {
  if (!isValidQuality(height)) return { ok: false, error: 'Unknown quality' };
  quality = height;
  if (!mpv) return { ok: true, reloaded: false };
  try {
    await mpv.setQuality(height);
    return { ok: true, reloaded: await mpv.reload() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('mpv:seek', async (_e, pos) => {
  if (!mpv || typeof pos !== 'number' || !Number.isFinite(pos)) return false;
  try {
    await mpv.seek(pos);
    return true;
  } catch {
    return false;
  }
});

// ---------- helper programs (mpv, yt-dlp, Deno) ----------
let installing = null; // { abort } while a download/install runs

// Update check: reads the latest release number from GitHub. The only page that can be opened is
// the fixed releases page; the window never chooses the address.
const update = require('../shared/update');
ipcMain.handle('update:check', () => update.check(app.getVersion()));
ipcMain.handle('update:open', () => shell.openExternal(update.PAGE_URL).then(() => true, () => false));

// The About links. The page only names one; the addresses stay here.
const ABOUT_LINKS = {
  website: 'https://antariksh.me',
  linkedin: 'https://linkedin.com/in/aapatre',
  source: 'https://github.com/aapatre/cinegones-watchparty',
  license: 'https://github.com/aapatre/cinegones-watchparty/blob/main/LICENSE',
  supabase: 'https://supabase.com/dashboard',
  brew: 'https://brew.sh',
};
ipcMain.handle('about:open', (_e, name) => (Object.hasOwn(ABOUT_LINKS, name) ? shell.openExternal(ABOUT_LINKS[name]).then(() => true, () => false) : false));
ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('tools:status', () => ({
  supported: process.platform === 'win32', // can CinéGones download the helpers itself?
  platform: process.platform,
  dir: tools.toolsDir(),
  tools: tools.status(toolsConfig()),
}));

// What would be downloaded (version, size) for the given tools; nothing is downloaded yet.
ipcMain.handle('tools:plan', async (_e, ids) => {
  if (!Array.isArray(ids) || !ids.every(tools.isTool)) return { ok: false, error: 'Unknown tool' };
  const plans = await tools.getPlans(ids);
  return { ok: true, plans: plans.map((p) => (p.plan ? { id: p.id, version: p.plan.version, size: p.plan.size } : { id: p.id, error: p.error })) };
});

ipcMain.handle('tools:install', async (_e, ids) => {
  if (process.platform !== 'win32') return { ok: false, error: 'Automatic install is only available on Windows.' };
  if (!Array.isArray(ids) || !ids.length || !ids.every(tools.isTool)) return { ok: false, error: 'Unknown tool' };
  if (installing) return { ok: false, error: 'An install is already running.' };
  if (mpv && ids.includes('mpv')) return { ok: false, error: 'Close the video window before updating mpv.' };
  const ac = new AbortController();
  installing = { abort: () => ac.abort() };
  try {
    const results = await tools.installMany(ids, { signal: ac.signal, onProgress: sendTools });
    return { ok: results.every((r) => r.ok), results, tools: tools.status(toolsConfig()) };
  } finally {
    installing = null;
  }
});

ipcMain.handle('tools:cancel', () => {
  if (installing) installing.abort();
  return true;
});

ipcMain.handle('tools:update-ytdlp', () => tools.updateYtdlp());

app.whenReady().then(() => {
  // Lets Windows group the taskbar button with our shortcut and use our icon (same as appId).
  app.setAppUserModelId('io.github.aapatre.watchparty');
  setupPermissions();
  createWindow();
  // Keep CinéGones's own yt-dlp current (YouTube breaks old versions); quietly, once a day.
  setTimeout(() => {
    tools
      .maybeAutoUpdateYtdlp()
      .then((res) => res && res.ok && sendTools({ id: 'ytdlp', phase: 'updated', message: `yt-dlp updated to ${res.version}` }))
      .catch(() => {});
  }, 20000);
});

app.on('before-quit', () => {
  // Synchronous: the process may exit before an async stop() could finish, leaving mpv running.
  if (mpv) mpv.kill();
});

app.on('window-all-closed', () => {
  app.quit();
});
