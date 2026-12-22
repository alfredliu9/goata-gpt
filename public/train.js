// GOATA Training Grounds: free exercises and stretches, grouped by the GOATA law they build.
// Each exercise lists the GOATA GPT rules it helps (`fixes`, the rule keys in shared/moves.js and shared/analysis.js),
// so a weak score on the rating page can link straight to the drills for it (#/train?fix=kneeTrack).
// Runs in the browser only. Ticks and the day streak live in localStorage.
import { MOVE_IDS } from '/shared/moves.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export const GROUPS = [
  ['feet', 'Feet & ankles', 'Feet Straight · Inside Ankle Bone High'],
  ['knees', 'Knees & hips', 'Bow'],
  ['chain', 'Back chain', 'Back Chain Dominant'],
  ['head', 'Head & spine', 'Head Control'],
  ['stretch', 'Stretches', 'Mobility for every law'],
];

/** Rule names as GOATA GPT shows them, for the "Helps" line. */
const RULE = {
  arch: 'Ankle Bone High', stack: 'Ankle Bone High', footAngle: 'Feet Straight', heelWhip: 'Heel Turns Away', kneeTrack: 'Knee Over Pinky Toe',
  columnShift: 'Column Shift', stepWidth: 'Feet Close', posture: 'Spine Stacked', upright: 'Stacked Torso', pelvis: 'Level Pelvis', hipDrive: 'Back-Chain Drive',
  depth: 'Depth', heels: 'Heels Down', centered: 'Centered', steady: 'Steady Head', hold: 'Hold Time', soft: 'Soft Landing', height: 'Jump Height',
  even: 'Both Feet Together', kneeHeight: 'Knee Height', raise: 'Raise Height', longLegs: 'Legs Long', armReach: 'Full Arm Reach', split: 'Long Step', feetBack: 'Feet Back Under You',
};

