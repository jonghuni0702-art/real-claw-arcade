import * as THREE from 'three';
import { rng } from './layout.js';
import { TILE, tileRect, STRAND_TILE } from './parkTextures.js';

/**
 * 2.9: procedural plant geometry in three levels of detail.
 *
 *  - hi:  bark tubes for trunk, limbs, branches and twigs; foliage as hundreds of small folded
 *         sprigs (a twig with its leaves, 0.3-0.7 m) gathered in clumps at the branch ends, with
 *         empty space between the clumps. Willows hang real strands (two crossed ribbons each,
 *         bent by gravity). Flower beds are modelled flowers (stem, two-layer cupped petals, centre).
 *  - mid: the same skeleton with fewer bark segments; each clump becomes a handful of leaf-cluster
 *         cards around its centre; fewer, shorter willow strands; simpler flowers.
 *  - lo:  one or two large cluster cards per clump (the earlier look, kept for far away and for the
 *         lake reflection).
 *
 * Per-vertex attributes used by the foliage shader (plantMaterial.js):
 *   aKind  0 bark (tiled atlas), 1 leaf card / sprig, 2 willow strand (tiled along v), 3 petal,
 *          4 plain green (flower stems / leaves, vertex colour only)
 *   aWind  x branch phase, y branch weight (how far out on its branch), z flutter, w hang (strands)
 *   aAO    occlusion: deep inside the crown / under it darker
 *   aCol   colour multiplier (petals, flower stems; white elsewhere)
 *   aBarkUv, aRect  tiled sampling inside the atlas (bark and strands)
 * Leaf normals are "volume" normals (out of the clump and the crown), so a crown shades like a
 * rounded mass instead of a pile of flat cards.
 */

const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const WHITE = [1, 1, 1];
const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

