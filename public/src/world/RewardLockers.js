import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Mat } from '../graphics/Materials.js';
import { labelTexture, trackTexture } from '../graphics/Textures.js';
import { GROUPS } from '../physics/Physics.js';
import { KEYS, LOCKER_REWARDS, isRareLocker, keyByNumber } from './KeyData.js';

const COLS = 4;
const ROWS = 4;
const W = 1.9; // unit width
const D = 0.5; // depth
const PLINTH = 0.34;
const CH = 0.38; // cell height
const CW = (W - 0.12) / COLS; // cell width
const GRID_TOP = PLINTH + ROWS * CH + 0.02;
const TOP = GRID_TOP + 0.36;
const FRONT = D / 2;
const OPEN_ANGLE = -1.85; // rad, doors swing out on their left hinge
const RESTOCK_TIME = 45; // s until an opened locker is filled and locked again

const CREAM = 0xf3eee4;
const GOLD = new THREE.Color(1.0, 0.78, 0.36);
const CREAM_C = new THREE.Color(0.95, 0.93, 0.89);

const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _x = new THREE.Vector3(1, 0, 0);
const _y = new THREE.Vector3(0, 1, 0);

const ease = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) * (1 - t);

/** Locker number tags: black corner triangles with a white number (one atlas). */
function tagAtlas() {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cell = size / 4;
  for (let i = 0; i < 16; i++) {
    const x = (i % 4) * cell;
    const y = Math.floor(i / 4) * cell;
    ctx.fillStyle = isRareLocker(i + 1) ? '#5b2a99' : '#111114';
    ctx.beginPath();
    ctx.moveTo(x + cell * 0.08, y);
    ctx.lineTo(x + cell, y);
    ctx.lineTo(x + cell, y + cell * 0.92);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = isRareLocker(i + 1) ? '#ffd77a' : '#ffd400';
    ctx.font = `900 ${cell * 0.42}px "Arial Black", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), x + cell * 0.7, y + cell * 0.3);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return trackTexture(tex);
}

/**
 * "MINI BOX" reward lockers (4 x 4). Locker N holds a reward and is locked;
 * key N opens it. Opening plays an animation (key goes in, turns, the door
 * swings open, the reward comes out with sparkles), then the locker stays
 * empty until it is restocked.
 */
export class RewardLockers {
  constructor({ parent, physics, plushFactory, pools, position, rotY = 0 }) {
    this.physics = physics;
    this.plushFactory = plushFactory;
    this.pools = pools;
    this.group = new THREE.Group();
    this.group.name = 'RewardLockers';
    this.group.position.set(position.x, 0, position.z);
    this.group.rotation.y = rotY;
    parent.add(this.group);
    this.group.updateMatrixWorld(true);
    this.facing = new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY));

    this.lockers = [];
    this.anim = null;
    this.time = 0;

    this._body();
    this._header();
    this._tags();
    this._doors();
    for (const L of this.lockers) this._fill(L);
    this._collider();
  }

  // ------------------------------------------------------------- building
  _mesh(geo, mat, x, y, z, opts = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = false;
    m.receiveShadow = opts.receive ?? true;
    this.group.add(m);
    return m;
  }

  _cellCenter(n, target = new THREE.Vector3()) {
    const i = n - 1;
    const c = i % COLS;
    const r = Math.floor(i / COLS);
    return target.set(-W / 2 + 0.06 + CW * (c + 0.5), PLINTH + CH * (ROWS - r - 0.5), 0);
  }

  _body() {
    const cream = Mat.paint(CREAM);
    const inner = Mat.paint(0xe6dfd2);
    // shell: back, sides, top, plinth
    this._mesh(new THREE.BoxGeometry(W, TOP, 0.03), cream, 0, TOP / 2, -D / 2 + 0.015);
    for (const sx of [-1, 1]) this._mesh(new THREE.BoxGeometry(0.04, TOP, D), cream, (sx * (W - 0.04)) / 2, TOP / 2, 0);
    this._mesh(new RoundedBoxGeometry(W + 0.02, PLINTH, D + 0.02, 2, 0.015), cream, 0, PLINTH / 2, 0);
    this._mesh(new THREE.BoxGeometry(W - 0.06, 0.012, 0.01), Mat.led(0xff7fd0, 3), 0, 0.05, FRONT + 0.012, { receive: false });
    // cell walls + interior
    this._mesh(new THREE.BoxGeometry(W - 0.08, ROWS * CH, 0.01), inner, 0, PLINTH + (ROWS * CH) / 2, -D / 2 + 0.035);
    for (let c = 0; c <= COLS; c++) this._mesh(new THREE.BoxGeometry(0.02, ROWS * CH, D - 0.04), cream, -W / 2 + 0.06 + CW * c, PLINTH + (ROWS * CH) / 2, 0);
    for (let r = 0; r <= ROWS; r++) this._mesh(new THREE.BoxGeometry(W - 0.1, 0.02, D - 0.04), cream, 0, PLINTH + CH * r, 0);
    // LED strip in each cell (rare cells purple)
    for (let n = 1; n <= 16; n++) {
      const c = this._cellCenter(n);
      this._mesh(new THREE.BoxGeometry(CW - 0.06, 0.008, 0.012), Mat.led(isRareLocker(n) ? 0xc07cff : 0xfff3e0, 2.6), c.x, c.y + CH / 2 - 0.02, FRONT - 0.06, { receive: false });
    }
    // RGB edge strips (like the display cases around the photo's machine)
    for (const sx of [-1, 1]) this._mesh(new THREE.BoxGeometry(0.014, TOP - 0.1, 0.014), Mat.led(sx < 0 ? 0x4fd2ff : 0xff5fb0, 2.8), (sx * W) / 2, TOP / 2, FRONT + 0.004, { receive: false });
    // instruction plate on the plinth
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 0.12),
      new THREE.MeshBasicMaterial({
        map: labelTexture('🔑 뽑은 열쇠의 번호 칸을 여세요!', { bg: '#ff5fa8', fg: '#ffffff', font: '800 44px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', width: 1024, height: 104 }),
        color: new THREE.Color(1.15, 1.15, 1.15),
      }),
    );
    plate.position.set(0, PLINTH * 0.55, FRONT + 0.012);
    this.group.add(plate);
  }

  _header() {
    const y = GRID_TOP + 0.18;
    this._mesh(new RoundedBoxGeometry(W, 0.34, D, 2, 0.02), Mat.paint(0xfbf8f2), 0, y, 0);
    const logo = new THREE.Mesh(
      new THREE.PlaneGeometry(1.25, 0.2),
      new THREE.MeshBasicMaterial({
        map: labelTexture('MINI BOX', { bg: '#fbf8f2', fg: '#141414', font: 'italic 900 120px "Arial Black", Impact, sans-serif', width: 1024, height: 164 }),
      }),
    );
    logo.position.set(0, y + 0.03, FRONT + 0.002);
    this.group.add(logo);
    const sub = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.07),
      new THREE.MeshBasicMaterial({
        map: labelTexture('열쇠 보상함 · 일반 1~12 · 희귀 13~16', { bg: '#fbf8f2', fg: '#ff3d8b', font: '800 40px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', width: 1024, height: 80 }),
      }),
    );
    sub.position.set(0, y - 0.11, FRONT + 0.002);
    this.group.add(sub);
  }

  /** Number tags on the frame, top-right of every door: one merged mesh. */
  _tags() {
    const geos = [];
    for (let n = 1; n <= 16; n++) {
      const c = this._cellCenter(n);
      const g = new THREE.PlaneGeometry(0.075, 0.075);
      const i = n - 1;
      const u0 = (i % 4) / 4;
      const v1 = 1 - Math.floor(i / 4) / 4;
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) / 4, v1 - 1 / 4 + uv.getY(k) / 4);
      g.translate(c.x + CW / 2 - 0.05, c.y + CH / 2 - 0.05, FRONT + 0.034);
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    const tags = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ map: tagAtlas(), alphaTest: 0.5 }));
    tags.userData.noBatch = true;
    this.group.add(tags);
  }

  _doors() {
    const dw = CW - 0.03;
    const dh = CH - 0.03;
    const t = 0.032; // frame bar
    const bars = [
      new THREE.BoxGeometry(dw, t, 0.022).translate(dw / 2, dh / 2 - t / 2, 0),
      new THREE.BoxGeometry(dw, t * 1.6, 0.022).translate(dw / 2, -dh / 2 + t * 0.8, 0),
      new THREE.BoxGeometry(t, dh, 0.022).translate(t / 2, 0, 0),
      new THREE.BoxGeometry(t, dh, 0.022).translate(dw - t / 2, 0, 0),
    ];
    const frameGeo = mergeGeometries(bars, false);
    const glassGeo = new THREE.PlaneGeometry(dw - 2 * t, dh - 2.6 * t).translate(dw / 2, t * 0.3, 0.004);
    const lockGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.014, 20).rotateX(Math.PI / 2).translate(dw / 2, -dh / 2 + t * 0.8, 0.016);
    const holeGeo = new THREE.BoxGeometry(0.0035, 0.012, 0.004).translate(dw / 2, -dh / 2 + t * 0.8, 0.024);
    const knobGeo = new THREE.BoxGeometry(0.012, 0.05, 0.012).translate(dw - t * 0.5, 0, 0.018);
    const P = this.pools;
    this.pFrame = P.get('locker|frame', frameGeo, Mat.paper(), { capacity: 16, receiveShadow: true });
    this.pGlass = P.get('locker|glass', glassGeo, Mat.acrylic(0xf4fbff, 0.18), { capacity: 16, receiveShadow: false, colors: false });
    this.pLock = P.get('locker|lock', lockGeo, Mat.metalInst(), { capacity: 16 });
    this.pHole = P.get('locker|hole', holeGeo, Mat.darkInst(), { capacity: 16 });
    this.pKnob = P.get('locker|knob', knobGeo, Mat.metalInst(), { capacity: 16 });
    this.doorSize = { dw, dh, t };

    for (let n = 1; n <= 16; n++) {
      const c = this._cellCenter(n);
      const pivot = new THREE.Object3D();
      pivot.userData.dynamic = true; // swings open (not frozen)
      pivot.position.set(c.x - dw / 2, c.y, FRONT + 0.013);
      this.group.add(pivot);
      pivot.updateMatrixWorld(true);
      const rare = isRareLocker(n);
      const L = {
        n,
        rare,
        pivot,
        angle: 0,
        state: 'locked', // locked | opening | empty
        restock: 0,
        item: null,
        recs: [
          this.pFrame.add(pivot.matrixWorld, rare ? GOLD : CREAM_C),
          this.pGlass.add(pivot.matrixWorld, null),
          this.pLock.add(pivot.matrixWorld, rare ? GOLD : new THREE.Color(0.92, 0.93, 0.95)),
          this.pHole.add(pivot.matrixWorld, new THREE.Color(0.05, 0.05, 0.06)),
          this.pKnob.add(pivot.matrixWorld, new THREE.Color(0.85, 0.86, 0.9)),
        ],
      };
      this.lockers.push(L);
    }
  }

  _collider() {
    const body = this.physics.createFixedBody(this.group.position, this.group.quaternion);
    this.physics.addBox(body, [W / 2 + 0.02, TOP / 2, D / 2 + 0.02], [0, TOP / 2, 0], null, GROUPS.world, { friction: 0.6 });
  }

  // ------------------------------------------------------------- rewards
  /** World pose of a locker's resting reward. */
  _itemHome(L, target) {
    const c = this._cellCenter(L.n);
    return this.group.localToWorld(target.set(c.x, c.y - CH / 2 + 0.02, -0.02));
  }

  /** Puts the locker's reward inside (visible through the glass door). */
  _fill(L) {
    const reward = LOCKER_REWARDS[L.n];
    L.item = this._makeItem(reward, L.rare);
    L.state = 'locked';
    this._placeItem(L, 0, 0, 1);
  }

  /** item: { parts (instanced) | object (Object3D), height, release() } */
  _makeItem(reward, rare) {
    const F = this.plushFactory;
    if (reward.kind === 'plush' || reward.kind === 'gift') {
      const type = reward.kind === 'gift' ? 'giftbox' : reward.plush;
      const colors = F.colorsFor(type, 0);
      const parts = F.allocate(type, 'high', colors);
      const size = type === 'giftbox' ? new THREE.Vector3(0.16, 0.12, 0.14) : new THREE.Vector3(1.05, 1.05, 1.05);
      return { parts, size, lift: type === 'giftbox' ? 0.06 : 0.11, release: () => F.release(parts) };
    }
    const obj = new THREE.Group();
    obj.userData.noBatch = true;
    obj.userData.dynamic = true; // floats out when won
    if (reward.kind === 'coins') {
      const sack = new THREE.Mesh(sackGeo(), Mat.clothing(reward.coins >= 20 ? 0xb8862e : 0xd6337f));
      const tie = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 6, 18), Mat.goldChrome());
      tie.rotation.x = Math.PI / 2;
      tie.position.y = 0.105;
      obj.add(sack, tie);
      for (let i = 0; i < 4; i++) {
        const coin = new THREE.Mesh(coinGeo(), Mat.goldChrome());
        coin.position.set(-0.07 + i * 0.045, 0.006 + (i % 2) * 0.012, 0.06);
        coin.rotation.z = (i - 1.5) * 0.3;
        obj.add(coin);
      }
    } else {
      // specials
      const sp = reward.special;
      if (sp === 'trophy') {
        const cup = new THREE.Mesh(trophyGeo(), Mat.goldChrome());
        obj.add(cup);
      } else if (sp === 'crystal') {
        const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.07, 0), Mat.acrylic(0xb9f3ff, 0.55));
        gem.position.y = 0.1;
        gem.scale.set(1, 1.4, 1);
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.03, 24), Mat.chrome());
        base.position.y = 0.015;
        obj.add(gem, base);
      } else if (sp === 'neon') {
        const body = new THREE.Mesh(new RoundedBoxGeometry(0.11, 0.17, 0.09, 2, 0.01), Mat.paint(0xff5fa8));
        body.position.y = 0.085;
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 0.07), Mat.led(0x63e6ff, 2.4));
        screen.position.set(0, 0.12, 0.0455);
        obj.add(body, screen);
      } else {
        // crown mong: drawn with the plush pools + a gold crown
        const F2 = this.plushFactory;
        const parts = F2.allocate('mong', 'high', F2.colorsFor('mong', 2));
        const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.035, 5, 1, true), Mat.goldChrome());
        crown.position.y = 0.205;
        obj.add(crown);
        this.group.parent.add(obj);
        return { parts, object: obj, size: new THREE.Vector3(1.1, 1.1, 1.1), lift: 0.09, release: () => { F2.release(parts); obj.parent?.remove(obj); } };
      }
    }
    if (rare) {
      const glow = new THREE.Mesh(new THREE.CircleGeometry(0.11, 24), Mat.led(0xc07cff, 1.6));
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = 0.003;
      obj.add(glow);
    }
    this.group.parent.add(obj);
    return { object: obj, lift: 0, release: () => obj.parent?.remove(obj) };
  }

  /** Item pose: at home (out = 0) or floated out toward the player (out = 1). */
  _placeItem(L, out, spin, scale) {
    const it = L.item;
    if (!it) return;
    this._itemHome(L, _p);
    _p.addScaledVector(this.facing, out * 0.42);
    _p.y += out * 0.12 + (it.lift ?? 0);
    _q.setFromAxisAngle(_y, this.group.rotation.y + spin);
    if (it.parts) {
      _s.copy(it.size).multiplyScalar(scale);
      _m.compose(_p, _q, _s);
      for (const part of it.parts) part.pool.setMatrix(part.rec, _m);
    }
    if (it.object) {
      it.object.position.copy(_p);
      if (it.parts) it.object.position.y -= it.lift ?? 0;
      it.object.quaternion.copy(_q);
      it.object.scale.setScalar(scale);
    }
  }

  _writeDoor(L) {
    L.pivot.rotation.y = L.angle;
    L.pivot.updateMatrixWorld(true);
    const pools = [this.pFrame, this.pGlass, this.pLock, this.pHole, this.pKnob];
    for (let i = 0; i < pools.length; i++) pools[i].setMatrix(L.recs[i], L.pivot.matrixWorld);
  }

  // ------------------------------------------------------------- queries
  locker(n) {
    return this.lockers[n - 1];
  }

  /** Can key n be used now? */
  status(n) {
    const L = this.locker(n);
    if (!L) return { ok: false, text: '없는 번호' };
    if (this.anim) return { ok: false, text: '다른 보관함을 여는 중' };
    if (L.state !== 'locked') return { ok: false, text: `보상 준비 중 (${Math.ceil(L.restock)}초)` };
    return { ok: true, text: '열 수 있음' };
  }

  /** World position of locker n's keyhole and a good camera spot in front of it. */
  focusFor(n) {
    const L = this.locker(n);
    const { dw, dh, t } = this.doorSize;
    const lock = L.pivot.localToWorld(new THREE.Vector3(dw / 2, -dh / 2 + t * 0.8, 0.02));
    const cell = this.group.localToWorld(this._cellCenter(n));
    const look = lock.clone().lerp(cell, 0.6);
    const pos = look.clone().addScaledVector(this.facing, 0.95);
    pos.y = Math.max(0.9, look.y + 0.18);
    return { lock, look, pos };
  }

  get interactPosition() {
    return this.group.localToWorld(new THREE.Vector3(0, 1.2, FRONT + 0.1));
  }

  // ------------------------------------------------------------- unlock
  /**
   * Opens locker n with key n. onReward(reward) fires when the reward comes
   * out; onDone() at the end of the animation.
   */
  unlock(n, { onReward, onDone } = {}) {
    const st = this.status(n);
    if (!st.ok) return false;
    const L = this.locker(n);
    const key = keyByNumber(n);
    const keyColors = {
      main: new THREE.Color(key.metal),
      accent: new THREE.Color(key.enamel),
      detail: new THREE.Color(0xf2f2f2),
      seam: new THREE.Color(1, 1, 1),
      eye: new THREE.Color(1, 1, 1),
      nose: new THREE.Color(1, 1, 1),
    };
    L.state = 'opening';
    this.anim = {
      L,
      t: 0,
      stage: 'insert',
      key: this.plushFactory.allocate('key_' + key.shape, 'high', keyColors),
      sparks: [],
      onReward,
      onDone,
      rewarded: false,
    };
    return true;
  }

  /**
   * Key pose in the door's frame: blade along the door normal into the
   * keyhole (insert 0..1), turned a quarter turn (turn 0..1). Follows the
   * door when it swings open.
   */
  _keyPose(L, insert, turn) {
    const { dw, dh, t } = this.doorSize;
    // tip: 13 cm out in front of the keyhole -> 1 cm inside it
    _p.set(dw / 2, -dh / 2 + t * 0.8, 0.02 - 0.01 + (1 - insert) * 0.13);
    _q.setFromAxisAngle(_y, Math.PI / 2); // key +x -> door -z (into the lock)
    _q2.setFromAxisAngle(_x, Math.PI / 2 + turn * (Math.PI / 2)); // blade upright, then the turn
    _q.multiply(_q2);
    _p.z += 0.077; // the template's origin is the loop end, 7.7 cm behind the tip
    _m2.compose(_p, _q, _s.set(1, 1, 1));
    return _m.multiplyMatrices(L.pivot.matrixWorld, _m2);
  }

  _sparkBurst(L) {
    const pool = this.pools.get('locker|spark', sparkGeo(), Mat.ledInst(), { capacity: 32, receiveShadow: false });
    this._itemHome(L, _p);
    _p.addScaledVector(this.facing, 0.3);
    _p.y += 0.15;
    const sparks = [];
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(a), 0.6 + (i % 5) * 0.25, Math.sin(a)).normalize();
      const col = new THREE.Color().setHSL((i * 0.13) % 1, 0.9, 0.6).multiplyScalar(3);
      sparks.push({ pos: _p.clone(), vel: dir.multiplyScalar(0.9 + (i % 3) * 0.35), rec: pool.add(null, col), pool, spin: i });
    }
    return sparks;
  }

  update(dt) {
    this.time += dt;
    for (const L of this.lockers) {
      if (L.state === 'empty') {
        L.restock -= dt;
        if (L.restock <= 0) this._fill(L);
      }
      // rare rewards turn slowly behind the glass
      if (L.state === 'locked' && L.rare) this._placeItem(L, 0, this.time * 0.6, 1);
    }
    const A = this.anim;
    if (!A) return;
    A.t += dt;
    const L = A.L;
    const T = { insert: 0.55, turn: 0.45, open: 0.7, reward: 1.6, close: 0.6 };
    const u = Math.min(1, A.t / T[A.stage]);
    if (A.stage === 'insert' || A.stage === 'turn') {
      const m = this._keyPose(L, A.stage === 'insert' ? ease(u) : 1, A.stage === 'turn' ? ease(u) : 0);
      for (const part of A.key) part.pool.setMatrix(part.rec, m);
    } else if (A.stage === 'open') {
      L.angle = OPEN_ANGLE * easeOut(u);
      this._writeDoor(L);
      // the key swings with the door (it stays in the lock)
      const m = this._keyPose(L, 1, 1);
      for (const part of A.key) part.pool.setMatrix(part.rec, m);
    } else if (A.stage === 'reward') {
      if (!A.rewarded) {
        A.rewarded = true;
        A.sparks = this._sparkBurst(L);
        A.onReward?.(LOCKER_REWARDS[L.n]);
      }
      this._placeItem(L, easeOut(Math.min(1, u * 1.6)), u * Math.PI * 2, 1 + 0.35 * Math.sin(Math.min(1, u * 1.6) * Math.PI * 0.5));
      for (const s of A.sparks) {
        s.vel.y -= 2.2 * dt;
        s.pos.addScaledVector(s.vel, dt);
        const k = Math.max(0.001, 1 - u);
        _q.setFromAxisAngle(_y, s.spin + A.t * 6);
        _m.compose(s.pos, _q, _s.set(k, k, k));
        s.pool.setMatrix(s.rec, _m);
      }
    } else if (A.stage === 'close') {
      L.angle = OPEN_ANGLE * (1 - ease(u));
      this._writeDoor(L);
      const m = this._keyPose(L, 1, 1);
      for (const part of A.key) part.pool.setMatrix(part.rec, m);
    }
    if (u >= 1) {
      const order = ['insert', 'turn', 'open', 'reward', 'close'];
      const next = order[order.indexOf(A.stage) + 1];
      if (A.stage === 'reward') {
        // reward taken out of the locker
        L.item?.release();
        L.item = null;
        for (const s of A.sparks) s.pool.remove(s.rec);
        A.sparks = [];
      }
      if (!next) {
        this.plushFactory.release(A.key);
        L.angle = 0;
        this._writeDoor(L);
        L.state = 'empty';
        L.restock = RESTOCK_TIME;
        this.anim = null;
        A.onDone?.();
        return;
      }
      A.stage = next;
      A.t = 0;
    }
  }

  get busy() {
    return !!this.anim;
  }

  /** For the HUD: per locker { n, state, restock }. */
  get summary() {
    return this.lockers.map((L) => ({ n: L.n, state: L.state, restock: L.restock, rare: L.rare }));
  }
}

// ------------------------------------------------------------- shared geometry
let G = null;
function shared() {
  if (G) return G;
  const pts = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const r = 0.012 + Math.sin(t * Math.PI * 0.95) * 0.075 * (1 - t * 0.35);
    pts.push(new THREE.Vector2(Math.max(0.004, r), t * 0.11));
  }
  pts.push(new THREE.Vector2(0.026, 0.115), new THREE.Vector2(0.04, 0.135), new THREE.Vector2(0.001, 0.14));
  const cup = [
    [0.0, 0.0], [0.055, 0.0], [0.055, 0.02], [0.02, 0.03], [0.014, 0.07], [0.03, 0.085], [0.062, 0.12], [0.07, 0.18], [0.064, 0.18], [0.055, 0.125], [0.02, 0.095], [0.001, 0.095],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  G = {
    sack: new THREE.LatheGeometry(pts, 20),
    coin: new THREE.CylinderGeometry(0.018, 0.018, 0.004, 18).rotateX(Math.PI / 2),
    trophy: new THREE.LatheGeometry(cup, 24),
    spark: new THREE.OctahedronGeometry(0.012, 0),
  };
  return G;
}
const sackGeo = () => shared().sack;
const coinGeo = () => shared().coin;
const trophyGeo = () => shared().trophy;
const sparkGeo = () => shared().spark;
void KEYS;
