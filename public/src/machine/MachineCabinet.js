import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Mat } from '../graphics/Materials.js';
import {
  machineFloorTexture,
  backdropTexture,
  neonTexture,
  labelTexture,
  decalTexture,
  grilleTexture,
  woodTexture,
  blobTexture,
  fillerTexture,
  stripeTexture,
  scallopTexture,
  trackTexture,
} from '../graphics/Textures.js';
import { GROUPS } from '../physics/Physics.js';
import { DIM } from './dimensions.js';

const RAMP_ANGLE = Math.PI / 4;
const RAMP = { half: [0.15, 0.01, 0.26], pos: [-0.35, 0.3379, 0.3179] };

function roundedRectPath(path, x0, y0, x1, y1, r) {
  const a = Math.min(x0, x1);
  const b = Math.max(x0, x1);
  path.moveTo(a + r, y0);
  path.lineTo(b - r, y0);
  path.quadraticCurveTo(b, y0, b, y0 + r);
  path.lineTo(b, y1 - r);
  path.quadraticCurveTo(b, y1, b - r, y1);
  path.lineTo(a + r, y1);
  path.quadraticCurveTo(a, y1, a, y1 - r);
  path.lineTo(a, y0 + r);
  path.quadraticCurveTo(a, y0, a + r, y0);
  return path;
}

// Shared small geometries for instanced controls / bulbs / blobs
let G = null;
function shared() {
  if (G) return G;
  const blob = new THREE.PlaneGeometry(1, 1);
  blob.rotateX(-Math.PI / 2);
  G = {
    bulb: new THREE.SphereGeometry(0.011, 10, 8),
    shaft: new THREE.CylinderGeometry(0.006, 0.006, 0.075, 10).translate(0, 0.0375, 0),
    ball: new THREE.SphereGeometry(0.022, 20, 14).translate(0, 0.08, 0),
    button: new THREE.CylinderGeometry(0.036, 0.036, 0.022, 28),
    coinLed: new THREE.BoxGeometry(0.05, 0.006, 0.012),
    blob,
  };
  return G;
}
let blobMat = null;

/**
 * Static body of a claw machine (6 styles): cabinet, glass, header, controls,
 * prize chute, details - plus its static colliders. Built in machine-local
 * units; the machine group's uniform scale sizes it (colliders are scaled to
 * match). The prize hole can be on the left or right (`holeSide`).
 */
export class MachineCabinet {
  constructor({ group, physics, palette, spec, style, name, price, holeSide, pools, lighting }) {
    this.group = group;
    // 0.9: interior / exterior LED levels for this machine (machineLighting.js)
    this.light = lighting || { panel: 1, interiorLed: 1, exteriorLed: 1, spot: 1 };
    this.physics = physics;
    this.palette = palette;
    this.spec = spec;
    this.style = style;
    this.name = name;
    this.price = price;
    this.pools = pools;
    this.m = holeSide === 'right' ? -1 : 1; // mirror factor for asymmetric parts
    this.scale = group.scale.x;
    this.gold = !!palette.gold;
    this.paint = Mat.paint(palette.body);
    this.trim = this.gold ? Mat.goldChrome() : Mat.chrome();
    this.instances = [];
    this.visible = true;
    this.detailNear = true; // far machines (> 16 m) don't draw their marquee bulbs
    this.detached = false;
    this.keyStyle = style === 'key'; // pink "mini" key machine

    this._lowerCabinet();
    this._frontDetails();
    this._playField();
    this._chute();
    this._glassBox();
    this._header();
    this._rails();
    this._controls();
    this._lightAnchor();
    if (this.keyStyle) this._awning();
    if (spec.pedestal) this._pedestal();
    this._blob();
    this._colliders();
    this._writeStaticInstances();
    // moving nodes keep updating every frame; static helper nodes leave the scene graph
    this.stick.userData.dynamic = true;
    this.button.userData.dynamic = true;
    this.setDetached(true);
  }

  /**
   * Static instance helpers (bulbs, coin LED, blob) only provide a matrix once:
   * take them out of the scene graph so the renderer never walks them.
   */
  setDetached(on) {
    if (on === this.detached) return;
    this.detached = on;
    for (const e of this.instances) {
      if (e.node === this.stick || e.node === this.button) continue;
      if (on && e.node.parent) {
        e.parent = e.node.parent;
        e.parent.remove(e.node);
      } else if (!on && e.parent) {
        e.parent.add(e.node);
      }
    }
  }

  X(x) {
    return x * this.m;
  }

  add(mesh, { cast = false, receive = true } = {}) {
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    this.group.add(mesh);
    return mesh;
  }

