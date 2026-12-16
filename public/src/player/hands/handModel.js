/**
 * 1.3: a first-person hand, built procedurally (no model file to download).
 *
 * Signed-distance shapes (the same toolkit as the 0.8 body: player/human/sdf.js)
 * are meshed with Surface Nets, painted per vertex (skin tones, palm, knuckles,
 * joint creases, palm lines, nails with lunula and free edge) and skinned to a
 * 16-bone rig: wrist + 3 bones for each finger and the thumb.
 *
 * Canonical RIGHT hand, hand frame (metres): x = towards the fingers, y = back
 * of the hand (dorsal), z = x × y (the thumb is on −z). The left hand is the
 * same mesh mirrored in z (with the triangle winding flipped).
 *
 * Pure JS, no three.js: runs in a Web Worker, on the main thread or in Node.
 */
import { Shape, roundCone, roundBox, ellipsoid, sphere, add, sub, scale, norm, cross, dot, len, mix, clamp, smoothstep, qFromBasis } from './handMath.js';
import { meshShape } from '../human/mesher.js';

// --- skeleton -------------------------------------------------------------------
// knuckle (MCP) positions, fan angle about y, phalanx lengths, radii at the joints
export const FINGERS = [
  { name: 'index', mcp: [0.086, 0.002, -0.025], fan: -0.07, len: [0.041, 0.024, 0.02], rad: [0.0094, 0.0084, 0.0077, 0.0068] },
  { name: 'middle', mcp: [0.09, 0.003, -0.0055], fan: 0.0, len: [0.045, 0.028, 0.021], rad: [0.0099, 0.0089, 0.008, 0.0071] },
  { name: 'ring', mcp: [0.0855, 0.0015, 0.0125], fan: 0.065, len: [0.042, 0.027, 0.021], rad: [0.0092, 0.0083, 0.0075, 0.0067] },
  { name: 'pinky', mcp: [0.077, -0.001, 0.0295], fan: 0.15, len: [0.033, 0.02, 0.019], rad: [0.0081, 0.0073, 0.0067, 0.006] },
];
export const THUMB = {
  name: 'thumb',
  cmc: [0.018, -0.009, -0.019],
  dirs: [norm([0.74, -0.34, -0.56]), norm([0.86, -0.24, -0.42]), norm([0.91, -0.17, -0.34])],
  len: [0.043, 0.031, 0.026],
  rad: [0.0128, 0.0108, 0.0097, 0.0086],
};
const PALM_N = [0, -1, 0];

/**
 * Bones in bind pose (hand frame). Each: name, parent index, position, rotation (quaternion, local
 * x = along the bone), flex axis (in the bone's own frame: a positive angle bends towards the palm),
 * spread axis.
 */
export function handSkeleton() {
  const bones = [{ name: 'wrist', parent: -1, pos: [0, 0, 0], q: [0, 0, 0, 1], flex: [0, 0, -1], spread: [0, 1, 0] }];
  const qConjRot = (q, v) => qRot([-q[0], -q[1], -q[2], q[3]], v);
  for (const F of FINGERS) {
    const dir = norm([Math.cos(F.fan), 0, Math.sin(F.fan)]);
    let p = F.mcp;
    let parent = 0;
    for (let i = 0; i < 3; i++) {
      const q = qFromBasis(dir, [0, 1, 0]);
      const kWorld = norm(cross(dir, PALM_N)); // rotating about dir × palm-normal bends towards the palm
      bones.push({ name: `${F.name}${i + 1}`, parent, pos: p, q, flex: qConjRot(q, kWorld), spread: qConjRot(q, [0, 1, 0]), len: F.len[i], rad: F.rad[i] });
      parent = bones.length - 1;
      p = add(p, scale(dir, F.len[i]));
    }
    bones.push({ name: `${F.name}Tip`, parent, pos: p, q: qFromBasis(dir, [0, 1, 0]), flex: [0, 0, -1], spread: [0, 1, 0], tip: true });
  }
  let p = THUMB.cmc;
  let parent = 0;
  for (let i = 0; i < 3; i++) {
    const dir = THUMB.dirs[i];
    const up = norm(cross(cross(dir, [0, 1, 0]), dir)); // as dorsal as the thumb allows
    const q = qFromBasis(dir, dot(up, [0, 1, 0]) < 0 ? scale(up, -1) : up);
    // the thumb bends across the palm, towards the index / little finger side
    const kWorld = norm(cross(dir, norm([0.15, -0.65, 0.75])));
    bones.push({ name: `thumb${i + 1}`, parent, pos: p, q, flex: qConjRot(q, kWorld), spread: qConjRot(q, norm([0.2, 1, 0.3])), len: THUMB.len[i], rad: THUMB.rad[i] });
    parent = bones.length - 1;
    p = add(p, scale(dir, THUMB.len[i]));
  }
  bones.push({ name: 'thumbTip', parent, pos: p, q: qFromBasis(THUMB.dirs[2], [0, 1, 0]), flex: [0, 0, -1], spread: [0, 1, 0], tip: true });
  bones.push({ name: 'palm', parent: 0, pos: [0.05, -0.013, 0.0], q: [0, 0, 0, 1], flex: [0, 0, -1], spread: [0, 1, 0], tip: true });
  return bones;
}

