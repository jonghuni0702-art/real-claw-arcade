import * as THREE from 'three';
import { rng } from './layout.js';

/**
 * 2.4 Lawn grass near the viewer, entirely on the GPU: tiles of blade clumps that wrap around the
 * camera (no per-frame CPU work). Each clump reads the terrain height and the splat's grass weight
 * in the vertex shader, thins out where the lawn meets soil or paving, takes the colour of the
 * ground under it and bends in the wind.
 *
 * 2.9: real blades with height. Two rings: a dense near ring (12 curved, twisted blades per tuft,
 * 8-34 cm, leaning every way) and a sparser outer ring (8 wider blades per tuft) that fades in where
 * the near one fades out. Wind blows from a slowly turning direction and runs over the lawn in
 * gusts; colour varies in patches; blades are darker at the root (grounded in the turf).
 */
const RING = {
  // radius (m), tufts per m²
  near: { high: [9, 18], medium: [7, 16], low: [5.5, 14] },
  far: { high: [17, 4], medium: [13, 3.5], low: [9.5, 3] },
};

function tuft(R, blades, spread, wMul) {
  const pos = [], nor = [], col = [], idx = [];
  for (let b = 0; b < blades; b++) {
    const tall = R() < 0.2;
    const h = tall ? 0.15 + R() * 0.1 : 0.06 + R() * 0.09;
    const w = (0.0045 + R() * 0.0045) * wMul;
    const a = R() * Math.PI * 2; // lean direction: every way
    const lean = 0.1 + R() * 0.32;
    const twist = (R() - 0.5) * 1.2;
    const wa0 = R() * Math.PI; // blade face direction at the root
    const ox = (R() - 0.5) * spread, oz = (R() - 0.5) * spread;
    const dx = Math.cos(a), dz = Math.sin(a);
    const tone = R();
    const base = pos.length / 3;
    const SEG = 3;
    for (let s = 0; s < SEG; s++) {
      const t = s / SEG;
      const off = lean * h * Math.pow(t, 1.6);
      const ww = w * (1 - t * 0.8);
      const wa = wa0 + twist * t;
      const sx = Math.cos(wa), sz = Math.sin(wa);
      // face normal: across x up the blade
      const ny = 1, nx = -dx * lean * 1.6 * t, nz = -dz * lean * 1.6 * t;
      for (const side of [-1, 1]) {
        pos.push(ox + dx * off + sx * ww * side, h * t, oz + dz * off + sz * ww * side);
        nor.push(nx + sz * 0.5 * side, ny, nz - sx * 0.5 * side);
        col.push(t, tone, h);
      }
    }
    const offT = lean * h;
    pos.push(ox + dx * offT, h * 1.04, oz + dz * offT);
    nor.push(-dx * lean, 1, -dz * lean);
    col.push(1, tone, h);
    for (let s = 0; s < SEG - 1; s++) {
      const i = base + s * 2;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
    idx.push(base + (SEG - 1) * 2, base + (SEG - 1) * 2 + 1, base + SEG * 2);
  }
  return { pos, nor, col, idx };
}

/** 64 x 64 tiling smooth value noise (R8), replaces per-vertex sin hashing in the grass shader. */
function noiseTexture() {
  const N = 64, R = rng(77), g = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) g[i] = R();
  const data = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) data[y * N + x] = Math.round(g[y * N + x] * 255);
  const t = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter; // bilinear = value noise between lattice points
  t.needsUpdate = true;
  return t;
}

const _pm = new THREE.Matrix4(), _fr = new THREE.Frustum(), _box = new THREE.Box3();
/** World interval(s) covered by tile-space [a0, a0 + w] when the tile is centred on c (period T). */
function spans(a0, w, c, T) {
  const u = (((a0 - c) % T) + T) % T; // world = c - T/2 + mod(a - c, T), as in the shader
  const lo = c - T / 2 + u;
  if (u + w <= T) return [[lo, lo + w]];
  return [[lo, c + T / 2], [c - T / 2, c - T / 2 + (u + w - T)]];
}

