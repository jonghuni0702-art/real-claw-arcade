import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Mat } from '../graphics/Materials.js';
import { neonTexture, labelTexture, posterTexture, makeBlob, wallpaperTexture, woodTexture, acousticCeilingMaps, ledPanelTexture } from '../graphics/Textures.js';
import { RAPIER, GROUPS } from '../physics/Physics.js';
import { ReflectiveFloor } from './ReflectiveFloor.js';
import { PLUSH_KEYS } from './PlushFactory.js';
import { MINI_STAGE } from '../machine/MachineTypes.js';
import { SLIME_ROOM } from '../slimeConfig.js';

export const ROOM = { width: 28, depth: 20, height: 3.6 };

function scaleUV(geo, su, sv) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  uv.needsUpdate = true;
  return geo;
}

/**
 * The claw-machine shop: 28 x 20 m hall with an LED panel ceiling, wallpaper
 * + wainscot walls, neon and hanging zone signs, coin changers, a prize
 * gallery, a stage for the mini machines and furniture. Machines are placed
 * by the Game from machine/MachineTypes.js.
 */
export class Arcade {
  constructor({ renderer, physics, plushFactory, onChanger }) {
    this.renderer = renderer;
    this.physics = physics;
    this.scene = renderer.scene;
    this.group = new THREE.Group();
    this.group.name = 'Arcade';
    this.scene.add(this.group);
    this.interactables = [];
    this.animated = [];
    this.body = physics.createFixedBody();
    this.plushFactory = plushFactory;

    this._floor();
    this._walls();
    this._entrance();
    this._ceiling();
    this._lights();
    this._signs();
    this._pillars();
    for (const x of [-4.2, 4.2]) this._coinChanger(onChanger, x, ROOM.depth / 2 - 0.3, Math.PI);
    this._prizeShelf();
    this._stage();
    this._furniture();
  }