// --- shape ------------------------------------------------------------------------
function handShape(bones) {
  const s = new Shape();
  const B = (n) => bones.findIndex((b) => b.name === n);
  const W = B('wrist');
  // wrist stump (the sleeve / forearm is a separate mesh) and palm
  s.add(roundCone([-0.035, 0.0, 0.001], [0.006, 0.0, 0.001], 0.025, 0.027), { k: 0.012, tag: 'skin', bone: W });
  s.add(roundBox([0.044, -0.0005, 0.002], [0.036, 0.0075, 0.03], 0.009), { k: 0.012, tag: 'skin', bone: W });
  s.add(ellipsoid([0.046, 0.0035, 0.003], [0.044, 0.0125, 0.037]), { k: 0.01, tag: 'skin', bone: W }); // back of the hand
  s.add(ellipsoid([0.03, -0.01, -0.019], [0.03, 0.0125, 0.017]), { k: 0.012, tag: 'palm', bone: B('thumb1') }); // thenar pad
  s.add(ellipsoid([0.044, -0.0095, 0.025], [0.035, 0.0095, 0.013]), { k: 0.012, tag: 'palm', bone: W }); // hypothenar
  s.add(ellipsoid([0.076, -0.0085, 0.002], [0.017, 0.008, 0.034]), { k: 0.01, tag: 'palm', bone: W }); // pads under the knuckles
  // fingers: phalanges, joint knuckles, finger pads, nails
  for (const F of FINGERS) {
    const b1 = B(`${F.name}1`);
    const chain = [bones[b1].pos, bones[b1 + 1].pos, bones[b1 + 2].pos, bones[b1 + 3].pos];
    const dir = norm(sub(chain[1], chain[0]));
    s.add(sphere(add(F.mcp, [0.001, 0.0055, 0]), F.rad[0] * 0.98), { k: 0.008, tag: 'knuckle', bone: W });
    for (let i = 0; i < 3; i++) {
      const a = chain[i];
      const b = chain[i + 1];
      const ra = F.rad[i];
      const rb = F.rad[i + 1];
      s.add(roundCone(a, i === 2 ? sub(b, scale(dir, rb * 0.55)) : b, ra, rb * (i === 2 ? 0.92 : 1)), { k: i === 0 ? 0.007 : 0.0025, tag: i === 2 ? 'tip' : 'skin', bone: b1 + i });
      if (i > 0) s.add(sphere(add(a, [0, ra * 0.12, 0]), ra * 1.04), { k: 0.003, tag: 'joint', bone: b1 + i });
      // fleshy pad on the palm side of each phalanx
      const mid = add(scale(add(a, b), 0.5), [0, -ra * 0.32, 0]);
      s.add(ellipsoid(mid, [F.len[i] * 0.4, ra * 0.62, ra * 0.8], qFromBasis(dir, [0, 1, 0])), { k: 0.004, tag: i === 2 ? 'tip' : 'skin', bone: b1 + i });
    }
    // nail plate on the distal phalanx
    const dl = F.len[2];
    const nc = add(add(chain[2], scale(dir, dl * 0.62)), [0, F.rad[2] * 0.83, 0]);
    s.add(roundBox(nc, [dl * 0.33, 0.0008, F.rad[2] * 0.68], 0.0012, qFromBasis(dir, [0, 1, 0])), { k: 0.0016, tag: 'nail', bone: b1 + 2 });
  }
  // thumb
  const t1 = B('thumb1');
  const tc = [bones[t1].pos, bones[t1 + 1].pos, bones[t1 + 2].pos, bones[t1 + 3].pos];
  for (let i = 0; i < 3; i++) {
    const dir = THUMB.dirs[i];
    s.add(roundCone(tc[i], i === 2 ? sub(tc[i + 1], scale(dir, THUMB.rad[3] * 0.5)) : tc[i + 1], THUMB.rad[i], THUMB.rad[i + 1] * (i === 2 ? 0.93 : 1)), { k: i === 0 ? 0.012 : 0.003, tag: i === 2 ? 'tip' : 'skin', bone: t1 + i });
    if (i > 0) s.add(sphere(tc[i], THUMB.rad[i] * 1.04), { k: 0.003, tag: 'joint', bone: t1 + i });
  }
  const td = THUMB.dirs[2];
  const tUp = norm(cross(cross(td, [0, 1, 0]), td));
  const tnc = add(add(tc[2], scale(td, THUMB.len[2] * 0.6)), scale(dot(tUp, [0, 1, 0]) < 0 ? scale(tUp, -1) : tUp, THUMB.rad[2] * 0.82));
  s.add(roundBox(tnc, [THUMB.len[2] * 0.32, 0.0008, THUMB.rad[2] * 0.7], 0.0012, qFromBasis(td, dot(tUp, [0, 1, 0]) < 0 ? scale(tUp, -1) : tUp)), { k: 0.0016, tag: 'nail', bone: t1 + 2 });
  // web between thumb and index
  s.add(ellipsoid([0.05, -0.002, -0.03], [0.022, 0.006, 0.01]), { k: 0.012, tag: 'skin', bone: t1 });
  return s;
}

