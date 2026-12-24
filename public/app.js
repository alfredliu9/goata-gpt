import { Tracker, trackFile, loadPose } from './pose.js';
import { BodyHUD, PILLAR_PARTS, fitCanvas } from './hud.js';
import { initFx, onFrame, progress, enhance, countUp, scrollTop, pixelWipe } from './fx.js';
import { Jumbotron, readouts } from './jumbotron.js';
import { RANKS, rankFor, eloUpdate } from '/shared/ranks.js';
import { PILLARS, WOATA, formTier } from '/shared/analysis.js';
import { MOVES, MOVE_IDS, moveName } from '/shared/moves.js';
import { synthPose } from '/shared/synth.js';
import { connect, call } from './net.js';
import { API, RANKED_OPEN } from './config.js';
import { shrinkVideo } from './shrink.js';
import { LiveJudge } from './live.js';
import { makeRate } from './rate.js';
import { train } from './train.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const view = $('#view');
const S = { token: localStorage.getItem('goata.token'), me: null, config: null, cleanup: [] };
const on = fn => S.cleanup.push(fn);

// GOATA exemplars cited by GOATA coaches/sources (see guide). Names only — no likenesses.
const GOATS = [['Michael Jordan', 'NBA'], ['Usain Bolt', 'Sprint'], ['Serena Williams', 'Tennis'], ['Kobe Bryant', 'NBA'], ['Roger Federer', 'Tennis'],
  ['Muhammad Ali', 'Boxing'], ['Tom Brady', 'NFL'], ['Pelé', 'Football'], ['Ida Keeling', '100-yr sprinter'], ['Barry Sanders', 'NFL'], ['Martina Navratilova', 'Tennis'], ['Nolan Ryan', 'MLB']];

