/**
 * 2.4 Lake park — layout data and pure geometry helpers (no three.js objects).
 *
 * World axes: +z = north (out of the arcade's front door), -x = east (forest hill), +x = west (lawns).
 * The arcade floor is y = 0. Everything here is plain numbers so the terrain, paths, props and the
 * future fishing / NPC systems all read the same layout.
 */

export const PARK = {
  waterY: -1.0,
  bankY: -0.28,
  // terrain grid (heightfield collider + mesh)
  terrain: { x0: -280, x1: 240, z0: -40, z1: 470, step: 2.5 },
  // arcade building shell and the glass porch (wind lobby) in front of the door
  building: { x0: -22.2, x1: 14.4, z0: -10.4, z1: 10.4, height: 8.4 },
  porch: { x0: -1.75, x1: 1.75, z0: 10.4, z1: 13.0, height: 3.0 },
  door: { x0: -1.3, x1: 1.3, z: 13.0, height: 2.7 }, // outer doorway = the portal between the two scenes
  forecourt: { x0: -34, x1: 34, z0: 10.4, z1: 30 },
  plaza: { x: 0, z: 46, r: 18 },
  fountain: { x: 0, z: 46, r: 6.2 },
  lotus: { x: -3, z: 108, r: 7.5 }, // round "lotus" deck in the lake, reached by a pier
  pavilion: { x: -142, z: 206, r: 6 }, // hill-top pavilion (viewpoint)
  roads: [
    // [x0, z0, x1, z1] axis-aligned carriageways (sidewalks added around them)
    { x0: 150, x1: 164, z0: -40, z1: 470 }, // west road
    { x0: -280, x1: 240, z0: 412, z1: 426 }, // north road
  ],
};

// Lake shoreline control points (closed loop), south tip -> east side -> north -> west side.
const SHORE_CTRL = [
  [0, 80], [-24, 83], [-47, 94], [-63, 112], [-71, 140], [-70, 170], [-64, 192], [-70, 216], [-73, 244],
  [-62, 272], [-44, 298], [-30, 322], [-14, 340], [6, 346], [22, 334], [30, 312], [38, 290], [52, 270],
  [62, 250], [57, 232], [60, 210], [70, 186], [72, 156], [64, 124], [48, 100], [26, 87],
];

/** Closed centripetal Catmull-Rom through the control points, sampled evenly by arc length. */
export function closedSpline(ctrl, count) {
  const n = ctrl.length;
  const dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < 24; k++) dense.push(catmull(p0, p1, p2, p3, k / 24));
  }
  return resample(dense, count, true);
}

/** Open Catmull-Rom path through points, sampled every `spacing` metres. */
export function openSpline(ctrl, spacing) {
  const n = ctrl.length;
  const dense = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(n - 1, i + 2)];
    for (let k = 0; k < 16; k++) dense.push(catmull(p0, p1, p2, p3, k / 16));
  }
  dense.push(ctrl[n - 1].slice(0, 2));
  let len = 0;
  for (let i = 1; i < dense.length; i++) len += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
  return resample(dense, Math.max(2, Math.round(len / spacing) + 1), false);
}

function catmull(p0, p1, p2, p3, t) {
  // centripetal parameterisation (no loops / cusps on uneven spacing)
  const a = 0.5;
  const d01 = Math.pow(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), a) || 1e-4;
  const d12 = Math.pow(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), a) || 1e-4;
  const d23 = Math.pow(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]), a) || 1e-4;
  const t0 = 0, t1 = d01, t2 = t1 + d12, t3 = t2 + d23;
  const tt = t1 + (t2 - t1) * t;
  const out = [0, 0];
  for (let c = 0; c < 2; c++) {
    const A1 = ((t1 - tt) / (t1 - t0)) * p0[c] + ((tt - t0) / (t1 - t0)) * p1[c];
    const A2 = ((t2 - tt) / (t2 - t1)) * p1[c] + ((tt - t1) / (t2 - t1)) * p2[c];
    const A3 = ((t3 - tt) / (t3 - t2)) * p2[c] + ((tt - t2) / (t3 - t2)) * p3[c];
    const B1 = ((t2 - tt) / (t2 - t0)) * A1 + ((tt - t0) / (t2 - t0)) * A2;
    const B2 = ((t3 - tt) / (t3 - t1)) * A2 + ((tt - t1) / (t3 - t1)) * A3;
    out[c] = ((t2 - tt) / (t2 - t1)) * B1 + ((tt - t1) / (t2 - t1)) * B2;
  }
  return out;
}

