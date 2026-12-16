/**
 * Procedural human for the player (0.8): skeleton + clothed body, head, hands
 * and hair, built as signed-distance shapes and meshed with Surface Nets.
 * One continuous surface per part (no capsule/box assembly): joints blend
 * smoothly, the face has eyelids, nose, lips and ears, the hands have five
 * jointed fingers and nails, the hair is a volume plus strand cards.
 *
 * Pure JS (arrays out). Units: metres. Character frame: +z forward, +y up,
 * +x = the character's LEFT. Bind pose: relaxed A-pose, all bones unrotated.
 * Height 1.74 m.
 */
import { Shape, ellipsoid, sphere, roundCone, capsule, roundBox, torus, belowPlane, abovePlane, add, sub, scale, dot, cross, norm, len, qEuler, smoothstep, clamp, mix } from './sdf.js';
import { qFromMatrix } from './rig.js';
import { meshShape } from './mesher.js';

// ----------------------------------------------------------------- skeleton
const SH = [0.172, 1.425, -0.02]; // left shoulder joint
const ARM_U = norm([0.62, -0.775, 0.05]); // A-pose upper arm direction (~39 deg)
const ARM_F = norm([0.585, -0.765, 0.2]); // forearm (slight flex + carrying angle)
const ELBOW = add(SH, scale(ARM_U, 0.285));
const WRIST = add(ELBOW, scale(ARM_F, 0.255));
// hand frame (left): A along the fingers, N out of the palm, T toward the thumb
const HAND_A = norm(add(ARM_F, [0, -0.05, -0.02]));
const HAND_N = (() => {
  const n0 = [-0.78, -0.6, 0.05];
  return norm(sub(n0, scale(HAND_A, dot(n0, HAND_A))));
})();
const HAND_T = norm(cross(HAND_N, HAND_A));
const HIP = [0.092, 0.912, 0.0];
const KNEE = [0.09, 0.495, 0.012];
const ANKLE = [0.088, 0.083, -0.022];
const BALL = [0.094, 0.022, 0.118];
const TOE_TIP = [0.098, 0.016, 0.198];

const local = (o, a, n, t) => (v) => add(o, add(scale(a, v[0]), add(scale(n, v[1]), scale(t, v[2]))));
const handP = local(WRIST, HAND_A, HAND_N, HAND_T);

// fingers: [name, knuckle (hand frame a, n, t), phalanx lengths, radii, spread, curl (mcp, pip, dip)]
const FINGERS = [
  ['Index', [0.093, -0.002, 0.027], [0.043, 0.025, 0.02], [0.0102, 0.0092, 0.0081], 0.05, [0.26, 0.42, 0.24]],
  ['Middle', [0.097, -0.002, 0.008], [0.046, 0.028, 0.021], [0.0106, 0.0095, 0.0083], 0.0, [0.3, 0.48, 0.26]],
  ['Ring', [0.092, -0.001, -0.011], [0.043, 0.027, 0.021], [0.01, 0.009, 0.0079], -0.05, [0.34, 0.52, 0.28]],
  ['Pinky', [0.083, 0.0, -0.028], [0.034, 0.021, 0.019], [0.009, 0.008, 0.0071], -0.12, [0.4, 0.56, 0.3]],
];

function fingerChain(knuckle, lengths, spread, curl) {
  // direction in the hand frame (a, n, t), bending toward the palm (n)
  const pts = [handP(knuckle)];
  let ang = 0;
  const base = norm(add(HAND_A, scale(HAND_T, Math.sin(spread))));
  for (let i = 0; i < 3; i++) {
    ang += curl[i];
    const d = norm(add(scale(base, Math.cos(ang)), scale(HAND_N, Math.sin(ang))));
    pts.push(add(pts[i], scale(d, lengths[i])));
  }
  return pts; // knuckle, pip, dip, tip
}

const THUMB = (() => {
  const cmc = handP([0.02, 0.012, 0.022]);
  const d1 = norm(add(add(scale(HAND_A, 0.72), scale(HAND_T, 0.42)), scale(HAND_N, 0.55)));
  const mcp = add(cmc, scale(d1, 0.046));
  const d2 = norm(add(add(scale(HAND_A, 0.86), scale(HAND_T, 0.18)), scale(HAND_N, 0.48)));
  const ip = add(mcp, scale(d2, 0.033));
  const d3 = norm(add(add(scale(HAND_A, 0.84), scale(HAND_T, 0.04)), scale(HAND_N, 0.55)));
  const tip = add(ip, scale(d3, 0.028));
  return [cmc, mcp, ip, tip];
})();

const mirror = (p) => [-p[0], p[1], p[2]];

/** Rotation taking local x, y to a, n (z completes a right-handed frame). */
function qFromBasisLocal(a, n, t, mirrored) {
  const A = mirrored ? mirror(a) : a;
  const Nn = mirrored ? mirror(n) : n;
  return qFromMatrix(A, Nn, norm(cross(A, Nn)));
}

