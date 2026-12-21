'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const P = require('../src/shared/streamproto');
const { StreamServer, parseRange, SEGMENT } = require('../src/main/streamserver');

test('frames round-trip, including an empty payload', () => {
  const f = P.decodeFrame(P.encodeFrame(0xfffffffe, P.DATA, new Uint8Array([1, 2, 3])));
  assert.equal(f.id, 0xfffffffe);
  assert.equal(f.type, P.DATA);
  assert.deepEqual([...f.payload], [1, 2, 3]);
  const e = P.decodeFrame(P.encodeFrame(7, P.END));
  assert.equal(e.type, P.END);
  assert.equal(e.payload.byteLength, 0);
  assert.equal(P.decodeFrame(new Uint8Array(3)), null);
  // an ArrayBuffer works too (that is what a data channel delivers)
  const ab = P.encodeFrame(9, P.DATA, new Uint8Array([5])).buffer;
  assert.equal(P.decodeFrame(ab).id, 9);
});

test('requests are only valid inside the file and not too big', () => {
  const ok = { t: 'get', id: 1, start: 0, end: 99 };
  assert.ok(P.validGet(ok, 100));
  assert.ok(!P.validGet({ ...ok, end: 100 }, 100), 'past the end');
  assert.ok(!P.validGet({ ...ok, start: -1 }, 100));
  assert.ok(!P.validGet({ ...ok, start: 50, end: 10 }, 100));
  assert.ok(!P.validGet({ ...ok, id: 1.5 }, 100));
  assert.ok(!P.validGet({ ...ok, start: 0, end: P.MAX_REQUEST }, 1e9), 'bigger than one request may be');
  assert.ok(!P.validGet({ t: 'nope', id: 1, start: 0, end: 1 }, 100));
  assert.ok(!P.validGet(null, 100));
});

test('parseRange: the forms players use', () => {
  assert.deepEqual(parseRange('bytes=0-', 1000), { start: 0, end: 999 });
  assert.deepEqual(parseRange('bytes=10-19', 1000), { start: 10, end: 19 });
  assert.deepEqual(parseRange('bytes=990-5000', 1000), { start: 990, end: 999 }, 'end is clamped');
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 }, 'last 100 bytes');
  assert.equal(parseRange('bytes=1000-', 1000), false);
  assert.equal(parseRange('bytes=-0', 1000), false);
  assert.equal(parseRange('bytes=20-10', 1000), false);
  assert.equal(parseRange(undefined, 1000), null);
  assert.equal(parseRange('items=0-1', 1000), null);
  assert.equal(parseRange('bytes=0-1,5-6', 1000), null, 'multiple ranges: send everything');
});

// A fake "host": a buffer served in the order requested, in small pieces, asynchronously.
// Like the real host, it answers one request after the other (first in, first out).
function fakeFetcher(data, log = []) {
  const queue = [];
  let running = false;
  const runNext = () => {
    if (running) return;
    const job = queue.shift();
    if (!job) return;
    running = true;
    let pos = job.start;
    const step = () => {
      if (job.stopped) { running = false; return runNext(); }
      if (pos > job.end) { job.onDone(); running = false; return runNext(); }
      const n = Math.min(100000, job.end - pos + 1);
      job.onData(data.subarray(pos, pos + n));
      pos += n;
      setImmediate(step);
    };
    setImmediate(step);
  };
  return ({ start, end, onData, onDone }) => {
    log.push([start, end]);
    const job = { start, end, onData, onDone, stopped: false };
    queue.push(job);
    runNext();
    return () => { job.stopped = true; log.push(['cancel', start]); };
  };
}

function get(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent: false }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

