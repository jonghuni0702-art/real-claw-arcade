import * as THREE from 'three';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { PLAYER, PHYSICS } from '../config.js';
import { PlayerAvatar } from './PlayerAvatar.js';
import { OPT } from '../core/Optimizations.js';

// The character only collides with walls/furniture and machine shells, never
// with prizes (dynamic bodies inside the machines) or sensors.
// (computed on first use: RAPIER is only there after the engine has been initialised)
let MOVE_FILTER = null;

/**
 * Walking player: a kinematic capsule moved by Rapier's character controller
 * (slides along walls, collides with machines and furniture).
 */
export class Player {
  constructor({ physics, scene }) {
    this.physics = physics;
    const world = physics.world;
    this.capsuleCenter = PLAYER.halfHeight + PLAYER.radius; // feet -> capsule centre

    const s = PLAYER.spawn;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(s.x, s.y + this.capsuleCenter + 0.02, s.z),
    );
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.capsule(PLAYER.halfHeight, PLAYER.radius).setCollisionGroups(GROUPS.player).setFriction(0),
      this.body,
    );
    this.controller = world.createCharacterController(0.02);
    this.controller.setApplyImpulsesToDynamicBodies(false);
    this.controller.enableSnapToGround(0.3);
    this.controller.setMaxSlopeClimbAngle((45 * Math.PI) / 180);
    this.controller.setSlideEnabled(true);

    this.yaw = 0; // 0 = looking toward -z (the machines)
    this.pitch = -0.05;
    this.velocity = new THREE.Vector3();
    this.vy = 0;
    this.grounded = true;

    const t = this.body.translation();
    this.prev = new THREE.Vector3(t.x, t.y, t.z);
    this.curr = this.prev.clone();
    this.feet = new THREE.Vector3();
    this.speed = 0;
    this.moveYaw = null;
    this._desired = { x: 0, y: 0, z: 0 }; // reused every step
    this._fwd = new THREE.Vector3();
    this.idle = false; // standing still: no controller queries this step
    this.kccCalls = 0; // character-controller queries (tests / perf panel)

    this.avatar = new PlayerAvatar();
    this.avatar.setFacing(Math.PI);
    this.avatar.group.userData.dynamic = true;
    scene.add(this.avatar.group);
  }

  get forward() {
    return this._fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  look(dx, dy, sensitivity) {
    this.yaw -= dx * sensitivity;
    this.pitch -= dy * sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.35, 1.35);
  }

  /** move = { forward, right, run }, axes in [-1, 1] */
  fixedUpdate(dt, move, enabled) {
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    let wx = 0;
    let wz = 0;
    if (enabled) {
      wx = fx * move.forward + rx * move.right;
      wz = fz * move.forward + rz * move.right;
      const len = Math.hypot(wx, wz);
      if (len > 1) {
        wx /= len;
        wz /= len;
      }
    }
    const speed = move.run ? PLAYER.runSpeed : move.brisk ? PLAYER.briskSpeed : PLAYER.walkSpeed;
    const tx = wx * speed;
    const tz = wz * speed;
    // speeding up is quick, slowing down has a little run-out (inertia)
    const faster = tx * tx + tz * tz > this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z;
    const k = 1 - Math.exp(-(faster ? PLAYER.accel : PLAYER.decel) * dt);
    this.velocity.x += (tx - this.velocity.x) * k;
    this.velocity.z += (tz - this.velocity.z) * k;

    // Standing still on the floor: nothing to sweep, no physics queries
    const still = wx === 0 && wz === 0 && Math.abs(this.velocity.x) < 0.01 && Math.abs(this.velocity.z) < 0.01;
    if (OPT.idlePlayer && still && this.grounded) {
      if (!this.idle) {
        this.velocity.x = this.velocity.z = 0;
        this.speed = 0;
        this.moveYaw = null;
      }
      this.idle = true;
      this.prev.copy(this.curr);
      return;
    }
    this.idle = false;

    this.vy = this.grounded ? -0.5 : this.vy + PHYSICS.gravity * dt;
    const desired = this._desired;
    desired.x = this.velocity.x * dt;
    desired.y = this.vy * dt;
    desired.z = this.velocity.z * dt;
    MOVE_FILTER ??= RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC;
    this.controller.computeColliderMovement(this.collider, desired, MOVE_FILTER, GROUPS.player);
    this.kccCalls++;
    const mv = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();

    // The body is where the last step put it (we are its only mover)
    this.prev.copy(this.curr);
    this.curr.set(this.prev.x + mv.x, this.prev.y + mv.y, this.prev.z + mv.z);
    // Never sink through the floor even if something goes wrong
    if (this.curr.y < this.capsuleCenter - 0.05) this.curr.y = this.capsuleCenter;
    this.body.setNextKinematicTranslation({ x: this.curr.x, y: this.curr.y, z: this.curr.z });

    // Actual (collision-corrected) horizontal speed, for animation
    if (dt > 0) {
      const vx = mv.x / dt;
      const vz = mv.z / dt;
      this.speed = Math.hypot(vx, vz);
      this.moveYaw = this.speed > 0.15 ? Math.atan2(vx, vz) : null;
      if (Math.abs(vx) < Math.abs(this.velocity.x) * 0.5) this.velocity.x = vx;
      if (Math.abs(vz) < Math.abs(this.velocity.z) * 0.5) this.velocity.z = vz;
    }
  }

  /** Interpolated feet position for rendering. */
  updateVisual(dt, alpha) {
    this.feet.lerpVectors(this.prev, this.curr, alpha);
    this.feet.y -= this.capsuleCenter;
    // first person: the avatar is hidden, its walk cycle need not run
    if (!OPT.avatarSkip || this.avatar.group.visible) this.avatar.update(dt, this.feet, this.speed, this.moveYaw);
  }

  teleport(x, z, yaw, groundY = 0) {
    this.idle = false;
    const y = groundY + this.capsuleCenter + 0.02; // 2.4: the park's ground is not at y = 0
    this.body.setTranslation({ x, y, z }, true);
    this.body.setNextKinematicTranslation({ x, y, z });
    this.prev.set(x, y, z);
    this.curr.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.speed = 0;
    this.moveYaw = null;
    if (yaw !== undefined) this.yaw = yaw;
  }

  stop() {
    this.velocity.set(0, 0, 0);
  }
}