function resample(pts, count, closed) {
  const seg = [];
  let total = 0;
  const m = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < m; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    seg.push(l);
    total += l;
  }
  const out = [];
  const step = total / (closed ? count : count - 1);
  let i = 0, acc = 0;
  for (let k = 0; k < count; k++) {
    const target = k * step;
    while (i < m - 1 && acc + seg[i] < target) acc += seg[i++];
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const f = seg[i] > 0 ? Math.min(1, (target - acc) / seg[i]) : 0;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

function signedArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Outward unit normals of a closed polygon. */
export function outwardNormals(poly) {
  const s = signedArea(poly) > 0 ? 1 : -1;
  return poly.map((_, i) => {
    const p = poly[(i - 1 + poly.length) % poly.length], q = poly[(i + 1) % poly.length];
    const tx = q[0] - p[0], tz = q[1] - p[1];
    const l = Math.hypot(tx, tz) || 1;
    return [(s * tz) / l, (-s * tx) / l];
  });
}

export function pointInPolygon(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px, ez = az + dz * t - pz;
  return { d: Math.sqrt(ex * ex + ez * ez), t };
}

/** Lake shoreline polygon (≈1 m spacing) + bounding box. */
export function makeShore() {
  const poly = closedSpline(SHORE_CTRL, 760);
  const normals = outwardNormals(poly);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of poly) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return { poly, normals, box: { x0, x1, z0, z1 } };
}

/**
 * Walk network. Each path: points [x, z], width, surface ('urethane' | 'paver' | 'trail' | 'deck'),
 * plus `kind` for NPC routing later. The loop path is derived from the shoreline (offset outward,
 * with a stretch that runs over the water as a boardwalk).
 */
