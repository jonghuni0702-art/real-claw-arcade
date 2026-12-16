import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Mat } from '../graphics/Materials.js';
import { neonTexture, labelTexture, decalTexture, machineFloorTexture, backdropTexture, makeBlob } from '../graphics/Textures.js';
import { GROUPS } from '../physics/Physics.js';
import { PLUSH_KEYS, PLUSH_TYPES } from '../world/PlushFactory.js';
import { machineLighting } from '../machineLighting.js';
import { ROTARY, rotaryWindows } from '../rotaryConfig.js';

/**
 * 1.0: rotating prize machine (회전 타이밍 뽑기), a third kind of game next to
 * the claw and key machines.
 *
 * Plush toys hang from clips on a ring that turns around the machine's centre
 * (a real 3D rotation: every plush has its own transform, its own pose and a
 * pendulum swing). The player picks a target and presses PUSH when it passes
 * the PUSH ZONE mark; the angle between the target and the mark at the press
 * decides PERFECT / GREAT / GOOD / MISS, and whether the knocked-off plush
 * lands in the chute is decided by its actual position over the gate (see
 * rotaryConfig.js). Prizes are drawn from the shared plush instance pools and
 * move without physics; the cabinet has one static collider for the player.
 *
 * Machine-local frame: +z = front (towards the player), y up, scale 1.
 * Ring angle φ: clip i sits at φ_i = ringAngle + i·2π/N, position
 * (R·sinφ, y, R·cosφ); φ = 0 is the front, where the PUSH ZONE is. The ring
 * turns with φ increasing, so a negative error means "pressed early".
 */

export const RS = { IDLE: 'IDLE', SPINUP: 'SPINUP', AIM: 'AIM', RESOLVE: 'RESOLVE' };
const TAU = Math.PI * 2;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const G = 9.81;

const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _eb = new THREE.Euler(0, 0, 0, 'YXZ'); // building: tilt first, then turn about y
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const Y = new THREE.Vector3(0, 1, 0);

const GRADE_TEXT = { PERFECT: 'PERFECT', GREAT: 'GREAT', GOOD: 'GOOD', MISS: 'MISS' };

export class RotatingMachine {
  constructor({ scene, physics, plushFactory, palette, name, position, rotationY = 0, onEvent }) {
    this.kind = 'rotary';
    this.typeKey = 'rotary';
    this.physics = physics;
    this.factory = plushFactory;
    this.palette = palette;
    this.name = name;
    this.price = ROTARY.price;
    this.onEvent = onEvent;
    this.scale = 1;
    this.lighting = machineLighting('rotary', name);

    this.group = new THREE.Group();
    this.group.name = 'RotatingMachine:' + name;
    this.group.position.set(position.x, 0, position.z);
    this.group.rotation.y = rotationY;
    scene.add(this.group);
    this.group.updateMatrixWorld(true);

    // game state
    this.state = RS.IDLE;
    this.stateTime = 0;
    this.credits = 0;
    this.plays = 0;
    this.difficulty = ROTARY.defaultDifficulty;
    this.pendingDifficulty = null;
    this.windows = rotaryWindows(this.difficulty);
    this.ringAngle = 0;
    this.omega = 0; // rad/s
    this.alpha = 0; // rad/s²
    this.spinFrom = 0; // omega at the start of a ramp
    this.lastWall = performance.now(); // wall clock (ms) of the last update: press-time extrapolation
    this.time = 0;
    this.target = -1;
    this.result = null; // last judgement
    this.history = []; // judgements of this machine
    this.pushAnim = 0; // pusher arm / button travel (s since the press)
    this.buttonGlow = 0;
    this.ledMode = 'attract';
    this.ledTime = 0;
    this.doorOpen = 0;
    this.timer = 0;

    // visibility / LOD (driven by Game)
    this.lod = 'low';
    this.visible = true;
    this.inView = true;
    this.near = true;
    this.distance = 99;
    this.shadowWarmup = 2;
    this._frame = 0;

    // shadowed interior spot (Game assigns one of its spot lights when close)
    this.cabinet = { lightPos: new THREE.Vector3(0, 1.95, 0.4), lightTarget: new THREE.Vector3(0, 1.1, 0.0), setFarDetail() {}, detailNear: false };

    this._buildCabinet();
    this._buildRing();
    this._buildMovingParts();
    this._buildConfetti();
    this._buildCollider();

    this.slots = [];
    for (let i = 0; i < ROTARY.clips; i++) this.slots.push(this._newPlush(i, i));
    this._setGateWidth(this.windows.gate, true);
    this._syncAll(true);
  }

  // ------------------------------------------------------------ helpers
  toWorld(x, y, z, target = new THREE.Vector3()) {
    return this.group.localToWorld(target.set(x, y, z));
  }

  get facing() {
    return new THREE.Vector3(0, 0, 1).applyQuaternion(this.group.quaternion);
  }

  get playSpot() {
    const p = this.toWorld(0, 0, 0.98);
    p.y = 0;
    return p;
  }

  get label() {
    return `회전 타이밍 · ${ROTARY.difficulty[this.difficulty].label}`;
  }

  difficultyLabel(key = this.difficulty) {
    const d = ROTARY.difficulty[key];
    return `${d.label} — ${d.hint}`;
  }

  get views() {
    return ROTARY_VIEWS;
  }

  /** While a prize comes out of the door the camera looks at it. */
  get focusView() {
    return this.slots.some((p) => p.state === 'door' || (p.state === 'chute' && p.t > 0.15)) ? DOOR_VIEW : null;
  }

  get keyHelp() {
    return [
      '<div><kbd>C</kbd> 코인 투입 (1회 ' + this.price + '코인)</div>',
      '<div><kbd>Space</kbd> PUSH — 목표가 ▼ PUSH ZONE에 올 때</div>',
      '<div><kbd>A</kbd><kbd>D</kbd> / 방향키 목표 인형 바꾸기</div>',
      '<div><kbd>V</kbd> 난이도 (쉬움 · 보통 · 숙련)</div>',
      '<div><kbd>F</kbd> 카메라 · <kbd>E</kbd> 나오기</div>',
    ].join('');
  }

  get enterHint() {
    return `C 키로 코인을 넣고, 목표 인형이 ▼ 표시에 올 때 Space(PUSH)! (1회 ${this.price}코인)`;
  }

  get timerSeconds() {
    return this.state === RS.AIM ? Math.ceil(this.timer) : null;
  }

  get statusText() {
    switch (this.state) {
      case RS.SPINUP:
        return '회전 시작… 목표 인형을 지켜보세요';
      case RS.AIM: {
        const t = this.slots[this.target];
        return t ? `목표 ${t.info.emoji} ${t.info.name} — ▼에 올 때 PUSH!` : 'PUSH!';
      }
      case RS.RESOLVE:
        return this.result ? this._resultText(this.result) : '판정 중…';
      default:
        if (this.credits > 0) return '시작합니다…';
        if (this.result) return `${this._resultText(this.result)} · PUSH로 다시 하기`;
        return '코인을 넣어 주세요';
    }
  }

