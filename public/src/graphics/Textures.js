import * as THREE from 'three';

// Procedural textures generated on <canvas>, so the project needs no image
// assets. Every texture is generated once and cached.

const cache = new Map();
let maxAnisotropy = 8;
let labelScale = 1; // < 1 on phones: text/sign textures are stored smaller

export function setMaxAnisotropy(v) {
  maxAnisotropy = v;
}

/**
 * Phones: signs, labels, posters and name decals are drawn at full size and
 * stored at this scale (0.5 = a quarter of the memory). Small screens can't
 * show the extra detail anyway. Call before the world is built.
 */
export function setLabelTextureScale(v) {
  labelScale = v;
}

function shrink(c) {
  if (labelScale >= 1) return c;
  const w = Math.max(16, Math.round(c.width * labelScale));
  const h = Math.max(16, Math.round(c.height * labelScale));
  const out = canvas(w, h);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c, 0, 0, w, h);
  return out;
}

function cached(key, fn) {
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key);
}

// Every texture made here (and any registered with trackTexture) is counted
// for the performance panel's texture-memory estimate.
const tracked = new Set();
export function trackTexture(tex) {
  tracked.add(tex);
  return tex;
}

/** { count, mb }: GPU memory estimate of the procedural textures (RGBA8 + mipmaps). */
export function textureStats() {
  let bytes = 0;
  for (const t of tracked) {
    const img = t.image;
    const w = Number(img?.width) || 0;
    const h = Number(img?.height) || 0;
    bytes += w * h * 4 * (t.generateMipmaps === false ? 1 : 4 / 3);
  }
  return { count: tracked.size, mb: bytes / (1024 * 1024) };
}

/** Debug: tracked textures by size, largest first. */
export function textureList() {
  return [...tracked].map((t) => ({ w: Number(t.image?.width) || 0, h: Number(t.image?.height) || 0, name: t.name || '' })).sort((a, b) => b.w * b.h - a.w * a.h);
}

/** Smaller copy of a canvas (for maps that don't need full resolution). */
function downscale(src, size) {
  const c = canvas(size);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, size, size);
  return c;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function finish(tex, { srgb = false, repeat = true } = {}) {
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return trackTexture(tex);
}

/** Tileable value noise in [0,1], several octaves. */
export function tileableNoise(size, baseCells, octaves, seed) {
  const rand = mulberry32(seed);
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const cells = baseCells << o;
    const grid = new Float32Array(cells * cells);
    for (let i = 0; i < grid.length; i++) grid[i] = rand();
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * cells;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      const y1 = (y0 + 1) % cells;
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * cells;
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const x1 = (x0 + 1) % cells;
        const a = grid[y0 * cells + x0];
        const b = grid[y0 * cells + x1];
        const c = grid[y1 * cells + x0];
        const d = grid[y1 * cells + x1];
        const v = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
        out[y * size + x] += v * amp;
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function heightToNormalCanvas(height, size, strength) {
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const h = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
      const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * size + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Plush fur normal map: thousands of short fibre strokes (mostly combed in one
 * direction, with clumps) on top of fine noise. Gives minky/velboa plush its
 * soft, directional sheen when combined with the material's sheen layer.
 */
export function fabricNormalMap() {
  return cached('fabricNormal', () => {
    const size = 512;
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const base = tileableNoise(size, 32, 3, 12);
    const img = ctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      const v = 110 + base[i] * 40;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const rand = mulberry32(41);
    ctx.lineCap = 'round';
    for (let i = 0; i < 16000; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const ang = Math.PI / 2 + (rand() - 0.5) * 0.9; // combed downward
      const len = 3 + rand() * 7;
      const v = Math.floor(60 + rand() * 170);
      ctx.strokeStyle = `rgba(${v},${v},${v},0.55)`;
      ctx.lineWidth = 0.6 + rand() * 0.9;
      for (const [ox, oy] of [[0, 0], [size, 0], [-size, 0], [0, size], [0, -size]]) {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.lineTo(x + ox + Math.cos(ang) * len, y + oy + Math.sin(ang) * len);
        ctx.stroke();
      }
    }
    const data = ctx.getImageData(0, 0, size, size).data;
    const h = new Float32Array(size * size);
    for (let i = 0; i < h.length; i++) h[i] = data[i * 4] / 255;
    const tex = finish(new THREE.CanvasTexture(heightToNormalCanvas(h, size, 3.2)));
    tex.repeat.set(3, 3);
    return tex;
  });
}

/** 1.2: slime wrinkles — soft wavy ridges and a few creases (scaled per vertex where it was folded / kneaded). */
export function slimeWrinkleNormalMap() {
  return cached('slimeWrinkle', () => {
    const size = 256;
    const warp = tileableNoise(size, 3, 3, 77);
    const warp2 = tileableNoise(size, 5, 2, 79);
    const mask = tileableNoise(size, 4, 2, 81);
    const fine = tileableNoise(size, 24, 2, 78);
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const u = x / size;
        const v = y / size;
        // soft folds: ridges bent by two noise fields (tileable: integer frequencies), fading in and out
        const ph = Math.PI * 2 * (3 * u + 4 * v + 2.4 * (warp[i] - 0.5) + 1.2 * (warp2[i] - 0.5));
        const ridge = 1 - Math.abs(Math.sin(ph)); // sharp crest, rounded trough
        const m = Math.min(1, Math.max(0, (mask[i] - 0.3) * 2.2));
        h[i] = 0.5 + (ridge - 0.5) * (0.25 + 0.6 * m) + (fine[i] - 0.5) * 0.12;
      }
    }
    const tex = finish(new THREE.CanvasTexture(heightToNormalCanvas(h, size, 2.2)));
    tex.repeat.set(4, 3);
    return tex;
  });
}

