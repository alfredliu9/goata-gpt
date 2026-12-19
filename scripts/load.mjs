// Load test against the live backend: N throwaway guests play ranked battles at real client timing
// (same poll intervals as public/net.js, real 4s countdown + 16s recording, full-size walk uploads).
// Usage: node scripts/load.mjs <players> <battlesEach> [out.json]
// Writes the guest ids it created to out.json so they can be deleted afterwards. Each player is ~25 backend calls per battle.
import { writeFileSync } from 'node:fs';
import { synthMove } from '../shared/synth.js';
import { MOVE_IDS } from '../shared/moves.js';
import { API } from '../public/config.js';

const N = +process.argv[2] || 20, ROUNDS = +process.argv[3] || 1, OUT = process.argv[4] || 'load-guests.json';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lat = new Map(), codes = new Map(), errors = new Map();
const note = (m, k) => m.set(k, (m.get(k) || 0) + 1);

async function call(path, token, body) {
  const route = path.split('?')[0], t0 = performance.now();
  let status = 0;
  try {
    const r = await fetch(`${API}/${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { 'x-goata-token': token }) }, body: body && JSON.stringify(body) });
    status = r.status;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { note(errors, `${route} ${status} ${j.error || ''}`.trim()); throw Object.assign(new Error(j.error), { status }); }
    return j;
  } catch (e) { if (!status) note(errors, `${route} network ${e.cause?.code || e.message}`); throw e; }
  finally { (lat.get(route) || lat.set(route, []).get(route)).push(performance.now() - t0); note(codes, status); }
}

const clips = Object.fromEntries(MOVE_IDS.map(m => [m, { good: synthMove(m, { good: true }), bad: synthMove(m, { good: false }) }]));
const moves = {}; // how many matches got each movement
const done = { battles: 0, cancelled: 0, stuck: 0 };

async function player(i, token) {
  const seen = new Set(); // like the real client: ignore a match we already finished
  for (let r = 0; r < ROUNDS; r++) {
    await sleep(Math.random() * 3000); // people don't all press Play in the same millisecond
    try { await call('queue/join', token, {}); } catch { continue; }
    const started = Date.now();
    let m = null, submitted = false, readied = false;
    while (Date.now() - started < 120_000) {
      let s; try { s = await call('sync', token, {}); } catch { await sleep(2500); continue; }
      m = s.match && !seen.has(s.match.id) ? s.match : null;
      if (m?.state === 'done') { done.battles++; seen.add(m.id); break; }
      if (m?.state === 'cancelled') { done.cancelled++; seen.add(m.id); break; }
      if (m?.state === 'connecting' && !readied) { readied = true; await sleep(1500 + Math.random() * 1500); call('match/ready', token, { matchId: m.id }).catch(() => {}); }
      if (m?.state === 'live' && !submitted && m.startsInMs != null) {
        submitted = true;
        if (m.order === 1) moves[m.move] = (moves[m.move] || 0) + 1;
        await sleep(Math.max(0, m.startsInMs) + m.timing.recordMs); // countdown + recording, like a real phone
        await call('match/submit', token, { matchId: m.id, frames: clips[m.move || 'walk'][i % 2 ? 'good' : 'bad'] }).catch(() => {});
        continue;
      }
      await sleep(m?.state === 'connecting' ? 800 : m?.state === 'judging' ? 1200 : 2500);
    }
    if (m?.state !== 'done' && m?.state !== 'cancelled') done.stuck++;
  }
}

const t0 = Date.now();
console.log(`creating ${N} guests…`);
const guests = [];
for (let i = 0; i < N; i += 10) {
  const batch = await Promise.all(Array.from({ length: Math.min(10, N - i) }, () => call('guest', null, {}).catch(e => null)));
  guests.push(...batch.filter(Boolean));
  await sleep(1100);
}
writeFileSync(OUT, JSON.stringify(guests.map(g => g.user.id)));
console.log(`${guests.length} guests ready (${((Date.now() - t0) / 1000).toFixed(0)}s). Playing ${ROUNDS} battle(s) each…`);
const peak = setInterval(async () => { try { const s = await call('stats'); console.log(`  live games ${s.liveGames} · queue ${s.inQueue} · online ${s.online} · done ${done.battles}`); } catch {} }, 10_000);
const tp = Date.now();
await Promise.all(guests.map((g, i) => player(i, g.token)));
clearInterval(peak);

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; };
const total = [...lat.values()].reduce((n, a) => n + a.length, 0);
console.log(`\n${guests.length} players · ${((Date.now() - tp) / 1000).toFixed(0)}s · ${total} requests (${(total / ((Date.now() - tp) / 1000)).toFixed(1)}/s)`);
console.log(`player-sides finished ${done.battles} · cancelled ${done.cancelled} · stuck ${done.stuck}`);
console.log('movements', JSON.stringify(moves));
console.log('route'.padEnd(18), 'n'.padStart(6), 'p50'.padStart(7), 'p95'.padStart(7), 'p99'.padStart(7), 'max'.padStart(7));
for (const [r, a] of [...lat].sort((x, y) => y[1].length - x[1].length))
  console.log(r.padEnd(18), String(a.length).padStart(6), ...[0.5, 0.95, 0.99, 1].map(p => `${pct(a, p).toFixed(0)}ms`.padStart(7)));
console.log('status codes', Object.fromEntries(codes));
if (errors.size) console.log('errors', Object.fromEntries(errors));
