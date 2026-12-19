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
