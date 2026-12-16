import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Mat } from '../graphics/Materials.js';
import { PoolRegistry } from '../graphics/InstancedPool.js';
import { PLUSH_MODELS } from '../config.js';
import { KEY_SHAPES, KEY_GRADES, GRADE_ORDER, bowShape } from './KeyData.js';

export const PLUSH_TYPES = {
  bear: { name: '곰인형', emoji: '🧸' },
  rabbit: { name: '토끼인형', emoji: '🐰' },
  cat: { name: '고양이인형', emoji: '🐱' },
  dog: { name: '강아지인형', emoji: '🐶' },
  penguin: { name: '펭귄인형', emoji: '🐧' },
  dino: { name: '공룡인형', emoji: '🦖' },
  fox: { name: '여우인형', emoji: '🦊' },
  chick: { name: '병아리인형', emoji: '🐥' },
  mong: { name: '몽글이 (캐릭터)', emoji: '🌟' },
  giftbox: { name: '선물 상자', emoji: '🎁' },
  cage: { name: '열쇠 큐브', emoji: '🔑' },
};
/** Soft toys (not boxes) */
export const PLUSH_KEYS = ['bear', 'rabbit', 'cat', 'dog', 'penguin', 'dino', 'fox', 'chick', 'mong'];
/** Collection book entries ('big' = any prize from a large machine) */
export const COLLECTION_KEYS = [...PLUSH_KEYS, 'big', 'giftbox'];
export const COLLECTION_INFO = { ...PLUSH_TYPES, big: { name: '대형 인형', emoji: '🎀' } };

// ---------------------------------------------------------------------------
// Geometry helpers (metres, plush origin = centre of the body)
// ---------------------------------------------------------------------------
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function place(geo, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1]) {
  _e.set(rot[0], rot[1], rot[2]);
  _q.setFromEuler(_e);
  _m.compose(_p.set(pos[0], pos[1], pos[2]), _q, _s.set(scale[0], scale[1], scale[2]));
  geo.applyMatrix4(_m);
  return geo;
}

// Mesh detail multiplier: each template is built twice (high + low) for LOD.
let Q = 1;
const seg = (n, min = 4) => Math.max(min, Math.round(n * Q));
const sph = (r, pos, scale = [1, 1, 1], rot = [0, 0, 0], ws = 24, hs = 16) =>
  place(new THREE.SphereGeometry(r, seg(ws, 8), seg(hs, 6)), pos, rot, scale);
const cap = (r, len, pos, rot = [0, 0, 0], scale = [1, 1, 1]) =>
  place(new THREE.CapsuleGeometry(r, len, seg(6, 2), seg(14, 6)), pos, rot, scale);
const cone = (r, h, pos, rot = [0, 0, 0], scale = [1, 1, 1]) => place(new THREE.ConeGeometry(r, h, seg(18, 6), 1), pos, rot, scale);
const tube = (points, r, radial = 8) =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2]))), seg(20, 6), r, seg(radial, 4));
const torus = (r, t, pos, rot = [Math.PI / 2, 0, 0], scale = [1, 1, 1]) =>
  place(new THREE.TorusGeometry(r, t, seg(6, 3), seg(32, 10)), pos, rot, scale);
const mirrorX = (fn) => [fn(1), fn(-1)];

/** Stitched seam along the front of a sphere/ellipsoid (yz plane), angles from +y. */
function frontSeam(center, radii, a0, a1, r = 0.0016) {
  const pts = [];
  for (let i = 0; i <= 8; i++) {
    const t = a0 + ((a1 - a0) * i) / 8;
    pts.push([center[0], center[1] + radii[1] * 1.012 * Math.cos(t), center[2] + radii[2] * 1.012 * Math.sin(t)]);
  }
  return tube(pts, r, 5);
}
/** Ring seam (neck, wrist) */
const ringSeam = (y, r, z = 0, s = [1, 1, 0.9]) => torus(r, 0.0019, [0, y, z], [Math.PI / 2, 0, 0], s);

function limbs(parts, s = 1, armR = 0.018, legR = 0.026, role = 'main') {
  parts[role].push(
    ...mirrorX((k) => cap(armR * s, 0.034 * s, [k * 0.062 * s, -0.008 * s, 0.02 * s], [-0.5, 0, k * 0.6])),
    ...mirrorX((k) => sph(legR * s, [k * 0.034 * s, -0.078 * s, 0.04 * s], [0.95, 0.8, 1.25])),
  );
}

