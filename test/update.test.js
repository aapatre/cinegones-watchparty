'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { check, isNewer } = require('../src/shared/update.js');

const reply = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });

test('versions are compared number by number', () => {
  assert.equal(isNewer('v0.1.10', '0.1.9'), true);
  assert.equal(isNewer('1.0.0', '0.9.9'), true);
  assert.equal(isNewer('0.1.8', '0.1.8'), false);
  assert.equal(isNewer('0.1.7', '0.1.8'), false);
  assert.equal(isNewer('nightly', '0.1.8'), false);
});

test('a newer release is reported; no release at all counts as up to date', async () => {
  assert.deepEqual(await check('0.1.8', reply(200, { tag_name: 'v0.2.0' })), { ok: true, current: '0.1.8', latest: '0.2.0', newer: true });
  assert.deepEqual(await check('0.1.8', reply(404, {})), { ok: true, current: '0.1.8', newer: false });
});

test('errors are quiet: offline, rate limited, odd answers', async () => {
  const offline = async () => { throw new Error('offline'); };
  for (const f of [offline, reply(403, {}), reply(200, {}), reply(200, { tag_name: '<img>' })]) {
    assert.deepEqual(await check('0.1.8', f), { ok: false, current: '0.1.8' });
  }
});
