/**
 * Procedural locomotion for the player character (0.8). Pure JS on a Rig.
 *
 * Feet first: every foot is either PLANTED (locked to a world position, so it
 * cannot slide) or SWINGING along an arc to a landing point predicted from
 * the body's velocity. Legs reach their feet with two-bone IK; the pelvis
 * height follows from what the legs can reach (the natural walking bob),
 * plus lateral sway, rotation and tilt. The spine counter-rotates, arms swing
 * against the legs, the head stays level and looks where it should.
 *
 * Gaits blend by speed: idle -> walk -> brisk walk -> run (with a flight
 * phase). Step frequency and stride follow the speed, so the feet move over
 * the ground exactly as fast as the body does. Turning, starting and
 * stopping are handled by the same foot logic (re-targeted swings, recovery
 * steps, stepping while turning on the spot).
 *
 * Character frame: +x = left, +y = up, +z = forward. World yaw 0 faces +z.
 */
import { add, sub, scale, dot, len, norm, cross, clamp, mix, smoothstep, qAxis, qMul, qRot } from './sdf.js';
import { qSlerp } from './rig.js';

const TAU = Math.PI * 2;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const qY = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
const qX = (a) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
const qZ = (a) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const fract = (x) => x - Math.floor(x);

export const GAIT = {
  walkSpeed: 1.75,
  briskSpeed: 2.4,
  runSpeed: 4.4,
  runBlend: [2.55, 3.3], // speed range where walk turns into run
  // steps per second (cadence) as a function of speed
  walkCadence: (s) => clamp(1.5 + 0.34 * s, 1.55, 2.4),
  runCadence: (s) => clamp(2.5 + 0.12 * s, 2.7, 3.2),
  walkDuty: (s) => clamp(0.66 - 0.035 * s, 0.56, 0.64),
  runDuty: 0.34,
  stanceWidth: { idle: 0.105, walk: 0.075, run: 0.055 },
  toeOut: 0.1, // rad
  turnRate: { idle: 2.6, walk: 6, run: 7.5 }, // rad/s
  stepTrigger: 0.1, // m a planted idle foot may drift from its home before it steps
  stepYaw: 0.45, // rad of yaw drift before an idle step
  stepTime: 0.32, // s per idle/recovery step
  // where in its stance a foot is planted: at touch-down the ankle is this
  // fraction of the stance travel ahead of the hip (humans land ~1/3 ahead and
  // push off far behind with the heel up)
  landingLead: [0.38, 0.45], // walk, run
  heelStrike: [0.24, 0.06], // foot pitch at touch-down, walk / run (rad, toe up)
  toeOff: [1.05, 0.72], // foot pitch at push-off, walk / run (rad, heel up)
  heelRise: [0.5, 0.3], // part of the stance where the heel starts to rise
};