const bodyCollider = (hx, hy, hz, r, y = -0.022) => ({ type: 'roundCuboid', half: [hx, hy, hz], radius: r, pos: [0, y, 0] });
const newParts = () => ({ main: [], accent: [], detail: [], seam: [], eye: [], nose: [] });
const EYE = 0x0b0b0e;

// ---------------------------------------------------------------------------
// Recipes: geometry grouped by colour role, colliders, colour palettes
// ---------------------------------------------------------------------------
const RECIPES = {
  bear() {
    const p = newParts();
    p.main.push(
      sph(0.066, [0, -0.022, 0], [1, 1.05, 0.9]),
      sph(0.057, [0, 0.083, 0.006]),
      ...mirrorX((k) => sph(0.022, [k * 0.042, 0.128, -0.002], [1, 1, 0.6])),
    );
    limbs(p);
    p.accent.push(
      sph(0.026, [0, 0.07, 0.052], [1.05, 0.8, 0.75]),
      ...mirrorX((k) => sph(0.013, [k * 0.042, 0.128, 0.008], [1, 1, 0.4])),
      sph(0.042, [0, -0.02, 0.04], [1, 1.1, 0.5]),
      ...mirrorX((k) => sph(0.016, [k * 0.034, -0.08, 0.07], [1, 1, 0.3])),
    );
    p.seam.push(ringSeam(0.033, 0.045), frontSeam([0, 0.083, 0.006], [0.057, 0.057, 0.057], 0.25, 1.05), frontSeam([0, -0.022, 0], [0.066, 0.069, 0.059], 0.35, 1.0));
    p.nose.push(sph(0.009, [0, 0.077, 0.071], [1.3, 0.9, 0.8]));
    p.eye.push(...mirrorX((k) => sph(0.0075, [k * 0.022, 0.097, 0.055])));
    return {
      parts: p,
      colliders: [bodyCollider(0.04, 0.045, 0.033, 0.022), { type: 'ball', radius: 0.056, pos: [0, 0.083, 0.006] }],
      palettes: [
        { main: 0x8f5f3b, accent: 0xead2b0, nose: 0x2a1a14 },
        { main: 0xc9955e, accent: 0xf6e8d2, nose: 0x3a2418 },
        { main: 0xf2b2c4, accent: 0xffffff, nose: 0x6a3040 },
        { main: 0x9a9aa2, accent: 0xebebee, nose: 0x1a1a1e },
        { main: 0xf1ece4, accent: 0xd9c6ab, nose: 0x2a1a14 },
      ],
    };
  },

  rabbit() {
    const p = newParts();
    p.main.push(
      sph(0.062, [0, -0.022, 0], [1, 1.05, 0.9]),
      sph(0.054, [0, 0.08, 0.004], [1.05, 0.98, 1]),
      ...mirrorX((k) => cap(0.015, 0.07, [k * 0.022, 0.168, -0.004], [-0.08, 0, -k * 0.18], [1, 1, 0.6])),
      sph(0.02, [0, -0.055, -0.056]),
    );
    limbs(p, 0.95);
    p.accent.push(
      ...mirrorX((k) => cap(0.009, 0.055, [k * 0.022, 0.168, 0.002], [-0.08, 0, -k * 0.18], [1, 1, 0.4])),
      ...mirrorX((k) => sph(0.011, [k * 0.032, 0.068, 0.047], [1, 0.7, 0.4])),
    );
    p.seam.push(ringSeam(0.03, 0.043), frontSeam([0, 0.08, 0.004], [0.057, 0.053, 0.054], 0.3, 1.1));
    p.nose.push(sph(0.006, [0, 0.074, 0.057]));
    p.eye.push(...mirrorX((k) => sph(0.0072, [k * 0.021, 0.09, 0.054])));
    return {
      parts: p,
      colliders: [
        bodyCollider(0.038, 0.043, 0.031, 0.022),
        { type: 'ball', radius: 0.053, pos: [0, 0.08, 0.004] },
        { type: 'capsule', halfHeight: 0.035, radius: 0.013, pos: [0.022, 0.168, -0.004], rot: [-0.08, 0, -0.18] },
        { type: 'capsule', halfHeight: 0.035, radius: 0.013, pos: [-0.022, 0.168, -0.004], rot: [-0.08, 0, 0.18] },
      ],
      palettes: [
        { main: 0xf1ece6, accent: 0xf5a9c0, nose: 0xe7738f },
        { main: 0xb9b6bd, accent: 0xf7c3d1, nose: 0xd0607a },
        { main: 0x7a5641, accent: 0xf1dcc4, nose: 0x3a2418 },
        { main: 0xcdb8ea, accent: 0xffffff, nose: 0xb05a8a },
      ],
    };
  },

  cat() {
    const p = newParts();
    p.main.push(
      sph(0.064, [0, -0.022, 0], [1, 1.05, 0.9]),
      sph(0.058, [0, 0.082, 0.006], [1.08, 0.95, 1]),
      ...mirrorX((k) => cone(0.022, 0.034, [k * 0.036, 0.135, 0], [0, 0, -k * 0.35], [1, 1, 0.55])),
      tube([[0, -0.07, -0.05], [0.03, -0.06, -0.075], [0.055, -0.02, -0.075], [0.05, 0.03, -0.065], [0.035, 0.05, -0.06]], 0.011),
    );
    limbs(p);
    p.accent.push(
      sph(0.022, [0, 0.066, 0.053], [1.3, 0.8, 0.7]),
      ...mirrorX((k) => cone(0.013, 0.022, [k * 0.036, 0.132, 0.007], [0, 0, -k * 0.35], [1, 1, 0.3])),
      sph(0.04, [0, -0.02, 0.04], [1, 1.1, 0.5]),
    );
    // whiskers (embroidered)
    for (const k of [1, -1]) for (const dy of [-0.004, 0.004]) p.seam.push(tube([[k * 0.02, 0.066 + dy, 0.066], [k * 0.04, 0.067 + dy * 2, 0.062], [k * 0.058, 0.069 + dy * 3, 0.05]], 0.0009, 3));
    p.seam.push(ringSeam(0.033, 0.046));
    p.nose.push(sph(0.006, [0, 0.077, 0.067], [1.3, 0.8, 0.8]));
    p.eye.push(...mirrorX((k) => sph(0.009, [k * 0.024, 0.093, 0.057], [1, 1.15, 0.7])));
    return {
      parts: p,
      materials: { main: 'tabby' },
      colliders: [bodyCollider(0.04, 0.045, 0.033, 0.022), { type: 'ball', radius: 0.057, pos: [0, 0.082, 0.006] }],
      palettes: [
        { main: 0xf0a65a, accent: 0xfaeedc, nose: 0xe98a9a, seam: 0x3a2a20 },
        { main: 0xb4b4bc, accent: 0xf5f5f7, nose: 0xe98a9a, seam: 0x2a2a2e },
        { main: 0xf3e4c8, accent: 0xffffff, nose: 0xe98a9a, seam: 0x5a4a3a },
        { main: 0x4a4650, accent: 0xe8e6ea, nose: 0xe98a9a, seam: 0xdddddd },
      ],
    };
  },

  dog() {
    const p = newParts();
    p.main.push(
      sph(0.065, [0, -0.022, 0], [1, 1.05, 0.9]),
      sph(0.058, [0, 0.082, 0.006], [1.05, 0.97, 1]),
      cap(0.012, 0.03, [0, -0.045, -0.062], [-0.9, 0, 0]),
    );
    limbs(p);
    p.accent.push(sph(0.027, [0, 0.066, 0.052], [1.15, 0.85, 0.85]), sph(0.04, [0, -0.02, 0.04], [1, 1.1, 0.5]));
    p.detail.push(...mirrorX((k) => sph(0.03, [k * 0.058, 0.075, 0], [0.42, 1, 0.75], [0, 0, k * 0.25])), sph(0.017, [0.026, 0.096, 0.054], [1, 1, 0.35]));
    p.seam.push(ringSeam(0.033, 0.047), tube([[-0.012, 0.052, 0.07], [0, 0.046, 0.074], [0.012, 0.052, 0.07]], 0.0016, 4));
    p.nose.push(sph(0.011, [0, 0.079, 0.074], [1.3, 0.9, 0.9]));
    p.eye.push(...mirrorX((k) => sph(0.0078, [k * 0.023, 0.097, 0.058])));
    return {
      parts: p,
      colliders: [bodyCollider(0.041, 0.045, 0.034, 0.022), { type: 'ball', radius: 0.057, pos: [0, 0.082, 0.006] }],
      palettes: [
        { main: 0xd8b388, accent: 0xf7f1e8, detail: 0x6b4428, nose: 0x111114 },
        { main: 0xf5f2ec, accent: 0xffffff, detail: 0x2a2a2e, nose: 0x111114 },
        { main: 0x9a6a44, accent: 0xf0dcc0, detail: 0x4a2e1c, nose: 0x111114 },
      ],
    };
  },

  penguin() {
    const p = newParts();
    p.main.push(sph(0.07, [0, 0, 0], [1, 1.2, 0.95], [0, 0, 0], 28, 20), ...mirrorX((k) => sph(0.03, [k * 0.068, 0, 0], [0.3, 0.9, 0.7], [0, 0, k * 0.25])));
    p.accent.push(sph(0.058, [0, -0.012, 0.028], [1, 1.15, 0.75]), ...mirrorX((k) => sph(0.022, [k * 0.018, 0.045, 0.052], [1, 1.1, 0.5])));
    p.detail.push(cone(0.012, 0.022, [0, 0.03, 0.078], [Math.PI / 2, 0, 0]), ...mirrorX((k) => sph(0.018, [k * 0.025, -0.082, 0.03], [1.2, 0.35, 1.5])));
    p.seam.push(frontSeam([0, 0, 0], [0.07, 0.084, 0.0665], 0.05, 0.4));
    p.eye.push(...mirrorX((k) => sph(0.0065, [k * 0.018, 0.05, 0.062])));
    return {
      parts: p,
      colliders: [{ type: 'roundCuboid', half: [0.045, 0.062, 0.04], radius: 0.022, pos: [0, -0.002, 0] }],
      palettes: [
        { main: 0x1d2230, accent: 0xf8f8f6, detail: 0xffa630 },
        { main: 0x7fb6e8, accent: 0xffffff, detail: 0xffb84a },
        { main: 0xf1a3c0, accent: 0xffffff, detail: 0xffb84a },
      ],
    };
  },

  dino() {
    const p = newParts();
    p.main.push(
      sph(0.065, [0, -0.025, 0], [1, 1, 1.12]),
      sph(0.05, [0, 0.06, 0.05], [0.95, 0.88, 1.15]),
      sph(0.035, [0, 0.05, 0.095], [1, 0.8, 1]),
      cone(0.035, 0.12, [0, -0.05, -0.105], [-(Math.PI / 2 + 0.35), 0, 0]),
      ...mirrorX((k) => cap(0.014, 0.02, [k * 0.058, -0.002, 0.035], [-0.9, 0, k * 0.4])),
      ...mirrorX((k) => sph(0.026, [k * 0.036, -0.08, 0.035], [0.95, 0.8, 1.25])),
    );
    p.accent.push(sph(0.045, [0, -0.025, 0.045], [1, 1.1, 0.45]));
    for (let i = 0; i < 6; i++) {
      const t = 0.15 + i * 0.32;
      p.detail.push(cone(0.012 - i * 0.0008, 0.026 - i * 0.002, [0, -0.025 + 0.069 * Math.cos(t), -0.075 * Math.sin(t)], [-t, 0, 0]));
    }
    p.detail.push(cone(0.011, 0.022, [0, 0.105, 0.035], [0.2, 0, 0]));
    p.seam.push(ringSeam(0.03, 0.044, 0.03), tube([[-0.016, 0.04, 0.12], [0, 0.035, 0.127], [0.016, 0.04, 0.12]], 0.0016, 4));
    p.eye.push(...mirrorX((k) => sph(0.0075, [k * 0.025, 0.075, 0.093])));
    return {
      parts: p,
      colliders: [
        bodyCollider(0.04, 0.04, 0.045, 0.022, -0.025),
        { type: 'ball', radius: 0.048, pos: [0, 0.062, 0.05] },
        { type: 'ball', radius: 0.028, pos: [0, -0.055, -0.095] },
      ],
      palettes: [
        { main: 0x5fbf6a, accent: 0xf3efb0, detail: 0x2f8a45 },
        { main: 0xa98be0, accent: 0xf4e9ff, detail: 0x6d4fb0 },
        { main: 0x5aa8e0, accent: 0xe8f6ff, detail: 0x2f6ea8 },
        { main: 0xf59a4a, accent: 0xfff0d8, detail: 0xc0602a },
      ],
    };
  },

  fox() {
    const p = newParts();
    p.main.push(
      sph(0.064, [0, -0.022, 0], [1, 1.05, 0.9]),
      sph(0.056, [0, 0.082, 0.006], [1.1, 0.95, 1]),
      cone(0.026, 0.05, [0, 0.068, 0.065], [Math.PI / 2, 0, 0], [1, 0.75, 1]),
      ...mirrorX((k) => cone(0.028, 0.05, [k * 0.036, 0.14, -0.005], [0, 0, -k * 0.3], [1, 1, 0.5])),
      sph(0.04, [0.035, -0.045, -0.075], [0.8, 0.8, 1.6], [0.6, 0.4, 0]),
      ...mirrorX((k) => cap(0.018, 0.034, [k * 0.062, -0.008, 0.02], [-0.5, 0, k * 0.6])),
    );
    p.accent.push(
      sph(0.04, [0, -0.005, 0.045], [1, 1.2, 0.5]),
      ...mirrorX((k) => sph(0.028, [k * 0.03, 0.066, 0.035], [1, 0.8, 0.8])),
      sph(0.022, [0.06, -0.025, -0.125]),
      ...mirrorX((k) => cone(0.016, 0.03, [k * 0.036, 0.137, 0.004], [0, 0, -k * 0.3], [1, 1, 0.3])),
    );
    p.detail.push(...mirrorX((k) => sph(0.026, [k * 0.034, -0.078, 0.04], [0.95, 0.8, 1.25])), ...mirrorX((k) => cone(0.012, 0.02, [k * 0.044, 0.17, -0.005], [0, 0, -k * 0.3], [1, 1, 0.55])));
    p.seam.push(ringSeam(0.033, 0.046));
    p.nose.push(sph(0.008, [0, 0.072, 0.092]));
    p.eye.push(...mirrorX((k) => sph(0.0075, [k * 0.024, 0.095, 0.055], [1, 0.8, 0.7])));
    return {
      parts: p,
      colliders: [
        bodyCollider(0.04, 0.045, 0.033, 0.022),
        { type: 'ball', radius: 0.055, pos: [0, 0.082, 0.006] },
        { type: 'ball', radius: 0.034, pos: [0.04, -0.04, -0.085] },
      ],
      palettes: [
        { main: 0xe9772e, accent: 0xfbf3ea, detail: 0x3a2418, nose: 0x111114 },
        { main: 0xe8e6e8, accent: 0xffffff, detail: 0x8a8a90, nose: 0x111114 },
        { main: 0xc8442a, accent: 0xfff0e4, detail: 0x2a1610, nose: 0x111114 },
      ],
    };
  },

  chick() {
    const p = newParts();
    p.main.push(
      sph(0.07, [0, -0.005, 0], [1, 1.08, 0.95], [0, 0, 0], 28, 20),
      ...mirrorX((k) => sph(0.03, [k * 0.066, -0.01, 0], [0.35, 0.75, 0.9], [0, 0, k * 0.3])),
      cap(0.006, 0.02, [0, 0.08, 0]),
      cap(0.005, 0.016, [0.01, 0.077, 0], [0, 0, -0.5]),
      cap(0.005, 0.016, [-0.01, 0.077, 0], [0, 0, 0.5]),
    );
    p.detail.push(cone(0.014, 0.024, [0, 0.02, 0.07], [Math.PI / 2, 0, 0]), ...mirrorX((k) => sph(0.018, [k * 0.025, -0.078, 0.03], [1.2, 0.4, 1.4])));
    p.accent.push(...mirrorX((k) => sph(0.012, [k * 0.04, 0.008, 0.055], [1, 0.7, 0.35])));
    p.seam.push(frontSeam([0, -0.005, 0], [0.07, 0.0756, 0.0665], 1.5, 2.4));
    p.eye.push(...mirrorX((k) => sph(0.0085, [k * 0.026, 0.03, 0.053])));
    return {
      parts: p,
      colliders: [{ type: 'roundCuboid', half: [0.046, 0.052, 0.042], radius: 0.022, pos: [0, -0.005, 0] }],
      palettes: [
        { main: 0xffd43b, accent: 0xff9f9a, detail: 0xff8a2a },
        { main: 0xfff1b0, accent: 0xffb0b0, detail: 0xff9a40 },
      ],
    };
  },

  // Original character "몽글이": a marshmallow blob with big eyes and an antenna
  mong() {
    const p = newParts();
    p.main.push(
      sph(0.075, [0, 0, 0], [1, 0.92, 0.92], [0, 0, 0], 32, 22),
      ...mirrorX((k) => sph(0.018, [k * 0.072, -0.01, 0.01], [0.6, 1, 0.8])),
      ...mirrorX((k) => sph(0.02, [k * 0.03, -0.066, 0.02], [1.1, 0.5, 1.3])),
      cap(0.004, 0.03, [0.003, 0.085, 0], [0, 0, 0.2]),
    );
    p.accent.push(...mirrorX((k) => sph(0.02, [k * 0.028, 0.015, 0.06], [1, 1.1, 0.4])));
    p.detail.push(...mirrorX((k) => sph(0.012, [k * 0.05, -0.008, 0.05], [1, 0.7, 0.35])), sph(0.012, [0.006, 0.105, 0]));
    p.seam.push(tube([[-0.01, -0.012, 0.068], [0, -0.018, 0.0705], [0.01, -0.012, 0.068]], 0.0018, 4));
    p.eye.push(...mirrorX((k) => sph(0.011, [k * 0.028, 0.013, 0.066])));
    return {
      parts: p,
      colliders: [{ type: 'roundCuboid', half: [0.05, 0.044, 0.044], radius: 0.026, pos: [0, 0, 0] }],
      palettes: [
        { main: 0xbff0e0, accent: 0xffffff, detail: 0xff8fb0, seam: 0x30303a },
        { main: 0xffd6c4, accent: 0xffffff, detail: 0xff7f9f, seam: 0x30303a },
        { main: 0xd9ccff, accent: 0xffffff, detail: 0xff8fc8, seam: 0x30303a },
        { main: 0xc4e4ff, accent: 0xffffff, detail: 0xff9fb8, seam: 0x30303a },
      ],
    };
  },

  // Gift box: unit cube scaled per instance (size vector)
  giftbox() {
    const p = newParts();
    p.main.push(new RoundedBoxGeometry(1, 1, 1, 2, 0.05));
    p.accent.push(place(new THREE.BoxGeometry(1.015, 1.015, 0.14), [0, 0, 0]), place(new THREE.BoxGeometry(0.14, 1.015, 1.015), [0, 0, 0]));
    p.detail.push(
      torus(0.13, 0.045, [-0.1, 0.56, 0], [0, 0, 0.5], [1, 1, 0.6]),
      torus(0.13, 0.045, [0.1, 0.56, 0], [0, 0, -0.5], [1, 1, 0.6]),
      sph(0.06, [0, 0.52, 0], [1, 0.8, 1]),
    );
    return {
      parts: p,
      materials: { main: 'paper', accent: 'satin', detail: 'satin' },
      colliders: [{ type: 'cuboid', half: [0.5, 0.5, 0.5], pos: [0, 0, 0] }],
      palettes: [
        { main: 0xe8344e, accent: 0xffd54a, detail: 0xffd54a },
        { main: 0x2f6bff, accent: 0xffffff, detail: 0xffffff },
        { main: 0xffffff, accent: 0xff4f9a, detail: 0xff4f9a },
        { main: 0x19b08a, accent: 0xffe08a, detail: 0xffe08a },
        { main: 0x7b3fe4, accent: 0xc0c4cc, detail: 0xc0c4cc },
        { main: 0x1b1b22, accent: 0xd4af37, detail: 0xd4af37 },
      ],
    };
  },
};

