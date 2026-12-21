// GOATA movements. Every GOATA-off is one of these, picked at random, and both players do the same one.
// Like the walk, each is scored by fixed rules on MediaPipe world landmarks from a phone at hip height, 3–4 m away,
// with the player facing the camera. The rules follow GOATA's laws (feet straight, inside ankle bone high,
// knees out over the pinky toe, level pelvis, stacked spine). Bands are estimates until checked against rated clips.
import { analyzeGait, PILLARS, formTier, H } from './analysis.js';
const { I, CORE, sub, add, mul, dot, len, mid, flat, unit, deg, clamp, finite, mean, pct, band, visOk, smooth, sanitizeFrames, unreadable, round, legsOk, upperOk, footAng, scoreRules, confidenceOf } = H;

// ---------- rules shared by several movements ----------
const R = {
  kneeTrack: { label: 'Knee Over Pinky Toe', flaw: 'Knees caving in', law: 'Bow', unit: '%', band: [-1e9, -1e9, 3, 10], plaus: [-40, 40],
    cue: 'Knees travel out over the pinky toe. Never let them cave inside the foot.' },
  footAngle: { label: 'Feet Straight', flaw: 'Toes flaring out', law: 'Feet Straight', unit: '°', band: [-18, -8, 5, 20], plaus: [-50, 70],
    cue: 'Second toe points straight ahead, or slightly in. Toes out is the #1 WOATA tell.' },
  arch: { label: 'Ankle Bone High', flaw: 'Arch collapsing', law: 'Inside Ankle Bone High', unit: '%', band: [-1e9, -1e9, 0.8, 5], plaus: [-15, 15],
    cue: 'Keep the inside ankle bone high. Don’t let the arch collapse as the foot loads.' },
  pelvis: { label: 'Level Pelvis', flaw: 'Hip dropping', law: 'Back Chain Dominant', unit: '°', band: [-1e9, -1e9, 5, 14], plaus: [0, 40],
    cue: 'Load the standing glute so the other hip stays level.' },
  posture: { label: 'Spine Stacked', flaw: 'Leaning or tilting', law: 'Head Control', unit: '°', band: [-1e9, -1e9, 3, 10], plaus: [0, 40],
    cue: 'Spine tall and centred over the hips, shoulders and ears level.' },
  steady: { label: 'Steady Head', flaw: 'Wobbling', law: 'Head Control', unit: 'cm', band: [-1e9, -1e9, 1.2, 4],
    cue: 'Keep your head still. The movement comes from the legs, not a wobble up top.' },
  rhythm: { label: 'Even Tempo', flaw: 'Uneven tempo', law: 'Head Control', unit: 'cv', band: [-1e9, -1e9, 0.12, 0.4],
    cue: 'Same pace every rep. Smooth and controlled beats fast and sloppy.' },
};
const rule = (key, weight, extra = {}) => ({ ...R[key], weight, ...extra });