class Builder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.uv = [];
    this.buv = [];
    this.rect = [];
    this.wind = [];
    this.ao = [];
    this.kind = [];
    this.col = [];
    this.idx = [];
  }
  get count() {
    return this.pos.length / 3;
  }
  v(p, n, u, v, bu, bv, rect, w, ao, kind, col = WHITE) {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.buv.push(bu, bv);
    this.rect.push(rect[0], rect[1], rect[2], rect[3]);
    this.wind.push(w[0], w[1], w[2], w[3]);
    this.ao.push(ao);
    this.kind.push(kind);
    this.col.push(col[0], col[1], col[2]);
  }
  /**
   * Tapered tube through points. `wind(i)` -> [phase, weight] per ring; `ao(i)` per ring.
   * Bark tiles every 1.2 m around, 1.8 m along.
   */
  tube(pts, radii, sides, barkTile, wind, ao) {
    const r = tileRect(barkTile);
    const base = this.count;
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), P = new THREE.Vector3(), n = new THREE.Vector3();
    let len = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) len += pts[i].distanceTo(pts[i - 1]);
      T.subVectors(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
      if (i === 0) N.copy(Math.abs(T.y) < 0.9 ? UP : _a.set(1, 0, 0)).cross(T).normalize();
      else N.sub(_a.copy(T).multiplyScalar(N.dot(T))).normalize(); // parallel transport
      B.crossVectors(T, N);
      const circ = Math.max(0.3, 2 * Math.PI * radii[i]);
      const [ph, wt] = wind(i);
      const o = ao(i);
      for (let j = 0; j <= sides; j++) {
        const a = (j / sides) * Math.PI * 2;
        n.set(N.x * Math.cos(a) + B.x * Math.sin(a), N.y * Math.cos(a) + B.y * Math.sin(a), N.z * Math.cos(a) + B.z * Math.sin(a));
        P.copy(pts[i]).addScaledVector(n, radii[i]);
        // uv: an opaque bark texel (the shadow depth pass samples it without the tiling)
        this.v(P, n, r[0] + r[2] * 0.5, r[1] + r[3] * 0.5, ((j / sides) * circ) / 1.2, len / 1.8, r, [ph, wt, 0, 0], o, 0);
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const a = base + i * (sides + 1) + j, b = a + sides + 1;
        this.idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  /**
   * Folded sprig: midrib from `base` along `dir` (length L), half-width W along `side`; both halves
   * tilt up along `up` by `fold` (a shallow V). Volume normal `n`; tip flutters more than the base.
   */
  sprig(base, dir, side, up, L, W, fold, tile, n, ao, ph, wt) {
    const r = tileRect(tile);
    const b0 = this.count;
    const lift = Math.sin(fold) * W;
    const hw = Math.cos(fold) * W;
    const nl = _b.copy(n).addScaledVector(side, -0.1).normalize().clone(); // small fold shading (less glitter)
    const nr = _b.copy(n).addScaledVector(side, 0.1).normalize().clone();
    for (let k = 0; k < 2; k++) {
      const t = k;
      const c = _c.copy(base).addScaledVector(dir, L * t);
      const fl = 0.3 + 0.7 * t, o = Math.min(1, ao + 0.06 * t);
      // left edge, midrib, right edge
      this.v(_d.copy(c).addScaledVector(side, -hw).addScaledVector(up, lift), nl, r[0], r[1] + t * r[3], 0, 0, [0, 0, 0, 0], [ph, wt, fl, 0], o, 1);
      this.v(c, n, r[0] + 0.5 * r[2], r[1] + t * r[3], 0, 0, [0, 0, 0, 0], [ph, wt, fl, 0], o, 1);
      this.v(_d.copy(c).addScaledVector(side, hw).addScaledVector(up, lift), nr, r[0] + r[2], r[1] + t * r[3], 0, 0, [0, 0, 0, 0], [ph, wt, fl, 0], o, 1);
    }
    this.idx.push(b0, b0 + 3, b0 + 1, b0 + 1, b0 + 3, b0 + 4, b0 + 1, b0 + 4, b0 + 2, b0 + 2, b0 + 4, b0 + 5);
  }
  /** Flat card centred on `c` (or hanging from it when `anchorTop`). */
  card(c, right, up, w, h, tile, n, ao, ph, wt, anchorTop = false, hang = 0) {
    const r = tileRect(tile);
    const base = this.count;
    const oy = anchorTop ? -h : -h / 2;
    for (const [sx, sy, u, v] of [[-0.5, 0, 0, 0], [0.5, 0, 1, 0], [0.5, 1, 1, 1], [-0.5, 1, 0, 1]]) {
      _d.copy(c).addScaledVector(right, sx * w).addScaledVector(up, oy + sy * h);
      this.v(_d, n, r[0] + u * r[2], r[1] + v * r[3], 0, 0, [0, 0, 0, 0], [ph, wt, 0.5, hang ? hang * (1 - sy) : 0], ao, 1);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  /**
   * Ribbon along a curve (willow strand): `side(i)` gives the across vector, `width(i)` the width,
   * tiled willow-strand texture along the arc length. aWind.w = position along the strand (0..1).
   */
  ribbon(pts, side, width, n, ao, ph, wt) {
    const r = tileRect(TILE.willowStrand);
    const base = this.count;
    let len = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) len += pts[i].distanceTo(pts[i - 1]);
      const t = i / (pts.length - 1);
      const s = side(i), w = width(i);
      const o = ao(i);
      const nn = n(i);
      for (let k = 0; k < 2; k++) {
        _d.copy(pts[i]).addScaledVector(s, (k - 0.5) * w);
        // across: 0.002 .. 0.998 (fract() must not wrap at the edge); along: one tile per 0.7 m
        this.v(_d, nn, r[0] + (0.002 + k * 0.996) * r[2], r[1] + 0.5 * r[3], 0.002 + k * 0.996, len / STRAND_TILE.h, r, [ph, wt, 0.35, t], o, 2);
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = base + i * 2;
      this.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  /** Plain triangle fan / quad helpers for flowers (vertex colour only). */
  tri(p0, p1, p2, n, col, kind, ao, w) {
    const b = this.count;
    for (const p of [p0, p1, p2]) this.v(p, n, 0, 0, 0, 0, [0, 0, 0, 0], w, ao, kind, col);
    this.idx.push(b, b + 1, b + 2);
  }
  quad(p0, p1, p2, p3, n, col, kind, ao, w0, w1) {
    const b = this.count;
    this.v(p0, n, 0, 0, 0, 0, [0, 0, 0, 0], w0, ao, kind, col);
    this.v(p1, n, 0, 0, 0, 0, [0, 0, 0, 0], w0, ao, kind, col);
    this.v(p2, n, 0, 0, 0, 0, [0, 0, 0, 0], w1, ao, kind, col);
    this.v(p3, n, 0, 0, 0, 0, [0, 0, 0, 0], w1, ao, kind, col);
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aBarkUv', new THREE.Float32BufferAttribute(this.buv, 2));
    g.setAttribute('aRect', new THREE.Float32BufferAttribute(this.rect, 4));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.wind, 4));
    g.setAttribute('aAO', new THREE.Float32BufferAttribute(this.ao, 1));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(this.kind, 1));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.count > 65535) g.setIndex(new THREE.Uint32BufferAttribute(this.idx, 1));
    else g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * Species. h height, trunk radius, clear = height of the first limbs, crown envelope (radius,
 * centre height cy as a share of h, half-height ry), limbs / branches per limb, clump radius,
 * sprigs per clump (hi), sprig length, sprig tile, cluster tile (mid / lo cards).
 */
export const SPECIES = {
  zelkova: { variants: 3, h: 12, trunk: 0.3, clear: 2.6, shape: 'vase', crown: 6.0, cy: 0.66, ry: 3.6, limbs: 6, limbUp: [0.95, 1.2], branches: 5, clump: 1.35, sprigs: 42, sprig: 0.8, sprigTile: TILE.sprigZelkova, cluster: TILE.zelkova, bark: TILE.barkGeneric },
  oak: { variants: 3, h: 12.5, trunk: 0.32, clear: 3.2, shape: 'round', crown: 5.4, cy: 0.6, ry: 4.0, limbs: 5, limbUp: [0.6, 1.0], branches: 5, clump: 1.45, sprigs: 40, sprig: 0.9, sprigTile: TILE.sprigOak, cluster: TILE.oak, bark: TILE.barkGeneric },
  cherry: { variants: 3, h: 8, trunk: 0.22, clear: 1.9, shape: 'spread', crown: 4.8, cy: 0.62, ry: 2.5, limbs: 5, limbUp: [0.5, 0.9], branches: 5, clump: 1.2, sprigs: 36, sprig: 0.75, sprigTile: TILE.sprigZelkova, cluster: TILE.oak, bark: TILE.barkCherry, tint: [0.95, 1.05, 0.95] },
  willow: { h: 11, trunk: 0.36, clear: 2.4, shape: 'weep', crown: 5.8, cy: 0.62, ry: 3.4, limbs: 8, limbUp: [0.85, 1.2], branches: 3, clump: 1, sprigs: 0, sprig: 0, sprigTile: TILE.willowStrand, cluster: TILE.willow, bark: TILE.barkGeneric },
  pine: { variants: 3, h: 11, trunk: 0.24, clear: 5.0, shape: 'pine', crown: 3.8, cy: 0.76, ry: 2.4, limbs: 7, limbUp: [0.1, 0.55], branches: 3, clump: 1.2, sprigs: 36, sprig: 0.85, sprigTile: TILE.sprigPine, cluster: TILE.pine, bark: TILE.barkPine, lean: 0.18 },
  metaseq: { h: 21, trunk: 0.36, clear: 1.6, shape: 'cone', crown: 3.4, cy: 0.5, ry: 9, limbs: 24, limbUp: [-0.15, 0.2], branches: 2, clump: 1.0, sprigs: 22, sprig: 0.85, sprigTile: TILE.sprigMetaseq, cluster: TILE.metaseq, bark: TILE.barkCherry },
  ginkgo: { h: 11, trunk: 0.24, clear: 2.4, shape: 'column', crown: 2.7, cy: 0.6, ry: 4.2, limbs: 10, limbUp: [0.75, 1.15], branches: 2, clump: 1.0, sprigs: 30, sprig: 0.7, sprigTile: TILE.sprigGinkgo, cluster: TILE.ginkgo, bark: TILE.barkGeneric },
  azalea: { h: 1.0, shape: 'shrub', crown: 0.75, cy: 0.5, ry: 0.45, clump: 0.4, sprigs: 90, sprig: 0.19, sprigTile: TILE.sprigAzalea, cluster: TILE.azalea, bark: TILE.barkGeneric },
  boxwood: { h: 1.0, shape: 'shrub', crown: 0.6, cy: 0.5, ry: 0.45, clump: 0.34, sprigs: 90, sprig: 0.17, sprigTile: TILE.sprigBoxwood, cluster: TILE.boxwood, bark: TILE.barkGeneric },
  flowerbed: { variants: 4, h: 0.45, shape: 'flowers', crown: 0.55 },
};

/** Builds one plant variant: { hi, mid, lo, h, radius, trunk, shrub, small }. */
export function buildPlant(name, seed, dens = 1) {
  const S = SPECIES[name];
  const R = rng(seed * 7919 + name.length * 131);
  if (S.shape === 'flowers') return buildFlowers(S, R, seed);
  if (S.shape === 'weep') return buildWillow(S, R);
  const sk = S.shape === 'shrub' ? buildShrubSkeleton(S, R) : buildSkeleton(S, R);
  const hi = new Builder(), mid = new Builder(), lo = new Builder();
  // bark
  for (const br of sk.branches) {
    const nn = br.pts.length;
    const ring = (i) => [br.phase, br.w0 + (br.w1 - br.w0) * (i / (nn - 1))];
    const ao = (i) => br.ao0 + (br.ao1 - br.ao0) * (i / (nn - 1));
    const radii = br.pts.map((_, i) => br.r0 + (br.r1 - br.r0) * Math.pow(i / (nn - 1), 0.9));
    hi.tube(br.pts, radii, br.depth === 0 ? 10 : br.depth === 1 ? 6 : br.depth === 2 ? 4 : 3, S.bark, ring, ao);
    if (br.depth <= 2) {
      // mid: fewer rings and sides; no twigs
      const sel = br.depth === 0 ? [0, Math.floor(nn * 0.4), Math.floor(nn * 0.75), nn - 1] : [0, Math.floor(nn / 2), nn - 1];
      const ps = [...new Set(sel)].map((i) => br.pts[i]);
      const rs = [...new Set(sel)].map((i) => radii[i]);
      const m = ps.length;
      mid.tube(ps, rs, br.depth === 0 ? 7 : br.depth === 1 ? 4 : 3, S.bark, (i) => [br.phase, br.w0 + (br.w1 - br.w0) * (i / (m - 1))], (i) => br.ao0 + (br.ao1 - br.ao0) * (i / (m - 1)));
    }
    if (br.depth === 0 || (br.depth === 1 && sk.shrub === false && br.index < 3)) {
      const ps = [br.pts[0], br.pts[nn - 1]];
      lo.tube(ps, [radii[0], radii[nn - 1]], br.depth === 0 ? 5 : 3, S.bark, () => [br.phase, 0], () => 0.8);
    }
  }
  // foliage
  const C = sk.C, RR = sk.radii;
  const aoAt = (p, cl, u) => {
    const d = Math.hypot((p.x - C.x) / RR.x, (p.y - C.y) / RR.y, (p.z - C.z) / RR.z);
    const a1 = sstep(0.15, 1.0, d); // deep in the crown: dark
    const a2 = sstep(-0.95, 0.45, (p.y - C.y) / RR.y); // under the crown: darker
    const a3 = 0.62 + 0.38 * (0.5 + 0.5 * u.dot(cl.out)); // the inner side of a clump
    return Math.max(0.2, Math.min(1, 0.26 + 0.74 * a1 * (0.62 + 0.38 * a2) * a3));
  };
  const volN = (p, cl, out) => {
    _a.copy(p).sub(cl.c).multiplyScalar(1 / cl.r);
    _b.set((p.x - C.x) / (RR.x * RR.x), (p.y - C.y) / (RR.y * RR.y), (p.z - C.z) / (RR.z * RR.z)).normalize();
    return out.copy(_a).multiplyScalar(0.55).addScaledVector(_b, 0.5).addScaledVector(UP, 0.18).normalize();
  };
  const u = new THREE.Vector3(), p = new THREE.Vector3(), dir = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), n = new THREE.Vector3(), rnd = new THREE.Vector3();
  const randUnit = (v) => {
    const z = R() * 2 - 1, a = R() * Math.PI * 2, s = Math.sqrt(1 - z * z);
    return v.set(Math.cos(a) * s, z, Math.sin(a) * s);
  };
  for (const cl of sk.clumps) {
    const flat = cl.flat ?? 1;
    // hi: sprigs radiating out of the clump (biased to its outer side), twigs to them
    const ns = Math.max(4, Math.round(S.sprigs * dens * (cl.r / S.clump) ** 2)); // dens: fuller crowns on PC
    const twigEnds = [];
    for (let i = 0; i < ns; i++) {
      randUnit(u).addScaledVector(cl.out, 0.55).normalize();
      u.y *= flat;
      u.normalize();
      p.copy(cl.c).addScaledVector(u, cl.r * (0.3 + 0.7 * Math.cbrt(R())));
      randUnit(rnd);
      dir.copy(u).multiplyScalar(0.75).addScaledVector(rnd, 0.45).addScaledVector(UP, cl.droop ?? -0.12).normalize();
      if (S.shape === 'pine' || S.shape === 'cone') dir.y *= 0.45; // needle sprays lie flat
      dir.normalize();
      side.crossVectors(dir, randUnit(rnd)).normalize();
      up.crossVectors(side, dir).normalize();
      if (up.dot(UP) < 0) up.negate(); // the fold opens upward
      const L = S.sprig * (0.75 + R() * 0.5) * (cl.small ? 0.8 : 1);
      volN(p, cl, n);
      const ao = aoAt(p, cl, u);
      const base = _c.copy(p).addScaledVector(dir, -L * 0.35).clone();
      if (twigEnds.length < 6 && i % 3 === 0) twigEnds.push(base.clone());
      hi.sprig(base, dir, side, up, L, L * 0.38, 0.2 + R() * 0.25, S.sprigTile, n, ao, cl.phase, cl.w);
    }
    if (!sk.shrub) {
      // twig from the branch into the clump, then fine twigs out to some of the sprigs (leaves sit on wood)
      hi.tube([cl.from, cl.c.clone()], [0.016, 0.009], 3, S.bark, () => [cl.phase, cl.w], () => 0.72);
      for (const b of twigEnds) hi.tube([cl.c.clone(), b], [0.008, 0.004], 3, S.bark, () => [cl.phase, cl.w], () => 0.72);
    }
    // mid (Phase 1): fewer, larger folded sprigs instead of flat cluster cards: still 3D from any side
    const nm = Math.max(5, Math.round(S.sprigs * 0.34 * (cl.r / S.clump) ** 2));
    for (let i = 0; i < nm; i++) {
      randUnit(u).addScaledVector(cl.out, 0.55).normalize();
      u.y *= flat;
      u.normalize();
      p.copy(cl.c).addScaledVector(u, cl.r * (0.25 + 0.55 * Math.cbrt(R())));
      randUnit(rnd);
      dir.copy(u).multiplyScalar(0.75).addScaledVector(rnd, 0.45).addScaledVector(UP, -0.1).normalize();
      if (S.shape === 'pine' || S.shape === 'cone') dir.y *= 0.45;
      dir.normalize();
      side.crossVectors(dir, randUnit(rnd)).normalize();
      up.crossVectors(side, dir).normalize();
      if (up.dot(UP) < 0) up.negate();
      const L = S.sprig * (1.7 + R() * 0.5) * (cl.small ? 0.85 : 1);
      volN(p, cl, n);
      mid.sprig(_c.copy(p).addScaledVector(dir, -L * 0.35).clone(), dir, side, up, L, L * 0.42, 0.25, S.sprigTile, n, aoAt(p, cl, u), cl.phase, cl.w);
    }
    // lo: one big card (crossed for every second clump)
    if (!cl.skipLo) {
      const k = cl.index % 2 ? 1 : 2;
      for (let j = 0; j < k; j++) {
        const a = R() * Math.PI;
        const right = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
        const cu = new THREE.Vector3(-Math.sin(a) * 0.35, 1, Math.cos(a) * 0.35).normalize();
        if (j === 1) right.set(-Math.sin(a), 0, Math.cos(a));
        volN(cl.c, cl, n);
        const sz = cl.r * 2.3;
        lo.card(cl.c.clone(), right, cu, sz, sz * (flat < 1 ? 0.6 : 0.95), S.cluster, n.clone(), Math.max(0.55, aoAt(cl.c, cl, cl.out)), cl.phase, cl.w);
      }
    }
  }
  return { hi: hi.geometry(), mid: mid.geometry(), lo: lo.geometry(), h: S.h, radius: S.crown, trunk: S.trunk ?? 0, shrub: !!sk.shrub, small: !!sk.shrub };
}

/** Ray from o along d to the far side of the ellipsoid (C, radii). */
function toEnvelope(o, d, C, RR) {
  const ox = (o.x - C.x) / RR.x, oy = (o.y - C.y) / RR.y, oz = (o.z - C.z) / RR.z;
  const dx = d.x / RR.x, dy = d.y / RR.y, dz = d.z / RR.z;
  const a = dx * dx + dy * dy + dz * dz, b = 2 * (ox * dx + oy * dy + oz * dz), c = ox * ox + oy * oy + oz * oz - 1;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return 1;
  return Math.max(0.5, (-b + Math.sqrt(disc)) / (2 * a));
}

/** Trunk -> limbs -> branches, and the leaf clumps at their ends. */
function buildSkeleton(S, R) {
  const branches = [], clumps = [];
  const C = new THREE.Vector3(0, S.h * S.cy, 0), RR = new THREE.Vector3(S.crown, S.ry, S.crown);
  const cone = S.shape === 'cone', column = S.shape === 'column';
  // trunk with a little lean and bend, flared at the root
  const lean = (S.lean ?? 0.05) * (0.5 + R());
  const la = R() * Math.PI * 2;
  const trunkTop = cone || column ? S.h * 0.96 : S.clear + S.h * 0.12;
  const segs = 8;
  const tp = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const off = lean * Math.pow(t, 1.4) * trunkTop * 0.3 + (S.shape === 'pine' ? Math.sin(t * 3 + R()) * 0.25 : 0);
    tp.push(new THREE.Vector3(Math.cos(la) * off, t * trunkTop, Math.sin(la) * off));
  }
  const trunkR = (t) => S.trunk * (1.2 - 0.85 * t) * (1 + 0.45 * Math.max(0, 1 - t * 9)); // root flare
  branches.push({ pts: tp, r0: trunkR(0), r1: trunkR(1), depth: 0, phase: 0, w0: 0, w1: 0.05, ao0: 0.85, ao1: 0.68, index: 0 });
  const trunkAt = (y) => {
    const t = Math.min(1, Math.max(0, y / trunkTop)) * segs;
    const i = Math.min(segs - 1, Math.floor(t));
    return tp[i].clone().lerp(tp[i + 1], t - i);
  };
  const along = (pts, t) => {
    const f = t * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f));
    return pts[i].clone().lerp(pts[i + 1], f - i);
  };
  const golden = 2.39996;
  let az = R() * 6.28;
  let ci = 0;
  for (let l = 0; l < S.limbs; l++) {
    az += golden + (R() - 0.5) * 0.5;
    const y0 = cone || column ? S.clear + ((l + R() * 0.6) / S.limbs) * (trunkTop - S.clear) * 0.95 : S.clear + R() * (trunkTop - S.clear);
    const start = trunkAt(y0);
    const upA = S.limbUp[0] + R() * (S.limbUp[1] - S.limbUp[0]);
    const dir = new THREE.Vector3(Math.cos(az) * Math.cos(upA), Math.sin(upA), Math.sin(az) * Math.cos(upA)).normalize();
    let len;
    if (cone) len = (S.crown * (1 - (y0 - S.clear) / (S.h - S.clear)) + 0.4) * (0.8 + R() * 0.35);
    else len = toEnvelope(start, dir, C, RR) * (0.62 + R() * 0.18);
    const pts = [start];
    const n = 5;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const p = start.clone().addScaledVector(dir, len * t);
      if (S.shape === 'spread') p.y -= len * 0.16 * t * t;
      if (S.shape === 'vase' || S.shape === 'round') p.y += len * 0.08 * t * t;
      if (S.shape === 'pine') p.y += len * 0.12 * t * t; // tips turn up
      p.x += (R() - 0.5) * len * 0.08;
      p.z += (R() - 0.5) * len * 0.08;
      pts.push(p);
    }
    const r0 = S.trunk * (cone || column ? 0.22 : 0.5) * (0.8 + R() * 0.3);
    const phase = R() * 6.28;
    branches.push({ pts, r0, r1: r0 * 0.3, depth: 1, phase, w0: 0.05, w1: 0.45, ao0: 0.68, ao1: 0.8, index: l });
    // branches along the outer part of the limb
    const nb = S.branches;
    for (let b = 0; b < nb; b++) {
      const t = 0.32 + ((b + R() * 0.8) / nb) * 0.62;
      const base = along(pts, t);
      const bd = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(R() - 0.5, R() - 0.5, R() - 0.5)).normalize();
      const bdir = dir.clone().multiplyScalar(0.7).addScaledVector(bd, 0.75).addScaledVector(UP, cone ? 0 : S.shape === 'spread' ? 0.05 : 0.25).normalize();
      if (cone || S.shape === 'pine') bdir.y *= 0.4;
      bdir.normalize();
      const blen = cone ? len * 0.45 * (0.7 + R() * 0.5) : Math.min(len * 0.7, toEnvelope(base, bdir, C, RR) * (0.55 + R() * 0.3));
      const bp = [base];
      for (let i = 1; i <= 3; i++) {
        const q = base.clone().addScaledVector(bdir, (blen * i) / 3);
        if (S.shape === 'spread') q.y -= blen * 0.1 * (i / 3) ** 2;
        bp.push(q);
      }
      const br = r0 * (1 - 0.7 * t) * 0.6;
      const bph = phase + (R() - 0.5) * 1.2;
      const bw0 = 0.05 + 0.4 * t;
      branches.push({ pts: bp, r0: br, r1: br * 0.35, depth: 2, phase: bph, w0: bw0, w1: bw0 + 0.4, ao0: 0.72, ao1: 0.85, index: b });
      // clumps: one at the tip, one half way out (most branches)
      const tip = bp[3];
      const out = tip.clone().sub(C).setY((tip.y - C.y) * 0.5).normalize();
      const flat = S.shape === 'pine' || cone ? 0.45 : 1;
      clumps.push({ c: tip.clone().addScaledVector(out, S.clump * 0.25), r: S.clump * (0.8 + R() * 0.4), out, from: bp[2], phase: bph, w: bw0 + 0.45, flat, index: ci++ });
      if (R() < 0.85) {
        const m = bp[1].clone().lerp(bp[2], R());
        const o2 = m.clone().sub(C).setY((m.y - C.y) * 0.5).normalize();
        clumps.push({ c: m.clone().addScaledVector(o2, S.clump * 0.35), r: S.clump * (0.6 + R() * 0.3), out: o2, from: m, phase: bph, w: bw0 + 0.25, flat, small: true, index: ci++ });
      }
    }
    // the limb tip
    const lt = pts[n];
    const lo = lt.clone().sub(C).setY((lt.y - C.y) * 0.5).normalize();
    clumps.push({ c: lt.clone().addScaledVector(lo, S.clump * 0.3), r: S.clump * (0.85 + R() * 0.3), out: lo, from: pts[n - 1], phase, w: 0.55, flat: S.shape === 'pine' || cone ? 0.45 : 1, index: ci++ });
    // an inner clump in the shade (fills the crown from below and inside)
    if (!cone && R() < 0.85) {
      const m = along(pts, 0.45 + R() * 0.15);
      const o3 = m.clone().sub(C).normalize();
      clumps.push({ c: m.clone().addScaledVector(UP, 0.3), r: S.clump * 0.65, out: o3, from: m, phase, w: 0.25, flat: 1, small: true, skipLo: true, index: ci++ });
    }
  }
  // leader at the top (cone, column, pine)
  if (cone || column || S.shape === 'pine') {
    const top = tp[segs];
    clumps.push({ c: top.clone().addScaledVector(UP, 0.4), r: S.clump * 0.8, out: UP.clone(), from: tp[segs - 1], phase: 0, w: 0.2, flat: 1, index: ci++ });
  }
  return { branches, clumps, C, radii: RR, shrub: false };
}

