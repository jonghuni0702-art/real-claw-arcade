import * as THREE from 'three';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { PLAYER } from '../config.js';
import { OPT } from '../core/Optimizations.js';

const _target = new THREE.Vector3();
const _look = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _m = new THREE.Matrix4();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _up = new THREE.Vector3();

// Camera poses while operating a machine (machine-local: position, look-at)
const MACHINE_VIEWS = [
  { name: '정면', pos: [0.0, 1.62, 1.32], look: [0.0, 1.13, 0.0] },
  { name: '측면', pos: [1.5, 1.48, 0.3], look: [0.0, 1.1, 0.0] },
  { name: '위', pos: [0.0, 1.96, 1.06], look: [0.0, 0.96, -0.02] },
  // 0.8: behind the player, the character operating the machine is in view
  { name: '플레이어', pos: [0.62, 1.86, 2.55], look: [-0.05, 1.12, 0.45], showsPlayer: true },
];
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * First-person / third-person / machine cameras with smooth transitions.
 * Third person keeps the camera out of walls with a physics ray cast.
 */
export class CameraRig {
  constructor(camera, physics) {
    this.camera = camera;
    this.physics = physics;
    this.mode = 'first'; // 'first' | 'third'
    this.seat = null; // 2.4: { x, y (ground), z, drop } while sitting on a park bench
    this.machine = null;
    this.machineView = 0;
    this.tpDistance = PLAYER.thirdPersonDistance;
    this.bob = 0;

    this.transition = 1;
    this.fromPos = new THREE.Vector3();
    this.fromQuat = new THREE.Quaternion();
    this.smoothTP = new THREE.Vector3();
    this.hasSmooth = false;
    this.focus = null; // { pos, look } world-space shot (key locker cut-scene)
    // reused third-person wall ray (no allocation per frame)
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    this.rayCache = { px: NaN, py: 0, pz: 0, dx: 0, dy: 0, dz: 0, len: 0, age: 0 };
    this.rayCasts = 0; // physics ray casts for the camera (tests / perf panel)
    // 0.8: smoothed third-person aim and pivot, first-person bob phase/amplitude
    this.camYaw = 0;
    this.camPitch = 0;
    this.pivot = new THREE.Vector3();
    this.pivotVel = new THREE.Vector3();
    this.bobAmp = 0;
    this.bobScale = PLAYER.headBob;
  }

  /** Fly to a fixed shot (pos -> look), or back to normal with null. */
  setFocus(focus) {
    this.focus = focus;
    this._beginTransition();
  }

  static get machineViews() {
    return MACHINE_VIEWS;
  }

  _beginTransition() {
    this.fromPos.copy(this.camera.position);
    this.fromQuat.copy(this.camera.quaternion);
    this.transition = 0;
  }

  toggleMode() {
    this.mode = this.mode === 'first' ? 'third' : 'first';
    this._beginTransition();
    this.hasSmooth = false;
    return this.mode;
  }

  enterMachine(machine, view = 0) {
    this.machine = machine;
    this.machineView = view;
    this._beginTransition();
  }

  /** Camera poses of the current machine (1.0: a machine can bring its own). */
  get views() {
    return (this.machine && this.machine.views) || MACHINE_VIEWS;
  }

  /** The current machine view shows the player character (behind view). */
  get showsPlayer() {
    return !!(this.machine && this.views[this.machineView]?.showsPlayer);
  }

  static get behindView() {
    return MACHINE_VIEWS.findIndex((v) => v.showsPlayer);
  }

  cycleMachineView() {
    this.machineView = (this.machineView + 1) % this.views.length;
    this._beginTransition();
    return this.views[this.machineView].name;
  }

  exitMachine() {
    this.machine = null;
    this._beginTransition();
    this.hasSmooth = false;
  }

  get label() {
    if (this.machine) return `기계 · ${this.views[this.machineView].name}`;
    return this.mode === 'first' ? '1인칭' : '3인칭';
  }