// ---------- per-frame body readings (player facing the camera) ----------
function feat({ t, w, g }, lat, ref) {
  const hipL = w[I.lHip], hipR = w[I.rHip], fwd = [-lat[2], 0, lat[0]];
  const hipW = len(sub(hipL, hipR)) || 0.2, hipM = mid(hipL, hipR), shM = mid(w[I.lSh], w[I.rSh]);
  const torso = sub(shM, hipM), torsoLen = len(torso) || 0.5;
  const up = upperOk(w), U = v => (up ? v : NaN); // upper-body readings need the shoulders in the picture
  const ears = visOk(w, I.lEar) && visOk(w, I.rEar), headM = ears ? mid(w[I.lEar], w[I.rEar]) : shM;
  const leg = [0, 1].map(k => {
    const L = k === 0, o = L ? lat : mul(lat, -1);
    const hip = L ? hipL : hipR, kn = w[L ? I.lKn : I.rKn], an = w[L ? I.lAn : I.rAn], he = L ? I.lHe : I.rHe, ft = L ? I.lFt : I.rFt;
    const sh = w[L ? I.lSh : I.rSh], wi = L ? I.lWr : I.rWr;
    const legLen = len(sub(hip, kn)) + len(sub(kn, an)) || 0.8;
    const footOk = visOk(w, he, 0.4) && visOk(w, ft, 0.4);
    // bend from how much shorter the thigh / shin look top to bottom (height is reliable; depth is not). The larger reading wins.
    const bendY = (top, bot, L) => { const dy = bot[1] - top[1], dx = dot(sub(bot, top), lat); return Math.acos(clamp(dy / Math.sqrt(Math.max(L * L - dx * dx, dy * dy, 1e-6)), -1, 1)); };
    const thY = bendY(hip, kn, ref.thigh[k]), shY = bendY(kn, an, ref.shin[k]);
    const ha = sub(an, hip), tt = dot(sub(kn, hip), ha) / (dot(ha, ha) || 1);
    const th = sub(kn, hip), sn = sub(an, kn);
    return {
      fpa: footAng(w, ft, kn, an, o), // + = toes out
      heel: footOk ? ((w[ft][1] - w[he][1]) / legLen) * 100 : NaN,                                 // + = heel above toes
      arch: visOk(w, he) ? (-dot(sub(an, w[he]), o) / legLen) * 100 : NaN,                         // + = ankle collapsing in
      valgus: (-dot(sub(kn, add(hip, mul(ha, tt))), o) / legLen) * 100,                           // + = knee inside the hip–ankle line
      flex: Math.max(deg(Math.acos(clamp(dot(unit(th), unit(sn)), -1, 1))), deg(thY + shY)), // 0 = straight leg
      thighUp: Math.max(deg(Math.acos(clamp(unit(th)[1], -1, 1))), deg(thY)),                  // 0 = hanging, 90 = thigh level
      wristUp: up && visOk(w, wi) ? (sh[1] - w[wi][1]) / torsoLen : NaN,                                // >1 = hand overhead
      y: an[1], kneeY: kn[1], fwdPos: dot(sub(an, hipM), fwd), legLen,
    };
  });
  return {
    t, g, leg, width: Math.abs(dot(sub(w[I.lAn], w[I.rAn]), lat)) / hipW,
    pelvis: deg(Math.atan2(Math.abs(hipL[1] - hipR[1]), len(flat(sub(hipL, hipR))) || 1e-3)),
    lean: U(deg(Math.atan2(dot(torso, lat), -torso[1]))),
    fwdLean: Math.abs(deg(Math.atan2(dot(torso, fwd), -torso[1]))),
    headFwd: ears ? Math.abs(dot(sub(headM, shM), fwd)) / torsoLen : NaN,
    shTilt: U(deg(Math.atan2(Math.abs(w[I.lSh][1] - w[I.rSh][1]), len(flat(sub(w[I.lSh], w[I.rSh]))) || 1e-3))),
    headLat: U(dot(sub(headM, hipM), lat)),
  };
}

// ---------- helpers ----------
const idx = (F, keep = () => true) => F.map((_, i) => i).filter(i => keep(F[i], i));
const both = (F, key, ix = idx(F)) => ix.flatMap(i => [F[i].leg[0][key], F[i].leg[1][key]]);
const ofLeg = (F, key, ix, legOf) => ix.map(i => F[i].leg[legOf(F[i])][key]);
const std = xs => { const f = finite(xs), m = mean(f); return f.length > 2 ? Math.sqrt(mean(f.map(x => (x - m) ** 2))) : NaN; };
const span = r => Array.from({ length: r.end - r.start + 1 }, (_, k) => r.start + k);
const maxOf = xs => { const f = finite(xs); return f.length ? Math.max(...f) : NaN; };
const posture = (F, ix = idx(F)) => mean([pct(ix.map(i => Math.abs(F[i].lean)), 0.75), pct(ix.map(i => F[i].shTilt), 0.75)]); // side lean + shoulder tilt
/** Step length in a lunge: feet apart front to back, or (no depth needed) the back knee dropping well below the front one. */
const splitOf = f => Math.max(Math.abs(f.leg[0].fwdPos - f.leg[1].fwdPos), Math.abs(f.leg[0].kneeY - f.leg[1].kneeY)) / f.leg[0].legLen;
/** Image height of hip over ankle while standing: the yardstick for jumps and calf raises (works with only the legs in the picture). */
const legH = F => pct(F.map(f => (f.g ? f.g[1] - f.g[0] : NaN)), 0.5) || 0.35;
const tempo = (F, reps) => { const iv = reps.slice(1).map((r, k) => (F[r.peak].t - F[reps[k].peak].t) / 1000); return iv.length >= 3 ? std(iv) / mean(iv) : NaN; };
const steady = (F, ix) => std(ix.map(i => F[i].headLat)) * 100;
/** Count reps on a 1-D signal: each time it rises above `hi` and falls back under `lo`. peak = the frame where it was highest. */
function cycles(sig, hi, lo) {
  const out = []; let cur = null;
  sig.forEach((v, i) => {
    if (!Number.isFinite(v)) return;
    if (!cur) { if (v > hi) cur = { start: i, peak: i }; return; }
    if (v > sig[cur.peak]) cur.peak = i;
    if (v < lo) { out.push({ ...cur, end: i }); cur = null; }
  });
  return out;
}
/** Reps on a signal, with thresholds set from this clip's own resting level and range, so a landmark that sits a little off
 *  for this person or camera doesn't hide every rep. floor = the smallest range that counts as doing the movement at all. */
