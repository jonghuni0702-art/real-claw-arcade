/**
 * Surface Nets mesher for a Shape (0.8). One vertex per grid cell that the
 * surface crosses, projected onto the surface; one quad per crossing edge.
 * Smooth, watertight, no lookup tables. Pure JS (runs in Node tests too).
 *
 * Speed: the volume is split into blocks of B^3 cells. Each block first
 * keeps only the primitives that can reach it; blocks far from the surface
 * are filled with their centre distance (only the sign matters there).
 */

const B = 4; // cells per block edge

export function meshShape(shape, { cell, bounds = shape.bounds, pad = 2, project = 2, aoDist = 0, aoSteps = 4 }) {
  const [bmin, bmax] = bounds;
  const o = [bmin[0] - pad * cell, bmin[1] - pad * cell, bmin[2] - pad * cell];
  const nx = Math.ceil((bmax[0] - bmin[0]) / cell) + 2 * pad + 1;
  const ny = Math.ceil((bmax[1] - bmin[1]) / cell) + 2 * pad + 1;
  const nz = Math.ceil((bmax[2] - bmin[2]) / cell) + 2 * pad + 1;
  const field = new Float32Array(nx * ny * nz);
  const idx = (i, j, k) => (k * ny + j) * nx + i;
  const items = shape.items;
  let evals = 0;

  // --- sample the field block by block
  const half = (B * cell * Math.sqrt(3)) / 2;
  const p = [0, 0, 0];
  const listOf = new Map(); // block key -> primitive list (reused for vertices)
  const bx = Math.ceil(nx / B);
  const by = Math.ceil(ny / B);
  const bz = Math.ceil(nz / B);
  for (let kb = 0; kb < bz; kb++) {
    for (let jb = 0; jb < by; jb++) {
      for (let ib = 0; ib < bx; ib++) {
        const c = [o[0] + (ib * B + B / 2) * cell, o[1] + (jb * B + B / 2) * cell, o[2] + (kb * B + B / 2) * cell];
        // centre distance of each item, then keep the ones that can matter here
        const dc = new Float64Array(items.length);
        let unionUpper = 1e9;
        for (let i = 0; i < items.length; i++) {
          dc[i] = items[i].prim.d(c);
          if (items[i].op === 'add') unionUpper = Math.min(unionUpper, dc[i] + half * 1.4);
        }
        evals += items.length;
        const list = [];
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const lower = dc[i] - half * 1.4;
          if (it.op === 'add') {
            if (lower <= unionUpper + it.k) list.push(i);
          } else if (lower <= it.k + B * cell) list.push(i);
        }
        const dCentre = shape.eval(c, list);
        listOf.set((kb * by + jb) * bx + ib, list);
        const far = Math.abs(dCentre) > half * 2.2;
        const i0 = ib * B, j0 = jb * B, k0 = kb * B;
        for (let k = k0; k < Math.min(k0 + B + 1, nz); k++) {
          for (let j = j0; j < Math.min(j0 + B + 1, ny); j++) {
            for (let i = i0; i < Math.min(i0 + B + 1, nx); i++) {
              if (far) {
                field[idx(i, j, k)] = dCentre;
                continue;
              }
              p[0] = o[0] + i * cell;
              p[1] = o[1] + j * cell;
              p[2] = o[2] + k * cell;
              field[idx(i, j, k)] = shape.eval(p, list);
              evals += list.length;
            }
          }
        }
      }
    }
  }
  const blockList = (x, y, z) => {
    const ib = Math.min(bx - 1, Math.max(0, Math.floor((x - o[0]) / (cell * B))));
    const jb = Math.min(by - 1, Math.max(0, Math.floor((y - o[1]) / (cell * B))));
    const kb = Math.min(bz - 1, Math.max(0, Math.floor((z - o[2]) / (cell * B))));
    return listOf.get((kb * by + jb) * bx + ib);
  };
  const sdf = (q) => {
    evals++;
    return shape.eval(q, blockList(q[0], q[1], q[2]));
  };

  // --- one vertex per crossed cell
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cidx = (i, j, k) => (k * (ny - 1) + j) * (nx - 1) + i;
  const pos = [];
  const corner = new Float32Array(8);
  const EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7], // x
    [0, 2], [1, 3], [4, 6], [5, 7], // y
    [0, 4], [1, 5], [2, 6], [3, 7], // z
  ];
  const cpos = (c) => [c & 1, (c >> 1) & 1, (c >> 2) & 1];
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = field[idx(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))];
          corner[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, n = 0;
        for (const [a, b] of EDGES) {
          const da = corner[a];
          const db = corner[b];
          if (da < 0 === db < 0) continue;
          const t = da / (da - db);
          const pa = cpos(a);
          const pb = cpos(b);
          sx += pa[0] + (pb[0] - pa[0]) * t;
          sy += pa[1] + (pb[1] - pa[1]) * t;
          sz += pa[2] + (pb[2] - pa[2]) * t;
          n++;
        }
        const v = [o[0] + (i + sx / n) * cell, o[1] + (j + sy / n) * cell, o[2] + (k + sz / n) * cell];
        cellVert[cidx(i, j, k)] = pos.length;
        pos.push(v);
      }
    }
  }

  // --- quads for every crossing edge (between 4 cells)
  const quads = [];
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const d0 = field[idx(i, j, k)];
        const in0 = d0 < 0;
        // x edge (i,j,k)-(i+1,j,k): cells (i, j-1..j, k-1..k)
        if (i < nx - 1 && in0 !== field[idx(i + 1, j, k)] < 0) {
          const q = [cidx(i, j - 1, k - 1), cidx(i, j, k - 1), cidx(i, j, k), cidx(i, j - 1, k)];
          pushQuad(q, in0);
        }
        if (j < ny - 1 && in0 !== field[idx(i, j + 1, k)] < 0) {
          const q = [cidx(i - 1, j, k - 1), cidx(i - 1, j, k), cidx(i, j, k), cidx(i, j, k - 1)];
          pushQuad(q, in0);
        }
        if (k < nz - 1 && in0 !== field[idx(i, j, k + 1)] < 0) {
          const q = [cidx(i - 1, j - 1, k), cidx(i, j - 1, k), cidx(i, j, k), cidx(i - 1, j, k)];
          pushQuad(q, in0);
        }
      }
    }
  }
  function pushQuad(q, flip) {
    const v = q.map((c) => cellVert[c]);
    if (v.some((x) => x < 0)) return;
    quads.push(flip ? [v[3], v[2], v[1], v[0]] : v);
  }

  // --- project vertices onto the surface, normals from the gradient
  const e = cell * 0.25;
  const grad = (q) => {
    const g = [
      sdf([q[0] + e, q[1], q[2]]) - sdf([q[0] - e, q[1], q[2]]),
      sdf([q[0], q[1] + e, q[2]]) - sdf([q[0], q[1] - e, q[2]]),
      sdf([q[0], q[1], q[2] + e]) - sdf([q[0], q[1], q[2] - e]),
    ];
    const l = Math.hypot(g[0], g[1], g[2]) || 1;
    return [g[0] / l, g[1] / l, g[2] / l];
  };
  const normals = new Array(pos.length);
  for (let v = 0; v < pos.length; v++) {
    let q = pos[v];
    for (let it = 0; it < project; it++) {
      const d = sdf(q);
      if (Math.abs(d) < cell * 0.002) break;
      const g = grad(q);
      const step = Math.max(-cell * 0.75, Math.min(cell * 0.75, d));
      q = [q[0] - g[0] * step, q[1] - g[1] * step, q[2] - g[2] * step];
    }
    pos[v] = q;
    normals[v] = grad(q);
  }

  // --- ambient occlusion from the distance field (creases, armpits, under the chin)
  let ao = null;
  if (aoDist > 0) {
    ao = new Float32Array(pos.length);
    for (let v = 0; v < pos.length; v++) {
      const q = pos[v];
      const nrm = normals[v];
      let occ = 0;
      let w = 1;
      for (let s = 1; s <= aoSteps; s++) {
        const h = (aoDist * s) / aoSteps;
        const d = sdf([q[0] + nrm[0] * h, q[1] + nrm[1] * h, q[2] + nrm[2] * h]);
        occ += w * Math.max(0, h - d) / aoDist;
        w *= 0.6;
      }
      ao[v] = Math.max(0, 1 - occ * 1.6);
    }
  }

  // --- triangles (shorter diagonal)
  const tris = [];
  const d2 = (a, b) => (pos[a][0] - pos[b][0]) ** 2 + (pos[a][1] - pos[b][1]) ** 2 + (pos[a][2] - pos[b][2]) ** 2;
  // winding from the field gradient (outward), whatever the quad order was
  const push = (a, b, c) => {
    const pa = pos[a], pb = pos[b], pc = pos[c];
    const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
    const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    const na = normals[a], nb = normals[b], nc = normals[c];
    const s = gx * (na[0] + nb[0] + nc[0]) + gy * (na[1] + nb[1] + nc[1]) + gz * (na[2] + nb[2] + nc[2]);
    if (s >= 0) tris.push(a, b, c);
    else tris.push(a, c, b);
  };
  for (const [a, b, c, d] of quads) {
    if (d2(a, c) <= d2(b, d)) {
      push(a, b, c);
      push(a, c, d);
    } else {
      push(a, b, d);
      push(b, c, d);
    }
  }
  return { positions: pos, normals, ao, indices: tris, stats: { grid: [nx, ny, nz], evals, verts: pos.length, tris: tris.length / 3 } };
}