// ---------------------------------------------------------------------------
// Key machine prizes: lattice cube (unit size, scaled per instance) and keys
// ---------------------------------------------------------------------------
const CAGE_BAR = 0.075; // bar thickness relative to the cube
function cageRecipe() {
  const p = newParts();
  const t = CAGE_BAR;
  const h = 0.5 - t / 2;
  const bar = (sx, sy, sz, x, y, z) => place(new THREE.BoxGeometry(sx, sy, sz), [x, y, z]);
  // 12 edges
  for (const a of [-h, h]) {
    for (const b of [-h, h]) {
      p.main.push(bar(1, t, t, 0, a, b), bar(t, 1, t, a, 0, b), bar(t, t, 1, a, b, 0));
    }
  }
  // a cross on every face (2 x 2 windows like the real cages)
  for (const a of [-h, h]) {
    p.main.push(
      bar(t * 0.8, 1 - t, t * 0.8, a, 0, 0), bar(t * 0.8, t * 0.8, 1 - t, a, 0, 0), // +-x faces
      bar(1 - t, t * 0.8, t * 0.8, 0, a, 0), bar(t * 0.8, t * 0.8, 1 - t, 0, a, 0), // +-y faces
      bar(1 - t, t * 0.8, t * 0.8, 0, 0, a), bar(t * 0.8, 1 - t, t * 0.8, 0, 0, a), // +-z faces
    );
  }
  return {
    parts: p,
    materials: { main: 'plastic' },
    // Hollow cube ~14 g at 6.5 cm: thin-walled plastic density over the full box
    colliders: [{ type: 'cuboid', half: [0.5, 0.5, 0.5], pos: [0, 0, 0], density: 51 }],
    palettes: GRADE_ORDER.map((g) => ({ main: KEY_GRADES[g].cube })),
  };
}