/** Shrub: a few stems from the ground and leaf clumps filling a mound. */
function buildShrubSkeleton(S, R) {
  const branches = [], clumps = [];
  const C = new THREE.Vector3(0, S.h * S.cy, 0), RR = new THREE.Vector3(S.crown * 1.1, S.ry, S.crown * 1.1);
  const n = 6;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + R() * 0.6, rr = i === 0 ? 0 : S.crown * (0.35 + R() * 0.45);
    const c = new THREE.Vector3(Math.cos(a) * rr, C.y + (i === 0 ? S.ry * 0.3 : (R() - 0.35) * S.ry * 0.7), Math.sin(a) * rr);
    const out = c.clone().sub(C).add(new THREE.Vector3(0, 0.15, 0)).normalize();
    const from = new THREE.Vector3(c.x * 0.2, 0.02, c.z * 0.2);
    const ph = R() * 6.28;
    branches.push({ pts: [from, from.clone().lerp(c, 0.5).add(new THREE.Vector3(0, 0.05, 0)), c], r0: 0.018, r1: 0.008, depth: 3, phase: ph, w0: 0, w1: 0.2, ao0: 0.4, ao1: 0.6, index: i });
    clumps.push({ c, r: S.clump * (0.85 + R() * 0.35), out, from: c, phase: ph, w: 0.22, flat: 1, index: i });
  }
  return { branches, clumps, C, radii: RR, shrub: true };
}

