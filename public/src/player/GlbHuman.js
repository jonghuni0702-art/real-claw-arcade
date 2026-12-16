import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * Optional rigged GLB player model (0.8), e.g. a Mixamo character exported
 * with Idle / Walk / Run animations (motion capture). The clips are blended
 * by speed and their playback rate follows the walking speed (stride
 * matching, to keep the feet from sliding); the model turns with a limited
 * rate and, at a machine, reaches for the joystick with a world-space
 * two-bone IK on top of the idle clip.
 *
 * Not available in this environment for testing (no GLB can be downloaded
 * here); the procedural character is the default.
 */
const RX = {
  idle: /idle|stand|breath/i,
  walk: /walk/i,
  run: /run|jog/i,
};
// natural speed of typical Mixamo in-place clips at playback rate 1 (m/s, 1.8 m tall)
const CLIP_SPEED = { walk: 1.45, run: 3.9 };

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

export class GlbHuman {
  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'GlbHuman';
    this.mixer = null;
    this.actions = {};
    this.yaw = 0;
    this.speed = 0;
    this.status = '';
  }

  async load(source, height = 1.74) {
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      if (source instanceof ArrayBuffer) loader.parse(source, '', resolve, reject);
      else loader.load(source, resolve, undefined, reject);
    });
    const model = gltf.scene;
    let skinned = 0;
    model.traverse((o) => {
      if (o.isSkinnedMesh) {
        skinned++;
        o.frustumCulled = false;
      }
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = true;
      }
    });
    if (!skinned) throw new Error('뼈대(스킨)가 있는 모델이 아닙니다');
    // bones by Mixamo-like names
    const find = (re) => {
      let hit = null;
      model.traverse((o) => {
        if (!hit && o.isBone && re.test(o.name)) hit = o;
      });
      return hit;
    };
    this.bones = {
      hips: find(/hips$/i),
      head: find(/(^|[^a-z])head$/i),
      rArm: find(/right_?arm$/i) || find(/rightarm/i),
      rFore: find(/right_?fore_?arm$/i) || find(/rightforearm/i),
      rHand: find(/right_?hand$/i),
      lArm: find(/left_?arm$/i) || find(/leftarm/i),
      lFore: find(/left_?fore_?arm$/i) || find(/leftforearm/i),
      lHand: find(/left_?hand$/i),
      lUpLeg: find(/left_?up_?leg$/i),
      rUpLeg: find(/right_?up_?leg$/i),
    };
    // height and facing from the rest pose
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const h = Math.max(0.01, box.max.y - box.min.y);
    const s = height / h;
    const holder = new THREE.Group();
    holder.add(model);
    model.scale.multiplyScalar(s);
    model.position.y -= box.min.y * s;
    // forward = up x (right hip - left hip); turn the model so it faces +z
    if (this.bones.lUpLeg && this.bones.rUpLeg) {
      const l = this.bones.lUpLeg.getWorldPosition(new THREE.Vector3());
      const r = this.bones.rUpLeg.getWorldPosition(new THREE.Vector3());
      const fwd = new THREE.Vector3(0, 1, 0).cross(r.sub(l));
      model.rotation.y = -Math.atan2(fwd.x, fwd.z);
    }
    this.holder = holder;
    this.root.add(holder);
    // clips
    this.mixer = new THREE.AnimationMixer(model);
    const clips = gltf.animations || [];
    for (const key of Object.keys(RX)) {
      const clip = clips.find((c) => RX[key].test(c.name) && !(key === 'walk' && /run/i.test(c.name)));
      if (clip) {
        const a = this.mixer.clipAction(clip);
        a.play();
        a.setEffectiveWeight(key === 'idle' ? 1 : 0);
        this.actions[key] = a;
      }
    }
    const have = Object.keys(this.actions);
    if (!this.actions.idle && !this.actions.walk) throw new Error('Idle/Walk 애니메이션이 없습니다 (Mixamo에서 애니메이션을 포함해 내보내 주세요)');
    this.status = `GLB 캐릭터 · 애니메이션 ${have.join('/')} · 높이 ${height.toFixed(2)} m`;
    return this;
  }

  reset(feet, yaw) {
    this.root.position.set(feet.x, feet.y, feet.z);
    this.yaw = yaw;
    this.root.rotation.y = yaw;
  }

  update(dt, input) {
    if (!this.mixer) return;
    const [vx, vz] = input.vel;
    const speed = Math.hypot(vx, vz);
    this.speed += (speed - this.speed) * Math.min(1, dt * 10);
    this.root.position.set(input.pos[0], input.pos[1], input.pos[2]);
    const want = input.machine ? input.machine.face : input.face;
    if (want !== null && want !== undefined) {
      const d = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
      const rate = this.speed > 2.6 ? 7.5 : 6;
      this.yaw += Math.max(-rate * dt, Math.min(rate * dt, d));
    }
    this.root.rotation.y = this.yaw;
    // blend by speed, playback rate matched to the ground speed
    const s = this.speed;
    const wWalk = this.actions.walk ? Math.min(1, s / 0.6) * (this.actions.run ? 1 - smooth(2.5, 3.4, s) : 1) : 0;
    const wRun = this.actions.run ? smooth(2.5, 3.4, s) : 0;
    const wIdle = Math.max(0, 1 - wWalk - wRun);
    this.actions.idle?.setEffectiveWeight(wIdle);
    this.actions.walk?.setEffectiveWeight(wWalk);
    this.actions.run?.setEffectiveWeight(wRun);
    if (this.actions.walk) this.actions.walk.setEffectiveTimeScale(Math.max(0.5, s / CLIP_SPEED.walk));
    if (this.actions.run) this.actions.run.setEffectiveTimeScale(Math.max(0.6, s / CLIP_SPEED.run));
    this.mixer.update(dt);
    // at a machine: right hand on the joystick (on top of the idle clip)
    const m = input.machine;
    const B = this.bones;
    if (m && B.rArm && B.rFore && B.rHand) {
      this.root.updateMatrixWorld(true);
      _v.set(m.stick[0], m.stick[1] + 0.05, m.stick[2]);
      ik(B.rArm, B.rFore, B.rHand, _v);
      if (B.lArm && B.lFore && B.lHand) {
        _v.set(m.button[0], m.button[1] + 0.06 - (m.pressing ? 0.012 : 0), m.button[2]);
        ik(B.lArm, B.lFore, B.lHand, _v);
      }
    }
    if (B.head && (m?.look || input.look)) {
      const t = m?.look || input.look;
      B.head.updateWorldMatrix(true, false);
      B.head.getWorldPosition(_v2);
      _v.set(t[0], t[1], t[2]).sub(_v2).normalize();
      // small extra turn toward the target (the clip keeps most of the motion)
      const fwd = _v2.set(0, 0, 1).applyQuaternion(B.head.getWorldQuaternion(_q));
      _q2.setFromUnitVectors(fwd, _v);
      _q2.slerp(_q.identity(), 0.6);
      applyWorldDelta(B.head, _q2);
    }
  }

  dispose() {
    this.mixer?.stopAllAction();
    this.root.traverse((o) => {
      if (o.isMesh) o.geometry.dispose();
    });
  }
}