/**
 * 1.4.2: slime surface grain — fine curly fibres (cotton candy) and tiny air bubbles, drawn on a
 * canvas (tileable: strokes near an edge are drawn again on the other side). Returns a normal map
 * and a roughness map (bubbles are glossy pits, fibres slightly rougher).
 */
export function slimeGrainMaps() {
  return cached('slimeGrain', () => {
    const size = 256;
    const rand = mulberry32(4242);
    const c = canvas(size);
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(128,128,128)';
    ctx.fillRect(0, 0, size, size);
    const wrap = (fn) => {
      for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) fn(ox, oy);
    };
    // fibres: short curved strokes in random directions (a fluffy, snowy grain; no flowing bands)
    ctx.lineCap = 'round';
    for (let i = 0; i < 1500; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI * 2;
      const len = 3 + rand() * 9;
      const bend = (rand() - 0.5) * len * 0.8;
      const ex = x + Math.cos(a) * len;
      const ey = y + Math.sin(a) * len;
      const cx = (x + ex) / 2 - Math.sin(a) * bend;
      const cy = (y + ey) / 2 + Math.cos(a) * bend;
      const v = rand() < 0.5 ? 175 : 85;
      ctx.strokeStyle = `rgba(${v},${v},${v},${0.18 + rand() * 0.22})`;
      ctx.lineWidth = 0.6 + rand() * 1.1;
      wrap((ox, oy) => {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.quadraticCurveTo(cx + ox, cy + oy, ex + ox, ey + oy);
        ctx.stroke();
      });
    }
    const hImg = ctx.getImageData(0, 0, size, size).data;
    // bubbles: little round pits (height) that are smoother (roughness)
    const bubbles = [];
    for (let i = 0; i < 420; i++) bubbles.push([rand() * size, rand() * size, 0.8 + rand() * rand() * 3.2]); // bubbles + sugar / snow crystals
    const h = new Float32Array(size * size);
    const r = new Uint8ClampedArray(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const fib = hImg[i * 4] / 255;
        h[i] = fib;
        r[i] = 190 + (Math.abs(fib - 0.5) * 2) * 45; // fibres a little rougher
      }
    }
    for (const [bx, by, br] of bubbles) {
      const R = Math.ceil(br) + 1;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const d = Math.hypot(dx, dy) / br;
          if (d >= 1) continue;
          const x = (Math.floor(bx) + dx + size) % size;
          const y = (Math.floor(by) + dy + size) % size;
          const i = y * size + x;
          h[i] -= 0.35 * Math.sqrt(1 - d * d); // a round dent
          r[i] = Math.min(r[i], 95 + d * 80); // glossy inside
        }
      }
    }
    const rc = canvas(size);
    const rx = rc.getContext('2d');
    const rImg = rx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      rImg.data[i * 4] = rImg.data[i * 4 + 1] = rImg.data[i * 4 + 2] = r[i];
      rImg.data[i * 4 + 3] = 255;
    }
    rx.putImageData(rImg, 0, 0);
    const normalMap = finish(new THREE.CanvasTexture(heightToNormalCanvas(h, size, 3.0)));
    const roughnessMap = finish(new THREE.CanvasTexture(rc));
    for (const t of [normalMap, roughnessMap]) t.repeat.set(2, 1.6); // 1.4.3: ~23 cm per tile: snow / sugar grains 1.5-6 mm, visible in the close-up
    return { normalMap, roughnessMap };
  });
}

