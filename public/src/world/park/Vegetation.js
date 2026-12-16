import * as THREE from 'three';
import { rng } from './layout.js';
import { foliageAtlas } from './parkTextures.js';
import { SPECIES, buildPlant } from './plantGen.js';
import { makePlantMaterial, makePlantDepthMaterial } from './plantMaterial.js';

/**
 * 2.4 Trees, shrubs, flower beds and reeds. 2.9: three levels of detail (plantGen.js).
 *
 * Every species is generated in two seeds, so neighbouring plants differ in shape, size, lean,
 * rotation and tint. Per species-seed: `hi` (bark tubes + folded leaf sprigs / willow strands /
 * modelled flowers), `mid` (skeleton + leaf-cluster cards), `lo` (a few big cards, no branch or leaf
 * wind). Shadows come from separate caster meshes
 * that hold just the plants inside the shadow box (the detailed geometry on 'high', the mid one
 * below) and draw nothing in a camera pass. The lake reflection (layer 2) sees the light geometry for every plant in view.
 */

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

// three's shadow pass skips onBeforeRender, camera passes call it: a caster draws 0 instances there
function hideInView() {
  this._n = this.count;
  this.count = 0;
}
function restoreAfterView() {
  this.count = this._n;
}

export class Vegetation {
  constructor({ quality, wind }) {
    this.quality = quality;
    this.group = new THREE.Group();
    this.group.name = 'Vegetation';
    this.time = { value: 0 };
    this.wind = wind || { value: 0.6 };
    this.atlas = foliageAtlas(quality === 'high' ? 512 : 256);
    this.material = makePlantMaterial(this.atlas, this.time, this.wind, false);
    this.materialFar = makePlantMaterial(this.atlas, this.time, this.wind, true);
    this.depthMaterial = makePlantDepthMaterial(this.atlas, this.time, this.wind, false);
    // the shadow pass takes map / alphaTest / side from the mesh's own material
    this.casterMaterial = new THREE.MeshBasicMaterial({ map: this.atlas, alphaTest: 0.42, side: THREE.DoubleSide });
    this.kinds = new Map(); // key -> { info, list, hiMesh, midMesh, loMesh, castHi, castMid, castLo, refl }
    this.instances = [];
    // leaves per clump on the detailed trees (fixed at build): PC fuller, phones as before
    this.density = { high: 1.15, medium: 1.08, low: 1 }[quality] ?? 1; // (quality fix: 1.3 overlapped too much)
    this.setQuality(quality);
    this.far = 420;
    this._timer = 0;
    this._last = new THREE.Vector3(1e9, 0, 0);
    this._viewOk = false;
    this._fx = 0;
    this._fz = 1;
    this.culled = 0;
  }

  /** LOD distances (m) for trees; shrubs and flower beds switch closer. */
  setQuality(q) {
    this.quality = q;
    this.near = { high: 40, medium: 30, low: 21 }[q] ?? 30; // detailed
    this.mid = { high: 130, medium: 100, low: 60 }[q] ?? 100; // simplified 3D (Phase 1: shorter on phones, the mid trees are 3D sprigs now)
    this.castDetailed = q === 'high'; // shadows from the detailed geometry ('high') or the mid one
    // EMERGENCY 1.0: beyond 32 m the sun-shadow casters use the light (lo) shape: at 2048 px over
    // 90 m a shadow texel is 4.4 cm, the mid shape's extra detail there was invisible (shadow pass:
    // 0.78 M triangles in the dense tree area on a tablet)
    this.castMidRange = 32;
    // EMERGENCY 1.0: at most this many trees use the detailed shape (nearest first); further ones
    // within `near` use the mid shape. Touch devices (tablets / phones): 30; mouse: 60.
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.hiBudget = coarse ? 30 : 60;
    this._timer = 0;
  }

