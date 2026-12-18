// Live check of the ghost path: admin uploads a video + walk, a lone player gets matched against it after 15 s.
// Usage: node scripts/smoke-ghost.mjs <admin-account-json>   (the account must have is_admin = true)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { synthWalk } from '../test/goata.test.js';
import { call } from '../public/net.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const admin = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const up = await call('admin/ghosts/upload', admin.token, { type: 'video/mp4' });
const put = await fetch(up.signedUrl, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: new Uint8Array(2048) });
assert.ok(put.ok, `upload ${put.status} ${await put.text()}`);
const { ghost } = await call('admin/ghosts', admin.token, { path: up.path, label: 'smoke ghost', frames: synthWalk({ good: true }) });
assert.ok(ghost.final > 80);
assert.equal((await fetch(ghost.videoUrl, { method: 'HEAD' })).status, 200, 'ghost video is publicly playable');
console.log('ghost added', ghost.final, ghost.elo);

await sleep(3200);
const p = await call('users', null, { handle: `smoke_p_${Date.now().toString(36).slice(-4)}` });
await call('queue/join', p.token, {});
let m; const t0 = Date.now();
while (!m && Date.now() - t0 < 30000) { const s = await call('sync', p.token, {}); m = s.match; if (!m) await sleep(1500); }
const waited = Date.now() - t0;
assert.ok(m && m.kind === 'ghost', 'ghost match after waiting');
assert.ok(waited >= 13000, `ghost came after ${waited} ms`);
assert.equal(m.opponent.videoUrl, ghost.videoUrl);
await call('match/ready', p.token, { matchId: m.id });
assert.equal((await call('sync', p.token, {})).match.state, 'live');
await call('match/submit', p.token, { matchId: m.id, frames: synthWalk({ good: false }) });
const r = (await call('sync', p.token, {})).match;
assert.equal(r.state, 'done'); assert.equal(r.result.ghost, true); assert.equal(r.result.winnerId, ghost.id);
assert.ok(r.result.me.elo < 1000);
console.log('ghost battle ok', r.result.players.map(x => `${x.handle}:${x.final}`).join(' vs '), 'elo', r.result.me.elo);
await call(`admin/ghosts/${ghost.id}`, admin.token, undefined, 'DELETE');
console.log('ALL OK');