/** Bone list (Mixamo names), parent-first. */
export function skeleton() {
  const defs = [];
  const B = (name, parent, head) => {
    defs.push({ name, parent: parent === null ? -1 : defs.findIndex((d) => d.name === parent), head });
    return name;
  };
  B('Hips', null, [0, 0.965, 0]);
  B('Spine', 'Hips', [0, 1.05, -0.006]);
  B('Spine1', 'Spine', [0, 1.17, -0.012]);
  B('Spine2', 'Spine1', [0, 1.29, -0.016]);
  B('Neck', 'Spine2', [0, 1.462, -0.022]);
  B('Head', 'Neck', [0, 1.556, -0.008]);
  B('HeadTop_End', 'Head', [0, 1.748, -0.006]);
  for (const [side, m] of [['Left', (p) => p], ['Right', mirror]]) {
    B(side + 'Shoulder', 'Spine2', m([0.028, 1.425, -0.018]));
    B(side + 'Arm', side + 'Shoulder', m(SH));
    B(side + 'ForeArm', side + 'Arm', m(ELBOW));
    B(side + 'Hand', side + 'ForeArm', m(WRIST));
    B(side + 'HandThumb1', side + 'Hand', m(THUMB[0]));
    B(side + 'HandThumb2', side + 'HandThumb1', m(THUMB[1]));
    B(side + 'HandThumb3', side + 'HandThumb2', m(THUMB[2]));
    B(side + 'HandThumb4', side + 'HandThumb3', m(THUMB[3]));
    for (const [name, kn, lens, , spread, curl] of FINGERS) {
      const c = fingerChain(kn, lens, spread, curl);
      B(side + 'Hand' + name + '1', side + 'Hand', m(c[0]));
      B(side + 'Hand' + name + '2', side + 'Hand' + name + '1', m(c[1]));
      B(side + 'Hand' + name + '3', side + 'Hand' + name + '2', m(c[2]));
      B(side + 'Hand' + name + '4', side + 'Hand' + name + '3', m(c[3]));
    }
  }
  for (const [side, m] of [['Left', (p) => p], ['Right', mirror]]) {
    B(side + 'UpLeg', 'Hips', m(HIP));
    B(side + 'Leg', side + 'UpLeg', m(KNEE));
    B(side + 'Foot', side + 'Leg', m(ANKLE));
    B(side + 'ToeBase', side + 'Foot', m(BALL));
    B(side + 'Toe_End', side + 'ToeBase', m(TOE_TIP));
  }
  return defs;
}

// ------------------------------------------------------------------ helpers
function sideHelpers(m) {
  // m: point mirror; q mirror for rotations
  const P = (p) => m(p);
  const Q = (q) => (m === mirror && q ? [q[0], -q[1], -q[2], q[3]] : q);
  return { P, Q };
}

// --------------------------------------------------------------- the shapes
function hoodieShape(bones) {
  const s = new Shape();
  const b = (n) => bones.index[n];
  // torso inside the hoodie (loose fit)
  s.add(ellipsoid([0, 1.285, 0.006], [0.162, 0.15, 0.112]), { k: 0.06, tag: 'hoodie', bone: b('Spine2') });
  s.add(ellipsoid([0, 1.32, -0.045], [0.148, 0.13, 0.074]), { k: 0.05, tag: 'hoodie', bone: b('Spine2') });
  s.add(ellipsoid([0, 1.165, 0.008], [0.155, 0.13, 0.106]), { k: 0.06, tag: 'hoodie', bone: b('Spine1') });
  s.add(ellipsoid([0, 1.045, 0.012], [0.155, 0.12, 0.106]), { k: 0.06, tag: 'hoodie', bone: b('Spine') });
  s.add(ellipsoid([0, 0.962, 0.003], [0.162, 0.042, 0.114]), { k: 0.02, tag: 'rib', bone: b('Hips') });
  // kangaroo pocket (a thin layer with soft edges)
  s.add(roundBox([0, 1.03, 0.108], [0.094, 0.044, 0.0015], 0.005, qEuler(-0.1, 0, 0)), { k: 0.012, tag: 'pocket', bone: b('Spine') });
  // collar ring and the folded hood on the upper back
  s.add(torus([0, 1.458, -0.008], [0, 1, 0.22], 0.068, 0.021), { k: 0.025, tag: 'hoodie', bone: b('Spine2') });
  s.add(ellipsoid([0, 1.425, -0.098], [0.112, 0.082, 0.04], qEuler(-0.28, 0, 0)), { k: 0.03, tag: 'hoodie', bone: b('Spine2') });
  for (const [side, m] of [['Left', (p) => p], ['Right', mirror]]) {
    const { P } = sideHelpers(m);
    s.add(capsule(P([0.03, 1.44, 0.082]), P([0.036, 1.3, 0.118]), 0.0042), { k: 0.003, tag: 'string', bone: b('Spine2') });
    // trapezius slope and deltoid (no shrug)
    s.add(capsule(P([0.055, 1.452, -0.026]), P([0.14, 1.418, -0.02]), 0.034), { k: 0.04, tag: 'hoodie', bone: b('Spine2') });
    s.add(ellipsoid(P([0.162, 1.392, -0.014]), [0.06, 0.062, 0.06]), { k: 0.045, tag: 'hoodie', bone: b(side + 'Arm') });
    const sh = P(SH), el = P(ELBOW), wr = P(WRIST);
    const cuffStart = add(wr, scale(sub(el, wr), 0.2));
    s.add(roundCone(sh, el, 0.058, 0.048), { k: 0.04, tag: 'hoodie', bone: b(side + 'Arm') });
    s.add(roundCone(el, cuffStart, 0.047, 0.04), { k: 0.025, tag: 'hoodie', bone: b(side + 'ForeArm') });
    s.add(roundCone(cuffStart, add(wr, scale(sub(wr, el), 0.03)), 0.038, 0.035), { k: 0.01, tag: 'rib', bone: b(side + 'ForeArm') });
  }
  return s;
}

