import * as THREE from 'three';
import { OPT } from '../core/Optimizations.js';

const MAX_RANGES = 24; // beyond this many scattered slots, upload one min..max span

/**
 * Dirty-slot tracker: a few scattered slots -> one small upload each (three
 * merges neighbours); many -> one min..max span. `bytes` counts what was
 * uploaded (for the tests / perf panel).
 */
class DirtySlots {
  constructor() {
    this.slots = [];
    this.lo = Infinity;
    this.hi = -1;
    this.any = false;
  }

  mark(i) {
    this.any = true;
    if (i < this.lo) this.lo = i;
    if (i > this.hi) this.hi = i;
    if (this.slots.length <= MAX_RANGES) this.slots.push(i);
  }

  /** Sets the attribute's update ranges (itemSize floats per slot); returns floats uploaded. */
  apply(attr, itemSize) {
    let floats = attr.array.length;
    if (OPT.partialUploads && typeof attr.addUpdateRange === 'function' && this.hi >= this.lo) {
      attr.clearUpdateRanges();
      if (this.slots.length <= MAX_RANGES) {
        this.slots.sort((a, b) => a - b);
        floats = 0;
        let start = this.slots[0];
        let prev = start;
        for (let k = 1; k <= this.slots.length; k++) {
          const s = this.slots[k];
          if (s === prev || s === prev + 1) {
            prev = s;
            continue;
          }
          attr.addUpdateRange(start * itemSize, (prev - start + 1) * itemSize);
          floats += (prev - start + 1) * itemSize;
          start = prev = s;
        }
      } else {
        attr.addUpdateRange(this.lo * itemSize, (this.hi - this.lo + 1) * itemSize);
        floats = (this.hi - this.lo + 1) * itemSize;
      }
    } else if (typeof attr.clearUpdateRanges === 'function') {
      attr.clearUpdateRanges(); // full upload
    }
    attr.needsUpdate = true;
    this.slots.length = 0;
    this.lo = Infinity;
    this.hi = -1;
    this.any = false;
    return floats;
  }
}

export const uploadStats = { bytes: 0 };

/**
 * A growable, densely packed InstancedMesh.
 *
 * Every visible copy of a part (a plush body, a claw finger, a marquee bulb…)
 * owns one slot. Removing a slot moves the last instance into the hole
 * (swap-remove) so `count` always equals the number of live instances and the
 * GPU never processes hidden copies. One pool = one draw call, no matter how
 * many machines or prizes use it.
 */
export class InstancedPool {
  constructor(parent, geometry, material, { capacity = 32, castShadow = false, receiveShadow = true, layer = 0, colors = true, name = '' } = {}) {
    this.parent = parent;
    this.geometry = geometry;
    this.material = material;
    this.opts = { castShadow, receiveShadow, layer, colors, name };
    this.owners = [];
    this.count = 0;
    this.dirtyM = new DirtySlots();
    this.dirtyC = new DirtySlots();
    this.mesh = this._create(capacity);
  }

  _create(capacity) {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.name = 'pool:' + this.opts.name;
    mesh.count = this.count;
    mesh.frustumCulled = false; // instances are spread over the whole hall
    mesh.castShadow = this.opts.castShadow;
    mesh.receiveShadow = this.opts.receiveShadow;
    mesh.layers.set(this.opts.layer);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (this.opts.colors) {
      // Created up front so the shader is compiled with instance colours
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.userData.noBatch = true;
    mesh.matrixAutoUpdate = false; // pools sit at the origin forever: no per-frame matrix work
    mesh.updateMatrix();
    this.capacity = capacity;
    this.parent.add(mesh);
    return mesh;
  }

  _grow() {
    const old = this.mesh;
    const next = this._create(this.capacity * 2);
    next.instanceMatrix.array.set(old.instanceMatrix.array.subarray(0, this.count * 16));
    if (old.instanceColor && next.instanceColor) next.instanceColor.array.set(old.instanceColor.array.subarray(0, this.count * 3));
    next.instanceMatrix.needsUpdate = true;
    if (next.instanceColor) next.instanceColor.needsUpdate = true;
    this.parent.remove(old);
    old.dispose(); // frees the instance buffers only (geometry/material are shared)
    this.mesh = next;
    // a new buffer is uploaded whole anyway
    this.dirtyM.slots.length = this.dirtyC.slots.length = 0;
    this.dirtyM.lo = this.dirtyC.lo = Infinity;
    this.dirtyM.hi = this.dirtyC.hi = -1;
    this.dirtyM.any = this.dirtyC.any = false;
  }

  /** Adds an instance; returns its slot record { slot }. */
  add(matrix, color) {
    if (this.count >= this.capacity) this._grow();
    const rec = { slot: this.count, pool: this };
    this.owners[this.count] = rec;
    this.count++;
    this.mesh.count = this.count;
    if (matrix) this.setMatrix(rec, matrix);
    if (color) this.setColor(rec, color);
    return rec;
  }

  remove(rec) {
    if (!rec || rec.slot < 0) return;
    const i = rec.slot;
    const last = this.count - 1;
    if (i !== last) {
      const m = this.mesh.instanceMatrix.array;
      m.copyWithin(i * 16, last * 16, last * 16 + 16);
      this.dirtyM.mark(i);
      if (this.mesh.instanceColor) {
        const c = this.mesh.instanceColor.array;
        c.copyWithin(i * 3, last * 3, last * 3 + 3);
        this.dirtyC.mark(i);
      }
      const moved = this.owners[last];
      this.owners[i] = moved;
      moved.slot = i;
    }
    this.owners[last] = undefined;
    this.count--;
    this.mesh.count = this.count;
    rec.slot = -1;
  }

  setMatrix(rec, matrix) {
    matrix.toArray(this.mesh.instanceMatrix.array, rec.slot * 16);
    this.dirtyM.mark(rec.slot);
  }

  setColor(rec, color) {
    if (!this.mesh.instanceColor) return;
    color.toArray(this.mesh.instanceColor.array, rec.slot * 3);
    this.dirtyC.mark(rec.slot);
  }

  /** Upload changes once per frame (only the changed slots, see DirtySlots). */
  flush() {
    if (this.dirtyM.any) uploadStats.bytes += this.dirtyM.apply(this.mesh.instanceMatrix, 16) * 4;
    if (this.dirtyC.any && this.mesh.instanceColor) uploadStats.bytes += this.dirtyC.apply(this.mesh.instanceColor, 3) * 4;
    else if (this.dirtyC.any) this.dirtyC.apply({ array: [], clearUpdateRanges() {} }, 3);
  }
}

/** Keyed collection of pools sharing one parent; flushes them all per frame. */
export class PoolRegistry {
  constructor(parent) {
    this.parent = parent;
    this.pools = new Map();
  }

  get(key, geometry, material, opts) {
    let p = this.pools.get(key);
    if (!p) {
      p = new InstancedPool(this.parent, geometry, material, { ...opts, name: key });
      this.pools.set(key, p);
    }
    return p;
  }

  flush() {
    for (const p of this.pools.values()) p.flush();
  }

  get drawCalls() {
    let n = 0;
    for (const p of this.pools.values()) if (p.count > 0) n++;
    return n;
  }
}
