import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { applyWorldDelta, setWorldQuaternion, twoBoneIK } from './ikThree.js';

/**
 * The player character (0.9): a photo-textured human from the Microsoft
 * Rocketbox Avatar Library (Male_Adult_17, MIT License) with its own
 * motion-capture clips (idle, walk, fast walk, jog, run), converted to GLB.
 *
 * Locomotion:
 *  - the clips are blended by speed and kept in step: one shared gait phase,
 *    every clip aligned on its left heel strike, the phase advanced by
 *    speed / blended stride length. At each clip's own speed the feet move
 *    over the ground exactly as fast as the body (no sliding); in between,
 *    the blend matches the speed.
 *  - foot locking: a foot the animation puts down is pinned to the ground
 *    where it landed and the leg is solved with two-bone IK until the clip
 *    lifts it again (starts, stops, turns, speed changes).
 *  - turning: limited yaw rate, the upper body leads the turn, the body
 *    banks into curves and leans with acceleration; turning on the spot
 *    shuffles the feet.
 *  - at a machine: idle clip + right hand on the joystick, left hand on the
 *    button (IK), the head follows the claw.
 */
const BONES = {
  root: 'Bip01', pelvis: 'Bip01_Pelvis', spine: 'Bip01_Spine', spine1: 'Bip01_Spine1', spine2: 'Bip01_Spine2', neck: 'Bip01_Neck', head: 'Bip01_Head',
  lThigh: 'Bip01_L_Thigh', lCalf: 'Bip01_L_Calf', lFoot: 'Bip01_L_Foot', lToe: 'Bip01_L_Toe0',
  rThigh: 'Bip01_R_Thigh', rCalf: 'Bip01_R_Calf', rFoot: 'Bip01_R_Foot', rToe: 'Bip01_R_Toe0',
  lArm: 'Bip01_L_UpperArm', lFore: 'Bip01_L_Forearm', lHand: 'Bip01_L_Hand', lMid: 'Bip01_L_Finger2',
  rArm: 'Bip01_R_UpperArm', rFore: 'Bip01_R_Forearm', rHand: 'Bip01_R_Hand', rMid: 'Bip01_R_Finger2',
};
const LOCO = ['walk', 'walkFast', 'jog', 'run'];
const UP = new THREE.Vector3(0, 1, 0);
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const fract = (x) => x - Math.floor(x);
const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _v4 = new THREE.Vector3();

