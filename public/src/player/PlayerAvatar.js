import * as THREE from 'three';
import { makeBlob } from '../graphics/Textures.js';
import { buildHuman } from './human/body.js';
import { Rig } from './human/rig.js';
import { Locomotion } from './human/gait.js';
import { CHARACTER } from '../characterConfig.js';
import { GlbHuman } from './GlbHuman.js';
import { MocapHuman } from './MocapHuman.js';

/**
 * Player character for the third-person view.
 *
 * 0.9 default: the Rocketbox Male_Adult_17 model with motion capture
 * (MocapHuman, models/player.gltf.json). If it cannot be loaded: the 0.8
 * procedural human (player/human/body.js), built once in a Web Worker and
 * driven by the foot-locked procedural locomotion (player/human/gait.js).
 * Optional: a rigged GLB with Idle/Walk/Run clips (GlbHuman), from the
 * settings panel or public/models/custom.glb.
 *
 * Interface kept from 0.7: group, update(dt, feet, speed, moveYaw),
 * setFacing, setVisible, place. New: setMachine(targets | null), setLook().
 */
export class PlayerAvatar {
  constructor({ level } = {}) {
    this.group = new THREE.Group();
    this.group.name = 'PlayerAvatar';
    this.group.userData.noBatch = true;
    // soft contact shadow (no shadow-casting light reaches the player)
    this.blob = makeBlob(0.75, 0.75, 0.55); // 1.4.1: centre alpha 0.55 -> 0 at the edge
    this.blob.position.y = 0.005;
    this.group.add(this.blob);
    this.facing = 0;
    this.seat = null; // 2.4: { x, y (seat), z, ground, yaw } while sitting on a bench
    this.feet = new THREE.Vector3();
    this.machine = null;
    this.look = null;
    this.visible = true;
    this.ready = false;
    this.kind = 'none';
    this.status = '캐릭터 준비 중';
    this.updates = 0; // animation updates (tests / perf panel)
    this.skipped = 0;
    this._acc = 0;
    this.cameraDistance = 3;
    this.level = level || pickLevel();
    if (CHARACTER.model === 'mocap') this._loadMocap();
    else this._build(this.level);
  }

  // ------------------------------------------------------------ 0.9 model
  async _loadMocap() {
    const C = CHARACTER.mocap;
    const t0 = performance.now();
    this.status = '사람 모델 불러오는 중…';
    try {
      const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost/';
      const url = (p) => new URL(p, base).href;
      const meta = await (await fetch(url(C.meta))).json();
      const size = C.textureSize === 'auto' ? (this.level === 'high' ? 1024 : 512) : C.textureSize;
      const h = new MocapHuman();
      await h.load({ url: url(C.gltf), meta, texBase: url(C.textures), texSize: size, anisotropy: this.level === 'high' ? 4 : 1 });
      this.mocap = h;
      h.root.visible = this.visible;
      this.group.add(h.root);
      h.reset(this.feet, this.facing);
      this.kind = 'mocap';
      this.ready = true;
      this.buildMs = performance.now() - t0;
      this.status = h.status;
    } catch (e) {
      console.warn('[Avatar] the Rocketbox model could not be loaded, using the generated character', e);
      this.mocapError = String(e && e.message ? e.message : e);
      this._build(this.level);
    }
  }

  // ------------------------------------------------------------ building
  _build(level) {
    const done = (h) => {
      try {
        this._fromData(h);
      } catch (e) {
        console.warn('[Avatar] build failed', e);
        this.status = '캐릭터를 만들지 못했습니다';
      }
    };
    let worker = null;
    if (CHARACTER.worker && typeof Worker !== 'undefined') {
      try {
        worker = new Worker(new URL('./human/worker.js', import.meta.url), { type: 'module' });
      } catch (e) {
        worker = null;
      }
    }
    if (worker) {
      const t0 = performance.now();
      worker.onmessage = (e) => {
        worker.terminate();
        if (e.data?.ok) {
          this.buildMs = performance.now() - t0;
          done(e.data.human);
        } else {
          console.warn('[Avatar] worker failed, building on the main thread', e.data?.error);
          this._buildSync(level, done);
        }
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        worker.terminate();
        this._buildSync(level, done);
      };
      worker.postMessage({ level });
    } else {
      this._buildSync(level, done);
    }
  }