function jeansShape(bones) {
  const s = new Shape();
  const b = (n) => bones.index[n];
  s.add(ellipsoid([0, 0.93, -0.004], [0.158, 0.1, 0.108]), { k: 0.04, tag: 'jeans', bone: b('Hips') });
  s.add(ellipsoid([0, 0.84, 0.004], [0.06, 0.05, 0.07]), { k: 0.04, tag: 'jeans', bone: b('Hips') });
  for (const [side, m] of [['Left', (p) => p], ['Right', mirror]]) {
    const { P } = sideHelpers(m);
    s.add(ellipsoid(P([0.068, 0.872, -0.053]), [0.082, 0.092, 0.072]), { k: 0.04, tag: 'jeans', bone: b('Hips') });
    const hip = P([0.094, 0.89, 0.0]), knee = P(KNEE), ankle = P(ANKLE);
    s.add(roundCone(hip, knee, 0.085, 0.054), { k: 0.05, tag: 'jeans', bone: b(side + 'UpLeg') });
    s.add(roundCone(knee, add(ankle, [0, 0.075, 0.004]), 0.053, 0.045), { k: 0.03, tag: 'jeans', bone: b(side + 'Leg') });
    // hem: slightly wider, it sits over the shoe collar
    s.add(roundCone(add(ankle, [0, 0.075, 0.004]), add(ankle, [0, 0.03, 0.008]), 0.046, 0.049), { k: 0.012, tag: 'jeans', bone: b(side + 'Leg') });
  }
  return s;
}

function shoeShape(bones) {
  const s = new Shape();
  const b = (n) => bones.index[n];
  const sides = [['Left', (p) => p], ['Right', mirror]];
  // soles first: rounded footprints cut into a 2.3 cm slab (vertical side walls)
  for (const [side, m] of sides) {
    const { P } = sideHelpers(m);
    const f = (v) => P([ANKLE[0] + v[0], v[1], v[2]]);
    s.add(roundCone(f([0.0, 0.012, -0.05]), f([0.006, 0.012, 0.1]), 0.04, 0.047), { k: 0.004, tag: 'sole', bone: b(side + 'Foot') });
    s.add(roundCone(f([0.006, 0.012, 0.1]), f([0.01, 0.014, 0.168]), 0.047, 0.04), { k: 0.004, tag: 'sole', bone: b(side + 'ToeBase') });
  }
  s.cut(abovePlane(0.023));
  for (const [side, m] of sides) {
    const { P, Q } = sideHelpers(m);
    const f = (v) => P([ANKLE[0] + v[0], v[1], v[2]]);
    // upper: heel counter, midfoot, low toe box (a little narrower than the sole)
    s.add(ellipsoid(f([0.0, 0.06, -0.05]), [0.038, 0.05, 0.042]), { k: 0.02, tag: 'heel', bone: b(side + 'Foot') });
    s.add(ellipsoid(f([0.004, 0.05, 0.028]), [0.043, 0.042, 0.078]), { k: 0.025, tag: 'shoe', bone: b(side + 'Foot') });
    s.add(ellipsoid(f([0.009, 0.034, 0.12]), [0.041, 0.024, 0.07]), { k: 0.025, tag: 'shoe', bone: b(side + 'ToeBase') });
    s.add(torus(f([0.0, 0.098, -0.026]), [0, 1, -0.18], 0.034, 0.0095), { k: 0.012, tag: 'collar', bone: b(side + 'Foot') });
    s.add(ellipsoid(f([0.003, 0.092, 0.03]), [0.025, 0.01, 0.048], Q(qEuler(0.38, 0, 0))), { k: 0.01, tag: 'shoe', bone: b(side + 'Foot') });
    for (let i = 0; i < 4; i++) {
      const z = 0.006 + i * 0.02;
      const y = 0.097 - i * 0.0105;
      s.add(capsule(f([-0.017, y, z]), f([0.023, y, z + 0.004]), 0.0032), { k: 0.002, tag: 'lace', bone: b(side + 'Foot') });
    }
  }
  s.cut(belowPlane(0.0005));
  return s;
}

