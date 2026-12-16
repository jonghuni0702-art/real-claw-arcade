import * as THREE from 'three';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { PRIZE_PHYSICS } from '../difficulty.js';
import { PLUSH } from '../config.js';
import { PLUSH_TYPES } from './PlushFactory.js';
import { GRADE_ORDER, keyLabelGeometry, keyLabelMaterial } from './KeyData.js';
import { OPT } from '../core/Optimizations.js';

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _r = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

const KEY_TEMPLATE_SIZE = 0.065; // cage edge (m) at which the key template is life-size

/**
 * One prize: an independent Rapier dynamic body with compound colliders,
 * drawn through shared instanced meshes (one slot per colour part).
 *
 * Key prizes ('cage' + keyInfo) are two bodies: the lattice cube and the key,
 * tied together by a ball joint (the plastic loop), so the key dangles and
 * swings like the real thing. If the joint API is missing, the key colliders
 * are attached to the cube instead.
 *
 * Performance:
 *  - lod 'off' holds no instance slots (machine out of view); the body stays.
 *  - setEnabled(false) takes the bodies out of the simulation (far machines);
 *    nothing is removed, positions are kept.
 *  - respawn() reuses the body for a restock instead of creating a new one.
 */
export class Plush {
  /**
   * opts: { factory, physics, scene, type, size (number | Vector3), position,
   *         quaternion, palette, lod, big, keyInfo }
   */
  constructor({ factory, physics, scene, type, size = 1, position, quaternion, palette = 0, lod = 'low', big = false, keyInfo = null }) {
    this.type = type;
    this.info = PLUSH_TYPES[type];
    this.factory = factory;
    this.physics = physics;
    this.scene = scene;
    this.size = typeof size === 'number' ? new THREE.Vector3(size, size, size) : size.clone();
    this.big = big;
    this.palette = palette;
    this.keyInfo = keyInfo;
    this.awarded = false;
    this.collectTimer = 0;
    this.removed = false;
    this.parked = false; // collected and waiting to be reused by a restock
    this.enabled = true;
    this.machine = null;
    this.colliders = [];
    this.prevVy = 0;
    this.impactCooldown = 0;
    this.keyBody = null;
    this.keyParts = [];
    this.joint = null;
    this.label = null;

    this.lod = lod;
    this._setLook(palette);
    if (factory.hasModel(type)) {
      this.object = factory.createModel(type);
      this.object.userData.noBatch = true;
      this.object.userData.dynamic = true;
      this.object.scale.copy(this.size);
      scene.add(this.object);
      this.parts = [];
    } else {
      this.parts = factory.allocate(type, lod, this.colors);
    }

    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w })
      .setLinearDamping(PLUSH.linearDamping)
      .setAngularDamping(PLUSH.angularDamping);
    this.body = physics.world.createRigidBody(desc);
    this._addColliders(this.body, factory.colliders(type), this.size, null);

    if (keyInfo) this._buildKey(position, quaternion);
    this.sync();
  }

  _setLook(palette) {
    if (this.keyInfo) {
      // Cube colour = key grade; key metal/enamel = this key's design
      this.palette = GRADE_ORDER.indexOf(this.keyInfo.grade);
      this.colors = this.factory.colorsFor(this.type, this.palette);
      const k = this.keyInfo;
      this.keyColors = {
        main: new THREE.Color(k.metal),
        accent: new THREE.Color(k.enamel),
        detail: new THREE.Color(0xf2f2f2),
        seam: new THREE.Color(1, 1, 1),
        eye: new THREE.Color(1, 1, 1),
        nose: new THREE.Color(1, 1, 1),
      };
    } else {
      this.palette = palette;
      this.colors = this.factory.colorsFor(this.type, palette);
    }
  }

  _addColliders(body, list, s, offset) {
    const u = (s.x + s.y + s.z) / 3;
    // 5.0: the kind's own filling / fabric / head weight (plush kinds only; keys and boxes unchanged)
    const kp = body === this.body ? PRIZE_PHYSICS[this.type] : null;
    for (const c of list) {
      let cd;
      let density = PLUSH.headDensity;
      if (c.type === 'ball') cd = RAPIER.ColliderDesc.ball(c.radius * u);
      else if (c.type === 'capsule') {
        cd = RAPIER.ColliderDesc.capsule(c.halfHeight * u, c.radius * u);
        density = PLUSH.earDensity;
      } else if (c.type === 'cuboid') {
        cd = RAPIER.ColliderDesc.cuboid(c.half[0] * s.x, c.half[1] * s.y, c.half[2] * s.z);
        density = PLUSH.boxDensity;
      } else {
        cd = RAPIER.ColliderDesc.roundCuboid(c.half[0] * u, c.half[1] * u, c.half[2] * u, c.radius * u);
        density = PLUSH.bodyDensity;
      }
      if (c.density) density = c.density;
      if (kp) density *= kp.mass * (c.type === 'ball' ? kp.head : 1);
      const ox = offset ? offset.x : 0;
      const oy = offset ? offset.y : 0;
      const oz = offset ? offset.z : 0;
      cd.setTranslation(c.pos[0] * s.x + ox, c.pos[1] * s.y + oy, c.pos[2] * s.z + oz)
        .setDensity(density)
        .setFriction(PLUSH.friction * (kp ? kp.friction : 1))
        .setRestitution(PLUSH.restitution)
        .setCollisionGroups(GROUPS.plush);
      if (c.rot) {
        _q.setFromEuler(_e.set(c.rot[0], c.rot[1], c.rot[2]));
        cd.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      }
      const collider = this.physics.world.createCollider(cd, body);
      this.physics.plushColliders.set(collider.handle, this);
      this.colliders.push(collider);
    }
  }

  // ------------------------------------------------------------- key prizes
  get keyTemplate() {
    return 'key_' + this.keyInfo.shape;
  }

  /** Where the loop goes through the cube (cube-local, metres). */
  _loopAnchor(target) {
    const h = this.size.x * 0.5;
    return target.set(h * 0.96, -h * 0.45, h * 0.2);
  }

  _buildKey(position, quaternion) {
    const world = this.physics.world;
    const ks = this.size.x / KEY_TEMPLATE_SIZE;
    this.keyScale = new THREE.Vector3(ks, ks, ks);
    this.keyParts = this.factory.allocate(this.keyTemplate, this.lod, this.keyColors);
    this.label = new THREE.Mesh(keyLabelGeometry(this.keyInfo.number), keyLabelMaterial());
    this.label.userData.noBatch = true;
    this.label.userData.dynamic = true; // its matrix is written directly (not frozen)
    this.label.layers.set(1);
    this.label.matrixAutoUpdate = false;
    this.label.visible = this.lod !== 'off';
    this.scene.add(this.label);

    const anchor = this._loopAnchor(_a);
    const keyColliders = this.factory.colliders(this.keyTemplate);
    const hasJoint = !!(RAPIER.JointData && typeof RAPIER.JointData.spherical === 'function' && typeof world.createImpulseJoint === 'function');
    if (!hasJoint) {
      // Fallback: the key is part of the cube's body (rigid)
      this._addColliders(this.body, keyColliders, this.keyScale, anchor);
      this.keyRigid = true;
      return;
    }
    _q.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    _p.copy(anchor).applyQuaternion(_q).add(position);
    this.keyBody = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(_p.x, _p.y, _p.z)
        .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
        .setLinearDamping(0.4)
        .setAngularDamping(1.2),
    );
    this._addColliders(this.keyBody, keyColliders, this.keyScale, null);
    try {
      const params = RAPIER.JointData.spherical({ x: anchor.x, y: anchor.y, z: anchor.z }, { x: 0, y: 0, z: 0 });
      this.joint = world.createImpulseJoint(params, this.body, this.keyBody, true);
      if (this.joint && typeof this.joint.setContactsEnabled === 'function') this.joint.setContactsEnabled(false);
    } catch (err) {
      console.warn('[Plush] key joint unavailable, key stays loose', err);
    }
  }

  /** Mass carried by the claw (cube + key). */
  get totalMass() {
    return this.body.mass() + (this.keyBody ? this.keyBody.mass() : 0);
  }

  get position() {
    return this.body.translation();
  }

  get sleeping() {
    if (this.removed || !this.enabled) return true;
    return this.body.isSleeping() && (!this.keyBody || this.keyBody.isSleeping());
  }

  /** Copy the physics pose into the instance slots (or GLB object). */
  sync() {
    if (this.removed) return;
    const t = this.body.translation();
    const r = this.body.rotation();
    _p.set(t.x, t.y, t.z);
    _r.set(r.x, r.y, r.z, r.w);
    if (this.object) {
      this.object.position.copy(_p);
      this.object.quaternion.copy(_r);
      return;
    }
    _m.compose(_p, _r, this.size);
    for (const part of this.parts) part.pool.setMatrix(part.rec, _m);
    if (this.label) {
      this.label.matrix.copy(_m);
      this.label.matrixWorldNeedsUpdate = true;
    }
    if (this.keyParts.length) {
      if (this.keyBody) {
        const kt = this.keyBody.translation();
        const kr = this.keyBody.rotation();
        _p.set(kt.x, kt.y, kt.z);
        _r.set(kr.x, kr.y, kr.z, kr.w);
      } else {
        _p.add(this._loopAnchor(_a).applyQuaternion(_r)); // rigid fallback
      }
      _m.compose(_p, _r, this.keyScale);
      for (const part of this.keyParts) part.pool.setMatrix(part.rec, _m);
    }
  }

  /** Switch between full / low detail instance pools, or 'off' (no instances). */
  setLod(lod) {
    if (lod === this.lod || this.removed || this.object) return;
    this.factory.release(this.parts);
    this.parts = this.parked ? [] : this.factory.allocate(this.type, lod, this.colors);
    if (this.keyInfo) {
      this.factory.release(this.keyParts);
      this.keyParts = this.parked ? [] : this.factory.allocate(this.keyTemplate, lod, this.keyColors);
      if (this.label) this.label.visible = lod !== 'off' && !this.parked;
    }
    this.lod = lod;
    this.sync();
  }

  /** Take the bodies out of (or back into) the simulation. Nothing is lost. */
  setEnabled(on) {
    if (on === this.enabled || this.removed) return;
    this.enabled = on;
    if (!on) this.wasAsleep = this.body.isSleeping(); // remember: it was resting
    for (const b of [this.body, this.keyBody]) {
      if (!b) continue;
      if (typeof b.setEnabled === 'function') b.setEnabled(on);
      else if (!on && typeof b.sleep === 'function') b.sleep();
    }
    // A resting pile must not wake up (and cost a second of solver work)
    // just because the player walked into range.
    if (on && this.wasAsleep && OPT.sleepOnEnable) this.sleep();
  }

  /** Put a settled prize to sleep (it wakes on any contact). */
  sleep() {
    for (const b of [this.body, this.keyBody]) if (b && typeof b.sleep === 'function') b.sleep();
  }

  wake() {
    if (this.removed || !this.enabled) return;
    this.body.wakeUp();
    if (this.keyBody) this.keyBody.wakeUp();
  }

  teleport(p, q) {
    const pos = this.body.translation();
    this.body.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
    if (q) this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    if (this.keyBody) {
      // keep the key at the loop
      const r = q ?? this.body.rotation();
      _r.set(r.x, r.y, r.z, r.w);
      _p.copy(this._loopAnchor(_a)).applyQuaternion(_r).add(p);
      this.keyBody.setTranslation({ x: _p.x, y: _p.y, z: _p.z }, true);
      this.keyBody.setRotation({ x: _r.x, y: _r.y, z: _r.z, w: _r.w }, true);
      this.keyBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.keyBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    void pos;
    this.sync();
  }

  /**
   * Collected prize: keep the body but take it out of the world until a
   * restock reuses it (no Rapier body creation/removal during play).
   */
  park() {
    if (this.removed || this.parked) return;
    this.parked = true;
    this.setEnabled(false);
    this.factory.release(this.parts);
    this.parts = [];
    this.factory.release(this.keyParts);
    this.keyParts = [];
    if (this.label) this.label.visible = false;
  }

  /** Reuse a parked prize as a fresh one (new colours / key) at a new spot. */
  respawn(position, quaternion, { palette = this.palette, keyInfo = null } = {}) {
    if (this.removed) return;
    if (this.keyInfo && keyInfo) {
      this.keyInfo = keyInfo;
      if (this.label) this.label.geometry = keyLabelGeometry(keyInfo.number);
    }
    this._setLook(palette);
    this.parked = false;
    this.awarded = false;
    this.collectTimer = 0;
    this.prevVy = 0;
    this.parts = this.object ? [] : this.factory.allocate(this.type, this.lod, this.colors);
    if (this.keyInfo) {
      this.keyParts = this.factory.allocate(this.keyTemplate, this.lod, this.keyColors);
      if (this.label) this.label.visible = this.lod !== 'off';
    }
    this.setEnabled(true);
    this.teleport(position, quaternion);
    this.wake();
  }

  dispose() {
    if (this.removed) return;
    this.removed = true;
    if (this.object) this.scene.remove(this.object);
    else this.factory.release(this.parts);
    this.parts = [];
    this.factory.release(this.keyParts);
    this.keyParts = [];
    if (this.label) this.scene.remove(this.label);
    if (!this.enabled) {
      // removing a disabled body is fine, but re-enable first for older builds
      for (const b of [this.body, this.keyBody]) if (b && typeof b.setEnabled === 'function') b.setEnabled(true);
    }
    if (this.keyBody) this.physics.removeBody(this.keyBody); // its joint goes with it
    this.physics.removeBody(this.body);
  }
}
void _one;
