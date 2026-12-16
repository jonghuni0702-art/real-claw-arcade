import * as THREE from 'three';
import { PARK, naturalHeight, pointInPolygon, segDist, smoothstep, fbm } from './layout.js';
import { grassDetail, dirtDetail, forestDetail, rockDetail } from './parkTextures.js';

/**
 * 2.4 Terrain: one height grid drives the mesh, the Rapier heightfield, the GPU grass, the water depth
 * and every prop's footing. The lake bed, the stone embankment, the walkways (flattened under their
 * ribbons) and the paved south strip are cut into the natural ground here.
 */
export class Terrain {
  constructor(shore, paths) {
    this.shore = shore;
    this.paths = paths;
    const T = PARK.terrain;
    this.x0 = T.x0;
    this.z0 = T.z0;
    this.step = T.step;
    this.nx = Math.round((T.x1 - T.x0) / T.step) + 1;
    this.nz = Math.round((T.z1 - T.z0) / T.step) + 1;
    this.w = (this.nx - 1) * T.step;
    this.d = (this.nz - 1) * T.step;
    this.h = new Float32Array(this.nx * this.nz);
    this.sd = new Float32Array(this.nx * this.nz).fill(999);
    this.meshes = [];
  }

  idx(ix, iz) {
    return iz * this.nx + ix;
  }

  /** Bilinear sample of a grid field. */
  _sample(field, x, z) {
    const fx = (x - this.x0) / this.step, fz = (z - this.z0) / this.step;
    const ix = Math.max(0, Math.min(this.nx - 2, Math.floor(fx))), iz = Math.max(0, Math.min(this.nz - 2, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - ix)), tz = Math.max(0, Math.min(1, fz - iz));
    const i = iz * this.nx + ix;
    const a = field[i], b = field[i + 1], c = field[i + this.nx], d = field[i + this.nx + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }
  heightAt(x, z) {
    return this._sample(this.h, x, z);
  }
  /** Signed distance to the shoreline (negative = over the water). */
  sdAt(x, z) {
    return this._sample(this.sd, x, z);
  }
  /** Exact signed distance (used for path samples). */
  exactSd(x, z) {
    const poly = this.shore.poly;
    let best = Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      const a = poly[i], b = poly[(i + 2) % poly.length];
      best = Math.min(best, segDist(x, z, a[0], a[1], b[0], b[1]).d);
    }
    return pointInPolygon(poly, x, z) ? -best : best;
  }

