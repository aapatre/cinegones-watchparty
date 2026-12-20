'use strict';
// Exercises MpvController against a fake mpv that speaks the JSON IPC protocol.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { MpvController, defaultSocketPath } = require('../src/main/mpv');

function startFakeMpv(socketPath) {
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
        sock.write(JSON.stringify({ request_id: msg.request_id, error: 'success', data: null }) + '\n');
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
  assert.deepEqual(observed, ['time-pos', 'pause', 'speed', 'duration', 'path', 'fullscreen']);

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