  /** Adds one plant. `kind` = species name; variants (seeds) are picked from the position. */
  add(kind, x, y, z, scale = 1, opts = {}) {
    const variant = opts.variant ?? (Math.abs(Math.floor(x * 7.31 + z * 3.17)) % (SPECIES[kind].variants ?? 2)); // Phase 1: up to 4 shapes
    const key = kind + ':' + variant;
    if (!this.kinds.has(key)) this.kinds.set(key, { kind, variant, list: [] });
    const R = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
    const r = R - Math.floor(R);
    const tint = SPECIES[kind].tint || [1, 1, 1];
    const inst = {
      x, y, z,
      rot: opts.rot ?? r * Math.PI * 2,
      s: scale,
      sy: opts.sy ?? 1, // height relative to width (shrubs: low mounds to tall bushes)
      c: opts.tint ? opts.tint.slice() : [tint[0] * (0.86 + r * 0.22), tint[1] * (0.88 + ((r * 7) % 1) * 0.2), tint[2] * (0.84 + ((r * 13) % 1) * 0.2)],
      hi: false,
    };
    this.kinds.get(key).list.push(inst);
    this.instances.push(inst);
    return inst;
  }

  /** Builds the instanced meshes once every plant is placed. */
  async finalize(yieldFrame) {
    for (const [key, k] of this.kinds) {
      const t = buildPlant(k.kind, k.variant + 1, this.density);
      k.info = t;
      const n = k.list.length;
      const mk = (geo, mat, name) => {
        const m = new THREE.InstancedMesh(geo, mat, n);
        m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.count = 0;
        m.visible = false;
        m.frustumCulled = false; // instances span the park; LOD + view culling keep the counts low
        m.name = key + ':' + name;
        m.customDepthMaterial = this.depthMaterial;
        this.group.add(m);
        return m;
      };
      k.hiMesh = mk(t.hi, this.material, 'hi');
      k.midMesh = mk(t.mid, this.material, 'mid');
      k.loMesh = mk(t.lo, this.materialFar, 'lo');
      for (const m of [k.hiMesh, k.midMesh, k.loMesh]) {
        m.castShadow = false;
        m.receiveShadow = m !== k.loMesh;
      }
      // shadow casters: drawn only into the shadow map (in a camera pass they draw 0 instances)
      if (!t.small) {
        k.castHi = mk(t.hi, this.casterMaterial, 'castHi');
        k.castMid = mk(t.mid, this.casterMaterial, 'castMid');
        k.castLo = mk(t.lo, this.casterMaterial, 'castLo'); // EMERGENCY 1.0: far casters
        for (const m of [k.castHi, k.castMid, k.castLo]) {
          m.castShadow = true;
          m.onBeforeRender = hideInView;
          m.onAfterRender = restoreAfterView;
        }
      }
      // the lake reflection (layer 2) sees the light geometry of the near plants as well
      k.refl = mk(t.lo, this.materialFar, 'refl');
      k.refl.layers.set(2);
      k.loMesh.layers.enable(2);
      await yieldFrame();
    }
  }

