'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/shared/subs');

test('only subtitle file types are accepted', () => {
  for (const n of ['a.srt', 'A.SRT', 'b.ass', 'c.ssa', 'd.vtt', 'e.sub', 'f.sup']) assert.ok(S.validExt(n), n);
  for (const n of ['a.exe', 'a.srt.exe', 'a', '', 'a.txt', 'a.js', undefined]) assert.ok(!S.validExt(n), String(n));
});

test('names are cleaned: no folders, no odd characters, never empty', () => {
  assert.equal(S.cleanName('C:\\Users\\x\\Movie (2020).en.srt'), 'Movie (2020).en.srt');
  assert.equal(S.cleanName('../../evil.srt'), 'evil.srt');
  assert.equal(S.cleanName('a<b>:"|?*.srt'), 'a_b______.srt');
  assert.equal(S.cleanName('...hidden.srt'), 'hidden.srt');
  assert.equal(S.cleanName(''), 'subtitles');
  assert.ok(S.cleanName('x'.repeat(500) + '.srt').length <= 80);
});

test('shared subtitles are checked before anything is written', () => {
  const ok = { name: 'a.srt', data: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nhi\n').toString('base64') };
  assert.ok(S.validShare(ok));
  assert.ok(!S.validShare({ ...ok, name: 'a.exe' }));
  assert.ok(!S.validShare({ ...ok, data: '' }));
  assert.ok(!S.validShare({ ...ok, data: 'not base64!!' }));
  assert.ok(!S.validShare({ ...ok, data: 'A'.repeat(S.MAX_B64 + 1) }));
  assert.ok(!S.validShare({ ...ok, name: 'a'.repeat(300) + '.srt' }));
  assert.ok(!S.validShare(null));
  assert.ok(!S.validShare({ name: 5, data: 'AAAA' }));
});
