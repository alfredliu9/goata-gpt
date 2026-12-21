// The show: pixel effects on the camera while a player moves, and the hologram replay where GOATA GPT scores each rule.
// Everything on screen is real data: the replay is the player's own body points, and every number comes from the scoring rules.
import { BodyHUD, BONES, PILLAR_PARTS, fitCanvas } from './hud.js';
import { onFrame, reduce } from './fx.js';
import { MOVES, moveName } from '/shared/moves.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LITE = matchMedia('(pointer: coarse)').matches;
const BLUE = '#4E7AFC', SKY = '#8FB0FF', ICE = '#E9EEFF', AMBER = '#FFB21E', RED = '#FF4D5E';
export const scoreColor = s => (s >= 75 ? AMBER : s >= 50 ? SKY : RED);
const FEET = PILLAR_PARTS.footAngle, LEGS = PILLAR_PARTS.kneeTrack, SPINE = PILLAR_PARTS.posture, ARMS = PILLAR_PARTS.armSwing;
/** Which bones light up while a rule is being scored (rules the walk doesn't have). */
const PARTS = { ...PILLAR_PARTS, steady: SPINE, armReach: ARMS, feetBack: FEET, soft: LEGS, height: LEGS, even: FEET, count: LEGS, depth: LEGS, heels: FEET,
  centered: SPINE, hold: LEGS, sides: LEGS, kneeHeight: LEGS, stack: FEET, raise: FEET, longLegs: LEGS, upright: SPINE, split: LEGS };

/** Square pixels that fly out, and rings of pixels that spread. One instance per canvas. */
class Pixels {
  constructor() { this.bits = []; this.rings = []; }
  burst(x, y, color, n = 40, speed = 1) {
    if (LITE) n = Math.round(n * 0.6);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, v = (0.15 + Math.random() * 0.75) * speed;
      this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: 1 + (Math.random() * 3 | 0), life: 1, c: Math.random() < 0.25 ? ICE : color });
    }
    if (this.bits.length > 500) this.bits.splice(0, this.bits.length - 500);
  }
  ring(x, y, color, max = 0.7) { this.rings.push({ x, y, c: color, r: 0, max }); }
  draw(ctx, W, H, dt) {
    const u = Math.max(2, Math.min(W, H) / 200);
    for (const b of this.bits) {
      b.x += b.vx * dt * u * 0.5; b.y += b.vy * dt * u * 0.5; b.vy += dt * 0.0006; b.life -= dt / 900;
      if (b.life <= 0) continue;
      ctx.globalAlpha = Math.ceil(b.life * 4) / 4; ctx.fillStyle = b.c; // stepped fade: reads as an LED, not smoke
      ctx.fillRect(Math.round(b.x / u) * u, Math.round(b.y / u) * u, b.s * u, b.s * u);
    }
    this.bits = this.bits.filter(b => b.life > 0);
    for (const r of this.rings) {
      r.r += dt / 700; if (r.r >= 1) continue;
      const R = r.r * r.max * Math.max(W, H), n = Math.min(120, Math.round(R / u));
      ctx.globalAlpha = Math.ceil((1 - r.r) * 5) / 5; ctx.fillStyle = r.c;
      for (let i = 0; i < n; i++) { const a = (i / n) * 6.283; ctx.fillRect(Math.round((r.x + Math.cos(a) * R) / u) * u, Math.round((r.y + Math.sin(a) * R) / u) * u, u * 1.5, u * 1.5); }
    }
    this.rings = this.rings.filter(r => r.r < 1);
    ctx.globalAlpha = 1;
  }
}