/** Fine knit normal map for clothes. */
export function knitNormalMap() {
  return cached('knitNormal', () => {
    const size = 128;
    const n = tileableNoise(size, 32, 2, 21);
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const rib = Math.abs(Math.sin((x / size) * Math.PI * 32));
        h[y * size + x] = rib * 0.6 + n[y * size + x] * 0.4;
      }
    }
    const tex = finish(new THREE.CanvasTexture(heightToNormalCanvas(h, size, 3)));
    tex.repeat.set(6, 6);
    return tex;
  });
}

/** Polished dark terrazzo-like tiles: color, roughness and mirror-mix alpha. */
export function floorTextures() {
  return cached('floor', () => {
    const size = 1024;
    const tiles = 4;
    const tile = size / tiles;
    const grout = 5;
    const rand = mulberry32(99);
    const noise = tileableNoise(size, 8, 5, 7);
    const speck = tileableNoise(size, 128, 1, 8);

    const color = canvas(size);
    const rough = canvas(size);
    const alpha = canvas(size);
    const height = new Float32Array(size * size); // 1.5: tile relief -> normal map (sunk grout, bevelled edges)
    const cc = color.getContext('2d');
    const rc = rough.getContext('2d');
    const ac = alpha.getContext('2d');
    const cImg = cc.createImageData(size, size);
    const rImg = rc.createImageData(size, size);
    const aImg = ac.createImageData(size, size);

    const tileTone = [];
    for (let i = 0; i < tiles * tiles; i++) tileTone.push(0.94 + rand() * 0.1);
    const vein = tileableNoise(size, 6, 4, 9); // 2.0: soft marble veining of polished porcelain

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const tx = Math.floor(x / tile);
        const ty = Math.floor(y / tile);
        const lx = x - tx * tile;
        const ly = y - ty * tile;
        const isGrout = lx < grout || ly < grout;
        const i = (y * size + x) * 4;
        const n = noise[y * size + x];
        const s = speck[y * size + x];
        let r, g, b, ro, al;
        if (isGrout) {
          r = 92; g = 86; b = 80;
          ro = 235;
          al = 255;
        } else {
          // 2.0: large polished porcelain (beige-grey), soft veins, hardly any speckle
          const tone = tileTone[ty * tiles + tx] * (0.9 + n * 0.2);
          const vv = vein[y * size + x];
          const line = Math.pow(1 - Math.abs(Math.sin(vv * 38 + n * 4)), 14) * 0.12;
          r = 134 * tone * (1 - line); g = 127 * tone * (1 - line); b = 119 * tone * (1 - line);
          if (s > 0.9) { r += 6; g += 6; b += 6; }
          ro = 20 + n * 42; // 1.5: polished porcelain, roughness 0.08-0.25 (scratches / footprints added below)
          al = 140 + n * 36; // how much of the mirror shows through (lower = more) — 2.0: a polished floor
        }
        cImg.data[i] = r; cImg.data[i + 1] = g; cImg.data[i + 2] = b; cImg.data[i + 3] = 255;
        rImg.data[i] = ro; rImg.data[i + 1] = ro; rImg.data[i + 2] = ro; rImg.data[i + 3] = 255;
        aImg.data[i] = al; aImg.data[i + 1] = al; aImg.data[i + 2] = al; aImg.data[i + 3] = 255;
        // relief: grout 1.2 mm down, a soft bevel on every tile edge, chips a hair proud
        const edge = Math.min(lx, ly, tile - 1 - lx, tile - 1 - ly);
        height[y * size + x] = isGrout ? 0 : Math.min(1, 0.35 + Math.min(1, (edge - grout + 1) / 4) * 0.65) + n * 0.008;
      }
    }
    cc.putImageData(cImg, 0, 0);
    rc.putImageData(rImg, 0, 0);
    ac.putImageData(aImg, 0, 0);
    // 1.5: wear on the roughness — fine scratches and faint shoe-sole scuffs (never above 0.28)
    rc.lineCap = 'round';
    for (let k = 0; k < 420; k++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI;
      const len = 8 + rand() * 60;
      rc.strokeStyle = `rgba(71,71,71,${0.25 + rand() * 0.4})`;
      rc.lineWidth = 0.6 + rand() * 0.8;
      rc.beginPath();
      rc.moveTo(x, y);
      rc.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      rc.stroke();
    }
    for (let k = 0; k < 26; k++) {
      const x = rand() * size;
      const y = rand() * size;
      rc.save();
      rc.translate(x, y);
      rc.rotate(rand() * Math.PI);
      const g = rc.createRadialGradient(0, 0, 2, 0, 0, 34);
      g.addColorStop(0, 'rgba(66,66,66,0.45)');
      g.addColorStop(1, 'rgba(66,66,66,0)');
      rc.fillStyle = g;
      rc.scale(1, 2.4); // a sole-shaped scuff
      rc.beginPath();
      rc.arc(0, 0, 34, 0, Math.PI * 2);
      rc.fill();
      rc.restore();
    }
    // Roughness and mirror-mix vary slowly: half resolution is enough
    // (saves ~8 MB of GPU memory against three full 1024 maps).
    return {
      map: finish(new THREE.CanvasTexture(color), { srgb: true }),
      roughnessMap: finish(new THREE.CanvasTexture(downscale(rough, size / 2))),
      alphaMap: finish(new THREE.CanvasTexture(downscale(alpha, size / 2))),
      normalMap: finish(new THREE.CanvasTexture(heightToNormalCanvas(height, size, 2.2))), // 1.5: 1024 tile relief
      tileSize: 2.4, // meters covered by one texture repeat
    };
  });
}

