import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { synthWalk } from './goata.test.js';

process.env.DB_PATH = ':memory:'; process.env.PORT = '0'; process.env.SIGNUP_COOLDOWN_MS = '0'; process.env.GHOST_AFTER_MS = '1500'; delete process.env.CF_TURN_KEY_ID; delete process.env.TURN_URLS;
const { server } = await import('../server/index.js');
await new Promise(r => server.listening ? r() : server.once('listening', r));
const base = `http://localhost:${server.address().port}`;
after(() => server.close());

const signup = async handle => (await (await fetch(`${base}/api/users`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle }) })).json());
const once = (s, ev) => new Promise(r => s.once(ev, r));

test('full GOATA-off: match, submit, judge, ELO settle', { timeout: 20000 }, async () => {
  const [a, b] = [await signup('goodwalker'), await signup('heelslammer')];
  assert.equal((await signup('GoodWalker')).error, 'That handle is taken.');
  const sa = connect(base, { auth: { token: a.token } }), sb = connect(base, { auth: { token: b.token } });
  await Promise.all([once(sa, 'connect'), once(sb, 'connect')]);
  sa.emit('queue:join'); await once(sa, 'queue:waiting');
  const found = [once(sa, 'match:found'), once(sb, 'match:found')];
  sb.emit('queue:join');
  const [fa, fb] = await Promise.all(found);
  assert.equal(fa.initiator, true); assert.equal(fb.opponent.handle, 'goodwalker');
  const go = [once(sa, 'match:go'), once(sb, 'match:go')];
  sa.emit('match:ready'); sb.emit('match:ready');
  await Promise.all(go);
  const results = [once(sa, 'match:result'), once(sb, 'match:result')];
  const ackA = await new Promise(r => sa.emit('match:submit', { frames: synthWalk({ good: true }), keyframes: ['data:image/jpeg;base64,AAAA', 'javascript:alert(1)'] }, r));
  assert.ok(ackA.ok && ackA.preview.score > 80);
  sb.emit('match:submit', { frames: synthWalk({ good: false }) }, () => {});
  const [ra] = await Promise.all(results);
  assert.equal(ra.judge, 'metrics');
  assert.equal(ra.winnerId, a.user.id);
  assert.equal(ra.players[0].eloAfter, 1020); assert.equal(ra.players[1].eloAfter, 980);
  const lb = await (await fetch(`${base}/api/leaderboard`)).json();
  assert.deepEqual(lb.users.map(u => u.handle), ['goodwalker', 'heelslammer']);
  const me = await (await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${a.token}` } })).json();
  assert.equal(me.user.wins, 1); assert.equal(me.matches.length, 1);
  sa.close(); sb.close();
});

test('disconnect while live = forfeit', { timeout: 20000 }, async () => {
  const [a, b] = [await signup('stayer'), await signup('quitter')];
  const sa = connect(base, { auth: { token: a.token } }), sb = connect(base, { auth: { token: b.token } });
  await Promise.all([once(sa, 'connect'), once(sb, 'connect')]);
  sa.emit('queue:join'); await once(sa, 'queue:waiting');
  const f = once(sa, 'match:found'); sb.emit('queue:join'); await f;
  const go = once(sa, 'match:go'); sa.emit('match:ready'); sb.emit('match:ready'); await go;
  const left = once(sa, 'opponent:left'); sb.close(); await left;
  const res = once(sa, 'match:result');
  sa.emit('match:submit', { frames: synthWalk({ good: false }) }, () => {});
  const r = await res;
  assert.equal(r.winnerId, a.user.id);
  sa.close();
});

test('solo analyze endpoint + auth', async () => {
  const u = await signup('soloist');
  const noAuth = await fetch(`${base}/api/analyze`, { method: 'POST' });
  assert.equal(noAuth.status, 401);
  const r = await (await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${u.token}` }, body: JSON.stringify({ frames: synthWalk() }) })).json();
  assert.ok(r.final > 80 && r.fixes && r.verdict, JSON.stringify(r).slice(0, 200));
});

