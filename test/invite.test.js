'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { make, parse, refOf } = require('../src/shared/invite.js');

const URL_ = 'https://abcdefgh.supabase.co';
const KEY = 'sb_publishable_abc123_XYZ-9';
const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.c2ln`;

test('an invite comes back as the same room and server', () => {
  const invite = make('AB2CD', URL_, KEY);
  assert.deepEqual(parse(invite), { code: 'AB2CD', server: { supabaseUrl: URL_, supabaseAnonKey: KEY } });
  assert.equal(parse(`Join my room:\n${invite}.`).server.supabaseAnonKey, KEY);
  assert.equal(parse(make('AB2CD', URL_ + '/', jwt('anon'))).server.supabaseAnonKey, jwt('anon'));
});

test('secret keys and other addresses never travel in an invite', () => {
  assert.equal(make('AB2CD', URL_, 'sb_secret_abcdefghij'), null);
  assert.equal(make('AB2CD', URL_, jwt('service_role')), null);
  assert.equal(make('AB2CD', 'https://example.com', KEY), null);
  assert.equal(parse('CG1:AB2CD:abcdefgh:sb_secret_abcdefghij'), null);
  assert.equal(parse('AB2CD'), null);
  assert.equal(refOf('https://evil.com/?x=.supabase.co'), null);
});