/**
 * 1.5: acoustic ceiling — a stippled, pin-holed mineral board. 1024 px bump (fine stipple + pin holes)
 * and roughness (0.82-0.98).
 */
export function acousticCeilingMaps() {
  return cached('acoustic', () => {
    const size = 1024;
    const rand = mulberry32(512);
    const grain = tileableNoise(size, 256, 2, 21);
    const blot = tileableNoise(size, 24, 3, 22);
    const b = canvas(size);
    const r = canvas(size);
    const bx = b.getContext('2d');
    const rx = r.getContext('2d');
    const bi = bx.createImageData(size, size);
    const ri = rx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      const v = 150 + (grain[i] - 0.5) * 120 + (blot[i] - 0.5) * 30;
      const ro = 210 + grain[i] * 40;
      bi.data[i * 4] = bi.data[i * 4 + 1] = bi.data[i * 4 + 2] = v;
      bi.data[i * 4 + 3] = 255;
      ri.data[i * 4] = ri.data[i * 4 + 1] = ri.data[i * 4 + 2] = ro;
      ri.data[i * 4 + 3] = 255;
    }
    bx.putImageData(bi, 0, 0);
    rx.putImageData(ri, 0, 0);
    // pin holes (the fissured acoustic pattern)
    bx.fillStyle = 'rgb(30,30,30)';
    for (let k = 0; k < 2600; k++) {
      const x = rand() * size;
      const y = rand() * size;
      const rr = 0.8 + rand() * 1.6;
      bx.beginPath();
      bx.ellipse(x, y, rr * (1 + rand() * 2), rr, rand() * Math.PI, 0, Math.PI * 2);
      bx.fill();
    }
    return {
      bumpMap: finish(new THREE.CanvasTexture(b)),
      roughnessMap: finish(new THREE.CanvasTexture(r)),
    };
  });
}

