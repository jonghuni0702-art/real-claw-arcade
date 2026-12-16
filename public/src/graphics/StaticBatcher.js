import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Mat } from './Materials.js';

// colour-only materials merged across colours (vertex colours, same look)
const VC_MATERIAL = { paint: () => Mat.paintVC(), led: () => Mat.ledVC(), plastic: () => Mat.plasticVC() };
export const batchStats = { buckets: 0, vcBuckets: 0, meshes: 0 };
export const batchOptions = { mergeColors: true }; // tests: false = one batch per material (0.6)

const _c = new THREE.Vector3();

/**
 * Static batching: merges every non-moving mesh under `root` that shares a
 * material (and shadow flags / layers) into a single mesh. Hundreds of small
 * cabinet, wall and shelf parts become a few dozen draw calls.
 *
 * Batches are split into spatial chunks (`chunk` metres, default 3 x 2 cells
 * over the hall) so the renderer's frustum culling still drops what is behind
 * the camera; meshes larger than a chunk (walls, floor) go into one global
 * batch per material.
 *
 * Skipped: anything under an object with userData.noBatch, instanced and
 * skinned meshes, LODs, transparent materials (sorting), multi-material meshes.
 * Source geometries are not disposed because some are shared with live objects.
 */
export function bakeStatic(root, { cellX = 28 / 3, cellZ = 10, originX = -14, originZ = -10 } = {}) {
  root.updateMatrixWorld(true);
  const chunkOf = (obj) => {
    const g = obj.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const bs = g.boundingSphere;
    if (!bs) return 'all';
    _c.copy(bs.center).applyMatrix4(obj.matrixWorld);
    const e = obj.matrixWorld.elements;
    const scale = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
    const r = bs.radius * scale;
    if (!(r < Math.min(cellX, cellZ) * 0.5)) return 'all';
    const cx = Math.floor((_c.x - originX) / cellX);
    const cz = Math.floor((_c.z - originZ) / cellZ);
    return Number.isFinite(cx) && Number.isFinite(cz) ? `${cx},${cz}` : 'all';
  };
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const victims = [];

  const visit = (obj, blocked) => {
    blocked = blocked || !!obj.userData.noBatch || obj.isLOD;
    if (!blocked && obj.isMesh && !obj.isInstancedMesh && !obj.isSkinnedMesh && obj.visible) {
      const mat = obj.material;
      const ok =
        obj.children.length === 0 &&
        !Array.isArray(mat) &&
        (!mat.transparent || mat.blending === THREE.AdditiveBlending || mat.userData.batchTransparent) &&
        obj.geometry.attributes.position &&
        obj.geometry.attributes.normal &&
        obj.geometry.attributes.uv;
      if (ok) {
        const group = batchOptions.mergeColors && mat.userData?.vcGroup && VC_MATERIAL[mat.userData.vcGroup] ? mat.userData.vcGroup : null;
        const key = [group ? 'vc:' + group : mat.uuid, obj.castShadow, obj.receiveShadow, obj.layers.mask, !!obj.geometry.index, obj.renderOrder, chunkOf(obj)].join('|');
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(obj);
      }
    }
    for (const c of obj.children) visit(c, blocked);
  };
  visit(root, false);

  let merged = 0;
  let removed = 0;
  for (const meshes of buckets.values()) {
    const group = batchOptions.mergeColors && meshes[0].material.userData?.vcGroup && VC_MATERIAL[meshes[0].material.userData.vcGroup] ? meshes[0].material.userData.vcGroup : null;
    if (meshes.length < 2 && !group) continue;
    const geos = meshes.map((m) => {
      const src = m.geometry;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', src.attributes.position.clone());
      g.setAttribute('normal', src.attributes.normal.clone());
      g.setAttribute('uv', src.attributes.uv.clone());
      if (src.index) g.setIndex(src.index.clone());
      if (group) {
        // bake the material colour (linear, may be > 1 for LEDs) into the vertices
        const n = src.attributes.position.count;
        const col = new Float32Array(n * 3);
        const c = m.material.color;
        for (let i = 0; i < n; i++) {
          col[i * 3] = c.r;
          col[i * 3 + 1] = c.g;
          col[i * 3 + 2] = c.b;
        }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      }
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
      return g;
    });
    const geometry = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!geometry) continue;
    geometry.computeBoundingSphere();
    const first = meshes[0];
    const mesh = new THREE.Mesh(geometry, group ? VC_MATERIAL[group]() : first.material);
    batchStats.buckets++;
    if (group) batchStats.vcBuckets++;
    batchStats.meshes += meshes.length;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.layers.mask = first.layers.mask;
    mesh.renderOrder = first.renderOrder;
    mesh.name = 'batched';
    root.add(mesh);
    victims.push(...meshes);
    merged++;
  }
  for (const m of victims) {
    m.parent?.remove(m);
    removed++;
  }
  return { merged, removed };
}