function smooth(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Rotate a bone by a world-space delta rotation. */
function applyWorldDelta(bone, dq) {
  const parentQ = bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  const worldQ = bone.getWorldQuaternion(new THREE.Quaternion());
  const newWorld = dq.clone().multiply(worldQ);
  bone.quaternion.copy(parentQ.invert().multiply(newWorld));
  bone.updateMatrixWorld(true);
}

/** Two-bone IK by world-space delta rotations (works with any rest orientation). */
function ik(a, b, c, target) {
  const A = a.getWorldPosition(new THREE.Vector3());
  const Bp = b.getWorldPosition(new THREE.Vector3());
  const C = c.getWorldPosition(new THREE.Vector3());
  const la = A.distanceTo(Bp);
  const lb = Bp.distanceTo(C);
  const dist = Math.min(la + lb - 1e-3, Math.max(Math.abs(la - lb) + 1e-3, A.distanceTo(target)));
  const u = target.clone().sub(A).normalize();
  // keep the current bending plane: the elbow moves within it
  const v = Bp.clone().sub(A);
  v.addScaledVector(u, -v.dot(u));
  if (v.lengthSq() < 1e-10) v.set(0, -1, 0).addScaledVector(u, u.y);
  v.normalize();
  const cosA = Math.max(-1, Math.min(1, (la * la + dist * dist - lb * lb) / (2 * la * dist)));
  const alpha = Math.acos(cosA);
  const Bt = A.clone().addScaledVector(u, la * Math.cos(alpha)).addScaledVector(v, la * Math.sin(alpha));
  applyWorldDelta(a, new THREE.Quaternion().setFromUnitVectors(Bp.clone().sub(A).normalize(), Bt.clone().sub(A).normalize()));
  const B2 = b.getWorldPosition(new THREE.Vector3());
  const C2 = c.getWorldPosition(new THREE.Vector3());
  applyWorldDelta(b, new THREE.Quaternion().setFromUnitVectors(C2.sub(B2).normalize(), target.clone().sub(B2).normalize()));
}