  /**
   * Re-sorts the plants into detailed / light instances around the camera.
   * 2.8: `view` (camera forward on the ground + half the horizontal view angle) skips plants
   * behind and beside the view; everything within `keep` m stays (sun-shadow casters, the
   * reflection uses the same heading). Matrices are composed once per plant and copied after.
   */
  update(dt, camPos, force = false, view = null) {
    this.time.value += dt;
    this._timer -= dt;
    let turned = false;
    if (view) {
      const fl = Math.hypot(view.fx, view.fz);
      const ok = fl > 0.3;
      const fx = ok ? view.fx / fl : 0, fz = ok ? view.fz / fl : 0;
      // re-sort when the heading changed by more than ~8° (well inside the 12° margin)
      turned = ok !== this._viewOk || fx * this._fx + fz * this._fz < 0.99;
      if (force || turned || this._timer <= 0 || camPos.distanceToSquared(this._last) >= 9) {
        this._viewOk = ok;
        this._fx = fx;
        this._fz = fz;
        this._cosA = Math.cos(Math.min(view.half + 0.21, 1.45));
        this._sinA = Math.sin(Math.min(view.half + 0.21, 1.45));
        this._keep = view.keep;
      }
    }
    if (!force && !turned && this._timer > 0 && camPos.distanceToSquared(this._last) < 9) return;
    this._timer = 0.25;
    this._last.copy(camPos);
    const far2 = this.far * this.far, shrub2 = 150 * 150;
    const cull = !!view && this._viewOk;
    const keep2 = (this._keep || 0) ** 2, fx = this._fx, fz = this._fz, cosA = this._cosA, sinA = this._sinA;
    const castHiOn = this.castDetailed;
    const castMid2 = this.castMidRange * this.castMidRange;
    // EMERGENCY 1.0: detailed-tree budget: the distance of the hiBudget-th nearest tree in view
    let hiLim2 = Infinity;
    {
      const nearT2 = this.near * this.near;
      const ds = this._hiD || (this._hiD = []);
      ds.length = 0;
      for (const k of this.kinds.values()) {
        if (!k.hiMesh || k.info.small || k.info.flowers) continue;
        for (const it of k.list) {
          const dx = it.x - camPos.x, dz = it.z - camPos.z;
          const d2 = dx * dx + dz * dz;
          if (d2 >= nearT2) continue;
          if (cull && d2 > 196) {
            const f = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx);
            if (side * cosA - f * sinA > 9 * it.s) continue;
          }
          ds.push(d2);
        }
      }
      if (ds.length > this.hiBudget) {
        ds.sort((a, b) => a - b);
        hiLim2 = ds[this.hiBudget - 1] + 1e-6;
      }
      this.hiDropped = Math.max(0, ds.length - this.hiBudget);
    }
    let culled = 0;
    const put = (mesh, i, it) => {
      mesh.instanceMatrix.array.set(it.m, i * 16);
      mesh.setColorAt(i, it.col);
    };
    for (const k of this.kinds.values()) {
      if (!k.hiMesh) continue;
      const info = k.info;
      const ks = info.flowers ? 0.32 : info.small ? 0.5 : 1;
      const near2 = (this.near * ks) ** 2, mid2 = (this.mid * ks) ** 2, lim2 = info.small ? shrub2 : far2;
      let hi = 0, mid = 0, lo = 0, ch = 0, cm = 0, cl = 0, rf = 0;
      const tree = !info.small && !info.flowers;
      for (const it of k.list) {
        const dx = it.x - camPos.x, dz = it.z - camPos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > lim2) continue;
        let inView = true;
        if (cull && d2 > 196) {
          // outside the view wedge, widened by the crown size
          const f = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx);
          inView = side * cosA - f * sinA <= 9 * it.s;
        }
        const caster = k.castMid && d2 < keep2;
        if (!inView) {
          culled++;
          if (!caster) continue;
        }
        if (!it.m) {
          _q.setFromAxisAngle(UP, it.rot);
          _s.set(it.s, it.s * it.sy, it.s);
          _m.compose(_p.set(it.x, it.y, it.z), _q, _s);
          it.m = Float32Array.from(_m.elements);
          it.col = new THREE.Color(it.c[0], it.c[1], it.c[2]);
        }
        const lod = d2 < near2 && (!tree || d2 <= hiLim2) ? 0 : d2 < mid2 ? 1 : 2;
        if (inView) {
          if (lod === 0) put(k.hiMesh, hi++, it);
          else if (lod === 1) put(k.midMesh, mid++, it);
          else put(k.loMesh, lo++, it);
          if (lod < 2) put(k.refl, rf++, it);
        }
        if (caster) {
          // detailed shadow geometry only close by (18 m): further away the mid shapes cast the same shadow
          if (lod === 0 && castHiOn && d2 < 324) put(k.castHi, ch++, it);
          else if (d2 < castMid2 || !k.castLo) put(k.castMid, cm++, it);
          else put(k.castLo, cl++, it);
        }
      }
      const fin = (m, n) => {
        if (!m) return;
        m.count = n;
        m.visible = n > 0;
        if (n > 0) {
          m.instanceMatrix.needsUpdate = true;
          m.instanceColor.needsUpdate = true;
        }
      };
      fin(k.hiMesh, hi);
      fin(k.midMesh, mid);
      fin(k.loMesh, lo);
      fin(k.refl, rf);
      fin(k.castHi, ch);
      fin(k.castMid, cm);
      fin(k.castLo, cl);
    }
    this.culled = culled;
  }

  stats() {
    let hi = 0, mid = 0, lo = 0, cast = 0;
    for (const k of this.kinds.values()) {
      hi += k.hiMesh?.count || 0;
      mid += k.midMesh?.count || 0;
      lo += k.loMesh?.count || 0;
      cast += (k.castHi?.count || 0) + (k.castMid?.count || 0) + (k.castLo?.count || 0);
    }
    return { plants: this.instances.length, detailed: hi, mid, light: lo, casters: cast, culled: this.culled, kinds: this.kinds.size };
  }

  /** Triangles of one plant per kind and level (for the report). */
  triangleCounts() {
    const out = {};
    for (const [key, k] of this.kinds) {
      if (!k.info) continue;
      const tri = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
      out[key] = [tri(k.info.hi), tri(k.info.mid), tri(k.info.lo)];
    }
    return out;
  }

  dispose() {
    for (const k of this.kinds.values()) {
      k.info?.hi.dispose();
      k.info?.mid.dispose();
      k.info?.lo.dispose();
      for (const m of [k.hiMesh, k.midMesh, k.loMesh, k.castHi, k.castMid, k.castLo, k.refl]) m?.dispose();
    }
    this.material.dispose();
    this.materialFar.dispose();
    this.depthMaterial.dispose();
    this.casterMaterial.dispose();
  }
}