  _resultText(r) {
    if (r.timeout) return '시간 초과 — MISS';
    const side = Math.abs(r.errDeg) < 0.05 ? '' : r.errDeg < 0 ? ' 빠름' : ' 늦음';
    return `${r.grade} ${Math.abs(r.errDeg).toFixed(1)}°${side} · ${r.success ? '획득!' : r.contact ? '아깝게 실패' : '빗나감'}`;
  }

  emit(type, data) {
    this.onEvent?.(type, this, data);
  }

  setPhysicsActive() {}
  setControl() {}
  get needsPrecisePhysics() {
    return false;
  }

  // ------------------------------------------------------------ building
  _add(mesh, parent = this.group, { cast = false, receive = true } = {}) {
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    parent.add(mesh);
    return mesh;
  }

  _box(w, h, d, mat, x, y, z, parent, opts) {
    const m = this._add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), parent, opts);
    m.position.set(x, y, z);
    return m;
  }

  _rbox(w, h, d, r, mat, x, y, z, parent, opts) {
    const m = this._add(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat), parent, opts);
    m.position.set(x, y, z);
    return m;
  }

  _buildCabinet() {
    const P = this.palette;
    const body = Mat.paint(P.body);
    const trim = Mat.plasticGloss(0xffffff);
    const dark = Mat.blackPlastic();
    const chrome = Mat.chrome();
    const L = this.lighting;
    const ledOut = (c, i) => Mat.led(c, Math.round(i * L.exteriorLed * 100) / 100);
    const ledIn = (c, i) => Mat.led(c, Math.round(i * L.interiorLed * 100) / 100);
    const F = ROTARY.floorY;

    // --- lower cabinet
    this._rbox(0.96, F - 0.02, 0.9, 0.035, body, 0, (F - 0.02) / 2, 0, this.group, { cast: true });
    this._box(0.97, 0.07, 0.91, dark, 0, 0.035, 0); // kick plate
    // white trim bands
    this._box(0.975, 0.025, 0.915, trim, 0, F - 0.03, 0);
    this._box(0.975, 0.018, 0.915, trim, 0, 0.09, 0);
    // front decal + side names
    const name = this._add(new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.2), new THREE.MeshStandardMaterial({ map: decalTexture(this.name, '#ffffff', P.decalCss), alphaTest: 0.5, roughness: 0.3 })));
    name.position.set(0, 0.62, 0.452);
    for (const sx of [-1, 1]) {
      const d = this._add(new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.18), name.material));
      d.position.set(sx * 0.482, 0.55, 0);
      d.rotation.y = (sx * Math.PI) / 2;
    }
    // prize door: chrome frame, dark pocket (the clear flap is a moving part)
    this._box(0.4, 0.34, 0.02, chrome, 0, 0.3, 0.452);
    this._box(0.34, 0.28, 0.2, dark, 0, 0.3, 0.37);
    this._label(labelTexture('PRIZE', { bg: '#1a1020', fg: '#ffe066', font: '900 72px "Arial Black", sans-serif', width: 256, height: 64 }), 0.22, 0.05, 0, 0.5, 0.463);
    // control ledge (sloped) with the PUSH button seat, coin slot and level plate
    const ledge = this._rbox(0.96, 0.08, 0.2, 0.02, trim, 0, F - 0.06, 0.5);
    ledge.rotation.x = -0.12;
    this._box(0.94, 0.012, 0.18, Mat.plasticGloss(P.body), 0, F - 0.015, 0.5).rotation.x = -0.12;
    // PUSH button bezel (chrome ring) - the dome itself moves
    const bezel = this._add(new THREE.Mesh(new THREE.TorusGeometry(0.083, 0.012, 10, 40), chrome));
    bezel.rotation.x = Math.PI / 2 - 0.12;
    bezel.position.set(0, F + 0.004, 0.5);
    this.buttonPos = new THREE.Vector3(0, F + 0.02, 0.5);
    // coin slot + coin return
    this._box(0.07, 0.11, 0.012, chrome, 0.33, F - 0.17, 0.456);
    this._box(0.008, 0.05, 0.004, dark, 0.33, F - 0.155, 0.463);
    this._box(0.06, 0.04, 0.03, dark, 0.33, 0.62, 0.46);
    this.coinPos = new THREE.Vector3(0.33, F - 0.155, 0.47);
    this._label(labelTexture(`1회 ${this.price}코인`, { bg: '#ffffff', fg: P.decalCss, font: '900 60px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', width: 256, height: 96 }), 0.16, 0.06, 0.33, F - 0.06, 0.463);
    this._label(labelTexture('TIMING PUSH', { bg: '#1a1020', fg: P.accentCss, font: '900 52px "Arial Black", sans-serif', width: 256, height: 80 }), 0.2, 0.06, -0.31, F - 0.08, 0.463);

    // --- play field: floor with the chute opening at the front (gate width set by difficulty)
    const floorMat = new THREE.MeshStandardMaterial({ map: machineFloorTexture(P), roughness: 0.5 });
    const hw = 0.455;
    const hd = 0.42;
    const ox = 0.115; // opening half-width (the gate flaps narrow it)
    const z0 = 0.29;
    const z1 = 0.43;
    const piece = (x0, x1, za, zb) => {
      const m = this._add(new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.02, zb - za), floorMat));
      m.position.set((x0 + x1) / 2, F - 0.01, (za + zb) / 2);
    };
    piece(-hw, hw, -hd, z0);
    piece(-hw, -ox, z0, z1);
    piece(ox, hw, z0, z1);
    piece(-hw, hw, z1, hd + 0.02);
    // chute: dark shaft under the opening
    for (const sx of [-1, 1]) this._box(0.01, 0.4, z1 - z0, dark, sx * (ox + 0.005), F - 0.2, (z0 + z1) / 2);
    this._box(2 * ox, 0.4, 0.01, dark, 0, F - 0.2, z0 - 0.005);
    this._box(2 * ox, 0.4, 0.01, dark, 0, F - 0.2, z1 + 0.005);
    // clear guard at the front of the opening + LED edge
    const guard = this._add(new THREE.Mesh(new THREE.BoxGeometry(2 * ox + 0.04, 0.09, 0.008), Mat.acrylic(0xffe0f0, 0.3)), this.group, { receive: false });
    guard.position.set(0, F + 0.045, z1 + 0.012);
    this._box(2 * ox + 0.04, 0.006, 0.006, ledIn(P.led, 2.2), 0, F + 0.092, z1 + 0.012, this.group, { receive: false });
    this.chute = { x: 0, z: (z0 + z1) / 2, halfZ: (z1 - z0) / 2, open: ox };
    // beside the PUSH button, readable from the play spot
    this._label(labelTexture('PUSH ZONE ▼', { bg: '#ffffff', fg: P.decalCss, font: '900 56px "Arial Black", sans-serif', width: 320, height: 80 }), 0.2, 0.05, 0.25, F + 0.05, 0.449);

    // --- glass box: corner posts, panes, back panel
    const top = 1.98;
    const gh = top - F;
    const gy = F + gh / 2;
    for (const [x, z] of [[-0.45, 0.42], [0.45, 0.42], [-0.45, -0.42], [0.45, -0.42]]) {
      this._rbox(0.06, gh, 0.06, 0.02, body, x, gy, z, this.group, { cast: true });
      if (z > 0) this._box(0.008, gh - 0.06, 0.008, ledOut(P.led, 2.4), x + (x > 0 ? -0.03 : 0.03), gy, z + 0.03, this.group, { receive: false });
    }
    const glass = Mat.glass();
    const pane = (w, x, z, ry) => {
      const m = this._add(new THREE.Mesh(new THREE.PlaneGeometry(w, gh - 0.02), glass), this.group, { receive: false });
      m.position.set(x, gy, z);
      m.rotation.y = ry;
    };
    pane(0.84, 0, 0.445, 0);
    pane(0.78, -0.475, 0, -Math.PI / 2);
    pane(0.78, 0.475, 0, Math.PI / 2);
    const back = this._add(new THREE.Mesh(new THREE.PlaneGeometry(0.88, gh), new THREE.MeshStandardMaterial({ map: backdropTexture(P), roughness: 0.45 })));
    back.position.set(0, gy, -0.44);
    this._box(0.94, gh, 0.02, body, 0, gy, -0.455);
    // soft interior light panel under the hood (lights the plush from above, does not glow into them)
    this._box(0.6, 0.012, 0.3, ledIn(0xfff2fa, 1.3), 0, top - 0.04, 0.0, this.group, { receive: false });

    // --- hood + marquee
    this._rbox(1.0, 0.24, 0.96, 0.04, body, 0, top + 0.12, 0, this.group, { cast: true });
    this._box(1.01, 0.02, 0.97, trim, 0, top + 0.005, 0);
    this._rbox(0.82, 0.17, 0.02, 0.008, dark, 0, top + 0.12, 0.485);
    const marquee = this._add(new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.17), new THREE.MeshBasicMaterial({
      map: neonTexture('PUSH', { color: P.accentCss, font: '900 96px "Arial Black", Impact, sans-serif', width: 512, height: 128, tube: 6 }),
      transparent: true,
      depthWrite: false,
      color: new THREE.Color(2, 2, 2),
    })), this.group, { receive: false });
    marquee.position.set(0, top + 0.12, 0.497);
    this._label(labelTexture(this.name, { bg: '#ffffff', fg: P.decalCss, font: '900 60px "Arial Black", sans-serif', width: 512, height: 96 }), 0.5, 0.05, 0, top - 0.035, 0.452);
    this._bakeLabels();
    // PUSH ZONE mark inside, above the ring at the front
    const mark = this._add(new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.05, 3), ledIn(0xffe066, 2.6)), this.group, { receive: false });
    mark.rotation.x = Math.PI;
    mark.position.set(0, ROTARY.ringY + 0.13, ROTARY.radius);
    this._box(0.004, 0.11, 0.004, chrome, 0, ROTARY.ringY + 0.21, ROTARY.radius);

    // contact shadow on the hall floor
    const blob = makeBlob(1.5, 1.4, 0.75);
    blob.position.set(0, 0.004, 0.06);
    this.group.add(blob);
  }

  /** Printed labels: collected, then drawn as one mesh with one texture (one draw call). */
  _label(tex, w, h, x, y, z, ry = 0) {
    (this._labels ||= []).push({ tex, w, h, x, y, z, ry });
  }

  _bakeLabels() {
    const L = this._labels || [];
    this._labels = null;
    const single = () => {
      for (const l of L) {
        const m = this._add(new THREE.Mesh(new THREE.PlaneGeometry(l.w, l.h), new THREE.MeshBasicMaterial({ map: l.tex })), this.group, { receive: false });
        m.position.set(l.x, l.y, l.z);
        m.rotation.y = l.ry;
      }
    };
    try {
      const slotW = 512;
      const slotH = 128;
      const c = document.createElement('canvas');
      c.width = slotW;
      c.height = slotH * L.length;
      const ctx = c.getContext('2d');
      if (!ctx || !ctx.drawImage) return single();
      L.forEach((l, i) => ctx.drawImage(l.tex.image, 0, i * slotH, slotW, slotH));
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const n = L.length;
      const geos = L.map((l, i) => {
        const g = new THREE.PlaneGeometry(l.w, l.h);
        const uv = g.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setY(k, 1 - (i + 1) / n + uv.getY(k) / n);
        g.rotateY(l.ry);
        g.translate(l.x, l.y, l.z);
        return g;
      });
      const mesh = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshBasicMaterial({ map: tex }));
      this._add(mesh, this.group, { receive: false });
    } catch {
      single();
    }
  }

  _buildRing() {
    const N = ROTARY.clips;
    const R = ROTARY.radius;
    const y = ROTARY.ringY;
    const white = [];
    const metal = [];
    const pink = [];
    const put = (g, x, yy, z, rx = 0, ry = 0, rz = 0) => {
      _eb.set(rx, ry, rz, 'YXZ');
      g.applyMatrix4(_m.compose(_p.set(x, yy, z), _q.setFromEuler(_eb), _s.set(1, 1, 1)));
      return g;
    };
    white.push(put(new THREE.TorusGeometry(R, 0.011, 10, 96), 0, y, 0, Math.PI / 2));
    // hub dome + shaft + spokes
    pink.push(put(new THREE.SphereGeometry(0.16, 32, 12, 0, TAU, 0, Math.PI / 2), 0, y + 0.06, 0).scale(1, 1, 1));
    pink.push(put(new THREE.CylinderGeometry(0.16, 0.16, 0.02, 32), 0, y + 0.06, 0));
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * TAU;
      const r0 = 0.15;
      const len = R - r0;
      metal.push(put(new THREE.CylinderGeometry(0.005, 0.005, len, 6), Math.sin(a) * (r0 + len / 2), y + 0.03, Math.cos(a) * (r0 + len / 2), Math.PI / 2, a, 0));
      metal.push(put(new THREE.CylinderGeometry(0.004, 0.004, 0.05, 6), Math.sin(a) * R, y + 0.025, Math.cos(a) * R));
    }
    // clips: clothes-peg jaws under the ring, a hook through the ring
    for (let i = 0; i < N; i++) {
      const a = (i / N) * TAU;
      const sx = Math.sin(a) * R;
      const sz = Math.cos(a) * R;
      for (const side of [-1, 1]) {
        const jaw = new RoundedBoxGeometry(0.016, ROTARY.clipLength, 0.007, 2, 0.003);
        _eb.set(side * 0.08, a, 0, 'YXZ');
        _q.setFromEuler(_eb);
        jaw.applyMatrix4(_m.compose(_p.set(sx + Math.cos(a) * 0, y - ROTARY.clipLength / 2 - 0.008, sz).add(_v.set(Math.sin(a), 0, Math.cos(a)).multiplyScalar(side * 0.0045)), _q, _s.set(1, 1, 1)));
        white.push(jaw);
      }
      metal.push(put(new THREE.TorusGeometry(0.009, 0.0022, 6, 14), sx, y - 0.004, sz, 0, a + Math.PI / 2, 0));
    }
    const norm = (list) => list.map((g) => (g.index ? g.toNonIndexed() : g));
    const mk = (list, mat) => {
      const merged = mergeGeometries(norm(list), false);
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };
    this.ring = new THREE.Group();
    this.ring.name = 'ring';
    this.ring.userData.noBatch = true;
    this.ring.userData.dynamic = true;
    const chromeParts = mk(metal, Mat.chrome());
    chromeParts.castShadow = false; // thin rods: no shadow pass for them
    this.ring.add(mk(white, Mat.plasticGloss(0xffffff)), chromeParts, mk(pink, Mat.plasticGloss(this.palette.body)));
    this.group.add(this.ring);
    // target marker: a glowing ring around the target's clip (turns with the ring)
    this.targetMarkMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this.palette.accent).multiplyScalar(2.4) });
    this.targetMark = new THREE.Mesh(new THREE.TorusGeometry(0.034, 0.005, 8, 24), this.targetMarkMat);
    this.targetMark.rotation.x = Math.PI / 2;
    this.targetMark.visible = false;
    this.ring.add(this.targetMark);
    // and a bobbing arrow above the target's clip
    this.targetArrow = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.045, 4), this.targetMarkMat);
    this.targetArrow.rotation.x = Math.PI;
    this.targetArrow.visible = false;
    this.ring.add(this.targetArrow);
  }

  _buildMovingParts() {
    const P = this.palette;
    const F = ROTARY.floorY;
    const dyn = (o) => {
      o.userData.noBatch = true;
      o.userData.dynamic = true;
      this.group.add(o);
      return o;
    };
    // PUSH button: glowing dome under a clear cap; it travels down when pressed
    this.button = dyn(new THREE.Group());
    this.button.position.copy(this.buttonPos);
    this.button.rotation.x = -0.12;
    this.buttonMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(P.button) });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.072, 32, 12, 0, TAU, 0, Math.PI / 2), this.buttonMat);
    dome.scale.y = 0.55;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.077, 32, 12, 0, TAU, 0, Math.PI / 2), Mat.acrylic(0xffffff, 0.18));
    cap.scale.y = 0.6;
    const label = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.03), new THREE.MeshBasicMaterial({ map: labelTexture('PUSH', { bg: '#ffffff', fg: '#ff2d6f', font: '900 80px "Arial Black", sans-serif', width: 256, height: 96 }), transparent: true, opacity: 0.95 }));
    label.rotation.x = -Math.PI / 2;
    label.position.y = 0.041;
    this.button.add(dome, cap, label);
    // pusher: a plunger on the fixed centre column, aimed at the PUSH ZONE; it
    // shoots out and knocks the plush in front of it off its clip, outwards
    // towards the chute
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.98 - 1.4, 20), Mat.plasticGloss(P.body));
    col.position.set(0, (1.98 + 1.4) / 2, 0);
    col.castShadow = true;
    this.group.add(col);
    const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.16), Mat.chrome());
    sleeve.position.set(0, 1.48, 0.1);
    this.group.add(sleeve);
    this.pusher = dyn(new THREE.Group());
    this.pusher.position.set(0, 1.48, 0.17);
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.12, 10), Mat.chrome());
    rod.rotation.x = Math.PI / 2;
    rod.position.z = 0.02;
    const paddle = new THREE.Mesh(new RoundedBoxGeometry(0.1, 0.12, 0.018, 2, 0.007), Mat.plasticGloss(0xffe066));
    paddle.position.z = 0.085;
    paddle.castShadow = false;
    this.pusher.add(rod, paddle);
    // gate flaps: two acrylic plates at the chute; difficulty sets their spacing
    const flapMat = Mat.acrylic(0xff9fd0, 0.45);
    this.flaps = [-1, 1].map((side) => {
      const f = dyn(new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.07, 0.16), flapMat));
      f.position.set(side * 0.07, F + 0.035, this.chute.z);
      f.userData.side = side;
      return f;
    });
    // prize door flap (hinged at the top)
    this.door = dyn(new THREE.Group());
    this.door.position.set(0, 0.45, 0.462);
    const flap = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.28, 0.006), Mat.acrylic(0xffffff, 0.35));
    flap.position.y = -0.14;
    this.door.add(flap);
    // animated LED strips (own materials: their colour changes with the game)
    // (one merged mesh: one draw call for all five strips)
    this.ledMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(P.led) });
    const strip = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    const strips = [
      strip(0.9, 0.012, 0.012, 0, ROTARY.floorY + 0.002, 0.468),
      strip(0.9, 0.012, 0.012, 0, 1.975, 0.468),
      strip(0.012, 0.012, 0.92, -0.505, 2.21, 0),
      strip(0.012, 0.012, 0.92, 0.505, 2.21, 0),
      strip(1.0, 0.012, 0.012, 0, 2.21, 0.485),
    ];
    dyn(new THREE.Mesh(mergeGeometries(strips, false), this.ledMat));
  }

  _buildConfetti() {
    const n = 70;
    const geo = new THREE.PlaneGeometry(0.022, 0.013);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const im = new THREE.InstancedMesh(geo, mat, n);
    im.userData.noBatch = true;
    im.userData.dynamic = true;
    im.frustumCulled = false;
    im.count = 0;
    im.visible = false;
    const colors = [0xff4f9a, 0xffd23f, 0x63e6ff, 0x7dff8a, 0xffffff, 0xb45cff];
    for (let i = 0; i < n; i++) im.setColorAt(i, _c.setHex(colors[i % colors.length]).multiplyScalar(1.3));
    this.confetti = { mesh: im, parts: [], time: 0 };
    this.group.add(im);
  }

  _buildCollider() {
    const body = this.physics.createFixedBody();
    const q = this.group.quaternion;
    const c = this.toWorld(0, 1.1, 0.02);
    this.physics.addBox(body, [0.5, 1.1, 0.48], [c.x, c.y, c.z], q, GROUPS.shell);
    const l = this.toWorld(0, ROTARY.floorY - 0.06, 0.52);
    this.physics.addBox(body, [0.5, 0.06, 0.11], [l.x, l.y, l.z], q, GROUPS.shell);
    this.body = body;
  }

  // ------------------------------------------------------------ prizes
  _newPlush(slot, seed) {
    const type = PLUSH_KEYS[(seed * 5 + this.name.length) % PLUSH_KEYS.length];
    const r = this._rand(seed * 7.13 + this.name.length);
    const size = ROTARY.plushSize[0] + (ROTARY.plushSize[1] - ROTARY.plushSize[0]) * r();
    const tpl = this.factory.templates.get(type);
    const p = {
      slot,
      type,
      info: PLUSH_TYPES[type],
      palette: Math.floor(r() * 8),
      size,
      top: tpl.bounds.max.y * size, // plush origin -> top
      // individual pose: turned a little, leaning, tilted (hung by an ear / the head)
      yaw: (r() - 0.5) * 0.9,
      pitch: (r() - 0.5) * 0.24,
      roll: (r() - 0.5) * 0.12,
      sway: ROTARY.sway * (0.35 + 0.65 * r()),
      phase: r() * TAU,
      th: 0, // tangential swing (rad)
      thv: 0,
      ps: 0, // radial lean (rad)
      psv: 0,
      state: 'hang', // hang | fall | chute | door | collect | rim | shelf | empty | restock
      t: 0,
      anim: null,
      parts: [],
      scaleK: 1,
    };
    // every other plush hangs a little lower: neighbours do not touch
    p.hang = ROTARY.hangLength + (slot % 2) * ROTARY.stagger;
    p.len = ROTARY.clipLength + p.hang + p.top; // pivot (ring) -> plush centre
    p.colors = this.factory.colorsFor(type, p.palette);
    p.parts = this.factory.allocate(type, this.lod, p.colors);
    return p;
  }

  _rand(seed) {
    let s = Math.floor(Math.abs(seed) * 1e4) >>> 0 || 1;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  slotAngle(i, ringAngle = this.ringAngle) {
    return ringAngle + (i / ROTARY.clips) * TAU;
  }

  /** Machine-local matrix of a hanging plush (ring angle, swing, pose). */
  _hangMatrix(p, out, ringAngle = this.ringAngle, swing = 0) {
    const phi = this.slotAngle(p.slot, ringAngle);
    const R = ROTARY.radius;
    const th = p.th + swing;
    _p.set(Math.sin(phi) * R, ROTARY.ringY - ROTARY.clipLength, Math.cos(phi) * R);
    out.makeRotationY(phi + p.yaw * 0.6);
    out.setPosition(_p);
    _m2.makeRotationZ(th); // tangential swing
    out.multiply(_m2);
    _m2.makeRotationX(-p.ps);
    out.multiply(_m2);
    _e.set(p.pitch, 0, p.roll, 'XYZ');
    _m2.makeRotationFromEuler(_e);
    out.multiply(_m2);
    _m2.makeTranslation(0, -(p.hang + p.top), 0);
    out.multiply(_m2);
    _m2.makeScale(p.size * p.scaleK, p.size * p.scaleK, p.size * p.scaleK);
    out.multiply(_m2);
    return out;
  }

  _ambient(p) {
    // steady side-to-side swing (ring vibration), smaller while the ring is still
    const k = this.omega > 0.05 ? 1 : 0.45;
    return ((p.sway * k) / p.len) * Math.sin(this.time * Math.sqrt(G / p.len) + p.phase);
  }

  /** Plush centre (machine-local) as drawn right now. */
  plushCentre(p, out = new THREE.Vector3()) {
    this._hangMatrix(p, _m, this.ringAngle, this._ambient(p));
    return out.setFromMatrixPosition(_m);
  }

  // ------------------------------------------------------------ game
  insertCoin() {
    if (this.credits >= ROTARY.maxCredits) return false;
    this.credits++;
    this.emit('coin');
    if (this.state === RS.IDLE) this._startRound();
    return true;
  }

  get canReplay() {
    return this.state === RS.IDLE && this.credits === 0 && this.plays > 0;
  }

  setDifficulty(key) {
    if (!ROTARY.difficulty[key]) return false;
    if (this.state !== RS.IDLE) {
      this.pendingDifficulty = key;
      return 'next';
    }
    this.difficulty = key;
    this.pendingDifficulty = null;
    this.windows = rotaryWindows(key);
    this._setGateWidth(this.windows.gate);
    return true;
  }

  cycleDifficulty() {
    const keys = Object.keys(ROTARY.difficulty);
    const cur = this.pendingDifficulty || this.difficulty;
    const next = keys[(keys.indexOf(cur) + 1) % keys.length];
    const r = this.setDifficulty(next);
    return { key: next, applied: r === true };
  }

  _setGateWidth(gate, instant = false) {
    this.gateTarget = gate;
    if (instant) this.gateNow = gate;
  }

  _startRound() {
    if (this.credits <= 0) return;
    this.credits--;
    this.plays++;
    this.result = null;
    this._set(RS.SPINUP);
    this.spinFrom = this.omega;
    this.timer = ROTARY.aimTime;
    this._pickTarget();
    this.ledMode = 'spin';
    this.emit('start');
    this.emit('motor', 'move');
  }

  _set(s) {
    this.state = s;
    this.stateTime = 0;
  }

  _hanging() {
    return this.slots.filter((p) => p.state === 'hang');
  }

  /** Target: a hanging plush well before the zone (time to watch it come round). */
  _pickTarget() {
    const list = this._hanging();
    if (!list.length) {
      this.target = -1;
      return;
    }
    let best = null;
    let bestScore = -Infinity;
    for (const p of list) {
      // angle still to travel to the zone, 0..2π
      const togo = (((-this.slotAngle(p.slot)) % TAU) + TAU) % TAU;
      const score = -Math.abs(togo - Math.PI * 1.1) + ((p.slot * 37 + this.plays * 11) % 7) * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
    this.target = best.slot;
  }

  cycleTarget(dir) {
    if (this.state !== RS.AIM && this.state !== RS.SPINUP) return false;
    const N = ROTARY.clips;
    for (let k = 1; k <= N; k++) {
      const i = (((this.target + dir * k) % N) + N) % N;
      if (this.slots[i].state === 'hang') {
        this.target = i;
        this.emit('target', this.slots[i]);
        return true;
      }
    }
    return false;
  }

  /** Ring angle at a wall-clock time (ms), from the last update (constant speed while aiming). */
  ringAngleAt(wallMs) {
    const dt = THREE.MathUtils.clamp((wallMs - this.lastWall) / 1000, -0.1, 0.1);
    return this.ringAngle + this.omega * dt;
  }

  /** Angle error (rad) of slot i at a ring angle: target angle - zone angle (0 = front). */
  angleError(i, ringAngle = this.ringAngle) {
    return wrap(this.slotAngle(i, ringAngle));
  }

  grade(errDeg) {
    const a = Math.abs(errDeg);
    const W = this.windows;
    if (a <= W.perfect) return 'PERFECT';
    if (a <= W.great) return 'GREAT';
    if (a <= W.good) return 'GOOD';
    return 'MISS';
  }

  /**
   * PUSH. pressMs: when the key / touch went down (performance.now() clock).
   * Returns the judgement, or null if there is nothing to push right now.
   */
  push(pressMs = performance.now()) {
    if (this.state !== RS.AIM) return null;
    if (this.slots[this.target]?.state !== 'hang') this._pickTarget();
    if (this.target < 0) return null;
    this.pushAnim = 0.0001;
    this.buttonGlow = 1;
    const p = this.slots[this.target];
    const ringAt = this.ringAngleAt(pressMs);
    const err = this.angleError(this.target, ringAt);
    const errDeg = (err * 180) / Math.PI;
    const grade = this.grade(errDeg);
    const contact = grade !== 'MISS';
    // where the plush really is at that moment (ring angle + its swing)
    this._hangMatrix(p, _m, ringAt, this._ambient(p));
    const centre = new THREE.Vector3().setFromMatrixPosition(_m);
    const offset = centre.x; // across the chute (tangent at the zone)
    const success = contact && Math.abs(offset) <= this.windows.gate;
    const rec = {
      machine: this.name,
      difficulty: this.difficulty,
      grade,
      errDeg,
      contact,
      success,
      offset,
      gate: this.windows.gate,
      plush: p.type,
      emoji: p.info.emoji,
      name: p.info.name,
      speed: this.omega,
      at: Date.now(),
    };
    this.result = rec;
    this.history.push(rec);
    if (this.history.length > 50) this.history.shift();
    if (contact) this._release(p, ringAt, success);
    else if (Math.abs(errDeg) < this.windows.good + 8) p.thv += Math.sign(errDeg || 1) * -1.6; // the paddle brushes it
    this._set(RS.RESOLVE);
    this.spinFrom = this.omega;
    this.ledMode = success ? 'win' : 'lose';
    this.ledTime = 0;
    this.emit('push', rec);
    this.emit('judge', rec);
    return rec;
  }

  _timeout() {
    const rec = { machine: this.name, difficulty: this.difficulty, grade: 'MISS', errDeg: 0, contact: false, success: false, timeout: true, plush: this.slots[this.target]?.type, at: Date.now() };
    this.result = rec;
    this.history.push(rec);
    this._set(RS.RESOLVE);
    this.spinFrom = this.omega;
    this.ledMode = 'lose';
    this.ledTime = 0;
    this.emit('judge', rec);
  }

  _release(p, ringAt, success) {
    this._hangMatrix(p, _m, ringAt, this._ambient(p));
    const from = new THREE.Vector3();
    const q = new THREE.Quaternion();
    _m.decompose(from, q, _s);
    const F = ROTARY.floorY;
    const land = new THREE.Vector3(from.x, F + p.top * 0.6, THREE.MathUtils.clamp(from.z, this.chute.z - 0.05, this.chute.z + 0.05));
    p.state = success ? 'fall' : 'rim';
    p.t = 0;
    const side = Math.sign(from.x) || 1;
    p.anim = {
      from,
      q0: q,
      land,
      side,
      spin: (side * 2.5 + (p.slot % 3) - 1) * 1.0,
      // a miss tips over the gate edge and settles on the floor beside the chute
      rim: new THREE.Vector3(side * (this.windows.gate + 0.01), F + 0.07 + p.top * 0.5, this.chute.z),
      rest: new THREE.Vector3(side * (this.chute.open + 0.06 + p.top * 0.4), F + p.top * 0.55, this.chute.z - 0.03),
    };
    if (this.target === p.slot) this.targetMark.visible = false;
    this.emit('release', { success });
  }

  // ------------------------------------------------------------ per frame
  update(dt, near = true) {
    this.time += dt;
    this.stateTime += dt;
    this.ledTime += dt;
    const sp = this.windows.speed;
    // ring speed: ramp up, hold (constant while aiming), ramp down
    if (this.state === RS.SPINUP) {
      const k = smooth(this.stateTime / ROTARY.spinUp);
      const w = this.spinFrom + (sp - this.spinFrom) * k;
      this.alpha = (w - this.omega) / Math.max(dt, 1e-4);
      this.omega = w;
      if (this.stateTime >= ROTARY.spinUp) {
        this.omega = sp;
        this._set(RS.AIM);
        this.timer = ROTARY.aimTime;
        if (this.slots[this.target]?.state !== 'hang') this._pickTarget();
      }
    } else if (this.state === RS.AIM) {
      this.alpha = 0;
      this.omega = sp;
      this.timer -= dt;
      if (this.timer <= 0) this._timeout();
    } else if (this.state === RS.RESOLVE) {
      const k = smooth(this.stateTime / ROTARY.spinDown);
      const w = this.spinFrom * (1 - k);
      this.alpha = (w - this.omega) / Math.max(dt, 1e-4);
      this.omega = w;
      const busy = this.slots.some((p) => p.state === 'fall' || p.state === 'chute' || p.state === 'door' || p.state === 'collect' || p.state === 'rim');
      if (this.stateTime >= Math.max(ROTARY.spinDown, 1.6) && !busy) this._endRound();
    } else {
      this.alpha = 0;
      this.omega = 0;
    }
    this.ringAngle = (this.ringAngle + this.omega * dt) % TAU;
    this.lastWall = performance.now();

    // gate flaps follow the difficulty
    if (this.gateNow !== this.gateTarget) {
      const d = this.gateTarget - this.gateNow;
      this.gateNow += Math.sign(d) * Math.min(Math.abs(d), dt * 0.08);
    }
    for (const f of this.flaps) f.position.x = f.userData.side * (this.gateNow + 0.004);

    // prizes: swing physics, fall / chute / door animations, restock
    for (const p of this.slots) this._stepPlush(p, dt, near);

    // pusher, button, door, LEDs, confetti
    if (this.pushAnim > 0) {
      this.pushAnim += dt;
      if (this.pushAnim > 0.45) this.pushAnim = 0;
    }
    const swing = this.pushAnim > 0 ? Math.sin(Math.min(1, this.pushAnim / 0.45) * Math.PI) : 0;
    this.pusher.position.z = 0.17 + 0.13 * swing; // the plunger shoots out to the ring
    const press = this.pushAnim > 0 ? Math.max(0, 1 - Math.abs(this.pushAnim - 0.08) / 0.12) : 0;
    this.button.position.y = this.buttonPos.y - 0.018 * Math.min(1, press * 1.4);
    this.buttonGlow = Math.max(0, this.buttonGlow - dt * 2.2);
    this.door.rotation.x = -this.doorOpen * 0.9;
    this._leds(dt);
    this._confettiStep(dt);
    this.ring.rotation.y = this.ringAngle;
    const t = this.slots[this.target];
    this.targetMark.visible = !!t && t.state === 'hang' && (this.state === RS.SPINUP || this.state === RS.AIM);
    if (this.targetMark.visible) {
      const a = (t.slot / ROTARY.clips) * TAU;
      this.targetMark.position.set(Math.sin(a) * ROTARY.radius, ROTARY.ringY - 0.018, Math.cos(a) * ROTARY.radius);
      this.targetMark.scale.setScalar(1 + 0.25 * Math.sin(this.time * 9));
      this.targetArrow.position.set(Math.sin(a) * ROTARY.radius, ROTARY.ringY + 0.08 + 0.015 * Math.sin(this.time * 6), Math.cos(a) * ROTARY.radius);
      this.targetArrow.rotation.y = this.time * 3;
    }
    this.targetArrow.visible = this.targetMark.visible;
    this._frame++;
    // matrices: every frame close by, every 3rd frame far away, none when hidden
    if (this.lod !== 'off' && (near || this._frame % 3 === 0)) this._syncAll();
  }

  _endRound() {
    this.emit('motor', null);
    if (this.pendingDifficulty) {
      const k = this.pendingDifficulty;
      this.pendingDifficulty = null;
      this._set(RS.IDLE);
      this.setDifficulty(k);
    }
    this._set(RS.IDLE);
    this.ledMode = 'attract';
    this.emit('end', this.result);
    if (this.credits > 0) this._startRound();
  }

  _stepPlush(p, dt, near) {
    p.t += dt;
    const F = ROTARY.floorY;
    if (p.state === 'hang') {
      if (!near) return;
      // pendulum on the clip: driven by the ring's tangential acceleration and
      // leaning out with the centripetal acceleration
      const h = Math.min(dt, 1 / 30);
      const w2 = G / p.len;
      const at = this.alpha * ROTARY.radius;
      p.thv += (-w2 * Math.sin(p.th) - 2.2 * p.thv - (at / p.len) * Math.cos(p.th)) * h;
      p.th += p.thv * h;
      const lean = Math.atan((this.omega * this.omega * ROTARY.radius) / G);
      p.psv += (-w2 * (p.ps - lean) - 2.6 * p.psv) * h;
      p.ps += p.psv * h;
      return;
    }
    const a = p.anim;
    if (p.state === 'fall') {
      const T = 0.34;
      const k = Math.min(1, p.t / T);
      a.pos = (a.pos || new THREE.Vector3()).lerpVectors(a.from, a.land, k * k);
      a.rot = k * 1.4;
      if (k >= 1) {
        p.state = 'chute';
        p.t = 0;
        this.emit('drop');
      }
    } else if (p.state === 'chute') {
      const k = Math.min(1, p.t / 0.32);
      a.pos.set(a.land.x * (1 - k), F - 0.05 - k * 0.35, this.chute.z);
      a.rot = 1.4 + k * 1.5;
      if (k >= 1) {
        p.state = 'door';
        p.t = 0;
        this.doorOpen = 1;
        this.emit('door', p);
      }
    } else if (p.state === 'door') {
      const k = smooth(Math.min(1, p.t / 0.5));
      a.pos.set(0, 0.24 + p.top * 0.4, 0.36 + k * 0.2);
      a.rot = 2.9 + k * 0.4;
      a.door = true;
      if (p.t > 1.3) {
        p.state = 'collect';
        p.t = 0;
        this._burst(a.pos);
        this.emit('prize', p);
      }
    } else if (p.state === 'collect') {
      const k = Math.min(1, p.t / 0.6);
      a.pos.set(0, 0.24 + p.top * 0.4 + k * 0.9, 0.56 + k * 0.5);
      p.scaleK = 1 - smooth(k);
      this.doorOpen = Math.max(0, 1 - k * 2);
      if (k >= 1) this._empty(p);
    } else if (p.state === 'rim') {
      const T1 = 0.3;
      if (p.t < T1) {
        const k = p.t / T1;
        a.pos = (a.pos || new THREE.Vector3()).lerpVectors(a.from, a.rim, k * k);
        a.rot = k * 0.8;
        if (!a.hit && k > 0.95) {
          a.hit = true;
          this.emit('rimHit', p);
        }
      } else {
        const k = Math.min(1, (p.t - T1) / 0.5);
        a.pos.lerpVectors(a.rim, a.rest, smooth(k));
        a.lie = smooth(k);
        a.pos.y += Math.sin(k * Math.PI) * 0.05;
        a.rot = 0.8 + smooth(k) * 0.8;
        if (k >= 1) {
          p.state = 'shelf';
          p.t = 0;
        }
      }
    } else if (p.state === 'shelf') {
      if (p.t > ROTARY.restockDelay && this.state === RS.IDLE) {
        // staff re-hangs it on its clip
        p.state = 'restock';
        p.t = 0;
        p.th = p.thv = 0;
        p.anim = null;
      }
    } else if (p.state === 'empty') {
      if (p.t > ROTARY.restockDelay && (this.state === RS.IDLE || Math.abs(this.angleError(p.slot)) > 1.2)) {
        // a new plush on the empty clip
        const fresh = this._newPlush(p.slot, p.slot + this.plays * 17 + Math.floor(this.time));
        this.factory.release(p.parts);
        Object.assign(p, fresh, { state: 'restock', t: 0 });
      }
    } else if (p.state === 'restock') {
      const k = Math.min(1, p.t / 0.45);
      p.scaleK = smooth(k) * (1 + 0.15 * Math.sin(k * Math.PI));
      if (k >= 1) {
        p.scaleK = 1;
        p.state = 'hang';
      }
    }
  }

  _empty(p) {
    p.state = 'empty';
    p.t = 0;
    p.scaleK = 1;
    this.factory.release(p.parts);
    p.parts = [];
    p.anim = null;
  }

  _plushMatrix(p, out) {
    if (p.state === 'hang' || p.state === 'restock') return this._hangMatrix(p, out, this.ringAngle, this._ambient(p));
    const a = p.anim;
    if (!a || !a.pos) return this._hangMatrix(p, out, this.ringAngle, 0);
    _q2.copy(a.q0);
    _q.setFromAxisAngle(_v.set(a.side * 0.3, 0.2, 1).normalize(), a.rot * (a.spin > 0 ? 1 : -1));
    _q2.premultiply(_q);
    if (p.state === 'door' || p.state === 'collect') _q2.setFromEuler(_e.set(-0.25, p.yaw, 0, 'XYZ')); // upright, facing the player
    if (p.state === 'shelf' || (p.state === 'rim' && a.lie > 0)) {
      // lying on its back beside the chute (blended in while it tumbles off the gate)
      _q.setFromEuler(_e.set(-Math.PI / 2 + 0.15, a.side * 0.7 + p.yaw, a.side * 0.3, 'XYZ'));
      if (p.state === 'shelf') _q2.copy(_q);
      else _q2.slerp(_q, a.lie);
    }
    const s = p.size * p.scaleK;
    return out.compose(a.pos, _q2, _s.set(s, s, s));
  }

  _syncAll(force = false) {
    const world = this.group.matrixWorld;
    for (const p of this.slots) {
      if (!p.parts.length) continue;
      if (!force && p.state === 'shelf' && p._synced) continue;
      this._plushMatrix(p, _m);
      _m.premultiply(world);
      for (const part of p.parts) part.pool.setMatrix(part.rec, _m);
      p._synced = p.state === 'shelf';
    }
  }

  setLod(lod) {
    if (lod === this.lod) return;
    this.lod = lod;
    for (const p of this.slots) {
      if (p.state === 'empty') continue;
      this.factory.release(p.parts);
      p.parts = this.factory.allocate(p.type, lod, p.colors);
      p._synced = false;
    }
    if (lod !== 'off') this._syncAll(true);
  }

  setVisible(on) {
    if (on === this.visible) return;
    this.visible = on;
    if (!on) this.setLod('off');
  }

  get shadowDirty() {
    if (this.shadowWarmup > 0) {
      this.shadowWarmup--;
      return true;
    }
    if (this.omega > 0.01 || this.state === RS.RESOLVE) return true;
    return this._frame % 6 === 0; // idle sway: refresh the shadow at ~10 Hz
  }

  // ------------------------------------------------------------ effects
  _leds(dt) {
    const P = this.palette;
    const t = this.ledTime;
    let k;
    _c.setHex(P.led);
    if (this.ledMode === 'win') {
      _c.setHSL((t * 0.9) % 1, 1, 0.55);
      k = 2.6 + Math.sin(t * 20) * 0.8;
      if (t > 3) this.ledMode = 'attract';
    } else if (this.ledMode === 'lose') {
      _c.setHex(0xff2a3a);
      k = Math.sin(t * 10) > 0 ? 2.2 : 0.25;
      if (t > 1.6) this.ledMode = 'attract';
    } else if (this.ledMode === 'spin') {
      k = 1.6 + Math.sin(this.ringAngle * 12) * 0.7;
    } else {
      k = 1.2 + Math.sin(this.time * 2.2) * 0.4;
    }
    this.ledMat.color.copy(_c).multiplyScalar(k * this.lighting.exteriorLed);
    // button: blinks while aiming, steady with a credit, dim otherwise; flash on press
    let b = 0.5;
    if (this.state === RS.AIM) b = Math.sin(this.time * 8) > 0 ? 2.4 : 1.2;
    else if (this.credits > 0 || this.canReplay) b = 1.6;
    b += this.buttonGlow * 1.8;
    this.buttonMat.color.setHex(P.button).multiplyScalar(b);
  }

  _burst(localPos) {
    const C = this.confetti;
    C.parts = [];
    const r = this._rand(this.plays * 3.7 + this.time);
    for (let i = 0; i < C.mesh.instanceMatrix.count; i++) {
      const a = r() * TAU;
      const up = 1.4 + r() * 1.6;
      C.parts.push({
        p: new THREE.Vector3(localPos.x + (r() - 0.5) * 0.2, localPos.y + 0.1, localPos.z + 0.1),
        v: new THREE.Vector3(Math.cos(a) * (0.4 + r() * 0.8), up, Math.abs(Math.sin(a)) * (0.5 + r()) + 0.3),
        r: new THREE.Euler(r() * 6, r() * 6, r() * 6),
        w: new THREE.Vector3(r() * 14 - 7, r() * 14 - 7, r() * 14 - 7),
      });
    }
    C.time = 0;
    C.mesh.count = C.parts.length;
    C.mesh.visible = true;
  }

  _confettiStep(dt) {
    const C = this.confetti;
    if (!C.mesh.visible) return;
    C.time += dt;
    for (let i = 0; i < C.parts.length; i++) {
      const c = C.parts[i];
      c.v.y -= 3.2 * dt; // paper: falls slowly
      c.v.multiplyScalar(1 - 1.6 * dt);
      c.p.addScaledVector(c.v, dt);
      if (c.p.y < 0.01) c.p.y = 0.01;
      c.r.x += c.w.x * dt;
      c.r.y += c.w.y * dt;
      c.r.z += c.w.z * dt;
      _m.compose(c.p, _q.setFromEuler(c.r), _s.set(1, 1, 1));
      C.mesh.setMatrixAt(i, _m);
    }
    C.mesh.instanceMatrix.needsUpdate = true;
    if (C.time > 2.6) {
      C.mesh.visible = false;
      C.mesh.count = 0;
    }
  }

  /** Where the player's hands and eyes go (world arrays, like ClawMachine.operatorTargets). */
  operatorTargets(out) {
    const b = this.toWorld(this.buttonPos.x, this.buttonPos.y + 0.03, this.buttonPos.z, _v);
    out.button = [b.x, b.y, b.z];
    const rest = this.toWorld(0.3, ROTARY.floorY + 0.02, 0.52, _v);
    out.stick = [rest.x, rest.y, rest.z];
    const c = this.toWorld(this.coinPos.x, this.coinPos.y, this.coinPos.z, _v);
    out.coin = [c.x, c.y, c.z];
    const t = this.slots[this.target];
    const lookAt = t && t.state === 'hang' ? this.plushCentre(t, _p) : _p.set(0, ROTARY.ringY - 0.2, ROTARY.radius);
    const l = this.toWorld(lookAt.x, lookAt.y, lookAt.z, _v);
    out.look = [l.x, l.y, l.z];
    out.pressing = this.pushAnim > 0 && this.pushAnim < 0.25;
    const f = this.facing;
    out.face = Math.atan2(-f.x, -f.z);
    return out;
  }
}

// Camera poses at this machine (machine-local: position, look-at)
const ROTARY_VIEWS = [
  { name: '정면', pos: [0.0, 1.6, 1.38], look: [0.0, 1.4, 0.05] },
  { name: '위', pos: [0.0, 2.08, 0.98], look: [0.0, 1.42, 0.12] },
  { name: '플레이어', pos: [0.6, 1.9, 2.5], look: [-0.05, 1.3, 0.3], showsPlayer: true },
];
const DOOR_VIEW = { name: '배출구', pos: [0.08, 1.2, 1.3], look: [0.0, 0.5, 0.35] };
export { GRADE_TEXT };
