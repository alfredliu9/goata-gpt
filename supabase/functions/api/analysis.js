// GOATA analysis engine — shared by the browser (live preview) and the server (source of truth).
// Input: frames [{ t: ms, w: [[x, y, z, visibility] x 33] }] — MediaPipe Pose *world* landmarks
// (metres, hip-centred, y points DOWN). Designed for a frontal walk: away from the camera, turn, back.
// Every measure is built in a body-relative frame, so it survives the 180° turn and MediaPipe's
// occasional left/right label swap when the subject faces away.

const I = { lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24,
  lKn: 25, rKn: 26, lAn: 27, rAn: 28, lHe: 29, rHe: 30, lFt: 31, rFt: 32 };
const CORE = [I.lSh, I.rSh, I.lHip, I.rHip, I.lKn, I.rKn, I.lAn, I.rAn];
const LEGS = [I.lHip, I.rHip, I.lKn, I.rKn, I.lAn, I.rAn];
/** A frame counts when the legs can be seen. Phones often can't fit head to feet, so the upper body is optional:
 *  its rules score 50 when it isn't seen (see scoreRules). Loose limits: cheap and dim cameras report low visibility. */
const legsOk = f => LEGS.every(i => f.w[i][3] >= 0.25) && mean(LEGS.map(i => f.w[i][3])) >= 0.45;
const upperOk = w => w[I.lSh][3] >= 0.5 && w[I.rSh][3] >= 0.5;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.hypot(a[0], a[1], a[2]);
const mid = (a, b) => mul(add(a, b), 0.5);
const flat = a => [a[0], 0, a[2]];
const unit = a => { const l = len(a) || 1; return mul(a, 1 / l); };
const deg = r => (r * 180) / Math.PI;
const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));
const finite = a => a.filter(Number.isFinite);
export function pct(arr, p) {
  const s = finite(arr).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const i = (s.length - 1) * p, lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
}
const mean = a => { const f = finite(a); return f.length ? f.reduce((x, y) => x + y, 0) / f.length : NaN; };
const range = a => pct(a, 0.95) - pct(a, 0.05);
function corr(a, b) {
  const n = Math.min(a.length, b.length), xs = [], ys = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(a[i]) && Number.isFinite(b[i])) { xs.push(a[i]); ys.push(b[i]); }
  if (xs.length < 10) return NaN;
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : NaN;
}
// Piecewise-linear score: 100 inside [idealLo, idealHi], 0 at/beyond the hard limits.
function band(v, [hardLo, idealLo, idealHi, hardHi]) {
  if (!Number.isFinite(v)) return null;
  if (v >= idealLo && v <= idealHi) return 100;
  return v < idealLo ? clamp((100 * (v - hardLo)) / (idealLo - hardLo)) : clamp((100 * (hardHi - v)) / (hardHi - idealHi));
}

