// The GOATA rating: one player, all the movements, one score. Hands-free, because the player stands 3–4 m from the phone.
// Runs entirely in the browser: no account, and nothing is uploaded unless the player chooses to donate their clips at the end.
import { Tracker, loadPose } from './pose.js';
import { LiveJudge } from './live.js';
import { LiveFx, analysisShow, figureLoop, scoreColor } from './analyze.js';
import { countUp, enhance, scrollTop } from './fx.js';
import { finalScore, formTier } from '/shared/analysis.js';
import { MOVES, MOVE_IDS, analyzeMove } from '/shared/moves.js';
import { synthMove } from '/shared/synth.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const KEY = 'goata.rate', N = MOVE_IDS.length;
const QUICK = 'walk'; // the one movement of a quick rating
const GET_SET = 5000, READ_FIRST = 5000, READ_NEXT = 7000, LOCK_MS = 1200, TRIES = 3;
const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

// ---------- saved progress (scores only; clips stay in memory until the page closes) ----------
const load = () => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.moves) { for (const id of Object.keys(s.moves)) if (!MOVES[id] || !Array.isArray(s.moves[id]?.metrics)) delete s.moves[id]; return s; }
  } catch {}
  return { moves: {} };
};
const save = s => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };
/** Body points of each finished movement, kept on this device until the rating is saved to an account. Falls back to memory. */
const points = (() => {
  const mem = new Map();
  const db = new Promise(r => { try { const q = indexedDB.open('goata', 1); q.onupgradeneeded = () => q.result.createObjectStore('points'); q.onsuccess = () => r(q.result); q.onerror = q.onblocked = () => r(null); } catch { r(null); } });
  const run = async (mode, fn) => { const d = await db; if (!d) return; return new Promise(r => { try { const t = d.transaction('points', mode), q = fn(t.objectStore('points')); t.oncomplete = () => r(q.result); t.onerror = t.onabort = () => r(); } catch { r(); } }); };
  return {
    put(id, frames) { mem.set(id, frames); return run('readwrite', s => s.put(frames, id)); },
    async get(id) { return mem.get(id) || (await run('readonly', s => s.get(id))); },
    clear() { mem.clear(); return run('readwrite', s => s.clear()); },
  };
})();
const newRun = old => { clips.clear(); points.clear(); return { moves: {}, batch: old?.batch, sent: old?.sent }; }; // donated clips stay deletable
const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = [...b].map(x => x.toString(16).padStart(2, '0')).join(''); return h.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5'); };
let saving = null; // the save in progress, so a redraw never sends twice
const clips = new Map(); // move → { blob, type, frames }
export const overall = moves => MOVE_IDS.reduce((sum, id) => sum + (moves[id]?.final ?? 0), 0) / N;
const sample = id => { const frames = synthMove(id, { good: 0.72 }), a = analyzeMove(id, frames, { requireMove: false }); return { frames, a, final: finalScore(a.score, null, a.confidence) }; };