function adaptive(sig, floor) {
  const b = pct(sig, 0.1), r = pct(sig, 0.9) - b;
  return Number.isFinite(r) && r >= floor ? cycles(sig, b + 0.6 * r, b + 0.3 * r) : [];
}
/** Frames from i up to ms later. */
const after = (F, i, ms) => idx(F, (f, j) => j >= i && f.t - F[i].t <= ms);

// ---------- the movements ----------
export const MOVES = {
  walk: {
    name: 'GOATA Walk', short: 'Walk', recordMs: 16000, min: 3, repWord: 'steps',
    how: 'Walk away from the camera, turn, and walk back.',
    setup: 'Start where your feet just show in the picture, back to the camera.',
    phases: [[0, 'Walk away', 'hips to feet in frame'], [0.45, 'Turn', 'easy'], [0.58, 'Walk back', 'toward camera']],
    rules: PILLARS,
  },
  jacks: {
    name: 'Jumping Jacks', short: 'Jumping jacks', recordMs: 12000, min: 4, repWord: 'jacks',
    how: 'Do 8 or more jumping jacks facing the camera. Hands meet overhead, feet come back under you.',
    setup: 'Face the camera, 3–4 m back, arms by your sides.',
    none: 'No jumping jacks seen. Do at least 4 full jacks: feet out wide, hands overhead, then back together.',
    phases: [[0, 'Jumping jacks', 'feet straight · knees out']],
    reps: F => ({ list: adaptive(F.map(f => f.width), 0.8) }),
    rules: {
      footAngle: rule('footAngle', 20), kneeTrack: rule('kneeTrack', 20), arch: rule('arch', 18),
      armReach: { label: 'Full Arm Reach', flaw: 'Arms not overhead', law: 'Corner (release)', unit: '×torso', weight: 14, band: [0, 0.8, 9, 9.1],
        cue: 'Reach all the way overhead every rep, hands meeting above your head.' },
      posture: rule('posture', 10), rhythm: rule('rhythm', 10),
      feetBack: { label: 'Feet Back Under You', flaw: 'Feet stay wide', law: 'Feet Straight', unit: '×hip', weight: 8, band: [0.1, 0.3, 1.3, 2.2],
        cue: 'Bring the feet all the way back under the hips between reps.' },
    },
    values: (F, { list }) => {
      const wide = idx(F, f => f.width > 1.6);
      return {
        footAngle: pct(both(F, 'fpa'), 0.5), kneeTrack: pct(both(F, 'valgus', wide), 0.75), arch: pct(both(F, 'arch'), 0.85),
        armReach: pct(list.map(r => maxOf(span(r).map(i => mean([F[i].leg[0].wristUp, F[i].leg[1].wristUp])))), 0.5),
        posture: posture(F), rhythm: tempo(F, list), feetBack: pct(F.map(f => f.width), 0.1),
      };
    },
  },
  jumps: {
    name: 'Vertical Jumps ×3', short: 'Jumps', recordMs: 10000, min: 2, repWord: 'jumps',
    how: 'Jump straight up 3 times, as high as you can. Land soft and quiet on both feet, knees out.',
    setup: 'Face the camera, 3–4 m back, with room above your head in the picture.',
    none: 'No jumps seen. Jump straight up 3 times with your legs and feet in the picture.',
    phases: [[0, 'Jump ×3', 'land soft · knees out']],
    reps: F => {
      if (F.filter(f => f.g).length < F.length * 0.8) return { list: [] }; // older app version: no jump-height data
      const ank = F.map(f => f.g?.[1] ?? NaN), base = pct(ank, 0.85), L = legH(F);
      const air = ank.map(a => (base - a) / L);
      return { list: cycles(air, 0.1, 0.03), air };
    },
    rules: {
      kneeTrack: rule('kneeTrack', 20, { cue: 'Land with the knees out over the pinky toes. Caving in on landing is the big one.' }),
      footAngle: rule('footAngle', 16), arch: rule('arch', 16),
      soft: { label: 'Soft Landing', flaw: 'Stiff landing', law: 'Back Chain Dominant', unit: '°', weight: 14, band: [3, 35, 90, 130],
        cue: 'Absorb the landing: hips back, knees bend, quiet feet.' },
      height: { label: 'Jump Height', flaw: 'Low jump', law: 'Back Chain Dominant', unit: '×leg', weight: 10, band: [0.03, 0.35, 9, 9.1], plaus: [0, 1.5],
        cue: 'Drive from the hips and jump as high as you can.' },
      even: { label: 'Both Feet Together', flaw: 'Uneven landing', law: 'Feet Straight', unit: '%', weight: 10, band: [-1e9, -1e9, 4, 14], plaus: [0, 50],
        cue: 'Both feet hit the ground at the same moment.' },
      posture: rule('posture', 8),
      count: { label: 'Three Jumps', flaw: 'Missing jumps', law: 'Head Control', unit: 'jumps', weight: 6, band: [0, 3, 99, 100], cue: 'Do all three jumps.' },
    },
    values: (F, { list, air }) => {
      const land = list.flatMap(r => after(F, r.end, 350));
      return {
        kneeTrack: pct(both(F, 'valgus', land), 0.75), footAngle: pct(both(F, 'fpa', land), 0.5), arch: pct(both(F, 'arch', land), 0.85),
        soft: pct(list.map(r => maxOf(after(F, r.end, 450).map(i => mean([F[i].leg[0].flex, F[i].leg[1].flex])))), 0.5),
        height: pct(list.map(r => air[r.peak]), 0.5),
        even: pct(list.map(r => (Math.abs(F[r.end].leg[0].y - F[r.end].leg[1].y) / F[r.end].leg[0].legLen) * 100), 0.5),
        posture: posture(F), count: list.length,
      };
    },
  },
  squat: {
    name: 'Bodyweight Squat', short: 'Squats', recordMs: 14000, min: 3, repWord: 'squats',
    how: 'Do 5 slow bodyweight squats facing the camera. Sit deep, knees out, heels down.',
    setup: 'Face the camera, 3–4 m back, feet about hip width.',
    none: 'No squats seen. Do at least 3 squats where your knees bend past 60°.',
    phases: [[0, 'Squat ×5', 'deep · knees out · heels down']],
    reps: F => ({ list: adaptive(F.map(f => mean([f.leg[0].flex, f.leg[1].flex])), 40) }),
    rules: {
      kneeTrack: rule('kneeTrack', 22), footAngle: rule('footAngle', 18), arch: rule('arch', 16),
      depth: { label: 'Squat Depth', flaw: 'Too shallow', law: 'Bow', unit: '°', weight: 14, band: [30, 85, 160, 175],
        cue: 'Sit all the way down, hips below knees if you can, chest up.' },
      heels: { label: 'Heels Down', flaw: 'Heels lifting', law: 'Inside Ankle Bone High', unit: '%', weight: 12, band: [-1e9, -1e9, 3, 9],
        cue: 'Keep the whole foot on the floor. Heels never lift.' },
      centered: { label: 'Centered', flaw: 'Shifting to one side', law: 'Bow', unit: '°', weight: 10, band: [-1e9, -1e9, 6, 16],
        cue: 'Sit straight down the middle. No shifting onto one leg.' },
      rhythm: rule('rhythm', 8),
    },
    values: (F, { list }) => {
      const flex = F.map(f => mean([f.leg[0].flex, f.leg[1].flex]));
      const bottom = list.flatMap(r => span(r).filter(i => flex[i] > flex[r.peak] * 0.7));
      return {
        kneeTrack: pct(both(F, 'valgus', bottom), 0.75), footAngle: pct(both(F, 'fpa'), 0.5), arch: pct(both(F, 'arch', bottom), 0.85),
        depth: pct(list.map(r => flex[r.peak]), 0.5), heels: pct(both(F, 'heel', bottom), 0.9) - pct(both(F, 'heel'), 0.2), // vs this player's own flat foot
        centered: pct(bottom.map(i => Math.abs(F[i].lean)), 0.9), rhythm: tempo(F, list),
      };
    },
  },
  balance: {
    name: 'One-Leg Balance', short: 'One-leg balance', recordMs: 14000, min: 30, repWord: 'frames on one leg',
    how: 'Stand on your left leg for 6 seconds, then switch to your right. Knee soft and out, hips level, head still.',
    setup: 'Face the camera, 3–4 m back.',
    none: 'No one-leg balance seen. Lift one foot off the floor and hold it, then switch.',
    phases: [[0, 'Left leg', 'lift your right foot · hold still'], [0.5, 'Switch', 'right leg · lift your left foot']],
    reps: F => {
      const lift = F.map(f => (f.leg[0].y - f.leg[1].y) / f.leg[0].legLen); // + = right foot higher, standing on the left
      const up = idx(F, (_, i) => Math.abs(lift[i]) > 0.1);
      return { list: [], count: up.length, up, stance: i => (lift[i] > 0 ? 0 : 1) };
    },
    rules: {
      kneeTrack: rule('kneeTrack', 20, { cue: 'Standing knee soft and out over the pinky toe.' }), arch: rule('arch', 18), footAngle: rule('footAngle', 14),
      pelvis: rule('pelvis', 14), steady: rule('steady', 14),
      hold: { label: 'Hold Time', flaw: 'Foot touching down', law: 'Head Control', unit: '%', weight: 12, band: [0.1, 0.65, 1, 1.01],
        cue: 'Keep the foot up the whole time on each side.' },
      sides: { label: 'Both Sides', flaw: 'Only one side', law: 'Bow', unit: 'share', weight: 8, band: [0, 0.3, 0.5, 0.51],
        cue: 'Switch halfway and hold the other leg just as long.' },
    },
    values: (F, { up, stance }) => {
      const onLeft = up.filter(i => stance(i) === 0), onRight = up.filter(i => stance(i) === 1);
      return {
        kneeTrack: pct(up.map(i => F[i].leg[stance(i)].valgus), 0.75),
        arch: pct(up.map(i => F[i].leg[stance(i)].arch), 0.85), footAngle: pct(up.map(i => F[i].leg[stance(i)].fpa), 0.5),
        pelvis: pct(up.map(i => F[i].pelvis), 0.6), steady: mean([steady(F, onLeft), steady(F, onRight)]),
        hold: up.length / F.length, sides: Math.min(onLeft.length, onRight.length) / (up.length || 1),
      };
    },
  },
  march: {
    name: 'High Knees', short: 'High knees', recordMs: 12000, min: 6, repWord: 'knee lifts',
    how: 'March on the spot facing the camera, driving each knee up to hip height, one leg then the other. Tall spine, standing foot straight.',
    setup: 'Face the camera, 3–4 m back.',
    none: 'No high knees seen. Lift each knee up toward hip height, at least 6 times.',
    phases: [[0, 'High knees', 'knees to hip height · stand tall']],
    reps: F => ({ list: [0, 1].flatMap(k => adaptive(F.map(f => f.leg[k].thighUp), 30)).sort((a, b) => a.peak - b.peak) }),
    rules: {
      kneeTrack: rule('kneeTrack', 18, { cue: 'Standing knee stays out over the pinky toe as the other leg lifts.' }),
      footAngle: rule('footAngle', 16), arch: rule('arch', 16),
      kneeHeight: { label: 'Knee Height', flaw: 'Low knees', law: 'Back Chain Dominant', unit: '°', weight: 16, band: [20, 65, 130, 150],
        cue: 'Drive the knee up to hip height every step.' },
      pelvis: rule('pelvis', 12), posture: rule('posture', 12), rhythm: rule('rhythm', 10),
    },
    values: (F, { list }) => {
      const lifting = idx(F, f => Math.max(f.leg[0].thighUp, f.leg[1].thighUp) > 30);
      const standLeg = f => (f.leg[0].thighUp > f.leg[1].thighUp ? 1 : 0);
      return {
        kneeTrack: pct(ofLeg(F, 'valgus', lifting, standLeg), 0.75), footAngle: pct(ofLeg(F, 'fpa', lifting, standLeg), 0.5),
        arch: pct(ofLeg(F, 'arch', lifting, standLeg), 0.85),
        kneeHeight: pct(list.map(r => Math.max(F[r.peak].leg[0].thighUp, F[r.peak].leg[1].thighUp)), 0.5),
        pelvis: pct(lifting.map(i => F[i].pelvis), 0.6), posture: posture(F), rhythm: tempo(F, list),
      };
    },
  },
  calf: {
    name: 'Calf Raise', short: 'Calf raises', recordMs: 12000, min: 4, repWord: 'raises',
    how: 'Rise up onto the balls of your feet and lower slowly, 6 times. Weight over the big toe, ankles stacked, legs long.',
    setup: 'Face the camera, 3–4 m back, feet straight and hip width.',
    none: 'No calf raises seen. Rise all the way onto the balls of your feet at least 4 times.',
    phases: [[0, 'Calf raise ×6', 'big toe · ankles stacked']],
    reps: F => {
      if (F.filter(f => f.g).length < F.length * 0.8) return { list: adaptive(F.map(f => mean([f.leg[0].heel, f.leg[1].heel])), 3) };
      const hip = F.map(f => f.g?.[0] ?? NaN), base = pct(hip, 0.85), L = legH(F);
      const rise = hip.map(h => (base - h) / L);
      return { list: adaptive(rise, 0.025), rise };
    },
    rules: {
      stack: { label: 'Ankle Bone High', flaw: 'Ankles rolling', law: 'Inside Ankle Bone High', unit: '%', weight: 24, band: [-1e9, -1e9, 2, 7],
        cue: 'Rise over the big toe. Ankles don’t roll in or out at the top.' },
      footAngle: rule('footAngle', 18),
      raise: { label: 'Raise Height', flaw: 'Barely rising', law: 'Back Chain Dominant', unit: '×leg', weight: 22, band: [0.008, 0.07, 1, 1.1],
        cue: 'Go all the way up onto the balls of your feet.' },
      steady: rule('steady', 18), rhythm: rule('rhythm', 10),
      longLegs: { label: 'Legs Long', flaw: 'Knees bending', law: 'Back Chain Dominant', unit: '°', weight: 8, band: [-1e9, -1e9, 22, 45],
        cue: 'Keep the legs long. The lift comes from the calves, not a knee bounce.' },
    },
    values: (F, { list, rise }) => {
      const sig = rise || F.map(f => mean([f.leg[0].heel, f.leg[1].heel])), base = pct(sig, 0.1);
      const top = list.flatMap(r => span(r).filter(i => sig[i] - base > (sig[r.peak] - base) * 0.6));
      return {
        stack: pct(both(F, 'arch', top).map(Math.abs), 0.85), footAngle: pct(both(F, 'fpa'), 0.5),
        raise: rise ? pct(list.map(r => rise[r.peak]), 0.5) : NaN, steady: steady(F, idx(F)), rhythm: tempo(F, list), longLegs: pct(both(F, 'flexRaw'), 0.85),
      };
    },
  },
  lunge: {
    name: 'Reverse Lunge', short: 'Lunges', recordMs: 16000, min: 4, repWord: 'lunges',
    how: 'Step back into a lunge and return, alternating legs, 6 times. Front knee out over the pinky toe, torso tall.',
    setup: 'Face the camera, 3–4 m back, with room to step back.',
    none: 'No lunges seen. Step back and bend both knees at least 4 times, alternating legs.',
    phases: [[0, 'Reverse lunges', 'alternate legs · front knee out']],
    reps: F => ({ list: adaptive(F.map(f => Math.min(f.leg[0].flex, f.leg[1].flex)), 35)
      .filter(r => splitOf(F[r.peak]) > 0.2) }),
    rules: {
      kneeTrack: rule('kneeTrack', 20, { cue: 'Front knee tracks out over the pinky toe. Never caving in.' }),
      footAngle: rule('footAngle', 14), arch: rule('arch', 12),
      depth: { label: 'Lunge Depth', flaw: 'Too shallow', law: 'Bow', unit: '°', weight: 12, band: [30, 75, 125, 150], cue: 'Sink until the front thigh is close to level.' },
      pelvis: rule('pelvis', 10),
      upright: { label: 'Stacked Torso', flaw: 'Leaning sideways', law: 'Head Control', unit: '°', weight: 8, band: [-1e9, -1e9, 6, 16], cue: 'Torso stays tall and centered over the hips.' },
      sides: { label: 'Both Legs', flaw: 'Only one leg', law: 'Bow', unit: 'ratio', weight: 12, band: [0, 0.5, 1, 1.01], cue: 'Alternate legs every rep.' },
      split: { label: 'Long Step', flaw: 'Short step', law: 'Bow', unit: '×leg', weight: 12, band: [0.05, 0.32, 2, 3], cue: 'Step back far enough that both knees bend to about 90°.' },
    },
    values: (F, { list }) => {
      const front = f => (f.leg[0].kneeY < f.leg[1].kneeY ? 0 : 1); // the back knee drops toward the floor
      const sig = F.map(f => Math.min(f.leg[0].flex, f.leg[1].flex));
      const bottom = list.flatMap(r => span(r).filter(i => sig[i] > sig[r.peak] * 0.75));
      const fronts = list.map(r => front(F[r.peak])), nL = fronts.filter(k => k === 0).length, nR = fronts.length - nL;
      return {
        kneeTrack: pct(ofLeg(F, 'valgus', bottom, front), 0.75), footAngle: pct(ofLeg(F, 'fpa', bottom, front), 0.5),
        arch: pct(ofLeg(F, 'arch', bottom, front), 0.85), depth: pct(list.map(r => F[r.peak].leg[front(F[r.peak])].flex), 0.5),
        pelvis: pct(bottom.map(i => F[i].pelvis), 0.6), upright: pct(bottom.map(i => Math.abs(F[i].lean)), 0.9),
        sides: Math.min(nL, nR) / (Math.max(nL, nR) || 1),
        split: pct(list.map(r => splitOf(F[r.peak])), 0.5),
      };
    },
  },
};
export const MOVE_IDS = Object.keys(MOVES);
export const moveName = id => MOVES[id]?.name ?? MOVES.walk.name;
export const randomMove = () => MOVE_IDS[Math.floor(Math.random() * MOVE_IDS.length)];