// --- paint ------------------------------------------------------------------------
const lin = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255].map((v) => {
  v /= 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const SKIN = lin(0xd9a283);
const SKIN_PALM = lin(0xe6b096);
const SKIN_RED = lin(0xd98a78);
const NAIL = lin(0xe3ada0);
const NAIL_TIP = lin(0xf1ddd2);
const LUNULA = lin(0xeac3b6);

function hash(x, y, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(p, f) {
  const x = p[0] * f, y = p[1] * f, z = p[2] * f;
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const tx = x - xi, ty = y - yi, tz = z - zi;
  const s = (t) => t * t * (3 - 2 * t);
  let v = 0;
  for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
    const w = (i ? s(tx) : 1 - s(tx)) * (j ? s(ty) : 1 - s(ty)) * (k ? s(tz) : 1 - s(tz));
    v += w * hash(xi + i, yi + j, zi + k);
  }
  return v;
}

// palm lines (heart, head, life) as polylines in the palm's x/z plane
const PALM_LINES = [
  [[0.068, 0.034], [0.07, 0.015], [0.066, -0.004], [0.06, -0.018]],
  [[0.056, -0.03], [0.054, -0.01], [0.052, 0.008], [0.047, 0.026]],
  [[0.058, -0.031], [0.042, -0.026], [0.027, -0.016], [0.014, -0.006]],
];
function distToPolyline(x, z, pts) {
  let best = 1;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const vx = bx - ax, vz = bz - az;
    const t = clamp(((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz), 0, 1);
    best = Math.min(best, Math.hypot(x - ax - vx * t, z - az - vz * t));
  }
  return best;
}

function paint(tag, p, n, bones) {
  const nz = noise(p, 900) * 0.6 + noise(p, 260) * 0.4;
  let c = SKIN;
  let red = 0.05 + nz * 0.08;
  let k = 0.95 + nz * 0.07;
  const palmSide = -n[1];
  if (tag === 'palm' || palmSide > 0.55) {
    c = SKIN_PALM;
    red = 0.12 + nz * 0.12;
    // palm lines
    if (palmSide > 0.6 && p[0] < 0.085) {
      let d = 1;
      for (const L of PALM_LINES) d = Math.min(d, distToPolyline(p[0], p[2], L));
      k *= 1 - 0.22 * (1 - smoothstep(0.0004, 0.0013, d));
    }
  }
  if (tag === 'knuckle') red += 0.14;
  if (tag === 'tip') red += 0.16 + Math.max(0, palmSide) * 0.08;
  // creases across the fingers at the joints (back: short folds, palm side: deeper lines)
  for (const b of bones) {
    if (!b.len || b.name.startsWith('thumb1')) continue;
    const dir = qRot(b.q, [1, 0, 0]);
    const along = dot(sub(p, b.pos), dir);
    const side = len(sub(sub(p, b.pos), scale(dir, along)));
    if (side > b.rad * 1.6 || along < -0.006 || along > 0.006) continue;
    const band = 1 - smoothstep(0.0005, 0.0018, Math.abs(along));
    if (n[1] > 0.3) {
      k *= 1 - 0.12 * band * (0.6 + 0.4 * Math.sin(Math.atan2(n[2], n[1]) * 9) ** 2);
      red += 0.08 * band;
    } else if (palmSide > 0.3) k *= 1 - 0.2 * band;
  }
  let out = [mix(c[0], SKIN_RED[0], red) * k, mix(c[1], SKIN_RED[1], red) * k, mix(c[2], SKIN_RED[2], red) * k];
  let mat = 'skin';
  if (tag === 'nail') {
    mat = 'nail';
    // lunula near the cuticle, white free edge at the far end
    const b = bones[bestBoneFor(p, bones)];
    const dir = qRot(b.q, [1, 0, 0]);
    const t = clamp(dot(sub(p, b.pos), dir) / (b.len || 0.02), 0, 1.2);
    out = t < 0.3 ? LUNULA : t > 0.97 ? NAIL_TIP : NAIL;
    out = out.map((v) => v * (0.97 + nz * 0.05));
  }
  return [out[0], out[1], out[2], mat];
}

function bestBoneFor(p, bones) {
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < bones.length; i++) {
    const b = bones[i];
    if (!b.len) continue;
    const dir = qRot(b.q, [1, 0, 0]);
    const t = clamp(dot(sub(p, b.pos), dir), 0, b.len);
    const d = len(sub(p, add(b.pos, scale(dir, t))));
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

// --- skin weights -----------------------------------------------------------------
function weights(shape, p) {
  const ds = shape.addDistances(p, 0.02);
  if (!ds.length) return [[0, 1]];
  let dmin = Infinity;
  for (const [, d] of ds) dmin = Math.min(dmin, d);
  const acc = new Map();
  for (const [i, d] of ds) {
    const it = shape.items[i];
    const sigma = Math.max(0.0012, it.k * 0.45);
    const w = Math.exp(-Math.max(0, d - dmin) / sigma);
    if (w < 1e-3) continue;
    acc.set(it.bone, (acc.get(it.bone) || 0) + w);
  }
  const arr = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const tot = arr.reduce((a, c) => a + c[1], 0) || 1;
  return arr.map(([b, w]) => [b, w / tot]);
}

function dominant(shape, p) {
  let best = 'skin';
  let bd = Infinity;
  for (const [i, d] of shape.addDistances(p, 0.01)) {
    if (d < bd) {
      bd = d;
      best = shape.items[i].tag;
    }
  }
  return best;
}

/** Build the hand: mesh arrays (right hand), skeleton, stats. `cell`: mesh resolution (m). */
export function buildHand({ cell = 0.0023 } = {}) {
  const t0 = Date.now();
  const bones = handSkeleton();
  const shape = handShape(bones);
  const mesh = meshShape(shape, { cell, aoDist: 0.012, aoSteps: 4 });
  const nv = mesh.positions.length;
  const positions = new Float32Array(nv * 3);
  const normals = new Float32Array(nv * 3);
  const colors = new Float32Array(nv * 3);
  const skinIndex = new Uint16Array(nv * 4);
  const skinWeight = new Float32Array(nv * 4);
  const mat = new Array(nv);
  for (let v = 0; v < nv; v++) {
    const p = mesh.positions[v];
    const n = mesh.normals[v];
    positions.set(p, v * 3);
    normals.set(n, v * 3);
    const tag = dominant(shape, p);
    const c = paint(tag, p, n, bones);
    const ao = mesh.ao ? mix(0.62, 1, mesh.ao[v]) : 1;
    colors[v * 3] = c[0] * ao;
    colors[v * 3 + 1] = c[1] * ao;
    colors[v * 3 + 2] = c[2] * ao;
    mat[v] = c[3];
    const w = weights(shape, p);
    for (let j = 0; j < 4; j++) {
      skinIndex[v * 4 + j] = w[j] ? w[j][0] : 0;
      skinWeight[v * 4 + j] = w[j] ? w[j][1] : 0;
    }
  }
  // two material groups: skin, nails (a triangle goes where most of its vertices are)
  const skinT = [];
  const nailT = [];
  const idx = mesh.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const a = mat[idx[t]], b = mat[idx[t + 1]], c = mat[idx[t + 2]];
    const m = a === b || a === c ? a : b === c ? b : a;
    (m === 'nail' ? nailT : skinT).push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const indices = new Uint32Array(skinT.length + nailT.length);
  indices.set(skinT, 0);
  indices.set(nailT, skinT.length);
  const groups = [{ start: 0, count: skinT.length, material: 0 }, { start: skinT.length, count: nailT.length, material: 1 }];
  return {
    bones: bones.map((b) => ({ name: b.name, parent: b.parent, pos: b.pos, q: b.q, flex: b.flex, spread: b.spread, tip: !!b.tip })),
    positions, normals, colors, skinIndex, skinWeight, indices, groups,
    stats: { verts: nv, tris: indices.length / 3, ms: Date.now() - t0 },
  };
}

// small quaternion helper used above (kept local to avoid a three.js dependency)
function qRot(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
