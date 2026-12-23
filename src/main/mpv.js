'use strict';
// Controls an mpv process through its JSON IPC socket (named pipe on Windows).
// https://mpv.io/manual/master/#json-ipc
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const OBSERVED = ['time-pos', 'pause', 'speed', 'duration', 'path', 'fullscreen', 'video-params/h', 'demuxer-cache-duration', 'track-list'];

// Video quality for web links (YouTube etc.), as a maximum height in pixels. 0 = best available.
const QUALITIES = [0, 2160, 1440, 1080, 720, 480, 360];
const DEFAULT_QUALITY = 1080;

function isValidQuality(h) {
  return QUALITIES.includes(h);
}

// yt-dlp format selector for "at most <height>p". If that exact height is not offered, the next
// lower one is used, and as a last resort whatever plays.
// Codec preference, because AV1 often falls back to slow software decoding:
//  - up to 1080p: H.264 (avc1), which every GPU decodes (YouTube offers it up to 1080p);
//  - above 1080p: VP9 (vp09), which most GPUs from the last ~8 years decode. H.264 must not be
//    preferred there, or it would win with its 1080p stream over a higher VP9 one.
function ytdlFormat(height = DEFAULT_QUALITY) {
  if (!isValidQuality(height)) height = DEFAULT_QUALITY;
  if (height === 0) return 'bv*[vcodec^=vp09]+ba/bv*+ba/b';
  if (height > 1080) return `bv*[height<=${height}][vcodec^=vp09]+ba/bv*[height<=${height}]+ba/b[height<=${height}]/b`;
  return `bv*[height<=${height}][vcodec^=avc1]+ba/b[height<=${height}][vcodec^=avc1]/bv*[height<=${height}]+ba/b[height<=${height}]/b`;
}

function defaultSocketPath() {
  const id = `${process.pid}-${Date.now().toString(36)}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\watchparty-mpv-${id}`
    : path.join(os.tmpdir(), `watchparty-mpv-${id}.sock`);
}

function tryConnect(socketPath) {
  return new Promise((resolve) => {
    const sock = net.connect(socketPath);
    sock.once('connect', () => resolve(sock));
    sock.once('error', () => {
      sock.destroy();
      resolve(null);
    });
  });
}

class MpvController extends EventEmitter {
  constructor({ mpvPath = 'mpv', socketPath = defaultSocketPath(), spawnFn = spawn, connectAttempts = 60, logFile = null, rect = null, quality = DEFAULT_QUALITY, env = undefined } = {}) {
    super();
    this.env = env; // environment for the mpv process (undefined = inherit); see tools.buildEnv
    this.quality = isValidQuality(quality) ? quality : DEFAULT_QUALITY;
    this.logFile = logFile;
    this.rect = rect; // initial window rect in physical px ({x,y,width,height}), or null for mpv's default
    this.mpvPath = mpvPath;
    this.socketPath = socketPath;
    this.spawnFn = spawnFn;
    this.connectAttempts = connectAttempts;
    this.proc = null;
    this.sock = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.starting = null;
  }

  get running() {
    return !!this.sock && !this.sock.destroyed;
  }