  _buildSync(level, done) {
    const run = () => {
      const t0 = performance.now();
      const h = buildHuman(level);
      this.buildMs = performance.now() - t0;
      done(h);
    };
    if (typeof setTimeout === 'function') setTimeout(run, 0);
    else run();
  }

  _fromData(h) {
    const root = new THREE.Group();
    root.name = 'HumanModel';
    const bones = h.bones.map((d) => {
      const b = new THREE.Bone();
      b.name = d.name;
      return b;
    });
    h.bones.forEach((d, i) => {
      const ph = d.parent >= 0 ? h.bones[d.parent].head : [0, 0, 0];
      bones[i].position.set(d.head[0] - ph[0], d.head[1] - ph[1], d.head[2] - ph[2]);
      if (d.parent >= 0) bones[d.parent].add(bones[i]);
    });
    root.add(bones[0]);
    root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(bones);
    const mats = humanMaterials();
    const meshes = [];
    for (const p of h.parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(p.normals, 3));
      g.setAttribute('color', new THREE.BufferAttribute(p.colors, 3));
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(p.skinIndex, 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(p.skinWeight, 4));
      g.setIndex(new THREE.BufferAttribute(p.indices, 1));
      const list = [];
      for (const gr of p.groups) {
        g.addGroup(gr.start, gr.count, list.length);
        list.push(mats[gr.material] || mats.cloth);
      }
      const mesh = new THREE.SkinnedMesh(g, list.length === 1 ? list[0] : list);
      mesh.name = 'Human_' + p.name;
      mesh.frustumCulled = false; // bones carry world positions; bounds would be stale
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      root.add(mesh);
      mesh.bind(skeleton, new THREE.Matrix4());
      meshes.push(mesh);
    }
    // rigid parts on the head bone: hair strand cards and the eyes
    const head = bones[h.hairBone];
    const hb = h.bones[h.hairBone].head;
    const hg = new THREE.BufferGeometry();
    const hp = h.hair.positions;
    for (let i = 0; i < hp.length; i += 3) {
      hp[i] -= hb[0];
      hp[i + 1] -= hb[1];
      hp[i + 2] -= hb[2];
    }
    hg.setAttribute('position', new THREE.BufferAttribute(hp, 3));
    hg.setAttribute('normal', new THREE.BufferAttribute(h.hair.normals, 3));
    hg.setAttribute('uv', new THREE.BufferAttribute(h.hair.uvs, 2));
    hg.setIndex(new THREE.BufferAttribute(h.hair.indices, 1));
    const cards = new THREE.Mesh(hg, mats.hairCards);
    cards.name = 'Human_hairCards';
    cards.frustumCulled = false;
    head.add(cards);
    const eyeGeo = new THREE.SphereGeometry(1, 32, 20);
    this.eyes = h.eyes.map((e) => {
      const eye = new THREE.Mesh(eyeGeo, mats.eye);
      eye.scale.setScalar(e.radius);
      eye.position.set(e.center[0] - hb[0], e.center[1] - hb[1], e.center[2] - hb[2]);
      eye.frustumCulled = false;
      head.add(eye);
      return eye;
    });
    // pure-JS rig + locomotion drive the bones
    const rig = new Rig(h.bones);
    const loco = new Locomotion(rig);
    loco.reset([this.feet.x, this.feet.y, this.feet.z], this.facing);
    if (this.model) this.group.remove(this.model.root);
    this.model = { root, bones, meshes, rig, loco, skeleton, tris: h.parts.reduce((a, p) => a + p.indices.length / 3, 0) + h.hair.indices.length / 3 };
    this.group.add(root);
    root.visible = this.visible;
    this.glb?.dispose();
    this.glb = null;
    this.ready = true;
    this.kind = 'procedural';
    this.status = `기본 캐릭터 (${this.level === 'high' ? '고품질' : '저사양'} · 삼각형 ${Math.round(this.model.tris / 1000)}k)`;
    this._apply();
  }

  /** Swap in a rigged GLB (ArrayBuffer from a file input, or a URL). Resolves with a status text. */
  async loadGLB(source) {
    const g = new GlbHuman();
    await g.load(source, CHARACTER.glbHeight);
    if (this.model) this.model.root.visible = false;
    if (this.mocap) this.mocap.root.visible = false;
    this.glb?.dispose();
    this.glb = g;
    g.root.visible = this.visible;
    this.group.add(g.root);
    g.reset(this.feet, this.facing);
    this.kind = 'glb';
    this.status = g.status;
    return g.status;
  }

  /** Back to the default character (Rocketbox model, or the generated one if it failed). */
  useDefault() {
    if (this.glb) {
      this.group.remove(this.glb.root);
      this.glb.dispose();
      this.glb = null;
    }
    if (this.mocap) {
      this.mocap.reset(this.feet, this.facing);
      this.kind = 'mocap';
      this.status = this.mocap.status;
      return;
    }
    if (this.model) {
      this.model.root.visible = this.visible;
      this.model.loco.reset([this.feet.x, this.feet.y, this.feet.z], this.facing);
      this.kind = 'procedural';
    }
  }

  // ------------------------------------------------------------ per frame
  /**
   * feet: feet position, speed: horizontal speed (m/s), moveYaw: heading of
   * the movement, or null when standing.
   */
  update(dt, feet, speed, moveYaw) {
    this.feet.copy(feet);
    // a third-person camera pushed right up to the body hides it (no clipping)
    const near = this.cameraDistance < CHARACTER.hideCloserThan;
    if (this.model) this.model.root.visible = !near && this.kind === 'procedural';
    if (this.mocap) this.mocap.root.visible = !near && this.kind === 'mocap';
    if (this.glb) this.glb.root.visible = !near;
    this.blob.position.set(feet.x, feet.y + 0.005, feet.z);
    if (moveYaw !== null) this.facing = moveYaw;
    // far from the camera (cut-scenes): animate at half rate
    this._acc += dt;
    if (this.cameraDistance > CHARACTER.farDistance && this._acc < 1 / 30) {
      this.skipped++;
      return;
    }
    const step = this._acc;
    this._acc = 0;
    const vel = moveYaw === null ? [0, 0] : [Math.sin(moveYaw) * speed, Math.cos(moveYaw) * speed];
    const input = {
      pos: [feet.x, feet.y, feet.z],
      vel,
      face: moveYaw,
      machine: this.machine,
      look: this.look,
    };
    // 2.4: seated on a park bench (mocap character): body placed on the seat
    const st = this.seat;
    if (st && this.mocap && this.kind === 'mocap') {
      input.pos = [st.x, st.ground, st.z];
      input.vel = [0, 0];
      input.face = st.yaw;
      input.sit = { seatY: st.y };
      this.facing = st.yaw;
      this.blob.position.set(st.x, st.ground + 0.005, st.z);
    }
    if (this.glb) {
      this.glb.update(step, input);
      this.updates++;
      return;
    }
    if (this.mocap && this.kind === 'mocap') {
      this.mocap.update(step, input);
      // the body can trail the player for a moment (approach walk after a teleport): shadow under the body
      const r = this.mocap.root.position;
      this.blob.position.set(r.x, feet.y + 0.005, r.z);
      this.updates++;
      return;
    }
    if (!this.model) return;
    this.model.loco.update(step, input);
    this._apply();
    this.updates++;
  }

  /** Copies the rig pose into the THREE bones (root carries the world transform). */
  _apply() {
    const { rig, bones } = this.model;
    const b0 = bones[0];
    const p = rig.wp[0];
    const q = rig.wq[0];
    b0.position.set(p[0], p[1], p[2]);
    b0.quaternion.set(q[0], q[1], q[2], q[3]);
    for (let i = 1; i < bones.length; i++) {
      const r = rig.q[i];
      bones[i].quaternion.set(r[0], r[1], r[2], r[3]);
    }
  }

  /** At a machine: { stick, button, coin, look, pressing, coinAge, face } (world), or null. */
  setMachine(targets) {
    this.machine = targets;
  }

  /** Where the head should look (world point) or null. */
  setLook(point) {
    this.look = point;
  }

  /** Face a fixed direction (kept for 0.7 callers). */
  setFacing(yaw) {
    this.facing = yaw;
  }

  setVisible(v) {
    this.visible = v;
    this.group.visible = v;
  }

  /** Snap to the player at once (used when it becomes visible again). */
  place(feet) {
    this.feet.copy(feet);
    this.blob.position.set(feet.x, feet.y + 0.005, feet.z);
    if (this.model) {
      this.model.loco.reset([feet.x, feet.y, feet.z], this.facing);
      this._apply();
    }
    this.glb?.reset(feet, this.facing);
    this.mocap?.reset(feet, this.facing);
  }
}

