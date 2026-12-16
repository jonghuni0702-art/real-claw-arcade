import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Mat } from '../graphics/Materials.js';
import { neonTexture, makeBlob, fabricNormalMap, slimeWrinkleNormalMap, slimeGrainMaps } from '../graphics/Textures.js';
import { GROUPS } from '../physics/Physics.js';
import { SLIME_TYPES, SLIME_KEYS, SLIME, SLIME_ROOM, SLIME_DESKS } from '../slimeConfig.js';
import { SlimeSim } from './SlimeSim.js';
import { SlimeHands } from './SlimeHands.js';
import { SlimeAudio } from '../core/SlimeAudio.js';

/**
 * 1.1: slime experience zone (슬라임 체험존) — a pastel room through a door in
 * the arcade's left wall. The player walks in, picks a slime at the display
 * shelf (the tub goes into the character's hand and into the inventory),
 * carries it to a free desk, puts it down, opens the lid and plays with it
 * (SlimeSim), puts it back in the tub and returns it or takes another.
 *
 * Static furniture is merged by the hall's static batcher; the 63 display tubs
 * are instanced; only the slime that is out on a desk is simulated.
 */

const DESK_TOP = 0.76;
// The hall's sky + ceiling lights reach this room at full strength (≈2× a
// machine interior). Albedos here are scaled down so pastel colours stay
// pastel after tone mapping instead of washing out to white.
const ROOM_K = 0.58;
const tone = (hex) => new THREE.Color(hex).multiplyScalar(ROOM_K);
const TRAY_H = 0.014;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _sph = new THREE.Sphere();
// 1.4 cloud slime: a soft cotton surface at rest; where it is drawn out, long thin fibres along the
// pull (direction per vertex from the simulation), parting into wisps where the slime is thin
const CLOUD_GLSL = `
varying vec3 vFib;
varying vec2 vXZ;
float cH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cN(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cH(i), cH(i + vec2(1.0, 0.0)), f.x), mix(cH(i + vec2(0.0, 1.0)), cH(i + vec2(1.0, 1.0)), f.x), f.y);
}
// fibres along one fixed axis (global coordinates: nothing swings when the direction field changes)
float fibreAxis(vec2 p, vec2 d) {
  float a = dot(p, d);
  float c = dot(p, vec2(-d.y, d.x));
  float w = cN(vec2(a * 16.0, c * 55.0)) * 5.0 + cN(vec2(a * 45.0, c * 140.0)) * 1.6;
  float k1 = 1300.0;
  float k2 = 480.0;
  float aa1 = clamp(1.6 - fwidth(c * k1) * 0.9, 0.0, 1.0); // fade what the screen cannot resolve
  float aa2 = clamp(1.6 - fwidth(c * k2) * 0.9, 0.0, 1.0);
  float f1 = 0.5 + 0.5 * sin(c * k1 + w * 3.0);
  float f2 = 0.5 + 0.5 * sin(c * k2 + w * 1.7 + 1.3);
  float fib = mix(0.5, f1 * f1, aa1) * 0.55 + mix(0.5, smoothstep(0.15, 0.95, f2), aa2) * 0.45;
  return fib * (0.75 + 0.5 * cN(vec2(a * 70.0, c * 260.0))); // fibres thicken and thin along their length
}
// cotton grain at rest; drawn out, long fibres along the pull. The pull direction comes as a doubled angle
// (cos 2θ, sin 2θ): four fixed axes (0°, 45°, 90°, 135°) are blended by how well they match it (at most two at a time)
float cloudFibre(vec2 p, vec2 dd, float str) {
  float iso = cN(p * 320.0) * 0.55 + cN(p * 760.0) * 0.45;
  if (str < 0.02) return iso;
  float w0 = max(0.0, dd.x); w0 *= w0;
  float w1 = max(0.0, dd.y); w1 *= w1;
  float w2 = max(0.0, -dd.x); w2 *= w2;
  float w3 = max(0.0, -dd.y); w3 *= w3;
  float sum = w0 + w1 + w2 + w3 + 1e-4;
  float fib = 0.0;
  if (w0 > 0.0) fib += w0 * fibreAxis(p, vec2(1.0, 0.0));
  if (w1 > 0.0) fib += w1 * fibreAxis(p, vec2(0.7071, 0.7071));
  if (w2 > 0.0) fib += w2 * fibreAxis(p, vec2(0.0, 1.0));
  if (w3 > 0.0) fib += w3 * fibreAxis(p, vec2(0.7071, -0.7071));
  return mix(iso, fib / sum, clamp(str, 0.0, 1.0));
}
`;
const CLOUD_FRAG = `
  float fStr = clamp(vFib.z, 0.0, 1.0);
  vec2 fDD = length(vFib.xy) > 1e-3 ? normalize(vFib.xy) : vec2(1.0, 0.0);
  float cf = cloudFibre(vXZ, fDD, fStr);
  // the fibres as a bump on the surface (screen-space derivative bump mapping)
  float bmp = cf * (0.0003 + 0.0015 * fStr); // 1.4.3: stretched fibres 2.5× deeper (resting relief comes from the grain map)
  vec3 sx = dFdx(-vViewPosition);
  vec3 sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal);
  vec3 r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (dFdx(bmp) * r1 + dFdy(bmp) * r2);
  normal = normalize(abs(det) * normal - grad);
  diffuseColor.rgb *= 0.88 + 0.2 * cf;
  // drawn out and thin: the fibres part, wisps of fluff with gaps between
  float thinPart = 1.0 - smoothstep(0.45, 0.95, diffuseColor.a);
  diffuseColor.a *= mix(1.0, smoothstep(0.28, 0.62, cf), fStr * thinPart);
`;
const _y1 = new THREE.Vector3(0, 1, 0);
const _kr = new THREE.Vector3();
const _kf = new THREE.Vector3();
const _kl = new THREE.Vector3();
const _v3 = new THREE.Vector3();
// per-slime record counters that add up over sessions
const SUM_STATS = ['seconds', 'stretches', 'presses', 'pokes', 'folds', 'kneads', 'spreads', 'rubTime', 'bapungTries', 'bapungSuccess', 'bapungBursts'];

export class SlimeZone {
  constructor({ scene, physics, renderer, sound, hud, game }) {
    this.scene = scene;
    this.physics = physics;
    this.renderer = renderer;
    this.sound = sound;
    this.hud = hud;
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'SlimeZone';
    scene.add(this.group);
    this.body = physics.createFixedBody();
    this.interactables = [];
    this.carrying = null; // { type, group, from, t }
    this.session = null; // { desk, sim, ... } while playing at a desk
    this.inventory = Object.fromEntries(SLIME_KEYS.map((k) => [k, 0])); // times picked
    this.records = Object.fromEntries(SLIME_KEYS.map((k) => [k, { sessions: 0, maxStretch: 0, bapungBest: 0, bapungMax: 0, ...Object.fromEntries(SUM_STATS.map((s) => [s, 0])) }]));
    this.tool = 'hand'; // hand (grab / press / poke), rub, bapung
    this.holdBtn = null; // a held toolbar button: blow / deflate
    this.inRoom = false;
    this.time = 0;
    this.audio = new SlimeAudio(sound); // real slime recordings (audio/slime/), loaded when a slime is first opened

    this.mats = this._materials();
    this._room();
    this._shelf();
    this._desks();
    this._signs();
    this._ui();
    this._pointerHandlers();
  }

  // ------------------------------------------------------------ helpers
  _add(mesh, { cast = false, receive = true, parent = this.group } = {}) {
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    parent.add(mesh);
    return mesh;
  }