/** Hair volume: three ellipsoids with the face window carved out. inset > 0 shrinks it. */
function hairShape(bones, inset = 0) {
  const s = new Shape();
  const H = bones.index.Head;
  const r = (v) => v.map((x) => x - inset);
  s.add(ellipsoid([0, 1.678, -0.01], r([0.081, 0.085, 0.106])), { k: 0.02, tag: 'hair', bone: H });
  s.add(ellipsoid([0, 1.727, 0.002], r([0.068, 0.036, 0.088])), { k: 0.03, tag: 'hair', bone: H });
  s.add(ellipsoid([0, 1.622, -0.066], r([0.066, 0.046, 0.05])), { k: 0.03, tag: 'hair', bone: H });
  s.add(ellipsoid([0.008, 1.71, 0.056], r([0.062, 0.032, 0.046]), qEuler(0.4, 0.12, 0)), { k: 0.03, tag: 'hair', bone: H });
  for (const sx of [1, -1]) s.add(ellipsoid([sx * 0.07, 1.632, 0.03], r([0.009, 0.026, 0.012])), { k: 0.015, tag: 'hair', bone: H });
  s.sub(ellipsoid([0, 1.6, 0.079], [0.071 + inset, 0.106 + inset, 0.076 + inset]), { k: 0.012 });
  s.sub(ellipsoid([0, 1.555, 0.0], [0.11, 0.052 + inset, 0.12]), { k: 0.02 });
  return s;
}

/** Face, ears and neck. The skull under the hair is carved away (the hair mesh covers it). */
function headShape(bones) {
  const s = new Shape();
  const H = bones.index.Head;
  const N = bones.index.Neck;
  const S2 = bones.index.Spine2;
  // skull and face
  s.add(ellipsoid([0, 1.655, -0.012], [0.075, 0.087, 0.096]), { k: 0.02, tag: 'skin', bone: H });
  s.add(ellipsoid([0, 1.664, 0.033], [0.065, 0.058, 0.06]), { k: 0.03, tag: 'skin', bone: H });
  s.add(ellipsoid([0, 1.598, 0.03], [0.064, 0.068, 0.064]), { k: 0.03, tag: 'skin', bone: H });
  s.add(ellipsoid([0, 1.565, 0.043], [0.05, 0.038, 0.041]), { k: 0.025, tag: 'skin', bone: H });
  s.add(ellipsoid([0, 1.528, 0.072], [0.019, 0.016, 0.016]), { k: 0.018, tag: 'skin', bone: H });
  s.add(capsule([-0.039, 1.661, 0.082], [0.039, 1.661, 0.082], 0.01), { k: 0.022, tag: 'skin', bone: H });
  for (const m of [(p) => p, mirror]) {
    const { P, Q } = sideHelpers(m);
    s.add(ellipsoid(P([0.047, 1.623, 0.056]), [0.02, 0.012, 0.02]), { k: 0.02, tag: 'skin', bone: H });
    s.add(ellipsoid(P([0.043, 1.588, 0.05]), [0.026, 0.026, 0.03]), { k: 0.03, tag: 'skin', bone: H });
    s.add(capsule(P([0.053, 1.566, -0.004]), P([0.02, 1.531, 0.066]), 0.014), { k: 0.025, tag: 'skin', bone: H });
  }
  // eyes: shallow sockets and almond openings (their edges are the lids)
  for (const m of [(p) => p, mirror]) {
    const { P } = sideHelpers(m);
    s.sub(ellipsoid(P([0.0325, 1.6395, 0.0885]), [0.017, 0.0095, 0.009]), { k: 0.009 });
  }
  for (const m of [(p) => p, mirror]) {
    const { P, Q } = sideHelpers(m);
    s.add(ellipsoid(P([0.0325, 1.6405, 0.0848]), [0.0152, 0.0085, 0.0098]), { k: 0.006, tag: 'lid', bone: H });
    s.add(ellipsoid(P([0.0325, 1.6305, 0.0852]), [0.0142, 0.006, 0.0088]), { k: 0.006, tag: 'lid', bone: H });
    s.sub(ellipsoid(P([0.0328, 1.6356, 0.0958]), [0.0138, 0.0052, 0.0105], Q(qEuler(0, 0, 0.07))), { k: 0.0022 });
  }
  // nose
  s.add(roundCone([0, 1.647, 0.089], [0, 1.606, 0.108], 0.0062, 0.0085), { k: 0.012, tag: 'skin', bone: H });
  s.add(sphere([0, 1.601, 0.1085], 0.0094), { k: 0.008, tag: 'skin', bone: H });
  for (const m of [(p) => p, mirror]) {
    const { P } = sideHelpers(m);
    s.add(ellipsoid(P([0.0118, 1.5985, 0.0985]), [0.0074, 0.0062, 0.0074]), { k: 0.007, tag: 'skin', bone: H });
  }
  for (const m of [(p) => p, mirror]) {
    const { P } = sideHelpers(m);
    s.sub(ellipsoid(P([0.0064, 1.5928, 0.1025]), [0.0034, 0.002, 0.0038]), { k: 0.0018 });
  }
  // mouth: modest lips that blend into the face
  s.add(ellipsoid([0, 1.5742, 0.088], [0.0245, 0.0056, 0.0068]), { k: 0.008, tag: 'lip', bone: H });
  s.add(ellipsoid([0, 1.5612, 0.0866], [0.0215, 0.0062, 0.0068]), { k: 0.008, tag: 'lip', bone: H });
  s.sub(ellipsoid([0, 1.5677, 0.094], [0.0225, 0.0011, 0.0065]), { k: 0.0016 });
  // ears
  for (const m of [(p) => p, mirror]) {
    const { P, Q } = sideHelpers(m);
    s.add(ellipsoid(P([0.077, 1.628, -0.008]), [0.0085, 0.029, 0.017], Q(qEuler(-0.08, 0.32, 0))), { k: 0.006, tag: 'skin', bone: H });
    s.add(sphere(P([0.077, 1.601, -0.004]), 0.0075), { k: 0.006, tag: 'skin', bone: H });
  }
  for (const m of [(p) => p, mirror]) {
    const { P, Q } = sideHelpers(m);
    s.sub(ellipsoid(P([0.0835, 1.625, -0.005]), [0.0055, 0.0135, 0.0085], Q(qEuler(0, 0.32, 0))), { k: 0.003 });
  }
  // neck (goes down into the hoodie collar)
  s.add(roundCone([0, 1.425, -0.012], [0, 1.57, -0.024], 0.057, 0.05), { k: 0.02, tag: 'skin', bone: N });
  s.add(ellipsoid([0, 1.498, 0.04], [0.01, 0.012, 0.008]), { k: 0.012, tag: 'skin', bone: N });
  for (const m of [(p) => p, mirror]) {
    const { P } = sideHelpers(m);
    s.add(capsule(P([0.058, 1.6, -0.022]), P([0.016, 1.452, 0.032]), 0.011), { k: 0.02, tag: 'skin', bone: N });
  }
  s.cut(belowPlane(1.44));
  void S2;
  return s;
}

