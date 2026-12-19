import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGait } from '../shared/analysis.js';
import { eloUpdate, rankFor } from '../shared/ranks.js';

import { synthWalk } from '../shared/synth.js';
export { synthWalk };

test('engine separates a textbook walk from a poor one', () => {
  const good = analyzeGait(synthWalk({ good: true })), bad = analyzeGait(synthWalk({ good: false }));
  assert.ok(good.ok && bad.ok);
  const show = a => Object.fromEntries(a.metrics.map(m => [m.key, `${m.value} → ${m.score}`]));
  console.log('GOOD', good.score, good.confidence, show(good), good.stats);
  console.log('BAD ', bad.score, bad.confidence, show(bad), bad.stats);
  assert.ok(good.score >= 80, `good walk scored ${good.score}`);
  assert.ok(bad.score <= 50, `bad walk scored ${bad.score}`);
});

test('rejects junk and partial footage', () => {
  assert.equal(analyzeGait(null).ok, false);
  assert.equal(analyzeGait([{ t: 1, w: 'x' }]).ok, false);
  const hidden = synthWalk().map(f => ({ ...f, w: f.w.map((p, i) => (i >= 25 ? [p[0], p[1], p[2], 0.1] : p)) }));
  assert.equal(analyzeGait(hidden).ok, false);
});

test('standing still is not a walk', () => {
  const still = synthWalk().map(f => ({ ...f, w: synthWalk()[10].w }));
  const r = analyzeGait(still);
  assert.equal(r.ok, false); assert.equal(r.code, 'no_walk');
  assert.ok(analyzeGait(still, { requireWalk: false }).ok, 'live preview can still read a standing pose');
});

test('says why a clip failed', () => {
  const noFeet = synthWalk().map(f => ({ ...f, w: f.w.map((p, i) => ([27, 28, 29, 30, 31, 32].includes(i) ? [p[0], p[1], p[2], 0.05] : p)) }));
  assert.equal(analyzeGait(noFeet).code, 'feet');
  assert.equal(analyzeGait(synthWalk().slice(0, 8)).code, 'no_body');
});

test('elo + ranks', () => {
  const [a, b] = eloUpdate(1000, 1000, 1, 0, 0);
  assert.equal(a, 1020); assert.equal(b, 980);
  assert.equal(rankFor(1000).name, 'Walker');
  assert.equal(rankFor(2000).name, 'GOATA GOAT');
});

import { analyzeMove, MOVES, MOVE_IDS } from '../shared/moves.js';
import { synthMove } from '../shared/synth.js';
test('every movement: good form scores high, sloppy form low, standing still is rejected', () => {
  for (const m of MOVE_IDS) {
    const good = analyzeMove(m, synthMove(m, { good: true })), bad = analyzeMove(m, synthMove(m, { good: false })), still = analyzeMove(m, synthMove(m, { still: true }));
    assert.ok(good.ok && good.score >= 85, `${m} good scored ${good.score ?? good.reason}`);
    assert.ok(bad.ok && bad.score <= 55, `${m} bad scored ${bad.score ?? bad.reason}`);
    assert.equal(still.ok, false, `${m} still`); assert.match(still.code, /no_move|no_walk/);
    assert.ok(still.reason.length > 10);
    const w = Object.values(MOVES[m].rules).reduce((s, r) => s + r.weight, 0);
    assert.equal(w, 100, `${m} weights add to 100`);
    console.log(m.padEnd(8), 'good', good.score, 'bad', bad.score, 'reps', good.stats.reps);
  }
});
test('movement edge cases', () => {
  assert.equal(analyzeMove('nope', synthMove('squat')).code, 'bad_move');
  const noG = synthMove('jumps').map(({ t, w }) => ({ t, w })); // an old app version sends no jump-height data
  assert.equal(analyzeMove('jumps', noG).code, 'no_move');
  assert.equal(analyzeMove('squat', synthMove('squat').slice(0, 10)).code, 'no_body');
  assert.ok(analyzeMove('squat', synthMove('squat').slice(0, 40), { requireMove: false }).ok, 'live preview reads a part-clip');
  const junkG = synthMove('jumps').map(f => ({ ...f, g: ['x', 1, 2] }));
  assert.equal(analyzeMove('jumps', junkG).code, 'no_move', 'bad jump data is dropped, not trusted');
});