test('non-function ack cannot crash the server; leaver can play a fresh match', { timeout: 20000 }, async () => {
  const [a, b, c] = [await signup('crasher'), await signup('victim'), await signup('third')];
  const sa = connect(base, { auth: { token: a.token } }), sb = connect(base, { auth: { token: b.token } });
  await Promise.all([once(sa, 'connect'), once(sb, 'connect')]);
  sa.emit('match:submit', {}, 1); // used to throw "ack is not a function" and kill the process
  sa.emit('queue:join'); await once(sa, 'queue:waiting');
  const f = once(sa, 'match:found'); sb.emit('queue:join'); const m1 = await f;
  const go = once(sb, 'match:go'); sa.emit('match:ready'); sb.emit('match:ready'); await go;
  sa.emit('match:submit', { frames: [] }, 1);
  // b leaves mid-match and immediately joins a new one with c
  const r1p = once(sa, 'match:result');
  sb.emit('match:leave');
  const sc = connect(base, { auth: { token: c.token } }); await once(sc, 'connect');
  sb.emit('queue:join'); await once(sb, 'queue:waiting');
  const f2 = once(sb, 'match:found'); sc.emit('queue:join'); const m2 = await f2;
  assert.notEqual(m1.matchId, m2.matchId);
  const r1 = await r1p; // old match settles: leaver loses
  assert.equal(r1.matchId, m1.matchId);
  // b's new match must still work
  const go2 = once(sb, 'match:go'); sb.emit('match:ready'); sc.emit('match:ready'); const g2 = await go2;
  assert.equal(g2.matchId, m2.matchId);
  const ack = await new Promise(r => sb.emit('match:submit', { frames: synthWalk() }, r));
  assert.ok(ack.ok, 'leaver could not submit in their next match');
  [sa, sb, sc].forEach(s => s.close());
});

const auth = t => ({ 'content-type': 'application/json', authorization: `Bearer ${t}` });

test('empty queue → ghost battle against a real past walk; only the live player is rated', { timeout: 20000 }, async () => {
  const owner = await (await fetch(`${base}/api/leaderboard`)).json();
  const ghostOwner = owner.users.find(u => u.handle === 'goodwalker'); // has a saved ghost from the first test
  const p = await signup('ghostfighter');
  const s = connect(base, { auth: { token: p.token } }); await once(s, 'connect');
  const found = once(s, 'match:found');
  s.emit('queue:join');
  const f = await found;
  assert.equal(f.ghost, true); assert.ok(f.opponent.scoreToBeat > 0);
  const go = once(s, 'match:go'); s.emit('match:ready'); await go;
  const res = once(s, 'match:result');
  s.emit('match:submit', { frames: synthWalk({ good: false }) }, () => {});
  const r = await res;
  assert.equal(r.ghost, true);
  assert.notEqual(r.winnerId, p.user.id, 'bad walk should not beat a good ghost');
  assert.ok(r.players[0].eloAfter < 1000);
  const after = (await (await fetch(`${base}/api/leaderboard`)).json()).users.find(u => u.id === r.players[1].id);
  const before = owner.users.find(u => u.id === r.players[1].id);
  assert.equal(after.elo, before.elo, 'ghost owner rating must not move');
  assert.ok(ghostOwner);
  s.close();
});

test('challenge link → private unrated match', { timeout: 20000 }, async () => {
  const [h, g] = [await signup('host1'), await signup('guest1')];
  const sh = connect(base, { auth: { token: h.token } }), sg = connect(base, { auth: { token: g.token } });
  await Promise.all([once(sh, 'connect'), once(sg, 'connect')]);
  const created = once(sh, 'challenge:created'); sh.emit('challenge:create');
  const { code } = await created;
  assert.match(code, /^[A-Z0-9]{6}$/);
  const self = once(sh, 'challenge:invalid'); sh.emit('challenge:join', { code }); await self; // can't join own link
  const found = [once(sh, 'match:found'), once(sg, 'match:found')];
  sg.emit('challenge:join', { code });
  const [fh] = await Promise.all(found);
  assert.equal(fh.casual, true); assert.equal(fh.opponent.handle, 'guest1');
  const go = [once(sh, 'match:go'), once(sg, 'match:go')]; sh.emit('match:ready'); sg.emit('match:ready'); await Promise.all(go);
  const res = once(sh, 'match:result');
  sh.emit('match:submit', { frames: synthWalk({ good: true }) }, () => {});
  sg.emit('match:submit', { frames: synthWalk({ good: false }) }, () => {});
  const r = await res;
  assert.equal(r.casual, true); assert.equal(r.winnerId, h.user.id);
  assert.equal(r.players[0].eloAfter, r.players[0].eloBefore);
  const reused = once(sg, 'challenge:invalid'); sg.emit('challenge:join', { code }); await reused; // single use
  sh.close(); sg.close();
});

test('report, ICE config and health endpoints', async () => {
  const [a, b] = [await signup('reporter1'), await signup('reported1')];
  const ok = await fetch(`${base}/api/report`, { method: 'POST', headers: auth(a.token), body: JSON.stringify({ userId: b.user.id, reason: 'Inappropriate video' }) });
  assert.equal(ok.status, 200);
  const selfRep = await fetch(`${base}/api/report`, { method: 'POST', headers: auth(a.token), body: JSON.stringify({ userId: a.user.id }) });
  assert.equal(selfRep.status, 400);
  const ice = await (await fetch(`${base}/api/ice`, { headers: auth(a.token) })).json();
  assert.ok(ice.iceServers.length >= 1 && ice.iceServers.every(s => s.urls));
  assert.equal((await fetch(`${base}/api/ice`)).status, 401);
  assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), { ok: true });
});