export class Locomotion {
  constructor(rig, cfg = GAIT) {
    this.rig = rig;
    this.cfg = cfg;
    const r = rig;
    const B = (n) => r.bone(n);
    this.b = {
      hips: B('Hips'), spine: B('Spine'), spine1: B('Spine1'), spine2: B('Spine2'), neck: B('Neck'), head: B('Head'),
    };
    this.legs = ['Left', 'Right'].map((s, i) => ({
      side: i === 0 ? 1 : -1,
      up: B(s + 'UpLeg'), leg: B(s + 'Leg'), foot: B(s + 'Foot'), toe: B(s + 'ToeBase'), toeEnd: B(s + 'Toe_End'),
    }));
    this.arms = ['Left', 'Right'].map((s, i) => ({
      side: i === 0 ? 1 : -1,
      clav: B(s + 'Shoulder'), arm: B(s + 'Arm'), fore: B(s + 'ForeArm'), hand: B(s + 'Hand'), mid: B(s + 'HandMiddle1'),
      fingers: ['Index', 'Middle', 'Ring', 'Pinky'].map((f) => [1, 2, 3].map((k) => B(s + 'Hand' + f + k))),
      thumb: [1, 2, 3].map((k) => B(s + 'HandThumb' + k)),
    }));
    // geometry from the bind pose
    const bh = r.bindHead;
    this.hipsY = bh[this.b.hips][1];
    const L = this.legs[0];
    this.thigh = len(sub(bh[L.leg], bh[L.up]));
    this.shin = len(sub(bh[L.foot], bh[L.leg]));
    this.legLen = this.thigh + this.shin;
    this.ankleH = bh[L.foot][1];
    this.ballFwd = bh[L.toe][2] - bh[L.foot][2];
    this.heelBack = 0.052;
    this.hipOff = this.legs.map((l) => sub(bh[l.up], bh[this.b.hips]));
    this.armLen = len(sub(bh[this.arms[0].fore], bh[this.arms[0].arm])) + len(sub(bh[this.arms[0].hand], bh[this.arms[0].fore]));
    // bind frames for aiming: hand aim (toward the middle finger) and palm normal
    this.handBind = this.arms.map((a) => {
      const aim = norm(sub(bh[a.mid], bh[a.hand]));
      const across = norm(sub(bh[a.fingers[0][0]], bh[a.fingers[3][0]])); // pinky -> index (thumb side)
      // out of the palm: aim x across on the left hand, across x aim on the mirrored right hand
      const palm = a.side > 0 ? norm(cross(aim, across)) : norm(cross(across, aim));
      return { aim, palm };
    });
    // fingers: flexion axes (bind), so the grip can curl them
    this.fingerAxis = this.arms.map((a, ai) => a.fingers.map((ch) => ch.map((bi, k) => {
      const next = k < 2 ? ch[k + 1] : r.children[bi][0];
      const aim = norm(sub(bh[next], bh[bi]));
      const palm = this.handBind[ai].palm;
      return norm(cross(aim, palm)); // rotating about aim x palm curls toward the palm
    })));
    this.reset();
  }

  reset(pos = [0, 0, 0], yaw = 0) {
    this.yaw = yaw;
    this.pos = pos.slice();
    this.speed = 0;
    this.vel = [0, 0];
    this.velF = [0, 0];
    this.acc = [0, 0];
    this.phase = 0;
    this.moving = false;
    this.runW = 0;
    this.time = 0;
    this.pelvisY = this.hipsY;
    this.pelvisYVel = 0;
    this.sway = 0;
    this.lean = 0;
    this.bank = 0;
    this.yawRate = 0;
    this.feet = this.legs.map((l, i) => {
      const home = this._home(i, pos, yaw, this.cfg.stanceWidth.idle);
      return { planted: true, pos: home, yaw: yaw + l.side * this.cfg.toeOut * 0.5, lift: home, liftYaw: yaw, swing: 0, step: null, pitch: 0, toe: 0, height: 0 };
    });
    this.operate = 0; // 0 = walking, 1 = at the machine
    this.weightSide = 1;
    this.weightTimer = 4;
    this.weight = 0;
    this.press = 0;
    this.coinT = 0;
    this.approach = false;
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.stats = { maxPlantSlip: 0, ikMiss: 0 };
  }

  _home(i, pos, yaw, width) {
    const side = this.legs[i].side;
    const off = qRot(qY(yaw), [side * width, 0, 0.0]);
    return [pos[0] + off[0], pos[1], pos[2] + off[2]];
  }

