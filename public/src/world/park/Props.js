import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PARK, rng, fbm } from './layout.js';
import {
  urethaneTexture, paverTexture, deckTexture, graniteTexture, plazaTexture, roadTexture, dirtDetail,
  apartmentTextures, shopFacadeTexture, exteriorTileTexture, signTexture, rockDetail,
} from './parkTextures.js';
import { neonTexture } from '../../graphics/Textures.js';

/**
 * 2.4 Everything built in the park: walkway ribbons (rubber track, pavers, forest trail, timber
 * boardwalks with railings and piles), the plaza, the forecourt, the arcade building's outside,
 * neighbouring shops, roads, apartment blocks, distant mountains, the hill-top pavilion, benches,
 * lamps, rocks, lotus pads and signs. Static geometry is merged per material; repeated objects are
 * instanced. Colliders are returned as plain descriptors (the park adds / removes them).
 */

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);

/** Transformed copy of a geometry with position / normal / uv (merge-ready). */
function place(geo, x, y, z, rotY = 0, sx = 1, sy = 1, sz = 1) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  _q.setFromAxisAngle(UP, rotY);
  _m.compose(_v.set(x, y, z), _q, _s.set(sx, sy, sz));
  g.applyMatrix4(_m);
  return g;
}
function merged(list) {
  const clean = list.map((g) => {
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    return g;
  });
  const out = mergeGeometries(clean, false);
  for (const g of clean) g.dispose();
  out.computeBoundingSphere();
  return out;
}

export class Props {
  constructor({ terrain, paths, shore, quality, night }) {
    this.terrain = terrain;
    this.paths = paths;
    this.shore = shore;
    this.quality = quality;
    this.night = night;
    this.group = new THREE.Group();
    this.group.name = 'ParkProps';
    this.colliders = []; // { half:[x,y,z], pos:[x,y,z], rotY }
    this.benches = []; // { x, y, z, yaw, seatY, kind }
    this.lamps = []; // { x, z, y, top }
    this.viewpoints = []; // { x, y, z, yaw, label }
    this.fishingSpots = []; // { x, y, z, yaw } edges of decks over open water (future fishing)
    this.disposables = [];
    this.lampPatched = [];
  }

  mat(params, key) {
    const m = new THREE.MeshStandardMaterial(params);
    m.name = key || 'park';
    this.disposables.push(m);
    return m;
  }
  add(geo, mat, { cast = false, receive = true, reflect = false, name } = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = receive;
    if (reflect) m.layers.enable(2);
    if (name) m.name = name;
    this.group.add(m);
    this.disposables.push(geo);
    return m;
  }
  box(half, pos, rotY = 0) {
    this.colliders.push({ half, pos, rotY });
  }

