import { PHYSICS, GROUP } from '../config.js';
import { loadRapier, rapierReady } from './RapierLoader.js';
import { bootLog, BootError } from '../core/BootLog.js';

// 1.5: the engine module is loaded at run time by RapierLoader (no static import):
// a failed or slow download can be reported and retried instead of stopping
// every other module from loading. RAPIER is a live binding: modules that
// import it see the engine once Physics.create() has finished.
export let RAPIER = null;

/** Rapier interaction groups: upper 16 bits = membership, lower 16 bits = filter. */
export function groups(membership, filter) {
  return ((membership << 16) | filter) >>> 0;
}

export const GROUPS = {
  world: groups(GROUP.WORLD, GROUP.PLAYER | GROUP.PLUSH),
  player: groups(GROUP.PLAYER, GROUP.WORLD | GROUP.SHELL),
  plush: groups(GROUP.PLUSH, GROUP.WORLD | GROUP.PLUSH | GROUP.CLAW | GROUP.INNER),
  claw: groups(GROUP.CLAW, GROUP.PLUSH),
  shell: groups(GROUP.SHELL, GROUP.PLAYER),
  inner: groups(GROUP.INNER, GROUP.PLUSH),
  // ray query that sees plushies and the machine interior
  probe: groups(GROUP.PLUSH, GROUP.PLUSH | GROUP.INNER),
  // shape query that sees prizes only
  plushOnly: groups(GROUP.PLUSH, GROUP.PLUSH),
};

/**
 * Thin wrapper around the Rapier world: fixed-step integration, helpers for
 * static colliders and contact queries used by the claw.
 */
export class Physics {
  /** The only way to get a Physics: engine first (shared init), then the world. */
  static async create() {
    RAPIER = await loadRapier();
    bootLog('[PHYSICS] World creating');
    let p;
    try {
      p = new Physics();
    } catch (e) {
      throw new BootError('world', `물리 월드를 만들지 못했습니다: ${e && e.message ? e.message : e}`, e);
    }
    bootLog(`[PHYSICS] World created (gravity ${PHYSICS.gravity}, step ${(1 / p.dt).toFixed(0)} Hz)`);
    return p;
  }

  constructor() {
    if (!RAPIER || rapierReady() !== RAPIER) throw new Error('Physics used before the Rapier engine was initialised');
    this.world = new RAPIER.World({ x: 0, y: PHYSICS.gravity, z: 0 });
    this.dt = PHYSICS.idleDt;
    this.world.timestep = this.dt;
    this.hasIterations = 'numSolverIterations' in this.world;
    if (this.hasIterations) this.world.numSolverIterations = PHYSICS.idleIterations;
    this.active = false;
    this.accumulator = 0;
    this.stepCount = 0;
    /** collider handle -> plush object (for contact filtering) */
    this.plushColliders = new Map();
    this.frameStepMs = 0;
    this.frameLogicMs = 0;
    this.skippedSteps = 0;
  }

