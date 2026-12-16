import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { Mat } from '../graphics/Materials.js';
import { CLAW } from '../config.js';
import { DIM } from './dimensions.js';
import { profile as fingerProfile, fingerColliders, TIP_RADIUS, PIVOT_RADIUS, TUBE_RADIUS } from './fingerShape.js';

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

const CHROME = new THREE.Color(0.9, 0.91, 0.94);
const GOLD = new THREE.Color(1.0, 0.76, 0.38);
const DARK = new THREE.Color(0.08, 0.08, 0.1);
const RUBBER = new THREE.Color(0.16, 0.16, 0.18);
const PAD = new THREE.Color(0.75, 0.1, 0.16); // red rubber grip pads

/** Does this Rapier build have revolute joints with motors and limits? */
export function jointMotorApi() {
  return !!(
    RAPIER.JointData &&
    typeof RAPIER.JointData.revolute === 'function' &&
    RAPIER.MotorModel &&
    RAPIER.MotorModel.ForceBased !== undefined &&
    typeof RAPIER.World?.prototype?.createImpulseJoint === 'function'
  );
}

// plain-number quaternion helpers (no allocation, no three.js needed)
function qMulConjA(a, b, out) {
  // out = conj(a) * b  (relative rotation from a to b)
  const ax = -a.x, ay = -a.y, az = -a.z, aw = a.w;
  out.x = aw * b.x + ax * b.w + ay * b.z - az * b.y;
  out.y = aw * b.y - ax * b.z + ay * b.w + az * b.x;
  out.z = aw * b.z + ax * b.y - ay * b.x + az * b.w;
  out.w = aw * b.w - ax * b.x - ay * b.y - az * b.z;
  return out;
}
function qMul(a, b, out) {
  out.x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
  out.y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
  out.z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
  out.w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
  return out;
}
function qRotate(q, v, out) {
  // out = q * v * conj(q)
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  out.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y;
  out.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z;
  out.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x;
  return out;
}
const _qa = { x: 0, y: 0, z: 0, w: 1 };
const _qb = { x: 0, y: 0, z: 0, w: 1 };
const _va = { x: 0, y: 0, z: 0 };

