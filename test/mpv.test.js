'use strict';
// Exercises MpvController against a fake mpv that speaks the JSON IPC protocol.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { MpvController, defaultSocketPath, ytdlFormat, isValidQuality } = require('../src/main/mpv');

// `replies` maps "get_property:<name>" to the value the fake returns for it.
function startFakeMpv(socketPath, replies = {}) {
  const received = [];
  let client = null;
  const server = net.createServer((sock) => {
    client = sock;
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        received.push(msg.command);
        const key = `${msg.command[0]}:${msg.command[1]}`;
        const data = key in replies ? replies[key] : null;
        sock.write(JSON.stringify({ request_id: msg.request_id, error: 'success', data }) + '\n');
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(socketPath, () =>
      resolve({
        received,
        push: (obj) => client.write(JSON.stringify(obj) + '\n'),
        close: () => new Promise((r) => { if (client) client.destroy(); server.close(r); }),
      }),
    ),
  );
}

function fakeSpawn() {
  const proc = new EventEmitter();
  proc.killed = false;
  proc.kill = () => { proc.killed = true; };
  return () => proc;
}

test('connects, observes properties, sends commands and emits events', async () => {
  const socketPath = defaultSocketPath();
  const fake = await startFakeMpv(socketPath);
  const mpv = new MpvController({ socketPath, spawnFn: fakeSpawn() });

  const props = [];
  mpv.on('property', (name, data) => props.push([name, data]));
  const events = [];
  mpv.on('mpvevent', (e) => events.push(e));

  await mpv.start();
  const observed = fake.received.filter((c) => c[0] === 'observe_property').map((c) => c[2]);
  assert.deepEqual(observed, ['time-pos', 'pause', 'speed', 'duration', 'path', 'fullscreen', 'video-params/h', 'demuxer-cache-duration', 'track-list']);

  await mpv.load('C:\\movie.mkv');
  assert.deepEqual(fake.received.slice(-2), [
    ['set_property', 'pause', true],
    ['loadfile', 'C:\\movie.mkv', 'replace'],
  ]);

  await mpv.seek(42.5);
  assert.deepEqual(fake.received.at(-1), ['seek', 42.5, 'absolute']);

  fake.push({ event: 'property-change', id: 1, name: 'time-pos', data: 12.5 });
  fake.push({ event: 'playback-restart' });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(props, [['time-pos', 12.5]]);
  assert.deepEqual(events, ['playback-restart']);

  await mpv.stop();
  await fake.close();
});

test('opens a borderless window at the given rect and exposes its window id', async () => {
  const socketPath = defaultSocketPath();
  const fake = await startFakeMpv(socketPath);
  let spawnedArgs = null;
  const proc = new EventEmitter();
  proc.kill = () => {};
  const mpv = new MpvController({
    socketPath,
    rect: { x: 274, y: 137, width: 808, height: 704 },
    spawnFn: (_cmd, args) => {
      spawnedArgs = args;
      return proc;
    },
  });
  await mpv.start();
  assert.ok(spawnedArgs.includes('--geometry=808x704+274+137'));
  assert.ok(spawnedArgs.includes('--no-border'));
  assert.ok(spawnedArgs.includes('--auto-window-resize=no'));
  assert.ok(spawnedArgs.includes('--window-dragging=no'));
  assert.ok(!spawnedArgs.some((a) => a.startsWith('--wid')), 'must not embed with --wid');
  await mpv.windowId();
  assert.deepEqual(fake.received.at(-1), ['get_property', 'window-id']);
  await mpv.stop();
  await fake.close();

  // Without a rect (non-Windows) mpv uses its own default window.
  const plain = new MpvController({ socketPath: defaultSocketPath(), connectAttempts: 1, spawnFn: (_c, args) => {
    spawnedArgs = args;
    return proc;
  } });
  await plain.start().catch(() => {});
  assert.ok(!spawnedArgs.some((a) => a.startsWith('--geometry')));
});

test('quality maps to a yt-dlp format that falls back to the next lower height', () => {
  assert.ok(isValidQuality(1080) && isValidQuality(0) && !isValidQuality(999) && !isValidQuality('1080'));
  const f1080 = ytdlFormat(1080);
  assert.match(f1080, /^bv\*\[height<=1080\]\[vcodec\^=avc1\]\+ba\//, 'H.264 up to 1080p first');
  assert.ok(f1080.endsWith('/b'), 'last resort: whatever plays');
  assert.ok(!f1080.includes('height<=2160'), 'never above the chosen height');
  assert.equal(ytdlFormat(), f1080, '1080p is the default');
  assert.equal(ytdlFormat(999), f1080, 'unknown values fall back to the default');
  assert.ok(!ytdlFormat(0).includes('height<=') && ytdlFormat(0).endsWith('/b'), 'best available has no height limit');
  assert.ok(ytdlFormat(720).includes('height<=720') && !ytdlFormat(720).includes('1080'));
  // Above 1080p H.264 must not be preferred (it would beat higher VP9 streams); VP9 first instead.
  for (const h of [1440, 2160]) {
    const f = ytdlFormat(h);
    assert.ok(!f.includes('avc1'), `${h}p: no H.264 preference`);
    assert.ok(f.startsWith(`bv*[height<=${h}][vcodec^=vp09]+ba/`), `${h}p: VP9 first`);
    assert.ok(f.includes(`bv*[height<=${h}]+ba`) && f.endsWith('/b'), `${h}p: falls back to any codec, then anything`);
  }
  assert.ok(ytdlFormat(0).startsWith('bv*[vcodec^=vp09]+ba/'));
});

test('starts with the chosen quality and can change it while running', async () => {
  const socketPath = defaultSocketPath();
  const fake = await startFakeMpv(socketPath);
  let spawnedArgs = null;
  const proc = new EventEmitter();
  proc.kill = () => {};
  const mpv = new MpvController({ socketPath, quality: 720, spawnFn: (_c, args) => { spawnedArgs = args; return proc; } });
  await mpv.start();
  assert.ok(spawnedArgs.includes(`--ytdl-format=${ytdlFormat(720)}`));

  await mpv.setQuality(480);
  assert.deepEqual(fake.received.at(-1), ['set_property', 'ytdl-format', ytdlFormat(480)]);
  await assert.rejects(mpv.setQuality(123), /Unknown quality/);
  assert.equal(mpv.quality, 480, 'a rejected value changes nothing');
  await mpv.stop();
  await fake.close();

  // Default when nothing is chosen.
  const def = new MpvController({ socketPath: defaultSocketPath(), connectAttempts: 1, spawnFn: (_c, args) => { spawnedArgs = args; return proc; } });
  await def.start().catch(() => {});
  assert.ok(spawnedArgs.includes(`--ytdl-format=${ytdlFormat(1080)}`));
});

test('reload() restarts a web link at the same position, paused; ignores local files', async () => {
  const socketPath = defaultSocketPath();
  const fake = await startFakeMpv(socketPath, { 'get_property:path': 'https://youtu.be/abc', 'get_property:time-pos': 123.456 });
  const proc = new EventEmitter();
  proc.kill = () => {};
  const mpv = new MpvController({ socketPath, spawnFn: () => proc });
  await mpv.start();
  assert.equal(await mpv.reload(), true);
  assert.deepEqual(fake.received.slice(-2), [
    ['set_property', 'pause', true],
    ['loadfile', 'https://youtu.be/abc', 'replace', -1, 'start=123.46'],
  ]);
  await mpv.stop();
  await fake.close();

  const local = await startFakeMpv((socketPath + '-b'), { 'get_property:path': 'C:\\movie.mkv', 'get_property:time-pos': 50 });
  const mpv2 = new MpvController({ socketPath: socketPath + '-b', spawnFn: () => proc });
  await mpv2.start();
  const before = local.received.length;
  assert.equal(await mpv2.reload(), false);
  assert.ok(!local.received.slice(before).some((c) => c[0] === 'loadfile'), 'a local file is not reloaded');
  await mpv2.stop();
  await local.close();
});

test('start() fails clearly when mpv cannot be launched', async () => {
  const proc = new EventEmitter();
  proc.kill = () => {};
  const mpv = new MpvController({
    socketPath: defaultSocketPath(),
    connectAttempts: 5,
    spawnFn: () => {
      setImmediate(() => proc.emit('error', Object.assign(new Error('spawn mpv ENOENT'), { code: 'ENOENT' })));
      return proc;
    },
  });
  await assert.rejects(mpv.start(), (err) => err.code === 'ENOENT');
});
