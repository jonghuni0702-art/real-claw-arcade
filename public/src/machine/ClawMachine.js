import * as THREE from 'three';
import { machineLighting } from '../machineLighting.js';
import { CLAW, PLUSH } from '../config.js';
import { LUCKY, GRIP_BALANCE, PRIZE_CLAW, PRIZE_PHYSICS, prizeFit, gripBalanceFactor, carryFactor, gripVariation, CHUTE_EDGE, chuteWalls, chuteZone, overhangShare, tipBlocked } from '../difficulty.js';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { DIM } from './dimensions.js';
import { openReach, closedDepth } from './fingerShape.js';
import { FingerMotors } from './FingerMotors.js';
import { MachineCabinet } from './MachineCabinet.js';
import { ClawMechanism } from './ClawMechanism.js';
import { FingerController } from './FingerController.js';
import { Plush } from '../world/Plush.js';
import { pickKey } from '../world/KeyData.js';

/**
 * Claw state machine. Every state has a completion condition and a timeout;
 * transitions only happen through _set(), in this order:
 *
 *   IDLE -> MOVING -> DESCENDING -> CLOSING -> LIFTING -> TRANSPORTING
 *        -> RELEASING -> RETURNING -> RESETTING -> IDLE (or MOVING if credits)
 */
export const S = {
  IDLE: 'IDLE',
  MOVING: 'MOVING',
  DESCENDING: 'DESCENDING',
  CLOSING: 'CLOSING',
  LIFTING: 'LIFTING',
  TRANSPORTING: 'TRANSPORTING',
  RELEASING: 'RELEASING',
  RETURNING: 'RETURNING',
  RESETTING: 'RESETTING',
};
const NEXT = {
  IDLE: ['MOVING'],
  MOVING: ['DESCENDING'],
  DESCENDING: ['CLOSING'],
  CLOSING: ['LIFTING'],
  LIFTING: ['TRANSPORTING'],
  TRANSPORTING: ['RELEASING'],
  RELEASING: ['RETURNING'],
  RETURNING: ['RESETTING'],
  RESETTING: ['IDLE', 'MOVING'],
};
// Seconds before a state is force-completed (should never trigger in normal play)
const TIMEOUT = { DESCENDING: 7, CLOSING: 3, LIFTING: 7, TRANSPORTING: 12, RELEASING: 4, RETURNING: 12, RESETTING: 3 };

const STATE_TEXT = {
  IDLE: '코인을 넣어 주세요',
  MOVING: '집게를 움직이고 내리세요',
  DESCENDING: '집게 내려가는 중…',
  CLOSING: '잡는 중!',
  LIFTING: '올라가는 중…',
  TRANSPORTING: '배출구로 옮기는 중…',
  RELEASING: '배출구 앞에서 놓는 중!',
  RETURNING: '제자리로 돌아가는 중…',
  RESETTING: '정리 중…',
};
const CARRY = new Set([S.LIFTING, S.TRANSPORTING]);
// States where the claw touches prizes: physics runs at the fine 120 Hz step
const PRECISE = new Set([S.DESCENDING, S.CLOSING, S.LIFTING, S.TRANSPORTING, S.RELEASING]);
const OPEN_RADIUS = openReach(CLAW.fingerLength, CLAW.openAngle); // fingertip reach when fully open (claw units)

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _t = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _u = new THREE.Vector3();
const _pl = new THREE.Vector3();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _e = new THREE.Euler();

/**
 * One playable machine: cabinet + claw + prizes + game logic.
 *
 * Grip (no fixed joint, no teleport):
 *  1. FingerController closes the fingers at constant speed. A finger stops
 *     only while it actually presses on a prize (Rapier contact, or a shape
 *     query fallback) and resumes if the prize moves away - so every finger
 *     always ends fully closed or resting on the prize.
 *  2. When CLOSING completes, the fingers stalled on a prize clamp it with a
 *     force from the claw's closing torque (F = torque / lever). The hold the
 *     claw can exert is friction of the opposing fingers + support of the
 *     fingertips under the prize's centre of mass, reduced when off-centre.
 *  3. A damped spring (forces applied in Rapier) carries the prize with the
 *     head, capped at that hold force. Weight + lift/transport acceleration +
 *     swing that exceed it for long enough make the prize slip out.
 */