export function makePaths(shore) {
  const { poly, normals } = shore;
  const N = poly.length;
  // offset outward per position along the shore (t = 0 south tip, 0.25 east, 0.5 north, 0.75 west)
  const offsetAt = (t) => {
    const k = (a, b, x) => Math.max(0, Math.min(1, (x - a) / (b - a)));
    let o = 8.5;
    o += (7.0 - 8.5) * k(0.08, 0.14, t) * (1 - k(0.40, 0.46, t)); // east: squeezed against the hill
    o += (12.5 - 8.5) * k(0.56, 0.62, t) * (1 - k(0.93, 0.98, t)); // west: lawns
    // north-west boardwalk: the loop steps out over the water
    const deck = k(0.535, 0.565, t) * (1 - k(0.66, 0.69, t));
    return o + (-4.2 - o) * deck;
  };
  const raw = [];
  for (let i = 0; i < N; i += 3) {
    const t = i / N;
    const o = offsetAt(t);
    raw.push([poly[i][0] + normals[i][0] * o, poly[i][1] + normals[i][1] * o]);
  }
  // smooth (concave bays pinch an offset curve)
  let loop = raw;
  for (let it = 0; it < 6; it++) {
    loop = loop.map((p, i) => {
      const a = loop[(i - 1 + loop.length) % loop.length], b = loop[(i + 1) % loop.length];
      return [p[0] * 0.5 + (a[0] + b[0]) * 0.25, p[1] * 0.5 + (a[1] + b[1]) * 0.25];
    });
  }
  loop = resample(loop, Math.round(perimeter(loop, true) / 2.0), true);
  loop.push(loop[0].slice()); // closed polyline

  // snap a link's end onto the loop (no gaps where walkways meet)
  const onLand = loop.map((q) => {
    if (pointInPolygon(poly, q[0], q[1])) return false;
    let m = Infinity;
    for (let i = 0; i < N; i += 4) m = Math.min(m, Math.hypot(poly[i][0] - q[0], poly[i][1] - q[1]));
    return m > 3;
  });
  const snap = ([x, z]) => {
    let best = null, bd = Infinity;
    for (let k = 0; k < loop.length; k++) {
      const q = loop[k];
      if (!onLand[k]) continue;
      const d = Math.hypot(q[0] - x, q[1] - z);
      if (d < bd) { bd = d; best = q; }
    }
    return [best[0], best[1]];
  };
  // east viewing deck: from the loop straight out over the water
  const eStart = snap([-80, 206]);
  let near = poly[0], nd = Infinity;
  for (const q of poly) {
    const d = Math.hypot(q[0] - eStart[0], q[1] - eStart[1]);
    if (d < nd) { nd = d; near = q; }
  }
  const ex = (near[0] - eStart[0]) / nd, ez = (near[1] - eStart[1]) / nd;
  const eEnd = [eStart[0] + ex * (nd + 10), eStart[1] + ez * (nd + 10)];

  const paths = [
    { id: 'loop', kind: 'loop', width: 3.6, surface: 'urethane', pts: loop, closed: true },
    // plaza -> loop (wide link) and the pier to the lotus deck
    { id: 'plaza-north', kind: 'link', width: 6, surface: 'paver', pts: openSpline([[0, 62], snap([0, 71])], 1.5) },
    { id: 'pier', kind: 'deck', width: 3.0, surface: 'deck', pts: openSpline([snap([0, 71]), [-1, 87], [-2.5, 101.5]], 1.5) },
    // west walkway through the lawns, with connectors to the loop
    {
      id: 'west-walk', kind: 'walk', width: 3.0, surface: 'paver',
      pts: openSpline([[17.5, 51], [40, 61], [74, 86], [98, 122], [108, 162], [106, 205], [99, 248], [86, 288], snap([62, 326])], 2),
    },
    { id: 'west-link-1', kind: 'link', width: 2.4, surface: 'paver', pts: openSpline([[107, 178], [95, 180], snap([82, 182])], 2) },
    { id: 'west-link-2', kind: 'link', width: 2.4, surface: 'paver', pts: openSpline([[101, 240], [89, 243], snap([76, 246])], 2) },
    { id: 'west-road', kind: 'link', width: 2.6, surface: 'paver', pts: openSpline([[107, 168], [128, 168], [147, 168]], 2) },
    // north exit to the road
    { id: 'north-exit', kind: 'link', width: 3.2, surface: 'paver', pts: openSpline([snap([6, 342]), [6, 370], [6, 409]], 2) },
    // forest trail over the hill and its pavilion
    {
      id: 'hill-trail', kind: 'trail', width: 2.2, surface: 'trail',
      pts: openSpline([snap([-80, 140]), [-95, 150], [-110, 168], [-122, 186], [-133, 198], [-142, 206], [-137, 227], [-123, 245], [-106, 260], snap([-80, 274])], 2),
    },
    // short spur from the east loop to a lakeside viewing deck
    { id: 'east-deck', kind: 'deck', width: 2.6, surface: 'deck', pts: openSpline([eStart, eEnd], 1.2) },
  ];
  return paths;
}

function perimeter(pts, closed) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (closed) l += Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
  return l;
}

/** Small seeded RNG (same as Textures.mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Value noise + fbm (deterministic, for terrain and placement). */
function hash2(x, z) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function vnoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x, z, oct = 4) {
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    s += amp * (vnoise(x * f, z * f) * 2 - 1);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return s / norm;
}

export const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Natural ground height before the lake, paths and paved areas are cut in. */
export function naturalHeight(x, z) {
  // east forest hill: a ridge with a varying crest, fading out at the south and north ends
  const e = smoothstep(-84, -140, x);
  const ridge = 22 + 6 * Math.sin(z * 0.018 + 1.3) + 3 * Math.sin(z * 0.043 + 0.4);
  const zfall = smoothstep(52, 120, z) * (1 - 0.45 * smoothstep(372, 440, z));
  let h = e * ridge * zfall;
  h += smoothstep(-185, -268, x) * 12 * zfall; // back ridge
  h += fbm(x / 38, z / 38, 4) * (0.6 + 3.2 * e);
  // gentle lawn undulation elsewhere
  h += fbm(x / 55 + 7.3, z / 55 - 2.1, 3) * 0.45 * (1 - e);
  // the south strip (arcade row, forecourt, plaza) sits at the arcade's floor level
  const south = 1 - smoothstep(66, 90, z);
  return h * (1 - south) + 0 * south;
}
