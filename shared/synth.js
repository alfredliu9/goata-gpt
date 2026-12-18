// Procedural walker in MediaPipe world-landmark space (metres, hip-centred, y down).
// Used by tests (as fake input) and by the landing page (as the animated hero figure).

/** One pose at time t (s). face = body yaw (rad, π = facing away). good=false makes a sloppy walker. */
export function synthPose(t, { good = true, face = 0 } = {}) {
  const f = 0.9, ph = 2 * Math.PI * f * t;
  const yawOsc = (good ? 0.12 : 0.02) * Math.sin(ph);
  const rot = (x, z, a) => [x * Math.cos(a) - z * Math.sin(a), x * Math.sin(a) + z * Math.cos(a)];
  const P = (x, y, z, a) => { const [rx, rz] = rot(x, z, a); return [rx, y, rz, 0.95]; };
  const w = Array.from({ length: 33 }, () => [0, -0.6, 0, 0.9]);
  const drop = (good ? 0.012 : 0.05) * Math.sin(ph), sway = (good ? -0.03 : 0.07) * Math.sin(ph + 1); // good: head follows the stance foot
  const thighA = good ? 0.38 : 0.16, armA = good ? 0.22 : 0.02, fpa = ((good ? 2 : 22) * Math.PI) / 180, knIn = good ? 0 : 0.05;
  const pel = face + yawOsc, sho = face - (good ? 0.6 : -0.6) * yawOsc;
  for (const [left, sgn, ph0] of [[true, 1, 0], [false, -1, Math.PI]]) {
    const th = thighA * Math.sin(ph + ph0), lift = Math.max(0, Math.sin(ph + ph0 + 1)) * 0.06;
    const hx = sgn * 0.1, hy = sgn * drop;
    const kx = hx - sgn * knIn, ky = hy + 0.42 * Math.cos(th), kz = 0.42 * Math.sin(th);
    const ax = hx, ay = ky + 0.42 - lift, az = kz - 0.05;
    const fx = sgn * Math.sin(fpa) * 0.2, fz = Math.cos(fpa) * 0.2;
    const i = left ? { hip: 23, kn: 25, an: 27, he: 29, ft: 31, sh: 11, el: 13, wr: 15, ear: 7 } : { hip: 24, kn: 26, an: 28, he: 30, ft: 32, sh: 12, el: 14, wr: 16, ear: 8 };
    w[i.hip] = P(hx, hy, 0, pel); w[i.kn] = P(kx, ky, kz, pel); w[i.an] = P(ax, ay, az, pel);
    w[i.he] = P(ax + (good ? 0 : sgn * 0.035), ay + 0.05, az - 0.05, pel); w[i.ft] = P(ax + fx, ay + 0.06, az - 0.05 + fz, pel);
    const arm = (good ? -1 : 1) * armA * Math.sin(ph + ph0);
    w[i.sh] = P(sgn * 0.18 + sway, -0.5, 0, sho); w[i.el] = P(sgn * 0.2 + sway, -0.22, arm * 0.5, sho);
    w[i.wr] = P(sgn * 0.21 + sway, 0.02, arm, sho); w[i.ear] = P(sgn * 0.07 + sway, -0.66, good ? 0 : 0.09, sho);
  }
  w[0] = P(0, -0.62, 0.09, sho); // nose
  return w;
}

/** A full clip: walk away, turn, walk back. */
export function synthWalk({ good = true, seconds = 14, fps = 20, turnAt = 7 } = {}) {
  return Array.from({ length: seconds * fps }, (_, i) => {
    const t = i / fps;
    return { t: Math.round(t * 1000), w: synthPose(t, { good, face: t < turnAt ? Math.PI : 0 }) };
  });
}