/** Records the raw camera (no overlay) beside the body tracking. Returns stop() → { blob, type }, or null if this browser can't. */
function recordClip(stream) {
  const type = globalThis.MediaRecorder && VIDEO_TYPES.find(t => MediaRecorder.isTypeSupported(t));
  if (!type) return async () => null;
  try {
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 1_200_000 }), chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const done = new Promise(r => { rec.onstop = r; rec.onerror = r; });
    rec.start(1000);
    return async () => {
      if (rec.state !== 'inactive') rec.stop();
      await Promise.race([done, sleep(2000)]);
      const mime = type.split(';')[0];
      return chunks.length ? { blob: new Blob(chunks, { type: mime }), type: mime } : null;
    };
  } catch { return async () => null; }
}
/** Phones: the share sheet (Save Video, TikTok, Instagram). Computers: a download. */
async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function makeRate({ api, on, track, openCamera, animateResults, gate, S }) {
  const inApp = () => /musical_ly|BytedanceWebview|TikTok|Instagram|FBAN|FBAV|Snapchat/i.test(navigator.userAgent);
  const soon = () => `<section class="soon-strip"><span class="soon-tag">SOON</span><div><h2 class="mid">Ranked GOATA battles are coming soon.</h2>
    <p class="dim">Same movements, same judge, but against another player for ELO.</p></div><a class="pill" href="#/ranked">How ranked will work</a></section>`;

  const ev = (step, d = {}) => track('rate', { step, ...d });
  return async function rate(root) {
    const store = load();
    return Object.keys(store.moves).length === N ? results(root, store) : isQuick(store) ? quickResult(root, store) : intro(root, store, Object.keys(store.moves).length);
  };
  /** Only the quick movement is done, and it has a real score. */
  function isQuick(store) { return Object.keys(store.moves).length === 1 && !!store.moves[QUICK]?.metrics.length; }

  // ---------- start screen ----------
  function intro(root, store, count) {
    root.innerHTML = `<div class="page rate-intro">
      <div class="ri-top"><div>
        <h1 class="big split">How GOATA are you?</h1>
        <p class="lede" style="margin-top:22px">${count ? `Finish all ${N} GOATA movements to get your full GOATA rating out of 100.` : `Walk away from your phone, turn, and walk back. GOATA GPT reads your body, scores every rule and gives you a score out of 100.`}</p>
        <div class="ri-go"><button class="cta" id="go" type="button"><span class="live" aria-hidden="true"></span>${count ? `Continue, ${count} of ${N} done` : 'Rate my walk'}</button>${count ? '' : `<button class="pill xl" id="goFull" type="button">Do all ${N} movements</button>`}</div>
        ${count ? '<button class="linkish" id="fresh" type="button">Start over</button>' : ''}
        <div class="err" id="riErr" role="alert"></div>
        <p class="dim ri-note">${count ? 'Free, no sign-in.' : `The walk takes about a minute. All ${N} take about 5, and you can carry on from your walk. Free, no sign-in.`} Your video stays on this device unless you choose to share it at the end.</p>
      </div><div class="ri-demo" id="demo" role="img" aria-label="Sample of the GOATA GPT analysis"></div></div>
      <h2 class="mid" style="margin-top:72px">The full rating</h2>
      <div class="ri-moves">${MOVE_IDS.map(id => { const d = store.moves[id]; return `<div class="ri-move"><b>${esc(MOVES[id].name)}</b><span class="led ${d ? 'amber' : 'dim'}">${d ? Math.round(d.final) : `${MOVES[id].recordMs / 1000}s`}</span></div>`; }).join('')}</div>
      <div class="pgrid">
        <div class="pcell"><span class="num">3–4 m</span><div class="dim">Prop your phone at hip height and step back until your hips and feet are in the picture. You’ll need room to walk a few steps away and back.</div></div>
        <div class="pcell"><span class="num">0 taps</span><div class="dim">Once you start, it runs itself. Each movement begins when GOATA GPT locks on to your legs, and the next one comes up on its own.</div></div>
        <div class="pcell"><span class="num" style="color:var(--amber)">!</span><div class="dim">The full rating has jumping, squatting and lunging. Clear some space, and skip it if you’re injured. This is a game, not medical advice.</div></div>
      </div>
      <div id="donate"></div>
      ${soon()}</div>`;
    if (store.batch) donate(root.querySelector('#donate'), store);
    const q = s => root.querySelector(s), go = q('#go'), demo = q('#demo');
    let live = true, busy = false;
    on(() => (live = false));
    const again = (s, n) => { // redraw after a session
      live = false; root.innerHTML = ''; scrollTop(); intro(root, s, n); enhance(root); };
    (async () => { // the real analysis, looping on made-up clips
      for (let i = 2; live && demo.isConnected; i++) {
        const id = MOVE_IDS[i % N];
        if (!busy) await analysisShow(demo, { move: id, ...sample(id), still: () => live && !busy && demo.isConnected, hold: 1600, sample: true });
        await sleep(200);
      }
    })();
    if (q('#fresh')) q('#fresh').onclick = () => { ev('restart'); const s = newRun(store); save(s); again(s, 0); };
    const start = async quick => {
      go.disabled = busy = true; if (q('#goFull')) q('#goFull').disabled = true; q('#riErr').textContent = '';
      const why = await session(root, quick ? [QUICK] : MOVE_IDS.filter(id => !store.moves[id]), store, quick);
      if (why === 'gone') return;
      if (isQuick(store)) { live = false; if (quick) ev('quick_done', { score: Math.round(store.moves[QUICK].final) }); quickResult(root, store, quick, why?.error); return; }
      const n = Object.keys(store.moves).length;
      if (n === N) { live = false; track('finished', { kind: 'rate', read: 1, score: Math.round(overall(store.moves)) }); return results(root, store, true); }
      again(store, n);
      if (why?.error || why === 'stopped') root.querySelector('#riErr').textContent = why.error || 'No score this time. More light, or the phone further back, usually fixes it.';
    };
    go.onclick = () => start(!count);
    if (q('#goFull')) q('#goFull').onclick = () => start(false);
  }

  // ---------- quick rating: one movement, then the choice to do the rest ----------
  function quickResult(root, store, fresh = false, err = '') {
    const r = store.moves[QUICK], total = r.final, rules = r.metrics.filter(x => x.weight > 1), left = N - 1;
    const byLoss = rules.filter(x => x.score != null && x.score < 85).sort((x, y) => (100 - y.score) * y.weight - (100 - x.score) * x.weight), low = byLoss[0];
    const best = rules.filter(x => x.score != null && x.weight >= 8 && x !== low).sort((x, y) => y.score - x.score)[0];
    root.innerHTML = `<div class="page rate-done">
      <div class="rd-hero"><h1 class="mid">Your GOATA walk</h1><div class="rd-num" id="rdNum" style="color:${scoreColor(total)}">${fresh ? 0 : Math.round(total)}</div><div class="rd-tier">${esc(r.tier)}</div>
        <p class="dim">That’s 1 of ${N} movements. Do the other ${left} for your full GOATA rating, about 4 minutes. Your walk score carries over.</p>
        <div class="rd-acts"><button class="cta" id="more" type="button"><span class="live" aria-hidden="true"></span>Do the other ${left}</button><button class="pill xl" id="share" type="button">Share my walk</button></div>
        <div class="err" id="rdErr" role="alert">${esc(err)}</div></div>
      <div class="rd-two">${best ? `<div class="glass pcard"><div class="pix v">MOST GOATA</div><h2 class="mid">${esc(best.label)}</h2><p class="dim">You scored ${best.score}.</p></div>` : ''}
        ${low ? `<div class="glass pcard"><div class="pix c">FIX FIRST</div><h2 class="mid">${esc(low.label)}</h2><p class="dim">You scored ${low.score}. ${esc(low.cue)}</p><a class="pill sm" style="margin-top:16px" href="#/train?fix=${esc(low.key)}">Train it</a></div>` : ''}</div>
      <div class="glass pcard" style="margin-top:14px"><h2 class="mid">Rule by rule</h2>
        ${rules.map(x => `<div class="metric"><div class="top2"><span>${esc(x.label)}</span><span>${x.score ?? '--'}</span></div><div class="bar"><i class="${x.score == null || x.score < 50 ? 'low' : x.score < 75 ? 'mid' : ''}" data-w="${x.score ?? 0}"></i></div></div>`).join('')}
        <div class="rd-b" style="margin-top:20px"><button class="pill sm" id="redo" type="button">Redo my walk</button>${clips.has(QUICK) ? '<button class="pill sm" id="clip" type="button">Save clip</button>' : ''}</div></div>
      ${soon()}</div>`;
    const q = s => root.querySelector(s), btns = [...root.querySelectorAll('button')], busy = v => btns.forEach(b => (b.disabled = v));
    scrollTop(); animateResults(root); if (fresh) countUp(q('#rdNum'), Math.round(total), 1600);
    q('#share').onclick = async () => {
      busy(true); q('#rdErr').textContent = ''; ev('quick_share');
      try { await saveFile(await shareCard(rules.slice(0, 8).map(x => [x.label, x.score ?? 0]), total, r.tier, 'My GOATA walk'), 'goata-walk.png'); } catch { q('#rdErr').textContent = 'Couldn’t make the image. Try again.'; }
      busy(false);
    };
    if (q('#clip')) q('#clip').onclick = () => { ev('clip', { move: QUICK }); const c = clips.get(QUICK); saveFile(c.blob, `goata-walk.${c.type === 'video/mp4' ? 'mp4' : 'webm'}`); };
    q('#redo').onclick = async () => {
      busy(true); ev('redo', { move: QUICK });
      const before = store.moves[QUICK], why = await session(root, [QUICK], store, true);
      if (why === 'gone') return;
      quickResult(root, store, why === 'done' && store.moves[QUICK] !== before, why?.error || (why === 'done' && store.moves[QUICK] === before ? 'Your earlier walk was better, so it stays.' : ''));
    };
    q('#more').onclick = async () => {
      busy(true); ev('quick_more');
      const why = await session(root, MOVE_IDS.filter(id => !store.moves[id]), store);
      if (why === 'gone') return;
      const n = Object.keys(store.moves).length;
      if (n === N) { track('finished', { kind: 'rate', read: 1, score: Math.round(overall(store.moves)) }); return results(root, store, true); }
      if (n === 1) return quickResult(root, store, false, why?.error);
      root.innerHTML = ''; scrollTop(); intro(root, store, n); enhance(root);
      if (why?.error) q('#riErr').textContent = why.error;
    };
  }

  // ---------- the hands-free session ----------
  /** Runs the listed movements full screen. Returns 'done', 'quit', 'gone' (left the page), 'stopped' (quick rating given up) or { error }. */
  async function session(root, ids, store, quick = false) {
    let stream, left = false; on(() => (left = true)); // they can leave while the browser is still asking for the camera
    const phone = matchMedia('(pointer: coarse)').matches;
    if (phone) document.documentElement.requestFullscreen?.().catch(() => {}); // hides the browser bars where allowed; must follow the tap
    const unfull = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
    try { stream = await openCamera(); track('camera', { ok: 1 }); }
    catch (e) {
      unfull(); if (left) return 'gone'; track('camera', { ok: 0, err: e.name || 'error' });
      return { error: inApp() ? 'This app’s browser is blocking the camera. Open goatagpt.com in Safari or Chrome and try again.'
        : e.name === 'NotFoundError' ? 'No camera found on this device. Open goatagpt.com on your phone.' : 'The camera is blocked. Allow camera access for this site, then try again.' };
    }
    if (left) { stream.getTracks().forEach(t => t.stop()); unfull(); return 'gone'; }
    track('play', { kind: 'rate' }); if (quick) ev('quick');
    const el = Object.assign(document.createElement('div'), { className: 'rt' });
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'GOATA rating session');
    el.innerHTML = `<header class="rt-head"><div class="rt-now"><small></small><b>Loading</b></div>
        <div class="rt-tools"><button class="pill sm rt-pause" type="button">Pause</button><button class="pill sm rt-quit" type="button">Exit</button></div>
        ${quick ? '' : `<div class="rt-segs">${MOVE_IDS.map(id => `<i data-seg="${id}"></i>`).join('')}</div>`}</header>
      <div class="rt-tile"><video autoplay muted playsinline class="mirror"></video><canvas class="rt-hud"></canvas><canvas class="rt-fx"></canvas><div class="rt-over"></div></div>
      <p class="rt-say" role="status"></p><aside class="rt-side"><div class="rt-reps"><b>0</b><span></span></div><div class="rt-rules"></div></aside>`;
    const behind = [...document.body.children].filter(x => !x.inert); behind.forEach(x => (x.inert = true));
    document.body.append(el); document.documentElement.classList.add('rt-open');
    const q = s => el.querySelector(s), over = q('.rt-over'), video = q('video'), pauseB = q('.rt-pause');
    let state = 'run', wake = null, tracker = null, judge = null, fx = null, stopFig = () => {}, spoiled = false, skipped = false, free, cur = ids[0], gaveUp = false;
    const quitEv = how => { if (gaveUp) return; gaveUp = true; ev('exit', { move: cur, how, done: Object.keys(store.moves).length }); };
    const onHide = () => { if (alive()) quitEv('closed'); };
    window.addEventListener('pagehide', onHide); const exit = new Promise(r => (free = r));
    const say = t => { const s = q('.rt-say'); if (s.textContent !== t) s.textContent = t; };
    const alive = () => state === 'run' || state === 'pause';
    const cutTake = () => { const r = tracker?.rec; if (r) { tracker.rec = null; r.resolve({ frames: [] }); } };
    const leave = why => { if (state === 'gone') return; state = why; free(); cutTake(); };
    on(() => leave('gone'));
    q('.rt-quit').onclick = () => leave('quit');
    q('.rt-quit').focus({ preventScroll: true });
    el.onkeydown = e => { if (e.key === 'Escape') leave('quit'); };
    const setPause = p => { if (!alive()) return; state = p ? 'pause' : 'run'; pauseB.textContent = p ? 'Resume' : 'Pause'; };
    pauseB.onclick = () => setPause(state !== 'pause');
    const keepAwake = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch {} };
    const onVis = () => { // phone locked or another app opened: throw this take away and wait for them
      if (document.visibilityState === 'visible') { keepAwake(); video.play().catch(() => {}); return; }
      if (el.dataset.phase === 'rec') spoiled = true;
      setPause(true); cutTake();
    };
    keepAwake(); document.addEventListener('visibilitychange', onVis);

    try {
      over.innerHTML = '<div class="rt-msg"><b>Loading the body model</b><span>A few seconds the first time.</span></div>';
      video.srcObject = stream;
      stream.getVideoTracks()[0].onended = () => leave('cam');
      tracker = new Tracker(video, q('.rt-hud')); tracker.hud.readout = false;
      try { await Promise.race([loadPose(), exit]); if (!alive()) return state === 'cam' ? { error: 'The camera stopped. Try again.' } : state; await tracker.start(); } catch { return { error: 'The body model didn’t load. Check your connection and try again.' }; }
      fx = new LiveFx(q('.rt-fx'), tracker);
      judge = new LiveJudge(q('.rt-tile'), tracker);
      judge.onCall = kind => fx.call(kind);
      for (const [k, id] of ids.entries()) {
        for (let tries = 0; alive(); ) {
          const r = await oneMove(id, k === 0, tries);
          if (!alive()) break;
          if (r === 'spoiled') continue; // not their fault: doesn't count as a try
          if (r && r !== 'blocked') {
            if (!store.moves[id] || r.final >= store.moves[id].final || !(await points.get(id))) keep(id, r);
            break;
          }
          if ((r === 'blocked' || ++tries % TRIES === 0) && (await askSkip(id)) === false) { if (quick) { ev('exit', { move: id, how: 'could not be read', done: 0 }); return 'stopped'; } ev('skip', { move: id }); skipped = true; store.moves[id] ||= { final: 0, tier: 'Skipped', metrics: [] }; store.run ||= uuid(); save(store); break; }
        }
        if (!alive()) break;
      }
      return state === 'cam' ? { error: 'The camera stopped. Your finished movements are saved, so you can carry on from here.' } : !alive() ? state : skipped ? 'skipped' : 'done';
    } finally {
      if (state === 'quit' || state === 'gone' || state === 'cam') quitEv(state === 'cam' ? 'camera stopped' : state === 'quit' ? 'exit button' : 'left page');
      window.removeEventListener('pagehide', onHide);
      stopFig(); judge?.stop(); fx?.stop(); tracker?.stop();
      stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
      document.removeEventListener('visibilitychange', onVis); wake?.release?.().catch(() => {});
      unfull(); document.documentElement.classList.remove('rt-open'); behind.forEach(x => (x.inert = false)); el.remove();
      if (state !== 'gone') { root.tabIndex = -1; root.style.outline = 'none'; root.focus({ preventScroll: true }); }
    }

    function keep(id, r) {
      store.moves[id] = r.save; store.run ||= uuid(); store.saved = null; points.put(id, r.frames);
      if (r.clip) clips.set(id, r.clip); else clips.delete(id);
      save(store);
    }
    /** Wait, but only while running: a pause stops the clock. */
    async function hold(ms, tick) {
      for (let left = ms, last = performance.now(); left > 0 && alive();) {
        await sleep(60);
        const now = performance.now(); if (state !== 'pause') left -= now - last; last = now;
        tick?.(Math.max(0, left));
      }
      return alive();
    }
    /** After three failed reads: true = keep trying, false = take a 0. */
    async function askSkip(id) {
      over.innerHTML = `<div class="rt-msg ask"><b>GOATA GPT can’t read this one</b><span>Try more light, or move the phone back. ${quick ? 'Or stop here and come back later.' : `Or take a 0 for ${esc(MOVES[id].short.toLowerCase())} and carry on.`}</span>
        <div class="rt-asks"><button class="pill neon" data-a="1" type="button">Try again</button><button class="pill" data-a="0" type="button">${quick ? 'Stop here' : 'Take the 0'}</button></div></div>`;
      say(`GOATA GPT can’t read this one. Try again, or ${quick ? 'stop here' : 'take a 0'}.`);
      let pick = null, seen = 0; const t0 = performance.now();
      over.querySelectorAll('[data-a]').forEach(b => (b.onclick = () => (pick = b.dataset.a === '1')));
      while (pick == null && alive()) { // nobody has to walk over: stepping back into view tries again
        await sleep(100); seen = tracker.legs ? seen + 100 : 0;
        if (performance.now() - t0 > 12_000 && seen > 1500 && state !== 'pause') pick = true;
      }
      over.innerHTML = ''; return pick;
    }

    async function oneMove(id, first, tries) {
      const m = MOVES[id], side = q('.rt-rules'), reps = q('.rt-reps'); cur = id;
      q('.rt-now small').textContent = quick ? 'QUICK RATING' : `MOVE ${MOVE_IDS.indexOf(id) + 1} OF ${N}`; q('.rt-now b').textContent = m.name;
      el.querySelectorAll('[data-seg]').forEach(s => (s.className = s.dataset.seg === id ? 'now' : store.moves[s.dataset.seg] ? 'done' : ''));
      side.innerHTML = Object.entries(m.rules).sort((x, y) => y[1].weight - x[1].weight).slice(0, 6)
        .map(([key, r]) => `<div class="rt-rule" data-k="${key}"><span>${esc(r.label)}</span><b>--</b><i></i></div>`).join('');
      reps.querySelector('b').textContent = '0'; reps.querySelector('span').textContent = m.repWord; reps.hidden = id === 'balance';

      // 1. show the movement, wait for the legs
      el.dataset.phase = 'ready';
      over.innerHTML = `<div class="rt-card"><canvas></canvas><div><b>${esc(m.name)}</b><p>${esc(m.how)}</p><p class="amber">${esc(m.setup)}</p><div class="rt-lock"><i></i><span></span></div></div></div>`;
      stopFig = figureLoop(over.querySelector('canvas'), id, synthMove(id));
      const card = over.firstChild, lockBar = card.querySelector('.rt-lock i'), lockTxt = card.querySelector('.rt-lock span');
      let read = tries ? 3000 : first ? READ_FIRST : READ_NEXT, locked = 0, waited = 0, last = performance.now();
      while (alive() && (read > 0 || locked < LOCK_MS || state === 'pause')) {
        await sleep(80);
        const now = performance.now(), dt = now - last; last = now;
        if (state === 'pause') { lockTxt.textContent = 'Paused'; card.classList.add('ok'); continue; }
        const ok = tracker.legs || (waited > 20_000 && tracker.visible >= 0.5); // a poor camera gets a lower bar after a while
        waited += dt; if (waited > 60_000 && !ok) { stopFig(); ev('blocked', { move: id }); return 'blocked'; }
        read -= dt; locked = ok ? Math.min(LOCK_MS, locked + dt) : 0;
        lockBar.style.width = `${(locked / LOCK_MS) * 100}%`; card.classList.toggle('ok', ok);
        lockTxt.textContent = !ok ? 'Show hips to feet' : read > 0 ? `Legs locked, starting in ${Math.ceil(read / 1000)}` : 'Legs locked';
        say(ok ? `${m.name}. Legs locked.` : `${m.name}. Show hips to feet.`);
      }
      stopFig(); if (!alive()) return null;
      if (!tries) ev('framed', { move: id });

      // 2. countdown
      el.dataset.phase = 'set'; judge.watch(); let shown = 0;
      if (!await hold(GET_SET, left => {
        const n = Math.ceil(left / 1000);
        if (n !== shown && n > 0) { shown = n; over.innerHTML = `<div class="rt-count"><b>${n}</b><span>${id === 'walk' ? 'Back to the camera' : 'Get set'}</span></div>`; }
      })) return null;

      // 3. record: video, body points, live score
      el.dataset.phase = 'rec'; spoiled = false; say('Recording'); over.innerHTML = ''; tracker.hud.reset(); fx.p = 0;
      judge.onScore = a => {
        reps.querySelector('b').textContent = a.stats.reps ?? 0;
        for (const x of a.metrics) {
          const row = side.querySelector(`[data-k="${x.key}"]`); if (!row || x.score == null) continue;
          row.querySelector('b').textContent = x.score; row.querySelector('i').style.width = `${x.score}%`; row.style.setProperty('--c', scoreColor(x.score));
        }
      };
      judge.start(id);
      const stopClip = recordClip(stream), t0 = performance.now(); let phase = '', phaseAt = 0;
      const iv = setInterval(() => {
        const p = (fx.p = Math.min(1, (performance.now() - t0) / m.recordMs));
        let cur = m.phases[0]; for (const x of m.phases) if (p >= x[0]) cur = x;
        if (cur[1] !== phase) { phase = cur[1]; phaseAt = performance.now(); over.innerHTML = `<div class="rt-cue"><b>${esc(cur[1])}</b><span>${esc(cur[2])}</span></div>`; }
        else if (over.firstChild && performance.now() - phaseAt > 1700) over.innerHTML = ''; // clear the view of the body
      }, 80);
      const data = await tracker.record(m.recordMs, 0);
      clearInterval(iv); fx.p = null; judge.stop();
      const clip = await stopClip();
      if (!alive()) return null;
      if (spoiled || data.cam?.stalled) { el.dataset.phase = 'ready'; return 'spoiled'; }

      // 4. the same rules as a match, then the show
      const a = analyzeMove(id, data.frames);
      if (!a.ok) {
        ev('unread', { move: id, code: a.code }); el.dataset.phase = 'fail'; say(`Couldn’t score that one. ${a.reason}`);
        over.innerHTML = `<div class="rt-msg bad"><b>Couldn’t score that one</b><span>${esc(a.reason)}</span></div>`;
        await hold(5000); over.innerHTML = ''; return null;
      }
      const final = finalScore(a.score, null, a.confidence);
      ev('scored', { move: id, n: MOVE_IDS.indexOf(id) + 1, score: Math.round(final), tries: tries + 1 });
      el.dataset.phase = 'scan'; over.innerHTML = ''; say(`${m.name}: ${Math.round(final)} out of 100. ${a.tier}.`);
      tracker.paused = true; await analysisShow(el, { move: id, a, final, frames: data.frames, still: alive }); tracker.paused = false;
      // the score counts even if they exit during the show
      const r = { final, frames: data.frames, clip: clip && { ...clip, frames: data.frames },
        save: { final, tier: a.tier, metrics: a.metrics.map(({ key, label, score, weight, cue, flaw }) => ({ key, label, score, weight, cue, flaw })) } };
      if (!alive() && !store.moves[id]) keep(id, r);
      return r;
    }
  }

  // ---------- final rating ----------
  function results(root, store, fresh = false, note = '') {
    const mv = store.moves, total = overall(mv), tier = formTier(total);
    // a rule's standing across every movement it appears in, weighted the way the movements weigh it
    const byRule = {};
    for (const id of MOVE_IDS) for (const x of mv[id].metrics) if (x.score != null && x.weight > 1) {
      const r = (byRule[x.key] ||= { ...x, sum: 0, w: 0, n: 0 });
      r.sum += x.score * x.weight; r.w += x.weight; r.n++;
    }
    const ranked = Object.values(byRule).filter(r => r.n >= 2).map(r => ({ ...r, avg: r.sum / r.w })).sort((a, b) => b.avg - a.avg);
    const best = ranked[0], worst = ranked.at(-1);
    const cell = id => {
      const r = mv[id], low = r.metrics.filter(x => x.score != null && x.score < 85).sort((x, y) => (100 - y.score) * y.weight - (100 - x.score) * x.weight)[0];
      return `<article class="glass rd-cell"><div class="rd-h"><b>${esc(MOVES[id].name)}</b><span class="led" style="color:${scoreColor(r.final)}">${Math.round(r.final)}</span></div>
        <div class="pix">${esc(r.tier)}</div>
        ${r.metrics.filter(x => x.weight > 1).map(x => `<div class="metric"><div class="top2"><span>${esc(x.label)}</span><span>${x.score ?? '--'}</span></div><div class="bar"><i class="${x.score == null || x.score < 50 ? 'low' : x.score < 75 ? 'mid' : ''}" data-w="${x.score ?? 0}"></i></div></div>`).join('')}
        <p class="dim rd-fix">${low ? esc(low.cue) : r.metrics.length ? 'Nothing to fix here.' : 'No score. Redo it to raise your rating.'}</p>
        <div class="rd-b"><button class="pill sm" data-redo="${id}" type="button">Redo</button>${low ? `<a class="pill sm" href="#/train?fix=${esc(low.key)}">Train it</a>` : ''}${clips.has(id) ? `<button class="pill sm" data-clip="${id}" type="button">Save clip</button>` : ''}</div></article>`;
    };
    root.innerHTML = `<div class="page rate-done">
      <div class="rd-hero"><h1 class="mid">Your GOATA rating</h1><div class="rd-num" id="rdNum" style="color:${scoreColor(total)}">${fresh ? 0 : Math.round(total)}</div><div class="rd-tier">${esc(tier)}</div>
        <p class="dim" id="rdNote" role="status">${esc(note)}</p>
        <div class="rd-acts"><button class="cta" id="share" type="button">Share my rating</button><button class="pill xl" id="again" type="button">Start over</button></div><div class="err" id="rdErr" role="alert"></div></div>
      <div id="keep"></div>
      <div class="rd-two">${best ? `<div class="glass pcard"><div class="pix v">MOST GOATA</div><h2 class="mid">${esc(best.label)}</h2><p class="dim">Averaged ${Math.round(best.avg)} across ${best.n} movements.</p></div>` : ''}
        ${worst && worst !== best ? `<div class="glass pcard"><div class="pix c">FIX FIRST</div><h2 class="mid">${esc(worst.label)}</h2><p class="dim">Averaged ${Math.round(worst.avg)}. ${esc(worst.cue)}</p></div>` : ''}</div>
      <h2 class="mid" style="margin-top:64px">Movement by movement</h2>
      <div class="rd-grid">${MOVE_IDS.map(cell).join('')}</div>
      <div id="donate"></div>
      ${soon()}</div>`;
    const q = s => root.querySelector(s);
    scrollTop(); animateResults(root); if (fresh) countUp(q('#rdNum'), Math.round(total), 2200);
    q('#share').onclick = async () => {
      const b = q('#share'); b.disabled = true; q('#rdErr').textContent = '';
      ev('share');
      try { await saveFile(await shareCard(MOVE_IDS.map(id => [MOVES[id].short, mv[id].final]), total, tier), 'goata-rating.png'); } catch { q('#rdErr').textContent = 'Couldn’t make the image. Try again.'; }
      b.disabled = false;
    };
    let sure = false;
    q('#again').onclick = e => {
      const b = e.currentTarget;
      if (!sure) { sure = true; b.textContent = 'Erase this rating?'; setTimeout(() => { sure = false; b.textContent = 'Start over'; }, 4000); return; }
      ev('restart'); const s = newRun(store); save(s); root.innerHTML = ''; scrollTop(); intro(root, s, 0); enhance(root);
    };
    root.querySelectorAll('[data-clip]').forEach(b => (b.onclick = () => { ev('clip', { move: b.dataset.clip }); const c = clips.get(b.dataset.clip); saveFile(c.blob, `goata-${b.dataset.clip}.${c.type === 'video/mp4' ? 'mp4' : 'webm'}`); }));
    root.querySelectorAll('[data-redo]').forEach(b => (b.onclick = async () => {
      b.disabled = true;
      const id = b.dataset.redo, before = mv[id]; ev('redo', { move: id });
      const why = await session(root, [id], store);
      if (why === 'gone') return;
      if (why?.error) { b.disabled = false; q('#rdErr').textContent = why.error; q('#rdErr').scrollIntoView({ block: 'center' }); return; }
      results(root, store, why === 'done', why === 'skipped' ? `GOATA GPT couldn’t read that one, so your ${MOVES[id].short.toLowerCase()} score hasn’t changed.` : why !== 'done' ? '' : mv[id] === before ? `Your earlier ${MOVES[id].short.toLowerCase()} score was better, so it stays.` : `${MOVES[id].short}: ${Math.round(before.final)} to ${Math.round(mv[id].final)}.`);
    }));
    donate(q('#donate'), store);
    keepIt(root, q('#keep'), store);
  }

  // ---------- save the rating to an account ----------
  async function keepIt(root, box, store) {
    const mine = S.me && !S.me.isGuest;
    if (!mine) {
      if (S.config?.email === false) return;
      box.innerHTML = `<div class="glass keep"><div><h2 class="mid">Save your rating.</h2><p>Make a free account to get on the GOATA rating leaderboard, track your progress, and get early access to ranked.</p>
        <p class="dim">Saves your scores and body points, never your video. Until then this rating only lives in this browser.</p></div><button class="pill neon xl" type="button">Save my rating</button></div>`;
      box.querySelector('button').onclick = async () => { ev('save_click'); scrollTop(); await gate(root, { save: true }); root.innerHTML = ''; results(root, store); enhance(root); };
      return;
    }
    if (store.saved && store.saved.by !== S.me.id) return; // already on someone else's account
    const done = s => { box.innerHTML = `<div class="glass keep"><div><h2 class="mid">Saved to your account.</h2><p>${s.place ? `Your best rating is number ${s.place} on the GOATA rating leaderboard.` : 'It’s on your profile.'}</p></div><div class="keep-b"><a class="pill neon" href="#/ladder">See the leaderboard</a><a class="pill" href="#/me">My profile</a></div></div>`; };
    if (store.saved) return done(store.saved);
    if (MOVE_IDS.every(id => !store.moves[id].metrics.length)) return; // nothing but zeros
    box.innerHTML = '<div class="glass keep"><div role="status"><h2 class="mid">Saving your rating</h2><p class="dim">One moment.</p></div></div>';
    try {
      saving ||= (async () => {
        const moves = {}, lost = [];
        for (const id of MOVE_IDS) { if (!store.moves[id].metrics.length) { moves[id] = { skip: true }; continue; } const frames = await points.get(id); if (frames) moves[id] = { frames }; else lost.push(MOVES[id].short.toLowerCase()); }
        if (lost.length) throw new Error(`This browser cleared the data for ${lost.join(', ')}. Redo ${lost.length > 1 ? 'those' : 'that one'} to save your rating.`);
        const r = await api('/api/rate/save', { method: 'POST', body: JSON.stringify({ run: store.run, moves }) });
        store.saved = { by: S.me.id, place: r.place }; save(store); ev('saved', { place: r.place ?? 0, total: r.total });
      })();
      await saving; if (store.saved) done(store.saved);
    } catch (x) {
      ev('save_fail', { why: String(x.message).slice(0, 60) });
      box.innerHTML = `<div class="glass keep"><div><h2 class="mid">Your rating isn’t saved yet.</h2><p class="err" role="alert">${esc(x.message)}</p></div><button class="pill" type="button">Try again</button></div>`;
      box.querySelector('button').onclick = () => keepIt(root, box, store);
    } finally { saving = null; }
  }

  // ---------- donate clips as ghosts (opt-in) ----------
  function donate(box, store) {
    const have = MOVE_IDS.filter(id => clips.has(id)), post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
    if (store.batch) {
      box.innerHTML = `<div class="glass pcard donate"><h2 class="mid">${store.sent ? 'Your clips are in.' : 'Your clips didn’t finish sending.'}</h2><p class="dim">If one gets picked, players will battle your ghost when ranked opens. Changed your mind? This deletes them all, including any already in use.</p>
        <button class="pill" type="button">Delete my clips</button><div class="err" role="alert"></div></div>`;
      const b = box.querySelector('button');
      b.onclick = async () => {
        b.disabled = true;
        try { await post('/api/rate/withdraw', { batch: store.batch }); delete store.batch; delete store.sent; save(store); box.innerHTML = '<p class="dim donate">Your clips have been deleted.</p>'; }
        catch (x) { b.disabled = false; box.querySelector('.err').textContent = x.message; }
      };
      return;
    }
    if (!have.length || !S.config?.clips) return; // the server says when it's ready to take clips
    box.innerHTML = `<form class="glass pcard donate"><h2 class="mid">Become a ghost.</h2>
      <p>When ranked opens, players with no one online to face will battle recorded clips. Send yours and strangers could be trying to beat you.</p>
      <label>Name players will see<input id="dName" maxlength="24" autocomplete="off" placeholder="Leave empty to stay anonymous"></label>
      <label class="check"><input type="checkbox" id="dOk"><span>I’m 18 or older, I’m the only person in these clips, and GOATA GPT can show the videos to other players.</span></label>
      <p class="dim">Sends ${have.length} video${have.length === 1 ? '' : 's'}. A person checks each one before any player sees it, and you can delete them later from this page, in this browser.</p>
      <button class="pill neon" type="submit" disabled>Send my clips</button><div class="bar"><i></i></div><div class="err" role="alert"></div></form>`;
    const f = box.firstChild, go = f.querySelector('button'), ok = f.querySelector('#dOk'), bar = f.querySelector('.bar i'), err = f.querySelector('.err');
    ok.onchange = () => (go.disabled = !ok.checked);
    f.onsubmit = async e => {
      e.preventDefault(); if (!ok.checked) return;
      go.disabled = ok.disabled = true; go.textContent = 'Sending'; err.textContent = '';
      const batch = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
      store.batch = batch; save(store); // kept from the first byte, so a half-finished send can still be deleted
      let sent = 0, why = '';
      for (const [i, id] of have.entries()) {
        const c = clips.get(id);
        try {
          const up = await post('/api/rate/clips', { move: id, type: c.type, size: c.blob.size, batch, consent: true, label: f.querySelector('#dName').value, frames: c.frames });
          const put = await fetch(up.signedUrl, { method: 'PUT', headers: { 'content-type': c.type }, body: c.blob });
          if (!put.ok) throw new Error('An upload failed. Check your connection.');
          sent++;
        } catch (x) { why = x.message; }
        bar.style.width = `${((i + 1) / have.length) * 100}%`;
      }
      if (!sent) {
        await post('/api/rate/withdraw', { batch }).then(() => { delete store.batch; save(store); }).catch(() => {});
        go.disabled = ok.disabled = false; go.textContent = 'Send my clips'; err.textContent = why; bar.style.width = '0'; return;
      }
      store.sent = sent; save(store); ev('donate', { n: sent }); donate(box, store);
      if (sent < have.length) box.querySelector('.err').textContent = `${sent} of ${have.length} sent. ${why}`;
    };
  }
}