/**
 * Key lying flat (thickness along y), pointing along +x. Origin = where the
 * plastic loop holds it (the joint to the cube). Sizes in metres.
 */
function keyRecipe(shape) {
  const p = newParts();
  const bowX = 0.022;
  const thick = 0.0042;
  const outline = bowShape(shape);
  const bow = new THREE.ExtrudeGeometry(outline, { depth: thick, bevelEnabled: false, curveSegments: seg(10, 4) });
  bow.translate(0, 0, -thick / 2);
  bow.rotateX(-Math.PI / 2);
  bow.translate(bowX, 0, 0);
  p.main.push(bow);
  // blade + teeth (non-indexed like the extruded bow, so they can be merged)
  p.main.push(place(new THREE.BoxGeometry(0.042, 0.0036, 0.0075), [0.054, 0, 0]).toNonIndexed());
  for (const [x, d] of [[0.062, 0.006], [0.068, 0.004], [0.073, 0.0065]]) p.main.push(place(new THREE.BoxGeometry(0.004, 0.0034, d), [x, 0, 0.0035 + d / 2]).toNonIndexed());
  // enamel inlay on both faces of the bow
  for (const y of [thick / 2 + 0.0004, -thick / 2 - 0.0004]) {
    const inlay = new THREE.ShapeGeometry(outline, seg(10, 4));
    inlay.scale(0.62, 0.62, 1);
    inlay.rotateX(y > 0 ? -Math.PI / 2 : Math.PI / 2);
    inlay.translate(bowX, y, 0);
    p.accent.push(inlay);
  }
  // white plastic loop (cable tie) through the bow and the cube bar
  p.detail.push(torus(0.009, 0.0013, [0.004, 0, 0], [0, 0, 0], [1, 1, 1]));
  return {
    parts: p,
    materials: { main: 'metal', accent: 'gloss', detail: 'plastic' },
    // ~9 g
    colliders: [
      { type: 'cuboid', half: [0.012, 0.0022, 0.012], pos: [bowX, 0, 0], density: 1600 },
      { type: 'cuboid', half: [0.021, 0.002, 0.005], pos: [0.056, 0, 0.001], density: 1600 },
    ],
    palettes: [{ main: 0xffffff, accent: 0xffffff, detail: 0xf2f2f2 }],
  };
}
RECIPES.cage = cageRecipe;
for (const sh of KEY_SHAPES) RECIPES['key_' + sh] = () => keyRecipe(sh);