function handShape(bones, side) {
  const m = side === 'Left' ? (p) => p : mirror;
  const { P } = sideHelpers(m);
  const s = new Shape();
  const b = (n) => bones.index[side + n];
  const qHand = qFromBasisLocal(HAND_A, HAND_N, HAND_T, side === 'Right');
  const wp = (v) => P(handP(v));
  // wrist (goes into the sleeve cuff), palm, thenar and hypothenar pads
  s.add(roundCone(P(add(WRIST, scale(HAND_A, -0.05))), P(add(WRIST, scale(HAND_A, 0.012))), 0.026, 0.027), { k: 0.012, tag: 'skin', bone: b('Hand') });
  s.add(ellipsoid(wp([0.0, 0.0, 0.0]), [0.028, 0.02, 0.031], qHand), { k: 0.012, tag: 'skin', bone: b('Hand') });
  s.add(ellipsoid(wp([0.045, 0.001, 0.0]), [0.046, 0.0145, 0.04], qHand), { k: 0.012, tag: 'skin', bone: b('Hand') });
  s.add(ellipsoid(wp([0.074, 0.0, -0.001]), [0.026, 0.0125, 0.042], qHand), { k: 0.012, tag: 'skin', bone: b('Hand') });
  s.add(ellipsoid(wp([0.035, 0.009, 0.024]), [0.03, 0.012, 0.019], qHand), { k: 0.01, tag: 'skin', bone: b('HandThumb1') });
  s.add(ellipsoid(wp([0.04, 0.007, -0.026]), [0.032, 0.0095, 0.014], qHand), { k: 0.01, tag: 'skin', bone: b('Hand') });
  // knuckle ridge
  s.add(capsule(wp([0.09, -0.004, 0.026]), wp([0.082, -0.003, -0.027]), 0.0095), { k: 0.01, tag: 'skin', bone: b('Hand') });
  // fingers
  for (const [name, kn, lens, radii, spread, curl] of FINGERS) {
    const c = fingerChain(kn, lens, spread, curl).map(P);
    for (let i = 0; i < 3; i++) {
      s.add(roundCone(c[i], c[i + 1], radii[i], radii[Math.min(2, i + 1)] * (i === 2 ? 0.9 : 1)), { k: i === 0 ? 0.006 : 0.003, tag: i === 2 ? 'tip' : 'skin', bone: b('Hand' + name + (i + 1)) });
    }
  }
  const t = THUMB.map(P);
  s.add(roundCone(t[0], t[1], 0.0135, 0.0112), { k: 0.008, tag: 'skin', bone: b('HandThumb1') });
  s.add(roundCone(t[1], t[2], 0.0112, 0.0098), { k: 0.003, tag: 'skin', bone: b('HandThumb2') });
  s.add(roundCone(t[2], t[3], 0.0098, 0.0086), { k: 0.003, tag: 'tip', bone: b('HandThumb3') });
  return s;
}

