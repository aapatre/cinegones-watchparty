'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../src/shared/callutil');

test('exactly one of two peers is the caller, whichever side asks', () => {
  assert.notEqual(U.isCaller('a', 'b'), U.isCaller('b', 'a'));
  assert.equal(U.isCaller('a', 'b'), true);
  for (let i = 0; i < 50; i++) {
    const id1 = crypto.randomUUID(), id2 = crypto.randomUUID();
    assert.notEqual(U.isCaller(id1, id2), U.isCaller(id2, id1), 'never both, never neither');
  }
});

test('in a group, every pair has exactly one caller', () => {
  const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
  for (const a of ids) for (const b of ids) if (a !== b) assert.equal(U.isCaller(a, b) + U.isCaller(b, a), 1);
});

test('video bitrate shrinks as the group grows but never to nothing', () => {
  const rates = [1, 2, 3, 4, 5].map(U.videoBitrate);
  for (let i = 1; i < rates.length; i++) assert.ok(rates[i] <= rates[i - 1]);
  assert.ok(rates.at(-1) >= 300000, 'still watchable');
  assert.ok(rates[0] <= 1500000, 'one friend does not hog the upload');
  // 5 friends * their share must stay a sane total upload
  assert.ok(U.videoBitrate(5) * 5 <= 2500000, `${U.videoBitrate(5) * 5} bps total`);
});

test('default ICE is plain STUN only (no credentials in the code)', () => {
  assert.ok(U.DEFAULT_ICE.length >= 1);
  for (const s of U.DEFAULT_ICE) {
    assert.match(s.urls, /^stun:/);
    assert.ok(!('credential' in s) && !('username' in s));
  }
});

test('ICE server config: keeps good STUN/TURN entries, drops everything else', () => {
  const good = [
    { urls: 'stun:stun.example.com:3478' },
    { urls: ['turn:t.example.com:3478?transport=udp', 'turns:t.example.com:443?transport=tcp'], username: 'u', credential: 'c' },
  ];
  assert.deepEqual(U.validIceServers(good), [
    { urls: ['stun:stun.example.com:3478'] },
    { urls: ['turn:t.example.com:3478?transport=udp', 'turns:t.example.com:443?transport=tcp'], username: 'u', credential: 'c' },
  ]);
  assert.deepEqual(U.validIceServers(undefined), []);
  assert.deepEqual(U.validIceServers('stun:x'), []);
  assert.deepEqual(U.validIceServers([{ urls: 'http://evil.example/' }, { urls: 'javascript:alert(1)' }, null, 5, { urls: 'stun:has space' }, {}]), []);
  assert.deepEqual(U.validIceServers([{ urls: 'turn:t.example.com' }]), [], 'TURN without credentials is unusable');
  assert.deepEqual(U.validIceServers([{ urls: 'turn:t.example.com', username: 'u' }]), []);
  assert.equal(U.validIceServers(Array.from({ length: 30 }, () => ({ urls: 'stun:a.b' }))).length, 8, 'capped');
});
