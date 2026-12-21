// Live judging overlay for the camera tile: a running form score, a "+points / −points" call on each step or rep,
// and an instant warning when the body or feet leave the frame.
// Kept cheap so the camera never stutters: the scoring rules run on recent frames a few times a second
// (a few ms each), never inside the camera loop, and the pop-ups are plain DOM animated with transform/opacity.
import { formTier } from '/shared/analysis.js';
import { analyzeMove } from '/shared/moves.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WINDOW = 160;     // recent frames scored live (~8 s at 20 fps)
const SCORE_EVERY = 700;


export class LiveJudge {
  constructor(tile, tracker) {
    this.tracker = tracker;
    this.el = Object.assign(document.createElement('div'), { className: 'live', hidden: true });
    this.el.innerHTML = `<div class="live-score"><span class="ls-k">LIVE FORM</span><b class="ls-v">--</b><span class="ls-t">READING</span></div>
      <div class="live-warn" hidden></div><div class="live-feed"></div>`;
    tile.appendChild(this.el);
    [this.vEl, this.tEl, this.warnEl, this.feed] = ['.ls-v', '.ls-t', '.live-warn', '.live-feed'].map(s => this.el.querySelector(s));
    this.timers = [];
  }

  /** Warnings only (countdown): tells players to fix framing before the walk starts. */
  watch() {
    this.stop();
    this.el.hidden = false; this.el.classList.add('watch-only');
    this.badSince = 0;
    this.timers.push(setInterval(() => this.checkFrame(), 250));
  }

  /** Full live judging while recording one movement. Walk: a call on each footstrike. Other moves: on each rep. */
  start(move = 'walk') {
    this.stop();
    Object.assign(this, { move, metrics: null, shown: 0, target: null, steps: this.tracker.hud.steps, reps: 0, lastPop: 0, recent: [], badSince: 0 });
    this.el.hidden = false; this.el.classList.remove('watch-only');
    this.vEl.textContent = '--'; this.tEl.textContent = 'READING'; this.feed.innerHTML = '';
    this.timers.push(setInterval(() => this.checkFrame(), 250));
    this.timers.push(setInterval(() => this.score(), SCORE_EVERY));
    if (move === 'walk') this.timers.push(setInterval(() => this.onStep(), 120));
    const tickNum = () => { // ease the big number toward the latest score
      if (this.target != null) {
        this.shown += (this.target - this.shown) * 0.25;
        const v = Math.round(this.shown);
        if (this.vEl.textContent !== String(v)) this.vEl.textContent = v;
      }
      this.raf = requestAnimationFrame(tickNum);
    };
    tickNum();
  }

  stop({ keep = false } = {}) {
    this.timers.forEach(clearInterval); this.timers = []; cancelAnimationFrame(this.raf);
    this.warnEl.hidden = true;
    if (!keep) this.el.hidden = true;
  }

  checkFrame() {
    const n = this.tracker.last, v = i => (n?.[i]?.visibility ?? 0);
    const problem = !n ? 'Can’t see you · step into frame'
      : Math.min(v(27), v(28)) < 0.4 ? 'Feet out of frame · tilt down or step back'
      : Math.min(v(25), v(26)) < 0.4 ? 'Knees out of frame · step back'
      : null; // the head may be cut off: only the legs are needed
    const now = performance.now();
    if (!problem) { this.badSince = 0; this.warnEl.hidden = true; return; }
    this.badSince ||= now;
    if (now - this.badSince > 500) { // ignore single-frame flickers
      if (this.warnEl.textContent !== problem) this.warnEl.textContent = problem;
      this.warnEl.hidden = false;
    }
  }

  score() {
    const frames = this.tracker.rec?.frames;
    if (!frames || frames.length < 20) return;
    // the walk is judged on the last few seconds; reps are counted over the whole clip so far (a few hundred frames at most)
    const a = analyzeMove(this.move, this.move === 'walk' ? frames.slice(-WINDOW) : frames, { requireMove: false });
    if (!a.ok) return;
    if (this.move !== 'walk' && a.stats.reps > this.reps) { this.reps = a.stats.reps; this.metrics = a.metrics.filter(m => m.score != null); this.callOut(); }
    this.metrics = a.metrics.filter(m => m.score != null);
    if (this.target == null) this.shown = a.score;
    this.target = a.score;
    this.onScore?.(a);
    this.tEl.textContent = formTier(a.score).toUpperCase();
    this.el.style.setProperty('--live', a.score >= 80 ? 'var(--amber)' : a.score >= 55 ? 'var(--ice)' : 'var(--red)');
  }

  /** Each new footstrike: call out one rule, with points for or against. */
  onStep() {
    const steps = this.tracker.hud.steps;
    if (steps === this.steps) return;
    this.steps = steps;
    this.callOut();
  }

  callOut() {
    const now = performance.now();
    if (now - this.lastPop < (this.move === 'balance' ? 1500 : 550) || !this.metrics?.length) return; // a balance hold "reps" every frame
    // the rules that matter most right now, skipping ones called in the last few steps
    const pick = [...this.metrics]
      .filter(m => !this.recent.includes(m.key))
      .sort((x, y) => Math.abs(y.score - 65) * y.weight - Math.abs(x.score - 65) * x.weight)[0];
    if (!pick) { this.recent = []; return; }
    this.recent = [pick.key, ...this.recent].slice(0, 3);
    this.lastPop = now;
    const pts = Math.round(((pick.score - 60) * pick.weight) / 40);
    const good = pick.score >= 70, bad = pick.score < 55;
    this.pop(good ? `+${Math.max(1, pts)}` : bad ? `−${Math.max(1, -pts)}` : '+0',
      bad ? pick.flaw || pick.label : pick.label, good ? 'up' : bad ? 'down' : 'even');
  }

  pop(points, label, kind) {
    this.onCall?.(kind);
    const item = document.createElement('div');
    item.className = `lf ${kind}`;
    item.innerHTML = `<b>${esc(points)}</b><span>${esc(label)}</span>`;
    this.feed.prepend(item);
    while (this.feed.children.length > 4) this.feed.lastChild.remove();
    setTimeout(() => item.remove(), 2200);
  }
}
