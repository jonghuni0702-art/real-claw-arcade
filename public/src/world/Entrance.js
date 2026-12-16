import * as THREE from 'three';
import { Mat } from '../graphics/Materials.js';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { PARK } from './park/layout.js';

/**
 * 2.4 The arcade's front entrance, now real: a small glass wind lobby (z 10 -> 13) with two pairs of
 * automatic sliding doors. The inner pair sits in the arcade wall, the outer pair opens onto the
 * park forecourt. The lobby belongs to the indoor scene (lit like the arcade); the outer doorway is
 * the "portal" through which the other scene is drawn (see Renderer.setView).
 *
 * The outer doors only open once the park has finished loading (no loading screen: the doors simply
 * wait, the prompt says so).
 */
const IN_Z = 10.0;
const OUT_Z = PARK.door.z; // 13
const HW = 1.3; // door half width
const DH = PARK.door.height; // 2.7
const LOBBY_HW = 1.55;
const LOBBY_H = 2.9;

export class Entrance {
  constructor({ scene, physics }) {
    this.physics = physics;
    this.group = new THREE.Group();
    this.group.name = 'Entrance';
    scene.add(this.group);
    this.parkReady = false;
    this.doors = [];
    this._build();
    // lobby colliders: side walls, floor (the hall's floor ends at the wall)
    const body = physics.createFixedBody();
    this.body = body;
    const q = null;
    physics.addBox(body, [0.1, 1.5, (OUT_Z - IN_Z) / 2 + 0.2], [LOBBY_HW + 0.1, 1.5, (IN_Z + OUT_Z) / 2], q, GROUPS.world);
    physics.addBox(body, [0.1, 1.5, (OUT_Z - IN_Z) / 2 + 0.2], [-LOBBY_HW - 0.1, 1.5, (IN_Z + OUT_Z) / 2], q, GROUPS.world);
    physics.addBox(body, [LOBBY_HW + 0.3, 0.25, (OUT_Z - IN_Z) / 2 + 0.6], [0, -0.25, (IN_Z + OUT_Z) / 2], q, GROUPS.world, { friction: 0.8 });
    for (const d of this.doors) {
      d.collider = physics.addBox(body, [HW, DH / 2, 0.06], [0, DH / 2, d.z], q, GROUPS.world);
    }
  }