// dose: what to do; steps: how; cue: the one thing to feel.
export const DRILLS = [
  // ---- feet & ankles ----
  { id: 'shortfoot', g: 'feet', name: 'Short foot', dose: '3 × 10 · 5 s hold', fixes: ['arch', 'stack', 'footAngle'],
    steps: ['Sit or stand barefoot, feet straight.', 'Pull the ball of the foot toward the heel without curling the toes. The arch lifts.', 'Hold 5 seconds, relax, repeat.'],
    cue: 'Inside ankle bone rises. Toes stay long and flat.' },
  { id: 'toeyoga', g: 'feet', name: 'Toe yoga', dose: '3 × 10 each way', fixes: ['arch', 'footAngle'],
    steps: ['Stand barefoot.', 'Lift only the big toe while the other four press down.', 'Then press the big toe down and lift the other four.'],
    cue: 'Big toe pins the floor. That is your tripod’s anchor.' },
  { id: 'bigtoeraise', g: 'feet', name: 'Big-toe calf raise', dose: '3 × 12 · slow down', fixes: ['stack', 'raise', 'arch', 'longLegs'],
    steps: ['Feet straight, hip width, near a wall for balance.', 'Rise high, keeping the weight over the big toe.', 'Lower for 3 seconds.'],
    cue: 'Ankles stay stacked at the top. No rolling out to the pinky toe.' },
  { id: 'tibraise', g: 'feet', name: 'Tibialis raise', dose: '3 × 15', fixes: ['footAngle', 'soft', 'heels'],
    steps: ['Lean your back on a wall, heels a foot in front of you.', 'Lift your toes as high as you can.', 'Lower slowly.'],
    cue: 'Feet point straight the whole time. Shins do the work.' },
  { id: 'straightwalk', g: 'feet', name: 'Straight-foot walk', dose: '4 × 20 m', fixes: ['footAngle', 'heelWhip', 'stepWidth', 'columnShift'],
    steps: ['Walk slowly in a straight line, barefoot if you can.', 'Each foot lands with the second toe pointing forward.', 'About a fist between your feet.'],
    cue: 'If your toes flare out, slow down until they don’t.' },
  { id: 'heelpeel', g: 'feet', name: 'Heel peel', dose: '2 × 10 each leg', fixes: ['heelWhip', 'footAngle'],
    steps: ['Stand with one foot slightly back.', 'Peel the back heel straight up, then let it turn slightly away as the foot leaves the floor.', 'Set it down and repeat.'],
    cue: 'The heel never whips in toward the other leg.' },

  // ---- knees & hips ----
  { id: 'latwalk', g: 'knees', name: 'Lateral walk', dose: '3 × 10 steps each way', fixes: ['kneeTrack', 'pelvis', 'centered'],
    steps: ['Quarter squat, feet straight. A mini band above the knees if you have one.', 'Step sideways, keeping the tension.', 'Stay low and level.'],
    cue: 'Knees push out over the pinky toes every step.' },
  { id: 'clam', g: 'knees', name: 'Clamshell', dose: '3 × 15 each side', fixes: ['kneeTrack', 'pelvis'],
    steps: ['Lie on your side, knees bent, heels together.', 'Lift the top knee without rolling the hips back.', 'Lower slowly.'],
    cue: 'Squeeze the side of the hip, not the lower back.' },
  { id: 'wallsit', g: 'knees', name: 'Bowed wall sit', dose: '3 × 30 s', fixes: ['kneeTrack', 'depth', 'heels'],
    steps: ['Back on the wall, slide down until thighs are close to level.', 'Feet straight, weight on heel, big toe and pinky toe.', 'Hold.'],
    cue: 'Knees out over the pinky toes. Arches stay high.' },
  { id: 'boxsquat', g: 'knees', name: 'Box squat', dose: '3 × 8 · 3 s down', fixes: ['depth', 'kneeTrack', 'heels', 'centered'],
    steps: ['Stand in front of a chair, feet hip width and straight.', 'Sit back and down until you just touch it.', 'Stand up without rocking.'],
    cue: 'Sit straight down the middle. Heels stay planted.' },
  { id: 'stepdown', g: 'knees', name: 'Step-down', dose: '3 × 8 each leg', fixes: ['kneeTrack', 'pelvis', 'soft'],
    steps: ['Stand on a stair on one leg.', 'Slowly lower the other heel toward the step below.', 'Tap and come back up.'],
    cue: 'Standing knee tracks over the pinky toe. Hips stay level.' },
  { id: 'oneleg', g: 'knees', name: 'Bowed one-leg stand', dose: '3 × 30 s each leg', fixes: ['hold', 'steady', 'pelvis', 'columnShift', 'kneeTrack'],
    steps: ['Stand on one leg, knee soft.', 'Push the knee slightly out and keep the arch high.', 'Hold. Eyes closed when it gets easy.'],
    cue: 'Head stays still over the standing foot.' },

  // ---- back chain ----
  { id: 'bridge', g: 'chain', name: 'Glute bridge', dose: '3 × 12 · then one leg', fixes: ['pelvis', 'hipDrive', 'soft'],
    steps: ['Lie on your back, knees bent, feet straight.', 'Drive through the heels and lift the hips.', 'Hold a second at the top.'],
    cue: 'Glutes lift you, not your lower back.' },
  { id: 'hinge', g: 'chain', name: 'Hip hinge', dose: '3 × 10', fixes: ['hipDrive', 'soft', 'posture'],
    steps: ['Hold a broom along your spine: head, upper back and tailbone touching it.', 'Push the hips back, knees soft, until you feel the hamstrings.', 'Drive the hips forward to stand.'],
    cue: 'The broom never leaves your head or tailbone.' },
  { id: 'sideplank', g: 'chain', name: 'Side plank', dose: '3 × 20 s each side', fixes: ['pelvis', 'columnShift', 'upright'],
    steps: ['On your forearm and the side of your feet.', 'Lift the hips into a straight line.', 'Hold, then switch.'],
    cue: 'Bottom hip high. No sagging.' },
  { id: 'snapdown', g: 'chain', name: 'Snap-down landing', dose: '3 × 5', fixes: ['soft', 'kneeTrack', 'even'],
    steps: ['Stand tall on your toes, arms up.', 'Drop fast into a quarter squat, landing on both feet at once.', 'Freeze for 2 seconds.'],
    cue: 'Quiet feet, hips back, knees out.' },
  { id: 'pogo', g: 'chain', name: 'Pogo hops', dose: '3 × 15', fixes: ['height', 'even', 'raise', 'soft'],
    steps: ['Feet straight, hip width.', 'Small quick bounces off the balls of the feet.', 'Knees nearly straight, stiff ankles.'],
    cue: 'Both feet leave and land together.' },
  { id: 'amarch', g: 'chain', name: 'Wall march', dose: '3 × 10 each leg', fixes: ['kneeHeight', 'posture', 'pelvis'],
    steps: ['Lean into a wall with straight arms, body on a slant.', 'Drive one knee up to hip height, then switch.', 'Stay tall from ankle to head.'],
    cue: 'Knee to hip height every time. Standing foot straight.' },

  // ---- head & spine ----
  { id: 'wallstack', g: 'head', name: 'Wall stack', dose: '3 × 30 s', fixes: ['posture', 'upright', 'steady'],
    steps: ['Heels a hand’s width from a wall.', 'Tailbone, upper back and back of the head touch the wall.', 'Tuck the chin slightly and breathe.'],
    cue: 'Ears over shoulders, shoulders over hips.' },
  { id: 'deadbug', g: 'head', name: 'Dead bug', dose: '3 × 8 each side', fixes: ['posture', 'steady', 'upright'],
    steps: ['On your back, arms up, knees over hips.', 'Lower one arm and the opposite leg toward the floor.', 'Come back and switch sides.'],
    cue: 'Lower back stays pressed into the floor.' },
  { id: 'colshift', g: 'head', name: 'Column shift drill', dose: '2 × 10 each way', fixes: ['columnShift', 'stepWidth', 'steady'],
    steps: ['Feet a fist apart.', 'Slowly shift your weight onto one foot until your nose is over it.', 'Shift across to the other foot.'],
    cue: 'Move as one column. No hip sticking out, no waddle.' },

  // ---- stretches ----
  { id: 'kneewall', g: 'stretch', name: 'Knee-to-wall ankle stretch', dose: '2 × 10 each ankle', fixes: ['depth', 'heels', 'soft'],
    steps: ['Face a wall, one foot a few inches from it.', 'Push the knee forward to touch the wall, heel down.', 'Slide the foot back as it gets easy.'],
    cue: 'Knee travels over the pinky toe. Heel never lifts.' },
  { id: 'calfstretch', g: 'stretch', name: 'Wall calf stretch', dose: '2 × 30 s each, straight + bent knee', fixes: ['heels', 'raise', 'depth'],
    steps: ['Hands on a wall, one leg back, foot straight.', 'Press the back heel down, knee straight.', 'Then bend the back knee and hold again.'],
    cue: 'Back foot points straight at the wall.' },
  { id: 'hipflexor', g: 'stretch', name: 'Kneeling hip flexor stretch', dose: '2 × 30 s each side', fixes: ['posture', 'hipDrive', 'split'],
    steps: ['Kneel on one knee, other foot in front.', 'Squeeze the back glute and shift forward slightly.', 'Stay tall.'],
    cue: 'Feel it in the front of the back hip, not the lower back.' },
  { id: 'ninetyninety', g: 'stretch', name: '90/90 hip switch', dose: '2 × 8', fixes: ['kneeTrack', 'depth', 'centered'],
    steps: ['Sit with both knees bent at 90°, one in front, one to the side.', 'Rotate both knees to the other side.', 'Keep your chest tall.'],
    cue: 'Slow and controlled. Use hands behind you if you need them.' },
  { id: 'deepsquat', g: 'stretch', name: 'Deep squat hold', dose: '3 × 30 s', fixes: ['depth', 'heels', 'kneeTrack'],
    steps: ['Feet straight, a little wider than hips.', 'Sink as low as you can with heels down. Hold something if you need to.', 'Breathe and relax into it.'],
    cue: 'Elbows gently push the knees out.' },
  { id: 'footroll', g: 'stretch', name: 'Sole roll', dose: '60 s each foot', fixes: ['arch', 'stack'],
    steps: ['Stand or sit with a ball under one foot.', 'Roll slowly from heel to toes.', 'Pause on tight spots.'],
    cue: 'Gentle pressure. It should feel good, not sharp.' },
  { id: 'openbook', g: 'stretch', name: 'Open book', dose: '2 × 8 each side', fixes: ['armReach', 'posture'],
    steps: ['Lie on your side, knees bent, arms out in front.', 'Open the top arm across to the other side, eyes following the hand.', 'Return slowly.'],
    cue: 'Knees stay stacked. The upper back turns.' },
];

