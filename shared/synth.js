// Procedural walker in MediaPipe world-landmark space (metres, hip-centred, y down).
// Used by tests (as fake input) and by the landing page (as the animated hero figure).

/** One pose at time t (s). face = body yaw (rad, π = facing away). good=false makes a sloppy walker. */
export function synthPose(t, { good = true, face = 0 } = {}) {
  const q = good === true ? 1 : good === false ? 0 : good, L = (x, y) => y + (x - y) * q;
  const f = 0.9, ph = 2 * Math.PI * f * t;
  const yawOsc = (L(0.12, 0.02)) * Math.sin(ph);
  const rot = (x, z, a) => [x * Math.cos(a) - z * Math.sin(a), x * Math.sin(a) + z * Math.cos(a)];
  const P = (x, y, z, a) => { const [rx, rz] = rot(x, z, a); return [rx, y, rz, 0.95]; };
  const w = Array.from({ length: 33 }, () => [0, -0.6, 0, 0.9]);
  const drop = (L(0.012, 0.05)) * Math.sin(ph), sway = (L(-0.03, 0.07)) * Math.sin(ph + 1); // good: head follows the stance foot
  const thighA = L(0.38, 0.16), armA = L(0.22, 0.02), fpa = ((L(2, 22)) * Math.PI) / 180, knIn = L(0, 0.05);
  const pel = face + yawOsc, sho = face - (L(0.6, -0.6)) * yawOsc;
  for (const [left, sgn, ph0] of [[true, 1, 0], [false, -1, Math.PI]]) {
    const th = thighA * Math.sin(ph + ph0), lift = Math.max(0, Math.sin(ph + ph0 + 1)) * 0.06;
    const hx = sgn * 0.1, hy = sgn * drop;
    const kx = hx - sgn * knIn, ky = hy + 0.42 * Math.cos(th), kz = 0.42 * Math.sin(th);
    const ax = hx, ay = ky + 0.42 - lift, az = kz - 0.05;
    const fx = sgn * Math.sin(fpa) * 0.2, fz = Math.cos(fpa) * 0.2;
    const i = left ? { hip: 23, kn: 25, an: 27, he: 29, ft: 31, sh: 11, el: 13, wr: 15, ear: 7 } : { hip: 24, kn: 26, an: 28, he: 30, ft: 32, sh: 12, el: 14, wr: 16, ear: 8 };
    w[i.hip] = P(hx, hy, 0, pel); w[i.kn] = P(kx, ky, kz, pel); w[i.an] = P(ax, ay, az, pel);
    w[i.he] = P(ax + (L(0, sgn) * 0.035), ay + 0.05, az - 0.05, pel); w[i.ft] = P(ax + fx, ay + 0.06, az - 0.05 + fz, pel);
    const arm = (L(-1, 1)) * armA * Math.sin(ph + ph0);
    w[i.sh] = P(sgn * 0.18 + sway, -0.5, 0, sho); w[i.el] = P(sgn * 0.2 + sway, -0.22, arm * 0.5, sho);
    w[i.wr] = P(sgn * 0.21 + sway, 0.02, arm, sho); w[i.ear] = P(sgn * 0.07 + sway, -0.66, L(0, 0.09), sho);
  }
  w[0] = P(0, -0.62, 0.09, sho); // nose
  return w;
}

/** A full clip: walk away, turn, walk back. */
export function synthWalk({ good = true, seconds = 14, fps = 20, turnAt = 7 } = {}) {
  return Array.from({ length: seconds * fps }, (_, i) => {
    const t = i / fps;
    const d = 1 + 0.4 * (t < turnAt ? t : Math.max(0, 2 * turnAt - t)), k = 0.45 / (0.6 + d * 0.4); // distance (m) -> leg size in the picture
    return { t: Math.round(t * 1000), w: synthPose(t, { good, face: t < turnAt ? Math.PI : 0 }), g: [0.5, 0.5 + k, 0.5 - k * 0.8] };
  });
}