// Pillars of a textbook GOATA walk, mapped from GOATA's published "Global Laws" (Feet Straight, Inside Ankle Bone
// High, Bow, Corner, Back Chain Dominant, Head Control) onto what frontal pose tracking can actually measure.
// weight = share of the score; band = [hardLo, idealLo, idealHi, hardHi]. `law` = the GOATA law it comes from.
// Weights follow what GOATA raters on TikTok actually mark (researched Dec 2026): inside ankle bone, foot direction,
// knee tracking and heel turn-in dominate every rating; arms, rhythm and hip drive never came up, so they only break ties.
// Bands are still estimates until checked against rated clips.
export const PILLARS = {
  arch:        { label: 'Ankle Bone High', flaw: 'Arch collapsing', law: 'Inside Ankle Bone High', unit: '%', weight: 16, band: [-1e9, -1e9, 0.8, 5], plaus: [-15, 15],
    cue: 'IABH: keep the inside ankle bone high the whole time. Don’t let the arch collapse as the foot loads.' },
  footAngle:   { label: 'Feet Straight', flaw: 'Toes flaring out', law: 'Feet Straight', unit: '°', weight: 18, band: [-18, -8, 5, 20], plaus: [-50, 70],
    cue: 'Second toe straight, or slightly in. Toes pointing out is the #1 WOATA tell.' },
  kneeTrack:   { label: 'Knee Over Pinky Toe', flaw: 'Knee caving in', law: 'Bow', unit: '%', weight: 16, band: [-1e9, -1e9, 1.5, 9], plaus: [-40, 40],
    cue: 'Bow the leg: knee travels out over the pinky toe. Never let it cave inside the foot.' },
  heelWhip:    { label: 'Heel Turns Away', flaw: 'Heel whip', law: 'Feet Straight', unit: '°', weight: 12, band: [-1e9, -1e9, 8, 24], plaus: [-40, 60],
    cue: 'As the foot leaves the ground, the heel turns away, not in. No heel flick.' },
  columnShift: { label: 'Column Shift', flaw: 'No column shift', law: 'Bow', unit: 'r', weight: 10, band: [-0.3, 0.3, 1, 1.01],
    cue: 'Stack your head over the loaded leg each step, moving column to column with no waddle.' },
  stepWidth:   { label: 'Feet Close', flaw: 'Feet too wide / narrow', law: 'Feet Straight', unit: '×hip', weight: 8, band: [0.15, 0.55, 1.05, 1.8], plaus: [0, 4],
    cue: 'About a fist between the feet. Land under you, never on a tightrope.' },
  posture:     { label: 'Spine Stacked', flaw: 'Leaning or tilting', law: 'Head Control', unit: '°', weight: 10, band: [-1e9, -1e9, 3, 10], plaus: [0, 40],
    cue: 'Spine tall and centred over the hips, shoulders and ears level.' },
  pelvis:      { label: 'Level Pelvis', flaw: 'Hip dropping', law: 'Back Chain Dominant', unit: '°', weight: 6, band: [-1e9, -1e9, 5, 14], plaus: [0, 40],
    cue: 'Load the standing glute so the opposite hip doesn’t drop.' },
  hipDrive:    { label: 'Back-Chain Drive', flaw: 'Reaching with the foot', law: 'Back Chain Dominant', unit: '°', weight: 1, band: [8, 26, 55, 80],
    cue: 'Drive from the hip and back chain. Don’t reach with the foot.' },
  armSwing:    { label: 'Free Arm Swing', flaw: 'Stiff arms', law: 'Corner (release)', unit: '%', weight: 1, band: [8, 25, 90, 140],
    cue: 'Arms swing freely from the shoulder, same amount both sides.' },
  opposition:  { label: 'Opposition', flaw: 'Arms out of sync', law: 'Corner (release)', unit: 'r', weight: 1, band: [-0.1, 0.45, 1, 1.01],
    cue: 'Opposite arm with opposite leg.' },
  rhythm:      { label: 'Smooth Stride', flaw: 'Uneven stride', law: 'Head Control', unit: 'spm', weight: 1, band: [0, 0, 100, 100],
    cue: 'Smooth, relaxed stride at an even pace.' },
};

/** GOATA patterns judged as wrong ("WOATA"), listed in the guide. */
export const WOATA = ['toes flaring out', 'heel turning in (heel flick)', 'arch / inside ankle bone collapsing', 'knee caving to the midline', 'narrow crossover steps',
  'pelvis tucked under (compressed)', 'heavy heel slam', 'reaching with the foot instead of driving from the hip', 'hunched head-forward posture'];

const visOk = (w, idx, th = 0.5) => w[idx][3] >= th;
/** Toe-out angle from how far the toe sits to the side of the ankle, sized by the shin. Phone cameras guess depth (z) badly,
 *  so no rule that matters reads it: only height (y) and side to side. + = toes out. kn, an: positions; ft: landmark index. */
function footAng(w, ft, kn, an, out) {
  if (!visOk(w, ft, 0.35)) return NaN; // from the ankle, not the heel: the heel hides behind the foot when facing the camera
  return deg(Math.asin(clamp(dot(sub(w[ft], an), out) / (0.45 * len(sub(kn, an)) || 0.19), -1, 1)));
}

/** Score every rule. A value no body can produce is a camera error, not form, so it counts as unseen. Unseen rules score 50 when a
 *  full read is required (hiding from the camera never pays), and a measured rule never drops below 10, so one bad read can't sink a clip.
 *  special: scores already worked out for some keys. Returns { metrics, score, seen: share of the weight actually measured }. */