  _build() {
    const g = this.group;
    const add = (geo, mat, x, y, z, ry = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      m.receiveShadow = true;
      g.add(m);
      return m;
    };
    const L = OUT_Z - IN_Z;
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.75 });
    const mat = new THREE.MeshStandardMaterial({ color: 0x17161c, roughness: 1 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x8c8790, roughness: 0.8 });
    const ceilMat = new THREE.MeshStandardMaterial({ color: 0xd9d6d2, roughness: 0.9 });
    const floor = add(new THREE.PlaneGeometry(LOBBY_HW * 2, L), floorMat, 0, 0.002, (IN_Z + OUT_Z) / 2);
    floor.rotation.x = -Math.PI / 2;
    const rug = add(new THREE.PlaneGeometry(2.2, 1.8), mat, 0, 0.006, (IN_Z + OUT_Z) / 2);
    rug.rotation.x = -Math.PI / 2;
    add(new THREE.PlaneGeometry(L, LOBBY_H), wallMat, -LOBBY_HW, LOBBY_H / 2, (IN_Z + OUT_Z) / 2, Math.PI / 2);
    add(new THREE.PlaneGeometry(L, LOBBY_H), wallMat, LOBBY_HW, LOBBY_H / 2, (IN_Z + OUT_Z) / 2, -Math.PI / 2);
    const ceil = add(new THREE.PlaneGeometry(LOBBY_HW * 2, L), ceilMat, 0, LOBBY_H, (IN_Z + OUT_Z) / 2);
    ceil.rotation.x = Math.PI / 2;
    // downlight panel
    const panel = add(new THREE.PlaneGeometry(1.2, 1.2), Mat.led(0xfff1e0, 1.6), 0, LOBBY_H - 0.01, (IN_Z + OUT_Z) / 2);
    panel.rotation.x = Math.PI / 2;
    // returns between the door openings and the lobby walls, both ends, and the band above the doors
    for (const z of [IN_Z + 0.4, OUT_Z]) {
      for (const sx of [-1, 1]) {
        const w = LOBBY_HW - HW;
        const face = add(new THREE.PlaneGeometry(w, LOBBY_H), wallMat, sx * (HW + w / 2), LOBBY_H / 2, z - (z === OUT_Z ? 0.01 : -0.01), z === OUT_Z ? Math.PI : 0);
        face.name = 'LobbyReturn';
      }
      add(new THREE.PlaneGeometry(HW * 2, LOBBY_H - DH), wallMat, 0, DH + (LOBBY_H - DH) / 2, z - (z === OUT_Z ? 0.01 : -0.01), z === OUT_Z ? Math.PI : 0);
    }
    // inner wall thickness (z 10 -> 10.4) at the door jambs
    for (const sx of [-1, 1]) add(new THREE.PlaneGeometry(0.4, DH), wallMat, sx * HW, DH / 2, IN_Z + 0.2, -sx * Math.PI / 2);
    // sliding doors: two glass leaves per doorway, chrome edges
    const glass = Mat.glass();
    const chrome = Mat.chrome();
    for (const z of [IN_Z, OUT_Z]) {
      const door = { z, open: 0, leaves: [] };
      for (const sx of [-1, 1]) {
        const leaf = new THREE.Group();
        const pane = new THREE.Mesh(new THREE.BoxGeometry(HW - 0.02, DH - 0.04, 0.016), glass);
        pane.layers.set(1);
        leaf.add(pane);
        for (const [w, h, x, y] of [[0.035, DH - 0.02, (sx * (HW - 0.06)) / 2, 0], [0.035, DH - 0.02, (-sx * (HW - 0.06)) / 2, 0], [HW - 0.02, 0.06, 0, -(DH - 0.05) / 2], [HW - 0.02, 0.035, 0, (DH - 0.05) / 2]]) {
          const e = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), chrome);
          e.position.set(x, y, 0);
          leaf.add(e);
        }
        leaf.position.set((sx * HW) / 2, DH / 2, z + (z === IN_Z ? 0.06 : -0.04));
        leaf.userData.dynamic = true;
        leaf.userData.sx = sx;
        g.add(leaf);
        door.leaves.push(leaf);
      }
      // track above the doorway
      add(new THREE.BoxGeometry(HW * 2 + 0.3, 0.12, 0.14), chrome, 0, DH + 0.06, z);
      this.doors.push(door);
    }
    g.userData.noBatch = true;
  }

  /** Doors open for anyone within reach (the outer pair only once the park is ready). */
  update(dt, feet) {
    for (const d of this.doors) {
      const outer = d.z === OUT_Z;
      const near = Math.abs(feet.x) < 2.4 && Math.abs(feet.z - d.z) < (outer ? 2.6 : 2.3);
      const want = near && (!outer || this.parkReady) ? 1 : 0;
      const speed = want ? 2.4 : 1.4;
      const prev = d.open;
      d.open = Math.max(0, Math.min(1, d.open + Math.sign(want - d.open) * speed * dt));
      if (d.open !== prev || d.leaves[0].userData.k === undefined) {
        const k = d.open * d.open * (3 - 2 * d.open);
        for (const leaf of d.leaves) {
          leaf.position.x = leaf.userData.sx * (HW / 2 + k * (HW - 0.05));
          leaf.userData.k = k;
        }
      }
      d.collider?.setEnabled(d.open < 0.35);
    }
  }

  /**
   * A picture of the lobby and the hall as seen through the outer doorway from ~20 m outside. From
   * further away the park shows this on a card in the doorway instead of drawing the whole arcade.
   */
  snapshot(renderer, scene) {
    if (!this.snapRT) {
      this.snapRT = new THREE.WebGLRenderTarget(384, 400, { type: THREE.HalfFloatType });
      this.snapCam = new THREE.PerspectiveCamera(2 * Math.atan(DH / 2 / 20) * (180 / Math.PI), (2 * HW) / DH, 0.5, 60);
      this.snapCam.position.set(0, DH / 2 + 0.1, OUT_Z + 20);
      this.snapCam.lookAt(0, DH / 2, OUT_Z);
      this.snapCam.layers.enable(1);
      this.snapCam.updateMatrixWorld();
    }
    const prev = renderer.getRenderTarget();
    const shadow = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = false;
    renderer.setRenderTarget(this.snapRT);
    renderer.clear();
    renderer.render(scene, this.snapCam);
    renderer.setRenderTarget(prev);
    renderer.shadowMap.needsUpdate = shadow;
    return this.snapRT.texture;
  }

  get outerOpen() {
    return this.doors[1].open;
  }

  /** Inside the building or its lobby (the indoor scene is the main one there). */
  isIndoor(p) {
    const B = PARK.building;
    if (p.x > B.x0 && p.x < B.x1 && p.z > B.z0 && p.z < IN_Z + 0.4) return true;
    return Math.abs(p.x) < LOBBY_HW + 0.2 && p.z >= IN_Z && p.z < OUT_Z;
  }

  /** Near the entrance, waiting for the park: the HUD says why the doors do not open. */
  waiting(feet) {
    return !this.parkReady && Math.abs(feet.x) < 2.4 && feet.z > OUT_Z - 2.6 && feet.z < OUT_Z;
  }

  /**
   * Screen rectangle (render-target pixels, origin bottom-left) covered by the outer doorway, or
   * 'full' when the camera stands in it, or null when it is off screen.
   */
  portalRect(camera, W, H) {
    const p = camera.position;
    if (Math.abs(p.z - OUT_Z) < camera.near * 4 + 0.05 && Math.abs(p.x) < HW + 0.1 && p.y < DH + 0.1) return 'full';
    const vm = camera.matrixWorldInverse;
    const pts = [[-HW, 0, OUT_Z], [HW, 0, OUT_Z], [HW, DH, OUT_Z], [-HW, DH, OUT_Z]].map(([x, y, z]) => new THREE.Vector3(x, y, z).applyMatrix4(vm));
    // clip against the near plane (view space z = -near)
    const zn = -camera.near * 1.01;
    const clipped = [];
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4];
      const ain = a.z <= zn, bin = b.z <= zn;
      if (ain) clipped.push(a);
      if (ain !== bin) clipped.push(a.clone().lerp(b, (zn - a.z) / (b.z - a.z)));
    }
    if (clipped.length < 3) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const pe = camera.projectionMatrix.elements;
    for (const v of clipped) {
      const w = -v.z;
      const nx = (pe[0] * v.x + pe[8] * v.z) / w, ny = (pe[5] * v.y + pe[9] * v.z) / w;
      x0 = Math.min(x0, nx); x1 = Math.max(x1, nx); y0 = Math.min(y0, ny); y1 = Math.max(y1, ny);
    }
    x0 = Math.max(-1, x0); y0 = Math.max(-1, y0); x1 = Math.min(1, x1); y1 = Math.min(1, y1);
    if (x1 <= x0 || y1 <= y0) return null;
    const px0 = Math.max(0, Math.floor(((x0 + 1) / 2) * W) - 2), py0 = Math.max(0, Math.floor(((y0 + 1) / 2) * H) - 2);
    const px1 = Math.min(W, Math.ceil(((x1 + 1) / 2) * W) + 2), py1 = Math.min(H, Math.ceil(((y1 + 1) / 2) * H) + 2);
    if (px1 - px0 < 2 || py1 - py0 < 2) return null;
    return { x: px0, y: py0, w: px1 - px0, h: py1 - py0, area: ((px1 - px0) * (py1 - py0)) / (W * H) };
  }
}