// ---------- the other GOATA movements: a body facing the camera, posed frame by frame ----------
/** legs[k] (0 = left): thigh = forward pitch from hanging (rad), knee = knee bend (rad), abd = leg out to the side (rad),
 *  toeOut (rad), kneeIn / archIn (m, toward the midline), heelUp (0..1 onto the toes).
 *  arms[k] = 0 by your sides .. π overhead. drop = pelvis tilt (m), lean / sway = trunk / head side shift (m), hunch = head forward (m). */
export function standPose({ legs, arms = [0, 0], drop = 0, lean = 0, sway = 0, hunch = 0 }) {
  const w = Array.from({ length: 33 }, () => [0, -0.6, 0, 0.95]);
  const P = (x, y, z) => [x, y, z, 0.95];
  legs.forEach((g, k) => {
    const s = k === 0 ? 1 : -1, i = k === 0 ? { hip: 23, kn: 25, an: 27, he: 29, ft: 31, sh: 11, el: 13, wr: 15, ear: 7 } : { hip: 24, kn: 26, an: 28, he: 30, ft: 32, sh: 12, el: 14, wr: 16, ear: 8 };
    const { thigh = 0, knee = 0, abd = 0, toeOut = 0, kneeIn = 0, archIn = 0, heelUp = 0 } = g;
    const hip = [s * 0.1, s * drop, 0], ca = Math.cos(abd), sa = Math.sin(abd), sh = thigh - knee;
    const kn = [hip[0] + 0.42 * s * sa, hip[1] + 0.42 * ca * Math.cos(thigh), 0.42 * ca * Math.sin(thigh)];
    const an = [kn[0] + 0.42 * s * sa, kn[1] + 0.42 * ca * Math.cos(sh), kn[2] + 0.42 * ca * Math.sin(sh)];
    w[i.hip] = P(...hip); w[i.kn] = P(kn[0] - s * kneeIn, kn[1], kn[2]); w[i.an] = P(...an);
    w[i.he] = P(an[0] + s * archIn, an[1] + 0.05 - 0.04 * heelUp, an[2] - 0.05);
    w[i.ft] = P(an[0] + s * Math.sin(toeOut) * 0.2, an[1] + 0.06 + 0.07 * heelUp, an[2] - 0.05 + Math.cos(toeOut) * 0.2);
    const a = arms[k], shX = s * 0.18 + lean;
    w[i.sh] = P(shX, -0.5, hunch * 0.3); w[i.el] = P(shX + 0.3 * s * Math.sin(a), -0.5 + 0.3 * Math.cos(a), hunch * 0.3);
    w[i.wr] = P(shX + 0.58 * s * Math.sin(a), -0.5 + 0.58 * Math.cos(a), hunch * 0.3); w[i.ear] = P(s * 0.07 + lean + sway, -0.66, hunch);
  });
  w[0] = [sway + lean, -0.62, 0.09 + hunch, 0.95];
  return w;
}
const wave = (t, period, k = 0) => (1 - Math.cos((2 * Math.PI * t) / period + k * Math.PI)) / 2; // 0..1..0 once per period
const legs2 = (a, b = a) => [{ ...a }, { ...b }];