export class ClawMachine {
  constructor({ scene, physics, plushFactory, pools, spec, typeKey, palette, name, position, rotationY = 0, holeSide = 'left', onEvent }) {
    this.scene = scene;
    this.physics = physics;
    this.plushFactory = plushFactory;
    this.spec = spec;
    this.typeKey = typeKey;
    this.palette = palette;
    this.name = name;
    this.price = spec.price;
    this.onEvent = onEvent;
    this.scale = spec.scale;
    this.clawScale = spec.clawScale ?? 1;
    this.k = this.scale * this.clawScale; // world size of one claw unit

    this.group = new THREE.Group();
    this.group.name = 'ClawMachine:' + name;
    this.group.position.set(position.x, spec.pedestal ?? 0, position.z);
    this.group.rotation.y = rotationY;
    this.group.scale.setScalar(this.scale);
    scene.add(this.group);
    this.group.updateMatrixWorld(true);

    // Hole (mirrored), travel limits, release point and home (machine-local units)
    const m = holeSide === 'right' ? -1 : 1;
    this.m = m;
    const h = DIM.hole;
    this.hole = { xMin: Math.min(h.xMin * m, h.xMax * m), xMax: Math.max(h.xMin * m, h.xMax * m), zMin: h.zMin, zMax: h.zMax };
    const reach = OPEN_RADIUS * this.clawScale + 0.006;
    this.range = { xMin: -DIM.inner.x + reach, xMax: DIM.inner.x - reach, zMin: -DIM.inner.z + reach, zMax: DIM.inner.z - reach };
    const clampX = (x) => THREE.MathUtils.clamp(x, this.range.xMin, this.range.xMax);
    const clampZ = (z) => THREE.MathUtils.clamp(z, this.range.zMin, this.range.zMax);
    // Release point: right above the chute opening
    this.walls = chuteWalls(this.hole); // 6.0: barrier around the prize hole (machine units)
    this.releasePoint = { x: clampX((this.hole.xMin + this.hole.xMax) / 2), z: clampZ((h.zMin + h.zMax) / 2) };
    // Home: next to the chute, over the play field side of the barrier
    this.home = { x: clampX(this.releasePoint.x + m * 0.16), z: this.releasePoint.z };
    this.minHeadY = DIM.baseHeight + (0.012 + closedDepth(CLAW.fingerLength) + 0.008) * this.clawScale;
    this.playZ = Math.max(DIM.playSpot.z, 0.7 + 0.32 / this.scale);

    this.lighting = machineLighting(typeKey, name); // 0.9: interior light / LED levels
    this.cabinet = new MachineCabinet({ group: this.group, physics, palette, spec, style: typeKey, name, price: this.price, holeSide, pools, lighting: this.lighting });
    this.mech = new ClawMechanism({ group: this.group, physics, palette, spec, pools, home: this.home, range: this.range });
    this.mech.gripMul = this._baseGripMul(); // 4.0: prize-machine claws press a little softer
    // 5.0 HARD: how the prize hangs / swings in a prize-machine claw (the key machine keeps DIFFICULTY)
    this.tune = typeKey === 'key' ? CLAW : { ...CLAW, ...PRIZE_CLAW };
    this.mech.tune = typeKey === 'key' ? null : PRIZE_CLAW;
    // 0.7: joint-motor fingers (physics moves them); kinematic fallback otherwise
    this.fingers = this.mech.motorized
      ? new FingerMotors(this.mech, {
          openAngle: CLAW.openAngle,
          closedLimit: CLAW.maxClosingAngle,
          closingSpeed: CLAW.closingSpeed,
          openingSpeed: CLAW.openingSpeed,
          settleTime: CLAW.settleTime,
        })
      : new FingerController(this.mech.fingerCount, {
          openAngle: CLAW.openAngle,
          closedAngle: CLAW.closedAngle,
          openSpeed: CLAW.openSpeed,
          closeSpeed: CLAW.closeSpeed,
          backoffSpeed: 0.25,
          settleTime: 0.12,
        });

    this.state = S.IDLE;
    this.stateTime = 0;
    this.credits = 0;
    this.timer = 0;
    this.control = { x: 0, z: 0 };
    this.dropRequested = false;
    this.buttonFlash = 0;
    this.headContact = 0;
    this.landed = false;
    this.grip = null; // active grip spring
    this.cycles = 0;
    this.log = []; // recent state transitions (for the test bench)
    this.playLog = []; // transitions of the current play
    this.lastPlayLog = []; // transitions of the last finished play
    this.transitions = 0; // total transitions ever (monotonic)
    this.timeouts = 0;
    this.telemetry = this._newTelemetry();
    this.testMode = false;
    this.restockTimer = 0;
    this.plushies = [];
    this.parkedPrizes = []; // collected prizes kept for reuse by restocks
    this.physicsActive = true; // false: prizes are out of the simulation (far away)
    this.awake = 0;
    this.visible = true;
    this.wasMoving = null;
    this.lod = 'low';
    this.near = true;
    this.shadowWarmup = 3;

    this._spawnInitial();
  }

  // ------------------------------------------------------------ helpers
  toWorld(x, y, z, target = new THREE.Vector3()) {
    return this.group.localToWorld(target.set(x, y, z));
  }

  toLocal(p, target = new THREE.Vector3()) {
    return this.group.worldToLocal(target.set(p.x, p.y, p.z));
  }

  /**
   * Where the player's hands and eyes go while playing (0.8): joystick ball,
   * drop button, coin slot, the claw head to look at; plain arrays (world).
   */
  operatorTargets(out) {
    const cp = (this._cp ||= { stick: new THREE.Vector3(), button: new THREE.Vector3(), coin: new THREE.Vector3() });
    this.cabinet.controlPoints(cp);
    const h = this.mech.head.getWorldPosition(_w);
    out.stick = [cp.stick.x, cp.stick.y, cp.stick.z];
    out.button = [cp.button.x, cp.button.y, cp.button.z];
    out.coin = [cp.coin.x, cp.coin.y, cp.coin.z];
    out.look = [h.x, h.y, h.z];
    out.pressing = this.buttonFlash > 0 || this.dropRequested || this.state === S.DESCENDING;
    const f = this.facing;
    out.face = Math.atan2(-f.x, -f.z);
    return out;
  }

  get playSpot() {
    const p = this.toWorld(DIM.playSpot.x, 0, this.playZ);
    p.y = 0;
    return p;
  }

  get facing() {
    return new THREE.Vector3(0, 0, 1).applyQuaternion(this.group.quaternion);
  }

  get statusText() {
    if (this.state === S.IDLE && this.credits === 0) return STATE_TEXT.IDLE;
    return STATE_TEXT[this.state] ?? '';
  }

  get label() {
    return this.spec.label;
  }

  emit(type, data) {
    this.onEvent?.(type, this, data);
  }

  /** The only way to change state: validates the order and records it. */
  _set(state, reason = 'done') {
    if (!NEXT[this.state].includes(state)) {
      console.warn(`[${this.name}] illegal transition ${this.state} -> ${state}`);
      return false;
    }
    const entry = `${this.state}>${state}${reason === 'done' ? '' : '(' + reason + ')'}`;
    if (this.state === S.IDLE) this.playLog = []; // a new play starts
    this.playLog.push(entry);
    if (this.state === S.RESETTING) {
      // play finished: keep its full sequence for the tests
      this.lastPlayLog = this.playLog;
      this.playLog = [];
    }
    this.log.push(entry);
    if (this.log.length > 40) this.log.shift();
    this.transitions++;
    this.state = state;
    this.stateTime = 0;
    return true;
  }

  _timedOut() {
    const t = TIMEOUT[this.state];
    if (t === undefined || this.stateTime < t) return false;
    this.timeouts++;
    console.warn(`[${this.name}] ${this.state} timed out after ${t}s - forcing completion`);
    return true;
  }

  _newTelemetry() {
    return {
      contact: false, stalled: 0, onPrize: 0, support: 0, centering: 0, clamp: 0, hold: 0, mass: 0,
      drive: this.mech?.driveMode ?? '', wrap: 0, pressN: 0, target: null, targetStart: null, rise: 0, scraped: false,
      minContact: 1, maxTilt: 0, slid: 0, peakLoad: 0,
      closeOk: false, heldAtLift: false, slipped: false, slipState: '', released: false, prize: false,
    };
  }

  // ------------------------------------------------------------ prizes
  _inHoleZone(x, z, margin) {
    return x > this.hole.xMin - margin && x < this.hole.xMax + margin && z > this.hole.zMin - margin;
  }