/**
 * Reeds along the shore: bent blades, one instanced mesh. (2.9: flower beds are plants now, 'flowerbed'.)
 */
export function makeReeds(points, time) {
  // blade clump: 9 bent blades, 3 segments each
  const pos = [], nor = [], col = [], idx = [];
  const R = rng(77);
  for (let b = 0; b < 9; b++) {
    const a = R() * Math.PI * 2, lean = 0.15 + R() * 0.35, h = 1.1 + R() * 0.9, w = 0.025 + R() * 0.02;
    const ox = (R() - 0.5) * 0.35, oz = (R() - 0.5) * 0.35;
    const dx = Math.cos(a), dz = Math.sin(a);
    const base = pos.length / 3;
    for (let s = 0; s <= 3; s++) {
      const t = s / 3;
      const y = h * t, off = lean * h * t * t;
      const ww = w * (1 - t * 0.9);
      for (const side of [-1, 1]) {
        pos.push(ox + dx * off - dz * ww * side, y, oz + dz * off + dx * ww * side);
        nor.push(dx * 0.3, 0.9, dz * 0.3);
        const g = 0.35 + t * 0.4;
        col.push(0.42 * g + 0.2 * t, 0.5 * g, 0.22 * g);
      }
    }
    for (let s = 0; s < 3; s++) {
      const i = base + s * 2;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
{
  vec3 ip = instanceMatrix[3].xyz;
  float k = transformed.y * transformed.y * 0.05;
  transformed.x += sin(uTime * 1.6 + ip.x * 0.5 + ip.z * 0.3) * k;
  transformed.z += sin(uTime * 1.3 + ip.z * 0.4) * k * 0.6;
}`);
  };
  mat.customProgramCacheKey = () => 'parkReeds';
  const m = new THREE.InstancedMesh(g, mat, points.length);
  points.forEach((p, i) => {
    _q.setFromAxisAngle(UP, p.rot);
    _m.compose(_p.set(p.x, p.y, p.z), _q, _s.set(p.s, p.s * (0.8 + (i % 5) * 0.08), p.s));
    m.setMatrixAt(i, _m);
  });
  m.computeBoundingSphere();
  m.receiveShadow = true;
  m.name = 'Reeds';
  return m;
}