/** Weeping willow: short trunk, arching limbs, secondary branches and hundreds of hanging strands. */
function buildWillow(S, R) {
  const hi = new Builder(), mid = new Builder(), lo = new Builder();
  const crownR = S.crown;
  // trunk
  const top = S.clear + 0.9;
  const lean = 0.06 + R() * 0.08, la = R() * 6.28;
  const tp = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    tp.push(new THREE.Vector3(Math.cos(la) * lean * t * t * 2, t * top, Math.sin(la) * lean * t * t * 2));
  }
  const tr = tp.map((_, i) => S.trunk * (1.25 - 0.35 * (i / 6)) * (1 + 0.5 * Math.max(0, 1 - (i / 6) * 6)));
  hi.tube(tp, tr, 10, S.bark, () => [0, 0], (i) => 0.8 - i * 0.03);
  mid.tube([tp[0], tp[3], tp[6]], [tr[0], tr[3], tr[6]], 7, S.bark, () => [0, 0], () => 0.75);
  lo.tube([tp[0], tp[6]], [tr[0], tr[6]], 5, S.bark, () => [0, 0], () => 0.8);
  const attach = []; // {p, w, phase, out}
  const curve = (start, dh, H, V, droop, n) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      pts.push(start.clone().addScaledVector(dh, H * t).addScaledVector(UP, V * t - droop * t * t));
    }
    return pts;
  };
  let az = R() * 6.28;
  for (let l = 0; l < S.limbs; l++) {
    az += 2.39996 + (R() - 0.5) * 0.4;
    const start = tp[6].clone().add(new THREE.Vector3(0, -R() * 0.5, 0));
    const upA = S.limbUp[0] + R() * (S.limbUp[1] - S.limbUp[0]);
    const L = 3.5 + R() * 1.0;
    const dh = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
    const H = L * Math.cos(upA) * 0.9, V = L * Math.sin(upA);
    const pts = curve(start, dh, H, V, V * 0.42, 6);
    const r0 = S.trunk * (0.38 + R() * 0.1);
    const ph = R() * 6.28;
    // the outermost limb segment stays leaf only (no bare arc tips against the sky)
    hi.tube(pts.slice(0, 6), pts.slice(0, 6).map((_, i) => r0 * (1 - 0.85 * (i / 6))), 7, S.bark, (i) => [ph, 0.05 + (i / 6) * 0.3], (i) => 0.62 + (i / 6) * 0.15);
    mid.tube([pts[0], pts[3], pts[6]], [r0, r0 * 0.65, r0 * 0.3], 4, S.bark, (i) => [ph, 0.05 + i * 0.15], () => 0.65);
    if (l < 4) lo.tube([pts[0], pts[6]], [r0, r0 * 0.3], 3, S.bark, () => [ph, 0], () => 0.7);
    for (let i = 1; i <= 6; i++) attach.push({ p: pts[i], w: 0.15 + i * 0.05, phase: ph, n: i < 3 ? 4 : 6, top: true });
    // leafy twigs along the upper limb: they clothe the limbs so no bare arcs show against the sky
    for (let i = 2; i <= 6; i++) {
      for (let k = 0; k < 6; k++) {
        const c = pts[i].clone().add(new THREE.Vector3((R() - 0.5) * 0.6, R() * 0.35, (R() - 0.5) * 0.6));
        const d = dh.clone().multiplyScalar(0.4 + R() * 0.5).add(new THREE.Vector3((R() - 0.5) * 1.2, 0.2 + R() * 0.7, (R() - 0.5) * 1.2)).normalize();
        const sd = new THREE.Vector3().crossVectors(d, new THREE.Vector3(R() - 0.5, R() - 0.5, R() - 0.5)).normalize();
        const up2 = new THREE.Vector3().crossVectors(sd, d).normalize();
        if (up2.y < 0) up2.negate();
        const nn = new THREE.Vector3(c.x, c.y - S.h * 0.55, c.z).normalize();
        const L = 0.8 + R() * 0.5;
        const o = 0.55 + 0.4 * sstep(1.0, crownR, Math.hypot(c.x, c.z));
        hi.sprig(c.clone().addScaledVector(d, -L * 0.3), d, sd, up2, L, L * 0.32, 0.25, TILE.willowStrand, nn, o, ph, 0.25 + i * 0.05);
        if (k < 2) mid.sprig(c.clone().addScaledVector(d, -L * 0.4), d, sd, up2, L * 1.4, L * 0.45, 0.25, TILE.willowStrand, nn, o, ph, 0.25 + i * 0.05);
      }
    }
    // secondary branches arching outward and down at the ends
    for (let b = 0; b < S.branches; b++) {
      const t = 0.35 + ((b + R() * 0.8) / S.branches) * 0.55;
      const base = pts[0].clone().lerp(pts[6], 0); // placeholder replaced below
      const f = t * 6, i0 = Math.min(5, Math.floor(f));
      base.copy(pts[i0]).lerp(pts[i0 + 1], f - i0);
      const turn = (R() < 0.5 ? -1 : 1) * (0.35 + R() * 0.55);
      const d2 = dh.clone().applyAxisAngle(UP, turn);
      const Lb = 1.8 + R() * 1.3;
      const bp = curve(base, d2, Lb * 0.9, Lb * (0.25 + R() * 0.2), Lb * 0.55, 4);
      const rb = r0 * (1 - 0.6 * t) * 0.45;
      const bph = ph + (R() - 0.5);
      hi.tube(bp, bp.map((_, i) => rb * (1 - 0.7 * (i / 4))), 4, S.bark, (i) => [bph, 0.2 + i * 0.08], () => 0.7);
      mid.tube([bp[0], bp[4]], [rb, rb * 0.3], 3, S.bark, () => [bph, 0.3], () => 0.7);
      for (let i = 1; i <= 4; i++) attach.push({ p: bp[i], w: 0.3 + i * 0.06, phase: bph, n: 4 });
    }
  }
  // strands, spread over the attachment points (outer ones longer: the curtain reaches low)
  const total = 1100;
  const per = attach.reduce((s, a) => s + a.n, 0);
  const side = new THREE.Vector3(), o = new THREE.Vector3(), nrm = new THREE.Vector3();
  let made = 0;
  for (const a of attach) {
    const count = Math.round((a.n / per) * total);
    for (let k = 0; k < count; k++, made++) {
      const s0 = a.p.clone().add(new THREE.Vector3((R() - 0.5) * 0.5, -R() * 0.2, (R() - 0.5) * 0.5));
      const rad = Math.hypot(s0.x, s0.z);
      o.set(s0.x, 0, s0.z).normalize();
      if (!isFinite(o.x)) o.set(1, 0, 0);
      o.applyAxisAngle(UP, (R() - 0.5) * 0.8);
      const outer = sstep(1.5, crownR, rad);
      const tipY = 0.55 + (1 - outer) * 1.4 + R() * 0.9;
      // strands from the upper limbs stay short (they clothe the top of the crown)
      const L = a.top && R() < 0.55 ? 0.7 + R() * 1.3 : Math.max(0.9, s0.y - tipY);
      const kick = 0.2 + R() * 0.35;
      // shoots first arch up and out over the limb, then fall (hides the limbs at the top of the crown)
      const upKick = a.top ? 0.35 + R() * 0.55 : 0.05 + R() * 0.2;
      const lat = new THREE.Vector3(-o.z, 0, o.x).multiplyScalar((R() - 0.5) * 0.4);
      const ph = R() * 6.28;
      const mk = (n) => {
        const pts = [];
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const rise = upKick * Math.sin(Math.PI * Math.min(1, t * 2.2));
          pts.push(s0.clone().addScaledVector(o, (kick + (a.top ? 0.35 : 0)) * Math.sin((t * Math.PI) / 2) * (1 - 0.25 * t)).addScaledVector(UP, rise - L * Math.pow(t, 1.25)).addScaledVector(lat, t * t));
        }
        return pts;
      };
      const aoS = (p) => 0.42 + 0.58 * sstep(0.2, 1.0, Math.hypot(p.x, p.z) / crownR) * (0.82 + 0.18 * Math.min(1, p.y / S.h + 0.3));
      const w0 = 0.15 + R() * 0.05;
      const width = (n) => (i) => w0 * (1 - 0.5 * (i / n));
      const tang = new THREE.Vector3().crossVectors(UP, o).normalize();
      const nOf = (pts) => (i) => nrm.copy(o).multiplyScalar(0.75).addScaledVector(UP, 0.25).addScaledVector(tang, (R() - 0.5) * 0.3).normalize().clone();
      const hiPts = mk(6);
      const aoH = (i) => aoS(hiPts[i]);
      hi.ribbon(hiPts, () => tang, width(6), nOf(hiPts), aoH, ph, a.w);
      hi.ribbon(hiPts, () => o, width(6), nOf(hiPts), aoH, ph, a.w);
      if (made % 3 === 0) {
        const mp = mk(3);
        mid.ribbon(mp, () => tang, width(3), nOf(mp), (i) => aoS(mp[i]), ph, a.w);
        mid.ribbon(mp, () => o, width(3), nOf(mp), (i) => aoS(mp[i]), ph, a.w);
      }
    }
  }
  // lo: hanging curtain cards around the crown
  for (let i = 0; i < 38; i++) {
    const a = (i / 38) * Math.PI * 2 + R() * 0.2, rr = crownR * (0.45 + R() * 0.5);
    const c = new THREE.Vector3(Math.cos(a) * rr, S.h * (0.62 + R() * 0.2), Math.sin(a) * rr);
    const right = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
    const nn = new THREE.Vector3(Math.cos(a), 0.3, Math.sin(a)).normalize();
    const h = c.y - (0.7 + R());
    lo.card(c, right, UP, 1.6 + R() * 0.6, h, TILE.willow, nn, 0.75, R() * 6.28, 0.4, true, 1);
  }
  return { hi: hi.geometry(), mid: mid.geometry(), lo: lo.geometry(), h: S.h, radius: crownR, trunk: S.trunk, shrub: false, small: false };
}