// Real cameras are noisy: landmarks jitter, phones run at 15 fps, the heel hides behind the foot.
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
const jitter = (frames, m = 0.02) => frames.map(f => ({ ...f, w: f.w.map(p => [p[0] + rnd() * m * 0.5, p[1] + rnd() * m * 0.5, p[2] + rnd() * m, p[3]]) }));
const at15fps = frames => frames.filter((_, i) => i % 4 !== 3);
test('real-camera noise: good form still wins, reps still count', () => {
  for (const m of MOVE_IDS.filter(x => x !== 'walk')) {
    const good = analyzeMove(m, at15fps(jitter(synthMove(m, { good: true })))), bad = analyzeMove(m, at15fps(jitter(synthMove(m, { good: false }))));
    console.log(m.padEnd(8), 'noisy good', good.score ?? good.code, 'bad', bad.score ?? bad.code, 'reps', good.stats?.reps);
    assert.ok(good.ok && good.score >= 75, `${m} noisy good ${good.score ?? good.reason}`);
    assert.ok(bad.ok && good.score - bad.score >= 20, `${m} noisy gap ${good.score}-${bad.score}`);
  }
});
test('a resting bias in one landmark does not hide reps', () => {
  const heelUp = synthMove('calf').map(f => ({ ...f, w: f.w.map((p, i) => ([29, 30].includes(i) ? [p[0], p[1] - 0.01, p[2], p[3]] : p)) }));
  assert.ok(analyzeMove('calf', heelUp).stats.reps >= 5, 'calf with a heel landmark 1 cm off');
  const apart = synthMove('jacks').map(f => ({ ...f, w: f.w.map((p, i) => ([25, 27, 29, 31].includes(i) ? [p[0] + 0.04, ...p.slice(1)] : [26, 28, 30, 32].includes(i) ? [p[0] - 0.04, ...p.slice(1)] : p)) }));
  assert.ok(analyzeMove('jacks', apart).stats.reps >= 10, 'jacks with feet resting apart');
});
test('a squat is not a lunge', () => {
  const r = analyzeMove('lunge', synthMove('squat'));
  assert.ok(!r.ok || r.score < 60, `squats in a lunge round scored ${r.score}`);
});
test('hiding your feet does not help', () => {
  const hidden = synthMove('squat', { good: false }).map(f => ({ ...f, w: f.w.map((p, i) => ([29, 30, 31, 32].includes(i) ? [p[0], p[1], p[2], 0.2] : p)) }));
  assert.ok(analyzeMove('squat', hidden).score <= analyzeMove('squat', synthMove('squat', { good: false })).score + 15);
});

// A typical phone: depth squashed and noisy, heel half hidden, feet faint, 12 fps. Every move must still read, with the
// scores spread out: an average mover in the middle, sloppy form clearly lower, standing still rejected.
const UPPER = [0, 7, 8, 11, 12, 13, 14, 15, 16];
const phone = (fr, legsOnly = false) => fr.filter((_, i) => i % 5 < 3).map(f => ({ ...f, ...(f.g && { g: f.g.map(v => v + rnd() * 0.004) }),
  w: f.w.map((p, i) => {
    let [x, y, z, v] = p;
    if (i === 29 || i === 30) { const a = f.w[i === 29 ? 27 : 28]; x = a[0] + (x - a[0]) * 0.5; }
    return [x + rnd() * 0.012, y + rnd() * 0.012, z * 0.4 + rnd() * 0.05, legsOnly && UPPER.includes(i) ? 0.1 : i >= 27 ? 0.6 : v];
  }) }));
test('phone camera: every move reads, scores spread fairly, legs-only framing still counts', () => {
  for (const m of MOVE_IDS) {
    const [good, avg, bad, legs, still] = [phone(synthMove(m)), phone(synthMove(m, { good: 0.5 })), phone(synthMove(m, { good: false })),
      phone(synthMove(m), true), phone(synthMove(m, { still: true }))].map(f => analyzeMove(m, f));
    console.log(m.padEnd(8), 'phone good', good.score, 'avg', avg.score, 'bad', bad.score, 'legs only', legs.score);
    assert.ok(good.ok && good.score >= 85, `${m} good ${good.score ?? good.reason}`);
    assert.ok(avg.ok && avg.score >= 60 && avg.score <= 90, `${m} average ${avg.score ?? avg.reason}`);
    assert.ok(bad.ok && bad.score <= 62 && avg.score - bad.score >= 12, `${m} bad ${bad.score} vs average ${avg.score}`);
    assert.ok(legs.ok && legs.score >= 80 && legs.score < good.score, `${m} legs only ${legs.score ?? legs.reason}`);
    assert.ok(!still.ok, `${m} standing still was scored`);
  }
});