/** Effects over the live camera: an LED frame that fills as time runs, data columns, and a burst off the body on every call. */
export class LiveFx {
  constructor(canvas, tracker) { Object.assign(this, { canvas, tracker, px: new Pixels(), p: null, streak: 0 }); this.ctx = canvas.getContext('2d'); this.last = 0; this.off = onFrame(t => this.draw(t)); }
  /** Where a body point (0..1 in the picture) sits on this canvas: the video is mirrored and fitted inside the tile. */
  at(q) {
    const v = this.tracker.video, W = this.canvas.width, H = this.canvas.height, k = Math.min(W / (v.videoWidth || 3), H / (v.videoHeight || 4)), w = (v.videoWidth || 3) * k, h = (v.videoHeight || 4) * k;
    return [(W - w) / 2 + (1 - q.x) * w, (H - h) / 2 + q.y * h];
  }
  call(kind) {
    this.streak = kind === 'up' ? this.streak + 1 : 0;
    const n = this.tracker.last; if (!n || reduce) return;
    const c = kind === 'up' ? AMBER : kind === 'down' ? RED : SKY;
    for (const i of [25, 26, 27, 28]) this.px.burst(...this.at(n[i]), c, 12, 0.8);
    const hip = this.at({ x: (n[23].x + n[24].x) / 2, y: (n[23].y + n[24].y) / 2 });
    this.px.ring(...hip, c, 0.45);
  }
  draw(t) {
    const dt = Math.min(60, t - this.last || 16); this.last = t;
    fitCanvas(this.canvas);
    const { ctx } = this, W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H); if (this.tracker.paused) return;
    if (this.p == null) return;
    // LED frame: lights up clockwise from the top centre as the recording runs, with a bright chaser at the head
    const s = Math.max(6, Math.round(Math.min(W, H) / 60)), nx = Math.floor(W / s), ny = Math.floor(H / s), total = 2 * (nx + ny), lit = this.p * total, chase = (t / 12) % total;
    for (let i = 0; i < total; i++) {
      let k = (i + nx / 2) % total, x, y;
      if (k < nx) { x = k; y = 0; } else if (k < nx + ny) { x = nx - 1; y = k - nx; } else if (k < 2 * nx + ny) { x = nx - 1 - (k - nx - ny); y = ny - 1; } else { x = 0; y = ny - 1 - (k - 2 * nx - ny); }
      const near = !reduce && Math.abs(i - chase) < 5;
      ctx.fillStyle = i < lit ? AMBER : near ? ICE : 'rgba(78,122,252,.45)';
      ctx.fillRect(x * s + 1, y * s + 1, s - 2, s - 2);
    }
    if (reduce) return;
    // data columns down both sides
    const rows = Math.floor(H / (s * 1.6));
    for (const side of [0, 1]) for (let c = 0; c < 2; c++) for (let r = 2; r < rows - 2; r++) {
      const h = Math.sin(r * 12.9898 + c * 78.2 + side * 37.7 + Math.floor(t / 130 - r * 0.5) * 4.1) * 43758.5;
      if (h - Math.floor(h) < 0.62) continue;
      ctx.fillStyle = r % 5 ? 'rgba(78,122,252,.55)' : 'rgba(233,238,255,.7)';
      ctx.fillRect(side ? W - s * (2.6 + c * 1.2) : s * (1.8 + c * 1.2), r * s * 1.6, s * 0.8, s * 0.8);
    }
    this.px.draw(ctx, W, H, dt);
  }
  stop() { this.off(); this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }
}

/** Body points in metres → canvas (0..1), turned by yaw. lift = jump height in metres. */
function project(w, yaw, { W, H, K, X, Y, lift = 0 }) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return w.map(p => { const x = -(p[0] * c - p[2] * s), z = p[0] * s + p[2] * c, f = 1 / (1 + z * 0.3); return { x: (X + x * K * f) / W, y: (Y + (p[1] - lift) * K * f) / H, visibility: p[3] }; });
}
/** Hip-centred body points can't show a jump; the picture can. Returns metres off the floor for each frame. */
function lifts(move, frames) {
  if (move === 'walk' || !frames[0]?.g) return frames.map(() => 0);
  const ank = frames.map(f => f.g?.[1] ?? 0).sort((a, b) => a - b), base = ank[Math.floor(ank.length * 0.85)], leg = Math.abs(frames[0].g[1] - frames[0].g[0]) || 0.35;
  return frames.map(f => (f.g ? Math.max(0, Math.min(0.6, ((base - f.g[1]) / leg) * 0.84)) : 0));
}
const frameAt = (frames, ms) => { let lo = 0, hi = frames.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (frames[m].t <= ms) lo = m; else hi = m - 1; } return lo; };

/** Loop a clip of body points on a canvas: the "do this" figure before each movement. Returns a disposer. */
export function figureLoop(canvas, move, frames) {
  const hud = new BodyHUD(canvas, { readout: false, prints: false, trails: false }); hud.lite = LITE;
  const up = lifts(move, frames), dur = frames.at(-1).t;
  return onFrame(t => {
    fitCanvas(canvas); const W = canvas.width, H = canvas.height, i = frameAt(frames, t % dur);
    hud.draw(project(frames[i].w, move === 'walk' ? 0.5 : 0.35 * Math.sin(t / 1600), { W, H, K: H * 0.42, X: W / 2, Y: H * 0.47, lift: up[i] }), t);
  });
}

