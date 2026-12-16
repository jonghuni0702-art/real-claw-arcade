import * as THREE from 'three';
import { PARK, makeShore, makePaths, rng, fbm, smoothstep } from './layout.js';
import { Terrain } from './Terrain.js';
import { Lake } from './Water.js';
import { SkySystem } from './Sky.js';
import { Vegetation, makeReeds } from './Vegetation.js';
import { Grass } from './Grass.js';
import { Props } from './Props.js';
import { Fountain } from './Fountain.js';
import * as TX from './parkTextures.js';
import { disposeParkTextures, foliageAtlasAsync } from './parkTextures.js';
import { NatureAudio } from '../../core/NatureAudio.js';
import { RAPIER, GROUPS } from '../../physics/Physics.js';

/**
 * 2.4 The lake park outside the arcade (inspired by Gyeongsan's Nammaeji): a long reservoir in the
 * middle, a forested hill on the east with a trail up to a pavilion, lawns and walkways on the west,
 * a round plaza with a fountain on the south (right outside the arcade), a 680 m loop path with
 * boardwalks over the water, a lotus deck, roads and apartment blocks around.
 *
 * Its own THREE.Scene (sky, sun, fog, image light), built asynchronously in small slices while the
 * game runs and released again when the player has stayed deep inside the arcade for a while.
 *
 * Hooks for later systems: `fishingSpots` (deck edges over open water), `walkGraph` (polylines of
 * every walkway for NPC walkers), `isWater(x, z)`, `groundAt(x, z)`.
 */
const _view = { fx: 0, fz: 1, half: 0.6, keep: 40 }; // 2.8: camera heading for plant culling

export class LakePark {
  constructor({ renderer, physics, sound }) {
    this.renderer = renderer;
    this.physics = physics;
    this.sound = sound;
    this.state = 'idle'; // idle | loading | ready
    this.progress = 0;
    this.scene = null;
    this.interactables = [];
    this.nature = null; // 2.5: procedural water / wind / fountain sound (core/NatureAudio.js)
    this._natTimer = 0;
    this._quietSince = null;
    this.loads = 0;
    this.unloads = 0;
    this.buildMs = 0;
    this.wind = { value: 0.55 };
    this._lampTimer = 0;
    this._t = 0;
    this.stats = {};
  }

  get ready() {
    return this.state === 'ready';
  }

  async load(onProgress = () => {}) {
    if (this.state !== 'idle') return this._loading;
    this.state = 'loading';
    this._loading = this._load(onProgress).catch((e) => {
      if (String(e?.message) !== 'cancelled') {
        console.error('[park] build failed', e);
        this.error = String(e?.stack || e);
        this.failedAt = performance.now(); // no automatic retry for a while
      }
      this._release();
      this.state = 'idle';
    });
    return this._loading;
  }

  async _load(onProgress) {
    const t0 = performance.now();
    let last = performance.now();
    let token = (this._token = {});
    // yields a frame whenever the current slice has run for ~8 ms (no hitch while walking indoors)
    this.buildWorkMs = 0;
    const yieldFrame = async () => {
      if (performance.now() - last < 8) return;
      const slice = performance.now() - last;
      this.buildWorkMs += slice;
      if (slice > (this.buildMaxSlice?.ms ?? 0)) this.buildMaxSlice = { ms: Math.round(slice), at: this.progress };
      await new Promise((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => setTimeout(r, 0)) : setTimeout(r, 0)));
      last = performance.now();
      if (token !== this._token) throw new Error('cancelled');
    };
    const step = async (p) => {
      this.progress = p;
      onProgress(p);
      await yieldFrame();
    };
    const quality = this.renderer.quality;
    this.quality = quality;
    const scene = new THREE.Scene();
    scene.name = 'LakePark';
    this.scene = scene;

    // 1. layout and ground
    this.shore = makeShore();
    this.paths = makePaths(this.shore);
    await step(0.05);
    const terrain = new Terrain(this.shore, this.paths);
    this.terrain = terrain;
    await terrain.build(yieldFrame);
    await step(0.3);
    this.sky = new SkySystem({ renderer: this.renderer.renderer, scene, quality });
    this.sky.setShadowSize(SUN_SHADOW[quality] ?? 1024);
    if (this.startHours !== undefined) this.sky.setTime(this.startHours);
    await step(0.34);
    // draw the canvas textures one per slice (each is tens of ms of canvas work)
    const detail = quality === 'high' ? 512 : 256;
    for (const make of [
      () => TX.grassDetail(detail), () => TX.dirtDetail(detail), () => TX.forestDetail(detail), () => TX.rockDetail(detail),
      () => TX.rockDetail(), () => TX.dirtDetail(), () => TX.urethaneTexture(), () => TX.paverTexture(), () => TX.deckTexture(), () => TX.graniteTexture(),
      () => TX.plazaTexture(quality === 'high' ? 1024 : 512), () => TX.roadTexture(), () => TX.exteriorTileTexture(),
      () => TX.waterNormalTexture(256, 3), () => TX.waterNormalTexture(256, 7), () => TX.sprayTexture(),
      () => TX.apartmentTextures(60), () => TX.apartmentTextures(61), () => TX.apartmentTextures(62), () => TX.apartmentTextures(64),
    ]) {
      make();
      await yieldFrame();
    }