export class Grass {
  constructor({ terrain, splat, quality, time, wind }) {
    const q = RING.near[quality] ? quality : 'medium';
    const [rN, dN] = RING.near[q], [rF, dF] = RING.far[q];
    this.radius = rF;
    this.nearRadius = rN;
    this.group = new THREE.Group();
    this.group.name = 'Grass';
    this.mesh = this.group; // (LakePark adds / hides `mesh`)
    const shared = {
      uTime: time,
      uWind: wind,
      uCenter: { value: new THREE.Vector2() },
      uHeight: { value: terrain.heightTexture() },
      uHOrigin: { value: new THREE.Vector2(terrain.x0, terrain.z0) },
      uHStep: { value: terrain.step },
      uHSize: { value: new THREE.Vector2(terrain.nx, terrain.nz) },
      uSplat: { value: splat },
      uExt: { value: new THREE.Vector4(terrain.x0, terrain.z0, 1 / terrain.w, 1 / terrain.d) },
      uNoise: { value: noiseTexture() },
    };
    this.count = 0;
    const ring = (name, radius, density, blades, spread, wMul, inner, seed) => {
      const tile = radius * 2;
      const count = Math.round(tile * tile * density);
      this.count += count * blades;
      const t = tuft(rng(seed), blades, spread, wMul);
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(t.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(t.nor, 3));
      g.setAttribute('aBlade', new THREE.Float32BufferAttribute(t.col, 3));
      g.setIndex(t.idx);
      // Perf 3.0: the tile is cut into K x K blocks (one draw each, sharing the blade geometry); blocks
      // outside the view are not drawn (update()). Tufts are spread evenly over the blocks.
      const K = 6, bs = tile / K;
      const R2 = rng(seed + 4);
      const lists = Array.from({ length: K * K }, () => []);
      for (let i = 0; i < count; i++) {
        const x = R2() * tile, z = R2() * tile, sd = R2(); // sd: rotation / size / thinning seed
        lists[Math.min(K - 1, Math.floor(z / bs)) * K + Math.min(K - 1, Math.floor(x / bs))].push(x, z, sd);
      }
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
      const uniforms = { ...shared, uTile: { value: tile }, uRadius: { value: radius }, uRing: { value: new THREE.Vector2(inner[0], inner[1]) } };
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, side: THREE.DoubleSide, envMapIntensity: 0.4 });
      mat.name = 'ParkGrass' + name;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, uniforms);
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', `#include <common>
attribute vec3 aBlade; attribute vec3 aOffset;
uniform float uTime, uWind, uTile, uRadius, uHStep;
uniform vec2 uCenter, uHOrigin, uHSize, uRing;
uniform vec4 uExt;
uniform sampler2D uHeight, uSplat;
varying vec3 vGrassCol;
uniform sampler2D uNoise;
// one filtered texture read instead of 4 sin-hashes per call (64 px tiling value noise, 1 texel = 1 unit)
float gNoise(vec2 p) { return texture2D(uNoise, p * (1.0 / 64.0)).r; }`)
          .replace('#include <beginnormal_vertex>', `
vec2 wxz = uCenter + mod(aOffset.xy - uCenter, uTile) - uTile * 0.5;
vec2 rel = wxz - uCenter;
float dist = length(rel);
vec4 sw = texture2D(uSplat, (wxz - uExt.xy) * uExt.zw);
float gw = sw.r / (sw.r + sw.g + sw.b + sw.a + 1e-3);
// tufts thin out at the lawn edge (a ragged border) and in some patches (no even carpet)
float densN = clamp(0.62 + 0.55 * gNoise(wxz * 0.09 + 11.0), 0.0, 1.0);
float keep = step(fract(aOffset.z * 91.7), smoothstep(0.18, 0.72, gw) * densN);
float fade = (1.0 - smoothstep(uRadius * 0.62, uRadius, dist)) * smoothstep(uRing.x, uRing.y, dist);
float patchN = gNoise(wxz * 0.11);
float tallN = 0.85 + 0.3 * gNoise(wxz * 0.23 + 7.0);
float sz = keep * fade * mix(0.55, 1.0, smoothstep(0.45, 0.9, gw)) * (0.8 + aOffset.z * 0.4);
float ang = aOffset.z * 6.2831;
float ca = cos(ang), sa = sin(ang);
vec3 objectNormal = normalize(vec3(normal.x * ca - normal.z * sa, normal.y, normal.x * sa + normal.z * ca));
objectNormal = normalize(mix(objectNormal, vec3(0.0, 1.0, 0.0), 0.45));`)
          .replace('#include <begin_vertex>', `