export const ROUTINES = [
  ['daily', 'Daily 10', 'Ten minutes, every law.', ['shortfoot', 'bigtoeraise', 'latwalk', 'bridge', 'oneleg', 'wallstack', 'kneewall']],
  ['warmup', 'Before a GOATA-off', 'Five minutes. Do this right before you get rated.', ['toeyoga', 'kneewall', 'snapdown', 'colshift', 'straightwalk']],
  ['stretch', 'Wind-down stretch', 'Eight minutes after training or before bed.', ['calfstretch', 'hipflexor', 'ninetyninety', 'deepsquat', 'footroll', 'openbook']],
];

const KEY = 'goata.train';
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { days: {} }; } catch { return { days: {} }; } };
const save = s => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };
function streak(days) {
  let n = 0; const d = new Date();
  if (!days[today()]?.length) d.setDate(d.getDate() - 1); // today not done yet: the streak still counts up to yesterday
  for (;;) { const k = d.toLocaleDateString('en-CA'); if (!days[k]?.length) return n; n++; d.setDate(d.getDate() - 1); }
}
/** The player's weakest rules from their last GOATA rating in this browser, weighted the way the movements weigh them. */
function weakSpots() {
  let moves; try { moves = JSON.parse(localStorage.getItem('goata.rate'))?.moves; } catch {}
  if (!moves) return [];
  const by = {};
  for (const id of MOVE_IDS) for (const x of moves[id]?.metrics || []) if (x.score != null && x.weight > 1 && RULE[x.key]) {
    const r = (by[x.key] ||= { key: x.key, label: x.label, sum: 0, w: 0 }); r.sum += x.score * x.weight; r.w += x.weight;
  }
  return Object.values(by).map(r => ({ ...r, avg: r.sum / r.w })).filter(r => r.avg < 85).sort((a, b) => a.avg - b.avg).slice(0, 3);
}
const forRule = key => DRILLS.filter(d => d.fixes.includes(key));