/** Flower bed clump (~1.1 m): modelled flowers of several kinds, leaves at the base. */
const FLOWER_KINDS = [
  { petals: 5, len: 0.034, wid: 0.5, cup: 0.35, col: [0.95, 0.42, 0.62], back: [0.98, 0.72, 0.8], eye: [0.95, 0.8, 0.25] }, // pink
  { petals: 8, len: 0.03, wid: 0.32, cup: 0.12, col: [0.97, 0.96, 0.92], back: [0.88, 0.9, 0.82], eye: [0.95, 0.75, 0.1] }, // white daisy
  { petals: 6, len: 0.032, wid: 0.45, cup: 0.55, col: [0.98, 0.78, 0.12], back: [0.95, 0.85, 0.45], eye: [0.55, 0.35, 0.08] }, // yellow
  { petals: 5, len: 0.028, wid: 0.55, cup: 0.45, col: [0.56, 0.38, 0.86], back: [0.72, 0.6, 0.9], eye: [0.95, 0.9, 0.55] }, // violet
  { petals: 6, len: 0.036, wid: 0.5, cup: 0.6, col: [0.92, 0.22, 0.2], back: [0.95, 0.5, 0.45], eye: [0.2, 0.12, 0.05] }, // red cup
];
function buildFlowers(S, R, seed) {
  const hi = new Builder(), mid = new Builder(), lo = new Builder();
  const green = [0.25, 0.42, 0.14], dark = [0.17, 0.3, 0.1];
  const kinds = [[0, 1, 3], [2, 4, 1], [0, 2, 3, 1], [4, 3, 1]][(seed - 1) % 4]; // Phase 1: 4 bed mixes
  const n = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3();
  const flower = (B, x, z, h, fk, petalsMul, twoLayer, ph) => {
    const top = new THREE.Vector3(x + (R() - 0.5) * 0.05, h, z + (R() - 0.5) * 0.05);
    // stem: two crossed thin quads
    const w = [ph, 0, 0, 0], wt = [ph, 0.35, 0.2, 0];
    for (const [sx, sz] of [[1, 0], [0, 1]]) {
      B.quad(new THREE.Vector3(x - sx * 0.004, 0, z - sz * 0.004), new THREE.Vector3(x + sx * 0.004, 0, z + sz * 0.004), new THREE.Vector3(top.x + sx * 0.003, top.y, top.z + sz * 0.003), new THREE.Vector3(top.x - sx * 0.003, top.y, top.z - sz * 0.003), n.set(sz, 0.4, sx).normalize(), green, 4, 0.75, w, wt);
    }
    // head facing up, tilted
    const tilt = new THREE.Vector3((R() - 0.5) * 0.9, 1, (R() - 0.5) * 0.9).normalize();
    const e1 = new THREE.Vector3().crossVectors(tilt, Math.abs(tilt.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
    const e2 = new THREE.Vector3().crossVectors(tilt, e1);
    const np = Math.max(4, Math.round(fk.petals * petalsMul));
    const L = fk.len * (0.85 + R() * 0.35);
    const rot = R() * 6.28;
    for (let i = 0; i < np; i++) {
      const ang = rot + (i / np) * Math.PI * 2;
      const dir = e1.clone().multiplyScalar(Math.cos(ang)).addScaledVector(e2, Math.sin(ang));
      const sd = e1.clone().multiplyScalar(-Math.sin(ang)).addScaledVector(e2, Math.cos(ang));
      const W = L * fk.wid;
      // cupped petal: base, two shoulders (lifted), tip (lifted more)
      const base = top.clone().addScaledVector(dir, 0.004);
      a.copy(top).addScaledVector(dir, L * 0.45).addScaledVector(sd, -W * 0.5).addScaledVector(tilt, L * fk.cup * 0.35);
      b.copy(top).addScaledVector(dir, L * 0.45).addScaledVector(sd, W * 0.5).addScaledVector(tilt, L * fk.cup * 0.35);
      c.copy(top).addScaledVector(dir, L).addScaledVector(tilt, L * fk.cup);
      const pn = tilt.clone().addScaledVector(dir, -fk.cup * 0.6).normalize();
      B.quad(base, a.clone(), c.clone(), b.clone(), pn, fk.col, 3, 0.95, wt, wt);
      if (twoLayer) {
        // underside layer 1.5 mm below: the petal has thickness and a paler back
        const off = pn.clone().multiplyScalar(-0.0015);
        B.quad(base.clone().add(off), b.clone().add(off), c.clone().add(off), a.clone().add(off), pn.clone().negate(), fk.back, 3, 0.85, wt, wt);
      }
    }
    // centre: a small raised disc
    const rr = L * 0.22;
    for (let i = 0; i < 5; i++) {
      const a0 = (i / 5) * 6.28, a1 = ((i + 1) / 5) * 6.28;
      B.tri(top.clone().addScaledVector(tilt, rr * 0.6), d.copy(top).addScaledVector(e1, Math.cos(a0) * rr).addScaledVector(e2, Math.sin(a0) * rr).clone(), top.clone().addScaledVector(e1, Math.cos(a1) * rr).addScaledVector(e2, Math.sin(a1) * rr), tilt, fk.eye, 3, 0.9, wt);
    }
  };
  const leafBlade = (B, x, z, ph) => {
    const ang = R() * 6.28, len = 0.12 + R() * 0.12, w = 0.018 + R() * 0.01;
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const p0 = new THREE.Vector3(x, 0.005, z), p2 = new THREE.Vector3(x + dx * len, len * 0.55, z + dz * len);
    const mid1 = new THREE.Vector3(x + dx * len * 0.5 - dz * w, len * 0.42, z + dz * len * 0.5 + dx * w);
    const mid2 = new THREE.Vector3(x + dx * len * 0.5 + dz * w, len * 0.42, z + dz * len * 0.5 - dx * w);
    B.quad(p0, mid1, p2, mid2, n.set(-dx * 0.3, 1, -dz * 0.3).normalize(), R() < 0.5 ? green : dark, 4, 0.7, [ph, 0, 0, 0], [ph, 0.2, 0.4, 0]);
  };
  for (let i = 0; i < 12; i++) {
    const rr = Math.sqrt(R()) * 0.5, an = R() * 6.28;
    const x = Math.cos(an) * rr, z = Math.sin(an) * rr;
    const fk = FLOWER_KINDS[kinds[(R() * kinds.length) | 0]];
    const h = 0.16 + R() * 0.26, ph = R() * 6.28;
    flower(hi, x, z, h, fk, 1, true, ph);
    if (i < 7) flower(mid, x, z, h, fk, 0.7, false, ph);
  }
  for (let i = 0; i < 12; i++) {
    const rr = Math.sqrt(R()) * 0.5, an = R() * 6.28, ph = R() * 6.28;
    leafBlade(hi, Math.cos(an) * rr, Math.sin(an) * rr, ph);
    if (i < 5) leafBlade(mid, Math.cos(an) * rr, Math.sin(an) * rr, ph);
  }
  // lo: the earlier crossed flower cards
  for (let k = 0; k < 2; k++) {
    const ang = (k * Math.PI) / 2;
    const right = new THREE.Vector3(Math.cos(ang), 0, Math.sin(ang));
    lo.card(new THREE.Vector3(0, 0, 0), right, UP, 1.1, 0.45, TILE.flowers, UP, 0.9, 0, 0.2, false);
  }
  // lift the card to stand on the ground
  const lg = lo.geometry();
  lg.translate(0, 0.225, 0);
  return { hi: hi.geometry(), mid: mid.geometry(), lo: lg, h: S.h, radius: S.crown, trunk: 0, shrub: true, small: true, flowers: true };
}