/** One clip of a GOATA movement. good=false = sloppy but still recognisable; still=true = standing there doing nothing. */
export function synthMove(move, { good = true, still = false, fps = 20 } = {}) {
  if (move === 'walk') return still ? synthWalk().map(f => ({ ...f, w: synthWalk()[10].w })) : synthWalk({ good });
  const q = good === true ? 1 : good === false ? 0 : good, L = (x, y) => y + (x - y) * q; // good: 0..1, 0.5 = an average mover
  const seconds = { jacks: 12, jumps: 10, squat: 14, balance: 14, march: 12, calf: 12, lunge: 16 }[move];
  const toe = L(0.03, 0.42), kin = L(0, 0.05), arch = L(0, 0.03);
  const frame = t => {
    if (still) return { w: standPose({ legs: legs2({ toeOut: toe }) }), air: 0 };
    switch (move) {
      case 'jacks': { const s = wave(t, 1.0); return { w: standPose({ legs: legs2({ abd: s * 0.35, toeOut: toe, kneeIn: kin * s, archIn: arch }), arms: [s * (L(Math.PI, 1.5)), s * (L(Math.PI, 1.5))], hunch: L(0, 0.05)}), air: 0.03 * Math.sin(Math.PI * s) }; }
      case 'jumps': {
        const jumps = [2, 4.5, 7], j = jumps.find(x => t >= x - 0.6 && t < x + 1.4);
        if (j == null) return { w: standPose({ legs: legs2({ toeOut: toe }) }), air: 0 };
        const dt = t - j, flight = 0.45;
        if (dt < 0) { const d = Math.sin((Math.PI * (dt + 0.6)) / 0.6) * 0.8; return { w: standPose({ legs: legs2({ thigh: d * 0.55, knee: d, toeOut: toe }) }), air: 0 }; }
        if (dt < flight) return { w: standPose({ legs: legs2({ toeOut: toe }) }), air: (L(0.14, 0.06)) * Math.sin((Math.PI * dt) / flight) };
        const d = (L(1.0, 0.15)) * Math.exp(-(dt - flight) / 0.25), uneven = L(0, 0.06) * Math.exp(-(dt - flight) / 0.1);
        return { w: standPose({ legs: [{ thigh: d * 0.55, knee: d, toeOut: toe, kneeIn: L(0, 0.06), archIn: arch }, { thigh: d * 0.55 + uneven, knee: d, toeOut: toe, kneeIn: L(0, 0.06), archIn: arch }] }), air: 0 };
      }
      case 'squat': { const s = wave(t, 2.8), k = s * (L(1.9, 1.1)); return { w: standPose({ legs: legs2({ thigh: k * 0.55, knee: k, toeOut: toe, kneeIn: kin * s, archIn: arch * s, heelUp: L(0, 0.6) * s }), lean: L(0, 0.05) * s }), air: 0 }; }
      case 'balance': {
        const lifted = t > 0.5 && t < 6 ? 1 : t > 7.5 && t < 13.5 ? 0 : -1; // which foot is up
        const up = { thigh: 0.7, knee: 1.4, toeOut: toe }, stand = { toeOut: toe, kneeIn: kin, archIn: arch };
        const legs = lifted < 0 ? legs2({ toeOut: toe }) : lifted === 1 ? [stand, up] : [up, stand];
        return { w: standPose({ legs, drop: q === 1 || lifted < 0 ? 0 : (lifted === 1 ? -0.03 : 0.03), sway: L(0, 0.04) * Math.sin(2 * Math.PI * 1.3 * t) }), air: 0 };
      }
      case 'march': {
        const lift = k => Math.max(0, Math.sin((2 * Math.PI * t) / 1.2 + k * Math.PI)) * (L(1.45, 0.9));
        const leg = k => (lift(k) > 0.05 ? { thigh: lift(k), knee: lift(k), toeOut: toe } : { toeOut: toe, kneeIn: kin, archIn: arch });
        return { w: standPose({ legs: [leg(0), leg(1)], drop: L(0, 0.025) * Math.sin((2 * Math.PI * t) / 1.2), hunch: L(0, 0.08)}), air: 0 };
      }
      case 'calf': { const s = wave(t, 1.8) * (L(1, 0.4)); return { w: standPose({ legs: legs2({ heelUp: s, toeOut: toe, archIn: L(0, -0.12) * s, knee: L(0, 0.5), thigh: L(0, 0.25)}), sway: L(0, 0.03) * Math.sin(2 * Math.PI * 0.9 * t) }), air: 0.03 * s }; }
      case 'lunge': {
        const s = wave(t, 3.2) * (L(1, 0.8)), frontLeft = Math.floor(t / 3.2) % 2 === 0 || q < 0.5;
        const front = { thigh: s * 1.4, knee: s * 1.4, toeOut: toe, kneeIn: kin * s, archIn: arch }, back = { thigh: -s * 0.2, knee: s * 1.6, toeOut: toe };
        return { w: standPose({ legs: frontLeft ? [front, back] : [back, front], lean: L(0, 0.06) * s, drop: L(0, 0.03) * s }), air: 0 };
      }
    }
  };
  return Array.from({ length: seconds * fps }, (_, i) => {
    const t = i / fps, { w, air } = frame(t);
    return { t: Math.round(t * 1000), w, g: [0.55 - air, 0.9 - air, 0.3 - air] };
  });
}