export function train(root) {
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('fix');
  const store = load(); store.days ||= {};
  const done = () => new Set(store.days[today()] || []);
  const weak = weakSpots();
  let group = 'all', routine = want && RULE[want] ? 'fix' : weak.length ? 'weak' : 'daily';

  const routineList = () => routine === 'fix' ? forRule(want).slice(0, 6) : routine === 'weak' ? [...new Set(weak.flatMap(w => forRule(w.key).slice(0, 3)))].map(d => d)
    : ROUTINES.find(r => r[0] === routine)[3].map(id => DRILLS.find(d => d.id === id));
  const routineHead = () => routine === 'fix' ? [`Train ${RULE[want]}`, 'The drills that build this rule.']
    : routine === 'weak' ? ['Your weak spots', `From your last GOATA rating: ${weak.map(w => `${w.label} ${Math.round(w.avg)}`).join(', ')}.`]
    : ROUTINES.find(r => r[0] === routine).slice(1, 3);

  const card = d => {
    const on = done().has(d.id);
    return `<article class="glass tg-card${on ? ' on' : ''}" id="d-${d.id}" data-g="${d.g}">
      <div class="tg-top"><span class="tg-law">${esc(GROUPS.find(g => g[0] === d.g)[1])}</span><span class="led tg-dose">${esc(d.dose)}</span></div>
      <h3>${esc(d.name)}</h3>
      <ol>${d.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
      <p class="tg-cue">${esc(d.cue)}</p>
      <div class="tg-foot"><span class="dim">Helps ${[...new Set(d.fixes.map(k => RULE[k]))].slice(0, 3).map(esc).join(', ')}</span>
        <button class="pill sm${on ? ' neon' : ''}" type="button" data-done="${d.id}" aria-pressed="${on}">${on ? 'Done today' : 'Mark done'}</button></div></article>`;
  };

  root.innerHTML = `<div class="page tg">
    <div class="tg-hero"><h1 class="big">GOATA Training Grounds</h1>
      <p class="lede" style="margin-top:20px">Free drills and stretches for every GOATA law. Train the weak spots GOATA GPT finds, then get rated again and watch the number move.</p>
      <div class="tg-stats"><div><b class="led" id="tgToday">0</b><span>done today</span></div><div><b class="led" id="tgStreak">0</b><span>day streak</span></div>
        <a class="pill" href="#/rate">${weak.length ? 'Get rated again' : 'Get my GOATA rating'}</a></div></div>
    <section class="glass tg-plan" aria-labelledby="tgPlanH">
      <div class="tabs" role="tablist">${[...(want && RULE[want] ? [['fix', `Train ${RULE[want]}`]] : []), ...(weak.length ? [['weak', 'Your weak spots']] : []), ...ROUTINES.map(r => [r[0], r[1]])]
        .map(([k, l]) => `<button class="pill sm" role="tab" type="button" data-r="${k}">${esc(l)}</button>`).join('')}</div>
      <h2 class="mid" id="tgPlanH"></h2><p class="dim" id="tgPlanP"></p><ol class="tg-steps" id="tgPlan"></ol>
      ${weak.length ? '' : '<p class="dim tg-note">Get a GOATA rating and this page picks drills for your weakest rules.</p>'}
    </section>
    <h2 class="mid" style="margin-top:72px">Every drill</h2>
    <div class="tabs" role="tablist" style="margin-top:20px">${[['all', 'All'], ...GROUPS.map(g => [g[0], g[1]])].map(([k, l]) => `<button class="pill sm" role="tab" type="button" data-g="${k}">${esc(l)}</button>`).join('')}</div>
    <div class="tg-grid" id="tgGrid"></div>
    <p class="dim tg-note" style="margin-top:40px">Go slow and stop if anything hurts. This is general training, not medical advice. If you have an injury or pain, check with a physio first.</p>
  </div>`;
  const q = s => root.querySelector(s);

  const counts = () => { q('#tgToday').textContent = done().size; q('#tgStreak').textContent = streak(store.days); };
  const plan = () => {
    const [h, p] = routineHead(); q('#tgPlanH').textContent = h; q('#tgPlanP').textContent = p;
    q('#tgPlan').innerHTML = routineList().map(d => `<li class="${done().has(d.id) ? 'on' : ''}"><a href="#d-${d.id}" data-jump="${d.id}">${esc(d.name)}</a><span class="led">${esc(d.dose)}</span></li>`).join('');
    root.querySelectorAll('[data-r]').forEach(b => { const on = b.dataset.r === routine; b.classList.toggle('neon', on); b.setAttribute('aria-selected', on); });
  };
  const grid = () => {
    q('#tgGrid').innerHTML = DRILLS.filter(d => group === 'all' || d.g === group).map(card).join('');
    root.querySelectorAll('.tabs [data-g]').forEach(b => { const on = b.dataset.g === group; b.classList.toggle('neon', on); b.setAttribute('aria-selected', on); });
  };
  root.addEventListener('click', e => {
    const t = e.target.closest('button, a'); if (!t) return;
    if (t.dataset.r) { routine = t.dataset.r; plan(); }
    else if (t.dataset.g && t.closest('.tabs')) { group = t.dataset.g; grid(); }
    else if (t.dataset.jump) { // in-page jump without touching the hash router
      e.preventDefault(); if (group !== 'all' && DRILLS.find(d => d.id === t.dataset.jump).g !== group) { group = 'all'; grid(); }
      const c = q(`#d-${t.dataset.jump}`); c.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash');
    } else if (t.dataset.done) {
      const s = done(); s.has(t.dataset.done) ? s.delete(t.dataset.done) : s.add(t.dataset.done);
      store.days[today()] = [...s];
      for (const k of Object.keys(store.days)) if (Date.now() - new Date(k) > 120 * 86400_000) delete store.days[k]; // keep ~4 months
      save(store); grid(); plan(); counts();
    }
  });
  plan(); grid(); counts();
}