// Shared claw geometries (created once, used by every machine via instancing)
let GEO = null;
function geometries() {
  if (GEO) return GEO;
  // The same profile the physics colliders follow (machine/fingerShape.js)
  const curve = new THREE.CatmullRomCurve3(fingerProfile(CLAW.fingerLength).map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const prong = new THREE.TubeGeometry(curve, 32, TUBE_RADIUS, 10, false);
  prong.scale(1, 1, 1.6);
  const paddle = new THREE.TubeGeometry(curve, 32, TUBE_RADIUS * 0.92, 8, false);
  paddle.scale(1, 1, 4.6);
  const tipProng = new THREE.SphereGeometry(TIP_RADIUS, 14, 10);
  tipProng.scale(1, 1, 1.25);
  const tipPaddle = new THREE.SphereGeometry(TIP_RADIUS, 14, 10);
  tipPaddle.scale(1, 0.9, 3.2);
  // rubber grip pads on the inner side of the hook (same box as the collider)
  const shapes = fingerColliders(CLAW.fingerLength, false).shapes;
  const pd = shapes.find((x) => x.part === 'pad');
  const pad = new RoundedBoxGeometry(pd.half[0] * 2, pd.half[1] * 2, pd.half[2] * 2, 2, 0.0025);
  const shapesW = fingerColliders(CLAW.fingerLength, true).shapes;
  const pw = shapesW.find((x) => x.part === 'pad');
  const padWide = new RoundedBoxGeometry(pw.half[0] * 2, pw.half[1] * 2, pw.half[2] * 2, 2, 0.0025);
  const hinge = new THREE.CylinderGeometry(0.0055, 0.0055, 0.03, 12);
  hinge.rotateX(Math.PI / 2);
  const hingeWide = new THREE.CylinderGeometry(0.0055, 0.0055, 0.062, 12);
  hingeWide.rotateX(Math.PI / 2);
  const profile = [
    [0.0, -0.012], [0.03, -0.012], [0.04, -0.004], [0.042, 0.01], [0.042, 0.066],
    [0.037, 0.084], [0.022, 0.098], [0.009, 0.104], [0.0, 0.105],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const spool = new THREE.CylinderGeometry(0.018, 0.018, 0.05, 20);
  spool.rotateZ(Math.PI / 2);
  GEO = {
    prong,
    paddle,
    pad,
    padWide,
    padPose: { pos: [pd.center[0], pd.center[1], 0], rot: [0, 0, pd.angle] },
    tipProng,
    tipPaddle,
    hinge,
    hingeWide,
    bracket: new THREE.BoxGeometry(0.016, 0.02, 0.032),
    housing: new THREE.LatheGeometry(profile, 40),
    band: new THREE.CylinderGeometry(0.0432, 0.0432, 0.012, 40, 1, true),
    hub: new THREE.CylinderGeometry(0.036, 0.03, 0.014, 28),
    eyelet: new THREE.TorusGeometry(0.008, 0.0025, 8, 20),
    cable: new THREE.CylinderGeometry(0.0022, 0.0022, 1, 6),
    xbar: new THREE.BoxGeometry(0.94, 0.022, 0.034),
    xbarTop: new THREE.BoxGeometry(0.94, 0.004, 0.02),
    truck: new RoundedBoxGeometry(0.04, 0.035, 0.05, 2, 0.006),
    carBox: new RoundedBoxGeometry(0.11, 0.055, 0.09, 3, 0.01),
    carPlate: new THREE.BoxGeometry(0.12, 0.006, 0.1),
    spool,
    carLed: new THREE.BoxGeometry(0.06, 0.006, 0.004),
  };
  return GEO;
}

/**
 * Gantry + claw head + 2 or 3 hinged fingers.
 *
 * Visuals: the moving parts are slots in shared InstancedMeshes (one draw
 * call per part type for all 28 machines). Physics: head and fingers are
 * Rapier kinematic bodies whose poses come from the same transform nodes,
 * so what you see is exactly what collides with the prizes.
 */
export class ClawMechanism {
  constructor({ group, physics, palette, spec, pools, home, range }) {
    this.gripMul = 1; // 3.0: finger torque multiplier (LUCKY POWER)
    this.group = group;
    // The claw's transform nodes are helpers for instance matrices and physics
    // targets: nothing renders from them. They hang under a root that is NOT
    // in the scene graph (same transform as the machine group), so the
    // renderer never walks or recomputes them; they update only when the
    // claw moves (see update()).
    group.updateMatrixWorld(true);
    this.root = new THREE.Object3D();
    this.root.matrixAutoUpdate = false;
    this.root.matrix.copy(group.matrixWorld);
    this.root.matrixWorld.copy(group.matrixWorld);
    this.detached = true;
    this.physics = physics;
    this.palette = palette;
    this.spec = spec;
    this.pools = pools;
    this.home = home;
    this.range = range;
    this.fingerCount = spec.fingers;
    this.paddle = spec.finger === 'paddle';
    this.metal = spec.gold ? GOLD : CHROME;

    this.carriage = new THREE.Vector2(home.x, home.z);
    this.velocity = new THREE.Vector2();
    this.prevVelocity = new THREE.Vector2();
    // 0.8 motion profile: per-axis acceleration (jerk-limited) + smoothed stick
    this.accel = [0, 0];
    this.stickIn = [0, 0];
    this.headY = DIM.headRestY;
    this.sway = new THREE.Vector2();
    this.swayVel = new THREE.Vector2();
    this.fingerAngles = new Array(this.fingerCount).fill(CLAW.closedAngle);
    this.fingers = [];
    this.parts = [];
    this.dirty = true;
    this._last = new Float64Array(5 + this.fingerCount).fill(NaN);
    this.visible = true;
    this.shadowed = true; // claw casts shadows only where a shadowed spot light is

    this._buildGantry();
    this._buildHead();
    this.applyPose();
    this._buildPhysics();
    this._writeInstances();
  }

  /** Adds an instanced part attached to `node` with a local transform. */
  _part(key, geo, mat, node, { pos = [0, 0, 0], rot = null, color = null, shadow = true } = {}) {
    const holder = new THREE.Object3D();
    holder.position.set(pos[0], pos[1], pos[2]);
    if (rot) holder.rotation.set(rot[0], rot[1], rot[2]);
    node.add(holder);
    const part = { holder, key, geo, mat, shadow, color: (color ?? new THREE.Color(1, 1, 1)).clone(), pool: null, rec: null };
    this._attach(part);
    this.parts.push(part);
    return holder;
  }

  /** Puts a part into the pool matching the claw's shadow setting. */
  _attach(part) {
    const cast = part.shadow && this.shadowed;
    part.pool = this.pools.get('claw|' + part.key + (cast ? '' : '|ns'), part.geo, part.mat, { capacity: 32, castShadow: cast, layer: 1 });
    part.rec = part.pool.add(null, part.color);
  }

  _detach(part) {
    if (part.rec) part.pool.remove(part.rec);
    part.rec = null;
  }

  /** Benchmark "before" mode: helper nodes back in the scene graph (three.js default). */
  setDetached(on) {
    if (on === this.detached) return;
    this.detached = on;
    const parent = on ? this.root : this.group;
    for (const n of [this.crossBar, this.carriageNode, this.cableNode, this.head]) parent.add(n);
    this._writeInstances();
  }

  /** Off-screen machines release their claw instances (nothing to draw). */
  setVisible(on) {
    if (on === this.visible) return;
    this.visible = on;
    for (const p of this.parts) (on ? this._attach : this._detach).call(this, p);
    if (on) this._writeInstances();
  }

  /**
   * Shadow casting only for the machines lit by one of the two shadowed
   * spot lights; the others draw the same parts from non-casting pools, so
   * the shadow passes skip them.
   */
  setShadowed(on) {
    if (on === this.shadowed) return;
    this.shadowed = on;
    if (!this.visible) return;
    for (const p of this.parts) {
      if (!p.shadow) continue;
      this._detach(p);
      this._attach(p);
    }
    this._writeInstances();
  }

  // ---------------------------------------------------------------- visuals
  _buildGantry() {
    const G = geometries();
    const ledColor = new THREE.Color(this.palette.led).multiplyScalar(4);
    this.crossBar = new THREE.Object3D();
    this.root.add(this.crossBar);
    this._part('xbar', G.xbar, Mat.darkInst(), this.crossBar, { pos: [0, DIM.railY - 0.018, 0], color: DARK });
    this._part('xbarTop', G.xbarTop, Mat.metalInst(), this.crossBar, { pos: [0, DIM.railY - 0.005, 0], color: new THREE.Color(0.7, 0.72, 0.75), shadow: false });
    for (const sx of [-1, 1]) {
      this._part('truck', G.truck, Mat.darkInst(), this.crossBar, { pos: [sx * 0.47, DIM.railY, 0], color: new THREE.Color(this.palette.body) });
    }

    this.carriageNode = new THREE.Object3D();
    this.root.add(this.carriageNode);
    this._part('carBox', G.carBox, Mat.darkInst(), this.carriageNode, { pos: [0, DIM.carriageY, 0], color: DARK });
    this._part('carPlate', G.carPlate, Mat.metalInst(), this.carriageNode, { pos: [0, DIM.carriageY + 0.03, 0], color: new THREE.Color(0.7, 0.72, 0.75), shadow: false });
    this._part('spool', G.spool, Mat.metalInst(), this.carriageNode, { pos: [0, DIM.carriageY - 0.012, 0], color: this.metal });
    this._part('carLed', G.carLed, Mat.ledInst(), this.carriageNode, { pos: [0, DIM.carriageY + 0.005, 0.046], color: ledColor, shadow: false });

    this.cableNode = new THREE.Object3D();
    this.root.add(this.cableNode);
    this._part('cable', G.cable, Mat.darkInst(), this.cableNode, { color: DARK, shadow: false });
  }

  _buildHead() {
    const G = geometries();
    const cs = this.spec.clawScale ?? 1;
    this.head = new THREE.Object3D();
    this.head.scale.setScalar(cs);
    this.root.add(this.head);
    this._part('housing', G.housing, Mat.metalInst(), this.head, { color: this.metal });
    this._part('band', G.band, Mat.ledInst(), this.head, { pos: [0, 0.04, 0], color: new THREE.Color(this.palette.accent).multiplyScalar(3), shadow: false });
    this._part('hub', G.hub, Mat.darkInst(), this.head, { pos: [0, -0.012, 0], color: DARK });
    this._part('eyelet', G.eyelet, Mat.metalInst(), this.head, { pos: [0, 0.11, 0], color: this.metal, shadow: false });

    const n = this.fingerCount;
    for (let i = 0; i < n; i++) {
      const yaw = n === 2 ? i * Math.PI : (i / 3) * Math.PI * 2 + Math.PI / 2;
      const pivot = new THREE.Object3D();
      pivot.rotation.y = yaw;
      pivot.position.set(Math.cos(yaw) * PIVOT_RADIUS, -0.012, -Math.sin(yaw) * PIVOT_RADIUS);
      this.head.add(pivot);
      this._part('bracket', G.bracket, Mat.darkInst(), pivot, { pos: [-0.006, 0.004, 0], color: DARK });

      const finger = new THREE.Object3D();
      pivot.add(finger);
      const tipEnd = fingerColliders(CLAW.fingerLength, this.paddle).tip;
      const tipPos = [tipEnd[0], tipEnd[1], 0];
      if (this.paddle) {
        this._part('paddle', G.paddle, Mat.metalInst(), finger, { color: this.metal });
        this._part('tipPaddle', G.tipPaddle, Mat.darkInst(), finger, { pos: tipPos, color: RUBBER });
        this._part('padWide', G.padWide, Mat.darkInst(), finger, { ...G.padPose, color: PAD, shadow: false });
        this._part('hingeWide', G.hingeWide, Mat.metalInst(), finger, { color: this.metal, shadow: false });
      } else {
        this._part('prong', G.prong, Mat.metalInst(), finger, { color: this.metal });
        this._part('tip', G.tipProng, Mat.darkInst(), finger, { pos: tipPos, color: RUBBER });
        this._part('pad', G.pad, Mat.darkInst(), finger, { ...G.padPose, color: PAD, shadow: false });
        this._part('hinge', G.hinge, Mat.metalInst(), finger, { color: this.metal, shadow: false });
      }
      const tip = new THREE.Object3D();
      tip.position.set(tipPos[0], tipPos[1], 0);
      finger.add(tip);
      this.fingers.push({ pivot, finger, tip, body: null, colliders: [], levers: [], yaw, joint: null });
    }
  }

  // ---------------------------------------------------------------- physics
  _buildPhysics() {
    const world = this.physics.world;
    this.head.updateWorldMatrix(true, true);
    this.head.matrixWorld.decompose(_p, _q, _s);
    const k = _s.x; // world scale of the claw (machine scale x claw scale)
    this.k = k;
    this.headBody = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(_p.x, _p.y, _p.z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
    );
    this.headCollider = world.createCollider(
      RAPIER.ColliderDesc.cylinder(0.055 * k, 0.043 * k).setTranslation(0, 0.045 * k, 0).setFriction(0.6).setCollisionGroups(GROUPS.claw),
      this.headBody,
    );
    this.motorized = CLAW.fingerDrive === 'motor' && jointMotorApi();
    for (const f of this.fingers) this._buildFinger(f, k);
    if (this.motorized && !this.fingers.every((f) => f.joint)) {
      // this build of Rapier lacks part of the joint-motor API: kinematic fingers
      console.warn('[Claw] joint motors unavailable, using kinematic fingers');
      for (const f of this.fingers) this.physics.removeBody(f.body);
      this.motorized = false;
      for (const f of this.fingers) this._buildFinger(f, k);
    }
    this.driveMode = this.motorized ? 'motor' : 'kinematic';
  }

  /**
   * One finger's physics. Colliders follow the visible prong (fingerShape):
   * capsules along the curve, a ball at the tip and a high-friction pad on
   * the inner side of the hook.
   *  motor: dynamic body on a revolute joint at the hinge. The body frame has
   *    the HEAD's orientation (Rapier's revolute joint uses one axis vector
   *    for both bodies), the colliders are turned by the finger's yaw.
   *  kinematic: position-driven body in the finger frame (0.6 behaviour).
   */
  _buildFinger(f, k) {
    const world = this.physics.world;
    const { shapes } = fingerColliders(CLAW.fingerLength, this.paddle);
    f.colliders = [];
    f.probes = [];
    f.levers = shapes.map((sh) => sh.lever);
    f.joint = null;
    // probe margin: at least one step of finger travel, so a kinematic finger
    // senses a prize before it would push into it
    const margin = Math.max(0.0015, CLAW.closingSpeed * (1 / 120) * 0.18) * k;
    const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.motorized ? f.yaw : 0);
    let volume = 0;
    for (const sh of shapes) {
      if (sh.kind === 'capsule') volume += Math.PI * sh.radius ** 2 * (2 * sh.halfLength) + (4 / 3) * Math.PI * sh.radius ** 3;
      else if (sh.kind === 'ball') volume += (4 / 3) * Math.PI * sh.radius ** 3;
      else volume += 8 * sh.half[0] * sh.half[1] * sh.half[2];
    }
    const density = CLAW.fingerMass / volume; // same mass at any scale relative to size^3

    if (this.motorized) {
      // hinge in the world, head orientation
      f.finger.matrixWorld.decompose(_p, _q, _s);
      const hq = this.head.getWorldQuaternion(new THREE.Quaternion());
      f.body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(_p.x, _p.y, _p.z)
          .setRotation({ x: hq.x, y: hq.y, z: hq.z, w: hq.w })
          .setLinearDamping(0.5)
          .setAngularDamping(1.0),
      );
    } else {
      f.finger.matrixWorld.decompose(_p, _q, _s);
      f.body = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(_p.x, _p.y, _p.z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
      );
    }
    const zq = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    for (const sh of shapes) {
      let desc;
      let probe;
      if (sh.kind === 'capsule') {
        desc = RAPIER.ColliderDesc.capsule(sh.halfLength * k, sh.radius * k);
        probe = new RAPIER.Capsule(sh.halfLength * k, sh.radius * k + margin);
      } else if (sh.kind === 'ball') {
        desc = RAPIER.ColliderDesc.ball(sh.radius * k);
        probe = new RAPIER.Ball(sh.radius * k + margin);
      } else {
        desc = RAPIER.ColliderDesc.cuboid(sh.half[0] * k, sh.half[1] * k, sh.half[2] * k);
        probe = new RAPIER.Cuboid(sh.half[0] * k + margin, sh.half[1] * k + margin, sh.half[2] * k + margin);
      }
      zq.setFromAxisAngle(new THREE.Vector3(0, 0, 1), sh.angle).premultiply(yawQ);
      pos.set(sh.center[0] * k, sh.center[1] * k, 0).applyQuaternion(yawQ);
      const friction = sh.part === 'prong' ? CLAW.fingerFriction : CLAW.padFriction;
      desc
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation({ x: zq.x, y: zq.y, z: zq.z, w: zq.w })
        .setFriction(friction)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Max) // the rubber/metal value wins over the plush
        .setCollisionGroups(GROUPS.claw);
      if (this.motorized) desc.setDensity(density);
      f.colliders.push(world.createCollider(desc, f.body));
      f.probes.push(probe);
    }
    if (!this.motorized) return;

    // Revolute joint at the hinge, axis = the finger's z axis seen from the head
    const ax = { x: Math.sin(f.yaw), y: 0, z: Math.cos(f.yaw) };
    f.axis = ax;
    const pp = f.pivot.position;
    try {
      const params = RAPIER.JointData.revolute({ x: pp.x * k, y: pp.y * k, z: pp.z * k }, { x: 0, y: 0, z: 0 }, ax);
      const joint = world.createImpulseJoint(params, this.headBody, f.body, true);
      const ok =
        joint &&
        typeof joint.configureMotorVelocity === 'function' &&
        typeof joint.configureMotorModel === 'function' &&
        typeof joint.setLimits === 'function';
      if (!ok) {
        if (joint) world.removeImpulseJoint?.(joint, true);
        return;
      }
      if (typeof joint.setContactsEnabled === 'function') joint.setContactsEnabled(false);
      joint.setLimits(CLAW.maxClosingAngle, CLAW.openAngle);
      joint.configureMotorModel(RAPIER.MotorModel.ForceBased);
      f.damping = (CLAW.closingTorque * k ** 4 * (this.spec.grip ?? 1) * this.gripMul) / CLAW.closingSpeed; // stall torque = damping x speed (x the machine's claw strength)
      joint.configureMotorVelocity(-CLAW.closingSpeed, f.damping);
      f.joint = joint;
      f.motorSpeed = -CLAW.closingSpeed;
    } catch (err) {
      console.warn('[Claw] revolute joint failed', err);
      f.joint = null;
    }
  }

  // ---------------------------------------------------------------- motors
  /** Finger i's joint motor: target speed (rad/s, + opens), stall torque = closingTorque. */
  setFingerMotor(i, speed) {
    const f = this.fingers[i];
    if (!f.joint) return;
    // the damping follows the live torque setting (test bench slider)
    f.damping = (CLAW.closingTorque * this.k ** 4 * (this.spec.grip ?? 1) * this.gripMul) / CLAW.closingSpeed; // 3.0: x LUCKY
    f.joint.configureMotorVelocity(speed, f.damping);
    f.motorSpeed = speed;
    f.body.wakeUp();
  }

  /** Hinge angle of finger i from the bodies' rotations (motor drive). */
  readFingerAngle(i) {
    const f = this.fingers[i];
    if (!this.motorized) return this.fingerAngles[i];
    const h = this.headBody.rotation();
    const b = f.body.rotation();
    const r = qMulConjA(h, b, _qa);
    const s = r.x * f.axis.x + r.y * f.axis.y + r.z * f.axis.z;
    let a = 2 * Math.atan2(s, r.w);
    if (a > Math.PI) a -= 2 * Math.PI;
    if (a < -Math.PI) a += 2 * Math.PI;
    return a;
  }

  /** Put the motor fingers at an angle at once (timeouts, teleports). */
  snapFingers(angle) {
    if (!this.motorized) {
      for (let i = 0; i < this.fingerCount; i++) this.fingerAngles[i] = angle;
      return;
    }
    const h = this.headBody.rotation();
    const t = this.headBody.translation();
    const k = this.k;
    for (const f of this.fingers) {
      const half = angle / 2;
      _qb.x = f.axis.x * Math.sin(half);
      _qb.y = f.axis.y * Math.sin(half);
      _qb.z = f.axis.z * Math.sin(half);
      _qb.w = Math.cos(half);
      const q = qMul(h, _qb, { x: 0, y: 0, z: 0, w: 1 });
      const pp = f.pivot.position;
      _va.x = pp.x * k;
      _va.y = pp.y * k;
      _va.z = pp.z * k;
      const off = qRotate(h, _va, { x: 0, y: 0, z: 0 });
      f.body.setTranslation({ x: t.x + off.x, y: t.y + off.y, z: t.z + off.z }, true);
      f.body.setRotation(q, true);
      f.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      f.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    for (let i = 0; i < this.fingerCount; i++) this.fingerAngles[i] = angle;
  }

  /**
   * Jump the claw head to its current carriage/height at once (test bench,
   * timeout recovery). Motor fingers are moved along, so the joints don't
   * yank them across the play field in one step.
   */
  teleportHead() {
    this.applyPose();
    this.head.updateWorldMatrix(true, true);
    this.head.matrixWorld.decompose(_p, _q, _s);
    this.headBody.setTranslation({ x: _p.x, y: _p.y, z: _p.z }, true);
    this.headBody.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
    this.headBody.setNextKinematicTranslation({ x: _p.x, y: _p.y, z: _p.z });
    this.headBody.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
    if (this.motorized) {
      const a = this.fingerAngles.reduce((x, y) => x + y, 0) / this.fingerCount;
      this.snapFingers(a);
    }
  }

  wakeFingers() {
    if (!this.motorized) return;
    for (const f of this.fingers) f.body.wakeUp();
  }

  /** Physics zones: far machines take the finger bodies out of the simulation too. */
  setFingersEnabled(on) {
    for (const f of this.fingers) if (f.body && typeof f.body.setEnabled === 'function') f.body.setEnabled(on);
  }

  // ---------------------------------------------------------------- motion
  /**
   * One gantry axis with an S-curve: the acceleration itself ramps at `jerk`
   * (m/s³) toward the value that reaches the target speed without
   * overshooting, limited by `accel` when speeding up and `brake` when
   * slowing down. Smooth starts and stops, no velocity steps.
   */
  _axis(i, target, dt, accel, brake, jerk) {
    const v = i === 0 ? this.velocity.x : this.velocity.y;
    let a = this.accel[i];
    const dv = target - v;
    const slowing = Math.abs(target) < Math.abs(v) - 1e-9 || target * v < 0;
    const amax = slowing ? brake : accel;
    // plan the ramp-down with half the jerk so the discrete step can follow it
    const aDes = Math.sign(dv) * Math.min(amax, Math.sqrt(jerk * Math.abs(dv)));
    const da = jerk * dt;
    a += THREE.MathUtils.clamp(aDes - a, -da, da);
    let nv = v + a * dt;
    if ((dv >= 0 && nv > target) || (dv <= 0 && nv < target)) {
      nv = target;
      a = 0;
    }
    this.accel[i] = a;
    if (i === 0) this.velocity.x = nv;
    else this.velocity.y = nv;
  }

  /** Player control (MOVING): stick in [-1, 1] per axis. */
  drive(ix, iz, dt) {
    const r = CLAW.inputResponse > 0 ? 1 - Math.exp(-dt / CLAW.inputResponse) : 1;
    const st = this.stickIn;
    st[0] += (ix - st[0]) * r;
    st[1] += (iz - st[1]) * r;
    if (Math.abs(st[0] - ix) < 1e-3) st[0] = ix;
    if (Math.abs(st[1] - iz) < 1e-3) st[1] = iz;
    this._axis(0, st[0] * CLAW.moveSpeed, dt, CLAW.moveAccel, CLAW.brakeAccel, CLAW.moveJerk);
    this._axis(1, st[1] * CLAW.moveSpeed, dt, CLAW.moveAccel, CLAW.brakeAccel, CLAW.moveJerk);
    this._integrateCarriage(dt);
    return this.velocity.lengthSq() > 1e-6;
  }

  /**
   * Automatic move to (x, z). profile 'carry' (a prize in the fingers: softer
   * starts and stops) or 'return' (empty claw: quicker).
   */
  driveTo(x, z, dt, profile = 'return') {
    const carry = profile === 'carry';
    const speed = carry ? CLAW.carrySpeed : CLAW.returnSpeed;
    const accel = carry ? CLAW.carryAccel : CLAW.returnAccel;
    const brake = carry ? CLAW.carryBrake : CLAW.returnBrake;
    const jerk = CLAW.autoJerk;
    const dx = x - this.carriage.x;
    const dz = z - this.carriage.y;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.004 && this.velocity.length() < 0.05) {
      this.carriage.set(x, z);
      this.velocity.set(0, 0);
      this.accel[0] = this.accel[1] = 0;
      return true;
    }
    // fastest speed that still stops in the remaining distance, counting the
    // jerk ramp: d = v²/2b + v·b/j  ->  v = -b²/j + sqrt(b⁴/j² + 2·b·d)
    const room = Math.max(0, dist - 0.0015);
    const bj = (brake * brake) / jerk;
    const vmax = Math.min(speed, (-bj + Math.sqrt(bj * bj + 2 * brake * room)) * 0.92);
    const ux = dist > 1e-9 ? dx / dist : 0;
    const uz = dist > 1e-9 ? dz / dist : 0;
    this._axis(0, ux * vmax, dt, accel * Math.max(0.2, Math.abs(ux)), brake, jerk);
    this._axis(1, uz * vmax, dt, accel * Math.max(0.2, Math.abs(uz)), brake, jerk);
    this._integrateCarriage(dt);
    return false;
  }

  stopCarriage(dt) {
    return this.drive(0, 0, dt);
  }

  _integrateCarriage(dt) {
    const r = this.range;
    this.carriage.x += this.velocity.x * dt;
    this.carriage.y += this.velocity.y * dt;
    if (this.carriage.x < r.xMin || this.carriage.x > r.xMax) {
      this.carriage.x = THREE.MathUtils.clamp(this.carriage.x, r.xMin, r.xMax);
      this.velocity.x = 0;
      this.accel[0] = 0;
    }
    if (this.carriage.y < r.zMin || this.carriage.y > r.zMax) {
      this.carriage.y = THREE.MathUtils.clamp(this.carriage.y, r.zMin, r.zMax);
      this.velocity.y = 0;
      this.accel[1] = 0;
    }
  }

  setFingerAngle(i, angle) {
    this.fingerAngles[i] = angle;
  }

  /** Steps the cable pendulum; updates visuals + kinematic targets only if something moved. */
  update(dt) {
    const L = Math.max(0.12, DIM.cableTopY - (this.headY + 0.11));
    const k = 9.81 / L;
    const ax = (this.velocity.x - this.prevVelocity.x) / dt;
    const az = (this.velocity.y - this.prevVelocity.y) / dt;
    this.prevVelocity.copy(this.velocity);
    this.swayVel.x += (-k * this.sway.x - (this.tune?.swayDamping ?? CLAW.swayDamping) * this.swayVel.x - ax) * dt;
    this.swayVel.y += (-k * this.sway.y - (this.tune?.swayDamping ?? CLAW.swayDamping) * this.swayVel.y - az) * dt;
    this.sway.x += this.swayVel.x * dt;
    this.sway.y += this.swayVel.y * dt;
    const m = (this.tune?.swayMax ?? CLAW.swayMax) * Math.min(1, L / 0.3); // 5.0: prize machines swing more (tune)
    if (this.sway.length() > m) this.sway.setLength(m);
    if (Math.abs(this.sway.x) < 1e-5 && Math.abs(this.swayVel.x) < 1e-5) this.sway.x = this.swayVel.x = 0;
    if (Math.abs(this.sway.y) < 1e-5 && Math.abs(this.swayVel.y) < 1e-5) this.sway.y = this.swayVel.y = 0;

    // Skip all work while the claw is parked and still (most machines, most of
    // the time). Numeric compare: no strings built per step.
    const last = this._last;
    let changed =
      Math.abs(last[0] - this.carriage.x) > 1e-5 ||
      Math.abs(last[1] - this.carriage.y) > 1e-5 ||
      Math.abs(last[2] - this.headY) > 1e-5 ||
      Math.abs(last[3] - this.sway.x) > 1e-6 ||
      Math.abs(last[4] - this.sway.y) > 1e-6 ||
      Number.isNaN(last[0]);
    for (let i = 0; i < this.fingerCount && !changed; i++) if (Math.abs(last[5 + i] - this.fingerAngles[i]) > 1e-5) changed = true;
    if (!changed) {
      this.dirty = false;
      return;
    }
    last[0] = this.carriage.x;
    last[1] = this.carriage.y;
    last[2] = this.headY;
    last[3] = this.sway.x;
    last[4] = this.sway.y;
    for (let i = 0; i < this.fingerCount; i++) last[5 + i] = this.fingerAngles[i];
    this.dirty = true;
    this.applyPose();
    this.syncPhysics();
    this._writeInstances();
  }

  applyPose() {
    const c = this.carriage;
    this.crossBar.position.z = c.y;
    this.carriageNode.position.set(c.x, 0, c.y);
    const L = Math.max(0.05, DIM.cableTopY - (this.headY + 0.11));
    this.head.position.set(c.x + this.sway.x, this.headY, c.y + this.sway.y);
    _dir.set(-this.sway.x, L, -this.sway.y).normalize();
    this.head.quaternion.setFromUnitVectors(_up, _dir);
    for (let i = 0; i < this.fingerCount; i++) this.fingers[i].finger.rotation.z = this.fingerAngles[i];

    _a.set(c.x, DIM.cableTopY, c.y);
    _b.set(0, 0.11 * this.head.scale.x, 0).applyQuaternion(this.head.quaternion).add(this.head.position);
    const len = _a.distanceTo(_b);
    this.cableNode.position.copy(_a).add(_b).multiplyScalar(0.5);
    this.cableNode.scale.set(1, Math.max(len, 0.001), 1);
    _dir.copy(_a).sub(_b).normalize();
    this.cableNode.quaternion.setFromUnitVectors(_up, _dir);
  }

  _writeInstances() {
    if (!this.visible) return; // matrices are written when it shows again
    this.crossBar.updateWorldMatrix(true, true);
    this.carriageNode.updateWorldMatrix(false, true);
    this.cableNode.updateWorldMatrix(false, true);
    this.head.updateWorldMatrix(false, true);
    for (const p of this.parts) p.pool.setMatrix(p.rec, p.holder.matrixWorld);
  }

  syncPhysics() {
    if (!this.headBody) return;
    this.head.updateWorldMatrix(true, true);
    this.head.matrixWorld.decompose(_p, _q, _s);
    this.headBody.setNextKinematicTranslation({ x: _p.x, y: _p.y, z: _p.z });
    this.headBody.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
    if (this.motorized) return; // the joint motors move the fingers
    for (const f of this.fingers) {
      f.finger.matrixWorld.decompose(_p, _q, _s);
      f.body.setNextKinematicTranslation({ x: _p.x, y: _p.y, z: _p.z });
      f.body.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
    }
  }

  fingerTouch(i) {
    for (const c of this.fingers[i].colliders) {
      const p = this.physics.touchingPlush(c);
      if (p) return p;
    }
    return null;
  }

  /** Contact load of finger i: { force (N), count, maxPen, plush } */
  fingerLoad(i) {
    const out = this._load || (this._load = { force: 0, count: 0, maxPen: 0, plush: null });
    out.force = 0;
    out.count = 0;
    out.maxPen = 0;
    out.plush = null;
    for (const col of this.fingers[i].colliders) {
      const c = this.physics.plushContact(col);
      out.force += c.force;
      out.count += c.count;
      if (c.maxPen > out.maxPen) out.maxPen = c.maxPen;
      if (c.plush) out.plush = c.plush;
    }
    return out;
  }

  tipWorld(i, target) {
    return this.fingers[i].tip.getWorldPosition(target);
  }

  headTouch() {
    return this.physics.touchingPlush(this.headCollider);
  }

  isMoving() {
    return this.velocity.lengthSq() > 1e-5;
  }
}
