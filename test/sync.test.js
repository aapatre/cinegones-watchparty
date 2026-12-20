'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeAction } = require('../src/shared/sync');

const L = (pos, pause = false, speed = 1) => ({ pos, pause, speed });

test('in sync: no action', () => {
  assert.deepEqual(computeAction(L(100), L(100.1)), {});
});

test('small drift under the soft threshold is ignored', () => {
  assert.deepEqual(computeAction(L(100), L(100.25)), {});
});

test('moderate lag: speed up 5%', () => {
  const a = computeAction(L(100), L(101));
  assert.equal(a.seek, undefined);
  assert.ok(Math.abs(a.speed - 1.05) < 1e-9);
});

test('moderate lead: slow down 5%', () => {
  const a = computeAction(L(101), L(100));
  assert.ok(Math.abs(a.speed - 0.95) < 1e-9);
});

test('large drift: seek and keep normal speed', () => {
  assert.deepEqual(computeAction(L(100), L(110)), { seek: 110 });
});

test('returns to normal speed once caught up', () => {
  assert.deepEqual(computeAction(L(100.05, false, 1.05), L(100)), { speed: 1 });
});

test('host paused: pause and snap to host position', () => {
  assert.deepEqual(computeAction(L(100, false), L(105, true)), { pause: true, seek: 105 });
});

test('host paused, already paused and aligned: nothing to do', () => {
  assert.deepEqual(computeAction(L(105, true), L(105.05, true)), {});
});

test('host resumes: unpause', () => {
  assert.deepEqual(computeAction(L(105, true), L(105, false)), { pause: false });
});

test('follows host playback speed', () => {
  assert.deepEqual(computeAction(L(100), L(100, false, 1.5)), { speed: 1.5 });
});

test('"Sync now" thresholds snap even small drift (0.2 s) with a seek', () => {
  const force = { softThreshold: 0.15, hardThreshold: 0.15 };
  assert.deepEqual(computeAction(L(100), L(100.2), force), { seek: 100.2 });
  assert.deepEqual(computeAction(L(100), L(100.1), force), {}, 'already within 0.15 s: leave alone');
  assert.deepEqual(computeAction(L(100, true), L(100.2, false), force), { pause: false, seek: 100.2 });
});

test('no media loaded locally: no action', () => {
  assert.deepEqual(computeAction({ pos: null, pause: true, speed: 1 }, L(10)), {});
});
