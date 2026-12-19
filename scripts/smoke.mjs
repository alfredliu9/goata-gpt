// Live end-to-end check against the deployed Supabase function: guests, stats, ranked queue, friend 1v1, report, sign-out.
// Usage: node scripts/smoke.mjs   (creates two throwaway guests; they add to the battle and guest counts)
// Guests are unrated, so this checks that ratings stay put. Rated ELO maths is covered by the unit tests.
import assert from 'node:assert/strict';
import { synthWalk, synthMove } from '../shared/synth.js';
import { MOVE_IDS } from '../shared/moves.js';
import { API } from '../public/config.js';

const call = async (path, token, body, method = body ? 'POST' : 'GET') => {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'content-type': 'application/json', ...(token && { 'x-goata-token': token }) }, body: body && JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${j.error}`), { status: r.status }); return j;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tag = Date.now().toString(36).slice(-5);
const s0 = await call('stats');
for (const k of ['online', 'liveGames', 'inQueue', 'battles', 'accounts', 'guests']) assert.equal(typeof s0[k], 'number', `stats.${k}`);
await assert.rejects(call('users', null, { handle: 'x_' + tag }), /404/); // handle-only signup is gone
await assert.rejects(call('auth/email/start', null, { email: 'not-an-email' }), /valid email/);
const a = await call('guest', null, {}); await sleep(2200);
const b = await call('guest', null, {});
assert.ok(a.user.isGuest && /^Guest-/.test(a.user.handle));
assert.equal((await call('me', a.token)).user.isGuest, true);
await assert.rejects(call('admin/stats', a.token), /Admins only/);
console.log('guests ok', a.user.handle, b.user.handle);

// ranked: both join, poll until matched
await call('queue/join', a.token, {}); await call('queue/join', b.token, {});
let ma, mb;
for (let i = 0; i < 10 && !(ma && mb); i++) { ma ||= (await call('sync', a.token, {})).match; mb ||= (await call('sync', b.token, {})).match; await sleep(500); }
assert.ok(ma && mb && ma.id === mb.id && ma.kind === 'ranked', 'players paired');
assert.notEqual(ma.initiator, mb.initiator);
await call('match/signal', a.token, { matchId: ma.id, msgs: [{ sdp: { type: 'offer', sdp: 'x' } }] });
const sb = await call('sync', b.token, {});
assert.equal(sb.match.opponent.guest, true);
assert.deepEqual(sb.signals, [{ sdp: { type: 'offer', sdp: 'x' } }], 'signal relayed');
await call('match/ready', a.token, { matchId: ma.id }); await call('match/ready', b.token, { matchId: ma.id });
const live = (await call('sync', a.token, {})).match;
assert.equal(live.state, 'live');
const liveB = (await call('sync', b.token, {})).match;
const [first, second] = live.order === 1 ? [live, liveB] : [liveB, live];
assert.deepEqual([first.order, second.order], [1, 2], 'one walks first, one second');
assert.ok(MOVE_IDS.includes(live.move) && live.move === liveB.move, 'both players get the same movement');
assert.equal(live.timing.recordMs, liveB.timing.recordMs);
assert.ok(first.startsInMs > 0 && first.startsInMs <= 5000, 'first player starts after the 5s countdown');
assert.ok(Math.abs(second.startsInMs - first.oppStartsInMs) < 3000, 'both phones agree when the second walk starts');
const gap = second.startsInMs - first.startsInMs - live.timing.recordMs;
assert.ok(gap > 6000 && gap < 10000, `second player starts after the first one's clip + 8s gap (${gap})`);
console.log('turns ok', live.move, Math.round(first.startsInMs / 1000) + 's then ' + Math.round(second.startsInMs / 1000) + 's');
const ack = await call('match/submit', a.token, { matchId: ma.id, frames: synthMove(live.move, { good: true }) });
assert.ok(ack.ok && ack.preview.score > 80);
await call('match/submit', b.token, { matchId: ma.id, frames: synthMove(live.move, { good: false }) });
const res = (await call('sync', a.token, {})).match;
assert.equal(res.state, 'done'); assert.equal(res.result.winnerId, a.user.id);
assert.equal(res.result.players.find(p => p.id === a.user.id).eloAfter, 1000, 'guest ratings unchanged'); assert.equal(res.result.me.elo, 1000);
assert.match(res.result.summary, /guest/i); assert.equal(res.result.move, live.move);
const s1 = await call('stats'); assert.ok(s1.battles >= s0.battles + 1, 'guest battle counted'); assert.ok(s1.guests >= s0.guests + 2);
console.log('ranked ok', res.result.players.map(p => `${p.handle}:${p.final}`).join(' vs '));

// friend 1v1 via code
const { code } = await call('challenge/create', a.token, {});
await call('sync', a.token, {});
await assert.rejects(call('challenge/join', a.token, { code }), /yourself/);
const j = await call('challenge/join', b.token, { code });
assert.equal(j.match.kind, 'friend');
const fa = (await call('sync', a.token, {})).match; assert.equal(fa.id, j.match.id);
await call('match/ready', a.token, { matchId: fa.id }); await call('match/ready', b.token, { matchId: fa.id });
assert.ok(MOVE_IDS.includes(fa.move));
await call('match/submit', a.token, { matchId: fa.id, frames: synthMove(fa.move, { good: false }) });
await call('match/submit', b.token, { matchId: fa.id, frames: synthMove(fa.move, { good: true }) });
const fr = (await call('sync', b.token, {})).match;
assert.equal(fr.result.winnerId, b.user.id); assert.equal(fr.result.casual, true);
assert.equal(fr.result.me.elo, 1000, 'friend match leaves rating unchanged');
await assert.rejects(call('challenge/join', b.token, { code }), /expired/);
console.log('friend ok');

assert.equal((await call('report', a.token, { userId: b.user.id, reason: 'smoke test' })).ok, true);
const me = await call('me', a.token);
assert.equal(me.matches.length, 2);
assert.ok((await call('ice', a.token)).iceServers.length);
await assert.rejects(call('admin/ghosts', a.token), /Admins only/);
console.log('report/me/ice/admin-guard ok');
const lb = await call('leaderboard');
assert.ok(lb.users.every(u => u.id !== a.user.id), 'guests stay off the ladder');
assert.ok(Array.isArray(lb.logbook) && typeof lb.moves === 'object', 'ladder has log book + movement boards');
assert.ok(lb.logbook.every(u => u.id !== a.user.id && u.id !== b.user.id), 'guests get no log book');
assert.equal(me.logbook, null, 'guests get no log book');
await assert.rejects(call(`player/${a.user.id}`), /404/, 'guests have no public page');
await call('auth/logout', b.token, {});
await assert.rejects(call('me', b.token), /401/);
console.log('ladder/logout ok');
console.log(`ALL OK (guests ${a.user.handle}, ${b.user.handle})`);
