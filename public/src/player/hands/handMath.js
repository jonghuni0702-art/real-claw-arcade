// 1.3: helpers for the procedural hand (re-exports the 0.8 SDF toolkit, adds a basis quaternion).
export { Shape, roundCone, roundBox, ellipsoid, sphere, add, sub, scale, norm, cross, dot, len, mix, clamp, smoothstep } from '../human/sdf.js';
import { norm, cross } from '../human/sdf.js';
import { qFromMatrix } from '../human/rig.js';

/** Rotation whose local x points along `aim` and local y as close to `up` as possible. */
export function qFromBasis(aim, up) {
  const x = norm(aim);
  const z = norm(cross(x, up));
  const y = cross(z, x);
  return qFromMatrix(x, y, z);
}