// All server calls go to the Supabase `api` function (see net.js / supabase/functions/api).
const api = (path, opts = {}) => call(path.replace(/^\/api\//, ''), S.token, opts.body ? JSON.parse(opts.body) : undefined, opts.method || (opts.body ? 'POST' : 'GET'));
// Private site metrics for the admin page: no cookies, no third parties. ANON is a random id kept on this device.
const ANON = (() => { try { let v = localStorage.getItem('goata.anon'); if (!v) { v = [...crypto.getRandomValues(new Uint8Array(14))].map(b => (b % 36).toString(36)).join(''); localStorage.setItem('goata.anon', v); } return v; } catch { return ''; } })();
function track(kind, data = {}) {
  if (!ANON || location.hostname === 'localhost') return; // local previews don't count as visitors
  try {
    const body = JSON.stringify({ anon: ANON, kind, data });
    if (!navigator.sendBeacon?.(`${API}/event`, new Blob([body], { type: 'text/plain' }))) fetch(`${API}/event`, { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {}
}
function trackVisit() {
  const q = new URLSearchParams(location.search), ua = navigator.userAgent;
  let ref = ''; try { ref = new URL(document.referrer).hostname.replace(/^www\./, ''); if (ref === location.hostname) ref = ''; } catch {}
  // TikTok and Instagram open links in their own browser and often send no referrer; their user agent still says so
  const app = /musical_ly|BytedanceWebview|TikTok/i.test(ua) ? 'tiktok app' : /Instagram/i.test(ua) ? 'instagram app' : /FBAN|FBAV/i.test(ua) ? 'facebook app' : /Snapchat/i.test(ua) ? 'snapchat app' : '';
  track('visit', { src: (q.get('utm_source') || q.get('ref') || app).toLowerCase(), ref, device: matchMedia('(pointer: coarse)').matches ? 'phone' : 'computer', page: location.hash.split(/[/?]/)[1] || 'home' });
}
function setMe(u) { S.me = u; $('#meChip').innerHTML = u ? `${esc(u.handle)} <i>${u.isGuest ? 'GUEST' : u.elo}</i>` : 'Sign in'; $('#navMe').hidden = !u || !!u.isGuest; }
function signIn(token, user) { S.token = token; localStorage.setItem('goata.token', token); setMe(user); }
const rankBadge = r => `<span class="rank-badge" style="--c:${r.color}">${esc(r.name)}</span>`;

/** Ranked is announced but not open yet (config.js). */
const rankedOpen = () => RANKED_OPEN || !!S.me?.isAdmin;

// ---------- router ----------
const routes = { '': home, rate: root => rate(root), train, arena, ranked, ladder, guide, me: profile, admin, player: playerPage };
let booted = false, gen = 0;
async function route() {
  if (booted) return pixelWipe(render);
  booted = true; return render();
}
async function render() {
  const my = ++gen;
  S.cleanup.splice(0).forEach(fn => { try { fn(); } catch {} });
  const name = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === name));
  view.innerHTML = ''; view.className = ''; scrollTop();
  try { await (routes[name] || home)(view); } catch (e) { if (my === gen) view.innerHTML = `<div class="page"><div class="glass pcard err">${esc(e.message)}</div></div>`; }
  if (my !== gen) return; // a newer navigation took over while this page was loading
  void view.offsetWidth; view.className = 'view-in';
  on(enhance(view));
  view.focus({ preventScroll: true });
}
addEventListener('hashchange', () => { booted = true; route(); });

// ---------- hero figure (synthetic walker rendered through the live HUD) ----------
function figure(canvas, { yaw, dissolve = () => 0, highlight = () => null, cx = 0.5, readout = false }) {
  const hud = new BodyHUD(canvas, { readout, prints: true });
  return onFrame(t => {
    fitCanvas(canvas);
    const W = canvas.width, H = canvas.height, K = H * 0.43, X = W * (typeof cx === "function" ? cx() : cx), Y = H * 0.5;
    const w = synthPose(t / 1000, { good: true, face: yaw(t) });
    const n = w.map(p => { const s = 1 / (1 + p[2] * 0.35); return { x: (X + p[0] * K * s) / W, y: (Y + p[1] * K * s) / H, visibility: p[3] }; });
    hud.dissolve = dissolve(); hud.highlight = highlight();
    hud.draw(n, t);
  });
}

/** Animated 'searching for body' reticle on an idle camera canvas. Returns a disposer. */
function idleScan(canvas) { const hud = new BodyHUD(canvas); const off = onFrame(t => { fitCanvas(canvas); hud.draw(null, t); }); return () => { off(); canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height); }; }

// ---------- views ----------
async function home(root) {
  const keys = Object.keys(PILLARS);
  const athletes = await fetch('/athletes/manifest.json').then(r => (r.ok ? r.json() : [])).catch(() => []);
  root.innerHTML = `
  <section class="jumbo" aria-label="GOATA GPT movement scans of GOATA-cited athletes">
    <canvas id="jbImg"></canvas><div class="shade"></div><canvas id="jbHud"></canvas>
    <div class="copy">
      <h1 class="mega split">Move like the greats.</h1>
      <p class="lede" style="margin-top:22px">Walk for your phone camera and GOATA GPT scores your form out of 100. Then do all ${MOVE_IDS.length} movements for your full GOATA rating.</p>
      <div class="row"><a class="cta" href="#/rate"><span class="live" aria-hidden="true"></span>Get rated in 1 minute</a><a class="pill xl" href="#/train">Free GOATA training</a></div>
      ${RANKED_OPEN ? '' : '<a class="soon-line" href="#/ranked"><span class="soon-tag">SOON</span>Ranked GOATA battles</a>'}
    </div>
    ${athletes.length ? `<aside class="board"><div class="who" id="bWho"></div><div class="what" id="bWhat"></div><div class="rows" id="bRows"></div><div class="status" id="bStatus"></div><div class="credit" id="bCredit"></div></aside>
    <div class="channels" id="chan">${athletes.map((a, i) => `<button data-i="${i}"><small>CH ${String(i + 1).padStart(2, '0')}</small>${esc(a.name)}<i></i></button>`).join('')}</div>` : ''}
  </section>

  <section class="scan" id="scan"><div class="sticky">
    <div class="floor"></div><div class="ghost" id="pg" aria-hidden="true">01</div><canvas id="scanCv"></canvas>
    <div class="meta"><div class="count led"><span id="pi">01</span><span> / ${keys.length}</span></div>
      <h2 class="pname" id="pn"></h2><p class="cue" id="pc"></p></div>
    <div class="rail" id="rail">${keys.map(() => '<i></i>').join('')}</div>
  </div></section>

  <section class="ladder-strip">
    <div class="head"><h2 class="big" data-reveal>Eight ranks.<br>One ladder.</h2><a class="pill" data-reveal href="#/ranked">See the ELO math</a></div>
    <div class="rungs">${RANKS.map((r, i) => `<div class="rung" style="--c:${r.color}"><div class="bars">${Array.from({ length: i + 1 }, (_, k) => `<i style="height:${18 + k * 7}px"></i>`).join('')}</div><div><b>${r.name}</b><div class="led">${Number.isFinite(r.min) ? r.min : 0}+</div></div></div>`).join('')}</div>
  </section>

  <section class="ladder-strip about">
    <div class="head"><h2 class="big" data-reveal>What is GOATA GPT?</h2></div>
    <p class="lede" data-reveal>GOATA GPT scores your GOATA walk and GOATA movements from your phone camera, by fixed rules: feet straight, inside ankle bone high, knees out over the pinky toe, level pelvis, stacked spine. Get one rating across all ${MOVE_IDS.length} movements, and see where your form is GOATA and where it’s WOATA. ${RANKED_OPEN ? '' : 'Ranked GOATA battles, player against player, are coming soon. '}A fan-made project, not affiliated with GOATA Movement.</p>
  </section>

  <section class="final"><div>
    <h2 class="mega" data-reveal>Your move.</h2>
    <div data-reveal style="--i:2;margin-top:44px"><a class="cta" href="#/rate"><span class="live" aria-hidden="true"></span>Get rated in 1 minute</a></div>
  </div></section>`;

  if (athletes.length) {
    const chans = [...$('#chan').children];
    const set = (id, v) => { const el = $(id); if (el.textContent !== v) el.textContent = v; };
    let rows = [], shownRows = 0;
    const jb = new Jumbotron($('#jbImg'), $('#jbHud'), athletes, {
      onChange: (i, a) => {
        chans.forEach((c, k) => { c.classList.toggle('on', k === i); c.querySelector('i').style.width = '0'; });
        set('#bWho', a.name); set('#bWhat', `${a.sport}. Cited by GOATA coaches.`);
        $('#bCredit').innerHTML = `Photo: ${esc(a.credit)}, <a href="${esc(a.page)}" target="_blank" rel="noopener">${esc(a.license)}</a>`;
        rows = readouts(a.lm, a.w, a.h); shownRows = 0;
        $('#bRows').innerHTML = rows.map(([k]) => `<div class="r"><span>${k}</span><b>--</b></div>`).join('');
      },
      onTick: (p, reveal, phase) => {
        chans[jb.i].querySelector('i').style.width = `${p * 100}%`;
        set('#bStatus', phase === 'acquire' ? 'Acquiring subject' : phase === 'scan' ? 'Scanning 33 points' : 'Locked on');
        const want = reveal < 0.7 ? 0 : Math.min(rows.length, Math.ceil(((reveal - 0.7) / 0.3) * rows.length + 0.01));
        while (shownRows < want) { const [, v, u] = rows[shownRows]; const b = $('#bRows').children[shownRows].querySelector('b'); countUp(b, v, 700, 0, u); shownRows++; }
      },
    });
    jb.go(0);
    chans.forEach(c => (c.onclick = () => jb.go(+c.dataset.i)));
    on(onFrame(t => jb.draw(t)));
  }

  const scan = $('#scan'), sp = () => progress(scan);
  let idx = -1;
  on(figure($('#scanCv'), { yaw: t => sp() * Math.PI * 2 + 0.6, highlight: () => PILLAR_PARTS[keys[Math.max(0, idx)]], cx: () => (innerWidth < 900 ? 0.5 : 0.68), readout: true }));
  const rail = [...$('#rail').children];
  on(onFrame(() => {
    const i = Math.min(keys.length - 1, Math.floor(sp() * keys.length));
    if (i === idx) return;
    idx = i; const pl = PILLARS[keys[i]];
    $('#pi').textContent = $('#pg').textContent = String(i + 1).padStart(2, '0');
    for (const [id, txt] of [['pn', pl.label], ['pc', pl.cue]]) { const el = $('#' + id); el.textContent = txt; el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap'); }
    rail.forEach((r, k) => { r.classList.toggle('on', k === i); r.classList.toggle('done', k < i); });
  }));
}

async function ranked(root) {
  const me = S.me, open = rankedOpen(), h = open ? 'h1' : 'h2';
  root.innerHTML = `<div class="page">
    ${open ? '' : `<div class="soon-hero"><span class="soon-tag">COMING SOON</span><h1 class="mega split">Ranked GOATA battles.</h1>
      <p class="lede">Two players, the same movement, one at a time. GOATA GPT judges whose form is more GOATA, and the winner takes ELO.</p>
      <div class="row"><a class="cta" href="#/rate"><span class="live" aria-hidden="true"></span>Get rated in 1 minute</a><a class="pill xl" href="#/arena">Play a friend, unranked</a></div></div>`}
    <${h} class="big split">${open ? 'How your rating moves.' : 'How it will work.'}</${h}>
    <p class="lede" style="margin-top:20px">Every ranked GOATA-off is rated with ELO, the system chess and esports use. Beat someone rated above you and you climb fast. Lose to someone below you and it stings.</p>
    <div class="calc">
      <div>
        <h3 class="mid">Try a matchup</h3>
        <label for="ra">Your rating <b id="raV"></b></label><input type="range" id="ra" min="600" max="2200" step="10" value="${me?.elo ?? 1000}">
        <label for="rb">Opponent rating <b id="rbV"></b></label><input type="range" id="rb" min="600" max="2200" step="10" value="1150">
        <label for="gp">Your matches played <b id="gpV"></b></label><input type="range" id="gp" min="0" max="30" step="1" value="${me?.games ?? 0}">
      </div>
      <div>
        <div class="dim" style="font-size:13px">Your expected win chance</div>
        <div class="odds" id="odds">50%</div>
        <div class="deltas"><div><b id="dW" class="amber">+20</b>if you win</div><div><b id="dD">0</b>if you draw</div><div><b id="dL">-20</b>if you lose</div></div>
      </div>
    </div>
    <div class="pgrid">
      <div class="pcell"><span class="num">1000</span><div><h3 style="font-size:18px;margin-bottom:8px">Everyone starts here</h3><div class="dim" style="font-size:13px">New players start at 1000, the Walker rank.</div></div></div>
      <div class="pcell"><span class="num">K 40</span><div><h3 style="font-size:18px;margin-bottom:8px">Your first 10 matches move fast</h3><div class="dim" style="font-size:13px">K is the maximum swing per match. It drops to 24 after ten matches so ratings settle.</div></div></div>
      <div class="pcell"><span class="num">±1</span><div><h3 style="font-size:18px;margin-bottom:8px">Within one point is a draw</h3><div class="dim" style="font-size:13px">Final scores closer than 1 point split the result. Leaving mid-walk counts as a loss.</div></div></div>
    </div>
    <h2 class="mid" style="margin-top:72px">The formula</h2>
    <div class="formula">expected = 1 / (1 + 10^((opponent − you) / 400))<br>new rating = rating + K × (result − expected)</div>
    <p class="dim" style="font-size:13px;margin-top:12px">Result is 1 for a win, 0.5 for a draw and 0 for a loss. Your form score itself never changes your rating directly; only who won.</p>
    <h2 class="mid" style="margin-top:72px">Ranks</h2>
    <div class="glass" style="margin-top:20px">${[...RANKS].reverse().map(r => `<div class="lrow"${me && rankFor(me.elo).name === r.name ? ' style="background:rgba(255,178,30,.07)"' : ''}><span class="led" style="color:var(--steel)">${Number.isFinite(r.min) ? r.min : 0}+</span>${rankBadge({ ...r, color: r.color })}<span></span><span class="dim" style="font-size:12px">${me && rankFor(me.elo).name === r.name ? 'You are here' : ''}</span></div>`).join('')}</div>
    ${open ? '<div style="margin-top:56px"><a class="cta" href="#/arena"><span class="live" aria-hidden="true"></span>Play ranked</a></div>' : ''}</div>`;
  const upd = () => {
    const ra = +$('#ra').value, rb = +$('#rb').value, g = +$('#gp').value;
    $('#raV').textContent = ra; $('#rbV').textContent = rb; $('#gpV').textContent = g;
    $('#odds').textContent = `${Math.round(100 / (1 + 10 ** ((rb - ra) / 400)))}%`;
    const d = s => eloUpdate(ra, rb, s, g, 99)[0] - ra, f = v => (v > 0 ? `+${v}` : `${v}`);
    $('#dW').textContent = f(d(1)); $('#dD').textContent = f(d(0.5)); $('#dL').textContent = f(d(0));
  };
  ['#ra', '#rb', '#gp'].forEach(s => ($(s).oninput = upd)); upd();
}

function gate(root, { upgrade = false, save = false } = {}) { // save: from a finished rating, with a way back
  upgrade ||= save;
  const emailOn = S.config?.email !== false;
  root.innerHTML = `<div class="page gate"><div>
    <div class="pix c">${save ? 'YOUR GOATA RATING' : upgrade ? 'KEEP YOUR RATING' : 'PLAYER ID'}</div><h1 class="big split" style="margin-top:16px">${save ? 'Save your<br><em class="glow">rating.</em>' : upgrade ? 'Make your<br><em class="glow">account.</em>' : 'Step into<br><em class="glow">the arena.</em>'}</h1>
    <form id="gateForm" novalidate>
      <div id="step1">
        <label class="dim" for="em">Sign in or sign up with email. We’ll send you a 6-digit code, no password.</label>
        <input id="em" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" aria-label="Email" style="margin-top:10px">
        <button class="pill neon xl" type="submit" id="emGo" style="justify-content:center;margin-top:12px;width:100%">Email me a code</button>
      </div>
      <div id="step2" hidden>
        <label class="dim" for="code">Enter the code we sent to <b id="emShow"></b>. Check spam if it’s not there.</label>
        <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" aria-label="Code" class="code-in" style="margin-top:10px">
        <div id="handleWrap" hidden style="margin-top:12px"><label class="dim" for="h">New here. Pick your handle (3–20 letters, numbers, _ . -)</label>
          <input id="h" maxlength="20" autocomplete="off" placeholder="tripod_tom" aria-label="Handle" style="margin-top:8px"></div>
        <button class="pill neon xl" type="submit" id="codeGo" style="justify-content:center;margin-top:12px;width:100%">Continue</button>
        <button class="linkish" type="button" id="back">Use a different email</button>
      </div>
      <div class="err" id="gateErr"></div>
      ${save ? '<button class="linkish" type="button" id="gateBack">Back to my rating</button>' : ''}
      ${upgrade ? '' : `<div class="or"><span>or</span></div>
      <button class="pill xl" type="button" id="guest" style="justify-content:center;width:100%">Play as guest</button>
      <p class="dim" style="font-size:13px;margin:0">Guests can play right away, but nothing is saved: no rating, no ladder spot.</p>
      <details class="dim"><summary class="pix" style="cursor:pointer">have an account key?</summary><div style="display:flex;gap:8px;margin-top:10px"><input id="k" placeholder="paste key" aria-label="Account key"><button type="button" class="pill" id="useKey">Go</button></div></details>`}
    </form></div></div>`;
  enhance(root);
  if (!emailOn) { $('#step1').innerHTML = '<p class="dim">Email sign-in opens soon. Play as a guest for now.</p>'; }
  return new Promise(resolve => {
    const err = t => ($('#gateErr').textContent = t || '');
    let email = '', step = 1;
    if (save) $('#gateBack').onclick = () => resolve();
    const busy = (b, on) => { b.disabled = on; };
    $('#gateForm').onsubmit = async e => {
      e.preventDefault(); err();
      if (step === 1) {
        email = $('#em').value.trim();
        if (!/^\S+@\S+\.\S+$/.test(email)) return err('Enter a valid email address.');
        busy($('#emGo'), true);
        try { await api('/api/auth/email/start', { method: 'POST', body: JSON.stringify({ email }) }); step = 2; $('#step1').hidden = true; $('#step2').hidden = false; $('#emShow').textContent = email; $('#code').focus(); }
        catch (x) { err(x.message); } finally { busy($('#emGo'), false); }
        return;
      }
      const code = $('#code').value.trim(), handle = $('#h').value.trim();
      if (!/^\d{6}$/.test(code)) return err('The code is 6 digits.');
      busy($('#codeGo'), true);
      try {
        const r = await api('/api/auth/email/verify', { method: 'POST', body: JSON.stringify({ email, code, handle: $('#handleWrap').hidden ? undefined : handle }) });
        if (r.needsHandle) { $('#handleWrap').hidden = false; $('#h').focus(); $('#codeGo').textContent = 'Create account'; return; }
        signIn(r.token, r.user); resolve();
      } catch (x) { err(x.message); } finally { busy($('#codeGo'), false); }
    };
    $('#back').onclick = () => { step = 1; $('#step2').hidden = true; $('#step1').hidden = false; $('#handleWrap').hidden = true; $('#codeGo').textContent = 'Continue'; err(); };
    if (!upgrade) {
      $('#guest').onclick = async () => { err(); $('#guest').disabled = true; try { const r = await api('/api/guest', { method: 'POST', body: '{}' }); signIn(r.token, r.user); resolve(); } catch (x) { err(x.message); $('#guest').disabled = false; } };
      $('#useKey').onclick = async () => {
        const prev = S.token; S.token = $('#k').value.trim();
        try { setMe((await api('/api/me')).user); localStorage.setItem('goata.token', S.token); resolve(); }
        catch { S.token = prev; err('Key not recognised'); }
      };
    }
  });
}
async function requireMe(root) { if (!S.me) await gate(root); root.innerHTML = ''; }

// Video only: GOATA GPT never asks for the microphone, and no sound is sent or played anywhere.
document.addEventListener('volumechange', e => { if (e.target instanceof HTMLVideoElement && !e.target.muted) e.target.muted = true; }, true);
const openCamera = () => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 1280 }, facingMode: 'user' }, audio: false });
const camError = e => `<div><div class="pix" style="color:var(--red)">CAMERA BLOCKED</div><p class="dim" style="margin:8px 0 0">Allow camera access, then reload. (${esc(e.name || e.message)})</p></div>`;
const phaseFor = (move, p) => { let cur = MOVES.walk.phases[0]; for (const x of (MOVES[move] || MOVES.walk).phases) if (p >= x[0]) cur = x; return [cur[1], cur[2]]; };
/** "This round" card: which movement both players do, and how. */
const moveCard = (move, top = 'THIS ROUND') => { const m = MOVES[move] || MOVES.walk; return `<div class="mv-card"><span class="pix c">${top}</span><strong>${esc(m.name)}</strong><span>${esc(m.how)}</span></div>`; };