  _randomSpot(margin = 0.07) {
    for (let i = 0; i < 60; i++) {
      const x = THREE.MathUtils.randFloat(-DIM.inner.x + margin, DIM.inner.x - margin);
      const z = THREE.MathUtils.randFloat(-DIM.inner.z + margin, DIM.inner.z - margin);
      if (this._inHoleZone(x, z, 0.09)) continue;
      return { x, z };
    }
    return { x: -this.home.x * 0.5, z: -0.2 };
  }

  /**
   * kind: plush type key or 'giftbox'. Position in machine-local units.
   * opts: { size (local, number or Vector3), upright, yaw, palette }
   */
  _spawnPlush(kind, x, y, z, opts = {}) {
    const upright = opts.upright ?? true;
    _e.set(
      upright ? THREE.MathUtils.randFloatSpread(0.25) : (Math.random() < 0.5 ? -1 : 1) * (Math.PI / 2),
      opts.yaw ?? Math.random() * Math.PI * 2,
      upright ? THREE.MathUtils.randFloatSpread(0.25) : 0,
      'YXZ',
    );
    _q.setFromEuler(_e).premultiply(this.group.quaternion);
    const local = opts.size ?? 1;
    const size = typeof local === 'number' ? local * this.scale : local.clone().multiplyScalar(this.scale);
    const plush = new Plush({
      factory: this.plushFactory,
      physics: this.physics,
      scene: this.scene,
      type: kind,
      size,
      position: this.toWorld(x, y, z, new THREE.Vector3()),
      quaternion: _q.clone(),
      palette: opts.palette ?? Math.floor(Math.random() * this.plushFactory.paletteCount(kind)),
      lod: this.lod,
      big: !!this.spec.prizes.big,
      keyInfo: opts.keyInfo ?? null,
    });
    plush.machine = this;
    this.plushies.push(plush);
    return plush;
  }

  _prizeParams() {
    const pz = this.spec.prizes;
    if (pz.keys) {
      const s = THREE.MathUtils.randFloat(pz.size[0], pz.size[1]);
      return { kind: 'cage', size: s, footprint: s * 1.9, height: s, keyInfo: pickKey() };
    }
    if (pz.box) {
      return {
        kind: 'giftbox',
        size: new THREE.Vector3(THREE.MathUtils.randFloat(0.11, 0.17), THREE.MathUtils.randFloat(0.08, 0.14), THREE.MathUtils.randFloat(0.1, 0.16)),
        footprint: 0.16,
        height: 0.14,
      };
    }
    const s = THREE.MathUtils.randFloat(pz.size[0], pz.size[1]);
    return { kind: pz.kinds[Math.floor(Math.random() * pz.kinds.length)], size: s, footprint: 0.14 * s, height: 0.2 * s };
  }

  /** Natural pile: fill the floor in layers with rejection sampling. */
  _spawnInitial() {
    const [lo, hi] = this.spec.prizes.count;
    const count = THREE.MathUtils.randInt(lo, hi);
    let layer = [];
    let y = DIM.baseHeight + 0.02;
    for (let i = 0; i < count; i++) {
      const p = this._prizeParams();
      let spot = null;
      for (let k = 0; k < 40 && !spot; k++) {
        const s = this._randomSpot(p.footprint * 0.55);
        if (layer.every((q) => Math.hypot(q.x - s.x, q.z - s.z) > (q.r + p.footprint) * 0.5)) spot = s;
      }
      if (!spot) {
        y += this.spec.prizes.keys ? p.height * 1.25 : 0.17 * (this.spec.prizes.size?.[1] ?? 1); // start the next layer
        layer = [];
        spot = this._randomSpot(p.footprint * 0.55);
      }
      layer.push({ x: spot.x, z: spot.z, r: p.footprint });
      this._spawnPlush(p.kind, spot.x, y + p.height * 0.55, spot.z, { size: p.size, upright: p.keyInfo ? true : Math.random() < 0.7, keyInfo: p.keyInfo });
    }
  }

  /** Drops a new prize in from the top: reuses a collected one when possible. */
  _restock() {
    const s = this._randomSpot(0.1);
    const parked = this.parkedPrizes.pop();
    if (parked) {
      const p = this._prizeParams();
      _e.set(THREE.MathUtils.randFloatSpread(0.25), Math.random() * Math.PI * 2, THREE.MathUtils.randFloatSpread(0.25), 'YXZ');
      _q.setFromEuler(_e).premultiply(this.group.quaternion);
      const h = parked.size.y / this.scale;
      parked.respawn(this.toWorld(s.x, DIM.glassTop - 0.1 - h, s.z, _w), _q, {
        palette: Math.floor(Math.random() * this.plushFactory.paletteCount(parked.type)),
        keyInfo: parked.keyInfo ? p.keyInfo : null,
      });
      if (parked.lod !== this.lod) parked.setLod(this.lod);
      this.plushies.push(parked);
    } else {
      const p = this._prizeParams();
      this._spawnPlush(p.kind, s.x, DIM.glassTop - 0.1 - p.height, s.z, { size: p.size, keyInfo: p.keyInfo });
    }
    this.emit('restock');
  }

  setLod(lod) {
    if (lod === this.lod) return;
    this.lod = lod;
    for (const p of this.plushies) p.setLod(lod);
  }

  /**
   * Off-screen machines draw nothing that moves: no prize instances, no claw
   * or cabinet instances (their static body is culled by the renderer).
   * Prizes and bodies are kept; only their instance slots are released.
   */
  setVisible(on) {
    if (on === this.visible) return;
    this.visible = on;
    this.mech.setVisible(on);
    this.cabinet.setVisible(on);
    // back on screen: prizes return at once (low detail; the LOD pass may raise it)
    this.setLod(on ? 'low' : 'off');
  }

  /**
   * Physics zone: far machines take their prizes out of the simulation.
   * Only allowed while idle with every prize at rest, so nothing freezes
   * mid-air. Prizes are never removed.
   */
  setPhysicsActive(on) {
    if (on === this.physicsActive) return;
    if (!on && !this.canPausePhysics) return;
    this.physicsActive = on;
    this.mech.setFingersEnabled(on);
    for (const p of this.plushies) p.setEnabled(on);
    for (const p of this.parkedPrizes) p.setEnabled(false);
  }

  get canPausePhysics() {
    if (this.state !== S.IDLE || this.grip || this.credits > 0 || this.testMode) return false;
    for (const p of this.plushies) if (p.awarded || !p.sleeping) return false;
    return true;
  }

