import * as THREE from 'three';
import { buildHand } from '../player/hands/handModel.js';
import { knitNormalMap } from '../graphics/Textures.js';

/**
 * 1.3: the player's two hands in first person at the slime desk.
 *
 * The hand mesh (player/hands/handModel.js) is built once, off the main thread when the
 * browser allows (Web Worker), the first time the player sits down at a slime desk — never
 * during loading. Each hand is a SkinnedMesh with 16 bones (wrist, 3 per finger and thumb);
 * the left hand is the mirrored mesh.
 *
 * Every frame SlimeZone hands in "contacts" — where a finger or palm touches the slime and
 * with which grip: point (poke), press (two fingers), pinch (holding / pulling / the bubble's
 * edge), palm (rub, spread, pressing the bubble), relax (resting / hovering). The hands are
 * placed so that the contact part of the hand lands exactly on that point (on the slime's
 * surface, which the caller reads from the simulation, so a finger never sinks through the
 * slime or touches air), oriented along the forearm from below the camera, and the fingers
 * blend to the grip's joint angles.
 */

// joint angles (rad): fingers [MCP flex, PIP flex, DIP flex, spread], thumb [CMC, MCP, IP, spread]
const F = (m, p, d, s = 0) => [m, p, d, s];
export const POSES = {
  relax: { index: F(0.28, 0.42, 0.22, -0.04), middle: F(0.32, 0.5, 0.26), ring: F(0.38, 0.56, 0.3, 0.04), pinky: F(0.45, 0.6, 0.32, 0.1), thumb: F(0.3, 0.25, 0.2, 0.05) },
  point: { index: F(0.05, 0.06, 0.04, -0.02), middle: F(1.2, 1.45, 0.8), ring: F(1.28, 1.5, 0.8), pinky: F(1.32, 1.45, 0.75, 0.06), thumb: F(0.45, 0.5, 0.35, -0.15) },
  press: { index: F(0.1, 0.1, 0.05, 0.03), middle: F(0.1, 0.1, 0.05, -0.02), ring: F(1.15, 1.4, 0.8), pinky: F(1.25, 1.4, 0.75, 0.05), thumb: F(0.4, 0.45, 0.3, -0.1) },
  pinch: { index: F(0.55, 0.78, 0.4, 0.02), middle: F(1.05, 1.3, 0.7), ring: F(1.2, 1.4, 0.75, 0.03), pinky: F(1.3, 1.4, 0.7, 0.08), thumb: F(0.62, 0.45, 0.42, -0.35) },
  palm: { index: F(0.04, 0.08, 0.06, -0.09), middle: F(0.04, 0.08, 0.06), ring: F(0.05, 0.1, 0.06, 0.08), pinky: F(0.07, 0.12, 0.07, 0.18), thumb: F(0.05, 0.08, 0.1, 0.3) },
};
// what part of the hand touches, and how steeply the hand points down (rad)
// `into`: the fingers that do the touching may sink into the slime (pressing, pinching it);
// every other joint must stay above whatever is under it
const CONTACT = {
  relax: { part: 'pad', pitch: 0.12, into: [] },
  point: { part: 'index', pitch: 0.7, into: ['index'] },
  press: { part: 'press', pitch: 0.5, into: ['index', 'middle'] },
  pinch: { part: 'pinch', pitch: 0.5, into: ['index', 'thumb'] },
  palm: { part: 'palm', pitch: 0.04, into: [] },
};
const FINGER_NAMES = ['index', 'middle', 'ring', 'pinky', 'thumb'];

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

export class SlimeHands {
  constructor(parent) {
    this.group = new THREE.Group();
    this.group.name = 'SlimeHands';
    this.group.visible = false;
    parent.add(this.group);
    this.hands = [];
    this.ready = false;
    this.building = false;
    this.buildMs = 0;
  }