test('server: whole file, ranges across segments, HEAD, 416, wrong path', async (t) => {
  const data = crypto.randomBytes(SEGMENT * 2 + 12345);
  const server = new StreamServer({ fetchRange: fakeFetcher(data) });
  const url = await server.open({ size: data.length, name: 'x.mkv' });
  t.after(() => server.close());

  const all = await get(url);
  assert.equal(all.status, 200);
  assert.equal(all.headers['accept-ranges'], 'bytes');
  assert.equal(Number(all.headers['content-length']), data.length);
  assert.ok(all.body.equals(data), 'whole file arrives intact and in order');

  const mid = await get(url, { Range: `bytes=${SEGMENT - 10}-${SEGMENT * 2 + 5}` });
  assert.equal(mid.status, 206);
  assert.equal(mid.headers['content-range'], `bytes ${SEGMENT - 10}-${SEGMENT * 2 + 5}/${data.length}`);
  assert.ok(mid.body.equals(data.subarray(SEGMENT - 10, SEGMENT * 2 + 6)), 'a range crossing segments is exact');

  const tail = await get(url, { Range: 'bytes=-1000' });
  assert.ok(tail.body.equals(data.subarray(data.length - 1000)));

  const head = await get(url, {}, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(Number(head.headers['content-length']), data.length);

  assert.equal((await get(url, { Range: `bytes=${data.length}-` })).status, 416);
  assert.equal((await get(url.replace('/s/', '/x/'))).status, 404);
  assert.equal((await get(url + 'a')).status, 404, 'wrong token');
  assert.equal((await get(url, {}, 'POST')).status, 405);
});

test('server: refuses a foreign Host header and a stopped stream', async (t) => {
  const data = crypto.randomBytes(5000);
  const server = new StreamServer({ fetchRange: fakeFetcher(data) });
  const url = await server.open({ size: data.length });
  t.after(() => server.close());
  assert.equal((await get(url, { Host: 'evil.example' })).status, 404);
  server.stop();
  assert.equal((await get(url)).status, 404);
});

test('server: a new file gets a new address, the old one stops working', async (t) => {
  const a = crypto.randomBytes(3000);
  const b = crypto.randomBytes(4000);
  let current = a;
  const server = new StreamServer({ fetchRange: (r) => fakeFetcher(current)(r) });
  const urlA = await server.open({ size: a.length });
  current = b;
  const urlB = await server.open({ size: b.length });
  t.after(() => server.close());
  assert.notEqual(urlA, urlB);
  assert.equal((await get(urlA)).status, 404);
  assert.ok((await get(urlB)).body.equals(b));
});

test('server: closing the connection cancels what is still being fetched', async (t) => {
  const data = crypto.randomBytes(SEGMENT * 6);
  const log = [];
  // a slow host so the download is still going when we hang up
  const slow = ({ start, end, onData, onDone }) => {
    log.push([start, end]);
    let pos = start;
    let stopped = false;
    const step = () => {
      if (stopped) return;
      if (pos > end) return onDone();
      onData(data.subarray(pos, pos + 50000));
      pos += 50000;
      setTimeout(step, 5);
    };
    setTimeout(step, 5);
    return () => { stopped = true; log.push(['cancel', start]); };
  };
  const server = new StreamServer({ fetchRange: slow });
  const url = await server.open({ size: data.length });
  t.after(() => server.close());
  await new Promise((resolve) => {
    const req = http.get(url, { agent: false }, (res) => {
      res.once('data', () => { req.destroy(); resolve(); });
    });
    req.on('error', () => {});
  });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(log.some((l) => l[0] === 'cancel'), 'outstanding requests to the host were cancelled');
  assert.ok(log.filter((l) => l[0] !== 'cancel').length <= 3, 'never more than a few segments ahead');
});

test('server: a failing host request drops the connection instead of hanging', async (t) => {
  const failing = ({ onError }) => { setImmediate(() => onError(new Error('boom'))); return () => {}; };
  const server = new StreamServer({ fetchRange: failing });
  const url = await server.open({ size: 100000 });
  t.after(() => server.close());
  await assert.rejects(get(url));
});

test('server: no more than a few segments are requested before mpv reads (backpressure)', async (t) => {
  const data = Buffer.alloc(SEGMENT * 20, 1);
  const log = [];
  const server = new StreamServer({ fetchRange: fakeFetcher(data, log) });
  const url = await server.open({ size: data.length });
  t.after(() => server.close());
  // a client that never reads: the socket buffers fill and requests to the host must stop
  await new Promise((resolve) => {
    const req = http.get(url, { agent: false }, (res) => { res.pause(); setTimeout(() => { req.destroy(); resolve(); }, 400); });
    req.on('error', () => {});
  });
  const requested = log.filter((l) => l[0] !== 'cancel').length;
  assert.ok(requested < 20, `requested ${requested} of 20 segments while nobody was reading`);
});