const MATERIALS = {
  fur: () => Mat.plushFur(),
  tabby: () => Mat.plushTabby(),
  felt: () => Mat.felt(),
  gloss: () => Mat.glossInst(),
  paper: () => Mat.paper(),
  satin: () => Mat.satin(),
  plastic: () => Mat.plasticInst(),
  metal: () => Mat.metalInst(),
};
const DEFAULT_ROLE_MATERIAL = { main: 'fur', accent: 'fur', detail: 'fur', seam: 'felt', eye: 'gloss', nose: 'gloss' };
const ROLES = ['main', 'accent', 'detail', 'seam', 'eye', 'nose'];

/**
 * Prize templates + GPU instancing. Every prize part (body, ears, eyes…) of a
 * given type and detail level is one InstancedMesh shared by all machines,
 * so hundreds of prizes cost a few dozen draw calls.
 */
export class PlushFactory {
  constructor(root) {
    this.root = root;
    this.registry = new PoolRegistry(root);
    this.templates = new Map();
    this.models = new Map();
    for (const key of Object.keys(RECIPES)) this._buildTemplate(key);
  }

  _buildTemplate(type) {
    const build = (quality) => {
      Q = quality;
      const recipe = RECIPES[type]();
      Q = 1;
      const geos = {};
      const box = new THREE.Box3();
      for (const role of ROLES) {
        const list = recipe.parts[role];
        if (!list || !list.length) continue;
        // mergeGeometries needs all-indexed or all-non-indexed inputs
        const mixed = list.some((x) => x.index) && list.some((x) => !x.index);
        const parts = mixed ? list.map((x) => (x.index ? x.toNonIndexed() : x)) : list;
        const g = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
        if (!g) throw new Error(`[PlushFactory] could not merge ${type}/${role}`);
        if (list.length > 1) for (const x of list) x.dispose();
        g.computeBoundingBox();
        g.computeBoundingSphere();
        box.union(g.boundingBox);
        geos[role] = g;
      }
      return { geos, recipe, box };
    };
    const high = build(1);
    const low = build(0.42);
    const mats = {};
    for (const role of ROLES) {
      const key = high.recipe.materials?.[role] ?? DEFAULT_ROLE_MATERIAL[role];
      mats[role] = MATERIALS[key]();
    }
    this.templates.set(type, {
      high: high.geos,
      low: low.geos,
      materials: mats,
      colliders: high.recipe.colliders,
      palettes: high.recipe.palettes,
      bounds: high.box,
    });
  }