/** 1.5: LED panel diffuser: bright, even middle, soft fall-off to the edges, a faint prismatic grain. */
export function ledPanelTexture() {
  return cached('ledPanel', () => {
    const size = 256;
    const grain = tileableNoise(size, 64, 1, 23);
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = Math.abs(x / (size - 1) - 0.5) * 2;
        const v = Math.abs(y / (size - 1) - 0.5) * 2;
        const e = Math.max(u, v);
        const vig = 1 - 0.32 * Math.pow(Math.max(0, (e - 0.55) / 0.45), 1.6); // edges ~68 %
        const i = y * size + x;
        const val = Math.min(255, 255 * vig * (0.985 + grain[i] * 0.03));
        img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = val;
        img.data[i * 4 + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return finish(new THREE.CanvasTexture(c)); // linear: it scales the panel's emitted light
  });
}

/**
 * 1.5: wear for painted steel (machines, lockers, pillars), 1024 px, tileable:
 *   R = orange-peel paint grain, G = fine scratches / chips, B = dust blotches.
 * Sampled tri-planar in world space (no UVs needed), see Materials.weathered().
 */
export function weatheringTexture() {
  return cached('weathering', () => {
    const size = 1024;
    const rand = mulberry32(777);
    const peel = tileableNoise(size, 160, 2, 31);
    const dust = tileableNoise(size, 12, 4, 32);
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      img.data[i * 4] = peel[i] * 255;
      img.data[i * 4 + 1] = 0;
      img.data[i * 4 + 2] = dust[i] * 255;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // scratches in G only (additive blending of pure green)
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const wrap = (fn) => {
      for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) fn(ox, oy);
    };
    for (let k = 0; k < 340; k++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI;
      const len = 6 + rand() * rand() * 90;
      const g = Math.round(90 + rand() * 165);
      ctx.strokeStyle = `rgb(0,${g},0)`;
      ctx.lineWidth = 0.5 + rand() * 0.9;
      wrap((ox, oy) => {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.lineTo(x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len);
        ctx.stroke();
      });
    }
    for (let k = 0; k < 90; k++) { // small chips
      const x = rand() * size;
      const y = rand() * size;
      ctx.fillStyle = `rgb(0,${Math.round(150 + rand() * 105)},0)`;
      ctx.beginPath();
      ctx.ellipse(x, y, 1 + rand() * 2.5, 0.8 + rand() * 1.6, rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    const t = finish(new THREE.CanvasTexture(c));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  });
}

/** Brushed metal roughness (horizontal streaks). */
export function brushedRoughness() {
  return cached('brushed', () => {
    const w = 512;
    const h = 512;
    const c = canvas(w, h);
    const ctx = c.getContext('2d');
    const rand = mulberry32(5);
    ctx.fillStyle = 'rgb(90,90,90)';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 2600; i++) {
      const y = rand() * h;
      const v = 60 + rand() * 80;
      ctx.strokeStyle = `rgba(${v},${v},${v},0.35)`;
      ctx.lineWidth = 0.5 + rand();
      ctx.beginPath();
      const x = rand() * w;
      ctx.moveTo(x - 200, y);
      ctx.lineTo(x + 200, y);
      ctx.stroke();
    }
    return finish(new THREE.CanvasTexture(c));
  });
}

/** Wall: vertical acoustic panels. */
export function wallTextures() {
  return cached('wall', () => {
    const w = 512;
    const h = 512;
    const color = canvas(w, h);
    const ctx = color.getContext('2d');
    const noise = tileableNoise(256, 16, 3, 31);
    ctx.fillStyle = '#211d2c';
    ctx.fillRect(0, 0, w, h);
    const slats = 8;
    for (let i = 0; i < slats; i++) {
      const x = (i / slats) * w;
      const grad = ctx.createLinearGradient(x, 0, x + w / slats, 0);
      grad.addColorStop(0, '#2a2538');
      grad.addColorStop(0.5, '#363047');
      grad.addColorStop(1, '#221e2d');
      ctx.fillStyle = grad;
      ctx.fillRect(x + 3, 0, w / slats - 6, h);
    }
    const img = ctx.getImageData(0, 0, w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = noise[((y >> 1) % 256) * 256 + ((x >> 1) % 256)];
        const i = (y * w + x) * 4;
        const f = 0.9 + n * 0.2;
        img.data[i] *= f;
        img.data[i + 1] *= f;
        img.data[i + 2] *= f;
      }
    }
    ctx.putImageData(img, 0, 0);

    const rough = canvas(w, h);
    const rctx = rough.getContext('2d');
    rctx.fillStyle = 'rgb(200,200,200)';
    rctx.fillRect(0, 0, w, h);
    for (let i = 0; i < slats; i++) {
      rctx.fillStyle = 'rgb(150,150,150)';
      rctx.fillRect((i / slats) * w + 3, 0, w / slats - 6, h);
    }
    return {
      map: finish(new THREE.CanvasTexture(color), { srgb: true }),
      roughnessMap: finish(new THREE.CanvasTexture(rough)),
    };
  });
}