    // 2. built things (lamps and benches first: the terrain's night light map needs the lamps)
    const props = new Props({ terrain, paths: this.paths, shore: this.shore, quality, night: this.sky.night });
    this.props = props;
    const paved = [
      { x: PARK.plaza.x, z: PARK.plaza.z, r: PARK.plaza.r },
      { x0: PARK.forecourt.x0, x1: PARK.forecourt.x1, z0: PARK.forecourt.z0, z1: PARK.forecourt.z1 },
      { x0: PARK.building.x0 - 44, x1: PARK.building.x1 + 50, z0: -40, z1: PARK.building.z1 },
      ...PARK.roads.map((r) => ({ x0: r.x0 - 3.6, x1: r.x1 + 3.6, z0: r.z0 - 3.6, z1: r.z1 + 3.6 })),
      { x: PARK.pavilion.x, z: PARK.pavilion.z, r: 5.4 },
    ];
    terrain.splatTexture(paved, quality === 'low' ? 512 : 1024);
    await step(0.42);
    props.buildPlaza(null);
    props.placeAlongPaths();
    props.buildPavilion();
    props.buildTown();
    await step(0.48);
    terrain.lampTexture(props.lamps.map((L) => ({ x: L.x, z: L.z, r: L.road ? 12 : L.small ? 6 : 9, k: L.small ? 0.6 : 0.85 })));
    const shared = terrain.sharedUniforms(this.sky.night);
    // the plaza and forecourt were created before the lamp map existed: patch them now
    for (const m of props.group.children) if (m.material && (m.material.name === 'plaza' || m.material.name === 'forecourt')) props.lampPools(m.material, shared);
    props.buildPaths(shared);
    await step(0.55);
    props.buildBenches();
    props.buildLamps();
    props.buildArcadeExterior();
    props.buildRocks();
    props.buildLotus();
    props.buildSigns();
    scene.add(props.group);
    await step(0.62);
    scene.add(terrain.buildMesh(this.sky.night, quality));
    this.lake = new Lake({ shore: this.shore, terrain, quality });
    scene.add(this.lake.mesh);
    this.fountain = new Fountain({ quality });
    scene.add(this.fountain.group);
    await step(0.68);

    // 3. plants
    await foliageAtlasAsync(quality === 'high' ? 512 : 256, yieldFrame);
    const veg = new Vegetation({ quality, wind: this.wind });
    this.veg = veg;
    await this._placePlants(veg, props, yieldFrame);
    // 2.9: flower beds are modelled plants now (three levels of detail like the trees)
    for (const f of props.bedSpots().flowers) veg.add('flowerbed', f.x, f.y, f.z, f.s, { rot: f.rot });
    await step(0.72);
    await veg.finalize(yieldFrame);
    scene.add(veg.group);
    const reedPts = this._reedSpots();
    this.reeds = makeReeds(reedPts, veg.time);
    scene.add(this.reeds);
    this.flowers = null;
    this.grass = new Grass({ terrain, splat: terrain._splat, quality, time: veg.time, wind: this.wind });
    scene.add(this.grass.mesh);
    await step(0.82);

    // 4. night lights that follow the player (nearest lamps)
    this.lampLights = [];
    const nLights = { high: 4, medium: 3, low: 2 }[quality] ?? 3;
    for (let i = 0; i < nLights; i++) {
      const l = new THREE.PointLight(0xffc68a, 0, 16, 2);
      scene.add(l);
      this.lampLights.push(l);
    }

    // 5. physics: heightfield + every collider descriptor, on one fixed body
    this.body = this.physics.createFixedBody();
    terrain.addCollider(this.physics, RAPIER, GROUPS.world, this.body);
    for (const c of [...props.colliders, ...this.fountain.colliders]) this._box(c);
    for (const it of veg.instances) {
      if (it.trunk > 0) {
        const d = RAPIER.ColliderDesc.cylinder(1.2, it.trunk).setTranslation(it.x, it.y + 1.2, it.z).setCollisionGroups(GROUPS.world);
        this.physics.world.createCollider(d, this.body);
      }
    }
    // world edge (invisible walls just inside the terrain)
    const T = PARK.terrain;
    const cx = (T.x0 + T.x1) / 2, cz = (T.z0 + T.z1) / 2;
    this._box({ half: [1, 20, (T.z1 - T.z0) / 2], pos: [T.x0 + 6, 0, cz] });
    this._box({ half: [1, 20, (T.z1 - T.z0) / 2], pos: [T.x1 - 6, 0, cz] });
    this._box({ half: [(T.x1 - T.x0) / 2, 20, 1], pos: [cx, 0, T.z1 - 6] });
    this._box({ half: [(T.x1 - T.x0) / 2, 20, 1], pos: [cx, 0, T.z0 + 6] });
    this._lakeWalls();
    await step(0.9);