async function guidedRecord(tracker, ov, bar, { countdownMs = 3000, recordMs = 16000, label = 'STEP BACK', move = 'walk', still = () => true }, judge) {
  judge?.watch();
  const until = performance.now() + countdownMs; // count down to the exact start the server gave us
  for (let left = countdownMs; left > 0 && still(); left = until - performance.now()) {
    ov.innerHTML = `<div class="cd"><div><b>${Math.ceil(left / 1000)}</b><small>${label}</small></div>${moveCard(move, 'HOW')}</div>`;
    await sleep(Math.min(1000, left % 1000 || 1000));
  }
  if (!still()) { judge?.stop(); return null; } // the match ended during the countdown
  tracker.hud.reset();
  judge?.start(move);
  const t0 = performance.now(); let lastPhase = '';
  const tick = setInterval(() => {
    if (!still()) { const r = tracker.rec; if (r) { tracker.rec = null; r.resolve({ frames: [], keyframes: [] }); } return; } // match ended: stop recording
    const p = Math.min(1, (performance.now() - t0) / recordMs), [big, small] = phaseFor(move, p);
    if (big !== lastPhase) { lastPhase = big; ov.innerHTML = `<div><b>${big}</b><small>${small.toUpperCase()}</small></div>`; }
    bar.style.width = `${p * 100}%`;
  }, 100);
  try { const data = await tracker.record(recordMs, 0); return still() ? data : null; }
  finally { clearInterval(tick); if (still()) { judge?.stop({ keep: true }); bar.style.width = '100%'; ov.innerHTML = ''; } else judge?.stop(); }
}
function frameChip(el, tracker) {
  const iv = setInterval(() => { const ok = tracker.visible >= 0.85; el.className = `chip ${ok ? 'good' : 'bad'}`; el.textContent = ok ? '● LEGS LOCKED' : '○ SHOW HIPS TO FEET'; }, 300);
  on(() => clearInterval(iv));
}