/** Colourful machine interior floor (printed vinyl). */
export function machineFloorTexture(theme) {
  return cached('mfloor-' + theme.key, () => {
    const s = 256;
    const c = canvas(s);
    const ctx = c.getContext('2d');
    ctx.fillStyle = theme.floorA;
    ctx.fillRect(0, 0, s, s);
    const n = 8;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if ((x + y) % 2 === 0) {
          ctx.fillStyle = theme.floorB;
          ctx.fillRect((x * s) / n, (y * s) / n, s / n, s / n);
        }
      }
    }
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#ffffff';
    const rand = mulberry32(theme.seed);
    for (let i = 0; i < 30; i++) drawStar(ctx, rand() * s, rand() * s, 2 + rand() * 4);
    ctx.globalAlpha = 1;
    return finish(new THREE.CanvasTexture(c), { srgb: true });
  });
}

function drawStar(ctx, x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.45;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
}

function drawHeart(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.3);
  ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.8, x, y + s);
  ctx.bezierCurveTo(x, y + s * 0.8, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.3);
  ctx.fill();
}

/** Printed backdrop at the back of the play field. */
export function backdropTexture(theme) {
  return cached('backdrop-' + theme.key, () => {
    const w = 512;
    const h = 512;
    const c = canvas(w, h);
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, theme.backTop);
    g.addColorStop(1, theme.backBottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const rand = mulberry32(theme.seed + 3);
    for (let i = 0; i < 60; i++) {
      ctx.globalAlpha = 0.15 + rand() * 0.3;
      ctx.fillStyle = rand() > 0.5 ? '#ffffff' : theme.accentCss;
      if (rand() > 0.5) drawStar(ctx, rand() * w, rand() * h, 5 + rand() * 15);
      else drawHeart(ctx, rand() * w, rand() * h, 10 + rand() * 20);
    }
    ctx.globalAlpha = 1;
    ctx.font = '900 46px "Arial Black", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillText('GET YOUR FRIEND!', w / 2, h * 0.3);
    return finish(new THREE.CanvasTexture(c), { srgb: true, repeat: false });
  });
}

/**
 * Neon sign texture (transparent background). Rendered with an emissive
 * multiplier so bloom picks it up.
 */
export function neonTexture(text, { color = '#ff4fa0', font = '900 160px sans-serif', width = 2048, height = 512, tube = 10 } = {}) {
  return cached('neon-' + text + color + font + width, () => {
    const c = canvas(width, height);
    const ctx = c.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = font;
    ctx.lineJoin = 'round';
    // halo
    ctx.shadowColor = color;
    ctx.shadowBlur = 40;
    ctx.strokeStyle = color;
    ctx.lineWidth = tube * 1.6;
    ctx.strokeText(text, width / 2, height / 2);
    // tube
    ctx.shadowBlur = 12;
    ctx.lineWidth = tube;
    ctx.strokeText(text, width / 2, height / 2);
    // hot core
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = tube * 0.35;
    ctx.strokeText(text, width / 2, height / 2);
    return finish(new THREE.CanvasTexture(shrink(c)), { srgb: true, repeat: false });
  });
}