  start() {
    if (this.running) return Promise.resolve();
    if (!this.starting) {
      this.starting = this._start().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  async _start() {
    let exited = false;
    let spawnError = null;
    const args = [
      `--input-ipc-server=${this.socketPath}`,
      '--idle=yes',
      '--force-window=yes',
      '--keep-open=yes',
      '--pause',
      '--hwdec=auto-safe',
      '--title=CinéGones - ${media-title}',
      // mpv's own on-screen controls: stay visible a bit longer after the mouse stops, and
      // skip the minimize/close buttons (the host window owns those).
      '--script-opts=osc-hidetimeout=2500,osc-windowcontrols=no',
      `--ytdl-format=${ytdlFormat(this.quality)}`, // this person's quality choice for web links
    ];
    if (this.logFile) args.push(`--log-file=${this.logFile}`);
    if (this.rect) {
      // The app glues this window over its video area (see videohost.js): open it in place,
      // borderless, and never let mpv resize or drag it on its own.
      const { x, y, width, height } = this.rect;
      args.push(
        `--geometry=${width}x${height}+${Math.max(0, x)}+${Math.max(0, y)}`,
        '--no-border',
        '--auto-window-resize=no',
        '--window-dragging=no',
      );
    }
    const proc = this.spawnFn(this.mpvPath, args, { stdio: 'ignore', env: this.env });
    this.proc = proc;
    proc.once('error', (err) => {
      exited = true;
      spawnError = err;
    });
    proc.once('exit', (code) => {
      exited = true;
      this._cleanup();
      this.emit('exit', code);
    });

    let sock = null;
    for (let i = 0; i < this.connectAttempts && !sock; i++) {
      if (exited) break;
      sock = await tryConnect(this.socketPath);
      if (!sock) await new Promise((r) => setTimeout(r, 100));
    }
    if (!sock) {
      this.kill();
      throw spawnError || new Error('mpv did not open its control socket');
    }

    this.sock = sock;
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => this._onData(chunk));
    sock.on('close', () => this._cleanup());
    sock.on('error', () => {});

    for (let i = 0; i < OBSERVED.length; i++) {
      await this.command('observe_property', i + 1, OBSERVED[i]);
    }
  }

  _onData(chunk) {
    this.buffer += chunk;
    let nl;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.request_id !== undefined && this.pending.has(msg.request_id)) {
        const { resolve, reject, timer } = this.pending.get(msg.request_id);
        this.pending.delete(msg.request_id);
        clearTimeout(timer);
        if (msg.error === 'success') resolve(msg.data);
        else reject(new Error(`mpv: ${msg.error}`));
      } else if (msg.event === 'property-change') {
        this.emit('property', msg.name, msg.data);
      } else if (msg.event) {
        this.emit('mpvevent', msg.event, msg);
      }
    }
  }

  command(...args) {
    return new Promise((resolve, reject) => {
      if (!this.running) return reject(new Error('mpv is not running'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mpv command timed out: ${args[0]}`));
      }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      this.sock.write(JSON.stringify({ command: args, request_id: id }) + '\n');
    });
  }

  setProperty(name, value) {
    return this.command('set_property', name, value);
  }

  seek(seconds) {
    return this.command('seek', seconds, 'absolute');
  }

  // mpv's native window handle (HWND on Windows). Available once the window exists.
  async windowId() {
    for (let i = 0; i < 20; i++) {
      try {
        const id = await this.command('get_property', 'window-id');
        if (id) return id;
      } catch {
        /* not created yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }

  async load(target) {
    this.streamUrl = null;
    await this.start();
    await this.setProperty('pause', true);
    await this.command('loadfile', target, 'replace');
  }

  // Play a file that is streamed from the host through our own local address (see streamserver.js).
  // Not a web link, so yt-dlp stays out of it; a big read-ahead cache rides out network hiccups.
  async loadStream(url) {
    await this.start();
    await this.setProperty('pause', true);
    this.streamUrl = url;
    await this.command('loadfile', url, 'replace', -1,
      'ytdl=no,cache=yes,demuxer-max-bytes=400MiB,demuxer-max-back-bytes=100MiB,demuxer-readahead-secs=600,cache-pause-wait=4,network-timeout=60');
  }

  // Add a subtitle file to what is playing and switch to it. Fails when nothing is loaded.
  async addSubtitle(file, title) {
    if (!this.running) throw new Error('No video is open yet.');
    const loaded = await this.command('get_property', 'path').catch(() => null);
    if (!loaded) throw new Error('No video is open yet.');
    await this.command('sub-add', file, 'select', title || '');
  }

  // Choose the quality used for web links from now on (takes effect on the next load / reload).
  async setQuality(height) {
    if (!isValidQuality(height)) throw new Error('Unknown quality');
    this.quality = height;
    if (this.running) await this.setProperty('ytdl-format', ytdlFormat(height));
  }

  // Reload the current web link at the same position, e.g. to apply a new quality. The player
  // is left paused. Returns false (and does nothing) when no web link is playing.
  async reload() {
    if (!this.running) return false;
    const current = await this.command('get_property', 'path').catch(() => null);
    if (typeof current !== 'string' || !/^https?:\/\//i.test(current) || current === this.streamUrl) return false;
    let pos = await this.command('get_property', 'time-pos').catch(() => 0);
    if (typeof pos !== 'number' || !(pos > 0)) pos = 0;
    await this.setProperty('pause', true);
    await this.command('loadfile', current, 'replace', -1, `start=${pos.toFixed(2)}`);
    return true;
  }

  _cleanup() {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('mpv closed'));
    }
    this.pending.clear();
    if (this.sock) this.sock.destroy();
    this.sock = null;
    this.buffer = '';
  }

  kill() {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill();
      } catch {
        /* already gone */
      }
    }
  }

  async stop() {
    if (this.running) {
      try {
        await this.command('quit');
      } catch {
        /* ignore */
      }
    }
    this.kill();
    this._cleanup();
  }
}

module.exports = { MpvController, defaultSocketPath, ytdlFormat, isValidQuality, QUALITIES, DEFAULT_QUALITY };