function playerCard(p, { win, you, showElo = true } = {}) {
  const d = (p.eloAfter ?? 0) - (p.eloBefore ?? 0);
  return `<article class="glass pcard ${win ? 'win' : ''}" data-reveal>${win ? '<span class="crown">MORE TEXTBOOK</span>' : ''}
    <div class="pix ${you ? 'c' : ''}">${esc(p.handle || 'you')}${you ? ' · YOU' : ''}</div>
    <div class="scorebig" data-count="${p.final}">0</div>
    <div class="pix v">${esc(p.tier || 'NO READ')}${showElo && !p.ghost && p.eloAfter != null && !(p.id === S.me?.id && S.me?.isGuest) ? ` · ${p.eloAfter} <span style="color:${d >= 0 ? 'var(--amber)' : 'var(--red)'}">${d >= 0 ? '+' : ''}${d}</span>` : ''}</div>
    <p style="margin:18px 0 8px;font-size:17px">${esc(p.verdict)}</p>
    ${(p.metrics || []).map(m => { const s = m.score; return `<div class="metric" title="${esc(m.cue)}"><div class="top2"><span>${esc(m.label)}</span><span>${s ?? '--'}</span></div>
      <div class="bar"><i class="${s == null || s < 50 ? 'low' : s < 75 ? 'mid' : ''}" data-w="${s ?? 0}"></i></div></div>`; }).join('')}
    ${p.fixes?.length ? `<div class="pix" style="margin-top:20px">FIX NEXT</div><ul class="clean">${p.fixes.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    ${p.cue ? `<div class="cue"><span class="pix c">CUE</span><div style="margin-top:4px">${esc(p.cue)}</div></div>` : ''}
    <div class="pix" style="margin-top:16px;opacity:.6">FORM ${p.formScore ?? '--'} · CONF ${Math.round((p.confidence || 0) * 100)}%</div></article>`;
}
function animateResults(el) {
  enhance(el);
  el.querySelectorAll('[data-count]').forEach(n => countUp(n, +n.dataset.count, 1600));
  setTimeout(() => el.querySelectorAll('[data-w]').forEach(b => (b.style.width = `${b.dataset.w}%`)), 300);
}
const judgeTag = () => '<div class="pix c">Judged by GOATA GPT</div>';

function reportBox(host, who, matchId, after) {
  if (!who?.id) { after?.(); return; } // opponent id arrives with the result; until then just hide their video
  host.querySelector('.report')?.remove();
  host.insertAdjacentHTML('afterbegin', `<div class="glass pcard report"><div class="pix c">REPORT ${esc(who.handle)}</div>
    <select id="repWhy"><option>Inappropriate video</option><option>Cheating or fake walk</option><option>Harassment</option><option>Other</option></select>
    <div style="display:flex;gap:10px;margin-top:12px"><button class="pill solid" id="repSend" type="button">Send report</button><button class="pill" id="repX" type="button">Cancel</button></div></div>`);
  const box = host.querySelector('.report');
  box.querySelector('#repX').onclick = () => box.remove();
  box.querySelector('#repSend').onclick = async () => {
    try { await api('/api/report', { method: 'POST', body: JSON.stringify({ userId: who.id, matchId, reason: box.querySelector('#repWhy').value }) }); box.innerHTML = '<div class="pix c">REPORT SENT · THANKS</div>'; after?.(); }
    catch (e) { box.insertAdjacentHTML('beforeend', `<p class="dim">${esc(e.message)}</p>`); }
  };
}

async function arena(root) {
  await requireMe(root);
  root.innerHTML = `<div class="page">
    <div class="arena-head"><div><div class="pix c">ARENA · ${!rankedOpen() ? 'FRIEND 1V1 · UNRATED' : S.me.isGuest ? 'GUEST · UNRATED' : 'RANKED'}</div><h1 class="big split" style="margin-top:12px">GOATA-off</h1></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="pill neon xl" id="find" disabled>Loading</button><button class="pill" id="chal" disabled>Challenge a friend</button><button class="pill" id="skip" hidden>Skip</button></div></div>
    ${rankedOpen() ? '' : '<p class="soon-line"><span class="soon-tag">SOON</span>Ranked GOATA battles. For now, play a friend.</p>'}
    <form class="code-row" id="codeForm"><label class="dim" for="codeIn">Friend sent you a code?</label><input id="codeIn" maxlength="6" autocomplete="off" placeholder="ABC123" pattern="[A-Za-z0-9]{6}" required><button class="pill sm" type="submit">Join 1v1</button></form>
    <div class="chal-box" id="chalBox" hidden></div>
    <div class="stage" id="stage">
      <div class="tile"><span class="label">YOU · ${esc(S.me.handle)}</span><video id="lv" class="mirror" autoplay muted playsinline></video><canvas id="lc"></canvas><div class="overlay" id="ov"></div><div class="empty" id="camMsg" hidden></div></div>
      <div class="vs">VS</div>
      <div class="tile opp"><span class="label" id="oppTag">OPPONENT</span><video id="rv" autoplay muted playsinline></video><div class="empty" id="oppEmpty"><div class="pix">WAITING</div></div>
        <div class="tile-tools" id="oppTools" hidden><button class="pill sm" id="hideOpp" type="button">Hide video</button><button class="pill sm" id="repOpp" type="button">Report</button></div></div>
    </div>
    <div class="bar" style="margin-top:18px"><i id="prog"></i></div>
    <div class="statusline"><span class="chip" id="msg">BOOTING CAMERA</span><span class="chip" id="fm"></span></div>
    <div class="results" id="results"></div></div>`;
  const msg = t => ($('#msg').textContent = t.toUpperCase());
  const btn = $('#find'), skip = $('#skip'), ov = $('#ov'), prog = $('#prog'), chal = $('#chal'), chalBox = $('#chalBox');
  const joinCode = (location.hash.match(/[?&]c=([A-Za-z0-9]{6})/) || [])[1];
  let opp = null; // { id?, handle, ghost }
  const open = rankedOpen();
  if (!open) { btn.hidden = true; chal.classList.add('neon', 'xl'); }
  let move = 'walk'; // this match's movement

  let stream;
  try { stream = await openCamera(); track('camera', { ok: 1 }); } catch (e) { track('camera', { ok: 0, err: e.name || 'error' }); $('#camMsg').hidden = false; $('#camMsg').innerHTML = camError(e); msg('no camera'); btn.textContent = 'No camera'; return; }
  on(() => stream.getTracks().forEach(t => t.stop()));
  $('#lv').srcObject = stream;
  const idleOff = idleScan($('#lc'));
  const tracker = new Tracker($('#lv'), $('#lc'));
  msg('loading body model'); await loadPose(); idleOff(); await tracker.start(); on(() => tracker.stop());
  frameChip($('#fm'), tracker);
  const judge = new LiveJudge($('#lv').parentElement, tracker);
  on(() => judge.stop());

  const ice = (await api('/api/ice').catch(() => null))?.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }];
  const socket = connect(S.token);
  on(() => socket.close());
  let pc = null, rtcChain = Promise.resolve(), matchId = null;
  let queuedAt = 0, vid = null; // metrics: when Find match was pressed; this match's video-link outcome
  const onMatch = (ev, fn) => socket.on(ev, d => { if (ev === 'match:found') matchId = d.matchId; if (d?.matchId === matchId) fn(d); });
  const closePc = () => { pc?.close(); pc = null; $('#rv').srcObject = null; $('#rv').pause(); $('#rv').removeAttribute('src'); $('#rv').muted = true; $('#rv').hidden = false; $('#oppEmpty').hidden = false; $('#oppEmpty').innerHTML = '<div class="pix">WAITING</div>'; $('#oppTag').textContent = 'OPPONENT'; $('#oppTools').hidden = true; };
  on(closePc);
  const idle = text => { ov.innerHTML = ''; btn.disabled = false; btn.textContent = 'Find match'; chal.disabled = false; skip.hidden = true; msg(text); };

  socket.on('connect', () => {
    idle('ready · camera low · 3–4 m back');
    if (joinCode) { track('play', { kind: 'join' }); btn.disabled = chal.disabled = true; msg('joining challenge'); socket.emit('challenge:join', { code: joinCode }); history.replaceState(null, '', '#/arena'); }
  });
  $('#codeForm').onsubmit = e => { e.preventDefault(); const code = $('#codeIn').value.trim().toUpperCase(); if (!/^[A-Z0-9]{6}$/.test(code)) return; track('play', { kind: 'join' }); btn.disabled = chal.disabled = true; $('#results').innerHTML = ''; msg('joining 1v1'); socket.emit('challenge:join', { code }); };
  chal.onclick = () => { track('play', { kind: 'friend' }); chal.disabled = btn.disabled = true; $('#results').innerHTML = ''; socket.emit('challenge:create'); };
  socket.on('challenge:created', ({ code }) => {
    const link = `${location.origin}/#/arena?c=${code}`;
    skip.hidden = true;
    chalBox.hidden = false;
    chalBox.innerHTML = `<div class="pix c">FRIEND 1V1 · UNRATED</div><div class="chal-code led amber">${esc(code)}</div><div class="chal-row"><code>${esc(link)}</code><button class="pill sm" id="copyChal" type="button">Copy</button><button class="pill sm" id="cancelChal" type="button">Cancel</button></div><p class="dim" style="font-size:13px;margin:8px 0 0">Send your friend the link, or have them type the code in their Arena. The match starts when they join. Keep this tab open.</p>`;
    $('#copyChal').onclick = async () => { await navigator.clipboard.writeText(link).catch(() => {}); $('#copyChal').textContent = 'Copied'; };
    $('#cancelChal').onclick = () => { socket.emit('challenge:cancel'); chalBox.hidden = true; idle('challenge cancelled'); };
    msg('waiting for your friend');
  });
  socket.on('challenge:invalid', ({ reason }) => idle(reason));
  $('#hideOpp').onclick = () => { const v = $('#rv'); v.hidden = !v.hidden; $('#hideOpp').textContent = v.hidden ? 'Show video' : 'Hide video'; };
  $('#repOpp').onclick = () => reportBox($('#results'), opp, matchId, () => { $('#rv').hidden = true; $('#hideOpp').textContent = 'Show video'; });
  socket.on('connect_error', e => { msg(e.message === 'unauthorized' ? 'session expired' : 'reconnecting'); if (e.message === 'unauthorized') { localStorage.removeItem('goata.token'); S.token = null; setMe(null); } });
  btn.onclick = () => { track('play', { kind: 'ranked' }); queuedAt = performance.now(); btn.disabled = true; chal.disabled = true; chalBox.hidden = true; btn.textContent = 'Searching'; $('#results').innerHTML = ''; prog.style.width = '0'; socket.emit('queue:join'); };
  socket.on('queue:waiting', ({ ghostInMs, ghosts }) => { msg(ghosts === false ? 'searching · no ghosts yet' : `searching${ghostInMs > 0 ? ` · ghost battle in ${Math.ceil(ghostInMs / 1000)}s if no one joins` : ''}`); skip.hidden = false; skip.onclick = () => { socket.emit('queue:leave'); idle('left queue'); }; });
  socket.on('queue:cancelled', ({ reason }) => idle(reason));

  onMatch('match:found', async ({ initiator, opponent, ghost, casual, move: mv }) => {
    chalBox.hidden = true; chal.disabled = true; judge.stop();
    opp = opponent; move = MOVES[mv] ? mv : 'walk';
    track('matched', { kind: ghost ? 'ghost' : casual ? 'friend' : 'ranked', move, waitMs: queuedAt ? Math.round(performance.now() - queuedAt) : '' }); queuedAt = 0;
    ov.innerHTML = moveCard(move);
    $('#oppTag').textContent = `${ghost ? 'GHOST · ' : ''}${opponent.handle}${opponent.guest ? ' · GUEST' : ` · ${opponent.elo}`}`;
    if (ghost) {
      const rv = $('#rv'); rv.muted = true; rv.src = opponent.videoUrl; rv.preload = 'auto'; rv.load();
      $('#oppEmpty').innerHTML = `<div><div class="pix c">GHOST BATTLE</div><div class="led amber" style="font-size:56px;margin-top:8px">${Math.round(opponent.scoreToBeat)}</div><p class="dim" style="margin:6px 0 0">${esc(MOVES[move].short)} · score to beat · ${esc(opponent.tier || '')}</p></div>`;
      msg(`ghost of ${opponent.handle} · ${MOVES[move].short}`); btn.textContent = 'In match'; skip.hidden = false;
      skip.onclick = () => { socket.emit('match:leave'); closePc(); idle('skipped'); };
      socket.emit('match:ready');
      return;
    }
    $('#oppEmpty').innerHTML = '<div class="pix c">LINKING VIDEO</div>';
    msg(`${casual ? 'challenge · unrated · ' : 'matched · '}${opponent.handle} · ${MOVES[move].short}`); btn.textContent = 'In match'; skip.hidden = false;
    skip.onclick = () => { socket.emit('match:leave'); closePc(); idle('skipped'); };
    pc = new RTCPeerConnection({ iceServers: ice });
    const thisPc = pc, v = (vid = { done: false });
    pc.onconnectionstatechange = () => {
      if (v.done || !['connected', 'failed'].includes(thisPc.connectionState)) return;
      v.done = true; track('video', { ok: thisPc.connectionState === 'connected' ? 1 : 0, why: thisPc.connectionState });
    };
    stream.getTracks().forEach(t => pc.addTrack(t, stream));
    pc.ontrack = e => { $('#rv').srcObject = e.streams[0]; $('#oppEmpty').hidden = true; $('#oppTools').hidden = false; };
    pc.onicecandidate = e => e.candidate && socket.emit('rtc', { ice: e.candidate });
    if (initiator) { await pc.setLocalDescription(await pc.createOffer()); socket.emit('rtc', { sdp: pc.localDescription }); }
    socket.emit('match:ready');
  });
  socket.on('rtc', m => (rtcChain = rtcChain.then(async () => {
    if (!pc) return;
    if (m.sdp) { await pc.setRemoteDescription(m.sdp); if (m.sdp.type === 'offer') { await pc.setLocalDescription(await pc.createAnswer()); socket.emit('rtc', { sdp: pc.localDescription }); } }
    else if (m.ice) await pc.addIceCandidate(m.ice).catch(() => {});
  }).catch(() => {})));

  // One at a time: the first walker goes, the other watches, then they swap.
  const stage = $('#stage');
  const setTurn = who => { stage.dataset.turn = who; if (who === 'opp') stage.querySelector('.tile.opp').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  on(() => delete stage.dataset.turn);
  onMatch('match:go', async ({ matchId: id, countdownMs, recordMs, oppStartsInMs, order, turnGapMs }) => {
    skip.hidden = true;
    const t0 = performance.now(), oppStart = t0 + oppStartsInMs, myStart = t0 + countdownMs;
    const still = () => matchId === id;
    const name = esc(opp?.handle || 'Opponent');
    const playGhost = () => { const rv = $('#rv'); if (!opp?.ghost || !rv.getAttribute('src')) return; rv.currentTime = 0; rv.play().catch(() => {}); $('#oppEmpty').hidden = true; };
    const watch = async (until, line) => { // show the opponent's walk with a timer on your tile
      setTurn('opp');
      while (still() && performance.now() < until) {
        ov.innerHTML = `<div><small>${line}</small><b class="watch-t">${Math.ceil((until - performance.now()) / 1000)}</b></div>`;
        await sleep(250);
      }
      ov.innerHTML = '';
    };
    const short = MOVES[move].short.toUpperCase();
    if (order === 2) { // they go first
      msg(`${opp?.handle || 'opponent'} goes first · watch`);
      ov.innerHTML = moveCard(move, `${name.toUpperCase()} GOES FIRST · THEN YOU`);
      setTimeout(() => still() && playGhost(), Math.max(0, oppStart - performance.now()));
      await sleep(Math.max(0, oppStart - performance.now()));
      if (!still()) return;
      await watch(oppStart + recordMs, `WATCHING ${name.toUpperCase()} · YOUR TURN AFTER`);
      if (!still()) return;
    }
    setTurn('me'); msg(`your turn · ${MOVES[move].short}`);
    if (opp?.ghost) $('#rv').pause(); // ghost has had its turn
    const data = await guidedRecord(tracker, ov, prog, { countdownMs: Math.max(0, myStart - performance.now()), recordMs, move, still, label: order === 2 ? `YOUR TURN · ${short} · GET IN POSITION` : `${short} · GET SET` }, judge);
    if (!still()) return;
    msg('uploading scan');
    socket.emit('match:submit', data, ack => still() && msg(ack?.ok ? (ack.preview.score != null ? `form ${ack.preview.score} · ${order === 1 ? 'their turn' : 'awaiting judge'}` : ack.preview.reason) : 'rejected'));
    if (order === 1) { // now they walk
      ov.innerHTML = `<div><small>NICE · ${name.toUpperCase()} IS UP NEXT</small></div>`;
      await sleep(Math.max(0, oppStart - performance.now()));
      if (!still()) return;
      await watch(oppStart + recordMs, `WATCHING ${name.toUpperCase()}`);
    }
    if (still()) { delete stage.dataset.turn; msg('GOATA GPT is judging'); }
  });
  onMatch('opponent:left', () => msg('opponent left · finish to win'));
  onMatch('match:judging', () => msg('GOATA GPT is judging'));
  onMatch('match:cancelled', ({ reason }) => { matchId = null; vid = null; delete stage.dataset.turn; ov.innerHTML = ''; closePc(); idle(reason); });
  onMatch('match:result', r => {
    matchId = null; setMe(r.me); delete stage.dataset.turn; ov.innerHTML = '';
    const meRow = r.players.find(p => p.id === r.you), won = r.winnerId === r.you;
    if (vid && !vid.done) track('video', { ok: 0, why: 'never' }); vid = null;
    track('finished', { kind: r.ghost ? 'ghost' : r.casual ? 'friend' : 'ranked', move: r.move, read: meRow?.formScore != null ? 1 : 0 });
    const head = r.void ? 'No contest' : !r.winnerId ? 'Dead heat' : won ? 'You win' : 'They win';
    const el = $('#results');
    el.innerHTML = `<div class="banner">${judgeTag(r.judge)}<div class="pix" style="margin-top:8px">${esc(moveName(r.move))}</div><h2 class="big split" style="margin-top:14px">${won ? `<em class="glow">${head}.</em>` : `${head}.`}</h2>${r.summary ? `<p class="dim" style="max-width:640px;margin:16px auto 0">${esc(r.summary)}</p>` : ''}</div>
      <div class="cards2">${[meRow, ...r.players.filter(p => p.id !== r.you)].map(p => playerCard(p, { win: p.id === r.winnerId, you: p.id === r.you })).join('')}</div>`;
    const them = r.players.find(p => p.id !== r.you);
    if (them && !them.ghost) { el.insertAdjacentHTML('beforeend', '<div style="text-align:center;margin-top:18px"><button class="pill sm" id="repRes" type="button">Report this player</button></div>'); $('#repRes').onclick = () => reportBox(el, { id: them.id, handle: them.handle }, r.matchId); }
    animateResults(el); el.scrollIntoView({ behavior: 'smooth' });
    closePc(); idle('run it back'); btn.textContent = 'Next match';
  });
}