// --------------------------------------------------------------- painting
const hex = (h) => {
  const c = [(h >> 16) & 255, (h >> 8) & 255, h & 255].map((v) => v / 255);
  return c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); // sRGB -> linear
};
function hash3(x, y, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(p, f) {
  const x = p[0] * f, y = p[1] * f, z = p[2] * f;
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  let r = 0;
  for (let c = 0; c < 8; c++) {
    const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
    r += hash3(xi + dx, yi + dy, zi + dz) * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
  }
  return r;
}

export const PALETTE = {
  skin: 0xe2b394,
  skinWarm: 0xe0a089,
  lip: 0xc07c72,
  brow: 0x2b1d16,
  hair: 0x21160f,
  hoodie: 0x2d53cf,
  rib: 0x2343a8,
  string: 0xe9e9e6,
  jeans: 0x2c3c58,
  jeansFade: 0x4a5f82,
  shoe: 0xeeeeec,
  heel: 0xb7bdc6,
  sole: 0xf3f2ec,
  lace: 0xf6f6f6,
  nail: 0xe9c2b0,
};

function paint(tag, p, n, extra) {
  const C = (h) => hex(h);
  const nz = vnoise(p, 160);
  const nz2 = vnoise(p, 22);
  switch (tag) {
    case 'hoodie':
    case 'pocket': {
      const c = C(PALETTE.hoodie);
      const k = 0.92 + nz * 0.1 + nz2 * 0.05;
      return [c[0] * k, c[1] * k, c[2] * k, 'cloth'];
    }
    case 'rib': {
      const c = C(PALETTE.rib);
      const r = 0.94 + nz * 0.08;
      return [c[0] * r, c[1] * r, c[2] * r, 'cloth'];
    }
    case 'string':
      return [...C(PALETTE.string), 'cloth'];
    case 'jeans': {
      const a = C(PALETTE.jeans);
      const f = C(PALETTE.jeansFade);
      // fades on the front of the thighs and knees, darker in the creases
      const fade = clamp(smoothstep(0.0, 0.8, n[2]) * (smoothstep(0.32, 0.6, p[1]) * 0.7 + 0.3) * (0.6 + nz2 * 0.8), 0, 1);
      const tw = 0.93 + nz * 0.09;
      return [mix(a[0], f[0], fade) * tw, mix(a[1], f[1], fade) * tw, mix(a[2], f[2], fade) * tw, 'cloth'];
    }
    case 'shoe':
    case 'collar': {
      const c = C(PALETTE.shoe);
      const k = 0.96 + nz * 0.05;
      return [c[0] * k, c[1] * k, c[2] * k, 'shoe'];
    }
    case 'heel':
      return [...C(PALETTE.heel), 'shoe'];
    case 'sole':
      return [...C(PALETTE.sole), 'shoe'];
    case 'lace':
      return [...C(PALETTE.lace), 'shoe'];
    case 'hair': {
      const c = C(PALETTE.hair);
      const k = 0.85 + nz * 0.3;
      // short taper: the lowest few mm at the sides and the nape let some skin through
      const sk = C(PALETTE.skin);
      const fade = p[2] < 0.05 ? smoothstep(1.6, 1.575, p[1]) * 0.55 + smoothstep(1.645, 1.61, p[1]) * 0.25 * smoothstep(0.06, 0.08, Math.abs(p[0])) : 0;
      return [mix(c[0] * k, sk[0] * 0.7, fade), mix(c[1] * k, sk[1] * 0.7, fade), mix(c[2] * k, sk[2] * 0.7, fade), 'hair'];
    }
    case 'lip':
    case 'tip':
    case 'lid':
    case 'skin':
    default: {
      let c = C(PALETTE.skin);
      const warm = C(PALETTE.skinWarm);
      let red = 0;
      if (extra.part === 'head') {
        for (const m of [1, -1]) red += Math.max(0, 1 - Math.hypot(p[0] - m * 0.044, p[1] - 1.607, p[2] - 0.076) / 0.026) * 0.35;
        red += Math.max(0, 1 - Math.hypot(p[0], p[1] - 1.601, p[2] - 0.11) / 0.016) * 0.3;
        if (Math.abs(p[0]) > 0.072) red += 0.2; // ears
        // lips: colour fades in toward the mouth (no hard edge)
        const lipD = Math.hypot(p[0] / 0.021, (p[1] - 1.5675) / 0.0115);
        const lipK = smoothstep(1.15, 0.7, lipD) * smoothstep(0.08, 0.087, p[2]);
        // eyebrows: soft arcs above the eyes
        let brow = 0;
        for (const m of [1, -1]) {
          const x = p[0] * m;
          const t = clamp((x - 0.011) / 0.046, 0, 1);
          const yb = 1.6525 + 0.0055 * Math.sin(t * Math.PI * 0.85) - 0.003 * t * t;
          const th = 0.0042 * (1.1 - 0.6 * t);
          if (x > 0.008 && x < 0.06 && p[2] > 0.065) brow = Math.max(brow, smoothstep(th, th * 0.45, Math.abs(p[1] - yb)) * smoothstep(0.008, 0.016, x) * smoothstep(0.06, 0.052, x));
        }
        // faint stubble shadow on the jaw and upper lip
        const jaw = smoothstep(1.585, 1.535, p[1]) * smoothstep(0.03, 0.08, p[2]) * 0.12 + Math.max(0, 1 - Math.hypot(p[0] / 0.02, (p[1] - 1.582) / 0.006)) * 0.08;
        c = c.map((v) => mix(v, v * 0.82, jaw));
        const k = 0.97 + nz * 0.05;
        let out = [mix(c[0], warm[0], red) * k, mix(c[1], warm[1], red) * k, mix(c[2], warm[2], red) * k];
        const lip = C(PALETTE.lip);
        out = out.map((v, i) => mix(v, lip[i], lipK * 0.85));
        const bc = C(PALETTE.brow);
        out = out.map((v, i) => mix(v, bc[i] * (0.85 + nz * 0.3), brow * 0.92));
        return [out[0], out[1], out[2], 'skin'];
      }
      if (extra.part === 'hand' && extra.nail) {
        const nc = C(PALETTE.nail);
        return [nc[0], nc[1], nc[2], 'skin'];
      }
      if (extra.part === 'hand') red = 0.12 + nz2 * 0.15;
      const k = 0.96 + nz * 0.06;
      return [mix(c[0], warm[0], red) * k, mix(c[1], warm[1], red) * k, mix(c[2], warm[2], red) * k, 'skin'];
    }
  }
}

// --------------------------------------------------------------- skinning
function skinWeights(shape, p, bones, lateralOf) {
  const ds = shape.addDistances(p, 0.04);
  if (!ds.length) return [[0, 1]];
  let dmin = Infinity;
  for (const [, d] of ds) dmin = Math.min(dmin, d);
  const acc = new Map();
  for (const [i, d] of ds) {
    const it = shape.items[i];
    const bone = it.bone;
    const side = lateralOf[bone];
    if (side !== 0 && Math.sign(p[0]) !== side && Math.abs(p[0]) > 0.012) continue;
    const sigma = Math.max(0.0015, it.k * 0.5);
    const w = Math.exp(-Math.max(0, d - dmin) / sigma);
    if (w < 1e-3) continue;
    acc.set(bone, (acc.get(bone) || 0) + w);
  }
  const arr = [...acc.entries()].sort((a, c) => c[1] - a[1]).slice(0, 4);
  const tot = arr.reduce((a, c) => a + c[1], 0) || 1;
  return arr.map(([bn, w]) => [bn, w / tot]);
}

function dominantTag(shape, p) {
  let best = null;
  let bd = Infinity;
  for (const [i, d] of shape.addDistances(p, 0.03)) {
    if (d < bd) {
      bd = d;
      best = shape.items[i].tag;
    }
  }
  return best || 'skin';
}

function buildPart(shape, bones, opts, part, lateralOf, extraFn = () => ({}), extraHidden = null) {
  const t0 = Date.now();
  const mesh = meshShape(shape, opts);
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
    const tag = dominantTag(shape, p);
    const extra = { part, ...extraFn(p, n, tag) };
    const c = paint(tag, p, n, extra);
    const ao = mesh.ao ? mix(opts.aoMin ?? 0.45, 1, mesh.ao[v]) : 1;
    colors[v * 3] = c[0] * ao;
    colors[v * 3 + 1] = c[1] * ao;
    colors[v * 3 + 2] = c[2] * ao;
    mat[v] = c[3];
    const w = skinWeights(shape, p, bones, lateralOf);
    for (let j = 0; j < 4; j++) {
      skinIndex[v * 4 + j] = w[j] ? w[j][0] : 0;
      skinWeight[v * 4 + j] = w[j] ? w[j][1] : 0;
    }
  }
  // drop triangles that are completely hidden (e.g. the skull under the hair)
  let idx = mesh.indices;
  if (extraHidden) {
    const hid = new Uint8Array(nv);
    for (let v = 0; v < nv; v++) hid[v] = extraHidden(mesh.positions[v]) ? 1 : 0;
    const keep = [];
    for (let t = 0; t < idx.length; t += 3) if (!(hid[idx[t]] && hid[idx[t + 1]] && hid[idx[t + 2]])) keep.push(idx[t], idx[t + 1], idx[t + 2]);
    idx = keep;
  }
  // material groups (by majority of each triangle's vertices)
  const byMat = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const a = mat[idx[t]], b = mat[idx[t + 1]], c = mat[idx[t + 2]];
    const m = a === b || a === c ? a : b === c ? b : a;
    if (!byMat.has(m)) byMat.set(m, []);
    byMat.get(m).push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const indices = new Uint32Array(idx.length);
  const groups = [];
  let off = 0;
  for (const [m, list] of byMat) {
    indices.set(list, off);
    groups.push({ start: off, count: list.length, material: m });
    off += list.length;
  }
  return { name: part, positions, normals, colors, skinIndex, skinWeight, indices, groups, stats: { ...mesh.stats, tris: indices.length / 3, ms: Date.now() - t0 } };
}