/** The analysis: replay the clip as a turning hologram, score one rule at a time, then slam the final number.
 *  a = analyzeMove result, final = score shown. Resolves when finished or skipped (tap). still() false = leave now. */
export function analysisShow(host, { move, a, final, frames, still = () => true, hold = 2600, sample = false }) {
  const rules = a.metrics.filter(m => m.weight > 1 && m.score != null).sort((x, y) => x.weight - y.weight); // the rule that counts most lands last
  const el = Object.assign(document.createElement('div'), { className: `an${sample ? ' sample' : ''}` });
  el.innerHTML = `<canvas class="an-fx"></canvas><canvas class="an-hud"></canvas>
    <div class="an-top"><span class="an-live">${sample ? 'SAMPLE SCAN' : 'GOATA GPT IS ANALYZING'}</span><span class="an-n"></span></div>
    <div class="an-rule" hidden><small></small><strong></strong><b></b></div>
    <div class="an-list">${rules.map(m => `<div class="an-cell"><span>${esc(m.label)}</span><b>--</b><i></i></div>`).join('')}</div>
    <div class="an-final" hidden><small>${esc(moveName(move))}</small><b>0</b><em></em></div>`;
  host.append(el);
  const q = s => el.querySelector(s), cells = [...el.querySelectorAll('.an-cell')], fx = q('.an-fx'), ctx = fx.getContext('2d'), hudC = q('.an-hud');
  const ruleEl = q('.an-rule'), numEl = q('.an-rule b'), finEl = q('.an-final'), finNum = q('.an-final b'), nEl = q('.an-n');
  const lock = i => { const m = rules[i], c = scoreColor(m.score); cells[i].classList.add('on'); cells[i].style.setProperty('--c', c); cells[i].querySelector('b').textContent = m.score; cells[i].querySelector('i').style.width = `${m.score}%`; };
  const showFinal = v => { finEl.hidden = false; finNum.textContent = v; };
  const points = frames.length * 33;
  const finish = () => { nEl.textContent = `${points.toLocaleString()} POINTS READ`; rules.forEach((_, i) => lock(i)); ruleEl.hidden = true; el.classList.add('done'); showFinal(Math.round(final)); q('.an-final em').textContent = a.tier; el.style.setProperty('--fin', scoreColor(final)); };

  return new Promise(resolve => {
    let off = () => {}, over = false;
    const close = () => { if (over) return; over = true; off(); el.remove(); resolve(); };
    if (reduce) { finish(); const iv = setInterval(() => { if (!still()) end(); }, 150), end = () => { clearInterval(iv); clearTimeout(to); close(); }, to = setTimeout(end, hold + 1500); if (!sample) el.onclick = end; return; }

    const BUILD = 1000, RULE = 560, HIT = 300, COUNT = 1100, T_FIN = BUILD + rules.length * RULE + 250;
    const hud = new BodyHUD(hudC, { readout: false, prints: false }); hud.lite = LITE;
    const px = new Pixels(), up = lifts(move, frames), dur = Math.max(1, frames.at(-1).t - frames[0].t);
    let t0 = 0, last = 0, cur = -1, hit = -1, slam = false, yaw = -0.9, skip = 0;
    if (!sample) el.onclick = () => { if (last - t0 + skip > T_FIN + COUNT) close(); else skip += T_FIN + COUNT - (last - t0 + skip); };
    let hudPts = null;
    off = onFrame(t => {
      if (!still() || !el.isConnected) return close();
      t0 ||= t; const dt = Math.min(60, t - last || 16); last = t;
      const e = t - t0 + skip;
      fitCanvas(fx); fitCanvas(hudC);
      const W = fx.width, H = fx.height, wide = W > H * 1.1, X = W * 0.5, Y = H * (wide ? 0.5 : 0.4), K = Math.min(H * (wide ? 0.42 : 0.34), W * 0.62), u = Math.max(4, Math.round(Math.min(W, H) / 90));

      // --- rules: name slams in, digits spin, score locks
      const i = Math.min(rules.length - 1, Math.floor((e - BUILD) / RULE));
      if (e >= BUILD && e < T_FIN && i !== cur) {
        for (let k = Math.max(0, hit); k < i; k++) lock(k);
        cur = i; hud.highlight = PARTS[rules[i].key] || null;
        ruleEl.hidden = false; ruleEl.querySelector('small').textContent = `RULE ${i + 1} / ${rules.length}`; ruleEl.querySelector('strong').textContent = rules[i].label;
        ruleEl.style.setProperty('--c', ICE); ruleEl.classList.remove('in'); void ruleEl.offsetWidth; ruleEl.classList.add('in');
      }
      if (cur >= 0 && e < T_FIN) {
        const into = e - BUILD - cur * RULE, m = rules[cur];
        if (into < HIT) numEl.textContent = String((Math.random() * 90 + 10) | 0);
        else if (hit !== cur) {
          hit = cur; numEl.textContent = m.score; lock(cur); const c = scoreColor(m.score); ruleEl.style.setProperty('--c', c);
          const P = hudPts, idx = (hud.highlight || ['23-24']).flatMap(s => s.split('-').map(Number));
          for (const j of new Set(idx)) if (P?.[j]?.visibility > 0.4) px.burst(P[j].x * W, P[j].y * H, c, 14);
          px.ring(X, Y, c, 0.5);
        }
      }
      if (e >= T_FIN) {
        if (!slam) { slam = true; rules.forEach((_, k) => lock(k)); ruleEl.hidden = true; hud.highlight = null; el.classList.add('done'); el.style.setProperty('--fin', scoreColor(final)); }
        const p = Math.min(1, (e - T_FIN) / COUNT), v = Math.round(final * (1 - (1 - p) ** 3));
        if (finEl.hidden || finNum.textContent !== String(v)) showFinal(v);
        if (p === 1 && !q('.an-final em').textContent) {
          q('.an-final em').textContent = a.tier; finEl.classList.add('slam'); el.classList.add('hit');
          for (let k = 0; k < 3; k++) { px.ring(X, Y, k === 1 ? ICE : scoreColor(final), 0.5 + k * 0.25); px.burst(X, Y, scoreColor(final), 90, 1.6 + k * 0.5); }
        }
        if (e > T_FIN + COUNT + hold) return close();
      }
      const seen = Math.min(1, e / BUILD);
      nEl.textContent = seen < 1 ? `${Math.round(points * seen).toLocaleString()} POINTS` : `${points.toLocaleString()} POINTS READ`;

      // --- LED wall: a dot field that ripples out from the body, plus a scanning row
      ctx.clearRect(0, 0, W, H);
      const g = u * (LITE ? 5 : 4), sweep = ((t / 1500) % 1) * H;
      for (let y = g / 2; y < H; y += g) for (let x = g / 2; x < W; x += g) {
        const d = Math.hypot(x - X, y - Y) / Math.max(W, H), wv = Math.sin(d * 26 - t / 170), row = Math.abs(y - sweep) < g;
        if (wv < 0.35 && !row) continue;
        ctx.globalAlpha = row ? 0.55 : Math.min(0.5, (wv - 0.35) * 0.55) * (1 - d * 0.6); ctx.fillStyle = row ? SKY : BLUE; const s = row ? u : u * 0.6;
        ctx.fillRect(x - s / 2, y - s / 2, s, s);
      }
      ctx.globalAlpha = 1;

      // --- hologram: your clip at 1.6x, turning, with a fan of afterimages behind it
      const punch = cur >= 0 && e < T_FIN ? Math.max(0, 1 - ((e - BUILD - cur * RULE) / HIT)) : 0;
      yaw += dt * (seen < 1 ? 0.0032 : slam ? 0.0009 : 0.0014) + punch * dt * 0.002;
      const at = off2 => { const ms = frames[0].t + ((((e * 1.6 + off2) % dur) + dur) % dur); return frameAt(frames, ms); };
      const view = { W, H, K: K * (1 + punch * 0.07), X, Y };
      const rot = move === 'walk' ? Math.sin(yaw) * 0.6 : Math.sin(yaw) * 0.75;
      ctx.lineCap = 'round';
      for (let k = LITE ? 3 : 5; k > 0; k--) {
        const j = at(-k * 110), P = project(frames[j].w, rot - k * 0.13, { ...view, lift: up[j] });
        ctx.globalAlpha = 0.34 - k * 0.055; ctx.strokeStyle = k % 2 ? BLUE : SKY; ctx.lineWidth = u * 0.5; ctx.beginPath();
        for (const [m, n] of BONES) if (P[m].visibility > 0.4 && P[n].visibility > 0.4) { ctx.moveTo(P[m].x * W, P[m].y * H); ctx.lineTo(P[n].x * W, P[n].y * H); }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      px.draw(ctx, W, H, dt);
      const j = at(0); hudPts = project(frames[j].w, rot, { ...view, lift: up[j] });
      hud.reveal = seen; hud.draw(hudPts, t);
    });
  });
}
