// Jumbotron: shows each athlete photo first as a stadium-LED dot matrix, then an AI scan line resolves it
// into the HD photo while the pose overlay (real MediaPipe landmarks, precomputed) locks on joint by joint.
import { BodyHUD, fitCanvas } from './hud.js';
import { reduce } from './fx.js';
const Canvas = (w, h) => (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));

const RAMP = [[4, 10, 28], [14, 28, 72], [34, 62, 160], [78, 122, 252], [150, 182, 255], [233, 238, 255]];
const DUR = 9000, IN = 700, SCAN = 2600, OUT = 800;
const ease = x => 1 - (1 - x) ** 3;

const angle = (a, b, c) => {
  const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  return (Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1)))) * 180) / Math.PI;
};
const tilt = (a, b) => { const d = Math.abs((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 180; return Math.min(d, 180 - d); };
/** Readouts measured from the photo's own landmarks (2D, image plane). */
export function readouts(lm, w, h) {
  const P = lm.map(p => [p[0] * w, p[1] * h]), mid = (a, b) => [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2];
  const sh = mid(11, 12), hp = mid(23, 24);
  return [
    ['Knee angle (left)', angle(P[23], P[25], P[27]), '°'],
    ['Knee angle (right)', angle(P[24], P[26], P[28]), '°'],
    ['Pelvis tilt', tilt(P[23], P[24]), '°'],
    ['Shoulder tilt', tilt(P[11], P[12]), '°'],
    ['Trunk lean', Math.abs((Math.atan2(sh[0] - hp[0], hp[1] - sh[1]) * 180) / Math.PI), '°'],
    ['Stride split', angle(P[25], hp, P[26]), '°'],
  ];
}

export class Jumbotron {
  constructor(canvas, hudCanvas, athletes, { onChange, onTick, focusX = 0.64 } = {}) {
    Object.assign(this, { canvas, hudCanvas, athletes, onChange, onTick, focusX, i: 0, t0: performance.now(), cache: new Map() });
    this.ctx = canvas.getContext('2d');
    this.hud = new BodyHUD(hudCanvas, { readout: false, prints: false, trails: false });
    this.imgs = athletes.map(a => { const im = new Image(); im.decoding = 'async'; im.src = a.src; return im; });
    this.blocks = null;
  }
  go(i) { this.i = (i + this.athletes.length) % this.athletes.length; this.t0 = performance.now(); this.onChange?.(this.i, this.athletes[this.i]); }

  layout(a, im, W, H) { // scale so the full body fits the height; anchor the athlete at focusX
    // height-fit: the whole body is always visible (top 8% leaves room under the nav)
    const mob = innerWidth < 900; // phones: athlete in the top ~60%, copy underneath
    const s = (H * (mob ? 0.58 : 0.94)) / im.naturalHeight, iw = im.naturalWidth * s, ih = im.naturalHeight * s;
    const xs = a.lm.filter(p => p[2] > 0.5).map(p => p[0]), cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0.5;
    const fx = innerWidth < 900 ? 0.5 : this.focusX;
    const dx = W * fx - cx * iw, dy = H * (mob ? 0.11 : 0.06);
    // cover-fit copy for the full-bleed LED backdrop
    const cs = Math.max(W / im.naturalWidth, H / im.naturalHeight), cw = im.naturalWidth * cs, ch = im.naturalHeight * cs;
    return { s, iw, ih, dx, dy, cover: [(W - cw) / 2 + (dx + iw / 2 - W / 2) * 0.4, (H - ch) / 2, cw, ch] };
  }
  led(key, im, L, W, H, cell) { // pre-render the LED dot-matrix version once per athlete+size
    if (this.cache.has(key)) return this.cache.get(key);
    const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
    const sm = Canvas(cols, rows), sc = sm.getContext('2d', { willReadFrequently: true });
    sc.fillStyle = '#040A1C'; sc.fillRect(0, 0, cols, rows);
    sc.globalAlpha = 0.45; sc.drawImage(im, ...L.cover.map(v => v / cell)); sc.globalAlpha = 1; // dim stadium backdrop
    sc.drawImage(im, L.dx / cell, L.dy / cell, L.iw / cell, L.ih / cell);
    const d = sc.getImageData(0, 0, cols, rows).data;
    const out = Canvas(W, H), oc = out.getContext('2d'), g = Math.max(1, Math.round(cell * 0.18));
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const k = (y * cols + x) * 4, lum = (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255;
      const c = RAMP[Math.min(RAMP.length - 1, Math.floor(lum ** 0.85 * RAMP.length))];
      if (lum < 0.06) continue;
      oc.fillStyle = `rgb(${c})`; oc.fillRect(x * cell + g, y * cell + g, cell - 2 * g, cell - 2 * g);
    }
    for (const k of this.cache.keys()) if (!k.endsWith(key.slice(key.indexOf(':'))) || !k.replace(/^hd/, '').startsWith(key.split(':')[0] + ':')) this.cache.delete(k);
    this.cache.set(key, out);
    return out;
  }

  hd(key, im, L) { // the photo with its left/right edges feathered into the LED field
    const k = 'hd' + key; if (this.cache.has(k)) return this.cache.get(k);
    const c = Canvas(Math.ceil(L.iw), Math.ceil(L.ih)), x = c.getContext('2d');
    x.drawImage(im, 0, 0, L.iw, L.ih);
    const g = x.createLinearGradient(0, 0, L.iw, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.14, '#000'); g.addColorStop(0.86, '#000'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.globalCompositeOperation = 'destination-in'; x.fillStyle = g; x.fillRect(0, 0, L.iw, L.ih);
    this.cache.set(k, c); return c;
  }

  draw(t) {
    const { canvas, ctx } = this;
    if (fitCanvas(canvas) | fitCanvas(this.hudCanvas)) { this.cache.clear(); this.blocks = null; }
    let e = t - this.t0;
    if (e > DUR) { this.go(this.i + 1); e = 0; } // advance BEFORE reading the athlete, so caches match the photo
    if (reduce) e = Math.max(e, IN + SCAN + 1400); // reduced motion: skip wipes and scan, show the locked frame
    const W = canvas.width, H = canvas.height, a = this.athletes[this.i], im = this.imgs[this.i];
    ctx.fillStyle = '#040A1C'; ctx.fillRect(0, 0, W, H);
    if (!im.complete || !im.naturalWidth) { this.hud.draw(null, t); return; }
    const cell = Math.max(6, Math.round(W / 150)), L = this.layout(a, im, W, H);
    const led = this.led(`${this.i}:${W}x${H}`, im, L, W, H, cell);
    const B = 56 * (W / 1440 || 1);
    this.blocks ||= Array.from({ length: Math.ceil(W / B) * Math.ceil(H / B) }, () => Math.random());
    const cols = Math.ceil(W / B);
    const blockMask = (p, invert) => { // pixel-block wipe as a clip path
      ctx.beginPath();
      this.blocks.forEach((r, k) => { if (invert ? r > p : r < p) ctx.rect((k % cols) * B, Math.floor(k / cols) * B, B, B); });
      ctx.clip();
    };
    const hd = this.hd(`${this.i}:${W}x${H}`, im, L);
    const drawHD = () => {
      ctx.drawImage(led, 0, 0); ctx.drawImage(hd, L.dx, L.dy);
      ctx.fillStyle = 'rgba(4,10,28,.28)'; ctx.fillRect(0, 0, W, H); // cool the photo into the palette
    };

    let scanY = -1, reveal = 0;
    if (e < IN) { ctx.save(); blockMask(ease(e / IN)); ctx.drawImage(led, 0, 0); ctx.restore(); }
    else if (e < IN + SCAN) {
      const p = ease((e - IN) / SCAN); scanY = L.dy + p * L.ih;
      ctx.drawImage(led, 0, 0);
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, scanY); ctx.clip(); drawHD(); ctx.restore();
      reveal = p * 0.6;
    } else if (e < DUR - OUT) { drawHD(); reveal = Math.min(1, 0.6 + (e - IN - SCAN) / 1400); }
    else if (reduce) { drawHD(); reveal = 1; }
    else { const p = (e - (DUR - OUT)) / OUT; drawHD(); ctx.save(); blockMask(p); ctx.drawImage(led, 0, 0); ctx.restore(); ctx.save(); blockMask(Math.max(0, p * 1.6 - 0.6)); ctx.fillStyle = '#040A1C'; ctx.fillRect(0, 0, W, H); ctx.restore(); reveal = 1 - p; }

    if (scanY >= 0) { // the scanning beam
      ctx.fillStyle = 'rgba(255,178,30,.16)'; ctx.fillRect(0, scanY - 60, W, 60);
      ctx.fillStyle = '#FFB21E'; ctx.fillRect(0, scanY - 2, W, 3);
      ctx.font = `700 ${Math.round(13 * (W / 1440 || 1) + 4)}px Doto, monospace`; ctx.fillText(`SCANNING ${Math.round(((scanY - L.dy) / L.ih) * 100)}%`, W * 0.52, scanY - 10);
    }
    const Wn = this.hudCanvas.width, Hn = this.hudCanvas.height;
    const n = a.lm.map(p => ({ x: (L.dx + p[0] * L.iw) / W, y: (L.dy + p[1] * L.ih) / H, visibility: p[2] }));
    this.hud.reveal = reveal;
    this.hud.draw(reveal > 0.02 ? n : null, t);
    if (reveal > 0.02) { const h = this.hudCanvas.getContext('2d'); h.save(); h.globalCompositeOperation = 'destination-in'; h.fillRect(L.dx, L.dy, L.iw, L.ih - 2); h.restore(); } // keep the overlay inside the photo
    if (reveal <= 0.02) this.hudCanvas.getContext('2d').clearRect(0, 0, Wn, Hn);
    this.onTick?.(e / DUR, reveal, e < IN + SCAN && e >= IN ? 'scan' : e < IN ? 'acquire' : 'locked');
  }
}