  /** Night light pools on ground materials (same lamp texture as the terrain). */
  lampPools(mat, shared) {
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, shared);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vLampXZ;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLampXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vLampXZ;\nuniform sampler2D uLamp; uniform vec4 uExt; uniform float uNight; uniform vec3 uLampColor;')
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
{ float lampL = texture2D(uLamp, (vLampXZ - uExt.xy) * uExt.zw).r;
  reflectedLight.indirectDiffuse += diffuseColor.rgb * uLampColor * (lampL * lampL * uNight); }`);
    };
    mat.customProgramCacheKey = () => 'parkLamp:' + mat.name;
    return mat;
  }

  // ---------------------------------------------------------------- walkways
  buildPaths(shared) {
    const T = this.terrain;
    const tile = { urethane: 2.0, paver: 2.0, trail: 3.0, deck: 1.6 };
    const surfaces = {
      urethane: this.mat({ map: urethaneTexture(), bumpMap: urethaneTexture(), bumpScale: 1.6, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, 'pathUrethane'),
      paver: this.mat({ map: paverTexture(), bumpMap: paverTexture(), bumpScale: 2.2, roughness: 0.82, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, 'pathPaver'),
      trail: this.mat({ map: dirtDetail(), color: 0xd8cbb4, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, 'pathTrail'),
      deck: this.mat({ map: deckTexture(), bumpMap: deckTexture(), bumpScale: 2.0, roughness: 0.78 }, 'pathDeck'),
    };
    for (const m of Object.values(surfaces)) this.lampPools(m, shared);
    const buckets = { urethane: [], paver: [], trail: [], deck: [] };
    const curbs = [], fascia = [], rails = [], edgeAO = [];
    const piles = [];
    const curbMat = this.mat({ color: 0x9d9890, roughness: 0.7 }, 'curb');
    const wood = this.mat({ map: deckTexture(), color: 0xb9a48c, roughness: 0.75 }, 'deckWood');

    for (const p of this.paths) {
      const n = p.pts.length;
      const hw = p.width / 2;
      // per-sample frame
      const L = [], Rr = [], len = [0];
      for (let i = 0; i < n; i++) {
        const a = p.pts[Math.max(0, i - 1)], b = p.pts[Math.min(n - 1, i + 1)];
        let tx = b[0] - a[0], tz = b[1] - a[1];
        const l = Math.hypot(tx, tz) || 1;
        tx /= l;
        tz /= l;
        L.push([-tz, tx]);
        if (i > 0) len.push(len[i - 1] + Math.hypot(p.pts[i][0] - p.pts[i - 1][0], p.pts[i][1] - p.pts[i - 1][1]));
      }
      // split into runs of one surface
      const surf = (i) => (p.deck[i] ? 'deck' : p.surface);
      let start = 0;
      for (let i = 1; i <= n; i++) {
        if (i < n && surf(i) === surf(start)) continue;
        const s = surf(start);
        const end = Math.min(n - 1, i);
        if (end > start) {
          buckets[s].push(this._ribbon(p, start, end, L, len, hw, tile[s], 0.0));
          if (s === 'urethane' || s === 'paver') {
            for (const side of [-1, 1]) {
              curbs.push(this._strip(p, start, end, L, side * (hw + 0.05), 0.1, 0.05));
              // 2.7.1: soft dark soil / contact shade where the curb meets the lawn, and a faint one on the walk
              edgeAO.push(this._band(p, start, end, L, side * (hw + 0.1), side * (hw + 0.62), -0.012));
              edgeAO.push(this._band(p, start, end, L, side * hw, side * (hw - 0.28), 0.014));
            }
          }
          if (s === 'deck') this._deckDetail(p, start, end, L, len, hw, fascia, rails, piles);
        }
        start = i;
      }
    }
    for (const [k, list] of Object.entries(buckets)) {
      if (!list.length) continue;
      this.add(merged(list), surfaces[k], { receive: true, reflect: k === 'deck', name: 'Path_' + k });
    }
    if (curbs.length) this.add(merged(curbs), curbMat, { name: 'Curbs' });
    if (edgeAO.length) {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 4;
      const g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, 64, 0);
      gr.addColorStop(0, '#fff');
      gr.addColorStop(0.35, '#888');
      gr.addColorStop(1, '#000');
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 4);
      const alpha = new THREE.CanvasTexture(c);
      this.disposables.push(alpha);
      const aoMat = new THREE.MeshBasicMaterial({ color: 0x1c1509, alphaMap: alpha, transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
      this.disposables.push(aoMat);
      const m = this.add(merged(edgeAO), aoMat, { receive: false, name: 'PathEdgeShade' });
      m.renderOrder = 1;
    }
    if (fascia.length) this.add(merged(fascia), wood, { reflect: true, name: 'DeckFascia' });
    if (rails.length) this.add(merged(rails), wood, { cast: true, reflect: true, name: 'DeckRails' });
    if (piles.length) {
      const g = new THREE.CylinderGeometry(0.1, 0.12, 1, 7);
      this.disposables.push(g);
      const im = new THREE.InstancedMesh(g, this.mat({ color: 0x3a3028, roughness: 0.9 }, 'piles'), piles.length);
      piles.forEach((pp, i) => {
        _m.compose(_v.set(pp.x, pp.y, pp.z), _q.identity(), _s.set(1, pp.h, 1));
        im.setMatrixAt(i, _m);
      });
      im.computeBoundingSphere();
      im.layers.enable(2);
      im.name = 'DeckPiles';
      this.group.add(im);
    }
    // deck colliders: the walking surface (thin boxes along each over-water run)
    for (const p of this.paths) {
      for (let i = 0; i < p.pts.length - 1; i++) {
        if (!p.deck[i]) continue;
        const a = p.pts[i], b = p.pts[i + 1];
        const cx = (a[0] + b[0]) / 2, cz = (a[1] + b[1]) / 2, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const y = (p.y[i] + p.y[i + 1]) / 2;
        this.box([p.width / 2, 0.15, l / 2 + 0.15], [cx, y - 0.15, cz], Math.atan2(b[0] - a[0], b[1] - a[1]));
      }
    }
    // the lotus deck (round, at the end of the pier)
    this._lotusDeck(wood, surfaces.deck);
  }

  _ribbon(p, i0, i1, L, len, hw, tileLen, lift) {
    const pos = [], nor = [], uv = [], idx = [];
    for (let i = i0; i <= i1; i++) {
      const [x, z] = p.pts[i];
      const y = p.y[i] + lift + (p.deck[i] ? 0 : 0.01);
      for (const side of [-1, 1]) {
        pos.push(x + L[i][0] * hw * side, y, z + L[i][1] * hw * side);
        nor.push(0, 1, 0);
        uv.push((side + 1) * 0.5 * (p.surface === 'urethane' && !p.deck[i] ? (hw * 2) / tileLen : 1), len[i] / tileLen);
      }
    }
    for (let k = 0; k < i1 - i0; k++) {
      const a = k * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); // counter-clockwise from above (front face up)
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g.toNonIndexed();
  }

  /** Thin raised strip along a path edge (curb), as a 3-sided profile. */
  _strip(p, i0, i1, L, off, w, h) {
    const pos = [], nor = [], uv = [];
    const quad = (a, b, c, d, n) => {
      for (const v of [a, c, b, a, d, c]) pos.push(...v); // front faces outward
      for (let k = 0; k < 6; k++) nor.push(...n);
      uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
    };
    for (let i = i0; i < i1; i++) {
      const pt = (j, o, dy) => [p.pts[j][0] + L[j][0] * o, p.y[j] + dy, p.pts[j][1] + L[j][1] * o];
      const o0 = off - w / 2, o1 = off + w / 2;
      quad(pt(i, o0, h), pt(i + 1, o0, h), pt(i + 1, o1, h), pt(i, o1, h), [0, 1, 0]);
      quad(pt(i, o0, -0.08), pt(i + 1, o0, -0.08), pt(i + 1, o0, h), pt(i, o0, h), [-L[i][0], 0, -L[i][1]]);
      quad(pt(i, o1, h), pt(i + 1, o1, h), pt(i + 1, o1, -0.08), pt(i, o1, -0.08), [L[i][0], 0, L[i][1]]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return g;
  }

  /** Flat band along a path between two lateral offsets (u = 0 at off0 .. 1 at off1), dy above the path. */
  _band(p, i0, i1, L, off0, off1, dy) {
    const pos = [], nor = [], uv = [], idx = [];
    for (let i = i0; i <= i1; i++) {
      for (const [o, u] of [[off0, 0], [off1, 1]]) {
        pos.push(p.pts[i][0] + L[i][0] * o, p.y[i] + dy, p.pts[i][1] + L[i][1] * o);
        nor.push(0, 1, 0);
        uv.push(u, 0.5);
      }
    }
    const flip = (off1 - off0) * 1 < 0;
    for (let k = 0; k < i1 - i0; k++) {
      const a = k * 2;
      if (flip) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g.toNonIndexed();
  }

  /** Box from a to b (world points) with a cross-section w x h, centred `dy` above the line. */
  _beam(a, b, w, h) {
    const l = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const g = place(new THREE.BoxGeometry(w, h, l + 0.02), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, Math.atan2(b[0] - a[0], b[2] - a[2]));
    return g;
  }

  /** Boardwalk side boards, handrails and posts (where over water) and piles. */
  _deckDetail(p, i0, i1, L, len, hw, fascia, rails, piles) {
    const water = (i) => p.sd[i] < 0.6;
    const at = (i, o, dy) => [p.pts[i][0] + L[i][0] * o, p.y[i] + dy, p.pts[i][1] + L[i][1] * o];
    for (const side of [-1, 1]) {
      for (let i = i0; i < i1; i++) fascia.push(this._beam(at(i, side * (hw + 0.03), -0.16), at(i + 1, side * (hw + 0.03), -0.16), 0.06, 0.3));
      // handrail runs over open water
      let a = -1;
      for (let i = i0; i <= i1 + 1; i++) {
        const on = i <= i1 && water(i);
        if (on && a < 0) a = i;
        if ((!on || i === i1 + 1) && a >= 0) {
          const b = Math.min(i1, i - (on ? 0 : 1));
          if (b > a) {
            const o = side * (hw - 0.06);
            for (let k = a; k < b; k++) {
              rails.push(this._beam(at(k, o, 1.0), at(k + 1, o, 1.0), 0.1, 0.06));
              rails.push(this._beam(at(k, o, 0.55), at(k + 1, o, 0.55), 0.05, 0.05));
            }
            for (let k = a; k <= b; k += 2) {
              const q = at(k, o, 0.5);
              rails.push(place(new THREE.BoxGeometry(0.09, 1.0, 0.09), q[0], q[1], q[2]));
            }
            // railing colliders
            for (let k = a; k < b; k++) {
              const q0 = at(k, side * hw, 0), q1 = at(k + 1, side * hw, 0);
              const l = Math.hypot(q1[0] - q0[0], q1[2] - q0[2]);
              this.box([0.06, 0.6, l / 2 + 0.05], [(q0[0] + q1[0]) / 2, p.y[k] + 0.6, (q0[2] + q1[2]) / 2], Math.atan2(q1[0] - q0[0], q1[2] - q0[2]));
            }
            // future fishing: rail spots facing open water
            for (let k = a + 2; k < b - 1; k += 6) {
              const x = p.pts[k][0] + L[k][0] * side * hw, z = p.pts[k][1] + L[k][1] * side * hw;
              if (this.terrain.sdAt(x + L[k][0] * side * 2, z + L[k][1] * side * 2) < -2) {
                this.fishingSpots.push({ x, y: p.y[k], z, yaw: Math.atan2(L[k][0] * side, L[k][1] * side) });
              }
            }
          }
          a = -1;
        }
      }
    }
    for (let i = i0; i <= i1; i += 2) {
      if (p.sd[i] > 0.2) continue;
      for (const side of [-1, 1]) {
        const x = p.pts[i][0] + L[i][0] * side * (hw - 0.25), z = p.pts[i][1] + L[i][1] * side * (hw - 0.25);
        const bed = this.terrain.heightAt(x, z);
        const top = p.y[i] - 0.1;
        piles.push({ x, z, y: (top + bed) / 2, h: Math.max(0.3, top - bed) });
      }
    }
  }

  _lotusDeck(wood, deckMat) {
    const { x, z, r } = PARK.lotus;
    const y = PARK.bankY + 0.06;
    const N = 96;
    const radius = (a) => r * (0.9 + 0.1 * Math.pow(Math.abs(Math.cos(a * 4)), 0.6));
    const shape = new THREE.Shape();
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2, rr = radius(a);
      const px = Math.cos(a) * rr, pz = Math.sin(a) * rr;
      i ? shape.lineTo(px, pz) : shape.moveTo(px, pz);
    }
    const top = new THREE.ShapeGeometry(shape, 1);
    top.rotateX(-Math.PI / 2); // front face up
    const uv = top.attributes.uv;
    const pos = top.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / 1.6, pos.getZ(i) / 1.6);
    top.translate(x, y, z);
    top.computeVertexNormals();
    if (top.attributes.normal.getY(0) < 0) top.scale(1, 1, 1);
    for (let i = 0; i < top.attributes.normal.count; i++) top.attributes.normal.setXYZ(i, 0, 1, 0);
    this.add(top, deckMat, { reflect: true, name: 'LotusDeck' });
    // rim (fascia), railing except where the pier comes in (south)
    const rim = [], railParts = [];
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
      const r0 = radius(a0), r1 = radius(a1);
      const p0 = [x + Math.cos(a0) * r0, z + Math.sin(a0) * r0], p1 = [x + Math.cos(a1) * r1, z + Math.sin(a1) * r1];
      const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), rot = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
      rim.push(place(new THREE.BoxGeometry(0.1, 0.3, l + 0.02), (p0[0] + p1[0]) / 2, y - 0.15, (p0[1] + p1[1]) / 2, rot));
      const mid = (a0 + a1) / 2;
      const southGap = Math.abs(Math.atan2(Math.sin(mid + Math.PI / 2), Math.cos(mid + Math.PI / 2))) < 0.24;
      if (southGap) continue;
      railParts.push(place(new THREE.BoxGeometry(0.07, 0.07, l + 0.02), (p0[0] + p1[0]) / 2 - Math.cos(mid) * 0.05, y + 1.0, (p0[1] + p1[1]) / 2 - Math.sin(mid) * 0.05, rot));
      railParts.push(place(new THREE.BoxGeometry(0.04, 0.04, l + 0.02), (p0[0] + p1[0]) / 2 - Math.cos(mid) * 0.05, y + 0.55, (p0[1] + p1[1]) / 2 - Math.sin(mid) * 0.05, rot));
      if (i % 3 === 0) railParts.push(place(new THREE.BoxGeometry(0.08, 1.05, 0.08), p0[0] - Math.cos(a0) * 0.05, y + 0.52, p0[1] - Math.sin(a0) * 0.05));
      this.box([0.06, 0.6, l / 2 + 0.05], [(p0[0] + p1[0]) / 2, y + 0.6, (p0[1] + p1[1]) / 2], rot);
      if (i % 8 === 4) this.fishingSpots.push({ x: p0[0], y, z: p0[1], yaw: Math.atan2(Math.cos(mid), Math.sin(mid)) });
    }
    this.add(merged(rim), wood, { reflect: true, name: 'LotusRim' });
    this.add(merged(railParts), wood, { cast: true, reflect: true, name: 'LotusRail' });
    // floor collider (a polygon of boxes)
    for (let k = 0; k < 6; k++) this.box([r * 0.93, 0.15, r * 0.4], [x, y - 0.15, z], (k / 6) * Math.PI);
    // piles
    this.viewpoints.push({ x, y, z: z + 3.5, yaw: 0, label: '연꽃 데크' });
    this.viewpoints.push({ x: x + 3.5, y, z, yaw: Math.PI / 2 + 0.3, label: '연꽃 데크' });
    for (const a of [0.6, 2.2, 3.9, 5.4]) {
      this.benches.push({ x: x + Math.cos(a) * (r - 1.6), y, z: z + Math.sin(a) * (r - 1.6), yaw: Math.atan2(Math.cos(a), Math.sin(a)), kind: 'deck' });
    }
  }

  // ---------------------------------------------------------------- plaza and forecourt
  buildPlaza(shared) {
    const { x, z, r } = PARK.plaza;
    const disc = new THREE.CircleGeometry(r, 96);
    disc.rotateX(-Math.PI / 2);
    disc.translate(x, 0.012, z);
    const pm = this.lampPools(this.mat({ map: plazaTexture(this.quality === 'high' ? 1024 : 512), roughness: 0.72, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 }, 'plaza'), shared);
    this.add(disc, pm, { reflect: true, name: 'Plaza' });
    // granite border
    const ring = new THREE.RingGeometry(r, r + 0.6, 96, 1);
    ring.rotateX(-Math.PI / 2);
    ring.translate(x, 0.02, z);
    this.add(ring, this.mat({ color: 0x77726b, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 }, 'plazaRing'), { name: 'PlazaRing' });
    // forecourt (granite slabs) — keeps a hole in front of the porch (its floor belongs to the arcade)
    const F = PARK.forecourt, P = PARK.porch;
    const gm = this.lampPools(this.mat({ map: graniteTexture(), bumpMap: graniteTexture(), bumpScale: 1.5, roughness: 0.68, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, 'forecourt'), shared);
    const rects = [
      [F.x0, P.x0, F.z0, P.z1], [P.x1, F.x1, F.z0, P.z1], [F.x0, F.x1, P.z1, F.z1],
    ];
    const parts = rects.map(([x0, x1, z0, z1]) => {
      const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
      g.rotateX(-Math.PI / 2);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * ((x1 - x0) / 2.4), uv.getY(i) * ((z1 - z0) / 2.4));
      g.translate((x0 + x1) / 2, 0.006, (z0 + z1) / 2);
      return g;
    });
    this.add(merged(parts), gm, { name: 'Forecourt' });
    // benches around the plaza facing the fountain, lamps on the rim
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      if (Math.abs(Math.sin(a)) > 0.95) continue; // keep the entrance axis clear
      const bx = x + Math.cos(a) * (r - 2.2), bz = z + Math.sin(a) * (r - 2.2);
      this.benches.push({ x: bx, y: 0.012, z: bz, yaw: Math.atan2(x - bx, z - bz), kind: 'plaza' });
    }
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8; // off the north-south axis (the view to the lake)
      this.lamps.push({ x: x + Math.cos(a) * (r - 0.6), z: z + Math.sin(a) * (r - 0.6), y: 0.012 });
    }
    for (const lx of [-12, 12, -26, 26]) this.lamps.push({ x: lx, z: 22, y: 0.006 });
    for (const bx of [-18, 18]) this.benches.push({ x: bx, y: 0.006, z: 25, yaw: Math.PI, kind: 'forecourt' });
    this.viewpoints.push({ x: 0, y: -0.05, z: 69, yaw: 0, label: '호수 전망' });
  }

  // ---------------------------------------------------------------- benches, lamps
  placeAlongPaths() {
    const T = this.terrain;
    const loop = this.paths.find((p) => p.id === 'loop');
    const n = loop.pts.length;
    let lastBench = -99, lastLamp = -99, acc = 0;
    for (let i = 1; i < n - 1; i++) {
      acc += Math.hypot(loop.pts[i][0] - loop.pts[i - 1][0], loop.pts[i][1] - loop.pts[i - 1][1]);
      const [x, z] = loop.pts[i];
      const a = loop.pts[i - 1], b = loop.pts[i + 1];
      let tx = b[0] - a[0], tz = b[1] - a[1];
      const l = Math.hypot(tx, tz);
      tx /= l;
      tz /= l;
      // side towards the water
      const lx = -tz, lz = tx;
      const s = T.sdAt(x + lx * 3, z + lz * 3) < T.sdAt(x - lx * 3, z - lz * 3) ? 1 : -1;
      const wx = lx * s, wz = lz * s;
      const nearPlaza = Math.hypot(x - PARK.plaza.x, z - PARK.plaza.z) < 30;
      if (!loop.deck[i] && acc - lastBench > 42 && !nearPlaza) {
        const bx = x + wx * 2.9, bz = z + wz * 2.9;
        if (T.sdAt(bx, bz) > 1.6) {
          this.benches.push({ x: bx, y: T.heightAt(bx, bz), z: bz, yaw: Math.atan2(wx, wz), kind: 'loop' });
          lastBench = acc;
        }
      }
      if (acc - lastLamp > 27) {
        const off = loop.deck[i] ? 1.65 : 2.4;
        const px = x - wx * off, pz = z - wz * off;
        this.lamps.push({ x: px, z: pz, y: loop.deck[i] ? loop.y[i] : T.heightAt(px, pz) });
        lastLamp = acc;
      }
    }
    for (const p of this.paths) {
      if (p.id === 'loop' || p.kind === 'deck') continue;
      let acc2 = 0, last = -20;
      const every = p.kind === 'trail' ? 45 : 30;
      for (let i = 1; i < p.pts.length; i++) {
        acc2 += Math.hypot(p.pts[i][0] - p.pts[i - 1][0], p.pts[i][1] - p.pts[i - 1][1]);
        if (acc2 - last < every) continue;
        last = acc2;
        const a = p.pts[i - 1], b = p.pts[i];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const ox = -(b[1] - a[1]) / l, oz = (b[0] - a[0]) / l;
        const px = b[0] + ox * (p.width / 2 + 0.7), pz = b[1] + oz * (p.width / 2 + 0.7);
        this.lamps.push({ x: px, z: pz, y: T.heightAt(px, pz), small: p.kind === 'trail' });
        if (p.id === 'west-walk' && i % 3 === 0) {
          const bx = b[0] - ox * (p.width / 2 + 1.0), bz = b[1] - oz * (p.width / 2 + 1.0);
          this.benches.push({ x: bx, y: T.heightAt(bx, bz), z: bz, yaw: Math.atan2(ox, oz), kind: 'walk' });
        }
      }
    }
    // east lakeside deck: benches + viewpoint
    const ed = this.paths.find((p) => p.id === 'east-deck');
    if (ed) {
      const e = ed.pts[ed.pts.length - 1], s0 = ed.pts[0];
      const dx = e[0] - s0[0], dz = e[1] - s0[1], l = Math.hypot(dx, dz);
      this.viewpoints.push({ x: e[0] - (dx / l) * 1.2, y: ed.y[ed.y.length - 1], z: e[1] - (dz / l) * 1.2, yaw: Math.atan2(dx, dz), label: '동쪽 수변 데크' });
    }
    const nw = this.paths[0];
    let best = -1, bd = 0;
    for (let i = 0; i < nw.pts.length; i++) if (nw.deck[i] && nw.sd[i] < bd) { bd = nw.sd[i]; best = i; }
    if (best >= 0) {
      const p = nw.pts[best];
      this.viewpoints.push({ x: p[0], y: nw.y[best], z: p[1], yaw: Math.atan2(-22 - p[0], 190 - p[1]), label: '서북쪽 수변길' });
    }
  }

  buildBenches() {
    // seat slats + backrest (wood), two cast-iron frames (metal)
    const woodParts = [], metalParts = [];
    for (let k = 0; k < 4; k++) woodParts.push(place(new THREE.BoxGeometry(1.8, 0.035, 0.09), 0, 0.45, -0.16 + k * 0.1));
    for (let k = 0; k < 3; k++) woodParts.push(place(new THREE.BoxGeometry(1.8, 0.09, 0.03), 0, 0.6 + k * 0.12, -0.25 - k * 0.02));
    for (const sx of [-0.78, 0.78]) {
      metalParts.push(place(new THREE.BoxGeometry(0.05, 0.45, 0.06), sx, 0.225, 0.15));
      metalParts.push(place(new THREE.BoxGeometry(0.05, 0.85, 0.06), sx, 0.42, -0.24));
      metalParts.push(place(new THREE.BoxGeometry(0.05, 0.05, 0.5), sx, 0.42, -0.04));
      metalParts.push(place(new THREE.BoxGeometry(0.05, 0.04, 0.45), sx, 0.66, 0.0));
    }
    const wg = merged(woodParts), mg = merged(metalParts);
    this.disposables.push(wg, mg);
    const n = this.benches.length;
    const wm = new THREE.InstancedMesh(wg, this.mat({ color: 0x8a6446, roughness: 0.7 }, 'benchWood'), n);
    const mm = new THREE.InstancedMesh(mg, this.mat({ color: 0x2b2d30, roughness: 0.45, metalness: 0.6 }, 'benchMetal'), n);
    this.benches.forEach((b, i) => {
      _q.setFromAxisAngle(UP, b.yaw);
      _m.compose(_v.set(b.x, b.y, b.z), _q, _s.set(1, 1, 1));
      wm.setMatrixAt(i, _m);
      mm.setMatrixAt(i, _m);
      // seat point (where a sitting player's hips go) and the collider
      const fx = Math.sin(b.yaw), fz = Math.cos(b.yaw);
      b.seat = { x: b.x - fx * 0.02, y: b.y + 0.45, z: b.z - fz * 0.02 };
      b.stand = { x: b.x + fx * 0.75, z: b.z + fz * 0.75 };
      this.box([0.92, 0.42, 0.3], [b.x - fx * 0.05, b.y + 0.42, b.z - fz * 0.05], b.yaw);
    });
    for (const m of [wm, mm]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      this.group.add(m);
    }
    wm.name = 'Benches';
  }

  buildLamps() {
    const n = this.lamps.length;
    const pole = merged([
      place(new THREE.CylinderGeometry(0.05, 0.07, 3.6, 8), 0, 1.8, 0),
      place(new THREE.CylinderGeometry(0.12, 0.14, 0.3, 8), 0, 0.15, 0),
      place(new THREE.CylinderGeometry(0.16, 0.08, 0.08, 8), 0, 3.95, 0),
      place(new THREE.ConeGeometry(0.24, 0.22, 8), 0, 4.13, 0),
    ]);
    const glass = merged([place(new THREE.CylinderGeometry(0.15, 0.11, 0.36, 8), 0, 3.75, 0)]);
    this.disposables.push(pole, glass);
    const pm = new THREE.InstancedMesh(pole, this.mat({ color: 0x1f2326, roughness: 0.5, metalness: 0.55 }, 'lampPole'), n);
    this.lampGlass = this.mat({ color: 0xfff2dc, emissive: 0xffc27a, emissiveIntensity: 0, roughness: 0.3 }, 'lampGlass');
    const gm = new THREE.InstancedMesh(glass, this.lampGlass, n);
    this.lamps.forEach((L, i) => {
      const s = L.small ? 0.62 : 1;
      _m.compose(_v.set(L.x, L.y, L.z), _q.identity(), _s.setScalar(s));
      pm.setMatrixAt(i, _m);
      gm.setMatrixAt(i, _m);
      L.top = L.y + 3.75 * s;
      this.box([0.1, 1.8 * s, 0.1], [L.x, L.y + 1.8 * s, L.z]);
    });
    pm.castShadow = true;
    for (const m of [pm, gm]) {
      m.computeBoundingSphere();
      m.layers.enable(2);
      this.group.add(m);
    }
    pm.name = 'Lamps';
  }

  // ---------------------------------------------------------------- buildings, roads, scenery
  buildArcadeExterior() {
    const B = PARK.building, P = PARK.porch, H = B.height;
    const tileMat = this.mat({ map: exteriorTileTexture(), roughness: 0.55 }, 'arcadeWall');
    const walls = [];
    const wall = (x0, z0, x1, z1, y0, y1) => {
      const l = Math.hypot(x1 - x0, z1 - z0);
      const g = new THREE.PlaneGeometry(l, y1 - y0);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * l) / 3, (uv.getY(i) * (y1 - y0)) / 3);
      g.rotateY(Math.atan2(z1 - z0, -(x1 - x0)) + Math.PI);
      g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      walls.push(g);
    };
    // front facade with the porch opening, other three sides
    wall(B.x0, B.z1, P.x0, B.z1, 0, H);
    wall(P.x1, B.z1, B.x1, B.z1, 0, H);
    wall(P.x0, B.z1, P.x1, B.z1, P.height, H);
    wall(B.x1, B.z1, B.x1, B.z0, 0, H);
    wall(B.x0, B.z0, B.x0, B.z1, 0, H);
    wall(B.x1, B.z0, B.x0, B.z0, 0, H);
    // porch: solid sides and roof (only the front is glass: the doors)
    wall(P.x1, P.z1, P.x1, P.z0, 0, P.height);
    wall(P.x0, P.z0, P.x0, P.z1, 0, P.height);
    const top = new THREE.PlaneGeometry(B.x1 - B.x0, B.z1 - B.z0);
    top.rotateX(-Math.PI / 2);
    top.translate((B.x0 + B.x1) / 2, H, (B.z0 + B.z1) / 2);
    walls.push(top);
    this.add(merged(walls), tileMat, { cast: true, reflect: true, name: 'ArcadeShell' });
    // porch frame + header above the doors
    const frame = this.mat({ color: 0x2a2c30, roughness: 0.35, metalness: 0.7 }, 'porchFrame');
    const fparts = [
      place(new THREE.BoxGeometry(P.x1 - P.x0 + 0.3, 0.32, P.z1 - P.z0 + 0.4), 0, P.height + 0.16, (P.z0 + P.z1) / 2 + 0.1),
      // posts fill the porch front either side of the doorway (|x| 1.3 .. 1.75)
      place(new THREE.BoxGeometry(P.x1 - PARK.door.x1, P.height, 0.14), (P.x0 + PARK.door.x0) / 2, P.height / 2, P.z1 + 0.07),
      place(new THREE.BoxGeometry(P.x1 - PARK.door.x1, P.height, 0.14), (P.x1 + PARK.door.x1) / 2, P.height / 2, P.z1 + 0.07),
      place(new THREE.BoxGeometry(P.x1 - P.x0, P.height - PARK.door.height, 0.14), 0, (P.height + PARK.door.height) / 2, P.z1 + 0.07),
    ];
    this.add(merged(fparts), frame, { cast: true, name: 'PorchFrame' });
    // second-floor window band
    const glassBand = this.mat({ color: 0x1c2430, roughness: 0.12, metalness: 0.4, envMapIntensity: 1.2 }, 'bandGlass');
    const band = [place(new THREE.BoxGeometry(B.x1 - B.x0 - 1.2, 1.6, 0.06), (B.x0 + B.x1) / 2, 5.9, B.z1 + 0.04)];
    this.add(merged(band), glassBand, { reflect: true, name: 'WindowBand' });
    // the neon sign over the entrance
    const tex = neonTexture('REAL CLAW ARCADE', { color: '#ff4fa0', font: '900 250px sans-serif', width: 2048, height: 384 });
    this.disposables.push(tex);
    this.neonMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, color: new THREE.Color(1, 1, 1).multiplyScalar(1.6) });
    this.disposables.push(this.neonMat);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 1.8), this.neonMat);
    sign.position.set((P.x0 + P.x1) / 2, 4.15, B.z1 + 0.12);
    sign.layers.enable(2);
    sign.name = 'ArcadeNeon';
    this.group.add(sign);
    this.disposables.push(sign.geometry);
    const plate = this.mat({ color: 0x15131a, roughness: 0.4 }, 'signPlate');
    this.add(place(new THREE.BoxGeometry(10.2, 2.1, 0.12), (P.x0 + P.x1) / 2, 4.15, B.z1 + 0.05), plate, { name: 'SignPlate' });
    // the doorway as a picture (Entrance.snapshot), shown instead of the real indoor view from afar
    this.porchCard = new THREE.Mesh(new THREE.PlaneGeometry(PARK.door.x1 - PARK.door.x0, PARK.door.height), new THREE.MeshBasicMaterial({ color: 0x5a4a64 }));
    this.porchCard.position.set(0, PARK.door.height / 2, PARK.door.z - 0.03);
    this.porchCard.name = 'PorchCard';
    this.group.add(this.porchCard);
    this.disposables.push(this.porchCard.geometry, this.porchCard.material);
    // colliders: facade either side of the porch, porch sides, the rest of the shell
    this.box([(P.x0 - B.x0) / 2, H / 2, 0.15], [(B.x0 + P.x0) / 2, H / 2, B.z1 + 0.15]);
    this.box([(B.x1 - P.x1) / 2, H / 2, 0.15], [(B.x1 + P.x1) / 2, H / 2, B.z1 + 0.15]);
    for (const sx of [P.x0, P.x1]) this.box([0.12, P.height / 2, (P.z1 - P.z0) / 2], [sx + (sx < 0 ? -0.12 : 0.12), P.height / 2, (P.z0 + P.z1) / 2]);
    this.box([0.2, H / 2, (B.z1 - B.z0) / 2], [B.x1 + 0.2, H / 2, 0]);
    this.box([0.2, H / 2, (B.z1 - B.z0) / 2], [B.x0 - 0.2, H / 2, 0]);
    this.box([(B.x1 - B.x0) / 2, H / 2, 0.2], [(B.x0 + B.x1) / 2, H / 2, B.z0 - 0.2]);
  }

  buildTown() {
    const T = this.terrain;
    const R = rng(91);
    // neighbouring shops along the arcade's street front
    const shops = [
      { x0: -64, x1: -24, h: 11, signs: [{ text: '편의점', bg: '#1e5aa8', fg: '#ffffff' }, { text: '분식', bg: '#d8452f', fg: '#fff6d8' }, { text: '약국', bg: '#2f8a4c', fg: '#ffffff' }] },
      { x0: 16.5, x1: 62, h: 12.5, signs: [{ text: '카페', bg: '#4b3428', fg: '#f3e2c4' }, { text: '베이커리', bg: '#f0e6d2', fg: '#7a4a2a' }, { text: '부동산', bg: '#20325a', fg: '#ffd84a' }] },
    ];
    this.windowMats = [];
    shops.forEach((s, i) => {
      const { map, emissive } = shopFacadeTexture(s.signs, 40 + i);
      const front = this.mat({ map, emissiveMap: emissive, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.6 }, 'shopFront' + i);
      this.windowMats.push(front);
      const side = this.mat({ color: 0xb4ad9f, roughness: 0.85 }, 'shopSide');
      const g = new THREE.PlaneGeometry(s.x1 - s.x0, s.h);
      g.translate((s.x0 + s.x1) / 2, s.h / 2, 10.4);
      this.add(g, front, { reflect: true, cast: false, name: 'ShopFront' });
      const box = new THREE.BoxGeometry(s.x1 - s.x0, s.h, 22);
      box.translate((s.x0 + s.x1) / 2, s.h / 2, 10.4 - 11.02);
      this.add(box, side, { cast: true, reflect: true, name: 'ShopBlock' });
      this.box([(s.x1 - s.x0) / 2, s.h / 2, 11], [(s.x0 + s.x1) / 2, s.h / 2, 10.4 - 11]);
    });
    // roads with sidewalks and curbs
    const asphalt = this.mat({ map: roadTexture(), roughness: 0.88, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, 'road');
    const walk = this.mat({ map: paverTexture(), color: 0xc9b2a4, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, 'sidewalk');
    const roadParts = [], walkParts = [];
    for (const r of PARK.roads) {
      const alongZ = r.z1 - r.z0 > r.x1 - r.x0;
      const len = alongZ ? r.z1 - r.z0 : r.x1 - r.x0, wid = alongZ ? r.x1 - r.x0 : r.z1 - r.z0;
      const g = new THREE.PlaneGeometry(wid, len);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i), (uv.getY(i) * len) / 6);
      g.rotateX(-Math.PI / 2);
      if (!alongZ) g.rotateY(Math.PI / 2);
      g.translate((r.x0 + r.x1) / 2, 0.03, (r.z0 + r.z1) / 2);
      roadParts.push(g);
      for (const side of [-1, 1]) {
        const sw = new THREE.BoxGeometry(alongZ ? 3.5 : len, 0.18, alongZ ? len : 3.5);
        const uv2 = sw.attributes.uv;
        for (let i = 0; i < uv2.count; i++) uv2.setXY(i, uv2.getX(i) * (alongZ ? 1.75 : len / 2), uv2.getY(i) * (alongZ ? len / 2 : 1.75));
        if (alongZ) sw.translate(side < 0 ? r.x0 - 1.75 : r.x1 + 1.75, 0.0, (r.z0 + r.z1) / 2);
        else sw.translate((r.x0 + r.x1) / 2, 0.0, side < 0 ? r.z0 - 1.75 : r.z1 + 1.75);
        walkParts.push(sw);
      }
    }
    this.add(merged(roadParts), asphalt, { reflect: true, name: 'Roads' });
    this.add(merged(walkParts), walk, { name: 'Sidewalks' });
    // crosswalk at the north exit
    const cw = [];
    for (let k = 0; k < 7; k++) cw.push(place(new THREE.PlaneGeometry(0.5, 4).rotateX(-Math.PI / 2), 2.6 + k * 1.0 - 0.5, 0.045, 419));
    this.add(merged(cw), this.mat({ color: 0xe8e6e0, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }, 'crosswalk'), { name: 'Crosswalk' });
    // street lamps along the park side of the roads
    for (let z = 0; z < 460; z += 32) this.lamps.push({ x: 147, z, y: 0.1, road: true });
    for (let x = -80; x < 230; x += 32) this.lamps.push({ x, z: 410, y: 0.1, road: true });

    // apartment blocks (west of the west road, north of the north road)
    const blocks = [];
    for (let z = 30; z < 400; z += 54) blocks.push({ x: 196 + (R() - 0.5) * 8, z: z + R() * 10, w: 18, d: 13, f: 15 + ((R() * 9) | 0), rot: Math.PI / 2 });
    for (let x = -60; x < 220; x += 50) blocks.push({ x: x + R() * 10, z: 452 + R() * 6, w: 18, d: 13, f: 14 + ((R() * 10) | 0), rot: 0 });
    for (let k = 0; k < 3; k++) {
      const { map, emissive } = apartmentTextures(60 + k);
      const am = this.mat({ map, emissiveMap: emissive, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.7 }, 'apartment' + k);
      this.windowMats.push(am);
      const parts = [];
      blocks.forEach((b, i) => {
        if (i % 3 !== k) return;
        const H = b.f * 3;
        const g = new THREE.BoxGeometry(b.w, H, b.d);
        const uv = g.attributes.uv, nr = g.attributes.normal;
        for (let j = 0; j < uv.count; j++) {
          const side = Math.abs(nr.getX(j)) > 0.5 ? b.d : b.w;
          const top = Math.abs(nr.getY(j)) > 0.5;
          uv.setXY(j, top ? 0.02 : (uv.getX(j) * side) / 18, top ? 0.02 : (uv.getY(j) * b.f) / 16);
        }
        g.rotateY(b.rot);
        g.translate(b.x, T.heightAt(b.x, b.z) + H / 2 - 0.5, b.z);
        parts.push(g);
        this.box(b.rot ? [b.d / 2, H / 2, b.w / 2] : [b.w / 2, H / 2, b.d / 2], [b.x, H / 2, b.z]);
      });
      if (parts.length) this.add(merged(parts), am, { reflect: true, receive: false, name: 'Apartments' + k });
    }
    for (const m of this.windowMats) {
      m.map.wrapS = m.map.wrapT = THREE.RepeatWrapping;
      m.emissiveMap.wrapS = m.emissiveMap.wrapT = THREE.RepeatWrapping;
    }

    // far ground beyond the terrain (the old hazy mountain ring is gone: it read as a striped wall)
    const cx = -20, cz = 220;
    const far = new THREE.RingGeometry(300, 900, 48, 1);
    far.rotateX(-Math.PI / 2);
    far.translate(cx, -0.6, cz);
    this.add(far, this.mat({ color: 0x3e4a32, roughness: 1 }, 'farGround'), { receive: false, name: 'FarGround' });
    this._roadEnds(asphalt, walk);
  }

  /**
   * Where the roads leave the park: each one ends in a T at a cross street just past the terrain edge
   * (on a level ground pad), with a row of low town blocks behind it, and a loose ring of low blocks
   * on the horizon. Cheap: three merged meshes, no shadows.
   */
  _roadEnds(asphalt, walk) {
    const R = rng(97);
    const roads = [], walks = [], pads = [], blocks = [];
    // gap: [side (-1 near the low coordinate / +1 high), from, to] — the sidewalk opens where the stem joins
    const road = (x0, x1, z0, z1, gap = null) => {
      const alongZ = z1 - z0 > x1 - x0;
      const len = alongZ ? z1 - z0 : x1 - x0, wid = alongZ ? x1 - x0 : z1 - z0;
      const g = new THREE.PlaneGeometry(wid, len);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i), (uv.getY(i) * len) / 6);
      g.rotateX(-Math.PI / 2);
      if (!alongZ) g.rotateY(Math.PI / 2);
      g.translate((x0 + x1) / 2, 0.03, (z0 + z1) / 2);
      roads.push(g);
      const a0 = alongZ ? z0 : x0, a1 = alongZ ? z1 : x1;
      for (const side of [-1, 1]) {
        const spans = gap && gap[0] === side ? [[a0, gap[1]], [gap[2], a1]] : [[a0, a1]];
        for (const [b0, b1] of spans) {
          if (b1 - b0 < 0.5) continue;
          const sw = new THREE.BoxGeometry(alongZ ? 3.5 : b1 - b0, 0.18, alongZ ? b1 - b0 : 3.5);
          if (alongZ) sw.translate(side < 0 ? x0 - 1.75 : x1 + 1.75, 0, (b0 + b1) / 2);
          else sw.translate((b0 + b1) / 2, 0, side < 0 ? z0 - 1.75 : z1 + 1.75);
          walks.push(sw);
        }
      }
    };
    const pad = (x0, x1, z0, z1) => {
      const g = new THREE.BoxGeometry(x1 - x0, 1, z1 - z0);
      g.translate((x0 + x1) / 2, -0.52, (z0 + z1) / 2);
      pads.push(g);
    };
    const row = (x0, x1, z0, z1, n) => {
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const alongX = x1 - x0 > z1 - z0;
        const w = 12 + R() * 14, d = 10 + R() * 8, h = 8 + R() * 18;
        const x = alongX ? x0 + (x1 - x0) * t : (x0 + x1) / 2 + (R() - 0.5) * 8;
        const z = alongX ? (z0 + z1) / 2 + (R() - 0.5) * 8 : z0 + (z1 - z0) * t;
        blocks.push({ x, z, w, d, h, rot: alongX ? 0 : Math.PI / 2 });
      }
    };
    // west road, north end / south end: east-west cross streets
    road(70, 300, 470, 484, [-1, 146.5, 167.5]); pad(60, 330, 468, 570); row(70, 300, 498, 530, 9);
    road(70, 300, -54, -40, [1, 146.5, 167.5]); pad(60, 330, -160, -38); row(70, 300, -96, -68, 9);
    // north road, east end / west end: north-south cross streets
    road(240, 254, 330, 468, [-1, 408.5, 429.5]); pad(238, 330, 330, 468); row(268, 300, 340, 462, 5);
    road(-294, -280, 330, 520, [1, 408.5, 429.5]); pad(-400, -282, 330, 520); row(-350, -316, 345, 505, 6);
    // a loose ring of low blocks on the horizon (the town around the park)
    for (let k = 0; k < 44; k++) {
      const a = (k / 44) * Math.PI * 2 + R() * 0.08;
      const r = 470 + R() * 70;
      blocks.push({ x: -20 + Math.cos(a) * r, z: 220 + Math.sin(a) * r, w: 14 + R() * 18, d: 12 + R() * 10, h: 10 + R() * 22, rot: -a });
    }
    this.add(merged(roads), asphalt, { receive: false, name: 'EndRoads' });
    this.add(merged(walks), walk, { receive: false, name: 'EndSidewalks' });
    this.add(merged(pads), this.mat({ color: 0x5b5d58, roughness: 0.95 }, 'endPad'), { receive: false, name: 'EndPads' });
    const { map, emissive } = apartmentTextures(64);
    const bm = this.mat({ map, emissiveMap: emissive, emissive: 0xffffff, emissiveIntensity: 0, color: 0xd2d0cc, roughness: 0.8 }, 'townBlocks');
    map.wrapS = map.wrapT = emissive.wrapS = emissive.wrapT = THREE.RepeatWrapping;
    this.windowMats.push(bm);
    const parts = blocks.map((b) => {
      const g = new THREE.BoxGeometry(b.w, b.h, b.d);
      const uv = g.attributes.uv, nr = g.attributes.normal;
      for (let j = 0; j < uv.count; j++) {
        const top = Math.abs(nr.getY(j)) > 0.5;
        const side = Math.abs(nr.getX(j)) > 0.5 ? b.d : b.w;
        uv.setXY(j, top ? 0.02 : (uv.getX(j) * side) / 18, top ? 0.02 : (uv.getY(j) * b.h) / 48);
      }
      g.rotateY(b.rot);
      g.translate(b.x, b.h / 2 - 1, b.z);
      return g;
    });
    this.add(merged(parts), bm, { reflect: true, receive: false, name: 'TownBlocks' });
  }

  buildPavilion() {
    const { x, z } = PARK.pavilion;
    const T = this.terrain;
    const y = T.heightAt(x, z);
    const wood = this.mat({ color: 0x6b3324, roughness: 0.6 }, 'pavilionWood');
    const floorMat = this.mat({ map: deckTexture(), color: 0xc8a882, roughness: 0.7 }, 'pavilionFloor');
    const roofMat = this.mat({ color: 0x3c3d40, roughness: 0.65 }, 'pavilionRoof');
    const greenMat = this.mat({ color: 0x2f6a58, roughness: 0.55 }, 'dancheong');
    const stone = this.mat({ map: rockDetail(), color: 0xb0aca4, roughness: 0.85 }, 'stoneBase');
    const R = 4.2;
    const base = new THREE.CylinderGeometry(R + 0.6, R + 0.8, 0.5, 6);
    base.translate(x, y - 0.18, z);
    this.add(base, stone, { cast: true, reflect: true, name: 'PavilionBase' });
    const floor = new THREE.CylinderGeometry(R + 0.3, R + 0.3, 0.06, 6);
    floor.translate(x, y + 0.08, z);
    this.add(floor, floorMat, { name: 'PavilionFloor' });
    const cols = [], beams = [];
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      cols.push(place(new THREE.CylinderGeometry(0.13, 0.15, 3.0, 10), x + Math.cos(a) * R, y + 1.6, z + Math.sin(a) * R));
      const a1 = ((k + 1) / 6) * Math.PI * 2;
      const mx = x + (Math.cos(a) + Math.cos(a1)) * R * 0.5, mz = z + (Math.sin(a) + Math.sin(a1)) * R * 0.5;
      beams.push(place(new THREE.BoxGeometry(0.2, 0.3, R), mx, y + 3.0, mz, -(a + a1) / 2));
      this.box([0.15, 1.5, 0.15], [x + Math.cos(a) * R, y + 1.6, z + Math.sin(a) * R]);
    }
    this.add(merged(cols), wood, { cast: true, reflect: true, name: 'PavilionCols' });
    this.add(merged(beams), greenMat, { cast: true, name: 'PavilionBeams' });
    // roof: a hexagonal hip with eaves that turn up at the corners
    const pos = [], idx = [];
    const top = [x, y + 5.0, z];
    pos.push(...top);
    for (let k = 0; k <= 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const corner = Math.abs(Math.cos(a * 3));
      const rr = R + 1.6 + corner * 0.35;
      pos.push(x + Math.cos(a) * rr, y + 3.15 + corner * 0.45, z + Math.sin(a) * rr);
      if (k < 12) idx.push(0, k + 2, k + 1);
    }
    const roof = new THREE.BufferGeometry();
    roof.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    roof.setIndex(idx);
    roof.computeVertexNormals();
    roof.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
    const roofM = this.add(roof, roofMat, { cast: true, reflect: true, name: 'PavilionRoof' });
    roofM.material.side = THREE.DoubleSide;
    // benches inside facing the lake (west)
    for (const off of [-1.2, 1.2]) this.benches.push({ x: x + 1.6, y: y + 0.11, z: z + off, yaw: Math.PI / 2, kind: 'pavilion' });
    this.viewpoints.push({ x: x + 3.2, y: y + 0.1, z, yaw: Math.PI / 2, label: '언덕 정자 전망대' });
    // a ramp onto the stone base (the walking controller climbs slopes, not steps)
    this.box([R + 0.4, 0.1, R + 0.4], [x, y - 0.03, z]);
  }

  buildRocks() {
    const T = this.terrain;
    const R = rng(55);
    const parts = [];
    for (let v = 0; v < 3; v++) {
      const g = new THREE.IcosahedronGeometry(1, 2);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        _v.fromBufferAttribute(p, i);
        const k = 0.75 + 0.4 * fbm(_v.x * 1.6 + v * 7, _v.z * 1.6 + _v.y * 2.3, 3);
        _v.multiplyScalar(k);
        _v.y *= 0.62;
        p.setXYZ(i, _v.x, _v.y, _v.z);
      }
      g.computeVertexNormals();
      parts.push(g);
    }
    const spots = [];
    // lakeside boulders on the bank, a few on the hill and in the lawns
    for (let i = 0; i < this.shore.poly.length; i += 9) {
      if (R() < 0.45) continue;
      const [sx, sz] = this.shore.poly[i];
      const [nx, nz] = this.shore.normals[i];
      const o = 0.4 + R() * 1.6;
      const x = sx + nx * o, z = sz + nz * o;
      if (this._nearPath(x, z, 2.6)) continue;
      spots.push({ x, z, s: 0.35 + R() * 0.55, v: (R() * 3) | 0 });
    }
    for (let k = 0; k < 220; k++) {
      const x = -80 - R() * 170, z = 70 + R() * 340;
      if (this._nearPath(x, z, 3)) continue;
      spots.push({ x, z, s: 0.3 + R() * 1.1, v: (R() * 3) | 0 });
    }
    const mat = this.mat({ map: rockDetail(), color: 0xc9c4bb, roughness: 0.88 }, 'rocks');
    for (let v = 0; v < 3; v++) {
      const list = spots.filter((s) => s.v === v);
      const im = new THREE.InstancedMesh(parts[v], mat, list.length);
      list.forEach((s, i) => {
        _q.setFromEuler(new THREE.Euler(R() * 0.4, R() * 6.28, R() * 0.4));
        _m.compose(_v.set(s.x, T.heightAt(s.x, s.z) - s.s * 0.15, s.z), _q, _s.set(s.s * (0.9 + R() * 0.5), s.s, s.s * (0.9 + R() * 0.5)));
        im.setMatrixAt(i, _m);
        if (s.s > 0.6) this.box([s.s * 0.8, s.s * 0.5, s.s * 0.8], [s.x, T.heightAt(s.x, s.z) + s.s * 0.2, s.z]);
      });
      im.castShadow = true;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      im.layers.enable(2);
      im.name = 'Rocks' + v;
      this.group.add(im);
      this.disposables.push(parts[v]);
    }
  }

  /** Lotus pads (and a few flowers) on the water around the lotus deck and in the south-east bay. */
  buildLotus() {
    const R = rng(66);
    const pad = new THREE.CircleGeometry(0.5, 14, 0.25, Math.PI * 2 - 0.5);
    pad.rotateX(-Math.PI / 2);
    this.disposables.push(pad);
    const spots = [];
    const T = this.terrain;
    const centers = [[PARK.lotus.x, PARK.lotus.z, 15, 160], [-38, 102, 14, 120], [36, 100, 10, 70]];
    for (const [cx, cz, rad, n] of centers) {
      for (let k = 0; k < n; k++) {
        const a = R() * Math.PI * 2, r = Math.sqrt(R()) * rad;
        const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        if (T.sdAt(x, z) > -1.2) continue;
        if (Math.hypot(x - PARK.lotus.x, z - PARK.lotus.z) < PARK.lotus.r + 0.8) continue;
        if (this._nearPath(x, z, 2.4)) continue;
        spots.push({ x, z, s: 0.6 + R() * 0.9, r: R() * 6.28 });
      }
    }
    const im = new THREE.InstancedMesh(pad, this.mat({ color: 0x3f6a2c, roughness: 0.5, side: THREE.DoubleSide }, 'lotusPad'), spots.length);
    const c = new THREE.Color();
    spots.forEach((s, i) => {
      _q.setFromAxisAngle(UP, s.r);
      _m.compose(_v.set(s.x, PARK.waterY + 0.015, s.z), _q, _s.set(s.s, 1, s.s));
      im.setMatrixAt(i, _m);
      im.setColorAt(i, c.setHSL(0.25 + R() * 0.06, 0.45, 0.22 + R() * 0.1));
    });
    im.receiveShadow = true;
    im.computeBoundingSphere();
    im.name = 'LotusPads';
    this.group.add(im);
    // flowers: a few pink cups standing above the pads
    const petal = merged([0, 1, 2, 3, 4, 5].map((k) => place(new THREE.SphereGeometry(0.12, 6, 4, 0, Math.PI), 0, 0.32, 0, (k / 6) * Math.PI * 2, 0.6, 1.2, 0.35)));
    this.disposables.push(petal);
    const fl = spots.filter((_, i) => i % 9 === 0);
    const fm = new THREE.InstancedMesh(petal, this.mat({ color: 0xf2a6c4, roughness: 0.5, emissive: 0x220611 }, 'lotusFlower'), fl.length);
    fl.forEach((s, i) => {
      _m.compose(_v.set(s.x + 0.1, PARK.waterY, s.z), _q.identity(), _s.setScalar(1));
      fm.setMatrixAt(i, _m);
    });
    fm.computeBoundingSphere();
    this.group.add(fm);
  }

  buildSigns() {
    const T = this.terrain;
    const post = this.mat({ color: 0x3a2c22, roughness: 0.7 }, 'signPost');
    const make = (title, sub, x, z, rotY, w = 3.2) => {
      const face = this.mat({ map: signTexture(title, sub), roughness: 0.6 }, 'signFace');
      const y = T.heightAt(x, z);
      const board = new THREE.PlaneGeometry(w, w * 0.375);
      board.rotateY(rotY);
      board.translate(x, y + 1.6, z);
      this.add(board, face, { name: 'Sign' });
      this.add(merged([place(new THREE.BoxGeometry(0.12, 2.3, 0.12), x - Math.cos(rotY) * w * 0.45, y + 1.15, z + Math.sin(rotY) * w * 0.45), place(new THREE.BoxGeometry(0.12, 2.3, 0.12), x + Math.cos(rotY) * w * 0.45, y + 1.15, z - Math.sin(rotY) * w * 0.45), place(new THREE.BoxGeometry(w + 0.2, w * 0.375 + 0.2, 0.08), x - Math.sin(rotY) * 0.05, y + 1.6, z - Math.cos(rotY) * 0.05, rotY)]), post, { cast: true, name: 'SignPosts' });
      this.box([w / 2, 1.2, 0.1], [x, y + 1.2, z], rotY);
    };
    make('호수공원', 'LAKESIDE PARK · 산책로 680m', 9, 30.5, Math.PI);
    make('호수 둘레길', '← 동쪽 숲길 · 서쪽 잔디광장 →', -6, 72.5, Math.PI, 2.6);
    make('언덕 정자', '전망대 · 숲길 1.1km', -73, 136, Math.PI / 2 + 0.5, 2.4);
  }

  /** Flower beds and shrub positions (returned to the vegetation system). */
  bedSpots() {
    const T = this.terrain;
    const R = rng(71);
    const flowers = [], shrubs = [];
    // around the plaza rim and the forecourt planters
    for (let k = 0; k < 120; k++) {
      const a = R() * Math.PI * 2, r = PARK.plaza.r + 1.4 + R() * 2.6;
      const x = PARK.plaza.x + Math.cos(a) * r, z = PARK.plaza.z + Math.sin(a) * r;
      if (this._nearPath(x, z, 2.2) || z < 30.5 && Math.abs(x) < 6) continue;
      if (R() < 0.55) shrubs.push({ kind: R() < 0.65 ? 'azalea' : 'boxwood', x, z, s: 0.8 + R() * 0.6 });
      else flowers.push({ x, y: T.heightAt(x, z), z, s: 0.8 + R() * 0.5, rot: R() * 6.28 });
    }
    // beds on the west lawn
    for (const [cx, cz, n] of [[52, 130, 60], [70, 215, 50], [40, 72, 40], [112, 140, 40]]) {
      for (let k = 0; k < n; k++) {
        const x = cx + (R() - 0.5) * 14, z = cz + (R() - 0.5) * 7;
        if (this._nearPath(x, z, 2.2) || T.sdAt(x, z) < 3) continue;
        flowers.push({ x, y: T.heightAt(x, z), z, s: 0.8 + R() * 0.5, rot: R() * 6.28 });
      }
    }
    // azalea / boxwood hedges along the walkway edges
    for (const p of this.paths) {
      if (p.kind === 'deck' || p.kind === 'trail') continue;
      for (let i = 2; i < p.pts.length - 2; i += 3) {
        if (p.deck[i] || R() < 0.55) continue;
        const a = p.pts[i - 1], b = p.pts[i + 1];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const ox = -(b[1] - a[1]) / l, oz = (b[0] - a[0]) / l;
        const side = R() < 0.5 ? -1 : 1;
        const x = p.pts[i][0] + ox * side * (p.width / 2 + 1.1), z = p.pts[i][1] + oz * side * (p.width / 2 + 1.1);
        if (T.sdAt(x, z) < 2.2 || this._nearPath(x, z, 1.4, p)) continue;
        shrubs.push({ kind: R() < 0.6 ? 'azalea' : 'boxwood', x, z, s: 0.8 + R() * 0.5 });
      }
    }
    return { flowers, shrubs };
  }

  /** True if (x, z) is within `d` of any walkway edge (optionally ignoring one path). */
  _nearPath(x, z, d, ignore = null) {
    if (!this._pathGrid) {
      // spatial hash of the walkway samples (8 m cells): placement asks this thousands of times
      this._pathGrid = new Map();
      for (const p of this.paths) {
        for (let i = 0; i < p.pts.length; i++) {
          const k = Math.floor(p.pts[i][0] / 8) * 65536 + Math.floor(p.pts[i][1] / 8);
          if (!this._pathGrid.has(k)) this._pathGrid.set(k, []);
          this._pathGrid.get(k).push(p, i);
        }
      }
    }
    const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
    const reach = Math.ceil((d + 4) / 8);
    for (let a = -reach; a <= reach; a++) {
      for (let b = -reach; b <= reach; b++) {
        const list = this._pathGrid.get((cx + a) * 65536 + cz + b);
        if (!list) continue;
        for (let k = 0; k < list.length; k += 2) {
          const p = list[k];
          if (p === ignore) continue;
          const q = p.pts[list[k + 1]];
          const hw = p.width / 2 + d;
          const dx = q[0] - x, dz = q[1] - z;
          if (dx * dx + dz * dz < hw * hw) return true;
        }
      }
    }
    if (Math.hypot(x - PARK.plaza.x, z - PARK.plaza.z) < PARK.plaza.r + d * 0.5) return true;
    if (Math.hypot(x - PARK.lotus.x, z - PARK.lotus.z) < PARK.lotus.r + d) return true;
    if (Math.hypot(x - PARK.pavilion.x, z - PARK.pavilion.z) < 7 + d) return true;
    return false;
  }

  /** Distant ridges: a dark forest green seen through ~70 % haze (aerial perspective). */
  setHaze(fogColor, light) {
    if (!this.mountainMat) return;
    this.mountainMat.color.setRGB(0.05, 0.075, 0.06).multiplyScalar(light).lerp(fogColor, 0.68);
  }

  setNight(night, t) {
    if (this.lampGlass) this.lampGlass.emissiveIntensity = night * 3.2;
    for (const m of this.windowMats || []) m.emissiveIntensity = night * 1.1;
    if (this.neonMat) this.neonMat.color.setScalar(0.9 + night * 0.9 + Math.sin(t * 2.1) * 0.03);
  }

  dispose() {
    for (const d of this.disposables) d.dispose?.();
    for (const o of this.group.children) if (o.isInstancedMesh) o.dispose();
  }
}