// ------------------------------------------------------------------ hair
function hairCards(headShapeHairOnly, headMesh, count, seed = 7) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  // candidate roots: head vertices painted as hair
  const roots = [];
  const P = headMesh.positions;
  const Nn = headMesh.normals;
  const nv = P.length / 3;
  const isHair = (x, y, z) => headShapeHairOnly.eval([x, y, z]) < 0.0025;
  for (let v = 0; v < nv; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    if (isHair(x, y, z) && Nn[v * 3 + 1] > -0.4) roots.push(v);
  }
  const pos = [];
  const nrm = [];
  const uv = [];
  const ind = [];
  const crown = [0, 1.742, -0.055];
  const sdf = (p) => headShapeHairOnly.eval(p);
  const grad = (p) => {
    const e = 0.001;
    return norm([sdf([p[0] + e, p[1], p[2]]) - sdf([p[0] - e, p[1], p[2]]), sdf([p[0], p[1] + e, p[2]]) - sdf([p[0], p[1] - e, p[2]]), sdf([p[0], p[1], p[2] + e]) - sdf([p[0], p[1], p[2] - e])]);
  };
  for (let c = 0; c < count && roots.length; c++) {
    const v = roots[Math.floor(rnd() * roots.length)];
    let p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    let n = [Nn[v * 3], Nn[v * 3 + 1], Nn[v * 3 + 2]];
    // combing direction: away from the crown, forward over the forehead, down at the back
    let dir = sub(p, crown);
    dir[1] -= 0.04;
    if (p[2] > 0.03) dir = add(dir, [0, 0, 0.06]);
    dir = norm(sub(dir, scale(n, dot(dir, n))));
    const length = (p[2] > 0.04 ? 0.05 : p[1] < 1.63 ? 0.035 : 0.06) * (0.7 + rnd() * 0.6);
    const width = 0.011 + rnd() * 0.008;
    const segs = 6;
    const off = 0.0015 + rnd() * 0.0035;
    const base = pos.length / 3;
    const u0 = Math.floor(rnd() * 4) / 4;
    p = add(p, scale(n, -0.002));
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const side = norm(cross(n, dir));
      const w = width * (1 - t * 0.55);
      const q = add(p, scale(n, off * t));
      pos.push(...add(q, scale(side, -w / 2)), ...add(q, scale(side, w / 2)));
      nrm.push(...n, ...n);
      uv.push(u0, t, u0 + 0.25, t);
      if (i < segs) {
        const a = base + i * 2;
        ind.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      // advance along the surface, bending down a little (gravity)
      const step = length / segs;
      let np = add(p, scale(add(dir, [0, -0.25 * t, 0]), step));
      const d = sdf(np);
      const g = grad(np);
      if (d > -0.01) np = sub(np, scale(g, d - 0.0005)); // hug the hair volume
      const nd = norm(sub(np, p));
      p = np;
      n = g;
      dir = norm(sub(nd, scale(n, dot(nd, n))));
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nrm), uvs: new Float32Array(uv), indices: new Uint32Array(ind) };
}