/** Score one clip of a movement. Same result shape as analyzeGait, plus `move` and `stats.reps`.
 *  requireMove: reject clips without enough reps (the live preview turns this off). */
export function analyzeMove(move, rawFrames, { requireMove = true } = {}) {
  const spec = MOVES[move];
  if (!spec) return { ok: false, code: 'bad_move', reason: 'Unknown movement.' };
  if (move === 'walk') {
    const a = analyzeGait(rawFrames, { requireWalk: requireMove });
    return a.ok ? { ...a, move, stats: { ...a.stats, reps: a.stats.steps } } : { ...a, move };
  }
  const frames = smooth(sanitizeFrames(rawFrames));
  const valid = frames.filter(legsOk);
  if (valid.length < 20) return { ...unreadable(frames, valid), move };
  const seg = (a, b) => pct(valid.map(f => len(sub(f.w[a], f.w[b]))), 0.9); // true lengths: the longest they look
  const ref = { thigh: [seg(I.lHip, I.lKn) || 0.42, seg(I.rHip, I.rKn) || 0.42], shin: [seg(I.lKn, I.lAn) || 0.42, seg(I.rKn, I.rAn) || 0.42] };
  const lat = unit(flat(valid.reduce((acc, f) => add(acc, unit(flat(sub(f.w[I.lHip], f.w[I.rHip])))), [0, 0, 0])));
  const F = valid.map(f => feat(f, lat, ref));
  // Bends are measured from this player's own standing reading, so landmark noise or a resting knee bend doesn't count as movement.
  F.forEach(f => f.leg.forEach(l => (l.flexRaw = l.flex)));
  for (const key of ['flex', 'thighUp']) for (const k of [0, 1]) {
    const base = pct(F.map(f => f.leg[k][key]), 0.1);
    if (F.length >= 60 && base <= 25) F.forEach(f => (f.leg[k][key] = Math.max(0, f.leg[k][key] - base)));
  }
  const ctx = spec.reps(F), count = ctx.count ?? ctx.list.length;
  if (requireMove && count < spec.min)
    return { ok: false, code: 'no_move', move, diag: { frames: frames.length, valid: valid.length, reps: count }, reason: spec.none };
  const values = spec.values(F, ctx);
  const { metrics, score, seen } = scoreRules(spec.rules, values, { require: requireMove });
  const confidence = confidenceOf(frames.length, valid.length, seen);
  return { ok: true, move, score, confidence, tier: formTier(score), metrics,
    stats: { frames: frames.length, validFrames: valid.length, reps: count, durationS: round((frames.at(-1).t - frames[0].t) / 1000, 1) } };
}