  _box(w, h, d, mat, x, y, z, opts) {
    const m = this._add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), opts);
    m.position.set(x, y, z);
    return m;
  }

  _rbox(w, h, d, r, mat, x, y, z, opts) {
    const m = this._add(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat), opts);
    m.position.set(x, y, z);
    return m;
  }

  _collider(half, pos) {
    this.physics.addBox(this.body, half, pos, null, GROUPS.world, { friction: 0.8 });
  }

  _canvasTex(w, h, draw, { repeat = false, srgb = true } = {}) {
    try {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx || !ctx.fillRect) return null;
      draw(ctx, w, h);
      const t = new THREE.CanvasTexture(c);
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      return t;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ materials
  _materials() {
    // slime in the tubs (shelf + desk): a plain glossy material per type. The slime on the mat
    // (thickness colours, wrinkles), the 바풍 film and the air bubbles get theirs when first played
    // with, so nothing extra is built while the game loads.
    const fill = {};
    for (const k of SLIME_KEYS) {
      const S = SLIME_TYPES[k];
      const m = new THREE.MeshPhysicalMaterial({
        color: tone(S.color),
        roughness: S.roughness,
        metalness: S.metalness ?? 0,
        clearcoat: S.clearcoat,
        clearcoatRoughness: 0.08,
        sheen: S.sheen ?? 0,
        sheenRoughness: 0.5,
        sheenColor: new THREE.Color(0xffffff),
        transparent: S.thin.a1 < 1,
        opacity: Math.min(1, S.thin.a1 + 0.08),
        specularIntensity: 0.75,
        envMapIntensity: 0.85,
      });
      if (S.fluffy) {
        m.normalMap = fabricNormalMap();
        m.normalScale = new THREE.Vector2(0.9, 0.9);
      }
      fill[k] = m;
    }
    this._sheetMats = {};
    this._filmMats = {};
    return {
      fill,
      // 1.4: mirror-like flakes: dark from most angles, a bright flash when a flake turns to the light
      flake: new THREE.MeshStandardMaterial({ color: tone(0xffffff), metalness: 0.88, roughness: 0.14, side: THREE.DoubleSide, envMapIntensity: 2.2, emissive: 0x161616 }),
      bead: new THREE.MeshStandardMaterial({ color: tone(0xffffff), roughness: 0.45 }),
      tub: new THREE.MeshPhysicalMaterial({ color: tone(0xffffff), roughness: 0.1, transparent: true, opacity: 0.26, clearcoat: 1, specularIntensity: 1, depthWrite: false }),
      lid: new THREE.MeshPhysicalMaterial({ color: tone(0xffffff), roughness: 0.28, clearcoat: 0.8 }),
      white: new THREE.MeshStandardMaterial({ color: tone(0xfaf6f4), roughness: 0.3 }),
      pink: new THREE.MeshStandardMaterial({ color: tone(0xffbcd6), roughness: 0.3 }),
      wood: new THREE.MeshStandardMaterial({ color: tone(0xe0c4a2), roughness: 0.55 }),
      tray: new THREE.MeshStandardMaterial({ color: tone(0xb8bcc2), roughness: 0.8 }), // 1.4.3: darker cool-grey mat: white slime stands out
      chrome: Mat.chrome(),
    };
  }

  /**
   * The slime on the mat: colour + alpha per vertex (thin = clear and pale, thick = deep), wet
   * clear coat, and a wrinkle normal map whose strength comes from a per-vertex attribute (only
   * where it was folded / kneaded / rubbed). Cloud slime keeps its fluffy fibres everywhere.
   */
  /** 1.4.2: one key light used only by the slime materials (uniforms shared by all of them). */
  _slimeKey() {
    if (!this._key) this._key = { dir: { value: new THREE.Vector3(0, 1, 0) }, color: { value: new THREE.Color(1.0, 0.9, 0.76).multiplyScalar(3.4) /* 1.4.5: warm cafe lamp */ } };
    return this._key;
  }

  /** The key light comes from 45° up, from the left of the view and a little beyond the slime. */
  _updateSlimeKey() {
    const cam = this.game.renderer.camera;
    const e = cam.matrixWorld.elements;
    _kr.set(e[0], 0, e[2]).normalize(); // camera right, flat
    _kf.set(-e[8], 0, -e[10]).normalize(); // camera forward, flat
    _kl.copy(_kr).multiplyScalar(-1).addScaledVector(_kf, 0.3).normalize();
    _kl.y = 1; // 45° up
    _kl.normalize().transformDirection(cam.matrixWorldInverse);
    this._slimeKey().dir.value.copy(_kl);
  }

  _sheetMat(k) {
    if (this._sheetMats[k]) return this._sheetMats[k];
    const S = SLIME_TYPES[k];
    const cloud = !!S.fibres;
    const m = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      roughness: S.roughness,
      metalness: S.metalness ?? 0,
      // 1.4.2: every slime has a wet clear film: sharp highlights along each curve
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      sheen: cloud ? 0.85 : S.sheen ?? 0,
      sheenRoughness: cloud ? 0.4 : 0.5,
      sheenColor: new THREE.Color(cloud ? 0xfff0f6 : 0xffffff), // cloud: soft powdery scattering
      specularIntensity: cloud ? 0.3 : 1,
      ior: 1.45,
      envMapIntensity: cloud ? 0.5 : S.thin.a0 < 0.5 ? 1.0 : 0.8,
      // cloud draws its own fibres (below); the others get the wrinkle map where they were worked
      // cloud: fine fibre / bubble grain everywhere; others: the wrinkle map where they were worked (jiggly: none)
      normalMap: cloud ? slimeGrainMaps().normalMap : (S.wrinkles ?? 1) < 0.5 ? null : slimeWrinkleNormalMap(),
      normalScale: cloud ? new THREE.Vector2(0.875, 0.875) : new THREE.Vector2(1, 1), // 1.4.3: cloud grain 2.5× (was 0.35)
      roughnessMap: slimeGrainMaps().roughnessMap, // 1.4.2: bubbles glossy, fibres a bit rougher
    });
    const ao = S.thin.a0 < 0.5 ? 0.12 : 0.3; // 1.4.2: thin edges / dents darker (clear slimes only a little)
    const key = this._slimeKey();
    const gain = 1.25 * (S.wrinkles ?? 1); // jiggly: elastic, it stays smooth and glossy
    const rim = S.thin.a0 < 0.5 ? 1.3 : 0.5;
    m.onBeforeCompile = (sh) => {
      sh.uniforms.slimeKeyDir = key.dir;
      sh.uniforms.slimeKeyColor = key.color;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
attribute float wrinkle;
varying float vWrinkle;
varying float vSlimeH;
${cloud ? 'attribute vec3 fibre;\nvarying vec3 vFib;\nvarying vec2 vXZ;' : ''}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vWrinkle = wrinkle;
vSlimeH = position.y;
${cloud ? 'vFib = fibre;\nvXZ = position.xz;' : ''}`);
      let f = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying float vWrinkle;
varying float vSlimeH;
uniform vec3 slimeKeyDir;
uniform vec3 slimeKeyColor;
${cloud ? CLOUD_GLSL : ''}`)
        // height AO: where the slime is thin (edges, dents, near the mat) it is a little darker
        .replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= mix(${(1 - ao).toFixed(2)}, 1.0, smoothstep(0.0, 0.012, vSlimeH));
          ${cloud ? `{ // snow: hollows (low / dented) and folded creases take a cold ice-blue (#cce4ff) shade
            float cav = max(1.0 - smoothstep(0.003, 0.016, vSlimeH), clamp(vWrinkle, 0.0, 1.0) * 0.8);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.8, 0.894, 1.0), cav * 0.85);
          }` : ''}`)
        // slime-only key light from 45° to the side: deep shading in every curve and finger dent
        .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
          #ifdef RE_Direct
          {
            IncidentLight slimeKey;
            slimeKey.direction = slimeKeyDir;
            slimeKey.color = slimeKeyColor;
            slimeKey.visible = true;
            RE_Direct(slimeKey, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
          }
          #endif`)
        // 1.4.3: 30 % less ambient / environment light on the slime: deeper shading in every curve
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          reflectedLight.indirectDiffuse *= 0.7;
          reflectedLight.indirectSpecular *= 0.7;`);
      if (!cloud) f = f.replace('mapN.xy *= normalScale;', `mapN.xy *= normalScale * (vWrinkle * ${gain.toFixed(2)});`);
      f = f.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          ${cloud ? CLOUD_FRAG : ''}
          float slimeFres = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
          diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + ${rim.toFixed(2)} * slimeFres));`);
      sh.fragmentShader = f;
    };
    m.customProgramCacheKey = () => `slimeSheet3${cloud ? 'C' : 'W'}${gain.toFixed(2)}_${rim.toFixed(2)}_${ao}`; // the constants are baked into the shader
    this._sheetMats[k] = m;
    return m;
  }

  /** 바풍 film: thin, glossy, a soap-film shimmer when it gets thin (opacity / colour set per frame). */
  _filmMat(k) {
    if (this._filmMats[k]) return this._filmMats[k];
    const S = SLIME_TYPES[k];
    const m = new THREE.MeshPhysicalMaterial({
      color: tone(S.color),
      transparent: true,
      opacity: 0.5,
      roughness: Math.min(0.5, S.roughness * 0.6),
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      sheen: S.sheen * 0.6,
      specularIntensity: 0.9,
      envMapIntensity: 0.95,
      iridescence: 0.5,
      iridescenceIOR: 1.35,
      iridescenceThicknessRange: [180, 520],
      depthWrite: false,
    });
    this._filmMats[k] = m;
    return m;
  }

  _bubbleMat() {
    return (this._airMat ||= new THREE.MeshPhysicalMaterial({
      color: tone(0xffffff),
      transparent: true,
      opacity: 0.42,
      roughness: 0.04,
      clearcoat: 1,
      specularIntensity: 1,
      envMapIntensity: 1.2,
      depthWrite: false,
    }));
  }

  // ------------------------------------------------------------ room
  _room() {
    const R = SLIME_ROOM;
    const W = R.x1 - R.x0;
    const D = R.z1 - R.z0;
    const cx = (R.x0 + R.x1) / 2;
    const cz = (R.z0 + R.z1) / 2;
    const H = R.height;
    // floor: light oak planks with a pastel runner
    const floorTex = this._canvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#ecdcc8';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 64) {
        for (let x = (y / 64) % 2 ? -128 : 0; x < w; x += 256) {
          const g = ctx.createLinearGradient(x, y, x + 256, y);
          const t = 0.9 + ((x * 7 + y * 13) % 17) / 170;
          g.addColorStop(0, `rgba(${Math.round(222 * t)},${Math.round(200 * t)},${Math.round(176 * t)},1)`);
          g.addColorStop(1, `rgba(${Math.round(236 * t)},${Math.round(214 * t)},${Math.round(190 * t)},1)`);
          ctx.fillStyle = g;
          ctx.fillRect(x + 1, y + 1, 254, 62);
          ctx.strokeStyle = 'rgba(150,110,80,0.16)';
          for (let k = 0; k < 6; k++) {
            ctx.beginPath();
            const yy = y + 8 + k * 9 + Math.sin(x + k) * 2;
            ctx.moveTo(x + 4, yy);
            ctx.bezierCurveTo(x + 80, yy + 3, x + 170, yy - 3, x + 252, yy + 1);
            ctx.stroke();
          }
        }
      }
    }, { repeat: true });
    if (floorTex) floorTex.repeat.set(W / 2, D / 2);
    // 1.4.5: the same planks as roughness (0.25-0.45 along the grain, seams rougher) and bump (seams sunk,
    // grain lines faintly raised): the lamps catch the boards like a real waxed cafe floor
    const plank = (ctx, w, h, rough) => {
      ctx.fillStyle = rough ? 'rgb(92,92,92)' : 'rgb(180,180,180)';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 64) {
        for (let x = (y / 64) % 2 ? -128 : 0; x < w; x += 256) {
          const t = ((x * 7 + y * 13) % 17) / 17;
          const v = rough ? Math.round(66 + t * 40) : 180;
          ctx.fillStyle = `rgb(${v},${v},${v})`;
          ctx.fillRect(x + 1, y + 1, 254, 62);
          ctx.strokeStyle = rough ? 'rgba(116,116,116,0.5)' : 'rgba(205,205,205,0.6)';
          ctx.lineWidth = 1.2;
          for (let k = 0; k < 6; k++) {
            ctx.beginPath();
            const yy = y + 8 + k * 9 + Math.sin(x + k) * 2;
            ctx.moveTo(x + 4, yy);
            ctx.bezierCurveTo(x + 80, yy + 3, x + 170, yy - 3, x + 252, yy + 1);
            ctx.stroke();
          }
          // seams: the 1 px gap between boards
          ctx.fillStyle = rough ? 'rgb(150,150,150)' : 'rgb(40,40,40)';
          ctx.fillRect(x, y, 256, 1.5);
          ctx.fillRect(x, y, 1.5, 64);
        }
      }
    };
    const floorRough = this._canvasTex(256, 256, (ctx, w, h) => { ctx.scale(0.5, 0.5); plank(ctx, 512, 512, true); }, { repeat: true, srgb: false });
    const floorBump = this._canvasTex(256, 256, (ctx, w, h) => { ctx.scale(0.5, 0.5); plank(ctx, 512, 512, false); }, { repeat: true, srgb: false });
    for (const t of [floorRough, floorBump]) t?.repeat.set(W / 2, D / 2);
    const floor = this._add(new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({
      map: floorTex,
      color: tone(floorTex ? 0xf2e6da : 0xd8c4ae),
      roughness: floorRough ? 1 : 0.45,
      roughnessMap: floorRough,
      bumpMap: floorBump,
      bumpScale: 1.2,
    })));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(cx, 0.001, cz);
    const runner = this._add(new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.9), new THREE.MeshStandardMaterial({ color: tone(0xffc4dc), roughness: 0.95 })));
    runner.rotation.x = -Math.PI / 2;
    runner.position.set(R.x1 - 1.1, 0.004, (R.door.z0 + R.door.z1) / 2);
    this._collider([W / 2, 0.25, D / 2], [cx, -0.25, cz]);

    // walls: pastel pink paper above, white panelled wainscot below
    const paperTex = this._canvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#ffe1ec';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      for (let y = 0; y < h; y += 32) for (let x = (y / 32) % 2 ? 16 : 0; x < w; x += 32) {
        ctx.beginPath();
        ctx.arc(x + 8, y + 8, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }, { repeat: true });
    const paper = new THREE.MeshStandardMaterial({ map: paperTex, color: tone(paperTex ? 0xffffff : 0xffe1ec), roughness: 0.9 });
    const wains = new THREE.MeshStandardMaterial({ color: tone(0xfbf7f5), roughness: 0.5 });
    const WN = 1.0;
    const wall = (len, x, z, rotY) => {
      const up = this._add(new THREE.Mesh(new THREE.PlaneGeometry(len, H - WN), paper));
      if (paperTex) {
        const uv = up.geometry.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * len * 1.5, uv.getY(i) * (H - WN) * 1.5);
      }
      up.position.set(x, WN + (H - WN) / 2, z);
      up.rotation.y = rotY;
      const lo = this._add(new THREE.Mesh(new THREE.PlaneGeometry(len, WN), wains));
      lo.position.set(x, WN / 2, z);
      lo.rotation.y = rotY;
      const n = _v.set(Math.sin(rotY), 0, Math.cos(rotY)).clone();
      // chair rail, skirting, wainscot panel mouldings
      for (const [y, h] of [[WN, 0.035], [0.05, 0.1]]) {
        const b = this._box(len, h, 0.025, this.mats.white, x + n.x * 0.012, y, z + n.z * 0.012);
        b.rotation.y = rotY;
      }
      const panels = Math.max(1, Math.round(len / 0.9));
      for (let i = 0; i < panels; i++) {
        const off = -len / 2 + (i + 0.5) * (len / panels);
        const px = x + Math.cos(rotY) * off + n.x * 0.006;
        const pz = z - Math.sin(rotY) * off + n.z * 0.006;
        const fr = this._add(new THREE.Mesh(new THREE.BoxGeometry(len / panels - 0.12, 0.62, 0.01), this.mats.white));
        fr.position.set(px, 0.5, pz);
        fr.rotation.y = rotY;
      }
      // warm-pink indirect light along the top
      const cove = this._box(len, 0.02, 0.02, Mat.led(0xffc0d8, 1.5), x + n.x * 0.06, H - 0.16, z + n.z * 0.06, { receive: false });
      cove.rotation.y = rotY;
      const lip = this._box(len, 0.1, 0.03, this.mats.white, x + n.x * 0.09, H - 0.12, z + n.z * 0.09);
      lip.rotation.y = rotY;
    };
    wall(W, cx, R.z0, 0); // left (towards the back of the arcade)
    wall(W, cx, R.z1, Math.PI); // right (towards the entrance)
    wall(D, R.x0, cz, Math.PI / 2); // far wall (shelf)
    // shared wall with the arcade: two pieces around the door + header
    const xIn = R.x1 - 0.12;
    const l1 = R.door.z0 - R.z0;
    const l2 = R.z1 - R.door.z1;
    wall(l1, xIn, R.z0 + l1 / 2, -Math.PI / 2);
    wall(l2, xIn, R.door.z1 + l2 / 2, -Math.PI / 2);
    const head = this._add(new THREE.Mesh(new THREE.PlaneGeometry(R.door.z1 - R.door.z0, H - R.door.height), paper));
    head.position.set(xIn, R.door.height + (H - R.door.height) / 2, (R.door.z0 + R.door.z1) / 2);
    head.rotation.y = -Math.PI / 2;
    // door reveal (wall thickness) + white frame on both sides
    const dz0 = R.door.z0;
    const dz1 = R.door.z1;
    const dh = R.door.height;
    for (const z of [dz0, dz1]) this._box(0.14, dh, 0.02, this.mats.white, R.x1 - 0.06, dh / 2, z);
    this._box(0.14, 0.02, dz1 - dz0, this.mats.white, R.x1 - 0.06, dh, (dz0 + dz1) / 2);
    for (const sx of [R.x1 + 0.012, R.x1 - 0.132]) {
      for (const z of [dz0 - 0.04, dz1 + 0.04]) this._box(0.02, dh + 0.06, 0.08, this.mats.white, sx, (dh + 0.06) / 2, z);
      this._box(0.02, 0.08, dz1 - dz0 + 0.16, this.mats.white, sx, dh + 0.04, (dz0 + dz1) / 2);
    }
    // colliders: far, side walls (the shared wall is the arcade's, split around the door)
    const t = 0.3;
    this._collider([t, H / 2, D / 2 + t], [R.x0 - t, H / 2, cz]);
    this._collider([W / 2 + t, H / 2, t], [cx, H / 2, R.z0 - t]);
    this._collider([W / 2 + t, H / 2, t], [cx, H / 2, R.z1 + t]);

    // ceiling: white with round light panels (soft, below the glow threshold) over the desks
    const ceil = this._add(new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ color: 0xfdfbfa, roughness: 0.9, emissive: 0xf4ecee, emissiveIntensity: 0.42 }) /* faces down: no sky light reaches it, the lamps do */));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(cx, H, cz);
    const panel = new THREE.CylinderGeometry(0.32, 0.32, 0.02, 40);
    const rim = new THREE.CylinderGeometry(0.36, 0.36, 0.012, 40);
    for (const x of [cx - 1.9, cx, cx + 1.9]) for (const z of [cz - 2.0, cz, cz + 2.0]) {
      const p = this._add(new THREE.Mesh(panel, Mat.led(0xfff6f0, 1.3)), { receive: false });
      p.position.set(x, H - 0.012, z);
      const r = this._add(new THREE.Mesh(rim, this.mats.white));
      r.position.set(x, H - 0.005, z);
    }
  }

  // ------------------------------------------------------------ shelf
  _shelf() {
    const R = SLIME_ROOM;
    const x = R.x0 + 0.25; // shelf front faces +x
    const z0 = -1.95;
    const colW = 0.7;
    const W = colW * SLIME_KEYS.length;
    const zc = z0 + W / 2;
    this.shelf = { x, z0, colW, zc, levels: [0.42, 0.84, 1.26, 1.68] };
    const L = this.shelf.levels;
    // back panel, sides, shelves with LED strips under the front edge
    this._box(0.03, 2.0, W + 0.06, this.mats.pink, R.x0 + 0.03, 1.0, zc);
    for (const z of [z0 - 0.02, z0 + W + 0.02]) this._box(0.42, 2.02, 0.04, this.mats.white, x - 0.02, 1.01, z, { cast: true });
    for (let c = 1; c < SLIME_KEYS.length; c++) this._box(0.4, 1.7, 0.016, this.mats.white, x - 0.02, 0.97, z0 + c * colW);
    for (const y of [0.1, ...L, 2.0]) {
      this._box(0.42, 0.03, W + 0.04, this.mats.white, x - 0.02, y - 0.015, zc, { cast: true });
      if (y > 0.2 && y < 1.9) this._box(0.01, 0.008, W, Mat.led(0xfff1e6, 1.6), x + 0.17, y + 0.36, zc, { receive: false });
    }
    this._box(0.42, 0.1, W + 0.04, this.mats.pink, x - 0.02, 0.05, zc);
    this._collider([0.24, 1.0, W / 2 + 0.05], [x - 0.02, 1.0, zc]);

    // tubs: 3 per tier on 3 tiers in each column, instanced
    this.slots = [];
    for (let c = 0; c < SLIME_KEYS.length; c++) {
      for (let l = 0; l < 3; l++) {
        for (let k = 0; k < 3; k++) {
          this.slots.push({ type: SLIME_KEYS[c], pos: new THREE.Vector3(x + 0.02 - (k % 2) * 0.12, L[l], z0 + c * colW + 0.14 + k * 0.21), taken: false });
        }
      }
    }
    this.tubGeo = this._tubGeometry();
    const n = this.slots.length;
    this.tubBodies = new THREE.InstancedMesh(this.tubGeo.body, this.mats.tub, n);
    this.tubLids = new THREE.InstancedMesh(this.tubGeo.lid, this.mats.lid, n);
    this.tubFills = {};
    this.tubLabels = {};
    for (const key of SLIME_KEYS) {
      const count = this.slots.filter((s) => s.type === key).length;
      this.tubFills[key] = new THREE.InstancedMesh(this.tubGeo.fill, this.mats.fill[key], count);
      this.tubLabels[key] = new THREE.InstancedMesh(this.tubGeo.label, this._labelMaterial(key), count);
    }
    for (const im of [this.tubBodies, this.tubLids, ...Object.values(this.tubFills), ...Object.values(this.tubLabels)]) {
      im.userData.noBatch = true;
      im.castShadow = false;
      im.receiveShadow = true;
      this.group.add(im);
    }
    this._refreshTubs();
  }

  /** A slime tub: tapered clear body, coloured screw lid, slime inside (a full rounded mound), label. */
  _tubGeometry() {
    // 1.4: a bigger tub (≈ 500 ml inside) holding 450 ml: the slime fills ~92 % of it
    const r = 0.057;
    const h = 0.068;
    const prof = [];
    prof.push(new THREE.Vector2(0, 0.002), new THREE.Vector2(r - 0.008, 0), new THREE.Vector2(r - 0.004, 0.003), new THREE.Vector2(r - 0.002, 0.012));
    prof.push(new THREE.Vector2(r, h - 0.006), new THREE.Vector2(r + 0.002, h - 0.004), new THREE.Vector2(r + 0.002, h), new THREE.Vector2(r - 0.002, h));
    const body = new THREE.LatheGeometry(prof, 40);
    const lid = mergeGeometries([
      new THREE.CylinderGeometry(r + 0.004, r + 0.004, 0.014, 40).translate(0, h + 0.007, 0),
      new THREE.TorusGeometry(r + 0.003, 0.0035, 8, 40).rotateX(Math.PI / 2).translate(0, h + 0.0145, 0),
    ].map((g) => g.toNonIndexed()));
    // the slime: up the inside wall, a meniscus where it clings, then heaped up in the middle
    const fp = [];
    const wall = r - 0.0045;
    fp.push(new THREE.Vector2(0.0001, 0.003), new THREE.Vector2(wall - 0.004, 0.003), new THREE.Vector2(wall, 0.008));
    fp.push(new THREE.Vector2(wall + 0.0005, h - 0.013), new THREE.Vector2(wall - 0.002, h - 0.0085));
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const x = (wall - 0.004) * (1 - t);
      fp.push(new THREE.Vector2(Math.max(0.0001, x), h - 0.0085 + 0.0075 * Math.sin((t * Math.PI) / 2) - 0.001 * t * t));
    }
    const fill = new THREE.LatheGeometry(fp, 28);
    // soft lumps: a slime heap is never perfectly round (only the top, so it still meets the wall)
    const pos = fill.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY?.(i);
      if (!(y > h - 0.016)) continue;
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const a = Math.atan2(z, x);
      const rr = Math.hypot(x, z);
      const k = Math.min(1, (y - (h - 0.016)) / 0.01);
      pos.setY(i, y + k * (0.0012 * Math.sin(a * 3 + rr * 90) + 0.0008 * Math.sin(a * 5 - 1.3)));
    }
    fill.computeVertexNormals();
    const label = new THREE.CylinderGeometry(r + 0.0012, r + 0.0005, 0.022, 40, 1, true).translate(0, 0.018, 0);
    return { body, lid, fill, label, r, h };
  }

  _labelMaterial(key) {
    const S = SLIME_TYPES[key];
    const tex = this._canvasTex(512, 64, (ctx, w, h) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#' + S.lid.toString(16).padStart(6, '0');
      ctx.fillRect(0, 0, w, 10);
      ctx.fillRect(0, h - 10, w, 10);
      ctx.fillStyle = '#5a3a4a';
      ctx.font = '800 26px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const x of [w * 0.25, w * 0.75]) ctx.fillText(S.name, x, h / 2 + 1);
    });
    return new THREE.MeshStandardMaterial({ map: tex, color: tone(tex ? 0xffffff : S.lid), roughness: 0.5 });
  }

  _refreshTubs() {
    const per = {};
    const col = new THREE.Color();
    this.slots.forEach((s, i) => {
      const sc = s.taken ? 0 : 1;
      _m.compose(s.pos, _q.setFromAxisAngle(_v.set(0, 1, 0), (i * 1.7) % 6.28), _s.set(sc, sc, sc));
      this.tubBodies.setMatrixAt(i, _m);
      this.tubLids.setMatrixAt(i, _m);
      this.tubLids.setColorAt(i, col.setHex(SLIME_TYPES[s.type].lid));
      const j = (per[s.type] = (per[s.type] ?? -1) + 1);
      this.tubFills[s.type].setMatrixAt(j, _m);
      this.tubLabels[s.type].setMatrixAt(j, _m);
    });
    for (const im of [this.tubBodies, this.tubLids, ...Object.values(this.tubFills), ...Object.values(this.tubLabels)]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
    }
  }

  /** A separate tub (carried / on a desk): its own meshes so the lid can open. */
  _makeTub(type) {
    const g = new THREE.Group();
    g.userData.noBatch = true;
    g.userData.dynamic = true;
    const lidMat = this.mats.lid.clone();
    lidMat.color.copy(tone(SLIME_TYPES[type].lid));
    const body = new THREE.Mesh(this.tubGeo.body, this.mats.tub);
    const fill = new THREE.Mesh(this.tubGeo.fill, this.mats.fill[type]);
    const label = new THREE.Mesh(this.tubGeo.label, this.tubLabels[type].material);
    const lid = new THREE.Group();
    lid.add(new THREE.Mesh(this.tubGeo.lid, lidMat));
    g.add(fill, body, label, lid);
    fill.castShadow = true;
    g.userData.parts = { fill, lid };
    this.group.add(g);
    return g;
  }

  // ------------------------------------------------------------ desks
  _desks() {
    this.desks = [];
    const top = new RoundedBoxGeometry(1.2, 0.04, 0.7, 3, 0.012);
    const leg = new THREE.CylinderGeometry(0.022, 0.018, DESK_TOP - 0.04, 14);
    const tray = new RoundedBoxGeometry(SLIME.tray.w + 0.04, TRAY_H, SLIME.tray.d + 0.04, 3, 0.006);
    const seat = new THREE.CylinderGeometry(0.2, 0.19, 0.05, 28);
    const cleg = new THREE.CylinderGeometry(0.014, 0.012, 0.44, 10);
    const back = new RoundedBoxGeometry(0.36, 0.22, 0.03, 3, 0.012);
    const freeMat = new THREE.MeshBasicMaterial({ map: this._statusTex('이용 가능', '#2fbf86'), color: 0xffffff });
    const busyMat = new THREE.MeshBasicMaterial({ map: this._statusTex('사용 중', '#ff5f8f'), color: 0xffffff });
    this.statusMats = { free: freeMat, busy: busyMat };
    SLIME_DESKS.forEach((D, i) => {
      const t = this._add(new THREE.Mesh(top, this.mats.white), { cast: true });
      t.position.set(D.x, DESK_TOP - 0.02, D.z);
      const edge = this._box(1.2, 0.012, 0.02, this.mats.pink, D.x, DESK_TOP - 0.03, D.z + 0.35);
      edge.scale.y = 1;
      for (const sx of [-0.54, 0.54]) for (const sz of [-0.29, 0.29]) {
        const l = this._add(new THREE.Mesh(leg, this.mats.wood), { cast: true });
        l.position.set(D.x + sx, (DESK_TOP - 0.04) / 2, D.z + sz);
      }
      const tr = this._add(new THREE.Mesh(tray, this.mats.tray));
      tr.position.set(D.x - 0.08, DESK_TOP + TRAY_H / 2, D.z);
      // chair on the player's side
      const cz = D.z + 0.62;
      const s = this._add(new THREE.Mesh(seat, this.mats.pink), { cast: true });
      s.position.set(D.x, 0.47, cz);
      for (const sx of [-0.13, 0.13]) for (const sz of [-0.13, 0.13]) {
        const l = this._add(new THREE.Mesh(cleg, this.mats.wood));
        l.position.set(D.x + sx, 0.22, cz + sz);
      }
      const b = this._add(new THREE.Mesh(back, this.mats.pink), { cast: true });
      b.position.set(D.x, 0.72, cz + 0.17);
      this._box(0.02, 0.26, 0.02, this.mats.wood, D.x - 0.15, 0.6, cz + 0.17);
      this._box(0.02, 0.26, 0.02, this.mats.wood, D.x + 0.15, 0.6, cz + 0.17);
      // number + status sign (acrylic stand at the back of the desk)
      const stand = this._box(0.16, 0.1, 0.012, Mat.acrylic(0xffffff, 0.4), D.x + 0.44, DESK_TOP + 0.05, D.z - 0.3, { receive: false });
      stand.renderOrder = 1;
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.09), freeMat);
      sign.position.set(D.x + 0.44, DESK_TOP + 0.05, D.z - 0.293);
      sign.userData.noBatch = true;
      this.group.add(sign);
      // pendant lamp
      this._box(0.004, 0.9, 0.004, Mat.anodizedBlack(), D.x, SLIME_ROOM.height - 0.45, D.z);
      const shade = this._add(new THREE.Mesh(new THREE.SphereGeometry(0.16, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), this.mats.white));
      shade.position.set(D.x, SLIME_ROOM.height - 0.98, D.z);
      const bulb = this._add(new THREE.Mesh(new THREE.CircleGeometry(0.13, 28), Mat.led(0xfff0e0, 1.5)), { receive: false });
      bulb.rotation.x = Math.PI / 2;
      bulb.position.set(D.x, SLIME_ROOM.height - 0.985, D.z);
      const blob = makeBlob(1.5, 1.0, 0.5);
      blob.position.set(D.x, 0.005, D.z + 0.1);
      this.group.add(blob);
      this._collider([0.62, DESK_TOP / 2, 0.37], [D.x, DESK_TOP / 2, D.z]);
      this._collider([0.21, 0.4, 0.21], [D.x, 0.4, cz + 0.02]);
      const desk = {
        i,
        x: D.x,
        z: D.z,
        tray: new THREE.Vector3(D.x - 0.08, DESK_TOP + TRAY_H, D.z),
        jarSpot: new THREE.Vector3(D.x + 0.43, DESK_TOP, D.z - 0.08),
        lidSpot: new THREE.Vector3(D.x + 0.43, DESK_TOP, D.z + 0.13),
        stand: new THREE.Vector3(D.x, 0, cz + 0.35),
        chair: new THREE.Vector3(D.x, 0, cz),
        sign,
        jar: null,
        type: null,
        lidOpen: false,
        slimeOut: false,
      };
      this.desks.push(desk);
      this.interactables.push({
        id: 'slime-desk' + i,
        position: new THREE.Vector3(D.x, 1.0, D.z + 0.45),
        facing: new THREE.Vector3(0, 0, 1),
        radius: 1.7,
        label: () => this._deskLabel(desk),
        interact: () => this._deskInteract(desk),
      });
    });
    this.interactables.push({
      id: 'slime-shelf',
      position: new THREE.Vector3(this.shelf.x + 0.2, 1.0, this.shelf.zc),
      facing: new THREE.Vector3(1, 0, 0),
      radius: 3.4,
      label: () => (this.carrying ? `E — ${SLIME_TYPES[this.carrying.type].name} 진열대에 반납하기` : 'E — 슬라임 고르기 (진열대)'),
      interact: () => (this.carrying ? this._returnCarried() : this.openPicker()),
    });
  }

  _statusTex(text, color) {
    return this._canvasTex(256, 160, (ctx, w, h) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(40, h / 2, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4a3040';
      ctx.font = '900 44px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 70, h / 2 + 2);
    });
  }

  _signs() {
    const R = SLIME_ROOM;
    // big neon over the shelf
    const neon = this._add(new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.6), new THREE.MeshBasicMaterial({
      map: neonTexture('SLIME CAFE · 슬라임 체험존', { color: '#ff8fc8', font: '900 104px "Apple SD Gothic Neo", "Malgun Gothic", "Arial Black", sans-serif' }),
      transparent: true,
      depthWrite: false,
      color: new THREE.Color(1.5, 1.5, 1.5),
    })), { receive: false });
    neon.position.set(R.x0 + 0.06, 2.45, this.shelf.zc);
    neon.rotation.y = Math.PI / 2;
    // the arcade side of the door: sign above it
    const out = this._add(new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.42), new THREE.MeshBasicMaterial({
      map: neonTexture('SLIME ZONE 슬라임 →', { color: '#ff9fd6', font: '900 110px "Apple SD Gothic Neo", "Malgun Gothic", "Arial Black", sans-serif' }),
      transparent: true,
      depthWrite: false,
      color: new THREE.Color(1.6, 1.6, 1.6),
    })), { receive: false });
    out.position.set(R.x1 + 0.03, 2.86, (R.door.z0 + R.door.z1) / 2);
    out.rotation.y = Math.PI / 2;
    // product plaques: name, character, description under each column (one atlas, one mesh)
    const rows = SLIME_KEYS.map((k) => SLIME_TYPES[k]);
    const tex = this._canvasTex(1024, 256 * rows.length, (ctx, w) => {
      rows.forEach((S, i) => {
        const y = i * 256;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, y, w, 256);
        ctx.fillStyle = '#' + S.lid.toString(16).padStart(6, '0');
        ctx.fillRect(0, y, 22, 256);
        ctx.fillStyle = '#4a2f3d';
        ctx.font = '900 64px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
        ctx.fillText(`${S.emoji} ${S.name}`, 50, y + 82);
        ctx.fillStyle = '#c0457a';
        ctx.font = '800 42px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
        ctx.fillText(S.short, 52, y + 140);
        ctx.fillStyle = '#6a5560';
        ctx.font = '600 32px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
        const words = S.desc;
        const mid = Math.ceil(words.length / 2);
        const cut = words.lastIndexOf(' ', mid) > 10 ? words.lastIndexOf(' ', mid) : mid;
        ctx.fillText(words.slice(0, cut), 52, y + 192);
        ctx.fillText(words.slice(cut).trim(), 52, y + 232);
      });
    });
    const n = rows.length;
    const geos = rows.map((S, i) => {
      const g = new THREE.PlaneGeometry(0.6, 0.15);
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setY(k, 1 - (i + 1) / n + uv.getY(k) / n);
      g.rotateY(Math.PI / 2);
      g.translate(this.shelf.x + 0.195, 0.24, this.shelf.z0 + (i + 0.5) * this.shelf.colW);
      return g;
    });
    this._add(new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : 0xffeef5 })), { receive: false });
    // a little welcome board by the door
    const board = this._canvasTex(512, 640, (ctx, w, h) => {
      ctx.fillStyle = '#fff6fa';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#ff9fc6';
      ctx.lineWidth = 14;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#c0457a';
      ctx.font = '900 60px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('슬라임 체험 방법', w / 2, 100);
      ctx.fillStyle = '#4a2f3d';
      ctx.font = '700 36px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ['1. 진열대에서 슬라임 고르기', '2. 빈 책상에 내려놓기', '3. 뚜껑을 열고 만지기', '4. 용기에 담고 반납하기'].forEach((t, i) => ctx.fillText(t, w / 2, 200 + i * 80));
      ctx.fillStyle = '#9a7a88';
      ctx.font = '600 28px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ctx.fillText('책상 1개에 1명씩 이용해 주세요', w / 2, 560);
    });
    const easel = this._add(new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.62), new THREE.MeshStandardMaterial({ map: board, color: tone(board ? 0xffffff : 0xfff6fa), roughness: 0.7 })));
    easel.position.set(R.x1 - 0.5, 1.15, R.door.z1 + 0.55);
    easel.rotation.y = -Math.PI / 2 - 0.4;
    const eb = this._box(0.03, 1.2, 0.03, this.mats.wood, R.x1 - 0.47, 0.6, R.door.z1 + 0.6);
    eb.rotation.y = -0.4;
  }

  // ------------------------------------------------------------ UI
  _ui() {
    if (typeof document === 'undefined' || !document.createElement) return;
    const root = document.getElementById('hud') || document.body;
    const pick = document.createElement('div');
    pick.id = 'slime-pick';
    pick.className = 'panel hidden';
    root.appendChild(pick);
    const tools = document.createElement('div');
    tools.id = 'slime-tools';
    tools.className = 'hidden';
    root.appendChild(tools);
    // 1.4.3: one button folds the bottom tool panel away (only the slime and the hands stay on screen)
    const toggle = document.createElement('button');
    toggle.id = 'slime-menu-toggle';
    toggle.type = 'button';
    toggle.className = 'hidden';
    toggle.addEventListener('click', () => this.toggleMenu());
    root.appendChild(toggle);
    this.ui = { pick, tools, toggle };
    this._menuCollapsed = false;
    this._setMenuLabel();
  }

  toggleMenu(collapse = !this._menuCollapsed) {
    this._menuCollapsed = collapse;
    document.body?.classList?.toggle('slime-menu-collapsed', collapse);
    this._setMenuLabel();
    this._toggleAt = null;
    if (this.session) this._applyView();
  }

  _setMenuLabel() {
    const t = this.ui?.toggle;
    if (!t) return;
    t.textContent = this._menuCollapsed ? '▲ 메뉴 열기' : '▼ 메뉴 접기';
    t.setAttribute('aria-expanded', String(!this._menuCollapsed));
  }

  /** The toggle sits just above the open panel, or in the bottom-right corner when it is folded. */
  _placeMenuToggle() {
    const t = this.ui?.toggle;
    if (!t?.style) return;
    const h = this._menuCollapsed ? 0 : this.ui.tools.offsetHeight || 0;
    if (h === this._toggleAt) return;
    this._toggleAt = h;
    t.style.bottom = h ? `calc(max(12px, env(safe-area-inset-bottom)) + ${h + 8}px)` : '';
  }

  openPicker() {
    const P = this.ui?.pick;
    if (!P) return;
    const cards = SLIME_KEYS.map((k) => {
      const S = SLIME_TYPES[k];
      const lid = '#' + S.lid.toString(16).padStart(6, '0');
      const body = '#' + S.color.toString(16).padStart(6, '0');
      return `<button class="slime-card" data-k="${k}" style="--lid:${lid};--body:${body}">
        <span class="sc-tub"><span class="sc-lid"></span><span class="sc-fill"></span></span>
        <span class="sc-name">${S.emoji} ${S.name}</span><span class="sc-short">${S.short}</span>
        <span class="sc-desc">${S.desc}</span><span class="sc-count">${this.inventory[k] ? `체험 ${this.records[k].sessions}회 · 수집함` : '처음이에요'}</span></button>`;
    }).join('');
    const got = SLIME_KEYS.filter((k) => this.inventory[k]).length;
    P.innerHTML = `<div class="settings-title">🧪 슬라임 고르기 <span class="muted">컬렉션 ${got}/${SLIME_KEYS.length}</span></div><div class="slime-grid">${cards}</div><button class="sbtn wide" id="slime-pick-close">닫기</button>`;
    P.classList.remove('hidden');
    this.game.uiOpen = true;
    this.game.input.exitLock();
    P.querySelectorAll('.slime-card').forEach((b) => b.addEventListener('click', () => this.pick(b.dataset.k)));
    P.querySelector('#slime-pick-close').addEventListener('click', () => this.closePicker());
  }

  closePicker() {
    this.ui?.pick.classList.add('hidden');
    this.game.uiOpen = false;
    if (this.game.mode === 'walk') this.game.input.requestLock();
  }

  /** Take a tub of this slime from the shelf into the hand (and into the inventory). */
  pick(type) {
    if (this.carrying) return false;
    const slot = this.slots.find((s) => s.type === type && !s.taken);
    if (!slot) return false;
    slot.taken = true;
    this._refreshTubs();
    const g = this._makeTub(type);
    g.position.copy(slot.pos);
    this.carrying = { type, group: g, slot, from: slot.pos.clone(), t: 0 };
    const first = !this.inventory[type];
    this.inventory[type]++;
    const got = SLIME_KEYS.filter((k) => this.inventory[k]).length;
    this.closePicker();
    this.game.hud.toast(`🧪 ${SLIME_TYPES[type].name}을(를) 집었습니다${first ? ` · 컬렉션 등록 (${got}/${SLIME_KEYS.length})` : ''} — 빈 책상으로 가져가세요`, 'prize', 3);
    this.sound.slimeTub?.('pick');
    this._renderRecords();
    return true;
  }

  _returnCarried() {
    const c = this.carrying;
    if (!c) return;
    this.carrying = null;
    this.group.remove(c.group);
    c.slot.taken = false;
    this._refreshTubs();
    this.game.hud.toast(`${SLIME_TYPES[c.type].emoji} ${SLIME_TYPES[c.type].name}을(를) 반납했습니다`, 'info', 2);
    this.sound.slimeTub?.('put');
  }

  _deskLabel(desk) {
    const n = desk.i + 1;
    if (this.carrying) return desk.jar ? `책상 ${n} — 사용 중` : `E — 책상 ${n}에 ${SLIME_TYPES[this.carrying.type].name} 내려놓기`;
    if (desk.jar) return `E — 책상 ${n}: ${SLIME_TYPES[desk.type].name} 체험하기`;
    return `책상 ${n} (비어 있음) — 진열대에서 슬라임을 골라 오세요`;
  }

  _deskInteract(desk) {
    if (this.carrying) {
      if (desk.jar) {
        this.game.hud.toast(`책상 ${desk.i + 1}은(는) 사용 중입니다. 다른 책상을 이용해 주세요`, 'warn', 2);
        return;
      }
      const c = this.carrying;
      this.carrying = null;
      desk.jar = c.group;
      desk.type = c.type;
      desk.slot = c.slot;
      desk.lidOpen = false;
      desk.slimeOut = false;
      desk.tubLeft = SLIME.particles; // a full tub
      desk.place = { from: c.group.position.clone(), t: 0 };
      this.sound.slimeTub?.('put');
      this.startSession(desk);
      return;
    }
    if (desk.jar) this.startSession(desk);
  }

  // ------------------------------------------------------------ session
  startSession(desk) {
    const g = this.game;
    this.session = { desk, sim: desk.sim || null, view: 0, pointers: new Map(), started: performance.now(), lastStats: null, uiKey: '' };
    if (this.sound.ctx) this.audio.init(); // 2.1: start loading the recordings now (they are ready by the time the lid is open)
    g.mode = 'slime';
    g.input.exitLock();
    g.player.teleport(desk.stand.x, desk.stand.z, 0);
    g.player.avatar.setVisible(false);
    g.hud.setPrompt(null);
    g.hud.setCrosshair(false);
    this.tool = 'hand';
    this._viewLift = 0;
    this._applyView();
    // 1.3: first-person hands (built the first time the player sits down, not while loading)
    if (!this.hands) this.hands = new SlimeHands(this.scene);
    this.hands.build();
    this.ui?.tools.classList.remove('hidden');
    this.ui?.toggle?.classList.remove('hidden');
    this._toggleAt = null;
    document.body.classList?.add('slime-mode');
    this._renderTools(true);
    // 1.4.4: no pop-up text over the slime (the panel's hint line says how to open the lid)
  }

  _applyView() {
    const s = this.session;
    const d = s.desk;
    const cam = this.renderer.camera;
    const hfov = 2 * Math.atan(Math.tan((cam.fov * Math.PI) / 180 / 2) * cam.aspect);
    const out = !!(s.sim && s.sim.n > 0);
    this._viewOut = out;
    let idx = s.view % 3;
    if (idx === 0 && !out) idx = 1; // lid still closed: the wide view with the tub
    let v;
    if (idx === 0) {
      // 1.4.3: close-up at 50° on the slime itself: it fills the middle of the screen
      const c = s.sim.centroid();
      const look = new THREE.Vector3(d.tray.x + c.u, d.tray.y + 0.008, d.tray.z + c.v);
      const dist = Math.max(0.33, 0.175 / Math.tan(hfov / 2)); // ≈ 35 cm of mat across the screen (about half the old distance)
      const el = (50 * Math.PI) / 180;
      v = { pos: look.clone().add(new THREE.Vector3(0, Math.sin(el) * dist, Math.cos(el) * dist)), look };
      if (cam.aspect < 1 && !this._menuCollapsed) look.z += 0.03; // the toolbar covers the bottom of a tall screen
    } else {
      const views = [
        { pos: new THREE.Vector3(d.tray.x + 0.04, 1.27, d.z + 0.4), look: new THREE.Vector3(d.tray.x + 0.05, DESK_TOP, d.z - 0.03) },
        { pos: new THREE.Vector3(d.tray.x, 1.22, d.z + 0.12), look: new THREE.Vector3(d.tray.x, DESK_TOP, d.z - 0.03) },
      ];
      v = views[idx - 1];
      // keep the mat and the tub (≈ 1 m across) in view on any screen shape (phones in portrait)
      const need = 0.5 / Math.tan(hfov / 2) + 0.12;
      const dir = v.pos.clone().sub(v.look);
      const dist = dir.length();
      if (need > dist) v.pos.copy(v.look).addScaledVector(dir.normalize(), need);
      if (cam.aspect < 1) v.look.z += 0.06; // the toolbar covers the bottom of a tall screen
    }
    // a big 바풍 stands up to ~30 cm: step back and look a little higher so it stays in view
    const lift = this._viewLift || 0;
    if (lift > 0) {
      v.pos.y += lift * 1.3;
      v.pos.z += lift * 1.1;
      v.look.y += lift * 0.55;
    }
    this.game.cameraRig.setFocus(v);
  }

  endSession() {
    const s = this.session;
    if (!s) return;
    this._releaseAll();
    this._saveStats();
    this.session = null;
    const g = this.game;
    g.mode = 'walk';
    g.cameraRig.setFocus(null);
    g.player.avatar.setVisible(g.cameraRig.mode === 'third');
    g.hud.setCrosshair(g.cameraRig.mode === 'first');
    this.ui?.tools.classList.add('hidden');
    this.ui?.toggle?.classList.add('hidden');
    document.body.classList?.remove('slime-mode');
    this.hands?.hide();
    this.hover = null;
    this._quiet();
    g.input.requestLock();
  }

  /** Let go of everything the fingers / buttons hold. */
  _releaseAll() {
    const s = this.session;
    if (!s) return;
    for (const k of [0, 1]) if (s.sim?.[k ? 'hand2' : 'hand'] && !s.sim.gest) s.sim.release(k);
    s.pointers?.clear();
    this.holdBtn = null;
    if (s.sim?.bp) {
      s.sim.setBlow(0);
      s.sim.bp.edge = false;
    }
  }

  _quiet() {
    this.audio.stop();
    this._lastAudio = 'IDLE';
    this.audioState = 'IDLE';
  }

  openLid() {
    const s = this.session;
    if (!s || s.desk.lidOpen || s.desk.place) return;
    const d = s.desk;
    d.lidOpen = true;
    d.lidAnim = { t: 0, open: true };
    this.sound.slimeTub?.('open');
    if (this.sound.ctx) {
      this.audio.init();
      this.audio.setType(d.type);
    }
    if (!d.sim) {
      const spec = SLIME_TYPES[d.type];
      d.sim = new SlimeSim(d.type, spec, this._sheetMat(d.type), {
        flakeMat: this.mats.flake,
        beadMat: this.mats.bead,
        bubbleMat: this._bubbleMat(),
        filmMat: this._filmMat(d.type),
        dropMat: this.mats.fill[d.type],
        tone: ROOM_K,
      });
      d.sim.mesh.position.copy(d.tray);
      if (this.simMaxDt) d.sim.maxDt = this.simMaxDt;
      this.group.add(d.sim.mesh);
    }
    s.sim = d.sim;
    d.sim.active = true;
    for (const k in d.sim.stats) d.sim.stats[k] = 0;
    s.lastStats = null;
    this.records[d.type].sessions++;
    d.pendingScoop = 0.55; // the first scoop comes out once the lid is off
    this._renderTools(true);
  }

  /** Scoop (more) slime out of the tub onto the mat: the tub's level drops. */
  scoopMore() {
    const s = this.session;
    if (!s || !s.sim || !s.desk.lidOpen) return false;
    const d = s.desk;
    const sim = s.sim;
    if (d.tubLeft <= 0 || sim.busy || sim.bp) return false;
    const per = Math.round(SLIME.particles / SLIME.scoops);
    let tu = 0.03;
    let tv = 0;
    if (sim.n) {
      const c = sim.centroid();
      tu = Math.min(0.13, c.u + 0.1);
      tv = c.v + 0.03;
    }
    const got = sim.scoop(Math.min(per, d.tubLeft), SLIME.tray.w / 2 - 0.03, -0.08, tu, tv);
    if (!got) return false;
    d.tubLeft -= got;
    d.slimeOut = true;
    d.sim.mesh.visible = true;
    this._tubLevel(d);
    this._renderTools(true);
    return true;
  }

  /** Slime level in the desk's tub (full = SLIME.particles left in it). */
  _tubLevel(d) {
    const f = d.jar?.userData.parts.fill;
    if (!f) return;
    const k = (d.tubLeft ?? SLIME.particles) / SLIME.particles;
    f.visible = k > 0.01;
    f.scale.set(1, Math.max(0.03, k), 1);
  }

  putBack() {
    const s = this.session;
    if (!s || !s.sim || !s.desk.slimeOut || s.sim.anim) return;
    const d = s.desk;
    this._releaseAll();
    s.sim.returnTo(SLIME.tray.w / 2 - 0.03, -0.08, () => {
      d.slimeOut = false;
      d.tubLeft = SLIME.particles; // everything merges back into the tub
      this._tubLevel(d);
      d.sim.mesh.visible = false;
      d.lidOpen = false;
      d.lidAnim = { t: 0, open: false };
      this.sound.slimeTub?.('close');
      this._saveStats();
      this._renderTools(true);
    });
    this.audio.event('scoop', 0.8);
    this._renderTools(true);
  }

  /** Lid closed: take the tub back into the hand (desk becomes free). */
  takeTub() {
    const s = this.session;
    if (!s || s.desk.slimeOut || s.desk.lidOpen) return;
    const d = s.desk;
    this.endSession();
    this.carrying = { type: d.type, group: d.jar, slot: d.slot, from: d.jar.position.clone(), t: 0 };
    this._freeDesk(d);
    this.game.hud.toast('슬라임을 들었습니다 — 다른 책상이나 진열대로 가져가세요', 'info', 2.2);
  }

  /** Lid closed: return the tub to the shelf from the desk. */
  returnFromDesk() {
    const s = this.session;
    if (!s || s.desk.slimeOut || s.desk.lidOpen) return;
    const d = s.desk;
    this.endSession();
    this.group.remove(d.jar);
    d.slot.taken = false;
    this._refreshTubs();
    this.game.hud.toast(`${SLIME_TYPES[d.type].emoji} ${SLIME_TYPES[d.type].name} 반납 완료 — 다른 슬라임도 골라 보세요`, 'info', 2.4);
    this._freeDesk(d);
  }

  _freeDesk(d) {
    if (d.sim) {
      this.group.remove(d.sim.mesh);
      d.sim.dispose();
    }
    Object.assign(d, { jar: null, type: null, slot: null, sim: null, lidOpen: false, slimeOut: false, lidAnim: null, place: null, tubLeft: SLIME.particles, pendingScoop: 0 });
  }

  _saveStats() {
    const s = this.session;
    if (!s || !s.sim) return;
    const st = s.sim.stats;
    const prev = s.lastStats || {};
    const r = this.records[s.desk.type];
    for (const k of SUM_STATS) r[k] += st[k] - (prev[k] || 0);
    r.maxStretch = Math.max(r.maxStretch, st.maxStretch);
    r.bapungBest = Math.max(r.bapungBest, st.bapungBest);
    r.bapungMax = Math.max(r.bapungMax, st.bapungMax);
    s.lastStats = { ...st };
    this._renderRecords();
  }

  // ------------------------------------------------------------ toolbar
  _uiState() {
    const s = this.session;
    const d = s.desk;
    const sim = s.sim;
    const B = sim?.bp;
    return [this.tool, d.lidOpen, d.slimeOut, (d.tubLeft ?? 0) > 0, !!B, !!sim?.busy, sim?.anim?.kind || ''].join('|');
  }

  _renderTools(force = false) {
    const T = this.ui?.tools;
    const s = this.session;
    if (!T || !s) return;
    const key = this._uiState();
    if (!force && key === s.uiKey) return;
    s.uiKey = key;
    const d = s.desk;
    const S = SLIME_TYPES[d.type];
    const out = d.slimeOut;
    const sim = s.sim;
    const B = sim?.bp;
    const tool = this.tool;
    const btn = (id, label, on = true, extra = '') => (on ? `<button class="sbtn st-${id}${extra}" data-a="${id}">${label}</button>` : '');
    const hold = (id, label) => `<button class="sbtn st-${id} st-hold" data-hold="${id}">${label}</button>`;
    const tabs = out
      ? `<div class="st-tabs">${btn('tool-hand', '🤏 손', true, tool === 'hand' ? ' on' : '')}${btn('tool-rub', '🖐 문지르기', true, tool === 'rub' ? ' on' : '')}</div>`
      : '';
    let hint = '';
    let row = '';
    if (!d.lidOpen) {
      hint = '뚜껑을 탭하거나 [뚜껑 열기]';
      row = `${btn('open', '🫙 뚜껑 열기')}${btn('take', '✋ 들고 가기')}${btn('return', '↩ 반납하기')}`;
    } else if (!out) {
      hint = '슬라임을 꺼내는 중…';
      row = btn('scoop', '🥄 꺼내기', (d.tubLeft ?? 0) > 0);
    } else {
      // 1.4: no bubble mode — a thin sheet that is lifted or pulled apart quickly traps air by itself
      hint = B
        ? '바풍: 주변 슬라임을 바깥으로 당기면 더 부풀고 · 바풍을 꾹 누르면 공기가 빠지고 · 톡 치면 터져요'
        : tool === 'rub'
          ? '드래그: 문지르기 · 탭: 찌르기 · 꾹 누르고 있기: 누르기'
          : '드래그: 늘리기 · 탭: 찌르기 · 꾹 누르기 · 두 손가락 / Shift+드래그: 양쪽 당기기 · 넓게 편 뒤 양손으로 가장자리를 들어 올렸다 놓으면 밑에 공기가 갇혀요';
      row = `${btn('scoop', `🥄 더 꺼내기`, (d.tubLeft ?? 0) > 0)}${btn('pull', '↔ 양쪽 당기기')}${btn('spread', '🖐 넓게 펴기')}${btn('fold', '📄 접기')}${btn('knead', '✊ 주무르기')}${btn('back', '🫙 용기에 담기')}`;
    }
    T.innerHTML = `<div class="st-head">${S.emoji} <b>${S.name}</b> · 책상 ${d.i + 1} <span class="muted">${S.short}</span></div>
      ${tabs}<div class="st-hint">${hint}</div><div class="st-live" id="st-live"></div>
      <div class="st-row">${row}${btn('view', '📷 시점')}${btn('exit', '나가기')}</div>
      <div class="st-stats" id="st-stats">${sim ? this._statText(sim.stats) : ''}</div>`;
    T.querySelectorAll('button[data-a]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      this.action(b.dataset.a);
    }));
    T.querySelectorAll('button[data-hold]').forEach((b) => {
      const on = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.holdBtn = b.dataset.hold;
      };
      const off = () => {
        if (this.holdBtn === b.dataset.hold) this.holdBtn = null;
      };
      b.addEventListener('pointerdown', on);
      b.addEventListener('pointerup', off);
      b.addEventListener('pointerleave', off);
      b.addEventListener('pointercancel', off);
    });
    this._liveText();
  }

  _statText(st) {
    const bp = st.bapungTries ? ` · 바풍 ${st.bapungSuccess}성공/${st.bapungBursts}터짐 · 최고 ${Math.round(st.bapungBest * 100)} cm` : '';
    return `늘리기 ${st.stretches} · 누르기 ${st.presses} · 찌르기 ${st.pokes} · 접기 ${st.folds} · 주무르기 ${st.kneads} · 최대 ${Math.round(st.maxStretch * 100)} cm · ${Math.round(st.seconds)}초${bp}`;
  }

  /** The live line: tub level, spread gauge, bubble size and film. */
  _liveText() {
    const el = typeof document !== 'undefined' ? document.getElementById?.('st-live') : null;
    const s = this.session;
    if (!el || !s) return;
    // 2.1: a sound file that is missing / failed to load is reported here (there is no stand-in sound)
    const err = this.audio.error;
    let w = document.getElementById?.('st-audio-err');
    if (err && !w && el.parentElement) {
      w = document.createElement('div'); // (the panel is re-rendered: put it back when it is gone)
      w.id = 'st-audio-err';
      w.className = 'st-live';
      w.style.color = '#ffb4b4';
      el.parentElement.insertBefore(w, el);
    }
    const errText = err ? `⚠ ${err}` : '';
    if (w && w.textContent !== errText) w.textContent = errText;
    const d = s.desk;
    const sim = s.sim;
    const tub = `통 ${Math.round(((d.tubLeft ?? SLIME.particles) / SLIME.particles) * 100)}%`;
    if (!sim || !d.slimeOut) {
      el.textContent = d.lidOpen ? tub : '';
      return;
    }
    const B = sim.bp;
    if (!B) {
      el.textContent = tub;
      return;
    }
    const risk = Math.min(1, B.risk || 0);
    const cls = risk > 0.85 ? 'danger' : risk > 0.65 ? 'warn' : '';
    const ok = B.D >= SLIME.bapung.minDiameter && B.H > B.a * 0.75;
    el.innerHTML = `🎈 지름 <b>${(B.D * 100).toFixed(1)} cm</b> · 높이 ${(B.H * 100).toFixed(1)} cm · 막 두께 ${(B.t * 1000).toFixed(2)} mm
      <span class="gauge ${cls}"><i style="width:${Math.round(risk * 100)}%"></i></span> ${risk > 0.85 ? '터지기 직전!' : risk > 0.65 ? '얇아지는 중' : ''}
      ${ok ? (B.success ? ` · ✔ 성공 ${(B.success * 100).toFixed(1)} cm` : ' · 손을 떼고 유지하면 성공') : ` · 성공: 지름 ${SLIME.bapung.minDiameter * 100} cm 이상`}`;
  }

  action(a) {
    const s = this.session;
    if (!s) return;
    const sim = s.sim;
    const d = s.desk;
    switch (a) {
      case 'open': this.openLid(); break;
      case 'scoop': this.scoopMore(); break;
      case 'pull': sim?.pullApart(false); break;
      case 'fold': sim?.fold(); break;
      case 'knead': sim?.knead(); break;
      case 'spread': sim?.spreadOut(); break;
      case 'back': this.putBack(); break;
      case 'take': this.takeTub(); break;
      case 'return': this.returnFromDesk(); break;
      case 'tool-hand': this.tool = 'hand'; break;
      case 'tool-rub': this.tool = 'rub'; break;
      case 'view': s.view++; this._applyView(); break;
      case 'exit': this.endSession(); break;
      default: break;
    }
    this._renderTools(true);
  }

  handleInput(inp) {
    if (!this.session) return;
    const s = this.session;
    if (inp.justPressed('Escape') || inp.justPressed('KeyE') || inp.justPressed('KeyQ')) return this.endSession();
    if (inp.justPressed('KeyF')) this.action('view');
    if (inp.justPressed('Digit1')) this.action('tool-hand');
    if (inp.justPressed('Digit2')) this.action('tool-rub');
    if (inp.justPressed('KeyC')) this.action('scoop');
    if (inp.justPressed('KeyU')) this.action('back');
    if (inp.justPressed('KeyZ')) this.action('fold');
    if (inp.justPressed('KeyX')) this.action('knead');
    if (inp.justPressed('KeyV')) this.action('pull');
    if (inp.justPressed('KeyS')) this.action('spread');
    if (inp.justPressed('Space') && !s.desk.lidOpen) this.action('open');
    inp.consumeMouse();
  }

  // ------------------------------------------------------------ pointer (mouse / touch)
  _pointerHandlers() {
    const el = this.renderer?.renderer?.domElement;
    if (!el || !el.addEventListener) return;
    el.addEventListener('pointerdown', (e) => this._down(e));
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerup', (e) => this._up(e));
    el.addEventListener('pointercancel', (e) => this._up(e, true));
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pointerup', () => (this.holdBtn = null));
  }

  /** Pointer -> tray coordinates (u along the desk, v towards the player). */
  _trayPoint(e) {
    const s = this.session;
    const el = this.renderer.renderer.domElement;
    const r = el.getBoundingClientRect();
    _ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    _ray.setFromCamera(_ndc, this.renderer.camera);
    _plane.constant = -(s.desk.tray.y);
    const hit = _ray.ray.intersectPlane(_plane, _v2);
    if (!hit) return null;
    return { u: hit.x - s.desk.tray.x, v: hit.z - s.desk.tray.z, x: hit.x, z: hit.z };
  }

  /** Where the pointer ray (set by the last _trayPoint) meets the 바풍 sphere: height above the tray, or null. */
  _bubbleHit(B, d) {
    if (!B || B.H < 0.004) return null;
    const sim = this.session.sim;
    const M = sim.filmMesh;
    _sph.center.set(d.tray.x + B.u, d.tray.y + (M ? M.position.y : B.c), d.tray.z + B.v);
    _sph.radius = B.R;
    const hit = _ray.ray.intersectSphere(_sph, _v);
    if (!hit) return null;
    const y = hit.y - d.tray.y;
    return y > -0.002 ? y : null;
  }

  _down(e) {
    const s = this.session;
    if (!s) return;
    const p = this._trayPoint(e);
    if (!p) return;
    try {
      e.target.setPointerCapture?.(e.pointerId);
    } catch {
      /* fine */
    }
    const d = s.desk;
    const now = performance.now();
    const rec = { ...p, sx: e.clientX, sy: e.clientY, t: now, mt: now, hand: -1, mode: 'none', lastU: p.u, lastV: p.v, moved: 0, speed: 0, frames: 0 };
    s.pointers.set(e.pointerId, rec);
    const onJar = Math.hypot(p.x - d.jarSpot.x, p.z - d.jarSpot.z) < 0.09;
    // the tub: tap the lid to open it, tap the open tub to scoop more out
    if (onJar) {
      if (!d.lidOpen && !d.slimeOut) this.openLid();
      else if (d.lidOpen) this.scoopMore();
      rec.mode = 'used';
      return;
    }
    const sim = s.sim;
    if (!sim || !d.slimeOut || sim.anim || sim.gest) return;
    const B = sim.bp;
    if (B) {
      // 바풍: a finger on the base ring holds the film's edge and blows; on the bubble: tap = pop, hold = let air out
      const hitY = this._bubbleHit(B, s.desk);
      if (hitY != null && hitY > 0.02) {
        rec.mode = 'film';
        return;
      }
      if ((hitY != null || sim._hitFilm(p.u, p.v)) && !sim.onFilmEdge(p.u, p.v)) {
        rec.mode = 'film';
        return;
      }
    }
    const used = new Set([...s.pointers.values()].map((q) => q.hand));
    const hand = used.has(0) ? (used.has(1) ? -1 : 1) : 0;
    const onSlime = sim.touches(p.u, p.v) || sim.nearest(p.u, p.v) < 0.022;
    if (this.tool === 'rub') {
      rec.mode = onSlime ? 'rubWait' : 'none';
      return;
    }
    // a finger catches the slime under it, or its edge within ~2 cm (hold still = press, tap = poke)
    if (hand >= 0 && onSlime && sim.grabAt(hand, p.u, p.v)) {
      rec.hand = hand;
      rec.mode = 'grab';
      // Shift + drag: the other hand pulls the opposite side
      if (e.shiftKey && hand === 0 && !used.has(1)) {
        const c = sim.centroid();
        rec.mirror = { u: 2 * c.u - p.u, v: 2 * c.v - p.v };
        sim.grabAt(1, rec.mirror.u, rec.mirror.v);
      }
    }
  }

  _move(e) {
    const s = this.session;
    if (!s) return;
    const rec = s.pointers.get(e.pointerId);
    if (!rec) {
      // a mouse moving over the mat: the right hand follows it, index finger ready
      if (e.pointerType === 'mouse') {
        const hp = this._trayPoint(e);
        this.hover = hp ? { u: hp.u, v: hp.v, t: performance.now() } : null;
      }
      return;
    }
    const p = this._trayPoint(e);
    if (!p) return;
    const sim = s.sim;
    const now = performance.now();
    const dt = Math.max(1, now - rec.mt) / 1000;
    rec.moved = Math.max(rec.moved, Math.hypot(e.clientX - rec.sx, e.clientY - rec.sy));
    const du = p.u - rec.lastU;
    const dv = p.v - rec.lastV;
    rec.speed = Math.hypot(du, dv) / dt;
    if (rec.mode === 'press' && sim && this.tool !== 'rub' && Math.hypot(e.clientX - (rec.px ?? rec.sx), e.clientY - (rec.py ?? rec.sy)) > 14) {
      const used = new Set([...s.pointers.values()].map((q) => q.hand));
      const hand = used.has(0) ? (used.has(1) ? -1 : 1) : 0;
      if (hand >= 0 && sim.grabAt(hand, p.u, p.v)) {
        rec.mode = 'grab';
        rec.hand = hand;
        rec.u = p.u;
        rec.v = p.v;
      }
    }
    if (rec.mode === 'grab' && sim) {
      sim.moveHand(rec.hand, p.u, p.v);
      if (rec.mirror) sim.moveHand(1, rec.mirror.u - (p.u - rec.u), rec.mirror.v - (p.v - rec.v));
    } else if ((rec.mode === 'rubWait' && rec.moved > 4) || rec.mode === 'rub' || (rec.mode === 'press' && this.tool === 'rub' && Math.hypot(e.clientX - (rec.px ?? rec.sx), e.clientY - (rec.py ?? rec.sy)) > 10)) {
      rec.mode = 'rub';
      sim?.rub(rec.lastU, rec.lastV, du, dv, dt);
    }
    rec.u = rec.mode === 'grab' ? rec.u : p.u;
    rec.v = rec.mode === 'grab' ? rec.v : p.v;
    rec.cu = p.u;
    rec.cv = p.v;
    rec.lastX = e.clientX;
    rec.lastY = e.clientY;
    rec.lastU = p.u;
    rec.lastV = p.v;
    rec.mt = now;
  }

  _up(e, cancel = false) {
    const s = this.session;
    if (!s) return;
    const rec = s.pointers.get(e.pointerId);
    s.pointers.delete(e.pointerId);
    if (!rec) return;
    const sim = s.sim;
    const held = performance.now() - rec.t;
    const tap = !cancel && rec.moved < 8 && held < 280;
    if (rec.mode === 'grab' && sim) {
      sim.release(rec.hand);
      if (rec.mirror) sim.release(1);
    }
    if (rec.mode === 'deflate') sim?.setBlow(0);
    if (!tap || !sim || !s.desk.slimeOut || sim.anim) return;
    const p = this._trayPoint(e) || rec;
    if (rec.mode === 'film') {
      if (sim.bp) sim.burst(); // a poke pops the bubble
      return;
    }
    if (rec.mode === 'grab') sim.stats.stretches = Math.max(0, sim.stats.stretches - 1); // it was a tap, not a stretch
    sim.poke(p.u, p.v);
  }

  /** Fingers held still keep pressing; held on the bubble let the air out; on its edge, blow. */
  _pointerHold(dt) {
    const s = this.session;
    const sim = s?.sim;
    if (!sim || !s.desk.slimeOut) return;
    const now = performance.now();
    let deflate = false;
    for (const rec of s.pointers.values()) {
      const held = (now - rec.t) / 1000;
      rec.frames++;
      // still for a moment (and a couple of frames, so a slow frame cannot swallow the first move)
      const still = held > 0.32 && rec.frames > 2;
      if (rec.mode === 'grab' && rec.moved < 8 && still) {
        sim.release(rec.hand); // no pull: the finger is pressing down
        if (rec.mirror) sim.release(1);
        sim.stats.stretches = Math.max(0, sim.stats.stretches - 1);
        rec.hand = -1;
        rec.mirror = null;
        rec.mode = 'press';
        rec.pressFrom = held;
        rec.px = rec.lastX ?? rec.sx;
        rec.py = rec.lastY ?? rec.sy;
        sim.press(rec.u, rec.v, 0.6, 0.035);
      } else if (rec.mode === 'rubWait' && still) {
        rec.mode = 'press';
        rec.pressFrom = held;
        sim.press(rec.u, rec.v, 0.6, 0.035);
      } else if (rec.mode === 'film' && still) rec.mode = 'deflate';
      if (rec.mode === 'press') sim.pressHold(rec.cu ?? rec.u, rec.cv ?? rec.v, dt, held - rec.pressFrom);
      if (rec.mode === 'deflate') deflate = true;
    }
    if (sim.bp) sim.setBlow(deflate ? -1 : 0);
  }

  // ------------------------------------------------------------ per frame
  update(dt) {
    this.time += dt;
    const g = this.game;
    const f = g.player?.feet;
    // in the room: calm music
    const inside = f && f.x < SLIME_ROOM.x1 - 0.1 && f.z > SLIME_ROOM.z0 && f.z < SLIME_ROOM.z1;
    if (inside !== this.inRoom) {
      this.inRoom = inside;
      this.sound.setCalm?.(inside);
    }
    // carried tub follows the hand
    if (this.carrying) this._carry(dt);
    for (const d of this.desks) {
      d.sign.material = d.jar ? this.statusMats.busy : this.statusMats.free;
      if (!d.jar) continue;
      if (d.place) {
        d.place.t += dt;
        const k = Math.min(1, d.place.t / 0.45);
        const e = k * k * (3 - 2 * k);
        d.jar.position.lerpVectors(d.place.from, d.jarSpot, e);
        d.jar.position.y += Math.sin(e * Math.PI) * 0.12;
        d.jar.quaternion.identity();
        if (k >= 1) d.place = null;
      }
      if (d.lidAnim) {
        d.lidAnim.t += dt;
        const k = Math.min(1, d.lidAnim.t / 0.5);
        const e = d.lidAnim.open ? k : 1 - k;
        const lid = d.jar.userData.parts.lid;
        // unscrew (turn + lift), then set it down on the desk beside the tub
        _v.subVectors(d.lidSpot, d.jarSpot);
        if (e < 0.4) {
          const a = e / 0.4;
          lid.position.set(0, 0.03 * a, 0);
          lid.rotation.y = a * 2.4;
        } else {
          const b = (e - 0.4) / 0.6;
          lid.position.set(_v.x * b, 0.03 + (-this.tubGeo.h - 0.03) * b + Math.sin(b * Math.PI) * 0.05, _v.z * b);
          lid.rotation.y = 2.4;
        }
        if (k >= 1) d.lidAnim = null;
      }
      if (d.pendingScoop > 0) {
        d.pendingScoop -= dt;
        if (d.pendingScoop <= 0 && this.session?.desk === d) this.scoopMore();
      }
    }
    // the slime on the active desk (only that one is simulated)
    const s = this.session;
    if (s && s.sim && (s.desk.slimeOut || s.sim.anim)) {
      this._pointerHold(dt);
      s.sim.step(dt);
      s.sim.updateMesh();
      this._sounds(s, dt);
      this._updateSlimeKey();
      // slime out of the tub (or back in): switch between the close-up and the wide view
      if (!!(s.sim && s.sim.n > 0) !== this._viewOut && !s.sim?.busy) this._applyView();
      this._placeMenuToggle();
      // a tall bubble: the camera steps back
      const want = s.sim.bp ? Math.max(0, s.sim.bp.H - 0.07) : 0;
      if (Math.abs(want - (this._viewLift || 0)) > 0.02) {
        this._viewLift = want;
        this._applyView();
      }
      this._renderTools();
      this._statTimer = (this._statTimer || 0) + dt;
      if (this._statTimer > 0.15) {
        this._statTimer = 0;
        const el = document.getElementById?.('st-stats');
        if (el) el.textContent = this._statText(s.sim.stats);
        this._liveText();
      }
    } else if (s) {
      this._renderTools();
      if (this.audio.state !== 'IDLE') this._quiet();
    }
    if (s) this._strand(dt);
    if (s && this.hands?.ready) this._updateHands(dt);
  }

  /**
   * 1.4: scooping out / pouring back, the slime in the tub and the slime in the hand stay joined by a
   * strand that thins as they move apart and lets go (or flows back into the tub).
   */
  _strand(dt) {
    const s = this.session;
    const d = s.desk;
    const sim = s.sim;
    let from = null;
    let to = null;
    let k = 0;
    if (sim && d.jar && sim.gest?.kind === 'place' && sim.hand2) {
      k = sim.gest.t / sim.gest.dur;
      to = _v2.set(d.tray.x + sim.hand2.u, d.tray.y + (sim.hand2.liftHold ?? 0.01) + 0.012, d.tray.z + sim.hand2.v);
    } else if (sim && d.jar && sim.anim?.kind === 'return') {
      k = 1 - sim.anim.t / sim.anim.dur;
      const c = sim.centroid();
      to = _v2.set(d.tray.x + c.u, d.tray.y + 0.02, d.tray.z + c.v);
    }
    if (to) {
      from = _v.copy(d.jarSpot);
      from.y += this.tubGeo.h * Math.max(0.3, (d.tubLeft ?? SLIME.particles) / SLIME.particles) - 0.004;
    }
    let st = this._strandMesh;
    if (!to || k > 0.92) {
      if (st?.visible) {
        st.visible = false;
        this.audio.event('snap', 0.3);
      }
      return;
    }
    if (!st) {
      st = this._strandMesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true), this.mats.fill[d.type]);
      st.userData.noBatch = true;
      st.frustumCulled = false;
      this.group.add(st);
    }
    st.material = this.mats.fill[d.type];
    st.visible = true;
    const len = from.distanceTo(to);
    const r = Math.max(0.0015, 0.016 * (1 - k) * Math.min(1, 0.1 / Math.max(0.05, len)));
    st.position.copy(from).add(to).multiplyScalar(0.5);
    st.scale.set(r, len, r);
    st.quaternion.setFromUnitVectors(_y1, _v3.subVectors(to, from).normalize());
  }

  /** 1.3: where the two hands touch: real fingers (pointers), virtual-hand gestures, rest. */
  _updateHands(dt) {
    const s = this.session;
    const d = s.desk;
    const sim = s.sim;
    const T = d.tray;
    const cam = this.renderer.camera;
    const C = [];
    const P = (u, v, y) => new THREE.Vector3(T.x + u, T.y + y, T.z + v);
    const surf = (u, v) => (sim && sim.n ? Math.max(0, sim.heightAt(u, v)) : 0);
    const add = (u, v, y, pose, side) => C.push({ p: P(u, v, y), pose, sx: u, side });
    const now = sim?.time ?? 0;
    if (sim && d.slimeOut) {
      const B = sim.bp;
      // fingers holding slime (the player's or the virtual hand's): at the centre of what they hold
      for (const k of [0, 1]) {
        const H = k ? sim.hand2 : sim.hand;
        if (!H) continue;
        const G = k ? sim.grab2 : sim.grab;
        let su = 0;
        let sv = 0;
        let w = 0;
        for (let i = 0; i < sim.n; i++) {
          if (G[i] < 0.25) continue;
          su += sim.px[i] * G[i];
          sv += sim.pz[i] * G[i];
          w += G[i];
        }
        if (w > 0) add(su / w, sv / w, surf(su / w, sv / w) + 0.001, 'pinch');
      }
      for (const rec of s.pointers.values()) {
        const u = rec.cu ?? rec.u;
        const v = rec.cv ?? rec.v;
        if (rec.mode === 'press') add(u, v, surf(u, v) + 0.005, 'press');
        else if (rec.mode === 'rub') add(u, v, surf(u, v) + 0.003, 'palm');
        else if ((rec.mode === 'film' || rec.mode === 'deflate') && B) add(B.u, B.v, (sim.filmMesh?.position.y ?? 0) + B.R + 0.004, 'palm');
      }
      // palms spreading the slime: one at the stroke, the other holding the opposite side
      if (sim.palmAt && now - sim.palmAt.t < 0.12 && C.length === 0) {
        const pa = sim.palmAt;
        add(pa.u, pa.v, surf(pa.u, pa.v) + 0.002, 'palm');
        const ou = 2 * pa.cu - pa.u;
        const ov = 2 * pa.cv - pa.v;
        add(ou, ov, surf(ou, ov) + 0.002, 'palm');
      }
      if (sim.pressAt && now - sim.pressAt.t < 0.3 && C.length < 2) add(sim.pressAt.u, sim.pressAt.v, surf(sim.pressAt.u, sim.pressAt.v) + 0.003, 'press');
      // a poke: the index finger dips in and comes back up
      if (sim.pokeAt && now - sim.pokeAt.t < 0.35 && C.length < 2) {
        const ph = (now - sim.pokeAt.t) / 0.35;
        add(sim.pokeAt.u, sim.pokeAt.v, surf(sim.pokeAt.u, sim.pokeAt.v) + 0.004 + 0.03 * Math.abs(Math.cos(ph * Math.PI)), 'point');
      }
    }
    // opening the lid: the right hand turns it
    if (d.lidAnim && d.lidAnim.open && d.jar && C.length < 2) {
      const lid = d.jar.userData.parts.lid;
      lid.getWorldPosition(_v);
      C.push({ p: _v.clone().add(_v2.set(0, this.tubGeo.h + 0.016, 0)), pose: 'pinch', sx: 1, side: 1 });
    }
    // a mouse hovering over the mat: the right hand follows it, a finger's width above the surface
    if (this.hover && C.length < 2 && performance.now() - this.hover.t < 4000 && Math.abs(this.hover.u) < SLIME.tray.w / 2 && Math.abs(this.hover.v) < SLIME.tray.d / 2 + 0.02) {
      const busyRight = C.some((c) => (c.side ?? (c.sx >= 0 ? 1 : -1)) === 1);
      if (!busyRight) add(this.hover.u, this.hover.v, surf(this.hover.u, this.hover.v) + 0.028, 'point', 1);
    }
    // idle: resting on the near corners of the mat
    const rest = [P(0.31, 0.07, 0.006 - TRAY_H), P(-0.33, 0.07, 0.006 - TRAY_H)]; // on the desk, just beside the mat
    // forearms come from below the camera, a shoulder's width apart
    const anchors = [0.19, -0.19].map((x) => _v.set(x, -0.42, 0.08).applyQuaternion(cam.quaternion).add(cam.position).clone());
    // the surface under any point: the slime on the mat, the mat, or the desk around it
    const floor = (x, z) => {
      const u = x - T.x;
      const v = z - T.z;
      if (Math.abs(u) <= SLIME.tray.w / 2 + 0.02 && Math.abs(v) <= SLIME.tray.d / 2 + 0.02) return T.y + surf(u, v);
      return T.y - TRAY_H;
    };
    this.hands.update(dt, C, rest, anchors, floor);
  }

  _carry(dt) {
    const c = this.carrying;
    const g = this.game;
    c.t += dt;
    const target = _v;
    const av = g.player.avatar;
    const third = g.cameraRig.mode === 'third' && !g.cameraRig.focus;
    if (third && av.mocap && av.kind === 'mocap') {
      av.mocap.b.rHand.getWorldPosition(target);
      target.y -= 0.075;
      const yaw = av.mocap.root.rotation.y;
      target.x += Math.sin(yaw) * 0.05;
      target.z += Math.cos(yaw) * 0.05;
    } else if (third) {
      const yaw = av.facing ?? g.player.yaw;
      const ft = g.player.feet;
      target.set(ft.x + Math.sin(yaw) * 0.32 + Math.cos(yaw) * 0.18, ft.y + 0.85, ft.z + Math.cos(yaw) * 0.32 - Math.sin(yaw) * 0.18);
    } else {
      // first person: held low in front, a little to the right
      const cam = this.renderer.camera;
      _v2.set(0.17, -0.2, -0.42).applyQuaternion(cam.quaternion);
      target.copy(cam.position).add(_v2);
    }
    const k = Math.min(1, c.t / 0.4);
    if (k < 1) {
      const e = k * k * (3 - 2 * k);
      c.group.position.lerpVectors(c.from, target, e);
    } else c.group.position.copy(target);
    c.group.rotation.set(0, g.player.yaw, 0);
  }

  /**
   * 1.4: what the hands are doing to the slime right now, as one audio state (see SlimeAudio.update):
   * IDLE when nothing touches it — however the slime is still settling or spreading by itself.
   */
  _audioState(s, dt = 0.016) {
    const win = Math.max(140, dt * 2500); // a finger counts as moving if it moved within this window (slow frames too)
    const sim = s.sim;
    const now = performance.now();
    let state = 'IDLE';
    let speed = 0;
    let pressure = 0;
    let rub = 0;
    const rank = { IDLE: 0, RELEASE: 1, TOUCH: 2, STRETCH: 3, PRESS: 3, FOLD: 4 };
    const up = (st) => {
      if (rank[st] > rank[state]) state = st;
    };
    for (const rec of s.pointers.values()) {
      let moving = now - (rec.mt || rec.t) < win ? rec.speed || 0 : 0;
      if (rec.mode === 'grab') {
        // the slime held in the hand: is it really being drawn out (its own speed, not just the finger's)?
        const H = rec.hand === 1 ? sim.hand2 : sim.hand;
        moving = Math.max(moving > 0.006 ? moving : 0, H?.speed || 0);
        if (moving > 0.006) this._stretchUntil = now + 300;
        if (moving > 0.006 || now < (this._stretchUntil || 0)) {
          up('STRETCH');
          speed = Math.max(speed, moving);
        } else up('TOUCH');
      } else if (rec.mode === 'press' || rec.mode === 'deflate' || rec.mode === 'film') {
        up('PRESS');
        pressure = Math.max(pressure, rec.mode === 'press' ? Math.max(0.3, sim.pressLevel) : 0.5);
      } else if (rec.mode === 'rub') {
        up('TOUCH');
        rub = Math.max(rub, moving > 0.005 ? Math.max(0.2, sim.rubLevel) : 0);
      } else if (rec.mode === 'rubWait' || (rec.mode === 'none' && sim.touches(rec.u, rec.v))) up('TOUCH');
    }
    const g = sim.gest?.kind;
    if (g === 'fold') up('FOLD');
    else if (g === 'pull' || g === 'place') {
      up('STRETCH');
      speed = Math.max(speed, 0.2);
    } else if (g === 'knead' || g === 'spread') {
      up('PRESS');
      pressure = Math.max(pressure, 0.6);
      speed = Math.max(speed, 0.1); // the hands keep working it: a steady squeeze texture
    }
    if (sim.pokeAt && sim.time - sim.pokeAt.t < 0.12) up('TOUCH');
    // just let go: a short "release" (jiggly: while its surface still wobbles, up to a second)
    if (state === 'IDLE' && this._lastAudio && this._lastAudio !== 'IDLE') {
      if (this._lastAudio !== 'RELEASE') this._releaseAt = now;
      const keep = s.desk.type === 'jiggly' ? Math.min(1000, 250 + (sim.rippleEnergy || 0) * 1500) : 300;
      if (now - (this._releaseAt || 0) < keep) state = 'RELEASE';
    }
    this._lastAudio = state;
    const B = sim.bp;
    const air = B ? { dir: B.deflating ? -1 : B.inflow > 0 ? 1 : 0, size: B.D, rate: B.deflating ? 1 : B.inflow } : null;
    const crunchy = Math.min(1, speed * 3 + pressure * 0.8 + rub);
    return { state, speed, pressure, rub, air, jiggle: sim.rippleEnergy || 0, beads: crunchy };
  }

  /** Sound: the audio state from the hands, plus one-off events the simulation reports. */
  _sounds(s, dt) {
    const sim = s.sim;
    const A = this.audio;
    if (!A.ready && this.sound.ctx) {
      A.init();
      A.setType(s.desk.type);
    }
    const st = this._audioState(s, dt);
    this.audioState = st.state;
    A.update(dt, st);
    sim.flow = 0;
    for (const ev of sim.events) {
      switch (ev.kind) {
        case 'squish': break; // the PRESS state's cue covers it (no double sound)
        case 'poke': A.event('poke', 0.7); break;
        case 'knead': A.event('knead', ev.amount ?? 0.8); break;
        case 'fold': A.event('fold', ev.amount ?? 0.8); break;
        case 'scoop': A.event('scoop', 0.8); break;
        case 'pop':
          A.event('pop', Math.min(1, ev.size / 0.25));
          break;
        case 'drip': A.event('drip'); break;
        case 'pocket':
          break;
        case 'bapung': break; // 1.4.4: no chime (the panel's stats line shows the record)
        case 'flat': A.event('flat'); break;
        default: break;
      }
    }
    sim.events.length = 0;
  }

  // ------------------------------------------------------------ records
  _renderRecords() {
    if (typeof document === 'undefined') return;
    const grid = document.getElementById('collection-grid');
    if (!grid || !grid.after) return;
    let box = document.getElementById('slime-records');
    if (!box) {
      box = document.createElement('div');
      box.id = 'slime-records';
      box.className = 'rotary-records';
      grid.after(box);
    }
    const got = SLIME_KEYS.filter((k) => this.inventory[k]);
    if (!got.length) {
      box.innerHTML = '';
      return;
    }
    const rows = got.map((k) => {
      const S = SLIME_TYPES[k];
      const r = this.records[k];
      const bp = r.bapungTries ? ` · 🎈 바풍 ${r.bapungSuccess}회 성공 / ${r.bapungBursts}회 터짐 · 최고 ${(r.bapungBest * 100).toFixed(1)} cm` : '';
      return `<div class="rr">${S.emoji} <b>${S.name}</b> 체험 ${r.sessions}회 · ${Math.round(r.seconds)}초 · 늘리기 ${r.stretches} · 누르기 ${r.presses} · 찌르기 ${r.pokes} · 접기 ${r.folds} · 주무르기 ${r.kneads} · 최대 ${Math.round(r.maxStretch * 100)} cm${bp}</div>`;
    }).join('');
    box.innerHTML = `<div class="rr-title">슬라임 컬렉션 ${got.length}/${SLIME_KEYS.length} · 체험 기록</div>${rows}`;
  }
}