export class MocapHuman {
  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'MocapHuman';
    this.status = '';
    this.ready = false;
    this.stats = { maxLockedSlip: 0, locks: 0 };
  }

  /** url: GLB, meta: player.json contents, texBase: folder URL, texSize: 1024 | 512 */
  async load({ url, meta, texBase, texSize = 1024, anisotropy = 4 }) {
    const gltf = /\.json$/i.test(url) ? await loadGltfJson(url) : await new GLTFLoader().loadAsync(url);
    const model = gltf.scene;
    this.model = model;
    this.meta = meta;
    // glTF splits a mesh per material: collect every skinned part
    const meshes = [];
    model.traverse((o) => {
      if (o.isSkinnedMesh) meshes.push(o);
    });
    if (!meshes.length) throw new Error('skinned mesh missing');
    this.meshes = meshes;
    for (const mesh of meshes) {
      mesh.frustumCulled = false; // bones carry the motion; the bind-pose bounds would be stale
      mesh.castShadow = false;
      mesh.receiveShadow = true;
    }
    // real-world size: the converted file may still be in centimetres
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const h = box.max.y - box.min.y;
    if (h > 0) model.scale.multiplyScalar((meta.height || 1.8) / h);
    model.updateMatrixWorld(true);
    // textures: chosen per device (texture memory), loaded in parallel
    const tl = new THREE.TextureLoader();
    const tex = (part, kind) =>
      tl.loadAsync(`${texBase}${meta.textures.base}${part}_${kind}_${texSize}.jpg`).then((t) => {
        if (kind === 'color') t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = anisotropy;
        return t;
      });
    const byPart = {};
    for (const part of meta.textures.parts) {
      const [map, normalMap, roughnessMap] = await Promise.all([tex(part, 'color'), tex(part, 'normal'), tex(part, 'rough')]);
      const mat = new THREE.MeshStandardMaterial({ name: part, map, normalMap, roughnessMap, roughness: 1, metalness: 0 });
      if (part === 'head') mat.normalScale.set(0.8, 0.8);
      byPart[part] = mat;
    }
    const pick = (m) => byPart[/head/i.test(m.name) ? 'head' : 'body'];
    for (const mesh of meshes) {
      const old = [].concat(mesh.material);
      mesh.material = Array.isArray(mesh.material) ? old.map(pick) : pick(mesh.material);
      for (const m of old) m.dispose?.();
    }
    this.materials = Object.values(byPart);
    this.textures = this.materials.flatMap((m) => [m.map, m.normalMap, m.roughnessMap]);
    // bones
    this.b = {};
    for (const [k, n] of Object.entries(BONES)) {
      this.b[k] = model.getObjectByName(n);
      if (!this.b[k]) throw new Error('bone missing: ' + n);
    }
    this.root.add(model);
    // the model faces +z (its clips walk along +z): nothing to rotate
    model.updateMatrixWorld(true);
    this.restAnkle = this.b.lFoot.getWorldPosition(_v).y;
    // clips
    this.mixer = new THREE.AnimationMixer(model);
    this.actions = {};
    this.clip = {};
    for (const clip of gltf.animations) {
      const info = meta.clips[clip.name];
      if (!info) continue;
      const a = this.mixer.clipAction(clip);
      a.play();
      a.setEffectiveWeight(clip.name === 'idle' ? 1 : 0);
      if (clip.name !== 'idle') a.timeScale = 0; // locomotion clips: time set from the gait phase
      this.actions[clip.name] = a;
      this.clip[clip.name] = { ...info, duration: clip.duration, stride: info.speed * clip.duration };
    }
    for (const k of ['idle', ...LOCO]) if (!this.actions[k]) throw new Error('clip missing: ' + k);
    this.loco = LOCO.map((k) => ({ key: k, ...this.clip[k] })).sort((a, b) => a.speed - b.speed);
    this._groundClips();
    this.tris = meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0);
    this.bones = meshes[0].skeleton.bones.length;
    this.status = `Rocketbox 사람 모델 (MIT) · 삼각형 ${(this.tris / 1000).toFixed(1)}k · 뼈 ${this.bones} · 텍스처 ${texSize}px · 모션캡처 ${Object.keys(this.actions).length}종`;
    this.feet = [
      { thigh: this.b.lThigh, calf: this.b.lCalf, foot: this.b.lFoot, lock: new THREE.Vector3(), w: 0, locked: false, prev: new THREE.Vector3(), anim: new THREE.Vector3(), q: new THREE.Quaternion(), has: false },
      { thigh: this.b.rThigh, calf: this.b.rCalf, foot: this.b.rFoot, lock: new THREE.Vector3(), w: 0, locked: false, prev: new THREE.Vector3(), anim: new THREE.Vector3(), q: new THREE.Quaternion(), has: false },
    ];
    this.reset(new THREE.Vector3(), 0);
    this.ready = true;
    return this;
  }

  /**
   * Each clip's root height came from a slightly different performer: sample
   * its lowest ankle over the cycle and remember how far it floats above the
   * idle stance, so the blend can put the soles back on the floor.
   */
  _groundClips() {
    const lowest = (key) => {
      for (const a of Object.values(this.actions)) a.setEffectiveWeight(0);
      const a = this.actions[key];
      a.setEffectiveWeight(1);
      let low = Infinity;
      const n = key === 'idle' ? 1 : 40;
      for (let i = 0; i < n; i++) {
        a.time = (i / n) * this.clip[key].duration;
        this.mixer.update(0);
        this.model.updateMatrixWorld(true);
        low = Math.min(low, this.b.lFoot.getWorldPosition(_v).y, this.b.rFoot.getWorldPosition(_v).y,
          this.b.lToe.getWorldPosition(_v).y + this.toeLift, this.b.rToe.getWorldPosition(_v).y + this.toeLift);
      }
      return low;
    };
    // a toe bone sits lower in the shoe than the ankle: compare both against the flat idle stance
    this.toeLift = 0;
    for (const a of Object.values(this.actions)) a.setEffectiveWeight(0);
    this.actions.idle.setEffectiveWeight(1); this.actions.idle.time = 0; this.mixer.update(0); this.model.updateMatrixWorld(true);
    this.toeLift = this.b.lFoot.getWorldPosition(_v).y - this.b.lToe.getWorldPosition(_v).y;
    const ref = lowest('idle');
    for (const L of this.loco) L.ground = lowest(L.key) - ref;
    this.groundRef = ref;
    for (const a of Object.values(this.actions)) a.setEffectiveWeight(0);
    this.actions.idle.setEffectiveWeight(1);
    this.actions.idle.time = 0;
  }

  reset(feet, yaw) {
    this.pos = new THREE.Vector3(feet.x, feet.y, feet.z);
    this.vel = new THREE.Vector2();
    this.velF = new THREE.Vector2();
    this.acc = new THREE.Vector2();
    this.speed = 0;
    this.yaw = yaw;
    this.yawRate = 0;
    this.yawErr = 0;
    this.phase = 0;
    this.locoW = 0;
    this.op = 0;
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.lean = 0;
    this.bank = 0;
    this.approach = false;
    if (this.feet) for (const f of this.feet) {
      f.locked = false;
      f.w = 0;
      f.has = false;
    }
    this.root.position.copy(this.pos);
    this.root.rotation.set(0, yaw, 0);
  }

  /** input: { pos: [x,y,z], vel: [vx, vz], face: yaw|null, machine, look: [x,y,z]|null } */
  update(dt, input) {
    if (!this.ready || dt <= 0) return;
    dt = Math.min(dt, 1 / 20);
    const fin = (v) => Array.isArray(v) && v.length === 3 && Number.isFinite(v[0] + v[1] + v[2]);
    if (!fin(input.pos)) return;
    const m = input.machine && fin(input.machine.stick) && fin(input.machine.button) ? input.machine : null;

    // 2.4: sitting on a bench: placed at once, facing the bench's way
    const sit = input.sit || null;
    if (sit && !this.sitting) {
      this.reset(_v.set(input.pos[0], input.pos[1], input.pos[2]), input.face ?? this.yaw);
      this.sitW = 0;
    }
    this.sitting = !!sit;
    // --- position (a teleport to a play spot becomes a short walk)
    const tx = input.pos[0], ty = input.pos[1], tz = input.pos[2];
    const jump = Math.hypot(tx - this.pos.x, tz - this.pos.z);
    const inSpeed = Math.hypot(input.vel[0], input.vel[1]);
    let vx, vz;
    if (jump > 4) {
      this.reset(_v.set(tx, ty, tz), input.face ?? this.yaw);
      return;
    }
    if (jump > inSpeed * dt * 2 + 0.25 || this.approach) {
      const maxV = Math.max(1.35, inSpeed * 1.2);
      const step = Math.min(jump, maxV * dt);
      this.approach = jump > 0.02;
      const k = jump > 1e-6 ? step / jump : 0;
      vx = this.approach ? ((tx - this.pos.x) * k) / dt : 0;
      vz = this.approach ? ((tz - this.pos.z) * k) / dt : 0;
      this.pos.set(this.pos.x + (tx - this.pos.x) * k, ty, this.pos.z + (tz - this.pos.z) * k);
    } else {
      this.pos.set(tx, ty, tz);
      vx = input.vel[0];
      vz = input.vel[1];
    }
    const pvx = this.velF.x, pvz = this.velF.y;
    this.velF.x = damp(this.velF.x, vx, 12, dt);
    this.velF.y = damp(this.velF.y, vz, 12, dt);
    this.acc.x = damp(this.acc.x, (this.velF.x - pvx) / dt, 8, dt);
    this.acc.y = damp(this.acc.y, (this.velF.y - pvz) / dt, 8, dt);
    const speed = Math.hypot(this.velF.x, this.velF.y);
    this.speed = speed;

    // --- facing: limited turn rate
    const want = this.approach && speed > 0.2 ? Math.atan2(this.velF.x, this.velF.y) : m ? m.face : input.face;
    const prevYaw = this.yaw;
    if (want !== null && want !== undefined) {
      const d = wrap(want - this.yaw);
      const rate = speed < 0.25 ? 3.2 : speed > 2.6 ? 8 : 6.5;
      this.yaw += Math.max(-rate * dt, Math.min(rate * dt, d * Math.min(1, 0.4 + Math.abs(d) * 2)));
      this.yawErr = damp(this.yawErr, wrap(want - this.yaw), 10, dt);
    } else this.yawErr = damp(this.yawErr, 0, 6, dt);
    this.yawRate = damp(this.yawRate, wrap(this.yaw - prevYaw) / dt, 10, dt);
    this.op = damp(this.op, m && !this.approach ? 1 : 0, 5, dt);

    // --- gait blend: idle <-> locomotion clips by speed, all in one phase
    const L = this.loco;
    const turning = speed < 0.25 && Math.abs(this.yawRate) > 0.6 ? Math.min(1, Math.abs(this.yawRate) / 2.5) : 0;
    const wLocoT = Math.max(smooth(0.06, 0.55, speed), turning * 0.55);
    this.locoW = damp(this.locoW, wLocoT, 9, dt);
    const w = new Array(L.length).fill(0);
    if (speed <= L[0].speed) w[0] = 1;
    else if (speed >= L[L.length - 1].speed) w[L.length - 1] = 1;
    else {
      for (let i = 0; i < L.length - 1; i++) {
        if (speed >= L[i].speed && speed < L[i + 1].speed) {
          const t = (speed - L[i].speed) / (L[i + 1].speed - L[i].speed);
          w[i] = 1 - t;
          w[i + 1] = t;
        }
      }
    }
    let stride = 0;
    for (let i = 0; i < L.length; i++) stride += w[i] * L[i].stride;
    // the feet keep a walking rhythm while starting, stopping or turning on the spot
    const phaseSpeed = Math.max(speed, (turning > 0 ? 0.55 : 0.45) * L[0].speed * Math.min(1, this.locoW * 3));
    // (naive = clips at their own rate, no locking: only for the before/after check in tools/browser)
    if (this.naive) this.phase = fract(this.phase + dt / L[w.indexOf(Math.max(...w))].duration);
    else this.phase = fract(this.phase + (dt * phaseSpeed) / Math.max(0.3, stride));
    for (let i = 0; i < L.length; i++) {
      const a = this.actions[L[i].key];
      a.time = fract(this.phase + L[i].phase) * L[i].duration;
      a.setEffectiveWeight(w[i] * this.locoW);
    }
    this.actions.idle.setEffectiveWeight(1 - this.locoW);
    this.mixer.update(dt);
    let sink = 0;
    for (let i = 0; i < L.length; i++) sink += w[i] * (L[i].ground || 0);
    this.model.position.y = -sink * this.locoW / this.root.scale.y;

    // --- place the model
    this.root.position.copy(this.pos);
    this.root.rotation.set(0, this.yaw, 0);
    this.root.updateMatrixWorld(true);
    _fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    _right.set(_fwd.z, 0, -_fwd.x); // character's right (x-z plane)

    // --- body: lean with acceleration, bank into turns, upper body leads the turn
    const aFwd = this.acc.x * _fwd.x + this.acc.y * _fwd.z;
    this.lean = damp(this.lean, Math.max(-0.06, Math.min(0.09, aFwd * 0.018)) + this.op * 0.06, 6, dt);
    this.bank = damp(this.bank, Math.max(-0.1, Math.min(0.1, speed * this.yawRate * 0.035)), 6, dt);
    const B = this.b;
    if (Math.abs(this.lean) > 1e-4 || Math.abs(this.bank) > 1e-4) {
      // pitch about the character's right axis, roll about its forward axis
      _q.setFromAxisAngle(_right, -this.lean);
      _q2.setFromAxisAngle(_fwd, this.bank);
      applyWorldDelta(B.spine, _q.multiply(_q2));
    }
    const lead = Math.max(-0.4, Math.min(0.4, this.yawErr));
    if (Math.abs(lead) > 1e-3) {
      applyWorldDelta(B.spine1, _q.setFromAxisAngle(UP, lead * 0.25));
      applyWorldDelta(B.spine2, _q.setFromAxisAngle(UP, lead * 0.2));
    }

    // --- head: look at the claw / where the camera looks (limited, smooth)
    let ly = lead * 0.4;
    let lp = 0;
    const look = m?.look ?? input.look;
    if (look && fin(look)) {
      B.head.getWorldPosition(_v);
      _v2.set(look[0] - _v.x, look[1] - _v.y, look[2] - _v.z);
      const h = Math.hypot(_v2.x, _v2.z);
      ly = wrap(Math.atan2(_v2.x, _v2.z) - this.yaw);
      lp = Math.atan2(-_v2.y, h);
      ly = Math.max(-1.0, Math.min(1.0, ly));
      lp = Math.max(-0.45, Math.min(0.55, lp));
    }
    this.lookYaw = damp(this.lookYaw, ly, 5, dt);
    this.lookPitch = damp(this.lookPitch, lp, 5, dt);
    if (Math.abs(this.lookYaw) > 1e-3 || Math.abs(this.lookPitch) > 1e-3) {
      _right.set(Math.cos(this.yaw + this.lookYaw), 0, -Math.sin(this.yaw + this.lookYaw));
      _q.setFromAxisAngle(UP, this.lookYaw * 0.3).multiply(_q2.setFromAxisAngle(_right, this.lookPitch * 0.3));
      applyWorldDelta(B.neck, _q);
      _q.setFromAxisAngle(UP, this.lookYaw * 0.7).multiply(_q2.setFromAxisAngle(_right, this.lookPitch * 0.7));
      applyWorldDelta(B.head, _q);
      _right.set(_fwd.z, 0, -_fwd.x);
    }

    // --- at the machine: hands on the controls
    if (this.op > 0.01 && m) {
      const opw = this.op;
      _v.set(m.stick[0], m.stick[1] + 0.045, m.stick[2]).addScaledVector(_fwd, -0.06);
      twoBoneIK(B.rArm, B.rFore, B.rHand, _v, opw, _v2.copy(_right).multiplyScalar(0.8).addScaledVector(_fwd, -0.5).add(_v3.set(0, -0.4, 0)));
      this._aimHand(B.rHand, B.rMid, opw, 0.55);
      _v.set(m.button[0], m.button[1] + 0.05 - (m.pressing ? 0.012 : 0), m.button[2]).addScaledVector(_fwd, -0.075);
      twoBoneIK(B.lArm, B.lFore, B.lHand, _v, opw, _v2.copy(_right).multiplyScalar(-0.8).addScaledVector(_fwd, -0.5).add(_v3.set(0, -0.4, 0)));
      this._aimHand(B.lHand, B.lMid, opw, 0.7);
    }

    // --- 2.4: seated pose (hips on the seat, knees bent, feet on the ground, hands on the thighs)
    this.sitW = damp(this.sitW || 0, sit ? 1 : 0, 7, dt);
    if (sit && this.sitW > 0.01) {
      this._sit(sit, this.sitW, ty);
      return;
    }
    this.model.position.z = 0;
    // --- foot locking: a planted foot stays where it landed
    if (!this.naive) this._feet(dt, ty);
    else if (this.trace) this._feet(dt, ty, true);
  }

  /** Turn a hand so its fingers point forward and down (grip from above). */
  _aimHand(hand, mid, weight, down) {
    hand.getWorldPosition(_v);
    mid.getWorldPosition(_v2);
    _v2.sub(_v).normalize();
    _v3.set(_fwd.x * (1 - down), -down, _fwd.z * (1 - down)).normalize();
    _q.setFromUnitVectors(_v2, _v3);
    _q2.identity().slerp(_q, weight);
    applyWorldDelta(hand, _q2);
  }

  _feet(dt, groundY, traceOnly = false) {
    const contactH = this.groundRef + 0.015; // ankle height of a flat foot (+ a little)
    const lockable = 1 - smooth(1.9, 2.4, this.speed); // running: the synced clip alone (locks would pull the legs)
    for (const f of this.feet) {
      f.foot.getWorldPosition(f.anim);
      f.foot.getWorldQuaternion(f.q);
      const vel = f.has ? Math.hypot(f.anim.x - f.prev.x, f.anim.z - f.prev.z) / dt : 0;
      f.prev.copy(f.anim);
      f.has = true;
      const low = f.anim.y - groundY < contactH;
      if (!f.locked) {
        if (low && lockable > 0.5 && vel < 0.4 + this.speed * 0.1) {
          f.locked = true;
          f.lock.set(f.anim.x, groundY, f.anim.z);
          this.stats.locks++;
        }
      } else {
        const drift = Math.hypot(f.anim.x - f.lock.x, f.anim.z - f.lock.z);
        if (!low || drift > 0.16 || lockable < 0.5) {
          f.locked = false;
          // the foot catches up with the animation: if it is still on the floor (turning on the spot,
          // stopping) make that a small step instead of a slide
          f.lift = low ? Math.min(0.08, 0.02 + drift * 0.35) : 0;
        }
      }
      f.w = damp(f.w, f.locked ? 1 : 0, f.locked ? 30 : 14, dt);
      if (f.w < 0.01 || traceOnly) continue;
      // IK blends by w, so a target raised by 4·lift·(1−w) gives a 4·lift·w(1−w) arc while the foot travels
      _v.set(f.lock.x, f.anim.y + (f.locked ? 0 : 4 * (f.lift || 0) * (1 - f.w)), f.lock.z);
      twoBoneIK(f.thigh, f.calf, f.foot, _v, f.w * lockable);
      setWorldQuaternion(f.foot, f.q); // keep the animated foot angle
      if (f.locked && f.w > 0.95) {
        f.foot.getWorldPosition(_v2);
        this.stats.maxLockedSlip = Math.max(this.stats.maxLockedSlip, Math.hypot(_v2.x - f.lock.x, _v2.z - f.lock.z));
      }
    }
    // optional per-frame trace for automated checks (tools/browser): foot positions before/after locking
    if (this.trace) {
      const rec = { t: performance.now(), speed: this.speed, ground: groundY };
      this.feet.forEach((f, i) => {
        f.foot.getWorldPosition(_v2);
        rec['a' + i] = [f.anim.x, f.anim.y, f.anim.z];
        rec['f' + i] = [_v2.x, _v2.y, _v2.z];
        rec['l' + i] = f.locked && f.w > 0.95;
      });
      this.trace.push(rec);
      if (this.trace.length > 4000) this.trace.shift();
    }
  }

  /** 2.4: procedural seated pose on top of the idle clip (w = blend 0..1). */
  _sit(sit, w, groundY) {
    const B = this.b;
    const sc = this.root.scale.y;
    // hips onto the seat, a little behind its centre (thighs then reach the front edge)
    B.lThigh.getWorldPosition(_v);
    B.rThigh.getWorldPosition(_v2);
    const hipY = (_v.y + _v2.y) / 2;
    this.model.position.y -= ((hipY - (sit.seatY + 0.09)) * w) / sc;
    this.model.position.z = (-0.1 * w) / sc;
    this.root.updateMatrixWorld(true);
    // lean back a touch against the backrest
    _q.setFromAxisAngle(_right, 0.1 * w);
    applyWorldDelta(B.spine, _q);
    // legs: feet on the ground in front of the seat, knees forward
    const pole = _v3.copy(_fwd).addScaledVector(UP, 0.35);
    for (const [thigh, calf, foot] of [[B.lThigh, B.lCalf, B.lFoot], [B.rThigh, B.rCalf, B.rFoot]]) {
      thigh.getWorldPosition(_v);
      const s = Math.sign(_v4.subVectors(_v, this.root.position).dot(_right)) || 1;
      _v2.copy(this.root.position).addScaledVector(_fwd, 0.44).addScaledVector(_right, s * 0.14);
      _v2.y = groundY + 0.085;
      twoBoneIK(thigh, calf, foot, _v2, w, pole);
    }
    // hands resting on the thighs
    for (const [arm, fore, hand, hip] of [[B.lArm, B.lFore, B.lHand, B.lThigh], [B.rArm, B.rFore, B.rHand, B.rThigh]]) {
      hip.getWorldPosition(_v);
      const s = Math.sign(_v4.subVectors(_v, this.root.position).dot(_right)) || 1;
      _v.addScaledVector(_fwd, 0.22).addScaledVector(_right, s * 0.03);
      _v.y += 0.1;
      twoBoneIK(arm, fore, hand, _v, w * 0.9, _v2.copy(_right).multiplyScalar(s * 0.7).addScaledVector(_fwd, -0.4).add(_v4.set(0, -0.3, 0)));
    }
  }

  dispose() {
    this.mixer?.stopAllAction();
    for (const m of this.meshes || []) m.geometry.dispose();
    for (const t of this.textures || []) t?.dispose();
    for (const m of this.materials || []) m.dispose();
  }
}