export function scoreRules(rules, values, { require = true, special = {} } = {}) {
  let wSum = 0, sSum = 0, wAll = 0, wSeen = 0;
  const metrics = Object.entries(rules).map(([key, p]) => {
    const v = values[key], plausible = !p.plaus || (v >= p.plaus[0] && v <= p.plaus[1]);
    let score = key in special ? special[key] : band(v, p.band);
    const seen = plausible && Number.isFinite(score);
    if (seen) score = Math.max(10, score);
    else if (!plausible && Number.isFinite(v)) score = require || key === 'rhythm' ? 25 : NaN; // a reading no body makes: camera glitch, scored low
    else if (require && key !== 'rhythm') score = 50;
    wAll += p.weight; if (seen) wSeen += p.weight;
    const has = Number.isFinite(score);
    if (has) { wSum += p.weight; sSum += score * p.weight; }
    return { key, label: p.label, law: p.law, unit: p.unit, value: round(v, 2), score: has ? Math.round(score) : null, weight: p.weight, cue: p.cue, flaw: p.flaw };
  });
  return { metrics, score: Math.round(sSum / (wSum || 1)), seen: wSeen / (wAll || 1) };
}
/** How sure GOATA GPT is: share of moments the legs were seen, share of the rules measured, and enough moments overall (10 fps phones too). */
export const confidenceOf = (frames, valid, seen) => round(clamp(Math.min(1, valid / Math.max(frames, 1) / 0.5) * seen * Math.min(1, valid / 60), 0, 1), 2);

/** Validate & normalise untrusted frame payloads. Returns a clean array (possibly empty). */
export function sanitizeFrames(frames, maxFrames = 700) {
  if (!Array.isArray(frames)) return [];
  const out = [];
  let lastT = -Infinity;
  for (const f of frames.slice(0, maxFrames)) {
    if (!f || !Number.isFinite(f.t) || f.t <= lastT || !Array.isArray(f.w) || f.w.length !== 33) continue;
    const w = f.w.map(p => (Array.isArray(p) && p.length === 4 && p.every(Number.isFinite) ? p.map(Number) : null));
    if (w.some(p => !p || Math.abs(p[0]) > 3 || Math.abs(p[1]) > 3 || Math.abs(p[2]) > 3)) continue;
    const g = Array.isArray(f.g) && f.g.length === 3 && f.g.every(v => Number.isFinite(v) && Math.abs(v) < 3) ? f.g.map(Number) : null;
    out.push(g ? { t: f.t, w, g } : { t: f.t, w });
    lastT = f.t;
  }
  return out;
}

function smooth(frames) { // 3-tap centred moving average on coordinates (visibility untouched)
  return frames.map((f, i) => {
    const a = frames[Math.max(0, i - 1)], c = frames[Math.min(frames.length - 1, i + 1)];
    return { t: f.t, w: f.w.map((p, j) => [0, 1, 2].map(k => (a.w[j][k] + p[k] + c.w[j][k]) / 3).concat(p[3])), ...(f.g && { g: f.g }) };
  });
}

/** Why a clip couldn't be read, in words a player can act on. */
function unreadable(frames, valid) {
  const diag = { frames: frames.length, valid: valid.length };
  if (frames.length < 20) return { ok: false, code: 'no_body', diag,
    reason: frames.length < 5 ? 'GOATA GPT couldn\u2019t find you on camera. Get your legs and feet in the picture before the countdown ends, in good light.'
      : `Your camera only tracked ${frames.length} moments of your move. Use brighter light, close other apps, and keep this tab open while you move.` };
  const seen = idx => frames.filter(f => idx.every(i => visOk(f.w, i, 0.25))).length / frames.length;
  diag.feet = round(seen([I.lAn, I.rAn]), 2); diag.knees = round(seen([I.lKn, I.rKn]), 2); diag.hips = round(seen([I.lHip, I.rHip]), 2);
  if (diag.feet < 0.6 && diag.knees > diag.feet) return { ok: false, code: 'feet', diag,
    reason: 'Your feet were out of frame. Tilt the phone down or step back so hips to feet fit the whole time.' };
  return { ok: false, code: 'body', diag, reason: 'GOATA GPT couldn\u2019t see your legs clearly. Keep hips to feet in the picture, in good light.' };
}

/** Core analysis. Returns { ok, score, confidence, tier, metrics[], stats } or { ok:false, code, reason, diag }.
 *  requireWalk: reject clips without real walking (standing still would otherwise score on posture alone). */