  // ------------------------------------------------------------ player API
  insertCoin() {
    if (this.credits >= 9) return false;
    this.credits++;
    this.emit('coin');
    return true;
  }

  requestDrop() {
    if (this.state === S.MOVING) {
      this.dropRequested = true;
      this.buttonFlash = 0.25;
    }
  }

  setControl(x, z) {
    this.control.x = x;
    this.control.z = z;
  }

  get isBusy() {
    return this.state !== S.IDLE;
  }

  get needsPrecisePhysics() {
    return PRECISE.has(this.state);
  }

  /** Test bench: start a drop at the current claw position without a coin. */
  testDrop() {
    if (this.state !== S.IDLE) return false;
    this._set(S.MOVING, 'test');
    this.timer = 0;
    this.dropRequested = true;
    return true;
  }

  // ------------------------------------------------------------ fingers
  /**
   * Is finger i pressing on a prize? Rapier contact manifolds first; if they
   * report nothing, an (inflated) shape-overlap query of the finger colliders.
   */
  _senseFinger(i) {
    const m = this.mech;
    const f = m.fingers[i];
    const k = this.k;
    if (m.motorized) {
      // Real contacts only: which prize this finger touches, how hard (all of
      // its colliders), and where (the collider with the most force sets the lever)
      let best = null;
      let total = 0;
      let bestForce = -1;
      for (let p = 0; p < f.colliders.length; p++) {
        const c = this.physics.plushContact(f.colliders[p], CLAW.contactDistance * k);
        if (c.count === 0) continue;
        total += c.force;
        if (c.force > bestForce) {
          bestForce = c.force;
          best = { blocked: true, plush: c.plush, part: p, force: 0 };
        }
      }
      if (best) {
        best.force = total;
        this.telemetry.contact = true;
      }
      return best;
    }
    for (let p = 0; p < f.colliders.length; p++) {
      const c = this.physics.plushContact(f.colliders[p]);
      if (c.count > 0 && c.minDist < CLAW.stallDistance * k) {
        this.telemetry.contact = true;
        return { blocked: true, plush: c.plush, part: p, deep: c.maxPen > CLAW.maxPenetration * k };
      }
    }
    for (let p = 0; p < f.colliders.length; p++) {
      const plush = this.physics.overlapPlush(f.colliders[p], f.probes[p]);
      if (plush) {
        this.telemetry.contact = true;
        return { blocked: true, plush, part: p, deep: false };
      }
    }
    return null;
  }

  _driveFingers(dt) {
    this.fingers.step(dt, (i) => this._senseFinger(i));
    const a = this.fingers.fingers;
    for (let i = 0; i < a.length; i++) this.mech.setFingerAngle(i, a[i].angle);
  }

