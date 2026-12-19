// Body-scan HUD: draws an "actively reading" overlay on a pose — contour lines wrapping each limb,
// a sweeping scan beam, joint trails that drop points as you walk, footstrike markers, live joint
// angles and a readout panel. Used for live tracking AND the landing-page hero figure.

export const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
// limb capsule radius as a fraction of body height
const WIDTH = { '23-25': 0.05, '24-26': 0.05, '25-27': 0.036, '26-28': 0.036, '11-13': 0.03, '12-14': 0.03, '13-15': 0.024, '14-16': 0.024 };
const TRAIL_JOINTS = [25, 26, 27, 28, 31, 32, 15, 16];
export const PILLAR_PARTS = { // which bones each GOATA pillar lights up
  footAngle: ['27-29', '29-31', '27-31', '28-30', '30-32', '28-32'], kneeTrack: ['23-25', '25-27', '24-26', '26-28'],
  pelvis: ['23-24'], trunk: ['11-23', '12-24', '11-12'], posture: ['11-12', '11-23', '12-24'],
  armSwing: ['11-13', '13-15', '12-14', '14-16'], opposition: ['13-15', '26-28', '14-16', '25-27'],
  hipDrive: ['23-25', '24-26'], stepWidth: ['27-31', '28-32'], rhythm: ['25-27', '26-28'],
  arch: ['27-29', '28-30', '27-31', '28-32'], heelWhip: ['29-31', '30-32', '27-29', '28-30'], columnShift: ['11-23', '12-24', '23-24'],
};
const C = { core: '#E9EEFF', violet: '#4E7AFC', cyan: '#8FB0FF', mint: '#FFB21E', dim: 'rgba(78,122,252,.35)' };
const PIX = '"Doto", "Silkscreen", ui-monospace, monospace';

const angleAt = (a, b, c) => {
  const v1 = [a.x - b.x, a.y - b.y], v2 = [c.x - b.x, c.y - b.y];
  const d = Math.hypot(...v1) * Math.hypot(...v2) || 1;
  return (Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / d))) * 180) / Math.PI;
};

export class BodyHUD {
  constructor(canvas, { mirror = false, readout = true, prints = true, trails = true } = {}) {
    Object.assign(this, { canvas, ctx: canvas.getContext('2d'), mirror, readout, showPrints: prints, showTrails: trails, reveal: 1 });
    this.trails = new Map(); this.prints = []; this.steps = 0; this.highlight = null; this.dissolve = 0; this.lastT = 0;
    this.particles = Array.from({ length: 420 }, () => ({ bone: (Math.random() * BONES.length) | 0, u: Math.random(), a: Math.random() * 6.28, r: Math.random(), s: Math.random() < 0.7 ? 2 : 3 }));
  }
  reset() { this.trails.clear(); this.prints = []; this.steps = 0; }