/** Simple printed label. */
export function labelTexture(text, { bg = '#111', fg = '#fff', font = '800 64px sans-serif', width = 512, height = 128, border = null } = {}) {
  return cached('label-' + text + bg + fg + font + width + height, () => {
    const c = canvas(width, height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 8;
      ctx.strokeRect(6, 6, width - 12, height - 12);
    }
    ctx.fillStyle = fg;
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, width / 2, height / 2 + 2);
    return finish(new THREE.CanvasTexture(shrink(c)), { srgb: true, repeat: false });
  });
}

/** Tabby stripes for the cat plush. */
export function tabbyTexture(base, stripe) {
  return cached('tabby' + base + stripe, () => {
    const s = 256;
    const c = canvas(s);
    const ctx = c.getContext('2d');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = stripe;
    const rand = mulberry32(77);
    for (let i = 0; i < 9; i++) {
      const x = (i / 9) * s + rand() * 6;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      for (let y = 0; y <= s; y += 16) ctx.lineTo(x + Math.sin(y * 0.05 + i) * 6, y);
      ctx.lineTo(x + 10, s);
      for (let y = s; y >= 0; y -= 16) ctx.lineTo(x + 10 + Math.sin(y * 0.05 + i) * 6, y);
      ctx.closePath();
      ctx.globalAlpha = 0.55;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    return finish(new THREE.CanvasTexture(c), { srgb: true });
  });
}

/** Poster art for the walls. */
export function posterTexture(title, sub, colors) {
  return cached('poster' + title, () => {
    const w = 512;
    const h = 768;
    const c = canvas(w, h);
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, colors[0]);
    g.addColorStop(1, colors[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const rand = mulberry32(title.length * 13);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    for (let i = 0; i < 18; i++) drawStar(ctx, rand() * w, rand() * h, 8 + rand() * 26);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.font = '900 86px sans-serif';
    ctx.fillText(title, w / 2, h * 0.42);
    ctx.font = '600 34px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(sub, w / 2, h * 0.52);
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 6;
    ctx.strokeRect(20, 20, w - 40, h - 40);
    return finish(new THREE.CanvasTexture(shrink(c)), { srgb: true, repeat: false });
  });
}

/** Transparent sticker-style text (for cabinet side decals). */
export function decalTexture(text, fill, stroke) {
  return cached('decal' + text + fill + stroke, () => {
    const c = canvas(512, 128);
    const ctx = c.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 56px "Arial Black", Impact, sans-serif';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 11;
    ctx.strokeStyle = stroke;
    ctx.strokeText(text, 256, 66, 490);
    ctx.fillStyle = fill;
    ctx.fillText(text, 256, 66, 490);
    return finish(new THREE.CanvasTexture(shrink(c)), { srgb: true, repeat: false });
  });
}

/**
 * Soft contact-shadow / ambient-occlusion blob (black with radial alpha).
 * Used as a cheap "baked" shadow under static furniture and the player.
 */
export function blobTexture() {
  return cached('blob', () => {
    const c = canvas(128);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.5, 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return finish(new THREE.CanvasTexture(c), { repeat: false });
  });
}

/** Flat blob mesh lying on the floor. */
export function makeBlob(w, d, opacity = 0.7) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, opacity, depthWrite: false, color: 0xffffff }),
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.004;
  m.renderOrder = 1;
  return m;
}

/** Upper wall: subtle damask-like wallpaper; lower wall: laminate wainscot. */
export function wallpaperTexture() {
  return cached('wallpaper', () => {
    const w = 256;
    const c = canvas(w);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2b2638';
    ctx.fillRect(0, 0, w, w);
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const x = i * 64 + (j % 2) * 32;
        const y = j * 64;
        ctx.beginPath();
        ctx.moveTo(x, y + 32);
        ctx.lineTo(x + 16, y + 16);
        ctx.lineTo(x + 32, y + 32);
        ctx.lineTo(x + 16, y + 48);
        ctx.closePath();
        ctx.stroke();
      }
    }
    const n = tileableNoise(w, 16, 3, 77);
    const img = ctx.getImageData(0, 0, w, w);
    for (let i = 0; i < w * w; i++) {
      const f = 0.94 + n[i] * 0.12;
      img.data[i * 4] *= f;
      img.data[i * 4 + 1] *= f;
      img.data[i * 4 + 2] *= f;
    }
    ctx.putImageData(img, 0, 0);
    return finish(new THREE.CanvasTexture(c), { srgb: true });
  });
}

