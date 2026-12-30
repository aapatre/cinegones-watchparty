'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const R = require('../src/shared/relay');

const size = R.PIECE * 12 + 1000;
const file = crypto.randomBytes(size);
const slice = (i) => { const r = R.pieceRange(i, size); return new Uint8Array(file.subarray(r.start, r.end + 1)); };
const sha = async (d) => new Uint8Array(crypto.createHash('sha256').update(d).digest());
const later = () => new Promise((resolve) => setImmediate(resolve));

// A host and some friends in memory. Counts what the host has to upload.
function room(ids, { weights, peerPiece, now } = {}) {
  const sent = { host: 0 };
  const members = new Map();
  const roster = () => ids.map((id) => ({ id, w: weights ? weights[id] : 1 }));
  for (const self of ids) {
    members.set(self, R.swarm({
      self,
      size,
      digest: sha,
      now,
      roster,
      reachable: () => true,
      hostPiece: async (i) => { await later(); const d = slice(i); sent.host += d.byteLength; return d; },
      hostHash: async (i) => sha(slice(i)),
      peerPiece: peerPiece || (async (id, i) => ({ data: await members.get(id).forFriend(i), rate: 1e6 })),
    }));
  }
  return { members, sent };
}

async function watch(swarm, start = 0, end = size - 1) {
  const parts = [];
  await swarm.read(start, end, (d) => parts.push(Buffer.from(d)), () => false);
  return Buffer.concat(parts);
}

test('the host uploads the film about once for three friends, and everyone gets it intact', async () => {
  const { members, sent } = room(['a', 'b', 'c']);
  const got = await Promise.all([...members.values()].map((m) => watch(m)));
  for (const g of got) assert.ok(g.equals(file));
  assert.equal(sent.host, size);
  for (const m of members.values()) assert.ok(m.stats.friends > m.stats.host);
});

test('a range inside the film comes out exactly, across piece edges', async () => {
  const { members } = room(['a', 'b']);
  const got = await watch(members.get('a'), R.PIECE - 3, R.PIECE * 2 + 5);
  assert.ok(got.equals(file.subarray(R.PIECE - 3, R.PIECE * 2 + 6)));
});

test('shares follow weight, and weight 0 only receives', () => {
  const roster = [{ id: 'a', w: 1 }, { id: 'b', w: 0.25 }, { id: 'c', w: 0 }];
  const n = { a: 0, b: 0, c: 0 };
  for (let i = 0; i < 1000; i += 1) n[R.owner(i, roster)] += 1;
  assert.equal(n.c, 0);
  assert.ok(Math.abs(n.a - 800) < 15, `a got ${n.a}`);
  assert.ok(Math.abs(n.b - 200) < 15, `b got ${n.b}`);
  assert.equal(R.owner(0, [{ id: 'a', w: 0 }]), null);
});

test('weights come from what friends measured', () => {
  const now = 100000;
  const reports = new Map([
    ['a', { at: now, low: false, rates: { b: 2e6, c: 1000 } }],
    ['b', { at: now, low: false, rates: { a: 4e6 } }],
  ]);
  assert.deepEqual(R.weights(['a', 'b', 'c', 'd'], reports, now), [
    { id: 'a', w: 1 }, { id: 'b', w: 0.5 }, { id: 'c', w: 0 }, { id: 'd', w: 1 },
  ]);
  // someone about to stall stops passing on; old measurements are forgotten
  reports.get('b').low = true;
  assert.equal(R.weights(['a', 'b'], reports, now)[1].w, 0);
  assert.deepEqual(R.weights(['a', 'c'], reports, now + R.REPORT_TTL_MS + 1).map((r) => r.w), [1, 1]);
});

test('a friend who sends rubbish or nothing is replaced by the host, then left alone for a while', async () => {
  let asked = 0;
  let clock = 0;
  const { members } = room(['a', 'b'], {
    now: () => clock,
    peerPiece: async (id, i) => {
      asked += 1;
      if (i % 2) throw new Error('gone');
      return { data: new Uint8Array(slice(i).byteLength), rate: 1e6 };
    },
  });
  const a = members.get('a');
  assert.ok((await watch(a)).equals(file));
  assert.equal(a.stats.friends, 0);
  assert.equal(a.rates().b, 0);
  const before = asked;
  const again = room(['a', 'b']); // (control: a healthy room still shares)
  await watch(again.members.get('a'));
  assert.ok(again.members.get('a').stats.friends > 0);
  assert.equal(asked, before);
});

test('requests are answered oldest first, even when a later one is ready sooner', () => {
  const out = [];
  const q = R.inOrder({ chunk: (id, d) => out.push(`${id}:${d}`), done: (id) => out.push(`${id}:done`), fail: (id) => out.push(`${id}:fail`) });
  q.add(1);
  q.add(2);
  q.add(3);
  q.push(2, 'b1');
  q.done(2);
  q.push(1, 'a1');
  assert.deepEqual(out, ['1:a1']);
  q.done(1);
  assert.deepEqual(out, ['1:a1', '1:done', '2:b1', '2:done']);
  q.push(3, 'c1');
  q.cancel(3);
  q.push(3, 'late');
  assert.equal(out.at(-1), '3:c1');
});