  addCollider(half, pos, rotY = 0) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    this.physics.addBox(this.body, half, pos, q, GROUPS.world, { friction: 0.8 });
  }

  mesh(geometry, material, { cast = false, receive = true } = {}) {
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = cast;
    m.receiveShadow = receive;
    this.group.add(m);
    return m;
  }

  blob(x, z, w, d, o = 0.8) {
    const b = makeBlob(w, d, o);
    b.position.x = x;
    b.position.z = z;
    this.group.add(b);
  }

  _floor() {
    const { width, depth } = ROOM;
    this.floor = new ReflectiveFloor(this.renderer, width, depth);
    this.group.add(this.floor.group);
    this.addCollider([width / 2, 0.25, depth / 2], [0, -0.25, 0]);
  }

  _walls() {
    const { width, depth, height } = ROOM;
    const paper = new THREE.MeshStandardMaterial({ map: wallpaperTexture(), roughness: 0.85 });
    const wains = new THREE.MeshStandardMaterial({ map: woodTexture('#3a2a22'), roughness: 0.5 });
    const W = 1.0; // wainscot height
    const hw = width / 2;
    const hd = depth / 2;
    const plane = (len, h, y, mat, u, v, x, z, rotY) => {
      const m = this.mesh(scaleUV(new THREE.PlaneGeometry(len, h), u, v), mat);
      m.position.set(x, y, z);
      m.rotation.y = rotY;
    };
    // [length, x, z, rotY] for each straight wall run (front wall is split by the door)
    const door = 2.6;
    const side = (width - door) / 2;
    // 1.1: the left wall has a door to the slime zone (z door.z0..door.z1)
    const sd = SLIME_ROOM.door;
    const runs = [
      [width, 0, -hd, 0],
      [sd.z0 + hd, -hw, (-hd + sd.z0) / 2, Math.PI / 2],
      [hd - sd.z1, -hw, (sd.z1 + hd) / 2, Math.PI / 2],
      [depth, hw, 0, -Math.PI / 2],
      [side, -(door / 2 + side / 2), hd, Math.PI],
      [side, door / 2 + side / 2, hd, Math.PI],
    ];
    for (const [len, x, z, rotY] of runs) {
      plane(len, height - W, W + (height - W) / 2, paper, len / 1.2, (height - W) / 1.2, x, z, rotY);
      plane(len, W, W / 2, wains, len / 1.0, 1, x, z, rotY);
      // chair rail + skirting board
      const n = new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY));
      for (const [y, h, mat] of [[W, 0.04, Mat.brushedSteel()], [0.06, 0.12, Mat.anodizedBlack()]]) {
        const b = this.mesh(new THREE.BoxGeometry(len, h, 0.03), mat);
        b.position.set(x + n.x * 0.015, y, z + n.z * 0.015);
        b.rotation.y = rotY;
      }
    }
    // header above the slime-zone door
    const sh = this.mesh(new THREE.PlaneGeometry(sd.z1 - sd.z0, height - sd.height), paper);
    sh.position.set(-hw, sd.height + (height - sd.height) / 2, (sd.z0 + sd.z1) / 2);
    sh.rotation.y = Math.PI / 2;
    // Header above the door
    const top = this.mesh(new THREE.PlaneGeometry(door, height - 2.7), paper);
    top.position.set(0, 2.7 + (height - 2.7) / 2, hd);
    top.rotation.y = Math.PI;

    const t = 0.3;
    this.addCollider([hw + t, height / 2, t], [0, height / 2, -hd - t]);
    // 2.4: the front wall is open at the entrance (x -1.3 .. 1.3, the sliding doors collide there)
    this.addCollider([(hw + t - 1.3) / 2, height / 2, t], [-(hw + t + 1.3) / 2, height / 2, hd + t]);
    this.addCollider([(hw + t - 1.3) / 2, height / 2, t], [(hw + t + 1.3) / 2, height / 2, hd + t]);
    this.addCollider([1.3, (height - 2.7) / 2, t], [0, (height + 2.7) / 2, hd + t]);
    // left wall in two pieces around the slime-zone door
    this.addCollider([t, height / 2, (sd.z0 + hd + t) / 2], [-hw - t, height / 2, (sd.z0 - hd - t) / 2]);
    this.addCollider([t, height / 2, (hd + t - sd.z1) / 2], [-hw - t, height / 2, (sd.z1 + hd + t) / 2]);
    this.addCollider([t, (height - sd.height) / 2, (sd.z1 - sd.z0) / 2], [-hw - t, (height + sd.height) / 2, (sd.z0 + sd.z1) / 2]);
    this.addCollider([t, height / 2, hd + t], [hw + t, height / 2, 0]);

    // LED floor lines (blue) along the walls
    const base = Mat.led(0x2f6bff, 2.6);
    for (const [len, x, z, rotY] of runs) {
      const n = new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY));
      const s = this.mesh(new THREE.BoxGeometry(len, 0.02, 0.015), base, { receive: false });
      s.position.set(x + n.x * 0.035, 0.13, z + n.z * 0.035);
      s.rotation.y = rotY;
    }
  }

  _entrance() {
    const hd = ROOM.depth / 2;
    // 2.4: the glass doors slide now (world/Entrance.js); the frame stays here
    for (const sx of [-1, 1]) {
      const frame = this.mesh(new THREE.BoxGeometry(0.05, 2.66, 0.07), Mat.chrome());
      frame.position.set(sx * 1.28, 1.33, hd - 0.02);
    }
    const header = this.mesh(new THREE.BoxGeometry(2.6, 0.06, 0.08), Mat.chrome());
    header.position.set(0, 2.68, hd - 0.02);
    // Doormat
    const mat = this.mesh(new RoundedBoxGeometry(2.2, 0.012, 1.3, 2, 0.005), new THREE.MeshStandardMaterial({ color: 0x1a1a20, roughness: 1 }));
    mat.position.set(0, 0.006, hd - 0.9);
  }

  _ceiling() {
    const { width, depth, height } = ROOM;
    // 1.5: stippled acoustic board between the panels (1024 bump + roughness, ~1.2 m per repeat)
    const ac = acousticCeilingMaps();
    for (const t of [ac.bumpMap, ac.roughnessMap]) t.repeat.set(width / 1.2, depth / 1.2);
    const ceil = this.mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshStandardMaterial({ color: 0x24222b, roughness: 1, roughnessMap: ac.roughnessMap, bumpMap: ac.bumpMap, bumpScale: 2 }));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = height;

    // 1.5: matte-painted steel beams: the panels' light runs along their edges
    const beamMat = new THREE.MeshStandardMaterial({ color: 0x17171c, metalness: 0.75, roughness: 0.35 });
    for (let x = -12; x <= 12; x += 3) {
      const beam = this.mesh(new THREE.BoxGeometry(0.18, 0.3, depth), beamMat);
      beam.position.set(x, height - 0.15, 0);
    }

    const inst = (geo, mat, cells, y) => {
      const im = new THREE.InstancedMesh(geo, mat, cells.length);
      const m4 = new THREE.Matrix4();
      cells.forEach(([x, z], i) => im.setMatrixAt(i, m4.makeTranslation(x, y, z)));
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      this.group.add(im);
      return im;
    };
    // 2.0: a real shop's grid ceiling — 1.5 m cells in steel T-bar frames; every other cell in both
    // directions holds a recessed LED troffer, the rest are grey acoustic tiles (lit softly from below).
    // 3 draw calls for 234 cells (troffers, tiles, frames). Troffers stay just under the bloom threshold.
    const cells = [];
    const lit = [];
    const tiles = [];
    let ix = 0;
    for (let x = -12.75; x <= 12.76; x += 1.5, ix++) {
      let iz = 0;
      for (let z = -9.0; z <= 9.01; z += 1.5, iz++) {
        cells.push([x, z]);
        (ix % 2 === 0 && iz % 2 === 0 ? lit : tiles).push([x, z]);
      }
    }
    const panelMat = Mat.led(0xfff3e8, 1.35).clone(); // a diffuser with soft edges (vignette), not a flat white tile
    panelMat.map = ledPanelTexture();
    inst(new THREE.BoxGeometry(1.24, 0.02, 1.24), panelMat, lit, height - 0.03); // recessed 3 cm into the grid
    const tileMaps = acousticCeilingMaps();
    const tileMat = new THREE.MeshStandardMaterial({
      color: 0xb7b3ac,
      roughness: 1,
      roughnessMap: tileMaps.roughnessMap,
      bumpMap: tileMaps.bumpMap,
      bumpScale: 1.5,
      emissive: 0x9a968f, // light bounced up from the floor and the machines (the troffers light the grid)
    });
    inst(new THREE.BoxGeometry(1.4, 0.012, 1.4), tileMat, tiles, height - 0.012);
    inst(new THREE.BoxGeometry(1.48, 0.015, 1.48), Mat.brushedSteel(), cells, height - 0.006);
    // cross beams: with the long ones they make the steel grid of a mall ceiling
    const beamX = new THREE.MeshStandardMaterial({ color: 0x17171c, metalness: 0.75, roughness: 0.35 });
    for (let z = -8.25; z <= 8.3; z += 3) {
      const beam = this.mesh(new THREE.BoxGeometry(width, 0.24, 0.14), beamX);
      beam.position.set(0, height - 0.12, z);
    }
    // Small ceiling details: speakers and sprinklers (instanced)
    const dets = [];
    for (let x = -10.5; x <= 10.5; x += 6) for (let z = -6; z <= 6; z += 6) dets.push([x + 0.75, z + 0.75]);
    inst(new THREE.CylinderGeometry(0.12, 0.12, 0.03, 20), Mat.blackPlastic(), dets, height - 0.03);
    // Warm cove along the ceiling edge
    const hw = width / 2;
    const hd = depth / 2;
    for (const [w, d, x, z] of [[width, 0.4, 0, -hd + 0.2], [width, 0.4, 0, hd - 0.2], [0.4, depth, -hw + 0.2, 0], [0.4, depth, hw - 0.2, 0]]) {
      const cove = this.mesh(new THREE.PlaneGeometry(w, d), Mat.led(0xffb878, 1.2), { receive: false });
      cove.rotation.x = Math.PI / 2;
      cove.position.set(x, height - 0.004, z);
    }
  }

  _lights() {
    // Real-time light budget: hemisphere + 1 directional + 2 coloured points
    // here, + 2 shadowed play-field spots that the Game moves to the machines
    // nearest the player. Everything else is image-based (baked environment).
    const s = this.scene;
    s.add(new THREE.HemisphereLight(0xfff2e6, 0x2a2533, 0.85));
    const ceiling = new THREE.DirectionalLight(0xfff4ea, 1.15);
    ceiling.position.set(1.5, 8, 2.5);
    ceiling.target.position.set(0, 0, 0);
    s.add(ceiling, ceiling.target);
    const purple = new THREE.PointLight(0x8a4dff, 4, 9, 2);
    purple.position.set(0, 2.6, -9.2);
    const blue = new THREE.PointLight(0x3d7bff, 3, 8, 2);
    blue.position.set(0, 2.2, 2.2);
    s.add(purple, blue);
  }

  _neonSign(text, { color, font, w, h, pos, rotY = 0, intensity = 1.8, plate = true, texW = 1024, texH = 256, double = false }) {
    const tex = neonTexture(text, { color, font, width: texW, height: texH });
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, color: new THREE.Color(1, 1, 1).multiplyScalar(intensity) });
    const g = new THREE.Group();
    const front = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    front.position.z = 0.05;
    g.add(front);
    if (double) {
      const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      back.position.z = -0.05;
      back.rotation.y = Math.PI;
      g.add(back);
    }
    if (plate) {
      const p = new THREE.Mesh(new RoundedBoxGeometry(w * 0.94, h * 0.8, double ? 0.08 : 0.03, 3, 0.012), Mat.acrylic(0x222233, 0.55));
      p.position.z = double ? 0 : 0.015;
      g.add(p);
    }
    g.position.set(pos[0], pos[1], pos[2]);
    g.rotation.y = rotY;
    this.group.add(g);
    return g;
  }

  /** Box sign hanging from the ceiling on two cables, readable from both sides. */
  _hangingSign(text, color, x, z, rotY = 0, w = 2.4) {
    const g = this._neonSign(text, { color, font: '900 120px "Arial Black", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', w, h: 0.5, pos: [x, 2.95, z], rotY, double: true, texW: 1024, texH: 256 });
    for (const sx of [-1, 1]) {
      const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.45, 6), Mat.anodizedBlack());
      cable.position.set(sx * w * 0.4, 0.45, 0);
      g.add(cable);
    }
  }

  _signs() {
    const hd = ROOM.depth / 2;
    const hw = ROOM.width / 2;
    this._neonSign('REAL CLAW ARCADE', { color: '#b45cff', font: '900 104px "Arial Black", Impact, sans-serif', w: 5.6, h: 1.0, pos: [0, 2.86, -hd + 0.02], intensity: 1.8 });
    this._neonSign('대형 인형 BIG SIZE', { color: '#ff7a3d', font: '900 110px "Apple SD Gothic Neo", "Malgun Gothic", "Arial Black", sans-serif', w: 4.0, h: 0.75, pos: [-hw + 0.02, 3.05, -4.1], rotY: Math.PI / 2 });
    this._neonSign('PREMIUM', { color: '#ffd77a', font: '900 140px "Times New Roman", Georgia, serif', w: 3.2, h: 0.8, pos: [hw - 0.02, 3.05, -4.5], rotY: -Math.PI / 2 });
    this._neonSign('인형뽑기', { color: '#ffd23f', font: '900 150px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', w: 2.8, h: 0.7, pos: [-hw + 0.02, 2.82, 5.0], rotY: Math.PI / 2 }); // 1.0: raised above the rotating machines
    // Key zone (right wall, front): two key machines + the MINI BOX lockers
    this._neonSign('KEY ZONE 열쇠뽑기', { color: '#ff8fd0', font: '900 104px "Apple SD Gothic Neo", "Malgun Gothic", "Arial Black", sans-serif', w: 3.4, h: 0.72, pos: [hw - 0.02, 3.08, 2.0], rotY: -Math.PI / 2 });
    this._hangingSign('2발 집게 TWIN', '#63e6ff', -6.0, -3.0);
    this._hangingSign('ROTARY 회전뽑기', '#ff8fd0', -11.9, 4.4, Math.PI / 2, 2.2); // 1.0
    this._hangingSign('GIFT BOX', '#ff6fb5', 6.0, -3.0);
    this._hangingSign('MINI ZONE', '#ffd23f', MINI_STAGE.x, MINI_STAGE.z, 0, 2.0);
    this._hangingSign('CLAW ZONE', '#b45cff', -5.6, -7.6);
    this._hangingSign('CLAW ZONE', '#b45cff', 5.6, -7.6);

    const posters = [
      ['NEW!', '신상 인형 입고', ['#ff5fa2', '#7a3cff'], [-hw + 0.02, 1.9, 2.6], Math.PI / 2],
      ['LUCKY', '오늘의 행운 머신', ['#21d4fd', '#b721ff'], [-hw + 0.02, 1.9, 7.4], Math.PI / 2],
      ['BIG!', '대형 인형 도전', ['#f6d365', '#fda085'], [hw - 0.02, 1.9, 7.4], -Math.PI / 2],
      ['GOLD', '프리미엄 한정판', ['#2a1a3a', '#d4af37'], [hw - 0.02, 1.9, -0.62], -Math.PI / 2],
    ];
    for (const [title, sub, colors, pos, rotY] of posters) {
      const frame = new THREE.Group();
      const art = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1.2), new THREE.MeshStandardMaterial({ map: posterTexture(title, sub, colors), roughness: 0.3 }));
      art.position.z = 0.012;
      frame.add(new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.26, 0.02), Mat.anodizedBlack()), art);
      frame.position.set(pos[0], pos[1], pos[2]);
      frame.rotation.y = rotY;
      this.group.add(frame);
    }
  }

  _pillars() {
    for (const [x, z] of [[-9.6, 2.6], [9.6, 2.6], [-9.6, -5.6], [9.6, -5.6]]) {
      const p = this.mesh(new RoundedBoxGeometry(0.5, ROOM.height, 0.5, 3, 0.04), Mat.paint(0x1c1a26));
      p.position.set(x, ROOM.height / 2, z);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const led = this.mesh(new THREE.BoxGeometry(0.02, ROOM.height - 0.4, 0.02), Mat.led(x < 0 ? 0x3d6bff : 0x9a4dff, 2.4), { receive: false });
          led.position.set(x + sx * 0.252, ROOM.height / 2, z + sz * 0.252);
        }
      }
      for (const y of [0.1, 1.1, 2.4]) {
        const ring = this.mesh(new THREE.BoxGeometry(0.56, 0.05, 0.56), Mat.chrome());
        ring.position.set(x, y, z);
      }
      this.addCollider([0.26, ROOM.height / 2, 0.26], [x, ROOM.height / 2, z]);
      this.blob(x, z, 1.1, 1.1);
      // trash bin next to each pillar
      const bx = x + (x < 0 ? 0.55 : -0.55);
      const bin = this.mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.6, 20), Mat.brushedSteel());
      bin.position.set(bx, 0.3, z);
      const lid = this.mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.04, 20), Mat.blackPlastic());
      lid.position.set(bx, 0.62, z);
      const c = RAPIER.ColliderDesc.cylinder(0.32, 0.19).setTranslation(bx, 0.32, z).setCollisionGroups(GROUPS.world);
      this.physics.world.createCollider(c, this.body);
      this.blob(bx, z, 0.6, 0.6, 0.7);
    }
  }

  _coinChanger(onChanger, x, z, rotY) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.62, 1.55, 0.5, 4, 0.04), Mat.paint(0x1f3cff));
    body.position.y = 0.775;
    g.add(body);
    const top = new THREE.Mesh(new RoundedBoxGeometry(0.66, 0.24, 0.54, 4, 0.03), Mat.chrome());
    top.position.y = 1.67;
    g.add(top);
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.2),
      new THREE.MeshBasicMaterial({ map: labelTexture('COIN', { bg: '#120a2a', fg: '#ffd23f', font: '900 90px "Arial Black", sans-serif' }), color: new THREE.Color(1.8, 1.8, 1.8) }),
    );
    sign.position.set(0, 1.67, 0.271);
    g.add(sign);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.44, 0.3),
      new THREE.MeshBasicMaterial({
        map: labelTexture('코인 교환기', { bg: '#04121c', fg: '#63e6ff', font: '800 64px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', width: 512, height: 340 }),
        color: new THREE.Color(1.5, 1.5, 1.5),
      }),
    );
    screen.position.set(0, 1.25, 0.252);
    g.add(screen);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.36, 0.01), Mat.blackPlastic());
    bezel.position.set(0, 1.25, 0.248);
    g.add(bezel);
    const button = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.03, 28), Mat.led(0x35ff8a, 2.5));
    button.rotation.x = Math.PI / 2;
    button.position.set(0, 0.95, 0.26);
    button.userData.noBatch = true; // animated
    button.userData.dynamic = true;
    g.add(button);
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.1), Mat.brushedSteel());
    tray.position.set(0, 0.55, 0.27);
    g.add(tray);
    const trayIn = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 0.08), Mat.matteBlack());
    trayIn.position.set(0, 0.56, 0.285);
    g.add(trayIn);
    for (const sx of [-1, 1]) {
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.015, 1.4, 0.015), Mat.led(0x63e6ff, 2.6));
      led.position.set(sx * 0.3, 0.8, 0.24);
      g.add(led);
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    this.group.add(g);
    this.addCollider([0.33, 0.85, 0.27], [x, 0.85, z], rotY);
    this.blob(x, z, 1.0, 1.0);

    const facing = new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY));
    let pulse = 0;
    this.interactables.push({
      id: 'changer' + x,
      position: new THREE.Vector3(x, 1.2, z).addScaledVector(facing, 0.55),
      facing,
      radius: 1.4,
      label: () => 'E — 코인 교환하기',
      interact: () => {
        onChanger?.();
        pulse = 0.4;
      },
    });
    this.animated.push((dt) => {
      if (pulse > 0) pulse -= dt;
      button.position.z = 0.26 - (pulse > 0 ? 0.012 : 0);
    });
  }

  /** Prize gallery on the back wall: display prizes drawn from the same instanced pools. */
  _prizeShelf() {
    const g = new THREE.Group();
    const w = 3.2;
    const h = 2.0;
    const d = 0.45;
    const wood = new THREE.MeshStandardMaterial({ map: woodTexture('#d9c4a6'), roughness: 0.45 });
    const back = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), Mat.paint(0x2a1f3d));
    back.position.set(0, h / 2, -d / 2 + 0.02);
    g.add(back);
    for (const sx of [-1, 1]) {
      const sidep = new THREE.Mesh(new THREE.BoxGeometry(0.04, h, d), wood);
      sidep.position.set((sx * w) / 2, h / 2, 0);
      g.add(sidep);
    }
    const levels = [0.05, 0.7, 1.35, 1.98];
    for (const y of levels) {
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, d), wood);
      shelf.position.set(0, y, 0);
      g.add(shelf);
      if (y < 1.9) {
        const led = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, 0.008, 0.01), Mat.led(0xfff0e0, 3));
        led.position.set(0, y + 0.6, d / 2 - 0.03);
        g.add(led);
      }
    }
    const x = 0;
    const z = -ROOM.depth / 2 + d / 2 + 0.02;
    g.position.set(x, 0, z);
    this.group.add(g);
    this.addCollider([w / 2 + 0.02, h / 2, d / 2], [x, h / 2, z]);
    this.blob(x, z + 0.1, 3.6, 1.0);

    // Display prizes (static instances, low detail)
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = 1.55;
    let i = 0;
    for (const y of levels.slice(0, 3)) {
      for (let k = 0; k < 8; k++) {
        const type = PLUSH_KEYS[(i++ * 3 + k) % PLUSH_KEYS.length];
        const colors = this.plushFactory.colorsFor(type, k);
        const parts = this.plushFactory.allocate(type, 'low', colors);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (k - 3.5) * -0.07);
        m4.compose(new THREE.Vector3(x - w / 2 + 0.22 + k * ((w - 0.44) / 7), y + 0.02 + 0.1 * sc, z + 0.02), q, new THREE.Vector3(sc, sc, sc));
        for (const p of parts) p.pool.setMatrix(p.rec, m4);
      }
    }
    const tag = new THREE.Mesh(
      new THREE.PlaneGeometry(1.4, 0.3),
      new THREE.MeshBasicMaterial({ map: labelTexture('PRIZE GALLERY', { bg: '#1a0f2e', fg: '#ff9ccf', font: '900 70px "Arial Black", sans-serif' }), color: new THREE.Color(1.6, 1.6, 1.6) }),
    );
    tag.position.set(x, h + 0.08, z - d / 2 + 0.05);
    this.group.add(tag);
  }

  /** Round stage for the four mini machines. */
  _stage() {
    const { x, z, radius } = MINI_STAGE;
    const disc = this.mesh(new THREE.CylinderGeometry(radius, radius + 0.02, 0.03, 48), Mat.paint(0x1d1a28));
    disc.position.set(x, 0.015, z);
    const ring = this.mesh(new THREE.TorusGeometry(radius + 0.01, 0.012, 8, 64), Mat.led(0xffd23f, 2.6), { receive: false });
    ring.rotation.x = Math.PI / 2;
    ring.position.set(x, 0.03, z);
    const inner = this.mesh(new THREE.TorusGeometry(0.4, 0.01, 8, 40), Mat.led(0xff5fb0, 2.6), { receive: false });
    inner.rotation.x = Math.PI / 2;
    inner.position.set(x, 0.032, z);
  }

  _furniture() {
    const seat = Mat.clothing(0x6b2bd9);
    for (const [x, z] of [[-6.5, 5.5], [6.5, 5.5], [-3.2, 7.4], [3.2, 7.4]]) {
      const base = this.mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.38, 32), seat);
      base.position.set(x, 0.21, z);
      const ring = this.mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.04, 32), Mat.chrome());
      ring.position.set(x, 0.02, z);
      const cushion = this.mesh(new THREE.CylinderGeometry(0.4, 0.42, 0.06, 32), Mat.clothing(0x8b4dff));
      cushion.position.set(x, 0.43, z);
      const c = RAPIER.ColliderDesc.cylinder(0.23, 0.42).setTranslation(x, 0.23, z).setCollisionGroups(GROUPS.world);
      this.physics.world.createCollider(c, this.body);
      this.blob(x, z, 1.2, 1.2);
    }
  }

  update(dt) {
    for (const fn of this.animated) fn(dt);
  }
}