export function analyzeGait(rawFrames, { requireWalk = true } = {}) {
  const frames = smooth(sanitizeFrames(rawFrames));
  const valid = frames.filter(legsOk);
  if (valid.length < 20) return unreadable(frames, valid);

  const S = { fpa: [], swingFpa: [], valgus: [], arch: [], headLat: [], stanceLat: [], earTilt: [], pelvis: [], trunkLat: [], trunkFwd: [], head: [], shTilt: [],
    wrist: [[], []], ankle: [[], []], thigh: [[], []], width: [], legLen: [], dAnk: [], t: [] };

  // Walking toward / away from the camera makes the legs grow and shrink in the picture: proof of travel that needs no depth.
  const imgLeg = valid.map(f => (f.g ? f.g[1] - f.g[0] : NaN)), travel = pct(imgLeg, 0.9) / pct(imgLeg, 0.1);
  for (const { t, w } of valid) {
    const hipL = w[I.lHip], hipR = w[I.rHip];
    const lat = unit(flat(sub(hipL, hipR)));          // points to the "left" label side
    const fwd = [-lat[2], 0, lat[0]];                  // horizontal, perpendicular to lat (sign irrelevant)
    const hipW = len(sub(hipL, hipR)) || 0.2;
    const hipM = mid(hipL, hipR), shM = mid(w[I.lSh], w[I.rSh]), up = upperOk(w), U = v => (up ? v : NaN); // upper-body readings need shoulders
    const torso = sub(shM, hipM), torsoLen = len(torso) || 0.5;
    const sides = [
      { hip: hipL, kn: w[I.lKn], an: w[I.lAn], he: I.lHe, ft: I.lFt, sh: w[I.lSh], el: w[I.lEl], wr: w[I.lWr], out: lat, wi: I.lWr },
      { hip: hipR, kn: w[I.rKn], an: w[I.rAn], he: I.rHe, ft: I.rFt, sh: w[I.rSh], el: w[I.rEl], wr: w[I.rWr], out: mul(lat, -1), wi: I.rWr },
    ];
    const legLen = (len(sub(sides[0].hip, sides[0].kn)) + len(sub(sides[0].kn, sides[0].an)) +
      len(sub(sides[1].hip, sides[1].kn)) + len(sub(sides[1].kn, sides[1].an))) / 2 || 0.8;
    S.legLen.push(legLen); S.t.push(t);

    // Stance leg = the lower ankle (y down).
    const st = sides[0].an[1] >= sides[1].an[1] ? sides[0] : sides[1];
    const fa = footAng(w, st.ft, st.kn, st.an, st.out);
    if (Number.isFinite(fa)) S.fpa.push(fa);
    // Heel flick: as the swing foot lifts, a heel that whips inward shows as the toes rotating outward.
    const sw = st === sides[0] ? sides[1] : sides[0];
    const sa = st.an[1] - sw.an[1] > 0.03 * legLen ? footAng(w, sw.ft, sw.kn, sw.an, sw.out) : NaN;
    if (Number.isFinite(sa)) S.swingFpa.push(sa);
    if (visOk(w, st.he)) S.arch.push((-dot(sub(st.an, w[st.he]), st.out) / legLen) * 100); // + = ankle collapsed medially
    // Column shift: lateral head/upper-body offset should follow the stance (lower) foot.
    const headM = visOk(w, I.lEar) && visOk(w, I.rEar) ? mid(w[I.lEar], w[I.rEar]) : shM;
    S.headLat.push(U(dot(sub(headM, hipM), lat)));
    S.stanceLat.push(sides[0].an[1] - sides[1].an[1]); // + = left foot lower (left stance)
    if (up && visOk(w, I.lEar) && visOk(w, I.rEar)) S.earTilt.push(deg(Math.atan2(Math.abs(w[I.lEar][1] - w[I.rEar][1]), len(flat(sub(w[I.lEar], w[I.rEar]))) || 1e-3)));
    const ha = sub(st.an, st.hip), tt = dot(sub(st.kn, st.hip), ha) / (dot(ha, ha) || 1);
    const onLine = add(st.hip, mul(ha, tt));
    S.valgus.push((-dot(sub(st.kn, onLine), st.out) / legLen) * 100); // + = knee collapsing medially

    S.pelvis.push(deg(Math.atan2(Math.abs(hipL[1] - hipR[1]), len(flat(sub(hipL, hipR))) || 1e-3)));
    S.trunkLat.push(U(deg(Math.atan2(dot(torso, lat), -torso[1]))));
    S.trunkFwd.push(Math.abs(deg(Math.atan2(dot(torso, fwd), -torso[1]))));
    if (visOk(w, I.lEar) && visOk(w, I.rEar)) S.head.push(Math.abs(dot(sub(mid(w[I.lEar], w[I.rEar]), shM), fwd)) / torsoLen);
    S.shTilt.push(U(deg(Math.atan2(Math.abs(w[I.lSh][1] - w[I.rSh][1]), len(flat(sub(w[I.lSh], w[I.rSh]))) || 1e-3))));

    sides.forEach((s, k) => {
      const armLen = len(sub(s.sh, s.el)) + len(sub(s.el, s.wr)) || 0.55;
      S.wrist[k].push(up && visOk(w, s.wi) ? dot(sub(s.wr, s.sh), fwd) / armLen : NaN);
      S.ankle[k].push(dot(sub(s.an, hipM), fwd));
      const th = sub(s.kn, s.hip);
      S.thigh[k].push(deg(Math.atan2(dot(th, fwd), th[1])));
    });
    S.width.push(Math.abs(dot(sub(sides[0].an, sides[1].an), lat)) / hipW);
    S.dAnk.push(dot(sub(sides[0].an, sides[1].an), fwd));
  }

  // Step events: feet passing each other (zero-crossings of the fore-aft ankle gap, with hysteresis).
  const legLen = pct(S.legLen, 0.5), hyst = 0.04 * legLen, steps = [];
  let sign = 0;
  S.dAnk.forEach((d, i) => {
    const s = d > hyst ? 1 : d < -hyst ? -1 : 0;
    if (s && s !== sign) { if (sign) steps.push(S.t[i]); sign = s; }
  });
  const hh = 0.03 * legLen, hSteps = []; let hs = 0;
  S.stanceLat.forEach((d, i) => { const s = d > hh ? 1 : d < -hh ? -1 : 0; if (s && s !== hs) { if (hs) hSteps.push(S.t[i]); hs = s; } });
  if (hSteps.length > steps.length) steps.splice(0, steps.length, ...hSteps);
  // Skip intervals during the turn (middle of the clip) — those steps are irregular by design.
  const t0 = S.t[0], span = (S.t.at(-1) - t0) || 1, inTurn = t => (t - t0) / span > 0.4 && (t - t0) / span < 0.6;
  const iv = steps.slice(1).map((t, i) => (inTurn(t) || inTurn(steps[i]) ? NaN : (t - steps[i]) / 1000)).filter(x => x > 0.25 && x < 1.3);
  const cadence = iv.length >= 3 ? 60 / pct(iv, 0.5) : NaN;
  const cv = iv.length >= 3 ? Math.sqrt(mean(iv.map(x => (x - mean(iv)) ** 2))) / mean(iv) : NaN;
  const rhythmScore = Number.isFinite(cadence)
    ? 0.55 * band(cadence, [70, 100, 128, 170]) + 0.45 * band(cv, [-1e9, -1e9, 0.08, 0.32]) : NaN;

  const swing = [range(S.wrist[0]), range(S.wrist[1])].map(x => x * 100);
  const swingAmp = mean(swing), swingAsym = Math.abs(swing[0] - swing[1]) / (Math.max(...swing) || 1);
  // Same-side wrist vs ankle fore-aft position should be anti-phase (r ≈ -1) in a natural walk.
  const opp = -mean([corr(S.wrist[0], S.ankle[0]), corr(S.wrist[1], S.ankle[1])]);
  const postureVal = mean([pct(S.trunkLat.map(Math.abs), 0.75), pct(S.shTilt, 0.75), S.earTilt.length ? pct(S.earTilt, 0.75) : NaN]); // side lean and tilt: no depth
  const leanP90 = pct(S.trunkLat.map(Math.abs), 0.9);
  // shift toward the stance leg (r > 0), capped by an excessive-lean penalty
  const shiftR = corr(S.headLat, S.stanceLat);
  const columnScore = Number.isFinite(shiftR) ? 0.6 * band(shiftR, PILLARS.columnShift.band) + 0.4 * band(leanP90, [-1e9, -1e9, 8, 16]) : NaN;

  const values = {
    footAngle: pct(S.fpa, 0.5),
    heelWhip: S.fpa.length ? pct(S.swingFpa, 0.85) - pct(S.fpa, 0.5) : NaN, // degrees beyond the player's own stance angle
    kneeTrack: pct(S.valgus, 0.85),
    pelvis: pct(S.pelvis, 0.6), // a high percentile mostly measures camera shake
    arch: pct(S.arch, 0.85),
    columnShift: shiftR,
    posture: postureVal,
    armSwing: swingAmp,
    opposition: opp,
    hipDrive: mean([range(S.thigh[0]), range(S.thigh[1])]),
    stepWidth: pct(S.width, 0.5),
    rhythm: cadence,
  };

  if (requireWalk && (steps.length < 3 || !(values.hipDrive >= 12 || (hSteps.length >= 6 && travel >= 1.3))))
    return { ok: false, code: 'no_walk', diag: { frames: frames.length, valid: valid.length, steps: steps.length, hipDrive: round(values.hipDrive, 1) },
      reason: 'No walk detected. Walk away from the camera, turn, and walk back.' };

  const special = { rhythm: rhythmScore, columnShift: columnScore };
  if (S.fpa.length < 8) special.footAngle = NaN;
  if (S.arch.length < 8) special.arch = NaN;
  if (S.swingFpa.length < 8) special.heelWhip = NaN;
  const sw = band(values.armSwing, PILLARS.armSwing.band);
  special.armSwing = Number.isFinite(sw) ? sw * (1 - 0.5 * clamp(swingAsym - 0.15, 0, 1)) : NaN;
  const { metrics, score, seen } = scoreRules(PILLARS, values, { require: requireWalk, special });
  const confidence = confidenceOf(frames.length, valid.length, seen);
  return {
    ok: true, score, confidence, tier: formTier(score), metrics,
    stats: { frames: frames.length, validFrames: valid.length, steps: steps.length, cadence: round(cadence, 0), cadenceCV: round(cv, 3),
      armAsymmetry: round(swingAsym, 2), durationS: round((frames.at(-1).t - frames[0].t) / 1000, 1) },
  };
}