  /**
   * dt; input: { pos: feet point [x,y,z], vel: [vx, vz] world, face: yaw | null,
   *   machine: null | { stick, button, coin, look, pressing, coinTime, face }, look: [x,y,z] | null }
   */
  update(dt, input) {
    if (dt <= 0) return;
    dt = Math.min(dt, 1 / 20);
    const cfg = this.cfg;
    this.time += dt;
    const fin = (v) => Array.isArray(v) && v.length === 3 && Number.isFinite(v[0] + v[1] + v[2]);
    const m = input.machine && fin(input.machine.stick) && fin(input.machine.button) ? input.machine : null;
    if (input.look && !fin(input.look)) input.look = null;
    if (!fin(input.pos)) return;
    this.operate = damp(this.operate, m ? 1 : 0, 6, dt);
    if (this.operate < 1e-3) this.operate = 0;
    if (this.operate > 0.999) this.operate = 1;

    // --- body motion (from the player physics). A jump (teleport to a
    // machine's play spot) becomes a short walk to the new place.
    const prevVel = this.velF.slice();
    const jump = Math.hypot(input.pos[0] - this.pos[0], input.pos[2] - this.pos[2]);
    const inSpeed = Math.hypot(input.vel[0], input.vel[1]);
    if (jump > inSpeed * dt * 2 + 0.25 || this.approach) {
      const maxV = Math.max(1.4, inSpeed * 1.2);
      const step = Math.min(jump, maxV * dt);
      this.approach = jump > 0.02;
      const k = jump > 1e-6 ? step / jump : 0;
      const nx = this.pos[0] + (input.pos[0] - this.pos[0]) * k;
      const nz = this.pos[2] + (input.pos[2] - this.pos[2]) * k;
      this.vel = this.approach ? [(nx - this.pos[0]) / dt, (nz - this.pos[2]) / dt] : [0, 0];
      this.pos = [nx, input.pos[1], nz];
      if (jump > 4) {
        this.reset(input.pos, input.face ?? this.yaw); // far teleport: just appear there
        return;
      }
    } else {
      this.pos = input.pos.slice();
      this.vel = input.vel.slice();
    }
    this.coinT = m && m.coinAge !== undefined && m.coinAge < 0.6 ? 1 : 0;
    this.velF[0] = damp(this.velF[0], this.vel[0], 14, dt);
    this.velF[1] = damp(this.velF[1], this.vel[1], 14, dt);
    const ax = (this.velF[0] - prevVel[0]) / dt;
    const az = (this.velF[1] - prevVel[1]) / dt;
    this.acc[0] = damp(this.acc[0], ax, 8, dt);
    this.acc[1] = damp(this.acc[1], az, 8, dt);
    const speed = Math.hypot(this.velF[0], this.velF[1]);
    this.speed = speed;
    this.runW = damp(this.runW, smoothstep(cfg.runBlend[0], cfg.runBlend[1], speed), 5, dt);

    // --- facing (while walking over to a machine: the walking direction)
    const want = this.approach && speed > 0.2 ? Math.atan2(this.velF[0], this.velF[1]) : m ? m.face : input.face;
    const prevYaw = this.yaw;
    if (want !== null && want !== undefined) {
      const rate = speed < 0.2 ? cfg.turnRate.idle : mix(cfg.turnRate.walk, cfg.turnRate.run, this.runW);
      const d = wrap(want - this.yaw);
      this.yaw += clamp(d, -rate * dt, rate * dt) * Math.min(1, 0.35 + Math.abs(d) * 2);
    }
    this.yawRate = damp(this.yawRate, wrap(this.yaw - prevYaw) / dt, 10, dt);

    // --- gait state
    const startMove = speed > 0.18 && (!m || this.approach);
    if (startMove && !this.moving) this._beginGait();
    if (this.moving) {
      const bothDown = this.feet.every((f) => f.planted);
      if (speed < 0.1 && bothDown) this.moving = false;
    }
    const walkC = cfg.walkCadence(Math.max(speed, 0.8));
    const runC = cfg.runCadence(speed);
    const cadence = mix(walkC, runC, this.runW);
    const duty = mix(cfg.walkDuty(speed), cfg.runDuty, this.runW);
    this.duty = duty;
    this.cadence = cadence;
    if (this.moving) this.phase = fract(this.phase + (dt * cadence) / 2);

    const width = speed < 0.3 ? cfg.stanceWidth.idle : mix(cfg.stanceWidth.walk, cfg.stanceWidth.run, this.runW);
    const strideT = 2 / cadence;
    for (let i = 0; i < 2; i++) this._foot(i, dt, duty, strideT, width);
    if (!this.moving) this._idleSteps(dt, width);

    this._pose(dt, input);
  }

  _beginGait() {
    this.moving = true;
    // the foot that is further behind (relative to the motion) lifts first
    const dir = norm([this.velF[0], 0, this.velF[1]]);
    const behind = this.feet.map((f) => dot(sub(f.pos, this.pos), dir));
    const first = behind[0] < behind[1] ? 0 : 1;
    const duty = this.cfg.walkDuty(1.2);
    // leg phase p = phase + 0.5*i; put the first foot at toe-off
    this.phase = fract(duty - first * 0.5 + 0.001);
    for (const f of this.feet) f.step = null;
  }