  /** Start building the mesh (once). */
  build() {
    if (this.building || this.ready) return;
    this.building = true;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const done = (h) => {
      this.buildMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      try {
        this._create(h);
        this.ready = true;
      } catch (e) {
        console.warn('[SlimeHands] could not create the hands', e);
      }
    };
    const sync = () => {
      const run = () => done(buildHand());
      if (typeof setTimeout === 'function') setTimeout(run, 0);
      else run();
    };
    let worker = null;
    if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
      try {
        worker = new Worker(new URL('../player/hands/handWorker.js', import.meta.url), { type: 'module' });
      } catch {
        worker = null;
      }
    }
    if (!worker) return sync();
    worker.onmessage = (e) => {
      worker.terminate();
      if (e.data?.ok) done(e.data.hand);
      else sync();
    };
    worker.onerror = (e) => {
      e.preventDefault?.();
      worker.terminate();
      sync();
    };
    worker.postMessage({});
  }

  _create(h) {
    // the slime room's lights are bright (its walls are toned down the same way): skin at 0.8
    const skin = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      color: new THREE.Color(0.8, 0.8, 0.8),
      roughness: 0.52,
      metalness: 0,
      sheen: 0.35,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color(0xffc8b0),
      specularIntensity: 0.32,
      envMapIntensity: 0.55,
    });
    const nail = new THREE.MeshPhysicalMaterial({ vertexColors: true, color: new THREE.Color(0.82, 0.82, 0.82), roughness: 0.22, clearcoat: 0.6, clearcoatRoughness: 0.15, specularIntensity: 0.6, envMapIntensity: 0.7 });
    const sleeve = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x5a6b96).multiplyScalar(0.75), roughness: 0.85, normalMap: knitNormalMap(), normalScale: new THREE.Vector2(0.6, 0.6) });
    const forearmSkin = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(0xd9a283).multiplyScalar(0.8), roughness: 0.55, sheen: 0.3, sheenColor: new THREE.Color(0xffc8b0), specularIntensity: 0.3 });
    this.mats = { skin, nail, sleeve, forearmSkin };
    for (const side of [1, -1]) this.hands.push(this._makeHand(h, side));
  }

  _makeHand(h, side) {
    const geo = new THREE.BufferGeometry();
    const pos = h.positions.slice();
    const nrm = h.normals.slice();
    let idx = h.indices.slice();
    if (side < 0) {
      // left hand: mirror z, flip the winding
      for (let i = 2; i < pos.length; i += 3) {
        pos[i] = -pos[i];
        nrm[i] = -nrm[i];
      }
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t + 1];
        idx[t + 1] = idx[t + 2];
        idx[t + 2] = a;
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(h.colors, 3));
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(h.skinIndex, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(h.skinWeight, 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    for (const g of h.groups) geo.addGroup(g.start, g.count, g.material);
    // bones: hand-frame bind pose -> parent-local transforms (mirrored for the left hand)
    const mirP = (p) => (side < 0 ? [p[0], p[1], -p[2]] : p);
    const mirQ = (q) => (side < 0 ? [-q[0], -q[1], q[2], q[3]] : q);
    const mirA = (a) => (side < 0 ? [-a[0], -a[1], a[2]] : a); // a reflected rotation turns the other way
    const D = h.bones;
    const worldQ = D.map((b) => new THREE.Quaternion(...mirQ(b.q)));
    const worldP = D.map((b) => new THREE.Vector3(...mirP(b.pos)));
    const bones = D.map((b, i) => {
      const bone = new THREE.Bone();
      bone.name = b.name;
      const pq = b.parent >= 0 ? worldQ[b.parent].clone().invert() : new THREE.Quaternion();
      const pp = b.parent >= 0 ? worldP[b.parent] : new THREE.Vector3();
      bone.position.copy(worldP[i]).sub(pp).applyQuaternion(pq);
      bone.quaternion.copy(pq).multiply(worldQ[i]);
      bone.userData.bindQ = bone.quaternion.clone();
      bone.userData.flex = new THREE.Vector3(...mirA(b.flex)).normalize();
      bone.userData.spread = new THREE.Vector3(...mirA(b.spread)).normalize();
      return bone;
    });
    D.forEach((b, i) => {
      if (b.parent >= 0) bones[b.parent].add(bones[i]);
    });
    const mesh = new THREE.SkinnedMesh(geo, [this.mats.skin, this.mats.nail]);
    mesh.add(bones[0]);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.noBatch = true;
    mesh.userData.dynamic = true;
    // forearm and sleeve (rigid with the wrist)
    const arm = new THREE.Group();
    const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.025, 0.13, 22, 1, true).rotateZ(Math.PI / 2).translate(-0.09, 0.0, 0.001), this.mats.forearmSkin);
    const slv = new THREE.Mesh(
      new THREE.LatheGeometry([new THREE.Vector2(0.03, 0), new THREE.Vector2(0.041, 0.004), new THREE.Vector2(0.043, 0.02), new THREE.Vector2(0.047, 0.3), new THREE.Vector2(0.05, 0.42)], 24)
        .rotateZ(Math.PI / 2)
        .translate(-0.1, 0, 0.001),
      this.mats.sleeve,
    );
    arm.add(fore, slv);
    for (const m of [fore, slv]) {
      m.castShadow = true;
      m.frustumCulled = false;
    }
    bones[0].add(arm);
    this.group.add(mesh);
    const byName = Object.fromEntries(bones.map((b) => [b.name, b]));
    const cur = {};
    for (const n of FINGER_NAMES) cur[n] = POSES.relax[n].slice();
    return { side, mesh, bones, byName, cur, pose: 'relax', pos: new THREE.Vector3(), quat: new THREE.Quaternion(), placed: false };
  }

  _applyPose(H, dt) {
    const target = POSES[H.pose] || POSES.relax;
    const k = dt > 0 ? 1 - Math.exp(-dt * 14) : 1;
    for (const n of FINGER_NAMES) {
      const c = H.cur[n];
      const t = target[n];
      for (let j = 0; j < 4; j++) c[j] += (t[j] - c[j]) * k;
      for (let j = 0; j < 3; j++) {
        const b = H.byName[`${n}${j + 1}`];
        _qa.setFromAxisAngle(b.userData.flex, c[j]);
        b.quaternion.copy(b.userData.bindQ).multiply(_qa);
        if (j === 0) {
          _qb.setFromAxisAngle(b.userData.spread, c[3]);
          b.quaternion.multiply(_qb);
        }
      }
    }
  }

  /** Where the contact part of the hand is, in the hand mesh's own frame. */
  _contactLocal(H, part, out) {
    const m = H.mesh;
    const w = (name, v) => H.byName[name].getWorldPosition(v);
    m.updateMatrixWorld(true);
    if (part === 'index') w('indexTip', out);
    else if (part === 'press') w('indexTip', out).add(w('middleTip', _v2)).multiplyScalar(0.5);
    else if (part === 'pinch') w('indexTip', out).add(w('thumbTip', _v2)).multiplyScalar(0.5);
    else if (part === 'palm') w('palm', out);
    else w('middle2', out); // relax: the middle of the fingers rests on the surface
    return m.worldToLocal(out);
  }

  /**
   * Place the hands. contacts: [{ p: world point on the slime, pose }] (≤ 2 used), rest: two world
   * points where idle hands lie, anchors: two world points the forearms come from (below the camera).
   */
  update(dt, contacts, rest, anchors, floor = null) {
    if (!this.ready) return;
    this.group.visible = true;
    // right hand takes the contact furthest to the right (camera space), left the other one
    const want = [null, null];
    const list = contacts.slice(0, 2);
    if (list.length === 2) {
      const [a, b] = list;
      const ra = a.side ?? 0;
      const rb = b.side ?? 0;
      if (ra || rb) {
        want[ra === 1 || rb === -1 ? 0 : 1] = a;
        want[ra === 1 || rb === -1 ? 1 : 0] = b;
      } else if (a.sx >= b.sx) {
        want[0] = a;
        want[1] = b;
      } else {
        want[0] = b;
        want[1] = a;
      }
    } else if (list.length === 1) {
      const c = list[0];
      want[(c.side ?? (c.sx >= 0 ? 1 : -1)) === 1 ? 0 : 1] = c;
    }
    for (let i = 0; i < 2; i++) {
      const H = this.hands[i];
      const c = want[i] || { p: rest[i], pose: 'relax', idle: true };
      H.pose = c.pose;
      this._applyPose(H, dt);
      // orientation: along the forearm (from below the camera to the contact), pitched per grip
      const C = CONTACT[c.pose] || CONTACT.relax;
      _x.subVectors(c.p, anchors[i]);
      _x.y = 0;
      if (_x.lengthSq() < 1e-6) _x.set(0, 0, -1);
      _x.normalize();
      const pitch = C.pitch;
      _x.multiplyScalar(Math.cos(pitch)).addScaledVector(UP, -Math.sin(pitch)).normalize();
      _z.crossVectors(_x, UP).normalize();
      _y.crossVectors(_z, _x).normalize();
      _m.makeBasis(_x, _y, _z);
      _q.setFromRotationMatrix(_m);
      // a little roll so the hand rests naturally (thumb side up a touch)
      _qa.setFromAxisAngle(_x, (H.side > 0 ? -1 : 1) * (c.pose === 'pinch' ? 0.35 : 0.12));
      _q.premultiply(_qa);
      const local = this._contactLocal(H, C.part, _v);
      local.applyQuaternion(_q);
      _v2.copy(c.p).sub(local);
      // never through the slime or the desk: if any joint of this pose would be under the surface
      // below it, lift the whole hand by that much
      if (floor) _v2.y += this._clearance(H, _q, _v2, floor, C.into);
      const k = H.placed ? 1 - Math.exp(-dt * (c.idle ? 8 : 22)) : 1;
      H.pos.lerp(_v2, k);
      H.quat.slerp(_q, k);
      H.placed = true;
      H.mesh.position.copy(H.pos);
      H.mesh.quaternion.copy(H.quat);
    }
  }

  /** How far a hand at (pos, quat) must rise so no joint is below `floor(x, z)` (+ the finger's thickness). */
  _clearance(H, quat, pos, floor, into = []) {
    const m = H.mesh;
    const keepP = m.position.clone();
    const keepQ = m.quaternion.clone();
    m.position.copy(pos);
    m.quaternion.copy(quat);
    m.updateMatrixWorld(true);
    let need = 0;
    for (const b of H.bones) {
      if (b.name === 'wrist' || b.name === 'palm' || into.some((f) => b.name.startsWith(f) && !b.name.endsWith('1'))) continue;
      b.getWorldPosition(_y);
      const r = b.name.endsWith('Tip') ? 0.0055 : 0.008;
      need = Math.max(need, floor(_y.x, _y.z) + r - _y.y);
    }
    m.position.copy(keepP);
    m.quaternion.copy(keepQ);
    return need;
  }

  hide() {
    this.group.visible = false;
    for (const H of this.hands) H.placed = false;
  }
}