  /** Heights, lake, paths (async in slices: the game keeps running while the park is built). */
  async build(yieldFrame) {
    const { nx, nz, step, x0, z0, h, sd } = this;
    const poly = this.shore.poly;
    const box = this.shore.box;
    const pad = 46;
    // 1. signed distance to the shore near the lake (coarser polygon: every 2nd point)
    const coarse = poly.filter((_, i) => i % 2 === 0);
    for (let iz = 0; iz < nz; iz++) {
      const z = z0 + iz * step;
      if (z < box.z0 - pad || z > box.z1 + pad) continue;
      for (let ix = 0; ix < nx; ix++) {
        const x = x0 + ix * step;
        if (x < box.x0 - pad || x > box.x1 + pad) continue;
        let best = Infinity;
        for (let i = 0; i < coarse.length; i++) {
          const a = coarse[i], b = coarse[(i + 1) % coarse.length];
          const dx = b[0] - a[0], dz = b[1] - a[1];
          const l2 = dx * dx + dz * dz;
          let t = ((x - a[0]) * dx + (z - a[1]) * dz) / l2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = a[0] + dx * t - x, ez = a[1] + dz * t - z;
          const d2 = ex * ex + ez * ez;
          if (d2 < best) best = d2;
        }
        const d = Math.sqrt(best);
        sd[iz * nx + ix] = pointInPolygon(coarse, x, z) ? -d : d;
      }
      if (iz % 24 === 0) await yieldFrame();
    }
    // 2. natural ground + lake bed + embankment
    const W = PARK.waterY, B = PARK.bankY;
    for (let iz = 0; iz < nz; iz++) {
      const z = z0 + iz * step;
      for (let ix = 0; ix < nx; ix++) {
        const x = x0 + ix * step;
        const i = iz * nx + ix;
        let y = naturalHeight(x, z);
        const s = sd[i];
        if (s < 0) {
          const bed = W - 0.9 - Math.min(2.8, -s * 0.085) + fbm(x / 20, z / 20, 2) * 0.25;
          y = B - 0.05 + (bed - (B - 0.05)) * smoothstep(0, 2.6, -s); // steep stone embankment, then the bed
        } else if (s < 8) {
          y = B + (Math.max(y, B) - B) * smoothstep(0, 8, s);
        }
        // roads and their sidewalks are level (before the walkways meet them)
        for (const r of PARK.roads) {
          const dx = Math.max(r.x0 - 4 - x, 0, x - r.x1 - 4), dz = Math.max(r.z0 - 4 - z, 0, z - r.z1 - 4);
          const w = 1 - smoothstep(0, 9, Math.hypot(dx, dz));
          if (w > 0) y = y + (0 - y) * w;
        }
        h[i] = y;
      }
      if (iz % 40 === 0) await yieldFrame();
    }
    // 3. walkways: design heights along each path, then flatten the ground under them
    this._pathHeights();
    await yieldFrame();
    this._flattenPaths();
    await yieldFrame();
    // 4. the arcade building / porch footprint (sunk out of sight under the indoor floor)
    for (let iz = 0; iz < nz; iz++) {
      const z = z0 + iz * step;
      for (let ix = 0; ix < nx; ix++) {
        const x = x0 + ix * step;
        const i = iz * nx + ix;
        const bd = PARK.building, po = PARK.porch;
        const inB = x > bd.x0 - 0.3 && x < bd.x1 + 0.3 && z > bd.z0 - 0.3 && z < bd.z1 + 0.3;
        const inP = x > po.x0 - 0.3 && x < po.x1 + 0.3 && z > po.z0 - 0.3 && z < po.z1 - 0.2;
        if (inB || inP) h[i] = -0.45;
      }
    }
    await yieldFrame();
    this._normals();
  }