  colliders(type) {
    return this.templates.get(type).colliders;
  }

  paletteCount(type) {
    return this.templates.get(type).palettes.length;
  }

  /** Role colours for a palette index. */
  colorsFor(type, paletteIndex) {
    const tpl = this.templates.get(type);
    const pal = tpl.palettes[paletteIndex % tpl.palettes.length];
    const main = new THREE.Color(pal.main);
    return {
      main,
      accent: new THREE.Color(pal.accent ?? pal.main),
      detail: new THREE.Color(pal.detail ?? pal.accent ?? pal.main),
      seam: pal.seam !== undefined ? new THREE.Color(pal.seam) : main.clone().multiplyScalar(0.62),
      eye: new THREE.Color(EYE),
      nose: new THREE.Color(pal.nose ?? 0x1a1214),
    };
  }

  /** Reserve instance slots for one prize. Returns [{ pool, rec }]. */
  allocate(type, lod, colors) {
    if (lod === 'off') return [];
    const tpl = this.templates.get(type);
    const geos = lod === 'high' ? tpl.high : tpl.low;
    const out = [];
    for (const role of ROLES) {
      const g = geos[role];
      if (!g) continue;
      const pool = this.registry.get(`${type}|${role}|${lod}`, g, tpl.materials[role], {
        capacity: 32,
        castShadow: lod === 'high' && role !== 'seam' && role !== 'eye',
        receiveShadow: true,
        layer: 1, // prizes are not drawn in the floor mirror
      });
      out.push({ pool, rec: pool.add(null, colors[role]) });
    }
    return out;
  }

