// Motion layer: smooth scroll, reveal-on-scroll, split text, magnetic buttons, count-ups,
// and a shared per-frame scroll bus that sections subscribe to.
export const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const subs = new Set();
let lenis = null, velocity = 0;

export async function initFx() {
  if (!reduce) {
    try {
      const { default: Lenis } = await import('https://cdn.jsdelivr.net/npm/lenis@1.1.20/dist/lenis.mjs');
      lenis = new Lenis({ lerp: 0.085, smoothWheel: true });
      lenis.on('scroll', e => (velocity = e.velocity));
    } catch { /* native scroll is fine */ }
  }
  const frame = t => {
    lenis?.raf(t);
    if (!lenis) velocity *= 0.9;
    for (const fn of subs) { try { fn(t, velocity); } catch (e) { console.error(e); subs.delete(fn); } } // one bad subscriber must not freeze every animation
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  let lastY = scrollY;
  addEventListener('scroll', () => { if (!lenis) { velocity = scrollY - lastY; lastY = scrollY; } }, { passive: true });
}
export const scrollTop = () => (lenis ? lenis.scrollTo(0, { immediate: true }) : scrollTo(0, 0));
/** Run fn(t, velocity) every frame until the returned disposer is called. */
export function onFrame(fn) { subs.add(fn); return () => subs.delete(fn); }
/** 0→1 progress of a tall section's scroll-through. */
export function progress(el) {
  const r = el.getBoundingClientRect(), span = r.height - innerHeight;
  return span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0;
}

/** Wire reveal, split text and magnetic buttons inside root. Returns a disposer. */
export function enhance(root) {
  root.querySelectorAll('.split').forEach(el => {
    if (el.dataset.split) return; el.dataset.split = 1;
    const walk = node => [...node.childNodes].forEach(c => {
      if (c.nodeType === 3) {
        const frag = document.createDocumentFragment();
        // letters animate individually but stay grouped per word, so lines only break between words
        c.textContent.split(/(\s+)/).forEach(w => {
          if (!w) return; if (/^\s+$/.test(w)) return frag.append(' ');
          const wd = document.createElement('span'); wd.className = 'w';
          [...w].forEach(ch => { const s = document.createElement('span'); s.textContent = ch; s.style.setProperty('--i', walk.i = (walk.i || 0) + 1); wd.append(s); });
          frag.append(wd);
        });
        c.replaceWith(frag);
      } else if (c.classList?.contains('glow')) { c.classList.add('word'); c.style.setProperty('--i', walk.i = (walk.i || 0) + 1); } // keep gradient words whole
      else walk(c);
    });
    walk(el);
  });
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.15 });
  root.querySelectorAll('[data-reveal]').forEach(el => io.observe(el));
  const mags = [...root.querySelectorAll('.pill')];
  const move = e => {
    const b = e.currentTarget, r = b.getBoundingClientRect();
    b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.25}px, ${(e.clientY - r.top - r.height / 2) * 0.35}px)`;
  };
  const leave = e => (e.currentTarget.style.transform = '');
  if (!reduce) mags.forEach(b => { b.addEventListener('pointermove', move); b.addEventListener('pointerleave', leave); });
  return () => io.disconnect();
}

/** Animate a number into el. */
export function countUp(el, to, ms = 1400, decimals = 0, suffix = '') {
  if (reduce) { el.textContent = to.toFixed(decimals) + suffix; return; }
  const t0 = performance.now();
  const step = t => {
    const p = Math.min(1, (t - t0) / ms), e = 1 - (1 - p) ** 4;
    el.textContent = (to * e).toFixed(decimals) + suffix;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Pixel-block wipe between pages: blocks flip on (random order), swap() runs, blocks flip off. */
export function pixelWipe(swap) {
  if (reduce) return swap();
  let cv = document.getElementById('wipe');
  if (!cv) { cv = Object.assign(document.createElement('canvas'), { id: 'wipe' }); document.body.append(cv); }
  const dpr = Math.min(2, devicePixelRatio || 1), W = (cv.width = innerWidth * dpr), H = (cv.height = innerHeight * dpr), ctx = cv.getContext('2d');
  const B = Math.round(64 * dpr), cols = Math.ceil(W / B), rows = Math.ceil(H / B);
  const order = Array.from({ length: cols * rows }, (_, k) => ({ k, r: Math.random() * 0.7 + ((k % cols) / cols) * 0.3, c: Math.random() < 0.12 ? '#4E7AFC' : Math.random() < 0.04 ? '#FFB21E' : '#040A1C' }));
  const run = (ms, draw) => new Promise(res => { const t0 = performance.now(); const f = t => { const p = Math.min(1, (t - t0) / ms); draw(p); p < 1 ? requestAnimationFrame(f) : res(); }; requestAnimationFrame(f); });
  const paint = (p, off) => { ctx.clearRect(0, 0, W, H); for (const o of order) { if (off ? o.r < p : o.r > p) continue; ctx.fillStyle = off ? '#040A1C' : o.c; ctx.fillRect((o.k % cols) * B, Math.floor(o.k / cols) * B, B + 1, B + 1); } };
  return run(260, p => paint(p, false)).then(async () => { ctx.fillStyle = '#040A1C'; ctx.fillRect(0, 0, W, H); await Promise.race([swap(), new Promise(r => setTimeout(r, 350))]); }).then(() => run(380, p => paint(p, true))).then(() => ctx.clearRect(0, 0, W, H));
}
