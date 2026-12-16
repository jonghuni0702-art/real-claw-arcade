/**
 * Pure-JS skeleton for the procedural human (0.8): forward kinematics,
 * world-space rotation setters and a two-bone IK with a pole, on plain arrays.
 * The game copies the result into THREE.Bone objects; the Node tests use it
 * directly (pose rendering, foot-slide measurement).
 *
 * Bind pose: every bone has identity rotation, so a bone's local axes are
 * the character's axes (+x = character's left, +y = up, +z = forward).
 */
import { add, sub, scale, dot, cross, len, norm, qMul, qConj, qRot, qAxis } from './sdf.js';

export { qMul, qConj, qRot, qAxis };

/** Quaternion rotating unit vector a onto unit vector b (shortest arc). */
export function qFromTo(a, b) {
  const d = dot(a, b);
  if (d < -0.999999) {
    let ax = cross([1, 0, 0], a);
    if (len(ax) < 1e-6) ax = cross([0, 1, 0], a);
    return qAxis(ax, Math.PI);
  }
  const c = cross(a, b);
  const q = [c[0], c[1], c[2], 1 + d];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Rotation whose +z maps to `fwd` and +y to `up` (orthonormalised). */
export function qBasis(aim, up, aimAxis = 'y') {
  // columns of the rotation matrix: x, y, z
  let y, z, x;
  if (aimAxis === 'y') {
    y = norm(aim);
    x = norm(cross(y, up)); // up acts as the reference "z" (forward)
    z = cross(x, y);
  } else {
    z = norm(aim);
    x = norm(cross(up, z));
    y = cross(z, x);
  }
  return qFromMatrix(x, y, z);
}

export function qFromMatrix(x, y, z) {
  // m = [x y z] columns
  const m00 = x[0], m01 = y[0], m02 = z[0];
  const m10 = x[1], m11 = y[1], m12 = z[1];
  const m20 = x[2], m21 = y[2], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function qSlerp(a, b, t) {
  let [bx, by, bz, bw] = b;
  let c = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (c < 0) {
    c = -c;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  if (c > 0.9995) {
    const q = [a[0] + (bx - a[0]) * t, a[1] + (by - a[1]) * t, a[2] + (bz - a[2]) * t, a[3] + (bw - a[3]) * t];
    const l = Math.hypot(q[0], q[1], q[2], q[3]);
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  }
  const th = Math.acos(c);
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}

export class Rig {
  /** defs: [{ name, parent (index or -1), head: [x,y,z] }] in parent-first order. */
  constructor(defs) {
    this.defs = defs;
    this.n = defs.length;
    this.index = {};
    this.parent = new Int16Array(this.n);
    this.offset = [];
    this.q = [];
    this.wp = [];
    this.wq = [];
    this.bindHead = [];
    for (let i = 0; i < this.n; i++) {
      const d = defs[i];
      this.index[d.name] = i;
      this.parent[i] = d.parent;
      this.bindHead.push(d.head.slice());
      const ph = d.parent >= 0 ? defs[d.parent].head : [0, 0, 0];
      this.offset.push(sub(d.head, ph));
      this.q.push([0, 0, 0, 1]);
      this.wp.push(d.head.slice());
      this.wq.push([0, 0, 0, 1]);
    }
    this.children = Array.from({ length: this.n }, () => []);
    for (let i = 0; i < this.n; i++) if (this.parent[i] >= 0) this.children[this.parent[i]].push(i);
    // character placement (feet point on the ground, yaw)
    this.rootPos = [0, 0, 0];
    this.rootQuat = [0, 0, 0, 1];
    // local translation override of the root bone (pelvis motion)
    this.rootOffset = this.offset[0].slice();
  }

  bone(name) {
    return this.index[name];
  }

  reset() {
    for (let i = 0; i < this.n; i++) this.q[i] = [0, 0, 0, 1];
    this.rootOffset = this.offset[0].slice();
  }

  /** World transforms of bone i and its descendants (parents must be current). */
  updateWorld(start = 0) {
    const stack = [start];
    while (stack.length) {
      const i = stack.pop();
      const p = this.parent[i];
      if (p < 0) {
        this.wq[i] = qMul(this.rootQuat, this.q[i]);
        this.wp[i] = add(this.rootPos, qRot(this.rootQuat, this.rootOffset));
      } else {
        this.wq[i] = qMul(this.wq[p], this.q[i]);
        this.wp[i] = add(this.wp[p], qRot(this.wq[p], this.offset[i]));
      }
      for (const c of this.children[i]) stack.push(c);
    }
  }

  /** Make bone i's world rotation equal q (its parent must be current). */
  setWorldQuat(i, q) {
    const p = this.parent[i];
    const pw = p < 0 ? this.rootQuat : this.wq[p];
    this.q[i] = qMul(qConj(pw), q);
  }

  /** World direction of a bind-pose vector carried by bone i. */
  dir(i, v) {
    return qRot(this.wq[i], v);
  }

  /** Bind direction from bone i to bone j (unit). */
  bindDir(i, j) {
    return norm(sub(this.bindHead[j], this.bindHead[i]));
  }

  /**
   * Two-bone IK: bones a -> b -> c (c = end, e.g. the ankle). The end reaches
   * `target`; the middle joint bends toward `pole` (a world direction). Each
   * bone's world rotation is built from its bind aim/up pair, so the twist is
   * defined every frame (no drift). upBind: bind-pose "pole" direction.
   * Returns the reach ratio (1 = fully stretched).
   */
  twoBoneIK(a, b, c, target, pole, upBind) {
    this.updateWorld(a);
    const A = this.wp[a];
    const la = len(sub(this.bindHead[b], this.bindHead[a]));
    const lb = len(sub(this.bindHead[c], this.bindHead[b]));
    let toT = sub(target, A);
    let dist = len(toT);
    const maxR = (la + lb) * 0.9995;
    const minR = Math.abs(la - lb) + 1e-4;
    const u = dist > 1e-6 ? scale(toT, 1 / dist) : [0, -1, 0];
    const reach = dist / (la + lb);
    dist = Math.min(maxR, Math.max(minR, dist));
    // knee angle (law of cosines)
    const cosA = Math.max(-1, Math.min(1, (la * la + dist * dist - lb * lb) / (2 * la * dist)));
    const alpha = Math.acos(cosA);
    let v = sub(pole, scale(u, dot(pole, u)));
    if (len(v) < 1e-6) v = Math.abs(u[1]) < 0.9 ? cross(u, [0, 1, 0]) : cross(u, [1, 0, 0]);
    v = norm(v);
    const Bp = add(A, add(scale(u, la * Math.cos(alpha)), scale(v, la * Math.sin(alpha))));
    const T = add(A, scale(u, dist));
    const aimA = norm(sub(Bp, A));
    const aimB = norm(sub(T, Bp));
    const bindA = this.bindDir(a, b);
    const bindB = this.bindDir(b, c);
    const qa = qMul(qBasis(aimA, v), qConj(qBasis(bindA, upBind)));
    const qb = qMul(qBasis(aimB, v), qConj(qBasis(bindB, upBind)));
    this.setWorldQuat(a, qa);
    this.updateWorld(a);
    this.setWorldQuat(b, qb);
    this.updateWorld(b);
    return reach;
  }

  /** Point bone i's bind aim (toward bone j) along `aim`, with `up` for the twist. */
  aim(i, j, aim, up, upBind) {
    const q = qMul(qBasis(norm(aim), up), qConj(qBasis(this.bindDir(i, j), upBind)));
    this.setWorldQuat(i, q);
    this.updateWorld(i);
  }
}
