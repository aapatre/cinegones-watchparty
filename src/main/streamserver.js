'use strict';
// A tiny web server on 127.0.0.1 that lets mpv play a file that really lives on the host's PC.
// mpv asks for byte ranges (that is how seeking works); each range is fetched from the host
// through `fetchRange`, which the app wires to the WebRTC data channel. Nothing here is reachable
// from outside this PC, and the address contains a random token.
const http = require('node:http');
const crypto = require('node:crypto');

const SEGMENT = 2 * 1024 * 1024; // one request to the host covers at most this much
const MAX_AHEAD = 3; // requests to the host in flight at once (keeps the pipe full)
const HIGH_WATER = 8 * 1024 * 1024; // stop asking the host while this much is waiting for mpv

// "bytes=a-b" -> { start, end } (inclusive) | null (no usable header: send everything) | false (unsatisfiable)
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim()); // a single range; anything else means "everything"
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const n = Number(m[2]);
    return n === 0 ? false : { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return start >= size || end < start ? false : { start, end };
}

class StreamServer {
  // fetchRange({ start, end, onData(buffer), onDone(), onError(err) }) -> cancel()
  // It must deliver the data of requests in the order they were made, and call back asynchronously.
  constructor({ fetchRange }) {
    this.fetchRange = fetchRange;
    this.server = null;
    this.port = 0;
    this.token = null;
    this.size = 0;
  }

  // Start listening (once) and begin serving a new file; returns its address.
  async open({ size, name }) {
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Unknown file size');
    this.size = size;
    this.token = crypto.randomBytes(16).toString('hex');
    this.name = String(name || 'video');
    if (!this.server) {
      this.server = http.createServer((req, res) => this._handle(req, res));
      this.server.keepAliveTimeout = 5000;
      await new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(0, '127.0.0.1', resolve);
      });
      this.port = this.server.address().port;
    }
    return this.url();
  }

  url() {
    return this.token ? `http://127.0.0.1:${this.port}/s/${this.token}` : null;
  }

  // Stop serving the current file (open connections are dropped).
  stop() {
    this.token = null;
    if (this.server) this.server.closeAllConnections();
  }

  close() {
    this.token = null;
    if (!this.server) return;
    this.server.closeAllConnections();
    this.server.close();
    this.server = null;
  }

  _handle(req, res) {
    const reject = (code) => { res.writeHead(code); res.end(); };
    // Only our own address: the right path, and a Host header that names 127.0.0.1 (no DNS tricks).
    const okHost = req.headers.host === `127.0.0.1:${this.port}`;
    if (!this.token || !okHost || req.url.split('?')[0] !== `/s/${this.token}`) return reject(404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return reject(405);

    const size = this.size;
    const range = parseRange(req.headers.range, size);
    if (range === false) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'no-store',
    };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') return res.end();

    let next = start;
    let done = false;
    const inflight = new Set();
    const stopAll = () => {
      done = true;
      for (const cancel of inflight) cancel();
      inflight.clear();
    };
    const fail = () => {
      if (done) return;
      stopAll();
      res.destroy(); // mpv sees a dropped connection and asks again where it left off
    };
    const finishIfComplete = () => {
      if (!done && next > end && inflight.size === 0) {
        done = true;
        res.end();
      }
    };
    const pump = () => {
      while (!done && inflight.size < MAX_AHEAD && next <= end && res.writableLength < HIGH_WATER) {
        const segStart = next;
        const segEnd = Math.min(end, next + SEGMENT - 1);
        next = segEnd + 1;
        let cancel = () => {};
        const handle = { cancel: () => cancel() };
        const entry = () => handle.cancel();
        inflight.add(entry);
        cancel = this.fetchRange({
          start: segStart,
          end: segEnd,
          onData: (buf) => { if (!done) res.write(buf); },
          onDone: () => {
            inflight.delete(entry);
            finishIfComplete();
            pump();
          },
          onError: () => fail(),
        });
      }
    };
    res.on('drain', pump);
    res.on('close', () => {
      if (!done) stopAll();
    });
    pump();
  }
}

module.exports = { StreamServer, parseRange, SEGMENT, MAX_AHEAD };
