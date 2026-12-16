import * as THREE from 'three';

/**
 * World-space helpers for posing THREE bones on top of an animation (0.9).
 * They work with any rest orientation (Mixamo, 3ds Max Biped, ...): every
 * change is a world-space delta rotation. Temporaries are reused (no
 * per-frame allocation).
 */
const _pq = new THREE.Quaternion();
const _wq = new THREE.Quaternion();
const _dq = new THREE.Quaternion();
const _A = new THREE.Vector3();
const _B = new THREE.Vector3();
const _C = new THREE.Vector3();
const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _Bt = new THREE.Vector3();
const _d1 = new THREE.Vector3();
const _d2 = new THREE.Vector3();

/** Rotate a bone by a world-space delta rotation and refresh its subtree. */
export function applyWorldDelta(bone, dq) {
  if (bone.parent) bone.parent.getWorldQuaternion(_pq);
  else _pq.identity();
  bone.getWorldQuaternion(_wq);
  _wq.premultiply(dq);
  bone.quaternion.copy(_pq.invert().multiply(_wq));
  bone.updateMatrixWorld(true);
}

/** Set a bone's world rotation. */
export function setWorldQuaternion(bone, q) {
  if (bone.parent) bone.parent.getWorldQuaternion(_pq);
  else _pq.identity();
  bone.quaternion.copy(_pq.invert().multiply(q));
  bone.updateMatrixWorld(true);
}

/**
 * Two-bone IK: a (upper) -> b (middle) -> c (end) so that c reaches target.
 * The middle joint bends in its current plane, or toward `pole` (world
 * direction) if given. weight blends from the current pose (0) to solved (1).
 */
export function twoBoneIK(a, b, c, target, weight = 1, pole = null) {
  if (weight <= 0) return;
  a.getWorldPosition(_A);
  b.getWorldPosition(_B);
  c.getWorldPosition(_C);
  const la = _A.distanceTo(_B);
  const lb = _B.distanceTo(_C);
  // blend the target from the current end position
  _Bt.copy(_C).lerp(target, weight);
  const dist = Math.min(la + lb - 1e-4, Math.max(Math.abs(la - lb) + 1e-4, _A.distanceTo(_Bt)));
  _u.copy(_Bt).sub(_A).normalize();
  if (pole) _v.copy(pole);
  else _v.copy(_B).sub(_A);
  _v.addScaledVector(_u, -_v.dot(_u));
  if (_v.lengthSq() < 1e-10) _v.set(0, 0, 1).addScaledVector(_u, -_u.z);
  _v.normalize();
  const cosA = Math.max(-1, Math.min(1, (la * la + dist * dist - lb * lb) / (2 * la * dist)));
  const alpha = Math.acos(cosA);
  // where the middle joint should be
  _d2.copy(_A).addScaledVector(_u, la * Math.cos(alpha)).addScaledVector(_v, la * Math.sin(alpha));
  _d1.copy(_B).sub(_A).normalize();
  _d2.sub(_A).normalize();
  applyWorldDelta(a, _dq.setFromUnitVectors(_d1, _d2));
  b.getWorldPosition(_B);
  c.getWorldPosition(_C);
  _d1.copy(_C).sub(_B).normalize();
  _d2.copy(_A).addScaledVector(_u, dist).sub(_B).normalize();
  applyWorldDelta(b, _dq.setFromUnitVectors(_d1, _d2));
}
