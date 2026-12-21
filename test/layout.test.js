'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/shared/layout');
const U = require('../src/shared/callutil');

test('sidebar width stays within the limits', () => {
  assert.equal(L.clampSidebar(100, 1600), L.MIN_SIDE);
  assert.equal(L.clampSidebar(5000, 1600), L.MAX_SIDE);
  assert.equal(L.clampSidebar(450, 1600), 450);
  assert.equal(L.clampSidebar(NaN, 1600), L.DEFAULT_SIDE);
  assert.equal(L.clampSidebar(undefined, 1600), L.DEFAULT_SIDE);
  assert.equal(L.clampSidebar(400.6, 1600), 401, 'whole pixels');
});

test('the video always keeps its minimum width, even in a small window', () => {
  for (const winW of [760, 800, 1000, 1280, 1920]) {
    for (const want of [200, 340, 500, 640, 900]) {
      const side = L.clampSidebar(want, winW);
      const videoW = winW - L.sideTotal(want, false, winW);
      assert.ok(side >= L.MIN_SIDE);
      if (winW - L.MIN_SIDE - L.HANDLE_W >= L.MIN_VIDEO) assert.ok(videoW >= L.MIN_VIDEO, `win ${winW} want ${want}: video ${videoW}`);
    }
  }
  assert.equal(L.sideTotal(340, false, 760), 340 + L.HANDLE_W, 'the default fits the smallest window');
});

test('collapsed sidebar leaves only the thin rail', () => {
  assert.equal(L.sideTotal(500, true, 1600), L.RAIL_W);
  assert.ok(L.RAIL_W < L.MIN_SIDE);
});

test('speaker view: most recent speaker wins, never someone who never spoke', () => {
  const c = [{ id: 'a', lastSpoke: 100 }, { id: 'b', lastSpoke: 300 }, { id: 'c', lastSpoke: 0 }];
  assert.equal(U.pickMain(c, 'a'), 'b');
  assert.equal(U.pickMain([{ id: 'a', lastSpoke: 0 }, { id: 'b', lastSpoke: 0 }], 'b'), 'b', 'nobody spoke: keep the current one');
  assert.equal(U.pickMain([{ id: 'a', lastSpoke: 0 }, { id: 'b', lastSpoke: 0 }], 'gone'), 'a', 'current left: the first one');
  assert.equal(U.pickMain([], 'a'), null);
  assert.equal(U.pickMain(undefined, 'a'), null);
  assert.equal(U.pickMain([{ id: 'x', lastSpoke: 5 }], null), 'x');
});

test('layout names: unknown values fall back to the default', () => {
  assert.deepEqual(U.LAYOUTS, ['stack', 'speaker', 'grid']);
  assert.equal(U.DEFAULT_LAYOUT, 'stack');
  assert.equal(U.validLayout('grid'), 'grid');
  assert.equal(U.validLayout('overlay'), 'stack');
  assert.equal(U.validLayout(undefined), 'stack');
  assert.equal(U.validLayout('__proto__'), 'stack');
});