  /** Per-sample walkway heights; boardwalks over the water sit just above the bank. */
  _pathHeights() {
    for (const p of this.paths) {
      const n = p.pts.length;
      const raw = new Float32Array(n);
      p.sd = new Float32Array(n);
      p.deck = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const [x, z] = p.pts[i];
        raw[i] = this.heightAt(x, z);
        p.sd[i] = this.exactSd(x, z);
        p.deck[i] = p.surface === 'deck' || p.sd[i] < 0.9 ? 1 : 0;
      }
      // smooth (window grows on the hill trail: no bumps underfoot)
      const R = p.surface === 'trail' ? 4 : 3;
      const y = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0, wsum = 0;
        for (let k = -R; k <= R; k++) {
          let j = i + k;
          if (p.closed) j = (j + n - 1) % (n - 1);
          else j = Math.max(0, Math.min(n - 1, j));
          const w = 1 - Math.abs(k) / (R + 1);
          s += raw[j] * w;
          wsum += w;
        }
        y[i] = s / wsum;
      }
      for (let i = 0; i < n; i++) {
        if (p.deck[i]) y[i] = Math.max(PARK.bankY + 0.06, raw[i] + 0.08);
      }
      // blend deck <-> ground heights over a few samples (no step at a boardwalk's ends)
      const out = Float32Array.from(y);
      for (let i = 0; i < n; i++) {
        let s = 0, c = 0;
        for (let k = -2; k <= 2; k++) {
          const j = Math.max(0, Math.min(n - 1, i + k));
          s += y[j];
          c++;
        }
        out[i] = p.deck[i] && p.sd[i] < -0.5 ? y[i] : s / c;
      }
      if (p.closed) out[n - 1] = out[0];
      p.y = out;
    }
  }

  _flattenPaths() {
    const { nx, nz, step, x0, z0, h } = this;
    // spatial hash of land segments
    const cell = 8;
    const grid = new Map();
    const segs = [];
    for (const p of this.paths) {
      for (let i = 0; i < p.pts.length - 1; i++) {
        if (p.deck[i] && p.deck[i + 1] && p.sd[i] < 0.3 && p.sd[i + 1] < 0.3) continue; // over the water
        const a = p.pts[i], b = p.pts[i + 1];
        const s = { ax: a[0], az: a[1], bx: b[0], bz: b[1], ya: p.y[i], yb: p.y[i + 1], hw: p.width / 2 };
        const id = segs.push(s) - 1;
        const r = s.hw + 6;
        const cx0 = Math.floor((Math.min(a[0], b[0]) - r) / cell), cx1 = Math.floor((Math.max(a[0], b[0]) + r) / cell);
        const cz0 = Math.floor((Math.min(a[1], b[1]) - r) / cell), cz1 = Math.floor((Math.max(a[1], b[1]) + r) / cell);
        for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
          const k = cx * 100003 + cz;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(id);
        }
      }
    }
    for (let iz = 0; iz < nz; iz++) {
      const z = z0 + iz * step;
      for (let ix = 0; ix < nx; ix++) {
        const x = x0 + ix * step;
        const list = grid.get(Math.floor(x / cell) * 100003 + Math.floor(z / cell));
        if (!list) continue;
        // the nearest walkway decides (not just any within reach: on a slope that is off by cm)
        let bestW = 0, bestY = 0, bestD = Infinity;
        for (const id of list) {
          const s = segs[id];
          const { d, t } = segDist(x, z, s.ax, s.az, s.bx, s.bz);
          const outer = s.hw + 5.5;
          if (d > outer || d - s.hw >= bestD) continue;
          bestD = d - s.hw;
          bestW = 1 - smoothstep(s.hw + 2.6, outer, d);
          bestY = s.ya + (s.yb - s.ya) * t - 0.03;
        }
        if (bestW > 0) {
          const i = iz * nx + ix;
          // never raise the ground into the lake (sd < 0) and never cut the embankment's water side
          if (this.sd[i] < -0.5) continue;
          h[i] = h[i] + (bestY - h[i]) * bestW;
        }
      }
    }
  }

  _normals() {
    const { nx, nz, step, h } = this;
    this.n = new Float32Array(nx * nz * 3);
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const l = h[iz * nx + Math.max(0, ix - 1)], r = h[iz * nx + Math.min(nx - 1, ix + 1)];
        const d = h[Math.max(0, iz - 1) * nx + ix], u = h[Math.min(nz - 1, iz + 1) * nx + ix];
        const gx = (r - l) / (2 * step), gz = (u - d) / (2 * step);
        const inv = 1 / Math.hypot(gx, 1, gz);
        const i = (iz * nx + ix) * 3;
        this.n[i] = -gx * inv;
        this.n[i + 1] = inv;
        this.n[i + 2] = -gz * inv;
      }
    }
  }

  // ------------------------------------------------------------------ GPU data
  /** Height grid as a half-float texture (grass, water depth). */
  heightTexture() {
    if (this._hTex) return this._hTex;
    const data = new Uint16Array(this.nx * this.nz);
    for (let i = 0; i < data.length; i++) data[i] = THREE.DataUtils.toHalfFloat(this.h[i]);
    const t = new THREE.DataTexture(data, this.nx, this.nz, THREE.RedFormat, THREE.HalfFloatType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    this._hTex = t;
    return t;
  }

  /**
   * Splat weights (RGBA = grass, bare soil, forest litter, stone/mud) at 0.5 m per texel. Walkway edges
   * are worn to soil, the bank is stone, the hill floor is leaf litter; the GPU grass reads R.
   * `paved` = rectangles / discs where no grass may grow (pavement, roads, beds handled by props).
   */
  splatTexture(paved, size = 1024) {
    if (this._splat) return this._splat;
    const S = size;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const ctx = c.getContext('2d');
    const sx = S / this.w, sz = S / this.d;
    const toPx = (x, z) => [(x - this.x0) * sx, (z - this.z0) * sz];
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, S, S);
    // soil along every walkway (wider, soft edge), then the paved areas
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const p of this.paths) {
      // paved walks: grass right up to the curb (a thin worn line); the forest trail: a wide soft edge
      const edges = p.surface === 'trail' ? [[2.6, 0.25], [1.4, 0.5], [0.6, 1]] : [[0.9, 0.3], [0.45, 0.65], [0.25, 1]];
      for (const [extra, a] of edges) {
        ctx.strokeStyle = `rgba(255,255,255,${a})`;
        ctx.lineWidth = (p.width + extra) * sx;
        ctx.beginPath();
        p.pts.forEach(([x, z], i) => {
          const [px, pz] = toPx(x, z);
          i ? ctx.lineTo(px, pz) : ctx.moveTo(px, pz);
        });
        ctx.stroke();
      }
    }
    ctx.fillStyle = '#fff';
    for (const r of paved) {
      if (r.r) {
        const [px, pz] = toPx(r.x, r.z);
        ctx.beginPath();
        ctx.arc(px, pz, (r.r + 0.8) * sx, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const [ax, az] = toPx(r.x0 - 0.6, r.z0 - 0.6), [bx, bz] = toPx(r.x1 + 0.6, r.z1 + 0.6);
        ctx.fillRect(ax, az, bx - ax, bz - az);
      }
    }
    const soil = ctx.getImageData(0, 0, S, S).data;
    const data = new Uint8Array(S * S * 4);
    for (let j = 0; j < S; j++) {
      const z = this.z0 + (j + 0.5) / sz;
      for (let i = 0; i < S; i++) {
        const x = this.x0 + (i + 0.5) / sx;
        const k = (j * S + i) * 4;
        const s = this.sdAt(x, z);
        const hill = smoothstep(-82, -110, x) * smoothstep(60, 105, z);
        const n1 = fbm(x / 9, z / 9, 3), n2 = fbm(x / 23 + 4, z / 23, 2);
        let stone = 1 - smoothstep(-0.2, 1.6 + n1 * 0.8, s);
        let forest = Math.max(0, Math.min(1, hill * 1.4 + n2 * 0.35 - 0.1));
        let dirt = soil[k] / 255;
        // bare patches under the forest and in worn lawn spots
        dirt = Math.max(dirt, smoothstep(0.35, 0.6, n1) * 0.35 * (1 - forest));
        let grass = Math.max(0, 1 - stone - dirt * 1.2 - forest * 0.85);
        forest *= 1 - stone;
        dirt *= 1 - stone;
        data[k] = grass * 255;
        data[k + 1] = Math.min(1, dirt) * 255;
        data[k + 2] = forest * 255;
        data[k + 3] = stone * 255;
      }
    }
    const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.flipY = false;
    t.needsUpdate = true;
    this._splat = t;
    this._splatData = data;
    this._splatSize = S;
    return t;
  }

  /** Grass weight 0..1 at a point (from the splat data; used to place flowers, rocks). */
  grassAt(x, z) {
    const S = this._splatSize;
    if (!S) return 0;
    const i = Math.max(0, Math.min(S - 1, Math.floor(((x - this.x0) / this.w) * S)));
    const j = Math.max(0, Math.min(S - 1, Math.floor(((z - this.z0) / this.d) * S)));
    const k = (j * S + i) * 4;
    const d = this._splatData;
    return d[k] / Math.max(1, d[k] + d[k + 1] + d[k + 2] + d[k + 3]);
  }

  /** Night light pools of the park lamps (R8, same mapping as the splat). */
  lampTexture(lamps, size = 512) {
    const S = size;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, S, S);
    ctx.globalCompositeOperation = 'lighter';
    const sx = S / this.w, sz = S / this.d;
    for (const L of lamps) {
      const px = (L.x - this.x0) * sx, pz = (L.z - this.z0) * sz, r = (L.r || 9) * sx;
      const g = ctx.createRadialGradient(px, pz, 0, px, pz, r);
      g.addColorStop(0, `rgba(255,255,255,${L.k ?? 0.85})`);
      g.addColorStop(0.35, `rgba(255,255,255,${(L.k ?? 0.85) * 0.45})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(px - r, pz - r, r * 2, r * 2);
    }
    const t = new THREE.CanvasTexture(c);
    t.flipY = false;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    this._lamp = t;
    return t;
  }

  // ------------------------------------------------------------------ mesh
  /** Uniforms shared by the terrain, walkway and paving materials (splat lookup + night lamp pools). */
  sharedUniforms(night) {
    return {
      uExt: { value: new THREE.Vector4(this.x0, this.z0, 1 / this.w, 1 / this.d) },
      uLamp: { value: this._lamp },
      uNight: night,
      uLampColor: { value: new THREE.Color(1.0, 0.72, 0.42).multiplyScalar(1.6) },
    };
  }

  buildMesh(night, quality) {
    const tex = (quality === 'high' ? 512 : 256);
    const U = {
      ...this.sharedUniforms(night),
      uSplat: { value: this._splat },
      uGrassT: { value: grassDetail(tex) },
      uDirtT: { value: dirtDetail(tex) },
      uForestT: { value: forestDetail(tex) },
      uRockT: { value: rockDetail(tex) },
      uWaterY: { value: PARK.waterY },
    };
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0 });
    mat.name = 'ParkTerrain';
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vWPos;
uniform sampler2D uSplat, uGrassT, uDirtT, uForestT, uRockT, uLamp;
uniform vec4 uExt; uniform float uNight, uWaterY; uniform vec3 uLampColor;
float tHeight; vec4 tW; float tWet;
float vn(vec2 q) { vec2 i = floor(q), f = fract(q); f = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453), b = fract(sin(dot(i + vec2(1, 0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0, 1), vec2(127.1, 311.7))) * 43758.5453), d = fract(sin(dot(i + vec2(1, 1), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }`)
        .replace('#include <map_fragment>', `
vec2 uvS = (vWPos.xz - uExt.xy) * uExt.zw;
tW = texture2D(uSplat, uvS);
tW /= (tW.r + tW.g + tW.b + tW.a + 1e-3);
vec2 p = vWPos.xz;
vec3 cg = texture2D(uGrassT, p * 0.25).rgb * 0.62 + texture2D(uGrassT, p * 0.067 + vec2(0.31, 0.17)).rgb * 0.38;
// 2.7.1: the lawn is not one green: deep green, olive and dry straw patches at several scales
{
  float n1 = vn(p * 0.11) * 0.6 + vn(p * 0.37 + 3.1) * 0.4;
  float n2 = vn(p * 0.06 + 7.7) * 0.7 + vn(p * 0.9) * 0.3;
  cg *= mix(vec3(1.0), vec3(0.74, 0.9, 0.66), smoothstep(0.45, 0.75, n1) * 0.8);
  cg *= mix(vec3(1.0), vec3(1.1, 1.02, 0.62), smoothstep(0.5, 0.8, n2) * 0.7);
  cg = mix(cg, cg * vec3(1.35, 1.16, 0.6), smoothstep(0.72, 0.92, n1 * 0.5 + n2 * 0.5) * 0.6);
}
vec3 cd = texture2D(uDirtT, p * 0.33).rgb * 0.7 + texture2D(uDirtT, p * 0.09 + 0.5).rgb * 0.3;
vec3 cf = texture2D(uForestT, p * 0.33).rgb * 0.7 + texture2D(uForestT, p * 0.087 + 0.2).rgb * 0.3;
vec3 cr = texture2D(uRockT, p * 0.36).rgb;
vec3 col = cg * tW.r + cd * tW.g + cf * tW.b + cr * tW.a;
// large-scale tone variation (no visible tiling from a distance)
float macro = texture2D(uGrassT, p * 0.0071).g * 0.6 + texture2D(uDirtT, p * 0.013).r * 0.4;
col *= mix(0.86, 1.1, smoothstep(0.05, 0.45, macro));
// wet band at the waterline
tWet = 1.0 - smoothstep(uWaterY + 0.04, uWaterY + 0.55, vWPos.y);
col *= mix(1.0, 0.55, tWet);
tHeight = dot(col, vec3(0.3333));
diffuseColor.rgb *= col;`)
        .replace('#include <roughnessmap_fragment>', `
float roughnessFactor = dot(tW, vec4(0.93, 0.9, 0.96, 0.78));
roughnessFactor = mix(roughnessFactor, 0.35, tWet);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // micro relief from the detail textures (derivative bump: no extra texture)
  vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
  // 2.9: derivatives are per 2x2 pixel block, so on a minified texture this relief turns into a mosaic:
  // it fades out with distance and is (almost) off on the lawn, where the 3D grass gives the relief
  float bumpFade = 1.0 - smoothstep(5.0, 18.0, length(vViewPosition));
  vec2 dh = vec2(dFdx(tHeight), dFdy(tHeight)) * 0.9 * (1.0 - 0.92 * tW.r) * bumpFade;
  vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
  normal = normalize(abs(det) * normal - grad);
}`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
{
  float lampL = texture2D(uLamp, uvS).r;
  reflectedLight.indirectDiffuse += diffuseColor.rgb * uLampColor * (lampL * lampL * uNight);
}`);
    };
    mat.customProgramCacheKey = () => 'parkTerrain';
    // 4 x 4 chunks (frustum culling) sharing border vertices
    const CH = 4;
    const { nx, nz, step, h, n } = this;
    const group = new THREE.Group();
    group.name = 'Terrain';
    for (let cz = 0; cz < CH; cz++) {
      for (let cx = 0; cx < CH; cx++) {
        const ix0 = Math.floor(((nx - 1) * cx) / CH), ix1 = Math.floor(((nx - 1) * (cx + 1)) / CH);
        const iz0 = Math.floor(((nz - 1) * cz) / CH), iz1 = Math.floor(((nz - 1) * (cz + 1)) / CH);
        const w = ix1 - ix0 + 1, d = iz1 - iz0 + 1;
        const pos = new Float32Array(w * d * 3), nor = new Float32Array(w * d * 3);
        for (let iz = 0; iz < d; iz++) {
          for (let ix = 0; ix < w; ix++) {
            const gi = (iz0 + iz) * nx + ix0 + ix, k = (iz * w + ix) * 3;
            pos[k] = this.x0 + (ix0 + ix) * step;
            pos[k + 1] = h[gi];
            pos[k + 2] = this.z0 + (iz0 + iz) * step;
            nor[k] = n[gi * 3];
            nor[k + 1] = n[gi * 3 + 1];
            nor[k + 2] = n[gi * 3 + 2];
          }
        }
        const idx = new Uint32Array((w - 1) * (d - 1) * 6);
        let q = 0;
        for (let iz = 0; iz < d - 1; iz++) {
          for (let ix = 0; ix < w - 1; ix++) {
            const a = iz * w + ix, b = a + 1, c = a + w, e = c + 1;
            // alternate the diagonal (no directional streaks on slopes)
            if ((ix + iz) & 1) idx.set([a, c, b, b, c, e], q);
            else idx.set([a, c, e, a, e, b], q);
            q += 6;
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        g.computeBoundingSphere();
        g.computeBoundingBox();
        const m = new THREE.Mesh(g, mat);
        m.receiveShadow = true;
        m.layers.enable(2); // seen in the lake's reflection
        m.name = `Terrain${cx}_${cz}`;
        group.add(m);
        this.meshes.push(m);
      }
    }
    this.material = mat;
    this.uniforms = U;
    return group;
  }

  /** Rapier heightfield collider over the whole grid (rows along z, columns along x). */
  addCollider(physics, RAPIER, groups, body) {
    const { nx, nz } = this;
    const heights = new Float32Array(nx * nz);
    // column-major: index = row (z) + column (x) * rows
    for (let ix = 0; ix < nx; ix++) for (let iz = 0; iz < nz; iz++) heights[iz + ix * nz] = this.h[iz * nx + ix];
    const desc = RAPIER.ColliderDesc.heightfield(nz - 1, nx - 1, heights, { x: this.w, y: 1, z: this.d })
      .setTranslation(this.x0 + this.w / 2, 0, this.z0 + this.d / 2)
      .setCollisionGroups(groups)
      .setFriction(0.8);
    return physics.world.createCollider(desc, body);
  }

  dispose() {
    for (const m of this.meshes) m.geometry.dispose();
    this.material?.dispose();
    this._hTex?.dispose();
    this._splat?.dispose();
    this._lamp?.dispose();
  }
}