// -------------------------------------------------------------- build all
export const LOD = {
  high: { body: 0.012, shoe: 0.007, head: 0.0032, hair: 0.0055, hand: 0.0031, hairCards: 420 },
  low: { body: 0.018, shoe: 0.0105, head: 0.0048, hair: 0.008, hand: 0.0046, hairCards: 220 },
};

export function buildHuman(level = 'high') {
  const t0 = Date.now();
  const L = LOD[level] ?? LOD.high;
  const defs = skeleton();
  const index = {};
  defs.forEach((d, i) => (index[d.name] = i));
  const bones = { defs, index };
  const lateralOf = defs.map((d) => (d.name.startsWith('Left') ? 1 : d.name.startsWith('Right') ? -1 : 0));
  const parts = [];
  parts.push(buildPart(hoodieShape(bones), bones, { cell: L.body, aoDist: 0.05 }, 'hoodie', lateralOf));
  parts.push(buildPart(jeansShape(bones), bones, { cell: L.body, aoDist: 0.05 }, 'jeans', lateralOf));
  parts.push(buildPart(shoeShape(bones), bones, { cell: L.shoe, aoDist: 0.02 }, 'shoes', lateralOf));
  const hairVol = hairShape(bones);
  const hairIn = hairShape(bones, 0.003);
  parts.push(buildPart(headShape(bones), bones, { cell: L.head, aoDist: 0.012, aoMin: 0.62 }, 'head', lateralOf, () => ({}), (p) => hairIn.eval(p) < 0));
  const hairPart = buildPart(hairVol, bones, { cell: L.hair, aoDist: 0.02 }, 'hair', lateralOf);
  parts.push(hairPart);
  for (const side of ['Left', 'Right']) {
    const hs = handShape(bones, side);
    const tips = FINGERS.map((f) => fingerChain(f[1], f[2], f[4], f[5])).concat([THUMB]);
    const m = side === 'Left' ? (p) => p : mirror;
    const nailFn = (p, n) => {
      // dorsal side of each distal phalanx, toward the tip
      for (const c of tips) {
        const dip = m(c[2]), tip = m(c[3]);
        const ax = norm(sub(tip, dip));
        const t = dot(sub(p, dip), ax) / len(sub(tip, dip));
        const dorsal = m(scale(HAND_N, -1));
        if (t > 0.38 && t < 1.05 && dot(n, dorsal) > 0.45 && len(sub(p, add(dip, scale(ax, t * len(sub(tip, dip)))))) < 0.013) return { nail: true };
      }
      return {};
    };
    parts.push(buildPart(hs, bones, { cell: L.hand, aoDist: 0.008 }, 'hand', lateralOf, nailFn));
    parts[parts.length - 1].name = 'hand' + side;
  }
  // hair cards ride on the Head bone (rigid)
  const hair = hairCards(hairVol, hairPart, L.hairCards);
  const eyes = [1, -1].map((m) => ({ center: [0.0326 * m, 1.6356, 0.0805], radius: 0.0121, bone: index.Head }));
  return { bones: defs, parts, hair, hairBone: index.Head, eyes, stats: { ms: Date.now() - t0, level } };
}