function round(v, d) { return Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null; }

export function formTier(s) {
  return s >= 90 ? 'Textbook GOATA' : s >= 80 ? 'Clean Mover' : s >= 70 ? 'Solid Base' : s >= 55 ? 'Work In Progress' : 'Heel Slammer';
}

/** Deterministic coaching notes from the pillar scores. */
export function coachNotes(a) {
  const ranked = a.metrics.filter(m => m.score != null).sort((x, y) => y.score - x.score);
  // strengths: best scores among rules that matter; fixes: the rules losing the most weighted points
  const best = ranked.filter(m => m.weight >= 8).slice(0, 2);
  const worst = [...ranked].filter(m => m.score < 85).sort((x, y) => (100 - y.score) * y.weight - (100 - x.score) * x.weight).slice(0, 2);
  return {
    verdict: `${a.tier}. ${best[0] ? `Your ${best[0].label.toLowerCase()} is the standout` : 'Solid effort'}${worst[0] ? `; ${worst[0].label.toLowerCase()} is costing you the most.` : '.'}`,
    strengths: best.map(m => `${m.label} (${m.score}/100)`),
    fixes: worst.map(m => `${m.label} (${m.score}/100): ${m.cue}`),
    cue: worst[0]?.cue ?? 'Keep it up — film again from further back for a more precise read.',
  };
}

/** Rule-based score, scaled down when the player was hard to see. (Second argument kept for call-site compatibility; unused.) */
export function finalScore(metricScore, _unused, confidence) {
  return Math.round(metricScore * Math.min(1, 0.7 + 0.45 * confidence) * 10) / 10;
}

/** Building blocks for the other movements (moves.js). */
export const H = { I, CORE, sub, add, mul, dot, len, mid, flat, unit, deg, clamp, finite, mean, pct, band, visOk, smooth, sanitizeFrames, unreadable, round, legsOk, upperOk, footAng, scoreRules, confidenceOf };