  /** n: 33 landmarks {x,y,visibility} normalised to the canvas. t: ms. */
  draw(n, t = performance.now()) {
    const { ctx, canvas } = this, W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const dt = Math.min(100, t - this.lastT || 16); this.lastT = t;
    if (!n) return this.searching(t, W, H);

    const P = n.map(p => ({ x: (this.mirror ? 1 - p.x : p.x) * W, y: p.y * H, v: p.visibility ?? 1 }));
    const vis = P.filter((p, i) => i >= 11 && p.v > 0.4);
    if (vis.length < 6) return this.searching(t, W, H);
    const xs = vis.map(p => p.x), ys = vis.map(p => p.y);
    const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys, P[0].y), y1: Math.max(...ys) };
    const bh = Math.max(40, box.y1 - box.y0), pad = bh * 0.08, u = Math.max(1, bh / 400);
    box.x0 -= pad; box.x1 += pad; box.y0 -= pad * 1.4; box.y1 += pad;
    // staged reveal: joints pop in top→bottom, then bones, contours, callouts
    const R = this.reveal, order = this._order ||= [...Array(33).keys()].slice(11);
    const shown = new Set(R >= 1 ? order : [...order].sort((a, b) => P[a].y - P[b].y).slice(0, Math.ceil(Math.min(1, R / 0.35) * order.length)));
    shown.add(0); shown.add(7); shown.add(8);
    const ok = (a, b) => P[a].v > 0.4 && P[b].v > 0.4 && shown.has(a) && shown.has(b) && R > 0.2;
    const stage = (lo, hi) => Math.max(0, Math.min(1, (R - lo) / (hi - lo)));
    const hl = key => !this.highlight || this.highlight.includes(key);

    // 1 — limb contour capsules (dashed, flowing) = the "lines going around the body"
    ctx.lineWidth = 1.2 * u; ctx.globalAlpha = stage(0.45, 0.65);
    for (const [a, b] of BONES) {
      const key = `${a}-${b}`, r = (WIDTH[key] || 0) * bh;
      if (!r || !ok(a, b)) continue;
      const A = P[a], B = P[b], ang = Math.atan2(B.y - A.y, B.x - A.x);
      ctx.setLineDash([6 * u, 5 * u]); ctx.lineDashOffset = -t / 25;
      ctx.strokeStyle = hl(key) ? (this.highlight ? C.cyan : 'rgba(143,176,255,.55)') : 'rgba(143,176,255,.12)';
      ctx.beginPath();
      ctx.arc(B.x, B.y, r, ang - Math.PI / 2, ang + Math.PI / 2);
      ctx.arc(A.x, A.y, r, ang + Math.PI / 2, ang + (3 * Math.PI) / 2);
      ctx.closePath(); ctx.stroke();
      // contour rings sliding along the limb
      ctx.setLineDash([]);
      for (let k = 0; k < (this.lite ? 1 : 3); k++) {
        const f = ((t / 900 + k / 3 + a * 0.13) % 1), cx = A.x + (B.x - A.x) * f, cy = A.y + (B.y - A.y) * f;
        ctx.strokeStyle = `rgba(78,122,252,${0.5 * Math.sin(f * Math.PI)})`;
        ctx.beginPath(); ctx.ellipse(cx, cy, r, r * 0.32, ang + Math.PI / 2, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;

    // 2 — dissolve particles (hero only)
    if (this.dissolve > 0.001) {
      for (const q of this.particles) {
        const [a, b] = BONES[q.bone]; if (!ok(a, b)) continue;
        const d = this.dissolve, drift = d * d * bh * 0.9 * q.r;
        const x = P[a].x + (P[b].x - P[a].x) * q.u + Math.cos(q.a + t / 2000) * drift + d * bh * 0.4 * (q.r - 0.3);
        const y = P[a].y + (P[b].y - P[a].y) * q.u + Math.sin(q.a + t / 2000) * drift - d * bh * 0.5 * q.r;
        ctx.fillStyle = q.r > 0.6 ? C.cyan : C.violet; ctx.globalAlpha = Math.min(1, d * 3) * (1 - d * 0.6);
        ctx.fillRect(Math.round(x), Math.round(y), q.s * u, q.s * u);
      }
      ctx.globalAlpha = 1;
    }
    const solid = 1 - Math.min(1, this.dissolve * 1.6);

    // 3 — scan beam sweeping the body; joints near it light up
    const scanY = box.y0 + ((t / 1700) % 1) * (box.y1 - box.y0);
    const g = ctx.createLinearGradient(0, scanY - 40 * u, 0, scanY);
    g.addColorStop(0, 'rgba(143,176,255,0)'); g.addColorStop(1, 'rgba(143,176,255,.16)');
    ctx.fillStyle = g; ctx.fillRect(box.x0, scanY - 40 * u, box.x1 - box.x0, 40 * u);
    ctx.fillStyle = C.cyan; ctx.fillRect(box.x0, scanY, box.x1 - box.x0, 1.5 * u);

    // 4 — trails: joints leave a stream of points as they move
    for (const j of this.showTrails ? TRAIL_JOINTS : []) {
      if (P[j].v < 0.4) continue;
      const tr = this.trails.get(j) || []; tr.push({ x: P[j].x, y: P[j].y, t });
      while (tr.length && t - tr[0].t > 1100) tr.shift();
      this.trails.set(j, tr);
      for (let i = 1; i < tr.length; i++) {
        const age = 1 - (t - tr[i].t) / 1100;
        ctx.strokeStyle = `rgba(78,122,252,${age * 0.55 * solid})`; ctx.lineWidth = 1.5 * u * age;
        ctx.beginPath(); ctx.moveTo(tr[i - 1].x, tr[i - 1].y); ctx.lineTo(tr[i].x, tr[i].y); ctx.stroke();
        if (i % 4 === 0) { ctx.fillStyle = `rgba(233,238,255,${age * solid})`; ctx.fillRect(tr[i].x - u, tr[i].y - u, 2 * u, 2 * u); }
      }
    }

    // 5 — footstrikes: the lower, nearly-still ankle drops a marker
    if (this.showPrints) {
      for (const j of [27, 28]) {
        const tr = this.trails.get(j); if (!tr || tr.length < 4) continue;
        const a = tr.at(-1), b = tr.at(-4), speed = Math.hypot(a.x - b.x, a.y - b.y) / ((a.t - b.t) || 1) * 1000 / bh;
        const lower = P[j].y >= P[j === 27 ? 28 : 27].y - bh * 0.01;
        const last = this.prints.findLast(p => p.j === j);
        if (lower && speed < 0.35 && (!last || t - last.t > 450)) { this.prints.push({ j, x: a.x, y: a.y, t, n: ++this.steps }); }
      }
      this.prints = this.prints.filter(p => t - p.t < 2600);
      for (const p of this.prints) {
        const age = (t - p.t) / 2600, r = (10 + age * 26) * u;
        ctx.strokeStyle = `rgba(255,178,30,${(1 - age) * solid})`; ctx.lineWidth = 1.5 * u;
        ctx.beginPath(); ctx.ellipse(p.x, p.y, r, r * 0.3, 0, 0, Math.PI * 2); ctx.stroke();
        if (age < 0.6) { ctx.fillStyle = `rgba(255,178,30,${1 - age / 0.6})`; ctx.font = `${8 * u}px ${PIX}`; ctx.fillText(`STEP ${String(p.n).padStart(2, '0')}`, p.x + r + 4 * u, p.y + 3 * u); }
      }
    }

    // 6 — skeleton core with glow
    ctx.globalAlpha = solid; ctx.lineCap = 'round';
    ctx.shadowColor = C.violet; ctx.shadowBlur = this.lite ? 0 : 12 * u;
    for (const [a, b] of BONES) {
      if (!ok(a, b)) continue;
      const key = `${a}-${b}`;
      ctx.strokeStyle = hl(key) ? (a >= 23 ? C.core : 'rgba(233,238,255,.85)') : 'rgba(233,238,255,.18)';
      ctx.lineWidth = (a >= 23 ? 2.6 : 2) * u;
      ctx.beginPath(); ctx.moveTo(P[a].x, P[a].y); ctx.lineTo(P[b].x, P[b].y); ctx.stroke();
    }
    ctx.shadowBlur = 0;

    // 7 — joints: dots, scan-lit halos, rotating locks on hips/knees/ankles
    for (let i = 11; i < 33; i++) {
      const p = P[i]; if (p.v < 0.4 || (i > 16 && i < 23) || !shown.has(i)) continue;
      const near = Math.abs(p.y - scanY) < 18 * u;
      ctx.fillStyle = near ? C.cyan : C.core;
      ctx.beginPath(); ctx.arc(p.x, p.y, (near ? 3.6 : 2.4) * u, 0, 7); ctx.fill();
      if (near) { ctx.strokeStyle = 'rgba(143,176,255,.6)'; ctx.lineWidth = u; ctx.beginPath(); ctx.arc(p.x, p.y, 9 * u, 0, 7); ctx.stroke(); }
      if ([23, 24, 25, 26, 27, 28].includes(i)) {
        const rot = t / 600 + i;
        ctx.strokeStyle = C.violet; ctx.lineWidth = 1.4 * u;
        for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(p.x, p.y, 7 * u, rot + (k * 2 * Math.PI) / 3, rot + (k * 2 * Math.PI) / 3 + 1.1); ctx.stroke(); }
      }
    }

    // 8 — live angle callouts at the knees + pelvis/shoulder level lines
    ctx.globalAlpha = stage(0.6, 0.8) * solid;
    ctx.font = `${9 * u}px ${PIX}`;
    const knee = [[23, 25, 27, -1], [24, 26, 28, 1]].map(([h, k, a, side]) => {
      if (!(ok(h, k) && ok(k, a))) return null;
      const deg = angleAt(P[h], P[k], P[a]), K = P[k], dir = (this.mirror ? -side : side) || 1;
      const a1 = Math.atan2(P[h].y - K.y, P[h].x - K.x), a2 = Math.atan2(P[a].y - K.y, P[a].x - K.x);
      ctx.strokeStyle = C.mint; ctx.lineWidth = 1.4 * u; ctx.beginPath(); ctx.arc(K.x, K.y, 16 * u, Math.min(a1, a2), Math.max(a1, a2)); ctx.stroke();
      const lx = K.x + dir * 34 * u;
      ctx.strokeStyle = 'rgba(255,178,30,.5)'; ctx.beginPath(); ctx.moveTo(K.x + dir * 18 * u, K.y); ctx.lineTo(lx, K.y - 10 * u); ctx.stroke();
      ctx.fillStyle = C.mint; ctx.textAlign = dir > 0 ? 'left' : 'right'; ctx.fillText(`${deg.toFixed(0)}°`, lx + dir * 3 * u, K.y - 8 * u);
      return deg;
    });
    ctx.textAlign = 'left';
    const levelLine = (a, b, label) => {
      if (!ok(a, b)) return null;
      const A = P[a], B = P[b], ext = (box.x1 - box.x0) * 0.25, ang = Math.atan2(B.y - A.y, B.x - A.x), dx = Math.cos(ang) * ext, dy = Math.sin(ang) * ext;
      ctx.strokeStyle = 'rgba(78,122,252,.55)'; ctx.lineWidth = u; ctx.setLineDash([3 * u, 4 * u]);
      ctx.beginPath(); ctx.moveTo(A.x - dx, A.y - dy); ctx.lineTo(B.x + dx, B.y + dy); ctx.stroke(); ctx.setLineDash([]);
      const tilt = Math.abs(((ang * 180) / Math.PI + 360) % 180); const d = Math.min(tilt, 180 - tilt);
      ctx.fillStyle = C.violet; ctx.fillText(`${label} ${d.toFixed(1)}°`, Math.max(A.x, B.x) + Math.abs(dx) + 6 * u, (A.y + B.y) / 2 + 3 * u);
      return d;
    };
    const pelvis = levelLine(23, 24, 'PELVIS'), shoulders = levelLine(11, 12, 'SHLDR');
    ctx.globalAlpha = 1;

    // 8b — head lock: ring + crosshair centred between the ears
    if (P[7].v > 0.4 && P[8].v > 0.4 && ok(11, 12)) {
      const hx = (P[7].x + P[8].x) / 2, hy = (P[7].y + P[8].y) / 2, hr = Math.max(Math.hypot(P[11].x - P[12].x, P[11].y - P[12].y) * 0.42, bh * 0.055);
      ctx.globalAlpha = solid; ctx.strokeStyle = C.core; ctx.lineWidth = 2 * u; ctx.shadowColor = C.violet; ctx.shadowBlur = this.lite ? 0 : 10 * u;
      ctx.beginPath(); ctx.arc(hx, hy, hr, 0, 7); ctx.stroke(); ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(143,176,255,.7)'; ctx.lineWidth = u; const a0 = -t / 700;
      for (let k = 0; k < 4; k++) { ctx.beginPath(); ctx.arc(hx, hy, hr + 7 * u, a0 + k * 1.571, a0 + k * 1.571 + 0.7); ctx.stroke(); }
      ctx.beginPath(); ctx.moveTo(hx - hr * 0.35, hy); ctx.lineTo(hx + hr * 0.35, hy); ctx.moveTo(hx, hy - hr * 0.35); ctx.lineTo(hx, hy + hr * 0.35); ctx.stroke();
      // neck
      const nx = (P[11].x + P[12].x) / 2, ny = (P[11].y + P[12].y) / 2;
      ctx.strokeStyle = 'rgba(233,238,255,.6)'; ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.moveTo(nx, ny); ctx.lineTo(hx, hy + hr); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    ctx.globalAlpha = 1;
    // 9 — lock-on brackets + readout panel
    const L = 16 * u, br = (x, y, sx, sy) => { ctx.beginPath(); ctx.moveTo(x, y + sy * L); ctx.lineTo(x, y); ctx.lineTo(x + sx * L, y); ctx.stroke(); };
    ctx.strokeStyle = C.cyan; ctx.lineWidth = 2 * u;
    br(box.x0, box.y0, 1, 1); br(box.x1, box.y0, -1, 1); br(box.x0, box.y1, 1, -1); br(box.x1, box.y1, -1, -1);
    ctx.fillStyle = C.cyan; ctx.font = `${9 * u}px ${PIX}`;
    ctx.fillText(`${(t / 400) % 2 < 1 ? '●' : '○'} LOCKED · ${vis.length + 11} PTS`, box.x0, box.y0 - 8 * u);
    if (this.readout && R > 0.75) {
      const rows = [['KNEE L', knee[0]], ['KNEE R', knee[1]], ['PELVIS', pelvis], ['SHLDR', shoulders], ['STEPS', this.steps]];
      const x = box.x1 + 14 * u > W - 90 * u ? box.x0 - 96 * u : box.x1 + 14 * u;
      rows.forEach(([k, v], i) => {
        const y = box.y0 + 14 * u + i * 15 * u;
        ctx.fillStyle = 'rgba(233,238,255,.45)'; ctx.fillText(k, x, y);
        ctx.fillStyle = C.core; ctx.fillText(v == null ? '--' : typeof v === 'number' && k !== 'STEPS' ? `${v.toFixed(0)}°` : String(v), x + 54 * u, y);
      });
    }
  }

  searching(t, W, H) {
    const { ctx } = this, u = Math.max(1, H / 500), cx = W / 2, cy = H / 2, r = 46 * u;
    ctx.strokeStyle = C.violet; ctx.lineWidth = 2 * u;
    for (let k = 0; k < 4; k++) { const a = t / 500 + (k * Math.PI) / 2; ctx.beginPath(); ctx.arc(cx, cy, r, a, a + 0.8); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(143,176,255,.4)'; ctx.beginPath(); ctx.arc(cx, cy, r * 0.6 + Math.sin(t / 300) * 4 * u, 0, 7); ctx.stroke();
    ctx.fillStyle = C.cyan; ctx.font = `${10 * u}px ${PIX}`; ctx.textAlign = 'center';
    ctx.fillText('SEARCHING FOR BODY', cx, cy + r + 22 * u); ctx.textAlign = 'left';
  }
}

/** Keep a canvas's backing store matched to its CSS size × DPR. Returns true if resized. */
export function fitCanvas(canvas, w = canvas.clientWidth, h = canvas.clientHeight) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; return true; }
  return false;
}
