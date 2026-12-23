'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { options } = require('../src/shared/tracks.js');

const list = [
  { id: 1, type: 'video', selected: true },
  { id: 1, type: 'audio', lang: 'eng', selected: true, 'demux-channel-count': 6 },
  { id: 2, type: 'audio', lang: 'fre', title: 'Commentary' },
  { id: 1, type: 'sub' },
  { id: 2, type: 'sub', lang: 'ger', forced: true },
];

test('audio tracks get readable names and keep the selection', () => {
  assert.deepEqual(options(list, 'audio'), [
    { id: 1, label: 'English · 6 channels', selected: true },
    { id: 2, label: 'French · Commentary', selected: false },
  ]);
});

test('subtitle tracks without a language are numbered', () => {
  assert.deepEqual(options(list, 'sub').map((o) => o.label), ['Track 1', 'German · forced']);
});

test('nothing loaded gives no choices; odd language codes do not throw', () => {
  assert.deepEqual(options(null, 'audio'), []);
  assert.equal(options([{ id: 1, type: 'audio', lang: '??' }], 'audio')[0].label, '??');
});