function pickLevel() {
  if (CHARACTER.lod === 'high' || CHARACTER.lod === 'low') return CHARACTER.lod;
  const coarse = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window);
  return coarse ? 'low' : 'high';
}

// ---------------------------------------------------------------- materials
let _mats = null;
function humanMaterials() {
  if (_mats) return _mats;
  const skin = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0,
    specularIntensity: 0.45,
    sheen: 0.35,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color(0.9, 0.42, 0.32), // reddish rim: light scattering under the skin
  });
  const cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  const shoe = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 });
  const hair = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 });
  const hairCards = new THREE.MeshStandardMaterial({
    color: 0x2a1b12,
    map: strandTexture(),
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.48,
    metalness: 0,
  });
  const eye = new THREE.MeshPhysicalMaterial({ map: irisTexture(), roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.04 });
  _mats = { skin, cloth, shoe, hair, hairCards, eye };
  return _mats;
}

function canvas(w, h) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Hair strand card texture: many thin strands, alpha at the tips and edges. */
function strandTexture() {
  const c = canvas(128, 256);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g || !g.createImageData) return new THREE.CanvasTexture(c);
  const img = g.createImageData(128, 256);
  let s = 1234567;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const strands = [];
  for (let i = 0; i < 70; i++) strands.push({ x: rnd() * 128, w: 0.6 + rnd() * 1.4, len: 0.55 + rnd() * 0.45, tone: 0.55 + rnd() * 0.45, wave: rnd() * 6 });
  for (let y = 0; y < 256; y++) {
    const v = y / 255;
    for (let x = 0; x < 128; x++) {
      let a = 0;
      let tone = 0;
      for (const st of strands) {
        if (v > st.len) continue;
        const cx = st.x + Math.sin(v * 3 + st.wave) * 2.5;
        const d = Math.abs(x - cx);
        const k = Math.max(0, 1 - d / st.w);
        if (k > a) {
          a = k;
          tone = st.tone * (1 - v * 0.25);
        }
      }
      const i = (y * 128 + x) * 4;
      const t = Math.round(255 * tone);
      img.data[i] = t;
      img.data[i + 1] = Math.round(t * 0.92);
      img.data[i + 2] = Math.round(t * 0.85);
      img.data[i + 3] = Math.round(255 * Math.min(1, a * 1.6) * (1 - Math.max(0, v - 0.8) * 3));
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Eye texture (equirectangular sphere): sclera, brown iris toward +z, pupil, limbal ring. */
function irisTexture() {
  const W = 256, H = 128;
  const c = canvas(W, H);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g || !g.createImageData) return new THREE.CanvasTexture(c);
  const img = g.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // sphere direction for this texel (three.js SphereGeometry mapping); +z is u = 0.25
      const phi = (x / W) * Math.PI * 2;
      const theta = (y / H) * Math.PI;
      const dx = -Math.cos(phi) * Math.sin(theta);
      const dy = Math.cos(theta);
      const dz = Math.sin(phi) * Math.sin(theta);
      const ang = Math.acos(Math.max(-1, Math.min(1, dz))); // angle from +z
      let r = 232, gg = 226, b = 220; // sclera
      const veins = Math.max(0, Math.sin(phi * 40 + theta * 13) * Math.sin(theta * 22)) * (ang / Math.PI);
      r -= veins * 10; gg -= veins * 30; b -= veins * 30;
      const iris = 0.5; // rad (~11.5 mm iris on a 24 mm eye)
      if (ang < iris) {
        const t = ang / iris;
        const fib = 0.75 + 0.25 * Math.sin(Math.atan2(dy, dx) * 38 + t * 9);
        r = (70 + 40 * t) * fib; gg = (42 + 20 * t) * fib; b = (24 + 10 * t) * fib;
        if (t > 0.86) { r *= 0.45; gg *= 0.45; b *= 0.45; } // limbal ring
        if (ang < 0.19) { r = 8; gg = 7; b = 7; } // pupil
      }
      const i = (y * W + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r));
      img.data[i + 1] = Math.max(0, Math.min(255, gg));
      img.data[i + 2] = Math.max(0, Math.min(255, b));
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
