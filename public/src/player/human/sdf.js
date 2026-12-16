/**
 * Signed distance primitives and smooth CSG for the procedural human (0.8).
 * Plain arrays, no three.js: the same code builds the body in the game and in
 * the Node tests (tools/human_render.mjs).
 *
 * A Shape is an ordered list of primitives. Each primitive is added (smooth
 * union, radius k) or carved out (smooth subtraction) in order, and carries a
 * `tag` (surface / colour region) and a `bone` (skinning).
 */

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const mix = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// --- tiny vector / quaternion helpers (arrays) ------------------------------
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

export function qAxis(axis, angle) {
  const n = norm(axis);
  const s = Math.sin(angle / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)];
}
export function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
export const qConj = (q) => [-q[0], -q[1], -q[2], q[3]];
export function qRot(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
export function qEuler(x, y, z) {
  // intrinsic XYZ (same as THREE.Euler default order)
  return qMul(qMul(qAxis([1, 0, 0], x), qAxis([0, 1, 0], y)), qAxis([0, 0, 1], z));
}

// --- primitives ----------------------------------------------------------------
// Each returns { d(p), box: [min, max] }. Boxes are loose bounds for culling.

/** Ellipsoid (approximate distance, good near the surface). q: rotation into world. */
export function ellipsoid(c, r, q = null) {
  const rmax = Math.max(r[0], r[1], r[2]);
  const rmin = Math.min(r[0], r[1], r[2]);
  const ix = 1 / r[0], iy = 1 / r[1], iz = 1 / r[2];
  const ix2 = ix * ix, iy2 = iy * iy, iz2 = iz * iz;
  // inverse rotation as a 3x3 matrix (rows), no allocation per call
  let m = null;
  if (q) {
    const [x, y, z, w] = qConj(q);
    m = [
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ];
  }
  const cx = c[0], cy = c[1], cz = c[2];
  return {
    kind: 'ellipsoid',
    d(p) {
      let x = p[0] - cx;
      let y = p[1] - cy;
      let z = p[2] - cz;
      if (m) {
        const X = m[0] * x + m[1] * y + m[2] * z;
        const Y = m[3] * x + m[4] * y + m[5] * z;
        const Z = m[6] * x + m[7] * y + m[8] * z;
        x = X; y = Y; z = Z;
      }
      const k0 = Math.sqrt(x * x * ix2 + y * y * iy2 + z * z * iz2);
      const k1 = Math.sqrt(x * x * ix2 * ix2 + y * y * iy2 * iy2 + z * z * iz2 * iz2);
      if (k1 < 1e-9) return -rmin;
      return (k0 * (k0 - 1)) / k1;
    },
    box: [sub(c, [rmax, rmax, rmax]), add(c, [rmax, rmax, rmax])],
  };
}

export const sphere = (c, r) => ({
  kind: 'sphere',
  d: (p) => {
    const x = p[0] - c[0], y = p[1] - c[1], z = p[2] - c[2];
    return Math.sqrt(x * x + y * y + z * z) - r;
  },
  box: [sub(c, [r, r, r]), add(c, [r, r, r])],
});

/** Round cone between a (radius ra) and b (radius rb): exact (Inigo Quilez). */
export function roundCone(a, b, ra, rb) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = ra - rb;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const m = Math.max(ra, rb);
  const sr = Math.sign(rr) * rr * rr;
  const ax = a[0], ay = a[1], az = a[2];
  return {
    kind: 'roundCone',
    a,
    b,
    ra,
    rb,
    d(p) {
      const px = p[0] - ax, py = p[1] - ay, pz = p[2] - az;
      const y = px * bax + py * bay + pz * baz;
      const z = y - l2;
      const xx = px * l2 - bax * y, xy = py * l2 - bay * y, xz = pz * l2 - baz * y;
      const x2 = xx * xx + xy * xy + xz * xz;
      const y2 = y * y * l2;
      const z2 = z * z * l2;
      const k = sr * x2;
      if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - rb;
      if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - ra;
      return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - ra;
    },
    box: [
      [Math.min(a[0], b[0]) - m, Math.min(a[1], b[1]) - m, Math.min(a[2], b[2]) - m],
      [Math.max(a[0], b[0]) + m, Math.max(a[1], b[1]) + m, Math.max(a[2], b[2]) + m],
    ],
  };
}

export const capsule = (a, b, r) => roundCone(a, b, r, r);

