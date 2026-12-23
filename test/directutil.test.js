'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hostRoute, throttle } = require('../src/shared/directutil.js');

test('the host goes direct only when every friend is connected', () => {
  const open = new Set(['a', 'b']);
  const isOpen = (id) => open.has(id);
  assert.equal(hostRoute([], isOpen), 'none');
  assert.equal(hostRoute(['a', 'b'], isOpen), 'direct');
  assert.equal(hostRoute(['a', 'c'], isOpen), 'cloud');
});

test('throttle sends the first value at once and then only the newest', () => {
  let now = 0;
  const queue = [];
  const out = [];
  const send = throttle((v) => out.push(v), 400, { now: () => now, later: (f, t) => queue.push({ f, at: now + t }) });
  send(1);
  now = 100;
  send(2);
  send(3);
  assert.deepEqual(out, [1]);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].at, 400);
  now = 400;
  queue.shift().f();
  assert.deepEqual(out, [1, 3]);
  now = 900;
  send(4);
  assert.deepEqual(out, [1, 3, 4]);
});
