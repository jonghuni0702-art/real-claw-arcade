/**
 * One finger profile for BOTH the visible prong and its physics colliders
 * (0.7). Before, the prong was drawn along a curve but collided as two
 * straight boxes that sat up to 1.5 cm inside the visible metal, so the claw
 * touched prizes before it visibly did and slid over them.
 *
 * Finger-local frame: origin = hinge, +x = radially outward, +y = up, the
 * hinge axis is +z. Units: claw units (metres at claw scale 1), scaled by
 * fingerLength. The curve is the same centripetal Catmull-Rom that
 * THREE.CatmullRomCurve3 draws (ported here so tests can check the fit).
 */

// Control points at fingerLength 1: out, down, then an inward hook so the
// tips curl under a prize (the inner side is concave).
export const PROFILE = [
  [0, 0],
  [0.026, -0.05],
  [0.04, -0.104],
  [0.027, -0.147],
  [-0.012, -0.173],
];
export const TUBE_RADIUS = 0.0068; // visible prong radius (x 1.6 wide along z)
export const TIP_RADIUS = 0.01;
export const PIVOT_RADIUS = 0.032;
const COLLIDER_SEGMENTS = 6;

/** Same maths as THREE.CatmullRomCurve3 (centripetal), point at t in [0, 1]. */
export function curvePoint(points, t) {
  const l = points.length;
  const p = (l - 1) * t;
  let i = Math.floor(p);
  let w = p - i;
  if (w === 0 && i === l - 1) {
    i = l - 2;
    w = 1;
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const p0 = i > 0 ? points[i - 1] : add(sub(points[0], points[1]), points[0]);
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = i + 2 < l ? points[i + 2] : add(sub(points[l - 1], points[l - 2]), points[l - 1]);
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  let dt0 = d2(p0, p1) ** 0.25;
  let dt1 = d2(p1, p2) ** 0.25;
  let dt2 = d2(p2, p3) ** 0.25;
  if (dt1 < 1e-4) dt1 = 1;
  if (dt0 < 1e-4) dt0 = dt1;
  if (dt2 < 1e-4) dt2 = dt1;
  const out = [0, 0];
  for (let k = 0; k < 2; k++) {
    const x0 = p0[k], x1 = p1[k], x2 = p2[k], x3 = p3[k];
    let t1 = (x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1;
    let t2 = (x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2;
    t1 *= dt1;
    t2 *= dt1;
    const c0 = x1;
    const c1 = t1;
    const c2 = -3 * x1 + 3 * x2 - 2 * t1 - t2;
    const c3 = 2 * x1 - 2 * x2 + t1 + t2;
    out[k] = c0 + c1 * w + c2 * w * w + c3 * w * w * w;
  }
  return out;
}

/**
 * n+1 points along the curve at equal arc-length spacing (a chain of equal
 * segments hugs the curve far better than equal-t spacing).
 */
export function arcSamples(points, n) {
  const dense = [];
  for (let i = 0; i <= 400; i++) dense.push(curvePoint(points, i / 400));
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = cum[cum.length - 1];
  const out = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const target = (total * k) / n;
    while (j < cum.length - 2 && cum[j + 1] < target) j++;
    const f = (target - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]);
    out.push([dense[j][0] + (dense[j + 1][0] - dense[j][0]) * f, dense[j][1] + (dense[j + 1][1] - dense[j][1]) * f]);
  }
  return out;
}

/** Control points for a finger length factor. */
export function profile(length = 1) {
  return PROFILE.map(([x, y]) => [x * length, y * length]);
}

/**
 * Physics shapes of one finger (claw units, finger-local):
 *  - capsules along the visible curve (radius = the prong's half width),
 *  - a ball at the tip,
 *  - a rubber pad on the INNER side of the hook (high friction),
 * each with its lever (hinge -> shape centre) for the clamp-force maths.
 * Paddle fingers (2-finger claws) use wide boxes along the same curve.
 */
export function fingerColliders(length = 1, paddle = false) {
  const pts = profile(length);
  const samples = arcSamples(pts, COLLIDER_SEGMENTS);
  const dense = [];
  for (let i = 0; i <= 400; i++) dense.push(curvePoint(pts, i / 400));
  const halfWidth = paddle ? 0.028 : TUBE_RADIUS * 1.6;
  const shapes = [];
  for (let i = 0; i < COLLIDER_SEGMENTS; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    // Best-fit chord: shift the segment sideways to the middle of the curve's
    // bulge between its ends (halves the gap on bends)
    const nx = -dy / len;
    const ny = dx / len;
    let lo = 0;
    let hi = 0;
    for (const q of dense) {
      const along = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (len * len);
      if (along < 0 || along > 1) continue;
      const off = (q[0] - a[0]) * nx + (q[1] - a[1]) * ny;
      if (Math.hypot(q[0] - (a[0] + dx * along + nx * off), q[1] - (a[1] + dy * along + ny * off)) > 1e-6) continue;
      lo = Math.min(lo, off);
      hi = Math.max(hi, off);
    }
    const shift = (lo + hi) / 2;
    const c = [(a[0] + b[0]) / 2 + nx * shift, (a[1] + b[1]) / 2 + ny * shift];
    shapes.push({
      kind: paddle ? 'box' : 'capsule',
      shift,
      center: c,
      angle: Math.atan2(-dx, dy), // rotation about z that maps +y onto the segment
      halfLength: len / 2,
      radius: TUBE_RADIUS * 1.2, // the prong is 6.8 mm round, 10.9 mm wide: in between
      half: [TUBE_RADIUS, len / 2, halfWidth],
      lever: Math.hypot(c[0], c[1]),
      part: 'prong',
    });
  }
  const tip = samples[COLLIDER_SEGMENTS];
  shapes.push({ kind: paddle ? 'box' : 'ball', center: tip, angle: 0, radius: TIP_RADIUS, half: [TIP_RADIUS, TIP_RADIUS, halfWidth], lever: Math.hypot(tip[0], tip[1]), part: 'tip' });
  // Pad: on the inner (concave, upward-inward) face of the last stretch
  const a = samples[COLLIDER_SEGMENTS - 1];
  const dx = tip[0] - a[0];
  const dy = tip[1] - a[1];
  const len = Math.hypot(dx, dy);
  const nx = dy / len; // perpendicular pointing up/inward for this hook
  const ny = -dx / len;
  const inner = nx < 0 ? [nx, ny] : [-nx, -ny];
  const mid = [(a[0] + tip[0]) / 2 + inner[0] * TUBE_RADIUS * 1.1, (a[1] + tip[1]) / 2 + inner[1] * TUBE_RADIUS * 1.1];
  shapes.push({
    kind: 'box',
    center: mid,
    angle: Math.atan2(-dx, dy),
    half: [0.0035, len * 0.42, paddle ? halfWidth : 0.0105],
    lever: Math.hypot(mid[0], mid[1]),
    part: 'pad',
  });
  return { samples, shapes, tip, halfWidth };
}

/** Outermost reach of an open finger (for the claw's travel limits). */
export function openReach(length, openAngle) {
  const pts = [];
  for (let i = 0; i <= 20; i++) pts.push(curvePoint(profile(length), i / 20));
  const c = Math.cos(openAngle);
  const s = Math.sin(openAngle);
  let r = 0;
  for (const [x, y] of pts) r = Math.max(r, PIVOT_RADIUS + x * c - y * s + TIP_RADIUS);
  return r;
}

/** Lowest point of a closed finger below the hinge plane. */
export function closedDepth(length) {
  let d = 0;
  for (let i = 0; i <= 20; i++) d = Math.max(d, -curvePoint(profile(length), i / 20)[1]);
  return d + TIP_RADIUS;
}