  release(parts) {
    for (const p of parts) p.pool.remove(p.rec);
  }

  flush() {
    this.registry.flush();
  }

  /** Optional GLB replacements listed in config.PLUSH_MODELS (non-instanced). */
  async loadModels() {
    const loader = new GLTFLoader();
    const jobs = Object.entries(PLUSH_MODELS)
      .filter(([, url]) => !!url)
      .map(async ([type, url]) => {
        try {
          const gltf = await loader.loadAsync(url);
          const root = gltf.scene;
          const target = this.templates.get(type).bounds;
          const box = new THREE.Box3().setFromObject(root);
          const size = box.getSize(new THREE.Vector3());
          const scale = target.getSize(new THREE.Vector3()).y / Math.max(size.y, 1e-6);
          root.scale.setScalar(scale);
          root.position.copy(target.getCenter(new THREE.Vector3())).sub(box.getCenter(new THREE.Vector3()).multiplyScalar(scale));
          root.traverse((o) => {
            if (o.isMesh) o.castShadow = o.receiveShadow = true;
          });
          const wrapper = new THREE.Group();
          wrapper.add(root);
          this.models.set(type, wrapper);
        } catch (err) {
          console.warn(`[PlushFactory] Could not load ${url}, using the procedural ${type}.`, err);
        }
      });
    await Promise.all(jobs);
  }

  hasModel(type) {
    return this.models.has(type);
  }

  createModel(type) {
    return this.models.get(type).clone(true);
  }

  get drawCalls() {
    return this.registry.drawCalls;
  }
}