vec3 transformed = vec3(position.x * ca - position.z * sa, position.y * tallN, position.x * sa + position.z * ca) * sz;
float gy = texture2D(uHeight, ((wxz - uHOrigin) / uHStep + 0.5) / uHSize).r;
float t = aBlade.x;
// wind: a slowly turning direction, gusts running across the lawn, a quick flutter
float wa = 0.7 + 0.6 * sin(uTime * 0.021);
vec2 wd = vec2(cos(wa), sin(wa));
float gust = 0.5 + 0.5 * sin(dot(wxz, wd) * 0.45 - uTime * 1.9 + 1.7 * sin(dot(wxz, vec2(-wd.y, wd.x)) * 0.21));
float bend = uWind * (0.25 + 0.75 * gust * gust);
float hb = transformed.y;
transformed.xz += wd * bend * 0.55 * hb * t;
transformed.y *= 1.0 - 0.22 * bend * t * t;
float fl = sin(uTime * 7.3 + aOffset.z * 40.0 + t * 2.0) * 0.012 * t * sz * (0.3 + uWind);
transformed.xz += vec2(-wd.y, wd.x) * fl;
transformed += vec3(wxz.x, gy, wxz.y);
// colour: dark root, light tip, patches of deeper green / olive, some dry blades; drier at the lawn edge
vec3 tip = mix(vec3(0.3, 0.47, 0.12), vec3(0.4, 0.48, 0.16), patchN);
tip = mix(tip, vec3(0.18, 0.33, 0.08), smoothstep(0.55, 0.9, gNoise(wxz * 0.05 + 3.0)) * 0.6);
vGrassCol = mix(vec3(0.12, 0.2, 0.06), tip, smoothstep(0.0, 0.75, t)) * (0.84 + aBlade.y * 0.3);
float dry = step(0.9, fract(aBlade.y * 7.0 + aOffset.z * 3.0)) + (1.0 - smoothstep(0.3, 0.7, gw)) * 0.5;
vGrassCol = mix(vGrassCol, vec3(0.42, 0.38, 0.2) * (0.45 + 0.55 * t), clamp(dry, 0.0, 1.0) * 0.55);`);
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vGrassCol;')
          .replace('#include <map_fragment>', 'diffuseColor.rgb *= vGrassCol;')
          // both faces of a blade take the same (mostly upward) normal: no black backsides
          .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
      };
      mat.customProgramCacheKey = () => 'parkGrass29';
      const blocks = [];
      for (let b = 0; b < K * K; b++) {
        const bg = new THREE.InstancedBufferGeometry();
        bg.index = g.index;
        for (const a of ['position', 'normal', 'aBlade']) bg.setAttribute(a, g.attributes[a]);
        bg.setAttribute('aOffset', new THREE.InstancedBufferAttribute(new Float32Array(lists[b]), 3));
        bg.instanceCount = lists[b].length / 3;
        bg.boundingSphere = g.boundingSphere;
        const mesh = new THREE.Mesh(bg, mat);
        mesh.frustumCulled = false; // culled per block in update()
        mesh.receiveShadow = true;
        mesh.name = 'Grass:' + name + b;
        this.group.add(mesh);
        blocks.push({ mesh, x0: (b % K) * bs, z0: Math.floor(b / K) * bs, size: bs });
      }
      return { blocks, tile, base: g, uniforms, material: mat };
    };
    this.near = ring('near', rN, dN, 16, 0.32, 1, [-2, -1], 5);
    this.far = ring('far', rF, dF, 10, 0.45, 1.3, [rN * 0.7, rN * 0.97], 9);
    this.uniforms = this.far.uniforms; // outer reach (onQuality shortens it)
    this.material = this.far.material;
    this.shared = shared;
  }

  /**
   * Re-centres the tiles on the camera and draws only the blocks in view. A block's tufts sit at
   * centre + mod(offset - centre, tile) - tile / 2, so its world area is one interval per axis, or two
   * where it crosses the wrap seam (the outer edge of the ring).
   */
  update(camPos, camera = null) {
    this.shared.uCenter.value.set(camPos.x, camPos.z);
    if (camera) {
      _pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _fr.setFromProjectionMatrix(_pm);
    }
    let drawn = 0, all = 0;
    for (const r of [this.near, this.far]) {
      const T = r.tile, reach = r.uniforms.uRadius.value + 1;
      for (const b of r.blocks) {
        all++;
        let vis = false;
        if (!camera) vis = true;
        else {
          const xs = spans(b.x0, b.size, camPos.x, T), zs = spans(b.z0, b.size, camPos.z, T);
          for (const [xa, xb] of xs) {
            for (const [za, zb] of zs) {
              // nearest point of the box to the camera must be within reach
              const dx = Math.max(xa - camPos.x, 0, camPos.x - xb), dz = Math.max(za - camPos.z, 0, camPos.z - zb);
              if (dx * dx + dz * dz > reach * reach) continue;
              _box.min.set(xa - 0.5, camPos.y - 12, za - 0.5);
              _box.max.set(xb + 0.5, camPos.y + 6, zb + 0.5);
              if (_fr.intersectsBox(_box)) {
                vis = true;
                break;
              }
            }
            if (vis) break;
          }
        }
        b.mesh.visible = vis;
        if (vis) drawn++;
      }
    }
    this.blocksDrawn = drawn;
    this.blocksAll = all;
  }

  dispose() {
    this.shared.uNoise.value.dispose();
    for (const r of [this.near, this.far]) {
      r.base.dispose(); // (the blocks share its buffers)
      for (const b of r.blocks) b.mesh.geometry.dispose();
      r.material.dispose();
    }
  }
}