  /** Creates a fixed rigid body (used as a parent for static colliders). */
  createFixedBody(position = { x: 0, y: 0, z: 0 }, quaternion = null) {
    const desc = RAPIER.RigidBodyDesc.fixed().setTranslation(position.x, position.y, position.z);
    if (quaternion) desc.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w });
    return this.world.createRigidBody(desc);
  }

  /**
   * Adds a cuboid collider to a body. Position/rotation are relative to the body.
   * opts: { friction, restitution, frictionMin }
   */
  addBox(body, half, pos, quat, collisionGroups, opts = {}) {
    const desc = RAPIER.ColliderDesc.cuboid(half[0], half[1], half[2])
      .setTranslation(pos[0], pos[1], pos[2])
      .setCollisionGroups(collisionGroups);
    if (quat) desc.setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w });
    desc.setFriction(opts.friction ?? 0.6);
    desc.setRestitution(opts.restitution ?? 0.0);
    if (opts.frictionMin) desc.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min);
    return this.world.createCollider(desc, body);
  }

  /**
   * Advances the simulation with a fixed timestep.
   * fixedUpdate(dt) runs before every world.step().
   */
  /**
   * skipStep: nothing in the world can move this frame (every prize asleep or
   * out of the simulation, no claw working, player standing still), so the
   * fixed updates run but Rapier's step is skipped.
   */
  update(frameDt, fixedUpdate, maxSteps = PHYSICS.maxStepsPerFrame, skipStep = false) {
    this.accumulator += Math.min(frameDt, 0.25);
    let steps = 0;
    // Timings for the performance panel: game logic vs Rapier's own step
    this.frameStepMs = 0;
    this.frameLogicMs = 0;
    while (this.accumulator >= this.dt) {
      const t0 = performance.now();
      fixedUpdate(this.dt);
      const t1 = performance.now();
      if (skipStep) this.skippedSteps++;
      else this.world.step();
      this.frameStepMs += performance.now() - t1;
      this.frameLogicMs += t1 - t0;
      this.stepCount++;
      this.accumulator -= this.dt;
      steps++;
      if (steps >= maxSteps) {
        this.accumulator = 0;
        break;
      }
    }
    return steps;
  }

  /**
   * Switches between the cheap idle rate and the precise rate used while a
   * claw is touching things. Only changes Rapier settings when needed.
   */
  setActive(active) {
    if (active === this.active) return;
    this.active = active;
    this.dt = active ? PHYSICS.activeDt : PHYSICS.idleDt;
    this.world.timestep = this.dt;
    if (this.hasIterations) this.world.numSolverIterations = active ? PHYSICS.activeIterations : PHYSICS.idleIterations;
  }

  _asCollider(c) {
    return typeof c === 'number' ? this.world.getCollider(c) : c;
  }

  /**
   * True when `collider` is touching (or within maxDist of) any plush collider.
   * Returns the plush object that is touched, or null.
   */
  /**
   * Contact state between `collider` and plush colliders from the last step:
   * { count, force (N, sum of normal impulses / dt), plush }.
   * Uses Rapier's solver impulses; if those are unavailable it estimates the
   * force from penetration depth.
   */
  plushContact(collider, maxDist = 0.004) {
    const candidates = this._candidates || (this._candidates = []);
    candidates.length = 0;
    this.world.contactPairsWith(collider, (o) => {
      const other = this._asCollider(o);
      if (other && this.plushColliders.has(other.handle)) candidates.push(other);
    });
    const out = this._contactOut || (this._contactOut = { count: 0, force: 0, plush: null, maxPen: 0, minDist: Infinity });
    out.maxPen = 0;
    out.minDist = Infinity;
    out.count = 0;
    out.force = 0;
    out.plush = null;
    let impulse = 0;
    for (const other of candidates) {
      this.world.contactPair(collider, other, (manifold) => {
        const n = manifold.numContacts();
        for (let i = 0; i < n; i++) {
          const dist = manifold.contactDist(i);
          if (dist >= maxDist) continue;
          out.count++;
          if (-dist > out.maxPen) out.maxPen = -dist;
          if (dist < out.minDist) out.minDist = dist;
          out.plush = this.plushColliders.get(other.handle);
          let imp = typeof manifold.contactImpulse === 'function' ? manifold.contactImpulse(i) : 0;
          if (!(imp > 0) && dist < 0) imp = -dist * 1500 * this.dt; // penetration fallback (k = 1500 N/m)
          impulse += imp;
        }
      });
    }
    candidates.length = 0;
    out.force = impulse / this.dt;
    return out;
  }

  /**
   * Fallback sensor that does not depend on contact manifolds: does `shape`
   * (an inflated copy of the collider's shape) placed at the collider's pose
   * overlap a prize? Returns the prize or null.
   */
  overlapPlush(collider, shape) {
    if (!shape || this.noShapeQuery) return null;
    let found = null;
    try {
      this.world.intersectionsWithShape(
        collider.translation(),
        collider.rotation(),
        shape,
        (o) => {
          const p = this.plushColliders.get(this._asCollider(o)?.handle);
          if (p) {
            found = p;
            return false; // stop
          }
          return true;
        },
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        GROUPS.plushOnly,
      );
    } catch (err) {
      console.warn('[Physics] shape query unavailable, using contacts only', err);
      this.noShapeQuery = true;
    }
    return found;
  }

  touchingPlush(collider, maxDist = 0.004) {
    return this.plushContact(collider, maxDist).plush;
  }

  removeBody(body) {
    if (!body) return;
    const n = body.numColliders();
    for (let i = 0; i < n; i++) {
      const c = body.collider(i);
      if (c) this.plushColliders.delete(c.handle);
    }
    this.world.removeRigidBody(body);
  }
}