/** 1080×1920 image for stories: the score, the tier and up to 8 rows of [name, score]. */
async function shareCard(rows, total, tier, title = 'My GOATA rating') {
  await Promise.all(['900 400px Doto', '800 64px Unbounded', '600 40px "Hanken Grotesk"'].map(f => document.fonts.load(f))).catch(() => {});
  const logo = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = '/brand/logo.png'; });
  const W = 1080, H = 1920, c = Object.assign(document.createElement('canvas'), { width: W, height: H }), x = c.getContext('2d'), col = scoreColor(total);
  x.fillStyle = '#040A1C'; x.fillRect(0, 0, W, H);
  for (let gy = 12; gy < H; gy += 24) for (let gx = 12; gx < W; gx += 24) {
    const d = Math.hypot(gx - W / 2, gy - 700) / 900, w = d < 1 ? Math.sin(d * 22) : 0, on = w > 0.2, s = on ? 6 : 3;
    x.fillStyle = `rgba(78,122,252,${on ? 0.5 * w * (1 - d) + 0.1 : 0.1})`; x.fillRect(gx - s / 2, gy - s / 2, s, s);
  }
  const g = 24, a = W / g, b = H / g, n = 2 * (a + b), lit = Math.round((total / 100) * n); // the LED frame is lit to the score
  for (let i = 0; i < n; i++) {
    const [px, py] = i < a ? [i, 0] : i < a + b ? [a - 1, i - a] : i < 2 * a + b ? [a - 1 - (i - a - b), b - 1] : [0, b - 1 - (i - 2 * a - b)];
    x.fillStyle = i < lit ? col : 'rgba(78,122,252,.35)'; x.fillRect(px * g + 4, py * g + 4, g - 8, g - 8);
  }
  const text = (s, px, py, font, fill, align = 'center') => { x.textAlign = align; x.font = font; x.fillStyle = fill; x.fillText(s, px, py); };
  if (logo) x.drawImage(logo, W / 2 - 260, 130, 520, (520 * logo.height) / logo.width);
  text(title, W / 2, 400, '800 56px Unbounded, sans-serif', '#E9EEFF');
  text(String(Math.round(total)), W / 2, 850, '900 520px Doto, monospace', col);
  text(tier, W / 2, 980, '800 60px Unbounded, sans-serif', '#E9EEFF');
  rows.forEach(([name, score], i) => {
    const y = 1110 + i * 78, s = Math.round(score);
    text(name, 70, y, '600 36px "Hanken Grotesk", sans-serif', '#B9C4E6', 'left');
    for (let k = 0; k < 20; k++) { x.fillStyle = k < Math.round(s / 5) ? scoreColor(s) : '#0E1D42'; x.fillRect(480 + k * 20, y - 26, 16, 28); }
    text(String(s), W - 90, y + 4, '900 50px Doto, monospace', scoreColor(s), 'right');
  });
  text('goatagpt.com', W / 2, 1810, '800 44px Unbounded, sans-serif', '#FFB21E');
  return new Promise((ok, bad) => c.toBlob(o => (o ? ok(o) : bad(new Error('no image'))), 'image/png'));
}