    // 6. interactables (benches, viewpoints, the fountain)
    this._interactables();
    // first LOD sort, then compile the shaders without blocking (parallel compile where supported)
    const cam = this.renderer.camera;
    // (a wide view with the shadow box filled, so the caster meshes exist for the warm-up below)
    veg.update(0, new THREE.Vector3(0, 1.6, 20), true, { fx: 0, fz: 1, half: 1.4, keep: 60 });
    this.sky.update(0, cam.position, true);
    const r = this.renderer.renderer;
    // Perf 3.0: warm the shaders the park really uses, before anyone walks out. The park is always drawn
    // into a render target (composer / reflection), and programs differ from screen ones (no tone
    // mapping, linear output), so compile with a target bound; then one tiny shadowed render builds the
    // shadow-depth programs (plant casters) too. Before this, ~40 programs compiled on the first park
    // frames and more whenever a new LOD mesh appeared: the stutter.
    const tiny = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    // each warm-up step runs in its own slice (yield between), with a single instance of everything drawn:
    // programs compile the same, the vertex work is tiny, and nothing is left changed between slices
    const warm = async (fn) => {
      const saved = [];
      scene.traverse((o) => {
        if (o.isInstancedMesh && o.count > 1) {
          saved.push([o, 'count', o.count]);
          o.count = 1;
        } else if (o.geometry?.isInstancedBufferGeometry && o.geometry.instanceCount > 1) {
          saved.push([o.geometry, 'instanceCount', o.geometry.instanceCount]);
          o.geometry.instanceCount = 1;
        }
      });
      const grassVis = this.grass.mesh.visible;
      this.grass.mesh.visible = true;
      const prev = r.getRenderTarget();
      try {
        const job = fn();
        if (job) {
          await job;
          last = performance.now(); // time spent waiting (other frames ran) is not build work
        }
      } catch (e) {
        console.warn('[park] shader warm-up', e);
      }
      r.setRenderTarget(prev);
      this.grass.mesh.visible = grassVis;
      for (const [o, k, v] of saved) o[k] = v;
      await yieldFrame();
    };
    // compile object by object (one per material/variant), yielding every ~30 ms, so no single slice of
    // the background build blocks for long where shaders compile synchronously; then wait for readiness
    const firsts = [];
    const seenKeys = new Set();
    scene.traverse((o) => {
      if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
      const at = o.geometry?.attributes ?? {};
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const key = mats.map((m) => m?.id).join(',') + (o.isInstancedMesh ? 'i' : '') + (o.isSkinnedMesh ? 's' : '') +
        (at.color ? 'c' : '') + (at.tangent ? 't' : '') + (o.morphTargetInfluences ? 'm' : '');
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      firsts.push(o);
    });
    const parallel = r.extensions.has('KHR_parallel_shader_compile');
    // EMERGENCY 1.0: lamp lights only exist at night (see update): warm the current set first
    this._setLamps(this.sky.night.value > 0.02);
    const lampsAtBuild = this._lampsOn;
    const compileAll = async () => {
    for (let i = 0; i < firsts.length; ) {
      await warm(() => {
        const t0 = performance.now();
        r.setRenderTarget(tiny);
        while (i < firsts.length && performance.now() - t0 < 30) {
          const o = firsts[i++];
          r.compile(o, cam, scene);
          // without parallel compile the driver links on first use (inside a frame): link here instead
          if (!parallel) {
            for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
              if (m) r.properties.get(m).currentProgram?.getUniforms();
            }
          }
        }
      });
    }
    };
    await compileAll();
    await warm(() => {
      r.setRenderTarget(tiny);
      const job = r.compileAsync ? r.compileAsync(scene, cam) : (r.compile(scene, cam), null);
      r.setRenderTarget(null);
      return job;
    });
    // cameras over the park and the lake: a shadowed render each, then one lake reflection
    const wc = cam.clone();
    const warmViews = [[[0, 1.7, 22], [0, 2, 60]], [[0, 7, 112], [0, -1, 170]]];
    for (const [p, l] of warmViews) {
      await warm(() => {
        wc.position.set(...p);
        wc.lookAt(...l);
        wc.updateMatrixWorld(true);
        this.sky.update(0, wc.position);
        r.setRenderTarget(tiny);
        r.shadowMap.needsUpdate = true;
        this.sky.sun.shadow.needsUpdate = true;
        r.render(scene, wc);
      });
    }
    await warm(() => {
      const le = this.lake.enabled;
      this.lake.enabled = true;
      this.lake._has = false;
      this.lake.renderReflection(r, scene, wc);
      this.lake.enabled = le;
    });
    // EMERGENCY 1.0: the other lamp set (dusk / dawn switches it): same programs with 4 point lights
    // more or less, including the shadow pass's depth programs
    this._setLamps(!lampsAtBuild);
    await compileAll();
    await warm(() => {
      const [p, l] = warmViews[0];
      wc.position.set(...p);
      wc.lookAt(...l);
      wc.updateMatrixWorld(true);
      this.sky.update(0, wc.position);
      r.setRenderTarget(tiny);
      r.shadowMap.needsUpdate = true;
      this.sky.sun.shadow.needsUpdate = true;
      r.render(scene, wc);
    });
    this._setLamps(lampsAtBuild);
    tiny.dispose();
    this.lake.setSize(r.domElement.width, r.domElement.height);
    this._applyThrottle(this.renderer.quality);
    this.renderer.addListener(this);
    this.state = 'ready';
    this.loads++;
    this.buildMs = performance.now() - t0;
    this.buildWorkMs += performance.now() - last;
    this.progress = 1;
    onProgress(1);
    console.info(`[park] ready in ${this.buildMs.toFixed(0)} ms (work ${this.buildWorkMs.toFixed(0)} ms) · plants ${veg.instances.length} · colliders ${this.physics.world.colliders?.len?.() ?? '?'}`);
  }

  /** EMERGENCY 1.0: lamp point lights in (night) or out (day) of the lighting. */
  _setLamps(on) {
    this._lampsOn = on;
    for (const l of this.lampLights) l.visible = on;
  }

  _box(c) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.rotY || 0);
    this.physics.addBox(this.body, c.half, c.pos, q, GROUPS.world, { friction: 0.8 });
  }

  /** Stop the player walking into the lake: a low wall along the shore, open where a deck crosses it. */
  _lakeWalls() {
    const poly = this.shore.poly;
    const decks = [];
    for (const p of this.paths) for (let i = 0; i < p.pts.length; i++) if (p.deck[i]) decks.push([p.pts[i][0], p.pts[i][1], p.width / 2 + 0.6]);
    const lotus = PARK.lotus;
    const step = 3;
    for (let i = 0; i < poly.length; i += step) {
      const a = poly[i], b = poly[(i + step) % poly.length];
      // a little inside the water line (the stone bank stays walkable)
      const n = this.shore.normals[i];
      const ax = a[0] - n[0] * 0.9, az = a[1] - n[1] * 0.9, bx = b[0] - n[0] * 0.9, bz = b[1] - n[1] * 0.9;
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      if (decks.some(([x, z, r]) => (x - mx) ** 2 + (z - mz) ** 2 < r * r)) continue;
      if (Math.hypot(mx - lotus.x, mz - lotus.z) < lotus.r + 1) continue;
      const l = Math.hypot(bx - ax, bz - az);
      this._box({ half: [0.15, 1.2, l / 2 + 0.2], pos: [mx, PARK.waterY + 1.0, mz], rotY: Math.atan2(bx - ax, bz - az) });
    }
  }

  _reedSpots() {
    const R = rng(33);
    const out = [];
    const poly = this.shore.poly;
    for (let i = 0; i < poly.length; i += 2) {
      const [x, z] = poly[i], [nx, nz] = this.shore.normals[i];
      const patch = fbm(x / 25, z / 25, 2);
      if (patch < 0.05 || R() < 0.35) continue;
      for (let k = 0; k < 2; k++) {
        const o = -0.4 - R() * 1.6;
        const px = x + nx * o + (R() - 0.5), pz = z + nz * o + (R() - 0.5);
        if (this.props._nearPath(px, pz, 1.2)) continue;
        out.push({ x: px, y: Math.max(PARK.waterY - 0.25, this.terrain.heightAt(px, pz)), z: pz, s: 0.7 + R() * 0.6, rot: R() * 6.28 });
      }
    }
    return out;
  }

  /** Trees and shrubs: the hill forest, lakeside willows, cherry rows, a metasequoia avenue, street ginkgos. */
  async _placePlants(veg, props, yieldFrame) {
    const T = this.terrain;
    const R = rng(1234);
    const near = (x, z, d) => props._nearPath(x, z, d);
    const ok = (x, z, d = 2.2) => T.sdAt(x, z) > 3.5 && !near(x, z, d);
    const add = (kind, x, z, s, opts) => {
      const it = veg.add(kind, x, T.heightAt(x, z) - 0.05, z, s, opts);
      const sp = { zelkova: 0.3, oak: 0.32, cherry: 0.22, willow: 0.34, pine: 0.24, metaseq: 0.36, ginkgo: 0.24 }[kind] || 0;
      it.trunk = sp * s * 1.05;
      return it;
    };
    // hill forest: jittered grid, denser and mixed up close, sparser on the back ridge
    const pav = PARK.pavilion;
    for (let x = -275; x < -80; x += 6.2) {
      await yieldFrame();
      for (let z = 62; z < 408; z += 6.2) {
        const back = x < -205;
        if (back && (Math.round(x / 6.2) + Math.round(z / 6.2)) % 2) continue;
        const px = x + (R() - 0.5) * 5, pz = z + (R() - 0.5) * 5;
        const hill = smoothstep(-80, -102, px) * smoothstep(60, 92, pz);
        const n = fbm(px / 40, pz / 40, 3);
        if (R() > hill * (0.82 + n * 0.3)) continue;
        if (!ok(px, pz, 2.6) || Math.hypot(px - pav.x, pz - pav.z) < 12) continue;
        // keep the view from the pavilion to the lake open (a corridor west, down the slope)
        const vx = px - pav.x, vz = pz - pav.z;
        if (vx > 0 && Math.abs(Math.atan2(vz, vx)) < 0.42 && Math.hypot(vx, vz) < 70) continue;
        const pinePatch = fbm(px / 55 + 9, pz / 55, 2) > 0.12;
        const r = R();
        const kind = pinePatch ? (r < 0.8 ? 'pine' : 'oak') : r < 0.68 ? 'oak' : r < 0.84 ? 'zelkova' : r < 0.94 ? 'cherry' : 'pine';
        add(kind, px, pz, 0.8 + R() * 0.45);
      }
    }
    await yieldFrame();
    // weeping willows on the bank
    const poly = this.shore.poly;
    for (let i = 0; i < poly.length; i += 20) {
      const [x, z] = poly[i], [nx, nz] = this.shore.normals[i];
      const px = x + nx * 3.2, pz = z + nz * 3.2;
      if (px < -70 && pz > 120 && pz < 300) continue; // the east bank is forest already
      if (near(px, pz, 1.8) || Math.hypot(px - PARK.lotus.x, pz - (PARK.lotus.z - 30)) < 9) continue;
      add('willow', px, pz, 0.85 + R() * 0.35);
    }
    // cherry trees along the loop on its land side (not along the forest), metasequoia avenue on the west walk
    const loop = this.paths[0];
    let acc = 0, last = -99;
    for (let i = 1; i < loop.pts.length; i++) {
      acc += Math.hypot(loop.pts[i][0] - loop.pts[i - 1][0], loop.pts[i][1] - loop.pts[i - 1][1]);
      if (acc - last < 11 || loop.deck[i]) continue;
      const [x, z] = loop.pts[i];
      if (x < -72 && z > 110 && z < 300) continue;
      const a = loop.pts[i - 1];
      const l = Math.hypot(x - a[0], z - a[1]) || 1;
      let ox = -(z - a[1]) / l, oz = (x - a[0]) / l;
      if (T.sdAt(x + ox * 4, z + oz * 4) < T.sdAt(x - ox * 4, z - oz * 4)) {
        ox = -ox;
        oz = -oz;
      }
      const px = x + ox * 4.6, pz = z + oz * 4.6;
      if (!ok(px, pz, 1.4) || Math.hypot(px - PARK.plaza.x, pz - PARK.plaza.z) < PARK.plaza.r + 3) continue;
      add('cherry', px, pz, 0.9 + R() * 0.25);
      last = acc;
    }
    const ww = this.paths.find((p) => p.id === 'west-walk');
    for (let i = 4; i < ww.pts.length; i += 3) {
      const [x, z] = ww.pts[i];
      if (z < 115 || z > 255) continue;
      const a = ww.pts[i - 1];
      const l = Math.hypot(x - a[0], z - a[1]) || 1;
      const ox = -(z - a[1]) / l, oz = (x - a[0]) / l;
      for (const side of [-1, 1]) {
        const px = x + ox * side * 3.4, pz = z + oz * side * 3.4;
        if (ok(px, pz, 1.2)) add('metaseq', px, pz, 0.85 + R() * 0.25, { variant: (i + (side > 0 ? 1 : 0)) % 2 });
      }
    }
    // shade trees on the west lawn and the north lawn, around the plaza
    const lawnTree = (x0, x1, z0, z1, n, kinds) => {
      for (let k = 0; k < n; k++) {
        const x = x0 + R() * (x1 - x0), z = z0 + R() * (z1 - z0);
        if (!ok(x, z, 3.2)) continue;
        add(kinds[(R() * kinds.length) | 0], x, z, 0.85 + R() * 0.4);
      }
    };
    lawnTree(84, 142, 70, 330, 60, ['zelkova', 'zelkova', 'pine', 'oak', 'ginkgo']);
    lawnTree(-60, 140, 345, 402, 45, ['zelkova', 'pine', 'cherry', 'oak']);
    lawnTree(30, 80, 62, 110, 12, ['zelkova', 'cherry']);
    lawnTree(-70, -28, 58, 104, 14, ['zelkova', 'cherry', 'pine']);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + 0.2;
      const x = PARK.plaza.x + Math.cos(a) * 25, z = PARK.plaza.z + Math.sin(a) * 25;
      if (ok(x, z, 2) && z > 33) add('zelkova', x, z, 0.95 + R() * 0.2);
    }
    for (const x of [-30, -22, 22, 30]) add('cherry', x, 28.5, 0.8);
    // street ginkgos
    for (let z = 4; z < 460; z += 9) if (Math.abs(z - 168) > 5) add('ginkgo', 147.6, z, 0.9 + R() * 0.15, { rot: R() * 6.28 });
    for (let x = -86; x < 236; x += 9) if (Math.abs(x - 6) > 6) add('ginkgo', x, 409.4, 0.9 + R() * 0.15);
    await yieldFrame();
    // shrubs from the beds and hedges
    const { shrubs } = props.bedSpots();
    // shrub variety: azaleas in pink / magenta / white-pink, boxwood mounds, wide hedges and tall bushes
    const azalea = [[1.0, 0.95, 1.0], [1.08, 0.78, 1.02], [1.12, 1.08, 1.12], [0.96, 0.86, 0.92]];
    for (const s of shrubs) {
      const r = R();
      const sy = s.kind === 'boxwood' ? 0.6 + r * 0.7 : 0.7 + r * 0.55;
      const tint = s.kind === 'azalea' ? azalea[(R() * azalea.length) | 0] : undefined;
      veg.add(s.kind, s.x, T.heightAt(s.x, s.z), s.z, s.s * (0.85 + R() * 0.4), { sy, tint });
    }
  }

  _interactables() {
    const list = [];
    const props = this.props;
    props.benches.forEach((b, i) => {
      const fx = Math.sin(b.yaw), fz = Math.cos(b.yaw);
      list.push({
        id: 'park:bench:' + i,
        position: new THREE.Vector3(b.x + fx * 0.45, b.y, b.z + fz * 0.45),
        facing: new THREE.Vector3(fx, 0, fz),
        radius: 1.7,
        label: () => 'E — 벤치에 앉기',
        interact: () => this.onRest?.({ kind: 'sit', bench: b }),
      });
    });
    props.viewpoints.forEach((v, i) => {
      list.push({
        id: 'park:view:' + i,
        position: new THREE.Vector3(v.x, v.y, v.z),
        radius: 2.2,
        label: () => `E — 전망 보기 · ${v.label}`,
        interact: () => this.onRest?.({ kind: 'view', view: v }),
      });
    });
    const F = PARK.fountain;
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      const x = F.x + Math.cos(a) * (F.r + 1.3), z = F.z + Math.sin(a) * (F.r + 1.3);
      list.push({
        id: 'park:fountain:' + k,
        position: new THREE.Vector3(x, 0, z),
        facing: new THREE.Vector3(Math.cos(a), 0, Math.sin(a)),
        radius: 2.0,
        label: () => 'E — 분수 구경하기',
        interact: () => this.onRest?.({ kind: 'view', view: { x: F.x + Math.cos(a) * (F.r + 1.6), y: 0, z: F.z + Math.sin(a) * (F.r + 1.6), yaw: Math.atan2(-Math.cos(a), -Math.sin(a)), label: '분수', pitch: 0.18 } }),
      });
    }
    this.interactables = list;
  }

  /** Per frame (only when ready). `main` = the park is the scene being walked in. */
  update(dt, { camera, main, portalArea = 0, feet }) {
    if (this.state !== 'ready') return;
    const tUpd = performance.now();
    this._t += dt;
    const cam = camera.position;
    // a slowly changing breeze shared by leaves, grass, reeds and water
    this.wind.value = 0.5 + 0.28 * Math.sin(this._t * 0.07) + 0.14 * Math.sin(this._t * 0.23 + 1.3);
    this.sky.update(dt, cam);
    const night = this.sky.night.value;
    this.props.setNight(night, this._t);
    this.props.setHaze(this.sky.fog.color, this.sky.light);
    // 2.8: plants outside the view wedge are skipped (kept all round within the sun-shadow box)
    const ce = camera.matrixWorld.elements;
    const asp = camera.aspect || 1;
    _view.fx = -ce[8];
    _view.fz = -ce[10];
    _view.half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * asp);
    _view.keep = this.sky.shadowRange * 1.42 + 6;
    this.veg.update(dt, cam, false, _view);
    this.grass.update(cam, camera); // Perf 3.0: blocks outside the view are skipped
    this.grass.mesh.visible = main; // around an indoor camera it would only grow on the paving
    const h = this.renderer.renderer.domElement.height;
    this.fountain.update(dt, this.sky.light, night, h * 0.5 / Math.tan((camera.fov * Math.PI) / 360));
    const L = this.lake.uniforms;
    this.lake.update(dt);
    L.uSunDir.value.copy(this.sky.sunDir.y > -0.04 ? this.sky.sunDir : _moon);
    L.uSunColor.value.copy(this.sky.sun.color).multiplyScalar(Math.min(1, this.sky.sun.intensity / 3));
    L.uSkyZenith.value.copy(this.sky.skyZenith);
    L.uSkyHorizon.value.copy(this.sky.skyHorizon);
    L.uLight.value = this.sky.light;
    L.uWind.value = this.wind.value;
    // warm point lights on the lamps nearest the camera (night only)
    this._lampTimer -= dt;
    if (this._lampTimer <= 0) {
      this._lampTimer = 0.5;
      // 2.8: the nearest N lamps by insertion into a small fixed list (no per-call arrays)
      const lamps = this.props.lamps, n = this.lampLights.length;
      const bd = this._lampD || (this._lampD = new Float64Array(n)), bi = this._lampI || (this._lampI = new Int32Array(n));
      bd.fill(Infinity);
      for (let i = 0; i < lamps.length; i++) {
        const l = lamps[i], d = (l.x - cam.x) ** 2 + (l.z - cam.z) ** 2;
        if (d >= bd[n - 1]) continue;
        let k = n - 1;
        while (k > 0 && bd[k - 1] > d) {
          bd[k] = bd[k - 1];
          bi[k] = bi[k - 1];
          k--;
        }
        bd[k] = d;
        bi[k] = i;
      }
      for (let k = 0; k < n; k++) {
        if (bd[k] === Infinity) continue;
        const l = lamps[bi[k]];
        this.lampLights[k].position.set(l.x, l.top - 0.25, l.z);
      }
    }
    // EMERGENCY 1.0: by day the 4 lamp lights (intensity 0) are taken out of the scene's lights, so
    // every lit shader computes 4 point lights less per pixel; they come back at dusk (hysteresis)
    if (this._lampsOn ? night < 0.01 : night > 0.03) this._setLamps(!this._lampsOn);
    for (const l of this.lampLights) l.intensity = night * 9;
    // the lake's reflection: when walking in the park, or when the doorway shows a good part of it
    this.lake.enabled = (main || portalArea > 0.12) && this.renderer.preset?.water !== false; // 2.8: custom switch
    const tRefl = performance.now();
    if (this.lake.enabled) this.lake.renderReflection(this.renderer.renderer, this.scene, camera);
    else this.lake.uniforms.uReflOn.value = 0;
    const reflMs = performance.now() - tRefl;
    // nature sound (synthesised, 3D)
    if (feet) this._updateNature(dt, camera, main, feet);
    const st = this.stats;
    const v = this.veg.stats();
    st.plants = v.plants;
    st.detailed = v.detailed;
    st.light = v.light;
    st.hours = this.sky.label;
    st.night = +night.toFixed(2);
    st.reflection = this.lake.enabled;
    st.reflMs = reflMs;
    st.updateMs = performance.now() - tUpd - reflMs;
  }

  /** 2.5: the synthesised nature sound follows the camera; it runs only outside (or by the open doors). */
  _updateNature(dt, camera, main, feet) {
    const snd = this.sound;
    if (!snd.ctx || snd.ctx.state === 'closed' || this.natureFailed) return;
    if (!this.nature) {
      try {
        const mobile = this.quality === 'low' || (typeof navigator !== 'undefined' && /Mobi|iPhone|iPad|Android/.test(navigator.userAgent));
        this.nature = new NatureAudio(snd.ctx, snd.master, snd.nature, { mobile });
        snd.onNature = (p) => this.nature?.applyPrefs(p);
      } catch (e) {
        console.warn('[nature audio] unavailable:', e?.message || e);
        this.natureFailed = true;
        return;
      }
    }
    const N = this.nature;
    // heard through the open doors from just inside, muffled
    const door = Math.hypot(feet.x, feet.z - PARK.door.z);
    const outdoor = main ? 1 : Math.max(0, 1 - door / 7) * 0.45;
    const want = snd.nature.on && outdoor > 0.01;
    // audio time (real seconds), not game time: slow frames must not keep the sound running
    const now = snd.ctx.currentTime;
    if (want) this._quietSince = null;
    else if (this._quietSince == null) this._quietSince = now;
    if (want && !N.running) N.start();
    if (!want && N.running && now - this._quietSince > 2.5) N.stop();
    if (!N.running) return;
    this._natTimer -= dt;
    if (this._natTimer <= 0 || !this._natEnv) {
      this._natTimer = 0.1;
      this._natEnv = this.natureEnv(camera.position);
    }
    const env = this._natEnv;
    const e = camera.matrixWorld.elements;
    const Ls = this._natListener || (this._natListener = {});
    Ls.x = camera.position.x;
    Ls.y = camera.position.y;
    Ls.z = camera.position.z;
    Ls.fx = -e[8];
    Ls.fy = -e[9];
    Ls.fz = -e[10];
    Ls.ux = e[4];
    Ls.uy = e[5];
    Ls.uz = e[6];
    env.listener = Ls;
    env.outdoor = outdoor;
    env.muffle = !main;
    env.wind = this.wind.value;
    N.update(dt, env);
  }

  /** Where the sounds are, seen from p: nearest shore (3 emitters), nearest trees, the fountain. */
  natureEnv(p) {
    const poly = this.shore.poly, nor = this.shore.normals, n = poly.length;
    let bi = 0, bd = Infinity;
    for (let i = 0; i < n; i += 2) {
      const dx = poly[i][0] - p.x, dz = poly[i][1] - p.z;
      const d = dx * dx + dz * dz;
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    const wy = PARK.waterY;
    const at = (i) => {
      const k = ((i % n) + n) % n;
      const x = poly[k][0] - nor[k][0] * 0.6, z = poly[k][1] - nor[k][1] * 0.6;
      return { x, y: wy + 0.15, z, d: Math.hypot(x - p.x, wy - p.y, z - p.z) };
    };
    const overWater = this.terrain.sdAt(p.x, p.z) < -0.5;
    const water = [overWater ? { x: p.x, y: wy + 0.1, z: p.z, d: Math.max(0.5, p.y - wy) } : at(bi), at(bi + 26), at(bi - 26)];
    // the two nearest trees, and how wooded it is around
    let t1 = null, t2 = null, d1 = Infinity, d2 = Infinity, count = 0;
    for (const it of this.veg.instances) {
      if (!(it.trunk > 0)) continue;
      const dx = it.x - p.x, dz = it.z - p.z;
      const d = dx * dx + dz * dz;
      if (d < 484) count++;
      if (d < d1) {
        t2 = t1;
        d2 = d1;
        t1 = it;
        d1 = d;
      } else if (d < d2) {
        t2 = it;
        d2 = d;
      }
    }
    const tree = (it) => it && { x: it.x, y: it.y + 5 * it.s, z: it.z, d: Math.hypot(it.x - p.x, it.y + 5 * it.s - p.y, it.z - p.z) };
    const F = PARK.fountain, U = this.fountain.uniforms;
    return {
      water,
      overWater,
      treesAt: [tree(t1), tree(t2)],
      trees: Math.min(1, 0.15 + count / 18),
      fountain: { x: F.x, z: F.z, d: Math.hypot(F.x - p.x, 1.2 - p.y, F.z - p.z), centreH: U.uCentreH.value, ringH: U.uRingH.value },
    };
  }

  onResize(w, h, pr) {
    this.lake?.setSize(w * pr, h * pr);
  }

  /** In-game quality change (G / 그래픽 button): shadows, tree detail distance, reflection, grass reach. */
  onQuality(q) {
    if (this.state !== 'ready') return;
    this.sky.setShadowSize(SUN_SHADOW[q] ?? 1024);
    const range = { high: 45, medium: 38, low: 30 }[q] ?? 38;
    const sc = this.sky.sun.shadow.camera;
    this.sky.shadowRange = range;
    sc.left = sc.bottom = -range;
    sc.right = sc.top = range;
    sc.updateProjectionMatrix();
    this.veg.setQuality(q);
    this.lake.scale = { high: 0.5, medium: 0.36, low: 0.26 }[q] ?? 0.3;
    this._applyThrottle(q);
    const c = this.renderer.renderer.domElement;
    this.lake.setSize(c.width, c.height);
    // grass: the tile was built for the starting quality; a lower setting shortens its reach
    const built = this.grass.radius;
    this.grass.uniforms.uRadius.value = Math.min(built, { high: 17, medium: 13, low: 9.5 }[q] ?? built);
  }

  /**
   * 2.8: below 'high', a camera that stands still refreshes the lake reflection and the sun
   * shadow every second frame (moving or turning: every frame, as before).
   */
  _applyThrottle(q) {
    const on = true; // Perf 3.0: on every level (a still camera: shadow / reflection every other frame)
    this.lake.throttle = on;
    this.sky.throttle = on;
  }

  // ---------------------------------------------------------------- hooks for later systems
  groundAt(x, z) {
    return this.terrain ? this.terrain.heightAt(x, z) : 0;
  }
  isWater(x, z) {
    return !!this.terrain && this.terrain.sdAt(x, z) < -0.5;
  }
  get fishingSpots() {
    return this.props?.fishingSpots ?? [];
  }
  /** Walkways as polylines with heights (closed loop first): the network NPC walkers will follow. */
  get walkGraph() {
    return (this.paths || []).map((p) => ({ id: p.id, kind: p.kind, width: p.width, closed: !!p.closed, pts: p.pts.map(([x, z], i) => [x, p.y[i], z]) }));
  }

  // ---------------------------------------------------------------- unload
  unload() {
    if (this.state === 'loading') this._token = {}; // cancels the build at its next slice
    if (this.state !== 'ready') return;
    this._release();
    this.state = 'idle';
    this.unloads++;
  }

  _release() {
    const idx = this.renderer.listeners.indexOf(this);
    if (idx >= 0) this.renderer.listeners.splice(idx, 1);
    if (this.body) this.physics.world.removeRigidBody(this.body);
    this.body = null;
    this.nature?.dispose();
    this.nature = null;
    this._natEnv = null;
    if (this.sound.onNature) this.sound.onNature = null;
    this.veg?.dispose();
    this.grass?.dispose();
    this.props?.dispose();
    this.lake?.dispose();
    this.fountain?.dispose();
    this.sky?.dispose();
    this.terrain?.dispose();
    for (const o of [this.reeds, this.flowers]) {
      if (!o) continue;
      o.geometry.dispose();
      o.material.dispose();
      o.dispose?.();
    }
    disposeParkTextures();
    this.scene = null;
    this.veg = this.grass = this.props = this.lake = this.fountain = this.sky = this.terrain = this.reeds = this.flowers = null;
    this.lampLights = []; // 2.9: the lights' parent link kept the whole unloaded park scene alive
    this.interactables = [];
  }
}

/** Sun shadow map per quality (the outdoor key light covers 60-90 m around the player). */
const SUN_SHADOW = { high: 2048, medium: 1536, low: 1024 };
const _moon = new THREE.Vector3(-0.35, 0.75, -0.55).normalize();