  /** One foot: planted / swinging during the gait. */
  _foot(i, dt, duty, strideT, width) {
    const f = this.feet[i];
    if (!this.moving) return;
    const p = fract(this.phase + i * 0.5);
    const stance = p < duty;
    const dirV = this.speed > 0.05 ? norm([this.velF[0], 0, this.velF[1]]) : qRot(qY(this.yaw), [0, 0, 1]);
    if (stance) {
      if (!f.planted) {
        // touch down where the swing ended
        f.planted = true;
        f.pos = f.target ? f.target.slice() : f.pos;
        f.pos[1] = this.pos[1];
        f.yaw = this.yaw + this.legs[i].side * this.cfg.toeOut;
      }
      const u = p / duty;
      // heel strike rocker -> flat -> heel rise (rolling over the ball)
      const c = this.cfg;
      const hs = mix(c.heelStrike[0], c.heelStrike[1], this.runW);
      const to = mix(c.toeOff[0], c.toeOff[1], this.runW);
      const rise = mix(c.heelRise[0], c.heelRise[1], this.runW);
      if (u < 0.12) f.pitch = hs * (1 - smoothstep(0, 0.12, u));
      else if (u < rise) f.pitch = 0;
      else f.pitch = -to * Math.pow(smoothstep(rise, 1, u), 1.3);
      f.height = 0;
    } else {
      if (f.planted) {
        f.planted = false;
        f.lift = f.pos.slice();
        f.liftYaw = f.yaw;
        f.liftPitch = f.pitch;
      }
      const u = (p - duty) / (1 - duty);
      const tRem = (1 - p) * strideT;
      const stanceLen = this.speed * duty * strideT;
      const home = this._home(i, this.pos, this.yaw, width);
      const landing = [
        home[0] + this.velF[0] * tRem + dirV[0] * stanceLen * mix(this.cfg.landingLead[0], this.cfg.landingLead[1], this.runW),
        this.pos[1],
        home[2] + this.velF[1] * tRem + dirV[2] * stanceLen * mix(this.cfg.landingLead[0], this.cfg.landingLead[1], this.runW),
      ];
      f.target = landing;
      const e = this.runW > 0.5 ? Math.pow(u, 1.25) : u;
      const h = e * e * (3 - 2 * e);
      f.pos = [mix(f.lift[0], landing[0], h), this.pos[1], mix(f.lift[2], landing[2], h)];
      f.yaw = f.liftYaw + wrap(this.yaw + this.legs[i].side * this.cfg.toeOut - f.liftYaw) * h;
      const hs = mix(this.cfg.heelStrike[0], this.cfg.heelStrike[1], this.runW);
      const to = f.liftPitch ?? -0.8;
      f.pitch = to * (1 - smoothstep(0, 0.45, u)) + hs * smoothstep(0.6, 1, u);
      const arcH = mix(0.045 + 0.01 * this.speed, 0.13 + 0.02 * this.speed, this.runW);
      f.height = arcH * Math.pow(Math.sin(Math.PI * Math.min(1, u * (this.runW > 0.5 ? 1.15 : 1))), 1.2);
    }
  }

