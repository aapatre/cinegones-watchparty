'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { keyKind, validUrl, problems } = require('../src/shared/configcheck');

const jwt = (payload) => 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';

test('key kinds: publishable, secret, and anything else', () => {
  assert.equal(keyKind('sb_publishable_abc123_XYZ'), 'publishable');
  assert.equal(keyKind(jwt({ role: 'anon' })), 'publishable');
  assert.equal(keyKind('sb_secret_abc123'), 'secret');
  assert.equal(keyKind(jwt({ role: 'service_role' })), 'secret');
  assert.equal(keyKind(jwt({ role: 'authenticated' })), 'invalid');
  assert.equal(keyKind('hello'), 'invalid');
  assert.equal(keyKind(''), 'invalid');
  assert.equal(keyKind(undefined), 'invalid');
  assert.equal(keyKind('a.b.c'), 'invalid');
});

test('project URL must be an https supabase.co address', () => {
  assert.ok(validUrl('https://abcdefgh.supabase.co'));
  assert.ok(validUrl('https://abcdefgh.supabase.co/'));
  assert.ok(!validUrl('http://abcdefgh.supabase.co'));
  assert.ok(!validUrl('https://abcdefgh.supabase.co.evil.com'));
  assert.ok(!validUrl('https://evil.com/?x=.supabase.co'));
  assert.ok(!validUrl(''));
});

test('a good config has no problems; the example file and secret keys are refused', () => {
  assert.deepEqual(problems({ supabaseUrl: 'https://abcdefgh.supabase.co', supabaseAnonKey: 'sb_publishable_abc' }), []);
  assert.equal(problems({ supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co', supabaseAnonKey: 'YOUR-ANON-PUBLIC-KEY' }).length, 2);
  const secret = problems({ supabaseUrl: 'https://abcdefgh.supabase.co', supabaseAnonKey: 'sb_secret_abc' });
  assert.equal(secret.length, 1);
  assert.match(secret[0], /SECRET/);
  assert.equal(problems(null).length, 1);
  assert.equal(problems({}).length, 2);
});