/** Rounded box: centre, half extents, corner radius, rotation. */
export function roundBox(c, h, rad, q = null) {
  const mx = Math.hypot(h[0], h[1], h[2]) + rad;
  let m = null;
  if (q) {
    const [x, y, z, w] = qConj(q);
    m = [
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ];
  }
  return {
    kind: 'roundBox',
    d(p) {
      let x = p[0] - c[0];
      let y = p[1] - c[1];
      let z = p[2] - c[2];
      if (m) {
        const X = m[0] * x + m[1] * y + m[2] * z;
        const Y = m[3] * x + m[4] * y + m[5] * z;
        const Z = m[6] * x + m[7] * y + m[8] * z;
        x = X; y = Y; z = Z;
      }
      const qx = Math.abs(x) - h[0];
      const qy = Math.abs(y) - h[1];
      const qz = Math.abs(z) - h[2];
      const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
      const o = Math.sqrt(ox * ox + oy * oy + oz * oz);
      return o + Math.min(Math.max(qx, Math.max(qy, qz)), 0) - rad;
    },
    box: [sub(c, [mx, mx, mx]), add(c, [mx, mx, mx])],
  };
}

/** Torus around `axis` through c (ring radius R, tube radius r). */
export function torus(c, axis, R, r) {
  const n = norm(axis);
  const m = R + r;
  return {
    kind: 'torus',
    d(p) {
      const vx = p[0] - c[0], vy = p[1] - c[1], vz = p[2] - c[2];
      const h = vx * n[0] + vy * n[1] + vz * n[2];
      const radial = Math.sqrt(Math.max(0, vx * vx + vy * vy + vz * vz - h * h));
      const a = radial - R;
      return Math.sqrt(a * a + h * h) - r;
    },
    box: [sub(c, [m, m, m]), add(c, [m, m, m])],
  };
}

/** Everything above y = h (negative inside). */
export const abovePlane = (h) => ({ kind: 'plane', d: (p) => h - p[1], box: [[-1e3, h, -1e3], [1e3, 1e3, 1e3]] });
/** Everything below y = h (negative inside). Shape.cut(belowPlane(0)) flattens a sole. */
export const belowPlane = (h) => ({ kind: 'plane', d: (p) => p[1] - h, box: [[-1e3, -1e3, -1e3], [1e3, h, 1e3]] });

// --- smooth CSG -------------------------------------------------------------------
export function smin(a, b, k) {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
export function smax(a, b, k) {
  return -smin(-a, -b, k);
}

/**
 * A shape: ordered primitives { prim, op: 'add'|'sub'|'cut', k, tag, bone }.
 * 'cut' intersects with the primitive's outside (hard), e.g. a flat sole.
 */
export class Shape {
  constructor() {
    this.items = [];
  }

  add(prim, { k = 0.01, tag = 'skin', bone = 0, weight = 1 } = {}) {
    this.items.push({ prim, op: 'add', k, tag, bone, weight });
    return this;
  }

  sub(prim, { k = 0.004 } = {}) {
    this.items.push({ prim, op: 'sub', k, tag: null, bone: -1 });
    return this;
  }

  /** Smoothly carve another Shape out of this one. */
  subShape(shape, { k = 0.003 } = {}) {
    const [min, max] = shape.bounds;
    this.items.push({ prim: { kind: 'shape', d: (p) => shape.eval(p), box: [min, max] }, op: 'sub', k, tag: null, bone: -1 });
    return this;
  }

  cut(prim) {
    this.items.push({ prim, op: 'cut', k: 0, tag: null, bone: -1 });
    return this;
  }

  /** Full evaluation over a subset of item indices (null = all). */
  eval(p, list = null) {
    let d = 1e9;
    const items = this.items;
    const n = list ? list.length : items.length;
    for (let j = 0; j < n; j++) {
      const it = items[list ? list[j] : j];
      const di = it.prim.d(p);
      if (it.op === 'add') d = smin(d, di, it.k);
      else if (it.op === 'sub') d = smax(d, -di, it.k);
      else d = Math.max(d, -di);
    }
    return d;
  }

  /** Distance to every 'add' item (for tags and skin weights), culled by box. */
  addDistances(p, margin = 0.06) {
    const out = [];
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.op !== 'add') continue;
      const b = it.prim.box;
      if (p[0] < b[0][0] - margin || p[1] < b[0][1] - margin || p[2] < b[0][2] - margin) continue;
      if (p[0] > b[1][0] + margin || p[1] > b[1][1] + margin || p[2] > b[1][2] + margin) continue;
      out.push([i, it.prim.d(p)]);
    }
    return out;
  }

  get bounds() {
    const min = [1e9, 1e9, 1e9];
    const max = [-1e9, -1e9, -1e9];
    for (const it of this.items) {
      if (it.op !== 'add') continue;
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], it.prim.box[0][a]);
        max[a] = Math.max(max[a], it.prim.box[1][a]);
      }
    }
    return [min, max];
  }
}