  /** Standing: keep both feet planted; step when a foot drifts too far (turning, stopping). */
  _idleSteps(dt, width) {
    const cfg = this.cfg;
    let stepping = this.feet.findIndex((f) => f.step);
    if (stepping < 0) {
      let worst = -1;
      let worstD = 0;
      for (let i = 0; i < 2; i++) {
        const f = this.feet[i];
        const home = this._home(i, this.pos, this.yaw, width);
        const d = Math.hypot(f.pos[0] - home[0], f.pos[2] - home[2]);
        const dy = Math.abs(wrap(f.yaw - (this.yaw + this.legs[i].side * cfg.toeOut * 0.5)));
        const score = Math.max(d / cfg.stepTrigger, dy / cfg.stepYaw);
        if (score > 1 && score > worstD) {
          worstD = score;
          worst = i;
        }
      }
      if (worst >= 0) {
        const f = this.feet[worst];
        f.step = { t: 0, from: f.pos.slice(), fromYaw: f.yaw };
        f.planted = false;
        stepping = worst;
      }
    }
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      if (!f.step) {
        f.pitch = damp(f.pitch, 0, 12, dt);
        f.height = 0;
        f.planted = true;
        continue;
      }
      const s = f.step;
      s.t += dt / cfg.stepTime;
      const home = this._home(i, this.pos, this.yaw, width);
      const h = smoothstep(0, 1, Math.min(1, s.t));
      f.pos = [mix(s.from[0], home[0], h), this.pos[1], mix(s.from[2], home[2], h)];
      f.yaw = s.fromYaw + wrap(this.yaw + this.legs[i].side * cfg.toeOut * 0.5 - s.fromYaw) * h;
      f.height = 0.05 * Math.sin(Math.PI * Math.min(1, s.t));
      f.pitch = -0.15 * Math.sin(Math.PI * Math.min(1, s.t));
      if (s.t >= 1) {
        f.step = null;
        f.planted = true;
        f.pos = home;
      }
    }
  }

  /** Ankle position and foot rotation for a foot state (pivot on heel or ball). */
  _footPose(f) {
    const a = f.pitch;
    const fwd = qRot(qY(f.yaw), [0, 0, 1]);
    let z, y;
    if (a > 0) {
      // toe up, rolling on the heel
      const hz = this.heelBack, hy = this.ankleH;
      z = -hz + (hz * Math.cos(a) - hy * Math.sin(a));
      y = hz * Math.sin(a) + hy * Math.cos(a);
    } else {
      // heel up, rolling on the ball
      const bz = -this.ballFwd, by = this.ankleH;
      z = this.ballFwd + (bz * Math.cos(a) - by * Math.sin(a));
      y = bz * Math.sin(a) + by * Math.cos(a);
    }
    const ankle = [f.pos[0] + fwd[0] * z, f.pos[1] + y + f.height, f.pos[2] + fwd[2] * z];
    const q = qMul(qY(f.yaw), qX(-a)); // positive pitch = toe up = rotation about +x by -a
    return { ankle, q };
  }

  _pose(dt, input) {
    const r = this.rig;
    const cfg = this.cfg;
    const b = this.b;
    r.reset();
    const yaw = this.yaw;
    const qYaw = qY(yaw);
    r.rootPos = this.pos.slice();
    r.rootQuat = qYaw;
    const s = this.speed;
    const rw = this.runW;
    const moveW = this.moving ? smoothstep(0.05, 0.6, s) : 0;
    const ph = this.phase;
    const op = this.operate;

    // local acceleration (character frame) -> lean and bank
    const ca = Math.cos(yaw), sa = Math.sin(yaw);
    const aFwd = this.acc[0] * sa + this.acc[1] * ca;
    const aSide = this.acc[0] * ca - this.acc[1] * sa;
    const turnBank = clamp(s * this.yawRate * 0.045, -0.12, 0.12);
    this.lean = damp(this.lean, clamp(aFwd * 0.022, -0.07, 0.11), 6, dt);
    this.bank = damp(this.bank, clamp(-aSide * 0.02, -0.08, 0.08) + turnBank, 6, dt);

    // idle weight shift (contrapposto) every few seconds
    this.weightTimer -= dt;
    if (this.weightTimer <= 0) {
      this.weightTimer = 5 + ((this.time * 7.31) % 4);
      this.weightSide = -this.weightSide;
    }
    const idleW = (1 - moveW) * (1 - op * 0.6);
    this.weight = damp(this.weight, this.weightSide * idleW, 1.2, dt);
    const breath = Math.sin(this.time * TAU * 0.24);

    // --- pelvis
    const yawOsc = -mix(0.07 + 0.02 * s, 0.1, rw) * Math.cos(TAU * ph) * moveW;
    const roll = mix(0.06, 0.025, rw) * Math.sin(TAU * ph) * moveW + this.weight * 0.035;
    const tilt = mix(0.035 + 0.012 * s, 0.11, rw) * moveW + this.lean + op * 0.03;
    const swayT = mix(0.022 - 0.004 * s, 0.008, rw) * Math.sin(TAU * ph) * moveW + this.weight * 0.025;
    this.sway = damp(this.sway, swayT, 14, dt);
    const stepPh = fract(2 * ph);
    const runBob = rw * moveW * (-0.04 * Math.cos(TAU * (stepPh - this.duty)) - 0.03);
    let pelvisY = this.hipsY - 0.012 * moveW - 0.006 * idleW * Math.abs(this.weight) + runBob + breath * 0.0015;
    const qPelvis = qMul(qYaw, qMul(qY(yawOsc), qMul(qX(tilt), qZ(roll - this.bank))));
    // reach: lower the pelvis until both planted feet (and the swing foot in a
    // walk) can be reached with slightly bent knees
    const poses = this.feet.map((f) => this._footPose(f));
    for (let i = 0; i < 2; i++) {
      if (!this.feet[i].planted) continue; // a swinging leg bends; only standing legs set the height
      const hip = qRot(qPelvis, this.hipOff[i]);
      const a = poses[i].ankle;
      const off = qRot(qYaw, [this.sway, 0, 0]);
      const hx = this.pos[0] + off[0] + hip[0];
      const hz = this.pos[2] + off[2] + hip[2];
      const dxz = Math.hypot(a[0] - hx, a[2] - hz);
      const L = this.legLen * 0.992;
      if (dxz < L) pelvisY = Math.min(pelvisY, a[1] - this.pos[1] + Math.sqrt(L * L - dxz * dxz) - hip[1]);
    }
    // critically damped follow (fast, so the reach limit holds; no pops)
    const w = 30;
    const acc = w * w * (pelvisY - this.pelvisY) - 2 * w * this.pelvisYVel;
    this.pelvisYVel += acc * dt;
    this.pelvisY += this.pelvisYVel * dt;
    if (this.pelvisY > pelvisY + 0.004) this.pelvisY = pelvisY + 0.004;
    r.rootOffset = [this.sway, this.pelvisY, 0];
    r.setWorldQuat(b.hips, qPelvis);
    r.updateWorld(b.hips);

    // --- spine: counter-rotate, breathe, lean into a run
    const spineYaw = -yawOsc * 1.45;
    const spineRoll = -(roll - this.bank) * 0.75;
    const spineLean = rw * moveW * 0.08 + op * 0.05;
    const bl = breath * 0.012 * (1 - moveW);
    r.q[b.spine] = qMul(qY(spineYaw * 0.3), qMul(qX(spineLean * 0.3 - tilt * 0.3), qZ(spineRoll * 0.35)));
    r.q[b.spine1] = qMul(qY(spineYaw * 0.35), qMul(qX(spineLean * 0.35 + bl - tilt * 0.2), qZ(spineRoll * 0.35)));
    r.q[b.spine2] = qMul(qY(spineYaw * 0.35), qMul(qX(spineLean * 0.35 - bl * 0.5), qZ(spineRoll * 0.3)));
    r.updateWorld(b.spine);

    // --- head: level, facing forward, looking at the target
    let lYaw = 0;
    let lPitch = 0.04;
    const look = (m) => {
      const hp = r.wp[b.head];
      const d = sub(m, hp);
      lYaw = clamp(wrap(Math.atan2(d[0], d[2]) - yaw), -1.1, 1.1);
      lPitch = clamp(Math.atan2(-d[1], Math.hypot(d[0], d[2])), -0.6, 0.7);
    };
    if (input.machine && input.machine.look) look(input.machine.look);
    else if (input.look) look(input.look);
    this.lookYaw = damp(this.lookYaw, lYaw, 5, dt);
    this.lookPitch = damp(this.lookPitch, lPitch + 0.03 * moveW, 5, dt);
    const qHead = qMul(qMul(qYaw, qY(this.lookYaw)), qX(this.lookPitch));
    const s2 = r.wq[b.spine2];
    r.setWorldQuat(b.neck, qSlerp(s2, qHead, 0.4));
    r.updateWorld(b.neck);
    r.setWorldQuat(b.head, qHead);
    r.updateWorld(b.head);

    // --- legs
    for (let i = 0; i < 2; i++) {
      const L = this.legs[i];
      const P = poses[i];
      const knee = qRot(qMul(qYaw, qY(L.side * 0.08)), [0, 0, 1]);
      const reach = r.twoBoneIK(L.up, L.leg, L.foot, P.ankle, knee, [0, 0, 1]);
      r.setWorldQuat(L.foot, P.q);
      r.updateWorld(L.foot);
      // toes stay flat on the ground while the heel is up
      const toe = this.feet[i].planted && this.feet[i].pitch < 0 ? Math.min(0.95, -this.feet[i].pitch) : Math.max(0, -this.feet[i].pitch) * 0.4;
      this.feet[i].toe = damp(this.feet[i].toe, toe, 25, dt);
      r.q[L.toe] = qX(-this.feet[i].toe);
      r.updateWorld(L.toe);
      const miss = len(sub(r.wp[L.foot], P.ankle));
      if (this.feet[i].planted) this.stats.ikMiss = Math.max(this.stats.ikMiss, miss);
      void reach;
    }

    // --- arms
    for (let i = 0; i < 2; i++) this._arm(i, dt, input, moveW, rw, ph);
  }

  _arm(i, dt, input, moveW, rw, ph) {
    const r = this.rig;
    const A = this.arms[i];
    const side = A.side;
    const thorax = r.wq[this.b.spine2];
    const sh = r.wp[A.arm];
    const s = this.speed;
    // walking/running swing, opposite to the leg on the same side
    const swing = -Math.cos(TAU * (ph + (i === 0 ? 0 : 0.5))) * moveW;
    const ampW = 0.05 + 0.06 * Math.min(s, 2.5);
    const ampR = 0.17;
    const amp = mix(ampW, ampR, rw);
    // hand (wrist) target relative to the shoulder, thorax frame
    const hang = [side * 0.05, -0.505, 0.012];
    const runH = [side * -0.02, -0.3, 0.08];
    const base = [mix(hang[0], runH[0], rw), mix(hang[1], runH[1], rw), mix(hang[2], runH[2], rw)];
    // arms swing further forward than back
    const fwd = swing * amp * (swing > 0 ? 1 : 0.65);
    let local = [base[0] - side * Math.max(0, fwd) * 0.12, base[1] + Math.abs(fwd) * mix(0.12, 0.3, rw) + (fwd > 0 ? fwd * 0.1 : 0), base[2] + fwd];
    // idle: a slight relaxed bend, arms follow the breathing a little
    local[1] += Math.sin(this.time * TAU * 0.24) * 0.003 * (1 - moveW);
    let target = add(sh, qRot(thorax, local));
    let pole = qRot(thorax, [side * 0.35, -0.2, -1]);
    let aimDir = null;
    let palm = qRot(thorax, [-side, -0.15, 0.1]);
    let grip = rw * 0.5;
    // at the machine: right hand on the joystick ball, left hand by the button
    const m = input.machine;
    if (m && this.operate > 0) {
      const fwdM = qRot(qY(this.yaw), [0, 0, 1]);
      let tgt;
      let aimM;
      if (i === 1) {
        const ball = this.coinT > 0 && m.coin ? m.coin : m.stick;
        tgt = add(add(ball, [0, 0.045, 0]), scale(fwdM, -0.055));
        aimM = norm(add(fwdM, [0, -0.55, 0]));
      } else {
        const down = m.pressing ? 0.012 : 0;
        tgt = add(add(m.button, [0, 0.05 - down, 0]), scale(fwdM, -0.07));
        aimM = norm(add(fwdM, [0, -0.7, 0]));
      }
      const k = this.operate;
      target = [mix(target[0], tgt[0], k), mix(target[1], tgt[1], k), mix(target[2], tgt[2], k)];
      pole = norm(add(scale(pole, 1 - k), scale(qRot(qY(this.yaw), [side * 0.8, -0.4, -0.5]), k)));
      aimDir = aimM;
      palm = norm(add(scale(palm, 1 - k), scale([0, -1, 0.15], k)));
      grip = mix(grip, i === 1 ? 0.75 : 0.25, k);
    }
    r.twoBoneIK(A.arm, A.fore, A.hand, target, pole, [0, 0, -1]);
    // hand orientation: fingers continue the forearm (relaxed), palm toward the thigh
    const fore = norm(sub(r.wp[A.hand], r.wp[A.fore]));
    const aim = aimDir ? norm(add(scale(fore, 1 - this.operate), scale(aimDir, this.operate))) : norm(add(fore, scale(palm, 0.15)));
    const hb = this.handBind[i];
    r.aim(A.hand, A.mid, aim, palm, hb.palm);
    // finger curl
    for (let f = 0; f < 4; f++) {
      for (let k = 0; k < 3; k++) {
        const bi = A.fingers[f][k];
        const ax = this.fingerAxis[i][f][k];
        r.q[bi] = qAxis(ax, grip * (k === 0 ? 0.55 : k === 1 ? 0.7 : 0.45));
      }
    }
    r.updateWorld(A.hand);
  }

  /** For tests / HUD. */
  footContacts() {
    return this.feet.map((f) => f.planted);
  }
}