  // ------------------------------------------------------------ grip
  /**
   * After CLOSING: which prize do the stalled fingers clamp, and how hard can
   * the claw hold it? Creates the grip spring if the hold beats its weight.
   */
  _evaluateGrip() {
    const m = this.mech;
    const head = m.head;
    head.updateWorldMatrix(true, true);
    const n = m.fingerCount;
    const fc = this.fingers;
    this.telemetry.stalled = fc.fingers.filter((f) => f.stalled).length;

    // prize with the most fingers pressing on it (motor drive: with at least
    // contactThreshold of real contact force; a brush doesn't count)
    const minForce = CLAW.contactThreshold * this.k ** 3;
    const pressing = (f) => f.stalled && f.plush && !f.plush.removed && !f.plush.awarded && (!m.motorized || f.force >= minForce);
    const votes = new Map();
    for (const f of fc.fingers) if (pressing(f)) votes.set(f.plush, (votes.get(f.plush) || 0) + 1);
    let target = null;
    let best = 0;
    for (const [p, v] of votes) {
      if (v > best) {
        best = v;
        target = p;
      }
    }
    if (!target) return;

    const idx = fc.stalledOn(target).filter((i) => pressing(fc.fingers[i]));
    this.telemetry.wrap = idx.length;
    this.telemetry.pressN = idx.reduce((a, i) => a + (fc.fingers[i].force || 0), 0);
    // 5.0: measured from the prize's centre of mass (head-heavy / tailed plush), where available
    const com = typeof target.body.worldCom === 'function' ? target.body.worldCom() : null;
    head.worldToLocal(com ? _v.set(com.x, com.y, com.z) : _v.copy(target.position));
    const prizeY = _v.y;
    const r = Math.hypot(_v.x, _v.z);
    // 5.0: how this prize fits the claw (size vs claw) and its fabric (prize machines, plush only)
    const kind = this.typeKey === 'key' ? null : PRIZE_PHYSICS[target.type];
    const sizeAbs = target.size ? Math.max(target.size.x, target.size.y, target.size.z) / this.k : 1;
    const fit = kind ? prizeFit(sizeAbs) : { pinch: 1, cradle: 1, center: 1 };
    const fabric = kind ? kind.friction : 1;
    const torque = CLAW.closingTorque * this.k ** 4 * (this.spec.grip ?? 1) * m.gripMul;
    // 6.0: where the prize is relative to the chute barrier (prize machines)
    const ce = this.typeKey !== 'key';
    const halfW = target.size ? Math.max(target.size.x, target.size.z) / 2 / this.scale : 0.06;
    if (ce) this.toLocal(com ?? target.position, _pl);
    const holeDist = ce ? Math.hypot(Math.max(this.hole.xMin - _pl.x, 0, _pl.x - this.hole.xMax), Math.max(this.hole.zMin - _pl.z, 0, _pl.z - this.hole.zMax)) : Infinity;
    const zw = ce ? chuteZone(holeDist) : 0;
    const nearBarrier = ce && holeDist < CHUTE_EDGE.zone[1] + halfW;
    let clampSum = 0;
    let cradle = 0;
    let support = 0;
    let blocked = 0;
    let topOnly = true;
    let clampAll = 0; // the same grab without the barrier / zone effects
    let cradleAll = 0;
    const topY = prizeY + 0.25 * (target.size ? target.size.y / 2 / head.getWorldScale(_u).y : 0.05);
    for (const i of idx) {
      const part = Math.max(0, fc.fingers[i].part);
      const lever = m.fingers[i].levers[part] ?? 0.14; // hinge -> touching shape (claw units)
      const force = torque / (lever * this.k); // clamp force of this finger (N)
      m.tipWorld(i, _w);
      head.worldToLocal(_t.copy(_w));
      const under = _t.y < prizeY - 0.004;
      clampAll += force;
      if (under) cradleAll += force;
      // 6.0: a fingertip in / past the barrier plane is stopped by the wall: it presses the rail,
      // not the prize, and can't get under it
      if (nearBarrier && tipBlocked(this.toLocal(_w, _u), this.walls, DIM.baseHeight)) {
        blocked++;
        clampSum += force * CHUTE_EDGE.blockedClamp;
        continue;
      }
      clampSum += force;
      if (_t.y < topY) topOnly = false;
      if (under) {
        cradle += force; // fingertip under the centre of mass carries weight
        support++;
      }
    }
    const free = idx.length - blocked;
    const oppOf = (k) => (k >= n ? 1 : k >= 2 ? CLAW.partialOpposition : 0);
    // 6.0: partial grabs in front of the chute hold less; the barrier is no finger (it doesn't lift)
    const opposition = free >= n ? 1 : free >= 2 ? CLAW.partialOpposition * (1 - CHUTE_EDGE.partialLoss * zw) : 0;
    const centering = Math.max(0, 1 - (r / (CLAW.centeringRadius * fit.center)) ** 2);
    // 6.0: only pressing on the top (no tip below the centre of mass) / leaning on the barrier
    const topF = topOnly && support === 0 ? 1 - CHUTE_EDGE.topOnly * zw : 1;
    const over = ce ? overhangShare(_pl, halfW, this.walls) : 0;
    const overF = Math.max(CHUTE_EDGE.overhangMin, 1 - CHUTE_EDGE.overhangLoss * over);
    // the damped grip constraint carries `gripStability` of the clamp model
    // (the rest is the fingers' real friction), never more than breakForce
    const model = (CLAW.friction * fabric * opposition * clampSum * fit.pinch * topF + CLAW.cradleGain * cradle * fit.cradle) * centering * overF;
    const modelAll = (CLAW.friction * fabric * oppOf(idx.length) * clampAll * fit.pinch + CLAW.cradleGain * cradleAll * fit.cradle) * centering;
    const edgeLoss = ce && modelAll > 1e-9 ? Math.min(1, Math.max(0, 1 - model / modelAll)) : 0;
    let hold = Math.min(model * (m.motorized ? CLAW.gripStability : 1), CLAW.breakForce * this.k ** 3 * (this.lucky ? LUCKY.breakMul : 1));
    // 3.0: grip balance (prize machines): overall, by size, and weaker in front of the prize hole
    const bal = this._gripBalance(target);
    hold *= bal.factor;
    // 4.0: contact variation of this grab (prize machines, not in the test bench)
    const vary = this.typeKey === 'key' || (this.testMode && !this.testVary) ? 1 : gripVariation();
    hold *= vary;
    const mass = target.totalMass;
    Object.assign(this.telemetry, { onPrize: idx.length, support, centering, clamp: clampSum, hold, mass, minContact: 1, maxTilt: 0, slid: 0, peakLoad: 0, balance: bal, vary, carryPower: 1, lucky: !!this.lucky, kind: target.type, sizeAbs, fit, slipProgress: null, edge: { holeDist, zone: zw, blocked, overhang: over, topOnly: topOnly && support === 0, loss: edgeLoss } });
    // Nothing can pinch or carry it (one finger from the side, or far off the claw axis):
    // no grip at all, the prize only feels the real finger contacts.
    if (hold <= 1e-6) return;

    const anchor = head.worldToLocal(_v.copy(target.position)).clone();
    const w = this.tune.springOmega;
    // Grab pose of the prize relative to the head (for the twist check)
    head.getWorldQuaternion(_q).invert();
    const rot = target.body.rotation();
    const relGrab = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w).premultiply(_q);
    this.grip = {
      plush: target,
      anchor,
      hold,
      k: mass * w * w,
      c: 2 * this.tune.springDamping * (1 - CHUTE_EDGE.swing * edgeLoss) * mass * w, // 6.0: unstable grabs swing more
      prev: head.localToWorld(anchor.clone()),
      slip: 0,
      slid: 0, // m slid down in the fingers (micro-slip)
      maxStretch: CLAW.maxStretch * this.scale,
      fingers: idx, // fingers clamping at the grab
      lost: idx.map(() => 0), // s each of them has been off the prize
      relGrab,
      stability: 1,
      lastForce: 0,
      edgeLoss, // 6.0: share of the hold lost to the chute edge
    };
  }

  /**
   * 3.0: hold multiplier for this grab (prize machines; the key machine keeps 1):
   * overall scale x prize size x distance of the prize from the hole (smooth), x LUCKY.
   */
  _gripBalance(target) {
    if (this.typeKey === 'key') return { factor: 1, size: 1, exit: 1, dist: null };
    const sz = target.size ? Math.max(target.size.x, target.size.y, target.size.z) : 1;
    const range = this.spec.prizes?.size;
    const mid = range ? (range[0] + range[1]) / 2 : sz;
    // prize position in machine units -> distance to the hole rectangle
    const p = this.group.worldToLocal(_v.copy(target.position));
    const h = this.hole;
    const dx = Math.max(h.xMin - p.x, 0, p.x - h.xMax), dz = Math.max(h.zMin - p.z, 0, p.z - h.zMax);
    const dist = Math.hypot(dx, dz);
    // 5.0: plush size is handled by prizeFit (size vs claw) in _evaluateGrip; boxes keep the 3.0 size term
    const ratio = PRIZE_PHYSICS[target.type] ? 1 : sz / mid;
    return { ...gripBalanceFactor(ratio, dist, !!this.lucky), dist };
  }

  /** 4.0: finger motor torque share of this machine (the key machine keeps full torque). */
  _baseGripMul() {
    return this.typeKey === 'key' ? 1 : GRIP_BALANCE.fingerTorque;
  }

  /**
   * 4.0: two-stage claw power while carrying (prize machines): full at the start of the way to
   * the chute, easing to carryHold above it, by the share of the way done.
   */
  _carryPower() {
    if (this.typeKey === 'key' || this.state !== S.TRANSPORTING || !(this._carryFrom > 1e-4)) return 1;
    return carryFactor(this._carryProgress(), !!this.lucky);
  }

  /** Share of the way from the top of the lift to the chute (0 while lifting). */
  _carryProgress() {
    if (this.state !== S.TRANSPORTING || !(this._carryFrom > 1e-4)) return 0;
    const c = this.mech.carriage;
    return Math.min(1, Math.max(0, 1 - Math.hypot(this.releasePoint.x - c.x, this.releasePoint.z - c.y) / this._carryFrom));
  }

  /** 3.0: LUCKY POWER for the current play (stronger finger motors and grip constraint). */
  setLucky(on) {
    this.lucky = !!on;
    this.mech.gripMul = this._baseGripMul() * (on ? LUCKY.torqueMul : 1);
    if (on) this.luckyGlow = 1.8;
  }

  _makeGlow() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,240,170,1)');
    gr.addColorStop(0.35, 'rgba(255,200,60,0.55)');
    gr.addColorStop(1, 'rgba(255,170,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this._glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(2.2, 1.8, 0.9), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this._glow.renderOrder = 5;
    this.scene.add(this._glow);
  }

  /** Golden glow at the claw head while LUCKY is on (a quick pulse when it starts). */
  _updateLuckyGlow(dt) {
    if (!this.lucky && !(this.luckyGlow > 0)) {
      if (this._glow) this._glow.visible = false;
      return;
    }
    if (this._glowFailed) return;
    if (!this._glow) {
      try {
        this._makeGlow();
      } catch (e) {
        this._glowFailed = true; // (headless test builds without canvas / sprites)
        return;
      }
    }
    this.luckyGlow = Math.max(0, (this.luckyGlow || 0) - dt);
    const pulse = this.luckyGlow > 0 ? 1 + this.luckyGlow * 0.8 : 0.55 + 0.15 * Math.sin(performance.now() / 160);
    const head = this.mech.head;
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(this._glow.position);
    this._glow.position.y -= 0.06 * this.k;
    this._glow.scale.setScalar(0.32 * this.k * pulse);
    this._glow.material.opacity = Math.min(1, 0.55 * pulse);
    this._glow.visible = true;
  }

  /**
   * How well the claw still holds the prize right now (0..1):
   *  - contact: share of the clamping fingers still resting on it (a finger
   *    that has been off it for longer than contactLossTime stops counting),
   *  - twist: how far the prize has rotated from its grab pose in the claw.
   */
  _gripStability(g, dt) {
    const fc = this.fingers.fingers;
    let touching = 0;
    for (let j = 0; j < g.fingers.length; j++) {
      const f = fc[g.fingers[j]];
      if (f.stalled && f.plush === g.plush) g.lost[j] = 0;
      else g.lost[j] += dt;
      if (g.lost[j] < CLAW.contactLossTime) touching++;
    }
    const contact = touching / g.fingers.length;
    // A finger that slid off changes the pinch from 3-way to 2-way (or none)
    const n = this.mech.fingerCount;
    const opp = touching >= n ? 1 : touching >= 2 ? CLAW.partialOpposition : touching >= 1 ? 0.35 : 0;
    const opp0 = g.fingers.length >= n ? 1 : g.fingers.length >= 2 ? CLAW.partialOpposition : 0.35;
    const contactFactor = Math.min(1, contact * (opp / opp0));

    this.mech.head.getWorldQuaternion(_q).invert();
    const r = g.plush.body.rotation();
    _q2.set(r.x, r.y, r.z, r.w).premultiply(_q); // current pose in the claw
    _q2.multiply(_q3.copy(g.relGrab).invert()); // change since the grab
    const tilt = 2 * Math.acos(Math.min(1, Math.abs(_q2.w)));
    const tiltFactor = Math.max(0, 1 - (tilt / CLAW.tiltLimit) ** 2);

    const t = this.telemetry;
    if (contactFactor < t.minContact) t.minContact = contactFactor;
    if (tilt > t.maxTilt) t.maxTilt = tilt;
    return contactFactor * tiltFactor;
  }

  /** Grip spring: force toward the anchor, capped at the hold force. */
  _gripStep(dt) {
    const g = this.grip;
    if (!g) return;
    const p = g.plush;
    if (p.removed || p.awarded) {
      this.grip = null;
      return;
    }
    g.stability = this._gripStability(g, dt);
    const power = this._carryPower();
    if (power < this.telemetry.carryPower) this.telemetry.carryPower = power;
    const hold = g.hold * g.stability * power;
    const target = this.mech.head.localToWorld(_t.copy(g.anchor));
    const vt = _w.copy(target).sub(g.prev).divideScalar(dt);
    g.prev.copy(target);
    const pos = p.body.translation();
    const vel = p.body.linvel();
    const stretch = Math.hypot(target.x - pos.x, target.y - pos.y, target.z - pos.z);
    let fx = g.k * (target.x - pos.x) + g.c * (vt.x - vel.x);
    let fy = g.k * (target.y - pos.y) + g.c * (vt.y - vel.y);
    let fz = g.k * (target.z - pos.z) + g.c * (vt.z - vel.z);
    const mag = Math.hypot(fx, fy, fz);
    const ratio = hold > 1e-6 ? mag / hold : Infinity;
    if (ratio > this.telemetry.peakLoad) this.telemetry.peakLoad = Math.min(ratio, 9.99);
    // Micro-slip: a heavily loaded grip slides down in the fingers
    const creepStart = this.tune.creepStart - CHUTE_EDGE.creep * (g.edgeLoss || 0); // 6.0
    if (ratio > creepStart) {
      const ds = CLAW.creepRate * (Math.min(ratio, 1.5) - creepStart) * dt;
      g.slid += ds;
      g.anchor.y -= ds / this.k; // head-local units
      this.telemetry.slid = g.slid;
    }
    if (mag > hold) {
      g.slip += dt; // overloaded: the prize pulls out of the fingers
      const s = hold / mag;
      fx *= s;
      fy *= s;
      fz *= s;
    } else {
      g.slip = Math.max(0, g.slip - dt * 0.5);
    }
    if (g.slip > this.tune.slipTime || stretch > g.maxStretch || g.slid > CLAW.creepLimit * this.scale) {
      this.grip = null;
      if (CARRY.has(this.state)) {
        this.telemetry.slipped = true;
        this.telemetry.slipState = this.state;
        this.telemetry.slipProgress = this._carryProgress(); // 5.0: share of the way to the chute
        this.emit('slip', { state: this.state });
      }
      return;
    }
    g.lastForce = Math.hypot(fx, fy, fz);
    p.body.applyImpulse({ x: fx * dt, y: fy * dt, z: fz * dt }, true);
  }

  /** The prize right under the claw when it starts closing (for the scrape check). */
  _markTarget() {
    const head = this.mech.head.getWorldPosition(_w);
    let best = null;
    let bd = 0.12 * this.k;
    for (const p of this.plushies) {
      if (p.removed || p.awarded) continue;
      const t = p.position;
      const d = Math.hypot(t.x - head.x, t.z - head.z);
      if (d < bd && t.y < head.y) {
        bd = d;
        best = p;
      }
    }
    this.telemetry.target = best;
    this.telemetry.targetStart = best ? { ...best.position } : null;
  }

  /**
   * After lifting: did the claw touch the prize under it but leave it behind?
   * (touched, not carried, and the prize slid sideways or barely rose) = "scraped".
   */
  _checkScrape() {
    const t = this.telemetry;
    const p = t.target;
    if (!p || !t.targetStart || p.removed) return;
    const now = p.position;
    t.rise = now.y - t.targetStart.y;
    const slide = Math.hypot(now.x - t.targetStart.x, now.z - t.targetStart.z);
    t.scraped = t.contact && !t.heldAtLift && t.rise < 0.05 * this.scale && slide > 0.004;
  }

  _wakeNear() {
    const head = this.mech.head.getWorldPosition(_w);
    const r = 0.36 * this.scale;
    for (const p of this.plushies) {
      if (p.removed) continue;
      const t = p.position;
      if (Math.abs(t.x - head.x) < r && Math.abs(t.z - head.z) < r) p.wake();
    }
  }

  /** Highest prize/floor surface under the claw head (machine-local y), or null. */
  _surfaceBelow() {
    const world = this.physics.world;
    const head = this.mech.head.getWorldPosition(_w);
    const s = this.scale;
    let best = null;
    const o = 0.032 * s * this.clawScale;
    for (const [ox, oz] of [[0, 0], [o, 0], [-o, 0], [0, o], [0, -o]]) {
      const origin = { x: head.x + ox, y: head.y - 0.02 * s, z: head.z + oz };
      const hit = world.castRay(new RAPIER.Ray(origin, { x: 0, y: -1, z: 0 }), 1.5 * s, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUPS.probe);
      if (!hit) continue;
      const toi = hit.timeOfImpact ?? hit.toi;
      if (toi === undefined) continue;
      const y = (origin.y - toi - this.group.position.y) / s;
      if (best === null || y > best) best = y;
    }
    return best;
  }

  // ------------------------------------------------------------ simulation
  fixedUpdate(dt) {
    const m = this.mech;
    if (!this.physicsActive) return; // far away, idle and at rest: nothing to simulate
    this.stateTime += dt;
    if (this.needsPrecisePhysics) this._wakeNear();
    if (this.state !== S.IDLE) m.wakeFingers(); // the head moves: the jointed fingers must follow

    switch (this.state) {
      case S.IDLE:
        m.stopCarriage(dt);
        if (this.credits > 0) {
          this.credits--;
          this.timer = CLAW.playTime;
          this._set(S.MOVING);
          this.emit('start');
        }
        break;

      // Player aims; ends on the drop button or when the timer runs out
      case S.MOVING:
        m.drive(this.dropRequested ? 0 : this.control.x, this.dropRequested ? 0 : this.control.z, dt);
        this.timer -= dt;
        if (this.timer <= 0) this.dropRequested = true;
        if (this.dropRequested && !m.isMoving()) {
          this.dropRequested = false;
          this.timer = 0;
          this.telemetry = this._newTelemetry();
          this.headContact = 0;
          this.landed = false;
          this.fingers.open(CLAW.openAngle);
          this._set(S.DESCENDING);
          this.emit('drop');
        }
        break;

      // Goes down while the fingers spread; done when landed AND fully open
      case S.DESCENDING: {
        this._driveFingers(dt);
        if (!this.landed) {
          // 0.8: eased start, full speed, then a slow touch-down near the surface
          const surface = this._surfaceBelow();
          const clear = CLAW.landingClearance / this.scale;
          const stop = Math.max(surface === null ? -Infinity : surface + clear, this.minHeadY);
          const gap = m.headY - stop;
          const ease = Math.min(1, this.stateTime / CLAW.descendEaseTime);
          const full = CLAW.descendSpeed * Math.max(0.15, ease);
          const near = THREE.MathUtils.clamp(gap / CLAW.landingSlowZone, 0, 1);
          m.headY -= Math.min(full, CLAW.landingSpeed + (full - CLAW.landingSpeed) * near) * dt;
          if (m.headY <= this.minHeadY) {
            m.headY = this.minHeadY;
            this.landed = true;
          }
          if (surface !== null && m.headY <= surface + clear) {
            m.headY = Math.max(m.headY, surface + clear, this.minHeadY);
            this.landed = true;
          }
          this.headContact = m.headTouch() ? this.headContact + 1 : 0;
          if (this.headContact >= CLAW.landingSteps) this.landed = true;
        }
        const timeout = this._timedOut();
        if ((this.landed && this.fingers.openDone) || timeout) {
          if (timeout) this.fingers.snap();
          this._markTarget();
          this.fingers.close();
          this._set(S.CLOSING, timeout ? 'timeout' : 'done');
          this.emit('grab');
        }
        break;
      }

      // Never leaves before every finger is fully closed or resting on a prize
      case S.CLOSING: {
        this._driveFingers(dt);
        const timeout = this._timedOut();
        if (this.fingers.closeComplete || timeout) {
          this.telemetry.closeOk = !timeout;
          if (timeout) this.fingers.snap();
          this._evaluateGrip();
          this._set(S.LIFTING, timeout ? 'timeout' : 'done');
          this.emit('lift');
        }
        break;
      }

      // Rises with an eased start; fingers keep the close command (a prize
      // that slips out lets them finish closing)
      case S.LIFTING: {
        this._driveFingers(dt);
        const ease = Math.min(1, this.stateTime / CLAW.liftEaseTime);
        // the cable motor pulls with liftingForce: a heavy load lifts more slowly
        const load = this.grip ? this.grip.lastForce : 0;
        const pull = Math.max(0.3, Math.min(1, (CLAW.liftingForce * this.k ** 3) / Math.max(load, 1e-3)));
        // slows down over the last few cm so the stop at the top doesn't jolt the prize
        const arrive = THREE.MathUtils.clamp((DIM.headRestY - m.headY) / CLAW.liftArriveZone, 0.25, 1);
        m.headY = Math.min(DIM.headRestY, m.headY + CLAW.liftSpeed * Math.max(0.1, ease) * pull * arrive * dt);
        if (DIM.headRestY - m.headY < 0.0005) m.headY = DIM.headRestY;
        const timeout = this._timedOut();
        if (m.headY >= DIM.headRestY || timeout) {
          if (timeout) m.headY = DIM.headRestY;
          this.telemetry.heldAtLift = !!this.grip;
          this._checkScrape();
          this._carryFrom = Math.hypot(this.releasePoint.x - m.carriage.x, this.releasePoint.z - m.carriage.y); // 4.0
          this._set(S.TRANSPORTING, timeout ? 'timeout' : 'done');
        }
        break;
      }

      // Carries the prize to the release point right above the chute
      case S.TRANSPORTING: {
        this._driveFingers(dt);
        const arrived = m.driveTo(this.releasePoint.x, this.releasePoint.z, dt, 'carry');
        const timeout = this._timedOut();
        if ((arrived && this.stateTime > 0.1) || timeout) {
          if (timeout) {
            m.carriage.set(this.releasePoint.x, this.releasePoint.z);
            m.velocity.set(0, 0);
            m.teleportHead();
          }
          this.grip = null; // the fingers open: the prize falls on its own
          this.telemetry.released = true;
          this.fingers.open(CLAW.openAngle);
          this._set(S.RELEASING, timeout ? 'timeout' : 'done');
          this.emit('release');
        }
        break;
      }

      // Fingers open fully; wait for the prize to drop into the chute
      case S.RELEASING: {
        this._driveFingers(dt);
        const timeout = this._timedOut();
        if ((this.fingers.openDone && this.stateTime > CLAW.releaseWait) || timeout) {
          if (timeout) this.fingers.snap();
          this.fingers.close();
          this._set(S.RETURNING, timeout ? 'timeout' : 'done');
        }
        break;
      }

      // Back to the home position (fingers close on the way)
      case S.RETURNING: {
        this._driveFingers(dt);
        const arrived = m.driveTo(this.home.x, this.home.z, dt);
        const timeout = this._timedOut();
        if (arrived || timeout) {
          if (timeout) {
            m.carriage.set(this.home.x, this.home.z);
            m.velocity.set(0, 0);
            m.teleportHead();
          }
          this._set(S.RESETTING, timeout ? 'timeout' : 'done');
        }
        break;
      }

      // Make sure everything is closed and still before the next play
      case S.RESETTING: {
        this.fingers.close();
        this._driveFingers(dt);
        const timeout = this._timedOut();
        // motor drive: a finger resting on something counts once it is still
        const closed = this.fingers.fullyClosed || (m.motorized && this.fingers.closeComplete && this.stateTime > 0.6);
        if ((closed && this.stateTime > 0.2) || timeout) {
          if (timeout) this.fingers.snap();
          this.cycles++;
          if (this.credits > 0) {
            this.credits--;
            this.timer = CLAW.playTime;
            this._set(S.MOVING);
            this.emit('start');
          } else {
            this._set(S.IDLE);
          }
          this.emit('end');
        }
        break;
      }
    }

    m.update(dt);
    this._gripStep(dt);
  }

  /** Per-frame work. `near`: animate cabinet details (in view or close). */
  update(dt, near = true) {
    let motor = null;
    if (this.state === S.DESCENDING) motor = 'descend';
    else if (this.state === S.LIFTING) motor = 'lift';
    else if (this.mech.isMoving()) motor = 'move';
    if (motor !== this.wasMoving) {
      this.wasMoving = motor;
      this.emit('motor', motor);
    }
    if (this.buttonFlash > 0) this.buttonFlash -= dt;
    if (this.lucky || this.luckyGlow > 0 || this._glow?.visible) this._updateLuckyGlow(dt);

    const list = this.plushies;
    let awake = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.sleeping) continue;
      awake++;
      p.sync();
      const vy = p.body.linvel().y;
      const prev = p.prevVy;
      p.impactCooldown = Math.max(0, p.impactCooldown - dt);
      if (prev < -0.6 && vy > prev * 0.35 && p.impactCooldown === 0) {
        p.impactCooldown = 0.25;
        this.emit('impact', -prev);
      }
      p.prevVy = vy;
    }

    this.awake = awake; // prizes moving this frame (lets the game skip idle physics steps)

    // Prize detection: a prize that fell down the chute
    const h = this.hole;
    let available = 0;
    let write = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.removed || p.parked) continue; // drop it from the list
      list[write++] = p;
      if (!p.awarded) available++;
      if (!p.awarded && p.sleeping) continue; // resting prizes can't be falling down the chute
      const l = this.toLocal(p.position, _v);
      if (!p.awarded) {
        if (l.y < DIM.baseHeight - 0.23 && l.x > h.xMin - 0.03 && l.x < h.xMax + 0.03 && l.z > h.zMin - 0.07 && l.z < DIM.halfDepth + 0.06) {
          p.awarded = true;
          available--;
          this.telemetry.prize = true;
          if (this.grip?.plush === p) this.grip = null;
          this.emit('prize', p);
        } else if (l.y < -0.5 || Math.abs(l.x) > 1.4 || Math.abs(l.z) > 1.4) {
          // Escaped through a gap in the colliders: return it to the pile
          const s = this._randomSpot(0.1);
          p.teleport(this.toWorld(s.x, DIM.glassTop - 0.25, s.z), null);
        }
      } else {
        p.collectTimer += dt;
        if (p.collectTimer > 3.2) {
          // taken out of the machine: its spot stays empty, the body is kept for a restock
          p.park();
          this.parkedPrizes.push(p);
          write--;
        }
      }
    }
    list.length = write;

    if (this.state === S.IDLE && !this.testMode && this.physicsActive && available < PLUSH.restockBelow) {
      this.restockTimer += dt;
      if (this.restockTimer > 1.2) {
        this.restockTimer = 0;
        this._restock();
      }
    } else {
      this.restockTimer = 0;
    }

    this.cabinet.update(
      dt,
      {
        state: this.state,
        credits: this.credits,
        time: this.state === S.MOVING ? Math.ceil(this.timer) : null,
        stickX: this.state === S.MOVING ? this.control.x : 0,
        stickZ: this.state === S.MOVING ? this.control.z : 0,
        pressed: this.buttonFlash > 0,
      },
      near,
    );
  }

  /** True if the play-field shadow should be re-rendered this frame. */
  get shadowDirty() {
    if (this.shadowWarmup > 0) {
      this.shadowWarmup--;
      return true;
    }
    if (this.state !== S.IDLE || this.mech.dirty) return true;
    for (const p of this.plushies) if (!p.sleeping) return true;
    return false;
  }
}