  box(w, h, d, mat, x, y, z, opts) {
    const m = this.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), opts);
    m.position.set(x, y, z);
    return m;
  }

  rbox(w, h, d, r, mat, x, y, z, opts) {
    const m = this.add(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, Math.min(w, h, d) / 2 - 1e-4)), mat), opts);
    m.position.set(x, y, z);
    return m;
  }

  /** Instance in a shared pool attached to a local transform node. */
  inst(key, geo, mat, node, color, opts = {}) {
    const pool = this.pools.get('cab|' + key, geo, mat, { capacity: 64, castShadow: false, ...opts });
    const rec = pool.add(null, color);
    const entry = { node, pool, rec, color: color.clone(), kind: key };
    this.instances.push(entry);
    return entry;
  }

  _syncInstances() {
    for (const e of this.instances) {
      const want = this.visible && (e.kind !== 'bulb' || this.detailNear);
      if (want && !e.rec) e.rec = e.pool.add(e.node.matrixWorld, e.color);
      else if (!want && e.rec) {
        e.pool.remove(e.rec);
        e.rec = null;
      }
    }
  }

  /** Off-screen: release the instanced bits (bulbs, stick, button, blob). */
  setVisible(on) {
    if (on === this.visible) return;
    this.visible = on;
    this._syncInstances();
  }

  /** Far away the marquee bulbs are a pixel or two: not drawn. */
  setFarDetail(far) {
    const near = !far;
    if (near === this.detailNear) return;
    this.detailNear = near;
    this._syncInstances();
  }

  _writeStaticInstances() {
    this.group.updateWorldMatrix(true, true);
    for (const e of this.instances) e.pool.setMatrix(e.rec, e.node.matrixWorld);
  }

  // ------------------------------------------------------------- lower body
  _lowerCabinet() {
    const hw = DIM.halfWidth;
    const hd = DIM.halfDepth;
    const top = DIM.baseHeight;
    const sideH = top - 0.07;
    const P = this.palette;

    // Base with rubber bumper and LED kick light
    this.rbox(hw * 2 - 0.04, 0.07, hd * 2 - 0.04, 0.01, Mat.blackPlastic(), 0, 0.035, 0);
    this.rbox(hw * 2 + 0.01, 0.03, hd * 2 + 0.01, 0.012, Mat.rubber(), 0, 0.075, 0);
    this.box(hw * 2 - 0.08, 0.012, 0.01, this.ledOut(P.led, 3), 0, 0.04, hd - 0.015);

    for (const sx of [-1, 1]) {
      this.rbox(0.03, sideH, hd * 2, 0.012, this.paint, sx * (hw - 0.015), 0.07 + sideH / 2, 0);
      this.box(0.012, sideH - 0.06, 0.012, this.ledOut(P.accent, 2.6), sx * hw, 0.07 + sideH / 2, hd - 0.02);
      // vent slots
      for (let i = 0; i < 5; i++) this.box(0.004, 0.012, 0.16, Mat.matteBlack(), sx * (hw + 0.001), 0.2 + i * 0.03, -0.25);
      // Name decal: alpha-tested (opaque pass) so it merges with other static parts
      const decal = new THREE.Mesh(
        new THREE.PlaneGeometry(0.75, 0.19),
        new THREE.MeshStandardMaterial({ map: decalTexture(this.name, '#ffffff', P.decalCss), alphaTest: 0.5, roughness: 0.3 }),
      );
      decal.position.set(sx * (hw + 0.002), 0.52, 0.03);
      decal.rotation.y = (sx * Math.PI) / 2;
      this.add(decal);
    }
    this.box(hw * 2 - 0.06, sideH, 0.02, this.paint, 0, 0.07 + sideH / 2, -hd + 0.01);

    // Front panel with the prize door opening (mirrored with the hole)
    const shape = roundedRectPath(new THREE.Shape(), -hw + 0.03, 0.07, hw - 0.03, top, 0.005);
    shape.holes.push(roundedRectPath(new THREE.Path(), this.X(-0.49), 0.12, this.X(-0.21), 0.42, 0.03));
    const front = this.add(new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.02, bevelEnabled: false, curveSegments: 6 }), this.paint));
    front.position.z = hd - 0.02;

    const ring = roundedRectPath(new THREE.Shape(), this.X(-0.505), 0.105, this.X(-0.195), 0.435, 0.04);
    ring.holes.push(roundedRectPath(new THREE.Path(), this.X(-0.49), 0.12, this.X(-0.21), 0.42, 0.03));
    const ringMesh = this.add(new THREE.Mesh(new THREE.ExtrudeGeometry(ring, { depth: 0.012, bevelEnabled: false, curveSegments: 6 }), this.trim));
    ringMesh.position.z = hd - 0.004;
    const prize = new THREE.Mesh(
      new THREE.PlaneGeometry(0.26, 0.065),
      new THREE.MeshBasicMaterial({
        map: labelTexture('PRIZE', { bg: '#0b0712', fg: P.accentCss, font: '900 48px "Arial Black", sans-serif', width: 256, height: 64 }),
        color: new THREE.Color(1.6, 1.6, 1.6),
      }),
    );
    prize.position.set(this.X(-0.35), 0.49, hd + 0.001);
    this.add(prize);

    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const t = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, sideH, 10), this.trim));
        t.position.set(sx * (hw - 0.002), 0.07 + sideH / 2, sz * (hd - 0.002));
      }
    }
  }

  /** Coin door, speaker grille, price plate - the stuff real cabinets have. */
  _frontDetails() {
    const hd = DIM.halfDepth;
    const z = hd + 0.004;
    // Coin door
    const cx = this.X(0.27);
    this.rbox(0.3, 0.34, 0.014, 0.01, Mat.anodizedBlack(), cx, 0.33, z);
    for (const dx of [-0.06, 0.06]) {
      this.rbox(0.07, 0.09, 0.01, 0.006, this.trim, cx + dx, 0.41, z + 0.008);
      this.box(0.006, 0.04, 0.004, Mat.matteBlack(), cx + dx, 0.41, z + 0.014);
    }
    const lock = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.012, 16), this.trim));
    lock.rotation.x = Math.PI / 2;
    lock.position.set(cx, 0.24, z + 0.01);
    // Speaker grille
    const grille = new THREE.Mesh(
      new THREE.CircleGeometry(0.055, 28),
      new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.5, metalness: 0.6, alphaMap: grilleTexture(), alphaTest: 0.5 }),
    );
    grille.position.set(this.X(0.27), 0.64, z + 0.001);
    this.add(grille);
    const gr = this.add(new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.005, 8, 32), this.trim));
    gr.position.set(this.X(0.27), 0.64, z + 0.002);
    const backing = this.add(new THREE.Mesh(new THREE.CircleGeometry(0.055, 28), Mat.matteBlack()));
    backing.position.set(this.X(0.27), 0.64, z - 0.001);
  }

  _playField() {
    const h = DIM.hole;
    const hx0 = Math.min(this.X(h.xMin), this.X(h.xMax));
    const hx1 = Math.max(this.X(h.xMin), this.X(h.xMax));
    const shape = new THREE.Shape();
    const x0 = -DIM.halfWidth + 0.01;
    const x1 = DIM.halfWidth - 0.01;
    const z0 = -DIM.halfDepth + 0.01;
    const z1 = DIM.halfDepth;
    shape.moveTo(x0, -z1);
    shape.lineTo(x1, -z1);
    shape.lineTo(x1, -z0);
    shape.lineTo(x0, -z0);
    shape.lineTo(x0, -z1);
    const hole = new THREE.Path();
    hole.moveTo(hx0, -h.zMax);
    hole.lineTo(hx0, -h.zMin);
    hole.lineTo(hx1, -h.zMin);
    hole.lineTo(hx1, -h.zMax);
    hole.lineTo(hx0, -h.zMax);
    shape.holes.push(hole);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    let mat;
    if (this.keyStyle) mat = new THREE.MeshStandardMaterial({ map: fillerTexture(), roughness: 0.9 });
    else if (this.style === 'premium') mat = Mat.velvet(new THREE.Color(this.palette.floorB).getHex());
    else if (this.style === 'box') mat = new THREE.MeshStandardMaterial({ map: woodTexture('#8a5e3c'), roughness: 0.6 });
    else mat = new THREE.MeshStandardMaterial({ map: machineFloorTexture(this.palette), roughness: 0.55 });
    const deck = this.add(new THREE.Mesh(geo, mat));
    deck.position.y = DIM.baseHeight - 0.03;

    // Barrier around the hole + rails + GOAL sign
    const bh = DIM.barrierHeight;
    const acrylic = Mat.acrylic(0xe6f6ff, 0.2);
    const innerX = this.X(h.xMax); // side of the hole facing the play field
    const b1 = this.add(new THREE.Mesh(new THREE.BoxGeometry(0.008, bh, h.zMax - h.zMin), acrylic), { receive: false });
    b1.position.set(innerX + this.m * 0.004, DIM.baseHeight + bh / 2, (h.zMin + h.zMax) / 2);
    const b2 = this.add(new THREE.Mesh(new THREE.BoxGeometry(h.xMax - h.xMin, bh, 0.008), acrylic), { receive: false });
    b2.position.set(this.X(-0.35), DIM.baseHeight + bh / 2, h.zMin - 0.004);
    const railMat = this.gold ? Mat.goldChrome() : Mat.plasticGloss(this.palette.body);
    this.box(0.014, 0.01, h.zMax - h.zMin + 0.01, railMat, innerX + this.m * 0.004, DIM.baseHeight + bh, (h.zMin + h.zMax) / 2);
    this.box(h.xMax - h.xMin + 0.01, 0.01, 0.014, railMat, this.X(-0.35), DIM.baseHeight + bh, h.zMin - 0.004);
    const goal = this.keyStyle
      ? new THREE.Mesh(
          // Like the real machines: the prize only counts once it is fully inside
          new THREE.PlaneGeometry(0.27, 0.07),
          new THREE.MeshBasicMaterial({
            map: labelTexture('열쇠가 투입구에 완전히 들어가야 인정됩니다', { bg: '#ffd400', fg: '#141414', font: '800 30px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', width: 512, height: 96, border: '#141414' }),
            color: new THREE.Color(1.2, 1.2, 1.2),
          }),
        )
      : new THREE.Mesh(
          new THREE.PlaneGeometry(0.16, 0.045),
          new THREE.MeshBasicMaterial({
            map: labelTexture('GOAL', { bg: '#ffffff', fg: '#ff2f7d', font: '900 46px "Arial Black", sans-serif', width: 256, height: 72 }),
            color: new THREE.Color(1.4, 1.4, 1.4),
          }),
        );
    goal.position.set(this.X(-0.35), DIM.baseHeight + bh * (this.keyStyle ? 0.5 : 0.62), h.zMin + 0.001);
    this.add(goal);
  }

  _chute() {
    const liner = this.add(
      new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.75, 0.33), new THREE.MeshStandardMaterial({ color: 0x15121c, roughness: 0.8, side: THREE.BackSide })),
    );
    liner.position.set(this.X(-0.35), 0.475, 0.315);
    const ramp = this.add(new THREE.Mesh(new THREE.BoxGeometry(RAMP.half[0] * 2, RAMP.half[1] * 2, RAMP.half[2] * 2), Mat.brushedSteel()));
    ramp.position.set(this.X(RAMP.pos[0]), RAMP.pos[1], RAMP.pos[2]);
    ramp.rotation.x = RAMP_ANGLE;
    const flap = this.add(new THREE.Mesh(new THREE.PlaneGeometry(0.29, 0.31), Mat.acrylic(0xf4f9ff, 0.16)), { receive: false });
    flap.position.set(this.X(-0.35), 0.265, DIM.halfDepth + 0.006);
    const hinge = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 10), this.trim));
    hinge.rotation.z = Math.PI / 2;
    hinge.position.set(this.X(-0.35), 0.418, DIM.halfDepth + 0.008);
  }

  // ------------------------------------------------------------- glass box
  _glassBox() {
    const y0 = DIM.baseHeight;
    const y1 = DIM.glassTop;
    const h = y1 - y0;
    const cy = (y0 + y1) / 2;
    const glass = Mat.glass();
    const front = this.add(new THREE.Mesh(new THREE.BoxGeometry(1.0, h - 0.01, 0.008), glass), { receive: false });
    front.position.set(0, cy, DIM.inner.z + 0.005);
    front.layers.set(1);
    for (const sx of [-1, 1]) {
      const side = this.add(new THREE.Mesh(new THREE.BoxGeometry(0.008, h - 0.01, 0.9), glass), { receive: false });
      side.position.set(sx * (DIM.inner.x + 0.005), cy, 0);
      side.layers.set(1);
    }
    // Faint green glass edges (what thick real glass looks like edge-on)
    const edgeMat = Mat.led(0x2a4a3a, 0.6);
    for (const y of [y0 + 0.02, y1 - 0.02]) this.box(1.0, 0.004, 0.009, edgeMat, 0, y, DIM.inner.z + 0.005);

    const backMat = this.style === 'premium' ? Mat.mirror() : new THREE.MeshStandardMaterial({ map: backdropTexture(this.palette), roughness: 0.45 });
    const backdrop = this.add(new THREE.Mesh(new THREE.PlaneGeometry(1.0, h), backMat));
    backdrop.position.set(0, cy, -DIM.inner.z - 0.002);
    this.box(1.08, h, 0.02, this.paint, 0, cy, -DIM.inner.z - 0.014);

    const postMat = this.trim;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) this.rbox(0.05, h, 0.05, 0.008, postMat, sx * 0.53, cy, sz * 0.48);
    for (const y of [y0 + 0.008, y1 - 0.006]) {
      this.box(1.06, 0.016, 0.016, this.trim, 0, y, DIM.inner.z + 0.014);
      for (const sx of [-1, 1]) this.box(0.016, 0.016, 0.94, this.trim, sx * (DIM.inner.x + 0.014), y, 0);
    }

    const ceil = this.add(new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.9), Mat.matteBlack()));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = y1 - 0.004;
    const lightPanel = this.add(new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.16), this.ledIn(0xffffff, 3.2, 'panel')), { receive: false });
    lightPanel.rotation.x = Math.PI / 2;
    lightPanel.position.set(0, y1 - 0.006, 0.34);
    this.box(0.98, 0.01, 0.01, this.ledIn(this.palette.led, 3.4), 0, y1 - 0.02, DIM.inner.z - 0.01);
    // Side LED strips inside the posts
    for (const sx of [-1, 1]) this.box(0.008, h - 0.06, 0.008, this.ledIn(this.palette.led, 2.6), sx * 0.495, cy, 0.44);
  }

  // ------------------------------------------------------------- header
  _header() {
    const hy0 = DIM.glassTop;
    const style = this.style;
    const P = this.palette;
    const tall = style === 'large' ? 0.5 : style === 'mini' ? 0.26 : style === 'key' ? 0.32 : 0.4;
    const hy1 = hy0 + tall;
    this.headerTop = hy1;
    const fz = DIM.halfDepth;

    if (style === 'mini') {
      // Rounded dome header
      this.rbox(1.12, tall, 1.02, 0.03, this.paint, 0, hy0 + tall / 2, 0);
      const dome = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 1.02, 32, 1, false, -Math.PI / 2, Math.PI), this.paint));
      dome.rotation.x = -Math.PI / 2; // bulge (+z of the half cylinder) points up
      dome.scale.set(1, 1, 0.5);
      dome.position.y = hy1;
      this.headerTop = hy1 + 0.28;
    } else {
      this.rbox(1.12, tall, 1.04, 0.03, this.paint, 0, hy0 + tall / 2, 0);
    }

    if (style === 'large') {
      // Arched lightbox on top
      const arch = new THREE.Shape();
      arch.moveTo(-0.56, 0);
      arch.lineTo(0.56, 0);
      arch.quadraticCurveTo(0.56, 0.24, 0, 0.26);
      arch.quadraticCurveTo(-0.56, 0.24, -0.56, 0);
      const a = this.add(new THREE.Mesh(new THREE.ExtrudeGeometry(arch, { depth: 0.24, bevelEnabled: false, curveSegments: 16 }), this.paint));
      a.position.set(0, hy1, fz - 0.24);
      const archFace = this.add(new THREE.Mesh(new THREE.ShapeGeometry(arch, 16), this.ledOut(P.accent, 1.3)), { receive: false });
      archFace.position.set(0, hy1, fz + 0.001);
      archFace.scale.set(0.9, 0.85, 1);
      this.headerTop = hy1 + 0.26;
      for (const sx of [-1, 1]) this.box(0.03, DIM.glassTop - 0.1, 0.03, this.ledOut(P.led, 2.8), sx * 0.575, 0.1 + (DIM.glassTop - 0.1) / 2, fz - 0.02);
    }
    if (style === 'twin') {
      this.box(1.13, 0.06, 1.05, Mat.plasticGloss(P.accent), 0, hy0 + 0.05, 0);
      for (const sx of [-1, 1]) {
        const eye = this.add(new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.01, 10, 28), this.ledOut(P.accent, 3)), { receive: false });
        eye.position.set(sx * 0.48, hy0 + tall * 0.58, fz + 0.012);
      }
    }
    if (style === 'box') {
      // Gift ribbon on the header + bow
      const ribbon = Mat.plasticGloss(P.accent);
      this.box(0.12, tall + 0.01, 1.05, ribbon, 0, hy0 + tall / 2, 0);
      for (const sx of [-1, 1]) {
        const bow = this.add(new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.03, 10, 24), ribbon));
        bow.position.set(sx * 0.08, hy1 + 0.07, 0);
        bow.rotation.set(0, Math.PI / 2, sx * 0.6);
      }
      this.headerTop = hy1 + 0.16;
    }
    if (style === 'premium') {
      for (const y of [hy0 + 0.01, hy1 - 0.01]) this.box(1.14, 0.02, 1.06, Mat.goldChrome(), 0, y, 0);
      // Crown ornament
      const crown = new THREE.Group();
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.06, 24, 1, true), Mat.goldChrome());
      crown.add(band);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.09, 10), Mat.goldChrome());
        spike.position.set(Math.cos(a) * 0.105, 0.07, Math.sin(a) * 0.105);
        crown.add(spike);
        const gem = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), Mat.led(0xff3d6a, 2));
        gem.position.set(Math.cos(a) * 0.115, 0.0, Math.sin(a) * 0.115);
        crown.add(gem);
      }
      crown.position.set(0, hy1 + 0.04, 0.1);
      this.group.add(crown);
      this.headerTop = hy1 + 0.16;
    }

    // Top light bar
    this.box(1.0, 0.025, 0.03, this.ledOut(0xffffff, 2.2), 0, hy1 + 0.015, fz - 0.01, { receive: false });
    this.box(1.06, 0.012, 0.012, this.ledOut(P.led, 3), 0, hy1 - 0.01, fz + 0.014, { receive: false });

    // Marquee: dark plate + neon name
    const my = hy0 + tall * 0.58;
    const mh = Math.min(0.22, tall * 0.55);
    // key machines: white neon straight on the pink panel (like the photo)
    this.rbox(0.94, mh + 0.02, 0.02, 0.008, this.keyStyle ? Mat.plasticGloss(0xff5fa8) : Mat.blackPlastic(), 0, my, fz + 0.014);
    const marquee = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, mh),
      new THREE.MeshBasicMaterial({
        map: neonTexture(this.name, { color: P.accentCss, font: '900 74px "Arial Black", Impact, sans-serif', width: 512, height: 128, tube: 5 }),
        transparent: true,
        depthWrite: false,
        color: new THREE.Color(2, 2, 2),
      }),
    );
    marquee.position.set(0, my, fz + 0.026);
    this.add(marquee, { receive: false });

    // Chasing bulbs (one shared InstancedMesh for every machine in the hall)
    const g = shared();
    const pts = [];
    const bx = 0.48;
    const b0 = my - mh / 2 - 0.012;
    const b1 = my + mh / 2 + 0.012;
    for (let i = 0; i <= 14; i++) pts.push([-bx + (i / 14) * bx * 2, b1]);
    for (let i = 1; i <= 2; i++) pts.push([bx, b1 - (i / 3) * (b1 - b0)]);
    for (let i = 14; i >= 0; i--) pts.push([-bx + (i / 14) * bx * 2, b0]);
    for (let i = 2; i >= 1; i--) pts.push([-bx, b1 - (i / 3) * (b1 - b0)]);
    this.bulbs = pts.map(([x, y]) => {
      const n = new THREE.Object3D();
      n.position.set(x, y, fz + 0.02);
      this.group.add(n);
      return this.inst('bulb', g.bulb, Mat.ledInst(), n, new THREE.Color(0.2, 0.15, 0.08));
    });
    this.bulbOn = new THREE.Color(3.0, 2.4, 1.3);
    this.bulbOff = new THREE.Color(0.22, 0.16, 0.09);
    this.bulbTimer = Math.random();
    this.bulbStep = 0;

    // Credit / time display
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 56;
    this.displayCanvas = c;
    this.displayTex = trackTexture(new THREE.CanvasTexture(c));
    // Seen up close and redrawn every second while playing: no mipmap chain
    // to rebuild on each update (and 25 % less memory)
    this.displayTex.generateMipmaps = false;
    this.displayTex.minFilter = THREE.LinearFilter;
    this.displayTex.colorSpace = THREE.SRGBColorSpace;
    const dy = hy0 + 0.055;
    const display = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.066), new THREE.MeshBasicMaterial({ map: this.displayTex, color: new THREE.Color(1.5, 1.5, 1.5) }));
    display.position.set(this.X(0.22), dy, fz + 0.014);
    display.userData.noBatch = true;
    this.add(display, { receive: false });
    this.box(0.32, 0.082, 0.01, Mat.blackPlastic(), this.X(0.22), dy, fz + 0.008);
    this.lastDisplay = '';
    this.setDisplay(0, null);
  }

  setDisplay(credits, time) {
    const key = credits + '|' + time;
    if (key === this.lastDisplay) return;
    this.lastDisplay = key;
    const ctx = this.displayCanvas.getContext('2d');
    ctx.fillStyle = '#080306';
    ctx.fillRect(0, 0, 256, 56);
    ctx.font = '700 13px monospace';
    ctx.fillStyle = '#7a3a2a';
    ctx.textBaseline = 'middle';
    ctx.fillText('CREDIT', 10, 13);
    ctx.fillText('TIME', 150, 13);
    ctx.font = '700 32px "Courier New", monospace';
    ctx.fillStyle = '#ff6a3d';
    ctx.fillText(String(credits).padStart(2, '0'), 14, 38);
    ctx.fillText(time === null ? '--' : String(time).padStart(2, '0'), 154, 38);
    this.displayTex.needsUpdate = true;
  }

  _rails() {
    for (const sx of [-1, 1]) {
      const rail = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.92, 12), this.trim));
      rail.rotation.x = Math.PI / 2;
      rail.position.set(sx * 0.47, DIM.railY, 0);
      for (const sz of [-1, 1]) this.box(0.03, 0.03, 0.025, Mat.anodizedBlack(), sx * 0.47, DIM.railY + 0.01, sz * 0.455);
    }
  }

  // ------------------------------------------------------------- controls
  _controls() {
    const hd = DIM.halfDepth;
    const xa = this.X(-0.15);
    const xb = this.X(DIM.halfWidth);
    const x0 = Math.min(xa, xb);
    const width = Math.abs(xb - xa);
    const profile = new THREE.Shape();
    profile.moveTo(-hd, 0.74);
    profile.lineTo(-0.68, 0.8);
    profile.lineTo(-0.68, 0.88);
    profile.lineTo(-hd, 0.96);
    profile.lineTo(-hd, 0.74);
    const geo = new THREE.ExtrudeGeometry(profile, { depth: width, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2 });
    const panelMat = this.keyStyle ? Mat.plasticGloss(this.palette.body) : this.gold ? Mat.anodizedBlack() : Mat.blackPlastic();
    const panel = this.add(new THREE.Mesh(geo, panelMat));
    panel.rotation.y = Math.PI / 2;
    panel.position.x = x0;
    this.box(width, 0.012, 0.012, this.trim, x0 + width / 2, 0.882, 0.686);
    this.box(width - 0.04, 0.01, 0.004, this.ledOut(this.palette.led, 3), x0 + width / 2, 0.84, 0.69, { receive: false });

    // Price plate on the panel front
    const price = new THREE.Mesh(
      new THREE.PlaneGeometry(0.18, 0.05),
      new THREE.MeshBasicMaterial({
        map: labelTexture(`1회 ${this.price}코인`, { bg: '#fff6d6', fg: '#1a1a1a', font: '800 38px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', width: 256, height: 72, border: '#d4a020' }),
      }),
    );
    price.position.set(this.X(0.0), 0.79, 0.665);
    price.rotation.x = -0.32;
    this.add(price);

    const slope = Math.atan2(0.08, 0.18);
    const surfaceY = (z) => 0.88 + (0.68 - z) * (0.08 / 0.18) + 0.008;
    const onTop = (x, z) => {
      const n = new THREE.Object3D();
      n.position.set(x, surfaceY(z), z);
      n.rotation.x = slope;
      this.group.add(n);
      return n;
    };
    const g = shared();

    // Joystick: static base + instanced stick
    const sb = onTop(this.X(0.06), 0.585);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.03, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), Mat.blackPlastic());
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.004, 28), Mat.brushedSteel());
    sb.add(dome, plate);
    this.stick = new THREE.Object3D();
    sb.add(this.stick);
    this.stickParts = [
      this.inst('stickShaft', g.shaft, Mat.metalInst(), this.stick, new THREE.Color(0.9, 0.91, 0.94)),
      // key machines: clear crystal ball (lavender tint)
      this.inst('stickBall', g.ball, Mat.glossInst(), this.stick, new THREE.Color(this.keyStyle ? 0xe6d9ff : this.gold ? 0xd4af37 : 0xe8183c)),
    ];

    // Drop button: static bezel + instanced glowing cap
    const bb = onTop(this.X(0.3), 0.585);
    bb.add(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.048, 0.014, 28), this.trim));
    this.button = new THREE.Object3D();
    this.button.position.y = 0.012;
    bb.add(this.button);
    this.buttonColor = new THREE.Color(this.palette.button);
    this.buttonPart = this.inst('button', g.button, Mat.ledInst(), this.button, this.buttonColor.clone().multiplyScalar(0.5));

    // Coin slot + blinking LED
    const cs = onTop(this.X(0.47), 0.6);
    cs.add(new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.008, 0.1, 2, 0.003), Mat.brushedSteel()));
    const slit = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.01, 0.04), Mat.matteBlack());
    slit.position.y = 0.002;
    cs.add(slit);
    const ledNode = new THREE.Object3D();
    ledNode.position.set(0, 0.004, 0.038);
    cs.add(ledNode);
    this.coinPart = this.inst('coinLed', g.coinLed, Mat.ledInst(), ledNode, new THREE.Color(1.2, 0.86, 0.24));
  }

  /** Where the hall's pooled interior spotlight goes when assigned here. */
  _lightAnchor() {
    this.lightPos = new THREE.Vector3(0, DIM.glassTop - 0.03, 0.05);
    this.lightTarget = new THREE.Vector3(0, DIM.baseHeight, -0.02);
  }

  /** Key machine: pink-and-white striped awning inside the top of the glass. */
  _awning() {
    const y = DIM.glassTop - 0.07;
    const z = DIM.inner.z - 0.05;
    const P = this.palette;
    const canopy = new THREE.Mesh(
      new THREE.BoxGeometry(0.98, 0.012, 0.11),
      new THREE.MeshStandardMaterial({ map: stripeTexture(P.accentCss2 ?? '#ff7fb8', '#ffffff', 10), roughness: 0.5 }),
    );
    canopy.position.set(0, y + 0.03, z);
    canopy.rotation.x = 0.35;
    this.add(canopy);
    const edge = new THREE.Mesh(
      new THREE.PlaneGeometry(0.98, 0.05),
      new THREE.MeshStandardMaterial({ map: scallopTexture(P.accentCss2 ?? '#ff7fb8', '#ffffff', 10), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5 }),
    );
    edge.position.set(0, y - 0.01, z + 0.05);
    this.add(edge);
    // pink corner posts inside the glass (the booth look)
    for (const sx of [-1, 1]) this.box(0.02, DIM.glassTop - DIM.baseHeight - 0.02, 0.02, Mat.plasticGloss(P.body), sx * 0.485, (DIM.glassTop + DIM.baseHeight) / 2, DIM.inner.z - 0.012);
  }

  _pedestal() {
    const ped = this.spec.pedestal / this.scale; // local units
    if (this.keyStyle) {
      // Key machines stand on a pink plinth with a white "mini" logo
      this.rbox(DIM.halfWidth * 2, ped, DIM.halfDepth * 2, 0.02, this.paint, 0, -ped / 2, 0);
      this.box(DIM.halfWidth * 2 - 0.06, 0.01, 0.01, this.ledOut(this.palette.led, 3), 0, -ped + 0.03, DIM.halfDepth + 0.004);
      const logo = new THREE.Mesh(
        new THREE.PlaneGeometry(0.42, 0.14),
        new THREE.MeshBasicMaterial({
          map: neonTexture('mini', { color: '#ffffff', font: '700 96px "Arial Rounded MT Bold", "Trebuchet MS", sans-serif', width: 512, height: 160, tube: 4 }),
          transparent: true,
          depthWrite: false,
          color: new THREE.Color(1.6, 1.6, 1.6),
        }),
      );
      logo.position.set(0, -ped / 2, DIM.halfDepth + 0.012);
      this.add(logo, { receive: false });
      this.pedestalLocal = ped;
      return;
    }
    // Mini machines stand on a chrome column so the play field is at eye level
    const col = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, ped, 24), this.trim));
    col.position.y = -ped / 2;
    const base = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.52, 0.05, 32), Mat.anodizedBlack()));
    base.position.y = -ped + 0.025;
    const ring = this.add(new THREE.Mesh(new THREE.TorusGeometry(0.51, 0.008, 6, 40), this.ledOut(this.palette.led, 2.6)));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -ped + 0.05;
    this.pedestalLocal = ped;
  }

  _blob() {
    if (!blobMat) blobMat = new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, opacity: 0.8, depthWrite: false, color: 0xffffff });
    const n = new THREE.Object3D();
    const ped = this.pedestalLocal ?? 0;
    n.position.set(0, -ped + 0.004 / this.scale, 0.08);
    n.scale.set(1.75, 1, 1.65);
    this.group.add(n);
    this.inst('blob', shared().blob, blobMat, n, new THREE.Color(1, 1, 1), { receiveShadow: false });
  }

  // ------------------------------------------------------------- physics
  _colliders() {
    const p = this.physics;
    const g = this.group;
    const s = this.scale;
    g.updateWorldMatrix(true, false);
    const body = p.createFixedBody(g.getWorldPosition(new THREE.Vector3()), g.getWorldQuaternion(new THREE.Quaternion()));
    this.body = body;
    const add = (half, pos, quat, groups, opts) =>
      p.addBox(body, half.map((v) => v * s), pos.map((v) => v * s), quat, groups, opts);

    const top = this.headerTop + 0.05;
    const ped = this.pedestalLocal ?? 0;
    add([DIM.halfWidth + 0.01, (top + ped) / 2, DIM.halfDepth + 0.01], [0, (top - ped) / 2, 0], null, GROUPS.shell);
    add([0.36, 0.49, 0.1], [this.X(0.21), 0.49, 0.59], null, GROUPS.shell);

    const inner = (half, pos, quat, opts) => add(half, pos, quat, GROUPS.inner, opts);
    const X = (x) => this.X(x);
    inner([0.35, 0.025, 0.45], [X(0.15), DIM.baseHeight - 0.025, 0], null, { friction: 0.7 });
    inner([0.15, 0.025, 0.3], [X(-0.35), DIM.baseHeight - 0.025, -0.15], null, { friction: 0.7 });
    const wy = (DIM.baseHeight + DIM.glassTop) / 2;
    const wh = (DIM.glassTop - DIM.baseHeight) / 2;
    inner([0.02, wh, 0.47], [0.52, wy, 0], null, { friction: 0.2 });
    inner([0.02, wh, 0.47], [-0.52, wy, 0], null, { friction: 0.2 });
    inner([0.54, wh, 0.02], [0, wy, -0.47], null, { friction: 0.2 });
    inner([0.54, wh, 0.02], [0, wy, 0.47], null, { friction: 0.2 });
    inner([0.54, 0.02, 0.49], [0, DIM.glassTop + 0.02, 0], null);
    const bh = DIM.barrierHeight / 2;
    inner([0.006, bh, 0.15], [X(-0.194), DIM.baseHeight + bh, 0.3], null, { friction: 0.3 });
    inner([0.15, bh, 0.006], [X(-0.35), DIM.baseHeight + bh, 0.144], null, { friction: 0.3 });
    inner([0.02, 0.38, 0.2], [X(-0.52), 0.48, 0.32], null, { friction: 0.1 });
    inner([0.02, 0.38, 0.2], [X(-0.18), 0.48, 0.32], null, { friction: 0.1 });
    inner([0.17, 0.38, 0.02], [X(-0.35), 0.48, 0.13], null, { friction: 0.1 });
    inner([0.17, 0.215, 0.02], [X(-0.35), 0.635, 0.47], null, { friction: 0.1 });
    inner([0.17, 0.16, 0.006], [X(-0.35), 0.26, DIM.halfDepth + 0.006], null, { friction: 0.3 });
    const rampQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), RAMP_ANGLE);
    inner(RAMP.half, [X(RAMP.pos[0]), RAMP.pos[1], RAMP.pos[2]], rampQ, { friction: 0.05, frictionMin: true });
  }

  /** LED inside the cabinet (0.9): scaled by this machine's interior level. */
  ledIn(color, intensity, kind = 'interior') {
    const k = kind === 'panel' ? this.light.panel : this.light.interiorLed;
    return Mat.led(color, Math.round(intensity * k * 100) / 100);
  }

  /** LED outside the cabinet (0.9). */
  ledOut(color, intensity) {
    return Mat.led(color, Math.round(intensity * this.light.exteriorLed * 100) / 100);
  }

  // ------------------------------------------------------------- animation
  /** Per-frame cabinet animation; `near` = worth animating (in view / close). */
  /** World positions of the joystick ball, the drop button cap and the coin slot (0.8, player hands). */
  controlPoints(out) {
    this.stick.updateWorldMatrix(true, false);
    this.button.updateWorldMatrix(true, false);
    this.coinPart.node.updateWorldMatrix(true, false);
    out.stick.set(0, 0.08, 0).applyMatrix4(this.stick.matrixWorld);
    out.button.set(0, 0.012, 0).applyMatrix4(this.button.matrixWorld);
    out.coin.set(0, 0, 0).applyMatrix4(this.coinPart.node.matrixWorld);
    return out;
  }

  update(dt, { state, credits, time, stickX, stickZ, pressed }, near) {
    if (!near || !this.visible) return;
    this.bulbTimer += dt;
    const interval = state === 'IDLE' ? 0.16 : 0.07;
    if (this.bulbTimer > interval) {
      this.bulbTimer = 0;
      this.bulbStep++;
      for (let i = 0; i < this.bulbs.length; i++) {
        const b = this.bulbs[i];
        if (b.rec) b.pool.setColor(b.rec, (i + this.bulbStep) % 3 === 0 ? this.bulbOn : this.bulbOff);
      }
    }

    // Joystick tilt
    const tx = stickZ * 0.35;
    const tz = -stickX * 0.35;
    const k = Math.min(1, dt * 18);
    const r = this.stick.rotation;
    const nx = r.x + (tx - r.x) * k;
    const nz = r.z + (tz - r.z) * k;
    let moved = Math.abs(nx - r.x) + Math.abs(nz - r.z) > 1e-5;
    r.x = nx;
    r.z = nz;

    // Button glow + travel
    const t = performance.now() / 1000;
    let glow = 0.5;
    if (state === 'MOVING') glow = 2.2 + Math.sin(t * 8) * 1.4;
    else if (state !== 'IDLE') glow = 1.2;
    this._tmpC = (this._tmpC || new THREE.Color()).copy(this.buttonColor).multiplyScalar(glow);
    this.buttonPart.pool.setColor(this.buttonPart.rec, this._tmpC);
    const down = pressed || (state !== 'IDLE' && state !== 'MOVING');
    const by = this.button.position.y;
    const ny = by + ((down ? 0.004 : 0.012) - by) * Math.min(1, dt * 20);
    if (Math.abs(ny - by) > 1e-6) moved = true;
    this.button.position.y = ny;

    const blink = state === 'IDLE' && credits === 0 ? (Math.sin(t * 5) > 0 ? 3 : 0.3) : 1.2;
    this._tmpL = (this._tmpL || new THREE.Color()).setRGB(blink, blink * 0.72, blink * 0.2);
    this.coinPart.pool.setColor(this.coinPart.rec, this._tmpL);

    if (moved) {
      this.stick.parent.updateWorldMatrix(true, true);
      this.button.parent.updateWorldMatrix(true, true);
      for (const p of this.stickParts) p.pool.setMatrix(p.rec, p.node.matrixWorld);
      this.buttonPart.pool.setMatrix(this.buttonPart.rec, this.buttonPart.node.matrixWorld);
    }
    this.setDisplay(credits, time);
  }
}