export function woodTexture(tone = '#6b4a33') {
  return cached('wood' + tone, () => {
    const w = 256;
    const c = canvas(w);
    const ctx = c.getContext('2d');
    ctx.fillStyle = tone;
    ctx.fillRect(0, 0, w, w);
    const rand = mulberry32(9);
    for (let i = 0; i < 140; i++) {
      const y = rand() * w;
      ctx.strokeStyle = `rgba(0,0,0,${0.05 + rand() * 0.12})`;
      ctx.lineWidth = 0.5 + rand() * 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 0; x <= w; x += 16) ctx.lineTo(x, y + Math.sin(x * 0.03 + i) * 3);
      ctx.stroke();
    }
    for (let x = 0; x < w; x += 64) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(x, 0, 1.5, w); // plank joints
    }
    return finish(new THREE.CanvasTexture(c), { srgb: true });
  });
}

/** Perforated speaker grille (alpha map: holes transparent). */
export function grilleTexture() {
  return cached('grille', () => {
    const w = 128;
    const c = canvas(w);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, w);
    ctx.fillStyle = '#000';
    for (let y = 4; y < w; y += 8) {
      for (let x = 4 + ((y / 8) % 2) * 4; x < w; x += 8) {
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return finish(new THREE.CanvasTexture(c));
  });
}


/** White crinkle-paper filler for the key machine floor (seen in real "mini" machines). */
export function fillerTexture() {
  return cached('filler', () => {
    const size = 512;
    const c = canvas(size);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#e9e9ee';
    ctx.fillRect(0, 0, size, size);
    const rand = mulberry32(77);
    for (let i = 0; i < 2600; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI;
      const len = 10 + rand() * 26;
      const v = Math.floor(205 + rand() * 50);
      ctx.strokeStyle = `rgb(${v},${v},${Math.min(255, v + 4)})`;
      ctx.lineWidth = 2 + rand() * 3;
      ctx.beginPath();
      for (const [ox, oy] of [[0, 0], [size, 0], [-size, 0], [0, size], [0, -size]]) {
        ctx.moveTo(x + ox, y + oy);
        ctx.quadraticCurveTo(x + ox + Math.cos(a + 0.8) * len * 0.5, y + oy + Math.sin(a + 0.8) * len * 0.5, x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len);
      }
      ctx.stroke();
    }
    const tex = finish(new THREE.CanvasTexture(c), { srgb: true });
    tex.repeat.set(2, 2);
    return tex;
  });
}

/** Candy stripes (awning). */
export function stripeTexture(a = '#ff8fc0', b = '#ffffff', stripes = 8) {
  return cached('stripe' + a + b + stripes, () => {
    const w = 256;
    const c = canvas(w, 32);
    const ctx = c.getContext('2d');
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 ? b : a;
      ctx.fillRect((i * w) / stripes, 0, w / stripes + 1, 32);
    }
    return finish(new THREE.CanvasTexture(c), { srgb: true, repeat: false });
  });
}

/** Scalloped awning edge (alpha-tested). */
export function scallopTexture(a = '#ff8fc0', b = '#ffffff', count = 8) {
  return cached('scallop' + a + b + count, () => {
    const w = 512;
    const h = 64;
    const c = canvas(w, h);
    const ctx = c.getContext('2d');
    const cw = w / count;
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = i % 2 ? b : a;
      ctx.beginPath();
      ctx.moveTo(i * cw, 0);
      ctx.lineTo((i + 1) * cw, 0);
      ctx.lineTo((i + 1) * cw, h * 0.35);
      ctx.arc((i + 0.5) * cw, h * 0.35, cw / 2, 0, Math.PI, false);
      ctx.closePath();
      ctx.fill();
    }
    return finish(new THREE.CanvasTexture(c), { srgb: true, repeat: false });
  });
}