  /** Computes the desired camera pose into (pos, quat). */
  _desired(dt, player, pos, quat) {
    if (this.focus) {
      pos.copy(this.focus.pos);
      _m.lookAt(pos, this.focus.look, THREE.Object3D.DEFAULT_UP);
      quat.setFromRotationMatrix(_m);
      return;
    }
    if (this.machine) {
      // 1.0: a machine can ask for a temporary shot (the rotating machine's prize door)
      const focus = this.views[this.machineView]?.showsPlayer ? null : this.machine.focusView || null;
      if (focus !== this._machineFocus) {
        this._machineFocus = focus;
        this._beginTransition();
      }
      const v = focus || this.views[this.machineView] || this.views[0];
      this.machine.toWorld(v.pos[0], v.pos[1], v.pos[2], pos);
      this.machine.toWorld(v.look[0], v.look[1], v.look[2], _look);
      _m.lookAt(pos, _look, THREE.Object3D.DEFAULT_UP);
      quat.setFromRotationMatrix(_m);
      return;
    }

    if (this.mode === 'first') {
      _e.set(player.pitch, player.yaw, 0, 'YXZ');
      quat.setFromEuler(_e);
      // 2.4: sitting on a bench: the eye is over the seat, lower
      const feet = this.seat || player.feet;
      if (this.seat) {
        pos.set(feet.x, feet.y + PLAYER.eyeHeight - this.seat.drop, feet.z);
        return;
      }
      // 0.8: head bob tied to the step rate, small, eased in and out with speed
      const s = player.speed;
      const target = Math.min(1, s / PLAYER.walkSpeed) * this.bobScale;
      this.bobAmp += (target - this.bobAmp) * Math.min(1, dt * 6);
      if (this.bobAmp < 0.01) {
        pos.set(feet.x, feet.y + PLAYER.eyeHeight, feet.z);
        return;
      }
      const cadence = s < 2.6 ? 1.5 + 0.34 * s : 2.5 + 0.12 * s; // steps per second (as the character)
      this.bob += dt * Math.PI * cadence;
      const run = Math.min(1, Math.max(0, (s - 2.6) / 1.2));
      const bobY = (Math.cos(this.bob * 2) * 0.5 - 0.5) * (0.011 + 0.012 * run) * this.bobAmp;
      const bobX = Math.sin(this.bob) * 0.004 * this.bobAmp;
      _right.set(Math.cos(player.yaw), 0, -Math.sin(player.yaw));
      pos.set(feet.x, feet.y + PLAYER.eyeHeight + bobY, feet.z).addScaledVector(_right, bobX);
      return;
    }

    // Third person: smoothed aim around a smoothed pivot at chest height,
    // centred on the character, pulled in by walls and machines.
    const k = 1 - Math.exp(-PLAYER.cameraSmoothing * dt);
    if (!this.hasSmooth) {
      this.camYaw = player.yaw;
      this.camPitch = player.pitch;
    }
    this.camYaw += wrapAngle(player.yaw - this.camYaw) * (dt > 0 ? k : 1);
    this.camPitch += (player.pitch - this.camPitch) * (dt > 0 ? k : 1);
    _e.set(this.camPitch, this.camYaw, 0, 'YXZ');
    quat.setFromEuler(_e);
    const feet = this.seat || player.feet;
    _target.set(feet.x, feet.y + PLAYER.thirdPersonHeight - (this.seat ? this.seat.drop : 0), feet.z);
    if (!this.hasSmooth || this.pivot.distanceToSquared(_target) > 1) {
      this.pivot.copy(_target);
      this.pivotVel.set(0, 0, 0);
      this.hasSmooth = true;
    } else if (dt > 0) {
      // critically damped spring: no lag-overshoot, no jitter from the steps
      const w = PLAYER.cameraSmoothing * 0.8;
      _tmp.copy(_target).sub(this.pivot).multiplyScalar(w * w).addScaledVector(this.pivotVel, -2 * w);
      this.pivotVel.addScaledVector(_tmp, dt);
      this.pivot.addScaledVector(this.pivotVel, dt);
    }
    const pivot = this.pivot;
    _fwd.set(0, 0, -1).applyQuaternion(quat);
    _right.set(1, 0, 0).applyQuaternion(quat);
    const desiredDir = _look.copy(_fwd).multiplyScalar(-PLAYER.thirdPersonDistance).addScaledVector(_right, PLAYER.thirdPersonShoulder);
    const maxLen = desiredDir.length();
    desiredDir.normalize();
    // Wall check: five rays (centre + a 0.16 m ring) act like a sphere cast, so
    // the near plane never cuts into a wall or a machine's glass. Re-cast only
    // when the pivot or the aim changed (and every 10th frame).
    const c = this.rayCache;
    const same =
      OPT.cameraRayCache &&
      c.age < 10 &&
      Math.abs(c.px - pivot.x) < 0.005 && Math.abs(c.py - pivot.y) < 0.005 && Math.abs(c.pz - pivot.z) < 0.005 &&
      Math.abs(c.dx - desiredDir.x) < 0.002 && Math.abs(c.dy - desiredDir.y) < 0.002 && Math.abs(c.dz - desiredDir.z) < 0.002;
    let len = maxLen;
    if (same) {
      len = c.len;
      c.age++;
    } else {
      const up = _up.set(0, 1, 0).applyQuaternion(quat);
      const offs = [[0, 0], [0.16, 0], [-0.16, 0], [0, 0.16], [0, -0.16]];
      for (const [ox, oy] of offs) {
        const ray = this.ray;
        ray.origin.x = pivot.x + _right.x * ox + up.x * oy;
        ray.origin.y = pivot.y + _right.y * ox + up.y * oy;
        ray.origin.z = pivot.z + _right.z * ox + up.z * oy;
        ray.dir.x = desiredDir.x;
        ray.dir.y = desiredDir.y;
        ray.dir.z = desiredDir.z;
        const hit = this.physics.world.castRay(ray, maxLen, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, GROUPS.player);
        this.rayCasts++;
        if (hit) {
          const toi = hit.timeOfImpact ?? hit.toi ?? maxLen;
          len = Math.min(len, Math.max(0.25, toi - 0.12));
        }
      }
      c.px = pivot.x;
      c.py = pivot.y;
      c.pz = pivot.z;
      c.dx = desiredDir.x;
      c.dy = desiredDir.y;
      c.dz = desiredDir.z;
      c.len = len;
      c.age = 0;
    }
    // Zoom in quickly, zoom out slowly
    const kz = len < this.tpDistance ? 1 : Math.min(1, dt * 2.5);
    this.tpDistance += (len - this.tpDistance) * kz;
    pos.copy(pivot).addScaledVector(desiredDir, this.tpDistance);
    if (pos.y < 0.15) pos.y = 0.15;
  }

  update(dt, player) {
    const pos = _pos;
    const quat = _q;
    this._desired(dt, player, pos, quat);

    if (this.transition < 1) {
      this.transition = Math.min(1, this.transition + dt / 0.45);
      const t = this.transition;
      const e = t * t * (3 - 2 * t);
      this.camera.position.lerpVectors(this.fromPos, pos, e);
      this.camera.quaternion.slerpQuaternions(this.fromQuat, quat, e);
    } else {
      this.camera.position.copy(pos);
      this.camera.quaternion.copy(quat);
    }
  }
}