/**
 * glTF 2.0 as JSON with its buffer embedded as base64 (player.gltf.json: the
 * artifact host serves .json but not .glb). The buffer is decoded here and the
 * pair handed to GLTFLoader as an in-memory GLB, so nothing fetches a data: URI.
 */
async function loadGltfJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const doc = await res.json();
  const uri = doc.buffers?.[0]?.uri || '';
  const comma = uri.indexOf(',');
  if (!uri.startsWith('data:') || comma < 0) throw new Error(`${url}: buffer 0 is not embedded`);
  const b64 = atob(uri.slice(comma + 1));
  const bin = new Uint8Array(b64.length);
  for (let i = 0; i < b64.length; i++) bin[i] = b64.charCodeAt(i);
  delete doc.buffers[0].uri;
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const pad4 = (n) => (n + 3) & ~3;
  const jl = pad4(json.length), bl = pad4(bin.length);
  const glb = new Uint8Array(12 + 8 + jl + 8 + bl);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, glb.length, true);
  dv.setUint32(12, jl, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  glb.set(json, 20);
  glb.fill(0x20, 20 + json.length, 20 + jl);
  dv.setUint32(20 + jl, bl, true);
  dv.setUint32(24 + jl, 0x004e4942, true); // 'BIN\0'
  glb.set(bin, 28 + jl);
  return new GLTFLoader().parseAsync(glb.buffer, '');
}