const rate = makeRate({ api, on, track, openCamera, animateResults, gate, S });

// ---------- admin: ghost videos (pre-recorded walks people battle when nobody is online) ----------
async function admin(root) {
  await requireMe(root);
  if (!S.me.isAdmin) { root.innerHTML = '<div class="page"><div class="glass pcard err">This page is for the GOATA GPT admin.</div></div>'; return; }
  root.innerHTML = `<div class="page"><h1 class="big split">Admin</h1>
    <div id="stats" class="stat-grid"><div class="pix">LOADING STATS</div></div><div id="daily"></div><div id="reps"></div>
    <h2 class="big" style="font-size:40px;margin-top:56px">Visitors and play</h2>
    <p class="dim lede">Counted by this site itself, without cookies. Each device counts once per stat.</p>
    <div class="tabs" role="tablist" id="mDays">${[[1, 'Today'], [7, '7 days'], [30, '30 days']].map(([d, l]) => `<button class="pill sm" type="button" role="tab" data-days="${d}">${l}</button>`).join('')}</div>
    <div id="metrics"><div class="pix">LOADING</div></div>
    <h2 class="big" style="font-size:40px;margin-top:56px">Ghost videos</h2>
    <p class="dim lede">When nobody else is in the queue for 15 seconds, players battle one of these clips, doing the same movement. GOATA GPT scores each video once when you add it, and that score is what they have to beat.</p>
    <form class="glass pcard ghost-form" id="gForm">
      <label>Name players see<input id="gLabel" maxlength="24" value="${esc(S.me.handle)}" required></label>
      <label>Movement in this video<select id="gMove">${MOVE_IDS.map(id => `<option value="${id}">${esc(MOVES[id].name)}</option>`).join('')}</select></label>
      <label>Video (MP4, MOV or WebM, straight from your phone)<input id="gFile" type="file" accept="video/mp4,video/quicktime,video/webm" required></label>
      <p class="dim" style="font-size:13px;margin:0" id="gHow"></p>
      <button class="pill neon" type="submit" id="gGo">Add ghost</button><div class="bar"><i id="gProg"></i></div><div class="err" id="gMsg"></div>
    </form>
    <div class="ghost-list" id="gList"><div class="pix">LOADING</div></div>
    <h2 class="big" style="font-size:40px;margin-top:56px">Donated clips</h2>
    <p class="dim lede">From people who finished a rating and agreed to let players see their videos. Watch each one before you add it.</p>
    <div class="ghost-list" id="dList"><div class="pix">LOADING</div></div></div>`;
  const list = async () => {
    const { ghosts } = await api('/api/admin/ghosts');
    $('#gList').innerHTML = ghosts.length ? ghosts.map(g => `<div class="glass ghost-card"><video src="${esc(g.videoUrl)}" muted playsinline preload="metadata" controls controlslist="nodownload noplaybackrate" disablepictureinpicture></video>
      <div><b>${esc(g.label)}</b><div class="pix c">${esc(moveName(g.move))}</div><div class="led amber" style="font-size:40px">${Math.round(g.final)}</div><div class="pix">${esc(g.tier || '')} · RATED ${g.elo}</div>
      <button class="pill sm" data-del="${g.id}" type="button" style="margin-top:10px">Remove</button></div></div>`).join('') : '<p class="dim">No ghosts yet. Add your first clip above.</p>';
    $('#gList').querySelectorAll('[data-del]').forEach(b => (b.onclick = async () => { if (!confirm('Remove this ghost? Players will stop getting it.')) return; await api(`/api/admin/ghosts/${b.dataset.del}`, { method: 'DELETE' }); list(); }));
  };
  list().catch(e => ($('#gList').innerHTML = `<p class="err">${esc(e.message)}</p>`));
  const donated = async () => {
    const { clips } = await api('/api/admin/clips');
    $('#dList').innerHTML = clips.length ? clips.map(c => `<div class="glass ghost-card"><video src="${esc(c.videoUrl)}" muted playsinline preload="metadata" controls></video>
      <div><b>${esc(c.label)}</b><div class="pix c">${esc(moveName(c.move))}</div><div class="led amber" style="font-size:40px">${Math.round(c.final)}</div><div class="pix">${esc(c.tier || '')}</div>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="pill sm neon" data-add="${c.id}" type="button">Add as ghost</button><button class="pill sm" data-no="${c.id}" type="button">Delete</button></div><div class="err"></div></div></div>`).join('') : '<p class="dim">None waiting.</p>';
    $('#dList').querySelectorAll('[data-add],[data-no]').forEach(b => (b.onclick = async () => {
      const add = b.dataset.add; b.disabled = true;
      try { await api(`/api/admin/clips/${add || b.dataset.no}`, add ? { method: 'POST', body: '{}' } : { method: 'DELETE' }); donated(); if (add) list(); }
      catch (e) { b.disabled = false; b.closest('.ghost-card').querySelector('.err').textContent = e.message; }
    }));
  };
  donated().catch(e => ($('#dList').innerHTML = `<p class="err">${esc(e.message)}</p>`));
  const how = () => { const m = MOVES[$('#gMove').value]; $('#gHow').textContent = `${m.how} ${m.setup} Film about ${m.recordMs / 1000} seconds, head to feet in frame, phone at hip height.`; };
  $('#gMove').onchange = how; how();
  let days = 7;
  const loadMetrics = () => adminMetrics(days).catch(e => ($('#metrics').innerHTML = `<p class="err">${esc(e.message)}</p>`));
  const tabs = () => $('#mDays').querySelectorAll('[data-days]').forEach(b => { b.classList.toggle('neon', +b.dataset.days === days); b.setAttribute('aria-selected', +b.dataset.days === days); });
  $('#mDays').querySelectorAll('[data-days]').forEach(b => (b.onclick = () => { days = +b.dataset.days; tabs(); loadMetrics(); }));
  tabs();
  const loadStats = () => { adminStats().catch(e => ($('#stats').innerHTML = `<p class="err">${esc(e.message)}</p>`)); loadMetrics(); };
  loadStats(); const st = setInterval(loadStats, 30000); on(() => clearInterval(st));
  $('#gForm').onsubmit = async e => {
    e.preventDefault();
    const file = $('#gFile').files[0], out = $('#gMsg'), go = $('#gGo'), bar = $('#gProg');
    if (!file) return;
    if (file.size > 400 * 1024 * 1024) { out.textContent = 'That video is over 400 MB. Trim it to the movement.'; return; }
    go.disabled = true; out.textContent = '';
    try {
      go.textContent = 'Reading your movement';
      const { frames } = await trackFile(file, { fps: 15, maxS: MOVES[$('#gMove').value].recordMs / 1000 + 4, keyframes: 0, onProgress: p => (bar.style.width = `${Math.round(p * 50)}%`) });
      go.textContent = 'Shrinking video';
      const small = await shrinkVideo(file, { onProgress: p => (bar.style.width = `${50 + Math.round(p * 30)}%`) });
      if (small.size > 50 * 1024 * 1024) throw new Error('This browser could not shrink the video and it is over 50 MB. Try Chrome, or trim it.');
      go.textContent = 'Uploading video';
      const type = small.type || (small.name.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4');
      const up = await api('/api/admin/ghosts/upload', { method: 'POST', body: JSON.stringify({ type }) });
      // the file name is unique, so browsers and the CDN can keep it for a year
      const put = await fetch(up.signedUrl, { method: 'PUT', headers: { 'content-type': type, 'cache-control': 'max-age=31536000' }, body: small });
      if (!put.ok) throw new Error(`Upload failed (${put.status}).`);
      bar.style.width = '90%'; go.textContent = 'Scoring';
      const { ghost } = await api('/api/admin/ghosts', { method: 'POST', body: JSON.stringify({ path: up.path, label: $('#gLabel').value, move: $('#gMove').value, frames }) });
      bar.style.width = '100%';
      out.innerHTML = `<span style="color:var(--amber)">Added. Score to beat: ${Math.round(ghost.final)} (${esc(ghost.tier)}).</span>`;
      $('#gFile').value = ''; list();
    } catch (err) { out.textContent = err.message; }
    finally { go.disabled = false; go.textContent = 'Add ghost'; setTimeout(() => (bar.style.width = '0'), 1500); }
  };
}

const CAM_ERR = { NotAllowedError: 'Said no, or the browser blocked it', NotFoundError: 'No camera on the device', NotReadableError: 'Camera busy in another app',
  OverconstrainedError: 'Camera could not do the size asked for', SecurityError: 'Blocked by the browser (often an in-app browser)', AbortError: 'Camera stopped while starting' };
const READ_FAIL = { no_move: 'movement not seen', no_walk: 'no walk seen', feet: 'feet out of frame', body: 'body not visible', no_body: 'not on camera', bad_move: 'wrong movement', none: 'nothing sent' };
async function adminMetrics(days) {
  const m = await api(`/api/admin/metrics?days=${days}`);
  if (!$('#metrics') || days !== m.days) return;
  const f = m.funnel, pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
  const box = (title, body) => `<div class="glass daily"><div class="pix">${title}</div>${body}</div>`;
  const bars = (rows, top = Math.max(1, ...rows.map(r => r[1]))) => `<div class="daily-rows">${rows.map(([label, n, note = '']) =>
    `<div class="mrow"><span>${label}</span><div class="bar"><i style="width:${(n / top) * 100}%"></i></div><b>${n}</b><span class="dim">${note}</span></div>`).join('')}</div>`;
  const funnel = [['Visited', f.visitors], ['Allowed the camera', f.cameraOk, pct(f.cameraOk, f.visitors)], ['Pressed play', f.pressedPlay, pct(f.pressedPlay, f.visitors)],
    ['Got a match', f.matched, pct(f.matched, f.visitors)], ['Finished a match or rating', f.finished, pct(f.finished, f.visitors)]];
  const dev = m.devices || {}, devTotal = Object.values(dev).reduce((a, b) => a + b, 0);
  const cams = Object.entries(m.cameraFails || {}).sort((a, b) => b[1] - a[1]);
  const vTotal = m.video.ok + m.video.failed;
  const waits = m.waits || {};
  const moves = MOVE_IDS.map(id => [id, m.moves?.[id] || { turns: 0, read: 0, avg: null, fails: {} }]);
  const cancels = Object.entries(m.cancels || {}).sort((a, b) => b[1] - a[1]);
  const none = t => `<p class="dim" style="margin:12px 0 0">${t}</p>`;
  const rt = m.rating || {}, st = k => rt.steps?.[k] || { people: 0, times: 0, byMove: {} }, by = (k, id) => st(k).byMove?.[id] || 0, rs = rt.started || 0;
  const rFunnel = [['Started a rating', rs], ...MOVE_IDS.map((id, i) => [`Scored ${i + 1}. ${esc(MOVES[id].short)}`, by('scored', id), pct(by('scored', id), rs)]),
    [`Finished all ${MOVE_IDS.length}`, rt.finished || 0, pct(rt.finished || 0, rs)], ['Shared the image', st('share').people, pct(st('share').people, rs)],
    ['Pressed Save my rating', st('save_click').people, pct(st('save_click').people, rs)], ['Saved to an account', st('saved').people, pct(st('saved').people, rs)],
    ['Sent clips for ghosts', st('donate').people, pct(st('donate').people, rs)]];
  const qs = st('quick').people, qFunnel = [['Started a quick rating', qs], ...[['quick_done', 'Got their walk score'], ['quick_share', 'Shared it'], ['quick_more', 'Went on to the other movements']].map(([k, l]) => [l, st(k).people, pct(st(k).people, qs)])];
  const exitHow = Object.entries(rt.exitHow || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${esc(k)} ${n}`).join(' · ');
  const rTable = `<div class="mv-table"><div class="mv-tr head"><span>Movement</span><span>In frame</span><span>Scored</span><span>Avg</span><span>Not read · no legs · took 0 · stopped here</span></div>${MOVE_IDS.map(id =>
    `<div class="mv-tr"><span>${esc(MOVES[id].short)}</span><span>${by('framed', id)}</span><span>${by('scored', id)}</span><span>${rt.avg?.[id] ?? '–'}</span><span class="dim">${by('unread', id)} · ${by('blocked', id)} · ${by('skip', id)} · ${by('exit', id)}</span></div>`).join('')}</div>`;
  $('#metrics').innerHTML = `${box('QUICK RATING · JUST THE WALK (people, not tries)', bars(qFunnel))}${box('GOATA RATING · HOW FAR PEOPLE GET (people, not tries, quick ratings included)', bars(rFunnel) + rTable + none(rs ? `Why they stopped: ${exitHow || 'nobody stopped early'}. ${st('redo').times} redo${st('redo').times === 1 ? '' : 's'}, ${st('restart').times} start over.` : 'No ratings started yet.'))}
  <div class="metrics-grid">
    ${box('FROM VISIT TO MATCH', bars(funnel) + none(`${f.signups} new account${f.signups === 1 ? '' : 's'} (${m.signupsFromGuests} played as a guest first) · ${m.returning} returning visitor${m.returning === 1 ? '' : 's'}`))}
    ${box('WHERE VISITORS COME FROM', m.sources.length ? bars(m.sources.map(x => [esc(x.source), x.visitors])) : none('No visits yet.'))}
    ${box('DEVICES', devTotal ? bars(Object.entries(dev).map(([k, n]) => [esc(k), n, pct(n, devTotal)])) : none('No visits yet.'))}
    ${box('CAMERA PROBLEMS', cams.length ? bars(cams.map(([k, n]) => [esc(CAM_ERR[k] || k), n])) : none('None.'))}
    ${box('VIDEO LINK BETWEEN PLAYERS', vTotal ? bars([['Connected', m.video.ok, pct(m.video.ok, vTotal)], ['Failed', m.video.failed, pct(m.video.failed, vTotal)]]) + (m.video.failed / vTotal > 0.15 ? none('Over 15% failing usually means players need a relay (TURN) server.') : '') : none('No live matches yet.'))}
    ${box('WAIT FOR A MATCH', Object.keys(waits).length ? bars(Object.entries(waits).map(([k, w]) => [esc(k), w.n, `median ${w.medianS}s`])) : none('No matches from the queue yet.'))}
    ${box('CANCELLED MATCHES', cancels.length ? bars(cancels.map(([k, n]) => [esc(k), n])) : none('None.'))}
  </div>
  ${box('MOVEMENTS · TURNS PLAYED, HOW OFTEN GOATA GPT COULD READ THEM, AVERAGE SCORE', `<div class="mv-table"><div class="mv-tr head"><span>Movement</span><span>Turns</span><span>Read</span><span>Avg</span><span>Why not read</span></div>${moves.map(([id, x]) =>
    `<div class="mv-tr"><span>${esc(MOVES[id].short)}</span><span>${x.turns}</span><span>${pct(x.read, x.turns)}</span><span>${x.avg ?? '–'}</span><span class="dim">${Object.entries(x.fails).map(([c, n]) => `${esc(READ_FAIL[c] || c)} ${n}`).join(' · ') || '–'}</span></div>`).join('')}</div>`)}`;
}

async function adminStats() {
  const s = await api('/api/admin/stats');
  if (!$('#stats')) return;
  const tile = (n, label, note = '') => `<div class="glass stat"><div class="led amber">${n}</div><div class="pix">${label}</div>${note ? `<div class="dim" style="font-size:13px">${note}</div>` : ''}</div>`;
  const k = s.battlesByKind || {};
  $('#stats').innerHTML = [
    tile(s.online, 'ONLINE NOW', 'active in the last 90 s, guests included'), tile(s.liveGames, 'LIVE GAMES'), tile(s.inQueue, 'IN QUEUE'),
    tile(s.battles, 'TOTAL BATTLES', `ranked ${k.ranked || 0} · ghost ${k.ghost || 0} · friend ${k.friend || 0} · with guests ${s.battlesWithGuests}`),
    tile(s.accounts, 'ACCOUNTS', `+${s.accountsToday} today`), tile(s.guests, 'GUEST SESSIONS'),
    tile(s.activeToday, 'PLAYED TODAY'), tile(s.active7d, 'ACTIVE 7 DAYS'), tile(s.battlesToday, 'BATTLES TODAY'),
  ].join('');
  const max = Math.max(1, ...s.daily.map(d => d.battles));
  $('#daily').innerHTML = `<div class="glass daily"><div class="pix">LAST 14 DAYS · BATTLES (bars) · NEW ACCOUNTS / GUESTS</div><div class="daily-rows">${s.daily.map(d =>
    `<div class="drow"><span class="pix">${d.day.slice(5)}</span><div class="bar"><i style="width:${(d.battles / max) * 100}%"></i></div><span>${d.battles}</span><span class="dim">+${d.accounts} / +${d.guests}</span></div>`).join('')}</div></div>`;
  $('#reps').innerHTML = `<div class="glass daily"><div class="pix">REPORTS · ${s.reports7d} IN 7 DAYS</div>${s.recentReports.length ? s.recentReports.map(r =>
    `<div class="lrow"><span class="pix">${new Date(r.created).toLocaleDateString()}</span><b>${esc(r.reported)}</b><span class="dim">${esc(r.reason || '')}</span><span class="pix">by ${esc(r.reporter)}</span></div>`).join('') : '<p class="dim">No reports.</p>'}</div>`;
}

const LADDER_TABS = [['rate', 'GOATA rating'], ['elo', 'Ranked ELO'], ['log', 'Log book'], ['move', 'By movement']];
async function ladder(root) {
  const { users, logbook = [], moves = {}, ratings = [] } = await api('/api/leaderboard');
  let tab = RANKED_OPEN ? 'elo' : 'rate', mv = MOVE_IDS[0];
  root.innerHTML = `<div class="page"><div class="pix c">SEASON 0</div><h1 class="big split" style="margin-top:12px">Ladder</h1>
    <div class="tabs" role="tablist">${LADDER_TABS.map(([k, l]) => `<button class="pill sm" role="tab" data-tab="${k}" type="button">${l}</button>`).join('')}</div>
    <div class="chips mv-chips" id="mvChips" hidden>${MOVE_IDS.map(id => `<button class="chip" data-mv="${id}" type="button">${esc(MOVES[id].short)}</button>`).join('')}</div>
    <p class="dim" id="boardNote" style="margin:16px 0 0"></p><div id="board" role="tabpanel" aria-live="polite"></div></div>`;
  const board = (rows, big, small, empty, go = '#/arena') => {
    const pod = (u, n) => u ? `<a class="glass pod p${n}" href="#/player/${u.id}"><div class="n">${n}</div><div class="mid" style="margin:12px 0 8px;font-size:22px">${esc(u.handle)}</div>${small(u)}<div class="pix c" style="margin-top:10px">${big(u)}</div></a>` : '<div></div>';
    return rows.length ? `<div class="podium">${pod(rows[1], 2)}${pod(rows[0], 1)}${pod(rows[2], 3)}</div>
    <div class="glass" style="overflow:hidden">${rows.slice(3).map((u, i) => `<a class="lrow ${u.id === S.me?.id ? 'you' : ''}" href="#/player/${u.id}"><span class="pix">${i + 4}</span><b>${esc(u.handle)}</b>${small(u)}<span class="pix c">${big(u)}</span></a>`).join('')}</div>`
    : `<div class="glass pcard" style="text-align:center;margin-top:28px"><div class="led amber" style="font-size:clamp(28px,4vw,44px)">${empty}<span class="cursor"></span></div><p class="dim" style="margin:10px 0 0">The first one takes the top spot.</p><a class="pill neon" style="margin-top:20px" href="${go}">Be first</a></div>`;
  };
  const show = () => {
    root.querySelectorAll('[data-tab]').forEach(b => { b.classList.toggle('neon', b.dataset.tab === tab); b.setAttribute('aria-selected', b.dataset.tab === tab); });
    root.querySelectorAll('[data-mv]').forEach(b => { b.classList.toggle('on', b.dataset.mv === mv); b.setAttribute('aria-pressed', b.dataset.mv === mv); });
    $('#board').dataset.tab = tab;
    $('#mvChips').hidden = tab !== 'move';
    const n = MOVE_IDS.length;
    $('#boardNote').textContent = tab === 'rate' ? `Each account’s best GOATA rating: all ${n} movements, averaged out of 100.` : tab === 'elo' ? 'Rated GOATA-offs between accounts. Win to climb.'
      : tab === 'log' ? `Your best score in each of the ${n} movements, added up. Out of ${n * 100}.` : `The best ${MOVES[mv].name.toLowerCase().replace(/goata/, 'GOATA')} scores from any GOATA-off.`;
    $('#board').innerHTML = tab === 'rate' ? board(ratings, u => Math.round(u.total), u => `<span class="pix">${esc(formTier(u.total))}</span>`, 'No ratings yet', '#/rate')
      : tab === 'elo' ? board(users, u => u.elo, u => rankBadge(u.rank), 'No matches yet')
      : tab === 'log' ? board(logbook, u => `${Math.round(u.total)} / ${n * 100}`, u => `<span class="pix">${u.moves} OF ${n} MOVES</span>`, 'No log books yet')
      : board(moves[mv] || [], u => Math.round(u.best), u => `<span class="pix">${new Date(u.at).toLocaleDateString()}</span>`, `No ${MOVES[mv].short.toLowerCase()} yet`);
    enhance($('#board'));
  };
  root.querySelectorAll('[data-tab]').forEach(b => (b.onclick = () => { tab = b.dataset.tab; show(); }));
  root.querySelectorAll('[data-mv]').forEach(b => (b.onclick = () => { mv = b.dataset.mv; show(); }));
  show();
}

/** One account's best score in every movement. */
/** Best GOATA rating with its movements; your own page also lists earlier ones, so you can see progress. */
function ratingBlock(list = [], own = false) {
  const b = list[0];
  if (!b) return own ? '<div class="glass keep" style="margin-top:32px"><div><h2 class="mid">No GOATA rating yet.</h2><p class="dim">Do all the movements once and it shows up here.</p></div><a class="pill neon" href="#/rate">Get my rating</a></div>' : '';
  const runs = [...list].sort((x, y) => new Date(y.created) - new Date(x.created));
  return `<div class="lb-head"><h2 class="mid">GOATA rating</h2><span class="pix c">${Math.round(b.total)} · ${esc(formTier(b.total))}</span></div>
    <div class="lb-grid">${MOVE_IDS.map(id => `<div class="glass lb-cell"><div class="pix">${esc(MOVES[id].short)}</div><div class="led lb-v">${Math.round(b.moves[id]?.final ?? 0)}</div></div>`).join('')}</div>
    ${own ? `<div class="chips" style="margin-top:14px">${runs.slice(0, 8).map(r => `<span class="chip">${new Date(r.created).toLocaleDateString()} · ${Math.round(r.total)}</span>`).join('')}<a class="chip on" href="#/rate">${runs.length > 1 ? 'Go again' : 'Beat it'}</a></div>` : ''}`;
}
function logbookGrid(lb) {
  const n = MOVE_IDS.length, logged = MOVE_IDS.filter(id => lb?.[id]), total = logged.reduce((a, id) => a + lb[id].best, 0);
  return `<div class="lb-head"><h2 class="mid">Log book</h2><span class="pix c">${Math.round(total)} / ${n * 100} · ${logged.length} OF ${n} MOVES</span></div>
    <div class="lb-grid">${MOVE_IDS.map(id => { const e = lb?.[id]; return `<div class="glass lb-cell${e ? '' : ' empty'}"><div class="pix">${esc(MOVES[id].short)}</div>
      <div class="led lb-v">${e ? Math.round(e.best) : '--'}</div><div class="dim lb-d">${e ? new Date(e.at).toLocaleDateString() : 'Not logged yet'}</div></div>`; }).join('')}</div>`;
}

async function playerPage(root) {
  const id = location.hash.split(/[/?]/)[2] || '';
  const { user: u, logbook, ratings } = await api(`/api/player/${encodeURIComponent(id)}`);
  root.innerHTML = `<div class="page"><div class="pix c">PLAYER</div><h1 class="big split" style="margin-top:12px">${esc(u.handle)}</h1>
    <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:18px">${rankBadge(u.rank)}<span class="pix c">${u.elo} ELO</span><span class="pix">${u.wins}-${u.losses}-${u.draws}</span></div>
    ${ratingBlock(ratings)}${logbookGrid(logbook)}<div style="margin-top:32px"><a class="pill" href="#/ladder">Back to the ladder</a></div></div>`;
}

async function guide(root) {
  root.innerHTML = `<div class="page">
    <h1 class="big split">What GOATA GPT watches.</h1>
    <p class="lede" style="margin-top:20px">Every GOATA-off is one of ${MOVE_IDS.length} movements, picked at random. You and your opponent do the same one, one at a time. Your GOATA rating is the average of all ${MOVE_IDS.length}.</p>
    <div class="pgrid">${MOVE_IDS.map(id => { const m = MOVES[id]; return `<div class="pcell"><span class="num">${m.recordMs / 1000}s</span>
      <div><h3 style="font-size:20px;margin-bottom:8px">${esc(m.name)}</h3><div style="font-size:15px">${esc(m.how)}</div>
      <div class="dim" style="font-size:13px;margin-top:8px">Judged on ${Object.values(m.rules).sort((a, b) => b.weight - a.weight).slice(0, 4).map(r => esc(r.label.toLowerCase())).join(', ')}, and more.</div></div></div>`; }).join('')}</div>
    <h2 class="mid" style="margin-top:80px">The GOATA walk, rule by rule</h2>
    <p class="dim" style="margin-top:12px;max-width:62ch">Ranked by how much each counts, based on what GOATA raters mark most. The same laws (feet straight, ankle bone high, knees out) carry most of the score in every movement.</p>
    <div class="pgrid">${Object.values(PILLARS).map((p, i) => `<div class="pcell"><div><span class="num">${p.weight}%</span>${p.law !== p.label ? `<div class="law">${esc(p.law)}</div>` : ''}</div>
      <div><h3 style="font-size:20px;margin-bottom:8px">${esc(p.label)}</h3><div class="dim" style="font-size:14px">${esc(p.cue)}</div></div></div>`).join('')}</div>
    <h2 class="mid" style="margin-top:80px">What costs you points</h2>
    <div class="chips">${WOATA.map(w => `<span class="chip bad">${esc(w)}</span>`).join('')}</div>
    <h2 class="mid" style="margin-top:80px">Athletes GOATA coaches point to</h2>
    <div class="chips">${GOATS.map(([n, s]) => `<span class="chip">${esc(n)} <span class="dim">${esc(s)}</span></span>`).join('')}</div>
    <div class="pgrid" style="margin-top:80px">
      <div class="pcell"><span class="num">3–4 m</span><div><h3 style="font-size:18px;margin-bottom:8px">Set up your camera</h3><div class="dim" style="font-size:14px">Low, around knee or hip height. Hips to feet must be in the picture; head to feet is best, since unseen upper-body rules score 50. Face the camera for every movement except the walk.</div></div></div>
      <div class="pcell"><span class="num">68%</span><div><h3 style="font-size:18px;margin-bottom:8px">How you're scored</h3><div class="dim" style="font-size:14px">Ankle bone, foot direction, knee and heel make up 68% of the score. It's scaled down if you weren't clearly in frame.</div></div></div>
      <div class="pcell"><span class="num" style="color:var(--amber)">!</span><div><h3 style="font-size:18px;margin-bottom:8px">A game, not medical advice</h3><div class="dim" style="font-size:14px">GOATA's injury claims aren't backed by peer-reviewed research yet.</div></div></div>
    </div></div>`;
}

async function profile(root) {
  await requireMe(root);
  const { user: u, matches, logbook, ratings } = await api('/api/me');
  setMe(u);
  if (u.isGuest) return guestProfile(root, u);
  const r = u.rank, span = r.next ? Math.min(100, ((u.elo - r.min) / (r.next.at - r.min)) * 100) : 100;
  root.innerHTML = `<div class="page"><div class="pix c">PLAYER</div><h1 class="big split" style="margin-top:12px">${esc(u.handle)}</h1>
    <div class="pgrid">
      <div class="glass pcell" data-reveal>${rankBadge(r)}<div><div class="scorebig" data-count="${u.elo}">0</div><div class="bar" style="margin-top:12px"><i data-w="${span}"></i></div>
        <div class="pix" style="margin-top:8px">${r.next ? `${r.next.at - u.elo} TO ${esc(r.next.name)}` : 'TOP RANK'}</div></div></div>
      <div class="glass pcell" data-reveal style="--i:1"><span class="pix">RECORD</span><div class="scorebig" style="font-size:64px">${u.wins}-${u.losses}-${u.draws}</div></div>
      <div class="glass pcell" data-reveal style="--i:2"><span class="pix">BEST SCORE</span><div class="scorebig" data-count="${Math.round(u.bestScore)}">0</div></div>
    </div>
    ${ratingBlock(ratings, true)}
    ${logbookGrid(logbook)}
    <h2 class="mid" style="margin-top:48px">Recent GOATA-offs</h2>
    <div class="glass" style="margin-top:16px;overflow:hidden">${matches.length ? matches.map((m, i) => {
      const isA = m.a === u.id, d = isA ? m.a_delta : m.b_delta, res = !m.winner ? 'DRAW' : m.winner === u.id ? 'WIN' : 'LOSS';
      return `<div class="lrow" data-reveal style="--i:${i}"><span class="pix ${res === 'WIN' ? 'm' : ''}">${res}</span><b>vs ${esc(isA ? m.b_handle : m.a_handle)}${m.judge === 'ghost' ? ' (ghost)' : m.judge === 'friend' ? ' (friend)' : ''} <span class="dim">· ${esc(MOVES[m.move]?.short || 'Walk')}</span></b><span class="pix">${Math.round(isA ? m.a_score : m.b_score)}–${Math.round(isA ? m.b_score : m.a_score)}</span><span class="pix" style="color:${d >= 0 ? 'var(--amber)' : 'var(--red)'}">${d >= 0 ? '+' : ''}${d}</span></div>`;
    }).join('') : '<div class="lrow"><span></span><span class="pix">NO MATCHES YET</span></div>'}</div>
    <div class="acct-line dim">${u.email ? `Signed in as ${esc(u.email)}` : 'No email on this account yet. Add one so you can sign in on any device.'}</div>
    <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap">${u.isAdmin ? '<a class="pill solid" href="#/admin">Admin</a>' : ''}${u.email ? '' : '<button class="pill solid" id="addEmail">Add email</button>'}<button class="pill" id="out">Sign out</button></div></div>`;
  animateResults(root);
  if ($('#addEmail')) $('#addEmail').onclick = async () => { await gate(root, { upgrade: true }); render(); };
  $('#out').onclick = () => signOut(u.email ? null : 'This account has no email, so you can only get back in with its key. Sign out anyway?');
}
async function signOut(warn) {
  if (warn && !confirm(warn)) return;
  await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
  localStorage.removeItem('goata.token'); S.token = null; setMe(null); location.hash = '#/';
}
function guestProfile(root, u) {
  root.innerHTML = `<div class="page"><div class="pix c">GUEST</div><h1 class="big split" style="margin-top:12px">${esc(u.handle)}</h1>
    <div class="glass pcard" style="max-width:620px;margin-top:20px"><p style="margin-top:0;font-size:18px">You’re playing as a guest. Matches count, but your rating and wins aren’t saved and you’re not on the ladder.</p>
    <p class="dim">Make an account with your email to keep your ELO and start a log book of your best score in every movement.</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px"><button class="pill neon" id="upg">Make an account</button><button class="pill" id="out">Leave guest mode</button></div></div></div>`;
  $('#upg').onclick = async () => { await gate(root, { upgrade: true }); render(); };
  $('#out').onclick = () => signOut();
}

async function ticker() {
  try {
    const { users, stats: st } = await api('/api/ticker');
    const stats = st ? `<span><b>${st.online}</b>online now</span><span><b>${st.liveGames}</b>live games</span><span><b>${st.battles}</b>battles played</span>` : '';
    if (users.length < 5) { const m = RANKED_OPEN ? '<span><b>Season 0 is open</b>Win your first GOATA-off and take #1</span>' : '<span><b>Coming soon</b>Ranked GOATA battles</span><span><b>Open now</b>Get your GOATA rating</span>'; $('#ticker').innerHTML = (stats + m).repeat(4); return; }
    const list = users.slice(0, 12);
    const html = stats + list.map((u, i) => `<span><b>#${i + 1}</b>@${esc(u.handle)}<i>${u.elo} · ${esc(u.rank.name)}</i></span>`).join('');
    $('#ticker').innerHTML = html + html;
  } catch {}
}

// ---------- boot ----------
(async () => {
  initFx();
  await api('/api/config').then(c => (S.config = c)).catch(() => {});
  setInterval(() => { if (S.token && document.visibilityState === 'visible') api('/api/ping', { method: 'POST', body: '{}' }).catch(() => {}); }, 120000);
  if (S.token) { try { setMe((await api('/api/me')).user); } catch (e) { if (e.status === 401) { localStorage.removeItem('goata.token'); S.token = null; } } }
  ticker(); setInterval(() => { if (document.visibilityState === 'visible') ticker(); }, 60000);
  route();
  trackVisit();
})();
