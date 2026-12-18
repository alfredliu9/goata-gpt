// Live end-to-end check against the deployed Supabase function: signup, ranked match, friend 1v1, report.
// Usage: node scripts/smoke.mjs   (creates throwaway smoke_* accounts; delete them after with the SQL in README)
import assert from 'node:assert/strict';
import { synthWalk } from '../test/goata.test.js';
import { API } from '../public/config.js';

const call = async (path, token, body, method = body ? 'POST' : 'GET') => {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'content-type': 'application/json', ...(token && { 'x-goata-token': token }) }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${j.error}`), { status: r.status }); return j;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tag = Date.now().toString(36).slice(-5);
const a = await call('users', null, { handle: `smoke_a_${tag}` }); await sleep(3200);
const b = await call('users', null, { handle: `smoke_b_${tag}` });
console.log('signup ok');

// ranked: both join, poll until matched
await call('queue/join', a.token, {}); await call('queue/join', b.token, {});
let ma, mb;
for (let i = 0; i < 10 && !(ma && mb); i++) { ma ||= (await call('sync', a.token, {})).match; mb ||= (await call('sync', b.token, {})).match; await sleep(500); }
assert.ok(ma && mb && ma.id === mb.id && ma.kind === 'ranked', 'players paired');
assert.notEqual(ma.initiator, mb.initiator);
await call('match/signal', a.token, { matchId: ma.id, msgs: [{ sdp: { type: 'offer', sdp: 'x' } }] });
const sb = await call('sync', b.token, {});
assert.deepEqual(sb.signals, [{ sdp: { type: 'offer', sdp: 'x' } }], 'signal relayed');
await call('match/ready', a.token, { matchId: ma.id }); await call('match/ready', b.token, { matchId: ma.id });
const live = (await call('sync', a.token, {})).match;
assert.equal(live.state, 'live'); assert.ok(live.startsInMs > 0 && live.startsInMs <= 4000);
const ack = await call('match/submit', a.token, { matchId: ma.id, frames: synthWalk({ good: true }) });
assert.ok(ack.ok && ack.preview.score > 80);
await call('match/submit', b.token, { matchId: ma.id, frames: synthWalk({ good: false }) });
const res = (await call('sync', a.token, {})).match;
assert.equal(res.state, 'done'); assert.equal(res.result.winnerId, a.user.id);
assert.equal(res.result.players.find(p => p.id === a.user.id).eloAfter, 1020); assert.equal(res.result.me.elo, 1020);
console.log('ranked ok', res.result.players.map(p => `${p.handle}:${p.final}`).join(' vs '));

// friend 1v1 via code
const { code } = await call('challenge/create', a.token, {});
await call('sync', a.token, {});
await assert.rejects(call('challenge/join', a.token, { code }), /yourself/);
const j = await call('challenge/join', b.token, { code });
assert.equal(j.match.kind, 'friend');
const fa = (await call('sync', a.token, {})).match; assert.equal(fa.id, j.match.id);
await call('match/ready', a.token, { matchId: fa.id }); await call('match/ready', b.token, { matchId: fa.id });
await call('match/submit', a.token, { matchId: fa.id, frames: synthWalk({ good: false }) });
await call('match/submit', b.token, { matchId: fa.id, frames: synthWalk({ good: true }) });
const fr = (await call('sync', b.token, {})).match;
assert.equal(fr.result.winnerId, b.user.id); assert.equal(fr.result.casual, true);
assert.equal(fr.result.me.elo, 980, 'friend match leaves rating unchanged');
await assert.rejects(call('challenge/join', b.token, { code }), /expired/);
console.log('friend ok');

assert.equal((await call('report', a.token, { userId: b.user.id, reason: 'smoke test' })).ok, true);
const me = await call('me', a.token);
assert.equal(me.matches.length, 2);
assert.ok((await call('ice', a.token)).iceServers.length);
await assert.rejects(call('admin/ghosts', a.token), /Admins only/);
console.log('report/me/ice/admin-guard ok');
console.log(`ALL OK (accounts smoke_a_${tag}, smoke_b_${tag})`);
