import * as THREE from 'three';
import { rng } from './layout.js';

/**
 * 2.4 Lake park textures — all drawn procedurally on canvases (no image files to fail loading).
 * Tileable textures wrap their strokes across the edges so a repeat shows no seams.
 */

const cache = new Map();
function cached(key, fn) {
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key);
}
/** Park textures are released with the park (unload): drop the cache too. */
export function disposeParkTextures() {
  for (const t of cache.values()) {
    if (t?.isTexture) t.dispose();
    else if (t && typeof t === 'object') for (const v of Object.values(t)) v?.isTexture && v.dispose();
  }
  cache.clear();
}

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function finish(c, { srgb = true, repeat = true, aniso = 8, mips = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = aniso;
  t.generateMipmaps = mips;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  return t;
}

/** Calls draw(x, y) at (x, y) and at its wrapped copies when it is near an edge. */
function wrapped(S, x, y, r, draw) {
  for (const dx of [-S, 0, S]) {
    if ((dx < 0 && x + r < S) || (dx > 0 && x - r > 0)) continue;
    for (const dy of [-S, 0, S]) {
      if ((dy < 0 && y + r < S) || (dy > 0 && y - r > 0)) continue;
      draw(x + dx, y + dy);
    }
  }
}

const hsl = (h, s, l, a = 1) => `hsla(${h.toFixed(1)},${(s * 100).toFixed(1)}%,${(l * 100).toFixed(1)}%,${a})`;

function speckle(ctx, S, R, n, colors, rMin, rMax, alpha = 1) {
  for (let i = 0; i < n; i++) {
    const x = R() * S, y = R() * S, r = rMin + R() * (rMax - rMin);
    ctx.fillStyle = colors[(R() * colors.length) | 0];
    ctx.globalAlpha = alpha * (0.5 + R() * 0.5);
    wrapped(S, x, y, r, (px, py) => {
      ctx.beginPath();
      ctx.ellipse(px, py, r, r * (0.6 + R() * 0.4), R() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.globalAlpha = 1;
}

// ------------------------------------------------------------------ ground detail (terrain splat)
/** Short lawn seen from standing height: dense blades, tufts, a little clover and dry bits. 4 m tile. */
export function grassDetail(S = 512) {
  return cached('grass' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(11);
    ctx.fillStyle = '#557a2e'; // fresh spring lawn
    ctx.fillRect(0, 0, S, S);
    // soft patches (greener / drier)
    for (let i = 0; i < 90; i++) {
      const x = R() * S, y = R() * S, r = S * (0.03 + R() * 0.07);
      const g = R() < 0.5 ? 'rgba(92,122,50,0.18)' : 'rgba(64,86,36,0.18)';
      wrapped(S, x, y, r, (px, py) => {
        const gr = ctx.createRadialGradient(px, py, 0, px, py, r);
        gr.addColorStop(0, g);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(px - r, py - r, r * 2, r * 2);
      });
    }
    ctx.lineCap = 'round';
    for (let i = 0; i < S * 60; i++) {
      const x = R() * S, y = R() * S, len = S * (0.004 + R() * 0.01), a = -Math.PI / 2 + (R() - 0.5) * 1.6;
      const dry = R() < 0.07;
      ctx.strokeStyle = dry ? hsl(48 + R() * 10, 0.35, 0.42 + R() * 0.15) : hsl(78 + R() * 26, 0.42 + R() * 0.2, 0.22 + R() * 0.2);
      ctx.lineWidth = 0.6 + R() * 1.1;
      wrapped(S, x, y, len, (px, py) => {
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(a) * len, py + Math.sin(a) * len);
        ctx.stroke();
      });
    }
    // clover
    speckle(ctx, S, R, 260, ['#5f8a34', '#6a943a'], 1.2, 2.4, 0.8);
    return finish(c);
  });
}

/** Packed soil / decomposed granite with pebbles. 3 m tile. */
export function dirtDetail(S = 512) {
  return cached('dirt' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(23);
    ctx.fillStyle = '#87765f';
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, R, 900, ['#7a6a54', '#948268', '#6e5f4b', '#9c8b70'], 3, 14, 0.45);
    speckle(ctx, S, R, 5200, ['#5c4f40', '#a89778', '#c2b293', '#4a4036', '#b9a88a'], 0.6, 2.2, 0.9);
    // pebbles with a light top
    for (let i = 0; i < 160; i++) {
      const x = R() * S, y = R() * S, r = 1.2 + R() * 3;
      const l = 0.38 + R() * 0.2;
      wrapped(S, x, y, r, (px, py) => {
        ctx.fillStyle = 'rgba(40,32,26,0.5)';
        ctx.beginPath();
        ctx.ellipse(px + r * 0.25, py + r * 0.3, r, r * 0.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = hsl(32 + R() * 10, 0.12, l);
        ctx.beginPath();
        ctx.ellipse(px, py, r, r * 0.8, R(), 0, Math.PI * 2);
        ctx.fill();
      });
    }
    return finish(c);
  });
}

/** Forest floor: leaf litter, twigs, moss. 3 m tile. */
export function forestDetail(S = 512) {
  return cached('forest' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(37);
    ctx.fillStyle = '#4a3c2a';
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, R, 400, ['#3d5a26', '#4b6a2e'], 6, 22, 0.35); // moss
    for (let i = 0; i < 2600; i++) {
      const x = R() * S, y = R() * S, r = 2.5 + R() * 6;
      const h = 22 + R() * 18, l = 0.13 + R() * 0.2;
      ctx.fillStyle = hsl(h, 0.18 + R() * 0.2, l, 0.95);
      wrapped(S, x, y, r * 1.8, (px, py) => {
        ctx.beginPath();
        ctx.ellipse(px, py, r * 1.7, r * 0.75, R() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    ctx.lineCap = 'round';
    for (let i = 0; i < 120; i++) {
      const x = R() * S, y = R() * S, len = 10 + R() * 30, a = R() * Math.PI * 2;
      ctx.strokeStyle = hsl(28, 0.3, 0.16 + R() * 0.12);
      ctx.lineWidth = 1 + R() * 1.8;
      wrapped(S, x, y, len, (px, py) => {
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(a) * len, py + Math.sin(a) * len);
        ctx.stroke();
      });
    }
    return finish(c);
  });
}

/** Shore riprap / wet mud. 3 m tile. */
export function rockDetail(S = 512) {
  return cached('rock' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(41);
    ctx.fillStyle = '#4b463e';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 150; i++) {
      const x = R() * S, y = R() * S, r = 14 + R() * 26;
      const l = 0.3 + R() * 0.22;
      wrapped(S, x, y, r, (px, py) => {
        ctx.fillStyle = 'rgba(20,18,15,0.7)';
        ctx.beginPath();
        ctx.ellipse(px + 3, py + 4, r, r * 0.75, 0, 0, Math.PI * 2);
        ctx.fill();
        const g = ctx.createLinearGradient(px - r, py - r, px + r, py + r);
        g.addColorStop(0, hsl(35 + R() * 15, 0.08, l + 0.12));
        g.addColorStop(1, hsl(35, 0.08, l - 0.06));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(px, py, r, r * 0.75, R() * 3, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    speckle(ctx, S, R, 2400, ['#2e2a24', '#6b665c', '#5a6b3a'], 0.6, 2.4, 0.6);
    return finish(c);
  });
}

// ------------------------------------------------------------------ walking surfaces
/** Red rubber-granule walking track (Korean park "탄성포장"). 2 m tile. */
export function urethaneTexture(S = 512) {
  return cached('ure' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(5);
    ctx.fillStyle = '#7d4337';
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, R, 600, ['#86493c', '#713c31', '#8e5243'], 6, 24, 0.3);
    speckle(ctx, S, R, 9000, ['#5e3128', '#9a5a4a', '#6b3a2f', '#a8695a', '#3e2520'], 0.6, 1.8, 0.95);
    return finish(c);
  });
}

/** Interlocking concrete pavers, running bond (grey-beige mix). 2 m tile. */
export function paverTexture(S = 512) {
  return cached('paver' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(7);
    ctx.fillStyle = '#4a4744';
    ctx.fillRect(0, 0, S, S);
    const bw = S / 10, bh = S / 20; // 0.2 x 0.1 m blocks
    for (let row = 0; row < 20; row++) {
      for (let col = -1; col < 10; col++) {
        const x = col * bw + (row % 2) * bw * 0.5, y = row * bh;
        const tone = R();
        const base = tone < 0.15 ? [148, 132, 116] : tone < 0.3 ? [112, 108, 104] : [168 + R() * 14, 162 + R() * 12, 152 + R() * 10];
        ctx.fillStyle = `rgb(${base[0] | 0},${base[1] | 0},${base[2] | 0})`;
        ctx.fillRect(x + 1.2, y + 1.2, bw - 2.4, bh - 2.4);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(x + 1.2, y + 1.2, bw - 2.4, 1.5);
      }
    }
    speckle(ctx, S, R, 5000, ['rgba(0,0,0,0.25)', 'rgba(255,255,255,0.18)'], 0.5, 1.4, 0.7);
    // dirt in the joints and wear
    speckle(ctx, S, R, 60, ['rgba(70,60,45,0.12)'], 20, 60, 1);
    return finish(c);
  });
}

/** Granite pavers for the forecourt (big slabs, flamed finish). 2.4 m tile. */
export function graniteTexture(S = 512) {
  return cached('granite' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(9);
    ctx.fillStyle = '#3c3a38';
    ctx.fillRect(0, 0, S, S);
    const n = 4, w = S / n, h = S / (n * 2);
    for (let r = 0; r < n * 2; r++) {
      for (let k = -1; k < n; k++) {
        const x = k * w + (r % 2) * w * 0.5;
        const l = 150 + R() * 22;
        ctx.fillStyle = `rgb(${l | 0},${(l - 4) | 0},${(l - 10) | 0})`;
        ctx.fillRect(x + 1.5, r * h + 1.5, w - 3, h - 3);
      }
    }
    speckle(ctx, S, R, 14000, ['#2a2828', '#d8d4cc', '#8d8780', '#5e5650'], 0.5, 1.3, 0.8);
    return finish(c);
  });
}

/** Weathered timber deck boards across the walking direction, with gaps and screws. 1.6 m tile. */
export function deckTexture(S = 512) {
  return cached('deck' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(13);
    ctx.fillStyle = '#1d1712';
    ctx.fillRect(0, 0, S, S);
    const boards = 11, bh = S / boards;
    for (let b = 0; b < boards; b++) {
      const y = b * bh;
      const l = 0.36 + R() * 0.1, hue = 24 + R() * 8;
      const g = ctx.createLinearGradient(0, y, 0, y + bh);
      g.addColorStop(0, hsl(hue, 0.28, l + 0.04));
      g.addColorStop(1, hsl(hue, 0.28, l - 0.05));
      ctx.fillStyle = g;
      ctx.fillRect(0, y + 2, S, bh - 4);
      // grain
      for (let k = 0; k < 26; k++) {
        ctx.strokeStyle = hsl(hue, 0.25, l - 0.1 + R() * 0.15, 0.35);
        ctx.lineWidth = 0.6 + R();
        const yy = y + 3 + R() * (bh - 6);
        ctx.beginPath();
        ctx.moveTo(0, yy);
        for (let x = 0; x <= S; x += S / 8) ctx.lineTo(x, yy + Math.sin(x * 0.02 + k) * 1.5);
        ctx.stroke();
      }
      // grey weathering
      ctx.fillStyle = 'rgba(160,160,150,0.12)';
      ctx.fillRect(0, y + 2, S, bh - 4);
      // screws over the joists
      for (const x of [S * 0.1, S * 0.6]) {
        ctx.fillStyle = '#2a2622';
        for (const dy of [0.3, 0.7]) {
          ctx.beginPath();
          ctx.arc(x, y + bh * dy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    return finish(c);
  });
}

/** Plaza paving: concentric granite rings and radial joints, drawn once for the whole disc. */
export function plazaTexture(S = 1024, rings = 9) {
  return cached('plaza' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(17);
    const cx = S / 2, rMax = S / 2;
    ctx.fillStyle = '#9b958c';
    ctx.fillRect(0, 0, S, S);
    for (let i = rings; i >= 1; i--) {
      const r0 = (rMax * (i - 1)) / rings, r1 = (rMax * i) / rings;
      const n = Math.max(8, Math.round((2 * Math.PI * r1) / (S * 0.035)));
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
        const dark = i % 3 === 0;
        const l = dark ? 108 + R() * 14 : 166 + R() * 18;
        ctx.fillStyle = `rgb(${l | 0},${(l - 5) | 0},${(l - 12) | 0})`;
        ctx.beginPath();
        ctx.arc(cx, cx, r1 - 1.5, a0 + 0.004, a1 - 0.004);
        ctx.arc(cx, cx, Math.max(0, r0 + 1.5), a1 - 0.004, a0 + 0.004, true);
        ctx.closePath();
        ctx.fill();
      }
    }
    speckle(ctx, S, R, 26000, ['rgba(30,28,26,0.5)', 'rgba(240,236,228,0.45)', 'rgba(120,110,100,0.5)'], 0.5, 1.2, 0.9);
    return finish(c, { repeat: false });
  });
}

/** Asphalt with lane markings across the road (u = across 0..1, v along, 6 m per repeat). */
export function roadTexture(S = 512) {
  return cached('road' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(19);
    ctx.fillStyle = '#3a3a3c';
    ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, R, 9000, ['#2a2a2c', '#4c4c4e', '#5a5a58', '#232325'], 0.5, 1.6, 0.9);
    speckle(ctx, S, R, 40, ['rgba(20,20,22,0.25)'], 20, 60, 1); // patches
    ctx.fillStyle = 'rgba(232,232,226,0.9)';
    ctx.fillRect(S * 0.035, 0, S * 0.012, S); // edge lines
    ctx.fillRect(S * 0.953, 0, S * 0.012, S);
    ctx.fillStyle = 'rgba(236,184,40,0.92)'; // double yellow centre line
    ctx.fillRect(S * 0.488, 0, S * 0.008, S);
    ctx.fillRect(S * 0.504, 0, S * 0.008, S);
    ctx.fillStyle = 'rgba(232,232,226,0.88)'; // dashed lane lines
    for (const u of [0.27, 0.73]) ctx.fillRect(S * u, 0, S * 0.01, S * 0.5);
    return finish(c);
  });
}

// ------------------------------------------------------------------ foliage atlas
/**
 * Tree / shrub atlas: 4 x 3 tiles. Row 0: zelkova, oak, willow, pine. Row 1: metasequoia, ginkgo,
 * azalea, boxwood. Row 2: bark (generic, cherry, pine), flower bed. Leaf tiles are alpha cut-outs of a
 * leaf cluster; bark tiles are opaque and are sampled with fract() (tiling inside the atlas).
 */
export const ATLAS = { cols: 4, rows: 5 };
export const TILE = {
  zelkova: 0, oak: 1, willow: 2, pine: 3, metaseq: 4, ginkgo: 5, azalea: 6, boxwood: 7,
  barkGeneric: 8, barkCherry: 9, barkPine: 10, flowers: 11,
  // 2.9: single sprigs (a twig with its leaves) for the near / mid trees, and one willow strand
  // (stem + narrow leaves, tiles vertically every 0.7 m, 0.2 m wide)
  sprigZelkova: 12, sprigOak: 13, willowStrand: 14, sprigPine: 15,
  sprigMetaseq: 16, sprigGinkgo: 17, sprigAzalea: 18, sprigBoxwood: 19,
};
/** Size of the willow strand tile in metres (u across, v along the strand). */
export const STRAND_TILE = { w: 0.16, h: 0.6 };
export function tileRect(i) {
  const c = i % ATLAS.cols, r = Math.floor(i / ATLAS.cols);
  // three's flipY: canvas row 0 is at the top = v 1
  return [c / ATLAS.cols, 1 - (r + 1) / ATLAS.rows, 1 / ATLAS.cols, 1 / ATLAS.rows];
}

export function foliageAtlas(T = 512) {
  return cached('atlas' + T, () => {
    const gen = atlasSteps(T);
    let r = gen.next();
    while (!r.done) r = gen.next();
    return r.value;
  });
}

/** Same atlas, drawn one tile per slice (no long hitch while the park builds in the background). */
export async function foliageAtlasAsync(T, yieldFrame) {
  if (cache.has('atlas' + T)) return cache.get('atlas' + T);
  const gen = atlasSteps(T);
  let r = gen.next();
  while (!r.done) {
    await yieldFrame();
    r = gen.next();
  }
  cache.set('atlas' + T, r.value);
  return r.value;
}

function* atlasSteps(T) {
  {
    const c = canvas(T * ATLAS.cols, T * ATLAS.rows), ctx = c.getContext('2d');
    const at = (i) => [(i % ATLAS.cols) * T, Math.floor(i / ATLAS.cols) * T];
    const leafCluster = (i, opt) => {
      const [ox, oy] = at(i);
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, T, T);
      ctx.clip();
      opt.draw(ctx, ox, oy, T, rng(100 + i));
      ctx.restore();
    };
    const broadleaf = (hue, sat, light, n, size, elong, seedTw = 0) => (g, ox, oy, S, R) => {
      // twigs
      g.lineCap = 'round';
      for (let k = 0; k < 7 + seedTw; k++) {
        g.strokeStyle = 'rgba(70,52,38,0.9)';
        g.lineWidth = S * 0.006;
        const a = R() * Math.PI * 2;
        g.beginPath();
        g.moveTo(ox + S / 2, oy + S * 0.55);
        g.quadraticCurveTo(ox + S / 2 + Math.cos(a) * S * 0.2, oy + S / 2 + Math.sin(a) * S * 0.15, ox + S / 2 + Math.cos(a) * S * 0.4, oy + S / 2 + Math.sin(a) * S * 0.36);
        g.stroke();
      }
      for (let k = 0; k < n; k++) {
        // denser in the middle, sparse at the rim (round cluster silhouette)
        const rr = Math.sqrt(R()) * 0.44 * S, a = R() * Math.PI * 2;
        const x = ox + S / 2 + Math.cos(a) * rr, y = oy + S / 2 + Math.sin(a) * rr * 0.92;
        const s = size * S * (0.75 + R() * 0.5);
        const l = light + (R() - 0.5) * 0.12 - (rr / S) * 0.06;
        g.save();
        g.translate(x, y);
        g.rotate(R() * Math.PI * 2);
        const gr = g.createLinearGradient(0, -s, 0, s);
        gr.addColorStop(0, hsl(hue + (R() - 0.5) * 12, sat, Math.min(0.75, l + 0.1)));
        gr.addColorStop(1, hsl(hue + (R() - 0.5) * 12, sat, Math.max(0.05, l - 0.08)));
        g.fillStyle = gr;
        g.beginPath();
        g.ellipse(0, 0, s * 0.5 / elong, s, 0, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = hsl(hue, sat * 0.6, Math.max(0.05, l - 0.14), 0.5);
        g.lineWidth = Math.max(0.5, s * 0.05);
        g.beginPath();
        g.moveTo(0, -s * 0.9);
        g.lineTo(0, s * 0.9);
        g.stroke();
        g.restore();
      }
    };
    yield;
    leafCluster(TILE.zelkova, { draw: broadleaf(95, 0.4, 0.28, 900, 0.03, 1.6) });
    yield;
    leafCluster(TILE.oak, { draw: broadleaf(88, 0.36, 0.25, 520, 0.045, 1.3, 3) });
    yield;
    leafCluster(TILE.willow, {
      draw: (g, ox, oy, S, R) => {
        for (let k = 0; k < 22; k++) {
          const x0 = ox + S * (0.08 + R() * 0.84);
          const sway = (R() - 0.5) * S * 0.08;
          g.strokeStyle = 'rgba(96,110,50,0.9)';
          g.lineWidth = S * 0.004;
          g.beginPath();
          g.moveTo(x0, oy);
          g.quadraticCurveTo(x0 + sway, oy + S * 0.5, x0 + sway * 1.6, oy + S * (0.8 + R() * 0.2));
          g.stroke();
          for (let j = 0; j < 46; j++) {
            const t = j / 46;
            const x = x0 + sway * 1.6 * t * t + (R() - 0.5) * S * 0.02, y = oy + t * S * 0.97;
            const s = S * (0.018 + R() * 0.012);
            g.save();
            g.translate(x, y);
            g.rotate((R() - 0.5) * 0.9 + (R() < 0.5 ? 0.35 : -0.35));
            g.fillStyle = hsl(78 + R() * 16, 0.45, 0.33 + R() * 0.16);
            g.beginPath();
            g.ellipse(0, s, s * 0.18, s, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
          }
        }
      },
    });
    yield;
    leafCluster(TILE.pine, {
      draw: (g, ox, oy, S, R) => {
        g.lineCap = 'round';
        for (let k = 0; k < 26; k++) {
          const rr = Math.sqrt(R()) * 0.36 * S, a = R() * Math.PI * 2;
          const cx = ox + S / 2 + Math.cos(a) * rr, cy = oy + S / 2 + Math.sin(a) * rr * 0.7;
          for (let j = 0; j < 70; j++) {
            const b = R() * Math.PI * 2, len = S * (0.05 + R() * 0.05);
            g.strokeStyle = hsl(105 + R() * 25, 0.35, 0.16 + R() * 0.14);
            g.lineWidth = Math.max(0.6, S * 0.0035);
            g.beginPath();
            g.moveTo(cx, cy);
            g.lineTo(cx + Math.cos(b) * len, cy + Math.sin(b) * len * 0.8);
            g.stroke();
          }
        }
      },
    });
    yield;
    leafCluster(TILE.metaseq, {
      draw: (g, ox, oy, S, R) => {
        for (let k = 0; k < 20; k++) {
          const x0 = ox + S * (0.1 + R() * 0.8), y0 = oy + S * (0.1 + R() * 0.8);
          const a = R() * Math.PI * 2, L = S * (0.15 + R() * 0.12);
          g.strokeStyle = 'rgba(80,90,40,0.8)';
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(x0, y0);
          g.lineTo(x0 + Math.cos(a) * L, y0 + Math.sin(a) * L);
          g.stroke();
          for (let j = 0; j < 30; j++) {
            const t = j / 30, s = S * 0.022 * (1 - t * 0.5);
            const px = x0 + Math.cos(a) * L * t, py = y0 + Math.sin(a) * L * t;
            g.fillStyle = hsl(88 + R() * 14, 0.45, 0.34 + R() * 0.12);
            for (const side of [-1, 1]) {
              g.save();
              g.translate(px, py);
              g.rotate(a + side * 1.25);
              g.beginPath();
              g.ellipse(s, 0, s, s * 0.16, 0, 0, Math.PI * 2);
              g.fill();
              g.restore();
            }
          }
        }
      },
    });
    yield;
    leafCluster(TILE.ginkgo, {
      draw: (g, ox, oy, S, R) => {
        for (let k = 0; k < 220; k++) {
          const rr = Math.sqrt(R()) * 0.44 * S, a = R() * Math.PI * 2;
          const x = ox + S / 2 + Math.cos(a) * rr, y = oy + S / 2 + Math.sin(a) * rr;
          const s = S * (0.03 + R() * 0.015);
          g.save();
          g.translate(x, y);
          g.rotate(R() * Math.PI * 2);
          g.fillStyle = hsl(80 + R() * 14, 0.42, 0.33 + R() * 0.12);
          g.beginPath();
          g.moveTo(0, 0);
          g.arc(0, 0, s, -Math.PI * 0.8, -Math.PI * 0.2);
          g.closePath();
          g.fill();
          g.restore();
        }
      },
    });
    yield;
    leafCluster(TILE.azalea, {
      draw: (g, ox, oy, S, R) => {
        broadleaf(100, 0.38, 0.24, 260, 0.032, 1.9)(g, ox, oy, S, R);
        for (let k = 0; k < 120; k++) {
          const rr = Math.sqrt(R()) * 0.42 * S, a = R() * Math.PI * 2;
          const x = ox + S / 2 + Math.cos(a) * rr, y = oy + S / 2 + Math.sin(a) * rr;
          const s = S * (0.022 + R() * 0.01);
          const pink = R() < 0.8;
          for (let p = 0; p < 5; p++) {
            const b = (p / 5) * Math.PI * 2 + R() * 0.3;
            g.fillStyle = pink ? hsl(326 + R() * 10, 0.62, 0.62 + R() * 0.12) : hsl(330, 0.25, 0.9);
            g.beginPath();
            g.ellipse(x + Math.cos(b) * s * 0.6, y + Math.sin(b) * s * 0.6, s * 0.6, s * 0.42, b, 0, Math.PI * 2);
            g.fill();
          }
          g.fillStyle = 'rgba(150,30,80,0.8)';
          g.beginPath();
          g.arc(x, y, s * 0.18, 0, Math.PI * 2);
          g.fill();
        }
      },
    });
    yield;
    leafCluster(TILE.boxwood, { draw: broadleaf(92, 0.4, 0.24, 1300, 0.014, 1.3) });
    // bark tiles (opaque)
    const bark = (i, base, crack, plates, opts = {}) => {
      const [ox, oy] = at(i);
      const R = rng(200 + i);
      ctx.fillStyle = base;
      ctx.fillRect(ox, oy, T, T);
      for (let k = 0; k < 90; k++) {
        const x = ox + R() * T, w = T * (0.01 + R() * 0.025);
        ctx.strokeStyle = crack;
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(x, oy);
        let xx = x;
        for (let y = 0; y <= T; y += T / 12) {
          xx += (R() - 0.5) * T * 0.03;
          ctx.lineTo(xx, oy + y);
        }
        ctx.stroke();
      }
      for (let k = 0; k < plates; k++) {
        ctx.fillStyle = opts.plate || 'rgba(255,255,255,0.08)';
        const x = ox + R() * T, y = oy + R() * T;
        ctx.fillRect(x, y, T * (0.04 + R() * 0.06), T * (0.05 + R() * 0.12));
      }
      if (opts.lenticels) {
        for (let k = 0; k < 140; k++) {
          ctx.fillStyle = 'rgba(190,170,150,0.35)';
          ctx.fillRect(ox + R() * T, oy + R() * T, T * (0.03 + R() * 0.05), T * 0.006);
        }
      }
    };
    yield;
    bark(TILE.barkGeneric, '#8a7f72', 'rgba(52,44,38,0.8)', 70);
    yield;
    bark(TILE.barkCherry, '#5e4640', 'rgba(30,22,20,0.6)', 20, { lenticels: true });
    yield;
    bark(TILE.barkPine, '#8a5a3c', 'rgba(40,26,20,0.85)', 120, { plate: 'rgba(200,120,80,0.22)' });
    // flower bed tile: low mixed flowers on transparent
    yield;
    leafCluster(TILE.flowers, {
      draw: (g, ox, oy, S, R) => {
        for (let k = 0; k < 340; k++) {
          const x = ox + R() * S, y = oy + S * (0.25 + R() * 0.75);
          g.strokeStyle = hsl(95, 0.4, 0.25);
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(x, oy + S);
          g.lineTo(x + (R() - 0.5) * 6, y);
          g.stroke();
          const s = S * (0.012 + R() * 0.012);
          const pal = [[338, 0.7, 0.62], [48, 0.85, 0.58], [8, 0.75, 0.55], [280, 0.45, 0.7], [0, 0, 0.94]][(R() * 5) | 0];
          g.fillStyle = hsl(pal[0] + (R() - 0.5) * 10, pal[1], pal[2]);
          g.beginPath();
          g.arc(x, y, s, 0, Math.PI * 2);
          g.fill();
        }
      },
    });
    // ---- 2.9 sprigs: one twig, base at the bottom of the tile, tip at the top
    const sprig = (i, draw) => {
      const [ox, oy] = at(i);
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, T, T);
      ctx.clip();
      draw(ctx, ox, oy, T, rng(300 + i));
      ctx.restore();
    };
    const stem = (g, ox, oy, S, R, bend, width, col) => {
      const x0 = ox + S * 0.5, x1 = ox + S * (0.5 + bend);
      g.strokeStyle = col;
      g.lineCap = 'round';
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(x0, oy + S * 0.99);
      g.quadraticCurveTo(x0 + (x1 - x0) * 0.2, oy + S * 0.5, x1, oy + S * 0.05);
      g.stroke();
      // point on the stem at t (0 base .. 1 tip) and its direction
      return (t) => {
        const u = 1 - t;
        const cx = x0 + (x1 - x0) * 0.2;
        const x = u * u * x0 + 2 * u * t * cx + t * t * x1;
        const y = u * u * (oy + S * 0.99) + 2 * u * t * (oy + S * 0.5) + t * t * (oy + S * 0.05);
        const dx = 2 * u * (cx - x0) + 2 * t * (x1 - cx), dy = 2 * u * (S * 0.5 - S * 0.99) + 2 * t * (S * 0.05 - S * 0.5);
        return [x, y, Math.atan2(dy, dx)];
      };
    };
    // one leaf along +x from the origin: ovate, pointed; lobed = oak outline
    const leaf = (g, L, W, base, tip, R, lobed = false, minW = 0.6) => { // minW: thinnest line (canvas units)
      g.beginPath();
      if (lobed) {
        const n = 26;
        g.moveTo(0, 0);
        for (let k = 1; k <= n; k++) {
          const x = (k / n) * L, sn = Math.pow(Math.sin((Math.PI * k) / n), 0.75) * (1 + 0.32 * Math.sin((k / n) * Math.PI * 7));
          g.lineTo(x, -W * sn);
        }
        for (let k = n; k >= 0; k--) {
          const x = (k / n) * L, sn = Math.pow(Math.sin((Math.PI * k) / n), 0.75) * (1 + 0.32 * Math.sin((k / n) * Math.PI * 7 + 0.6));
          g.lineTo(x, W * sn);
        }
      } else {
        g.moveTo(0, 0);
        g.bezierCurveTo(L * 0.22, -W * 1.05, L * 0.68, -W * 0.8, L, 0);
        g.bezierCurveTo(L * 0.68, W * 0.8, L * 0.22, W * 1.05, 0, 0);
      }
      const gr = g.createLinearGradient(0, 0, L, 0);
      gr.addColorStop(0, base);
      gr.addColorStop(1, tip);
      g.fillStyle = gr;
      g.fill();
      // midrib and a few side veins
      g.strokeStyle = 'rgba(210,220,150,0.35)';
      g.lineWidth = Math.max(minW, W * 0.08);
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(L * 0.94, 0);
      g.stroke();
      g.strokeStyle = 'rgba(20,35,10,0.22)';
      g.lineWidth = Math.max(minW * 0.7, W * 0.05);
      for (let k = 1; k < 5; k++) {
        const x = (k / 5) * L * 0.85;
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x + L * 0.12, -W * 0.6);
        g.moveTo(x, 0);
        g.lineTo(x + L * 0.12, W * 0.6);
        g.stroke();
      }
    };
    // broadleaf spray: a twig with side twigs, alternate leaves along all of them (fills an oval)
    const twigLeaves = (g, S, R, x0, y0, a0, len, n, leafLen, wid, hue, sat, light, lobed, terminal) => {
      const x1 = x0 + Math.cos(a0) * len, y1 = y0 + Math.sin(a0) * len;
      g.strokeStyle = 'rgba(88,66,46,1)';
      g.lineWidth = Math.max(0.8, S * 0.007);
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x1, y1);
      g.stroke();
      for (let k = 0; k <= n; k++) {
        const last = k === n;
        if (last && !terminal) break;
        const t = last ? 1 : 0.15 + (k / n) * 0.8;
        const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
        const side = k % 2 ? 1 : -1;
        const L = S * leafLen * (last ? 0.9 : 1 - 0.25 * t) * (0.8 + R() * 0.4);
        const W = L * wid * (0.85 + R() * 0.3);
        const ang = last ? a0 : a0 + side * (0.55 + R() * 0.55);
        const under = R() < 0.1; // a few leaves turn their paler underside
        const l = light + (R() - 0.5) * 0.06 + (under ? 0.07 : 0); // (quality fix: calmer, less speckle)
        const h = hue + (R() - 0.5) * 8;
        g.save();
        g.translate(x, y);
        g.rotate(ang);
        g.strokeStyle = 'rgba(90,80,40,1)';
        g.lineWidth = Math.max(0.6, S * 0.005);
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(L * 0.08, 0);
        g.stroke();
        g.translate(L * 0.07, 0);
        leaf(g, L, W * 0.5, hsl(h, sat * (under ? 0.6 : 1), Math.max(0.06, l - 0.08)), hsl(h + 6, sat * (under ? 0.6 : 1), Math.min(0.7, l + 0.07)), R, lobed);
        g.restore();
      }
    };
    const broadSprig = (hue, sat, light, perTwig, leafLen, wid, lobed = false, twigs = 4) => (g, ox, oy, S, R) => {
      const at2 = stem(g, ox, oy, S, R, (R() - 0.5) * 0.08, Math.max(1, S * 0.012), 'rgba(84,62,44,1)');
      // side twigs first (behind), then the main twig's own leaves
      for (let k = 0; k < twigs; k++) {
        const t = 0.18 + (k / twigs) * 0.55 + R() * 0.06;
        const [x, y, a] = at2(t);
        const side = k % 2 ? 1 : -1;
        twigLeaves(g, S, R, x, y, a + side * (0.55 + R() * 0.3), S * (0.3 + R() * 0.12) * (1 - 0.35 * t), perTwig, leafLen * 0.85, wid, hue, sat, light, lobed, true);
      }
      const [xb, yb] = at2(0.12), [xt, yt] = at2(1);
      twigLeaves(g, S, R, xb, yb, Math.atan2(yt - yb, xt - xb), Math.hypot(xt - xb, yt - yb), perTwig + 3, leafLen, wid, hue, sat, light, lobed, true);
    };
    yield;
    sprig(TILE.sprigZelkova, broadSprig(94, 0.5, 0.33, 4, 0.31, 0.46, false, 4)); // fewer, larger, overlapping leaves
    yield;
    sprig(TILE.sprigOak, broadSprig(90, 0.46, 0.3, 3, 0.38, 0.58, true, 3));
    yield;
    // willow strand: 0.2 m x 0.7 m, tiles along v (leaves drawn again one tile up / down)
    sprig(TILE.willowStrand, (g, ox, oy, S, R) => {
      // three thin hanging twigs side by side (one ribbon = a small bundle of strands)
      const sx = S / STRAND_TILE.w, sy = S / STRAND_TILE.h;
      for (const fx of [0.2, 0.5, 0.8]) {
        const cx = ox + S * (fx + (R() - 0.5) * 0.05);
        const wob = (R() - 0.5) * S * 0.03;
        g.strokeStyle = 'rgba(112,110,60,1)';
        g.lineWidth = Math.max(1, S * 0.008);
        g.beginPath();
        g.moveTo(cx, oy);
        g.quadraticCurveTo(cx + wob, oy + S * 0.5, cx, oy + S);
        g.stroke();
        const n = 22;
        const shift = R();
        for (let k = 0; k < n; k++) {
          const y = oy + S * (((k + shift + R() * 0.35) / n) % 1);
          const side = k % 2 ? 1 : -1;
          const L = 0.06 + R() * 0.035, W = L * (0.13 + R() * 0.04);
          // leaves hang towards the strand tip (canvas up = further along the strand); angles in metres
          const ang = -Math.PI / 2 + side * (0.18 + R() * 0.32);
          const col0 = hsl(70 + R() * 18, 0.48, 0.28 + R() * 0.1), col1 = hsl(78 + R() * 16, 0.5, 0.4 + R() * 0.12);
          for (const dy of [-S, 0, S]) {
            if (y + dy < oy - S * 0.25 || y + dy > oy + S * 1.25) continue;
            g.save();
            g.translate(cx, y + dy);
            g.scale(sx, sy);
            g.rotate(ang);
            leaf(g, L, W * 0.5, col0, col1, R, false, 0); // (the canvas is in metres here)
            g.restore();
          }
        }
      }
    });
    yield;
    sprig(TILE.sprigPine, (g, ox, oy, S, R) => {
      const at2 = stem(g, ox, oy, S, R, (R() - 0.5) * 0.08, Math.max(1, S * 0.016), 'rgba(96,64,40,1)');
      g.lineCap = 'round';
      for (let k = 0; k < 80; k++) {
        const t = 0.04 + (k / 80) * 0.96;
        const [x, y, a] = at2(t);
        for (const side of [-1, 1]) {
          const L = S * (0.2 + R() * 0.1) * (1 - 0.25 * t);
          const b = a + side * (0.35 + R() * 0.5);
          g.strokeStyle = hsl(118 + R() * 22, 0.34, 0.16 + R() * 0.13);
          g.lineWidth = Math.max(0.7, S * 0.0055);
          g.beginPath();
          g.moveTo(x, y);
          g.quadraticCurveTo(x + Math.cos(b) * L * 0.5, y + Math.sin(b) * L * 0.5, x + Math.cos(b + side * 0.12) * L, y + Math.sin(b + side * 0.12) * L);
          g.stroke();
        }
      }
    });
    yield;
    sprig(TILE.sprigMetaseq, (g, ox, oy, S, R) => {
      const at2 = stem(g, ox, oy, S, R, (R() - 0.5) * 0.06, Math.max(1, S * 0.01), 'rgba(110,90,50,1)');
      for (let k = 0; k < 14; k++) {
        const t = 0.08 + (k / 14) * 0.88;
        const [x, y, a] = at2(t);
        const side = k % 2 ? 1 : -1;
        const b = a + side * (0.75 + R() * 0.25), L = S * 0.4 * (1 - 0.45 * t);
        g.strokeStyle = 'rgba(110,100,52,1)';
        g.lineWidth = Math.max(0.6, S * 0.005);
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + Math.cos(b) * L, y + Math.sin(b) * L);
        g.stroke();
        for (let j = 1; j < 14; j++) {
          const u = j / 14, px = x + Math.cos(b) * L * u, py = y + Math.sin(b) * L * u, s2 = S * 0.03 * (1 - u * 0.5);
          g.fillStyle = hsl(92 + R() * 14, 0.46, 0.33 + R() * 0.12);
          for (const sd of [-1, 1]) {
            g.save();
            g.translate(px, py);
            g.rotate(b + sd * 1.35);
            g.beginPath();
            g.ellipse(s2, 0, s2, s2 * 0.17, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
          }
        }
      }
    });
    yield;
    sprig(TILE.sprigGinkgo, (g, ox, oy, S, R) => {
      const at2 = stem(g, ox, oy, S, R, (R() - 0.5) * 0.1, Math.max(1, S * 0.016), 'rgba(110,92,70,1)');
      for (let k = 0; k < 9; k++) {
        const t = 0.15 + (k / 9) * 0.85;
        const [x, y] = at2(t);
        for (let j = 0; j < 5; j++) {
          const b = -Math.PI / 2 + (R() - 0.5) * 2.9, L = S * (0.12 + R() * 0.07), r2 = S * (0.085 + R() * 0.035);
          const ex = x + Math.cos(b) * L, ey = y + Math.sin(b) * L;
          g.strokeStyle = 'rgba(110,120,50,1)';
          g.lineWidth = Math.max(0.6, S * 0.004);
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(ex, ey);
          g.stroke();
          g.fillStyle = hsl(78 + R() * 14, 0.45, 0.34 + R() * 0.12);
          g.beginPath();
          g.moveTo(ex, ey);
          g.arc(ex, ey, r2, b - 0.75, b - 0.06);
          g.lineTo(ex + Math.cos(b) * r2 * 0.6, ey + Math.sin(b) * r2 * 0.6); // the notch in the fan
          g.arc(ex, ey, r2, b + 0.06, b + 0.75);
          g.closePath();
          g.fill();
        }
      }
    });
    yield;
    sprig(TILE.sprigAzalea, (g, ox, oy, S, R) => {
      broadSprig(102, 0.38, 0.25, 4, 0.22, 0.46, false, 4)(g, ox, oy, S, R);
      for (let k = 0; k < 3; k++) {
        const x = ox + S * (0.3 + R() * 0.4), y = oy + S * (0.1 + R() * 0.35), s2 = S * (0.07 + R() * 0.03);
        for (let p = 0; p < 5; p++) {
          const b = (p / 5) * Math.PI * 2 + R() * 0.3;
          g.fillStyle = hsl(326 + R() * 10, 0.6, 0.62 + R() * 0.1);
          g.beginPath();
          g.ellipse(x + Math.cos(b) * s2 * 0.55, y + Math.sin(b) * s2 * 0.55, s2 * 0.6, s2 * 0.42, b, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = 'rgba(150,30,80,0.9)';
        g.beginPath();
        g.arc(x, y, s2 * 0.16, 0, Math.PI * 2);
        g.fill();
      }
    });
    yield;
    sprig(TILE.sprigBoxwood, (g, ox, oy, S, R) => {
      const at2 = stem(g, ox, oy, S, R, (R() - 0.5) * 0.1, Math.max(1, S * 0.01), 'rgba(110,100,60,1)');
      for (let k = 0; k < 18; k++) {
        const t = 0.06 + (k / 18) * 0.92;
        const [x, y, a] = at2(t);
        for (const side of [-1, 1]) {
          const L = S * (0.12 + R() * 0.04), b = a + side * (0.9 + R() * 0.4);
          g.save();
          g.translate(x, y);
          g.rotate(b);
          leaf(g, L, L * 0.3, hsl(98 + R() * 10, 0.42, 0.2 + R() * 0.08), hsl(96, 0.45, 0.3 + R() * 0.1), R);
          g.restore();
        }
      }
    });
    // 2.9: alpha-coverage mipmaps: each mip keeps the share of each tile that passes the alpha test,
    // so leaves don't thin out or break into dots further away; colour is alpha-weighted (no dark rims)
    const levels = yield* coverageMips(c, ATLAS.cols, ATLAS.rows, 0.42);
    const tex = finish(c, { repeat: false });
    tex.premultiplyAlpha = false;
    tex.mipmaps = levels;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    return tex;
  }
}

function* coverageMips(c, cols, rows, thr) {
  const ctx = c.getContext('2d');
  const img0 = ctx.getImageData(0, 0, c.width, c.height);
  // fill the colour of see-through texels from opaque neighbours (2 rings)
  const W = img0.width, H = img0.height, d = img0.data;
  let mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = d[i * 4 + 3] > 24 ? 1 : 0;
  for (let pass = 0; pass < 2; pass++) {
    const next = mask.slice();
    for (let y = 0; y < H; y++) {
      if (y % 192 === 191) yield; // keep each slice short while the park builds in the background
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (mask[i]) continue;
        let r = 0, g = 0, b = 0, n = 0;
        if (x > 0 && mask[i - 1]) { r += d[i * 4 - 4]; g += d[i * 4 - 3]; b += d[i * 4 - 2]; n++; }
        if (x < W - 1 && mask[i + 1]) { r += d[i * 4 + 4]; g += d[i * 4 + 5]; b += d[i * 4 + 6]; n++; }
        if (y > 0 && mask[i - W]) { const j = (i - W) * 4; r += d[j]; g += d[j + 1]; b += d[j + 2]; n++; }
        if (y < H - 1 && mask[i + W]) { const j = (i + W) * 4; r += d[j]; g += d[j + 1]; b += d[j + 2]; n++; }
        if (n) {
          d[i * 4] = r / n;
          d[i * 4 + 1] = g / n;
          d[i * 4 + 2] = b / n;
          next[i] = 1;
        }
      }
    }
    mask = next;
  }
  const coverage = (img, tx, ty, s) => {
    const tw = img.width / cols, th = img.height / rows, a = img.data, lim = thr * 255;
    let n = 0;
    for (let y = ty * th; y < (ty + 1) * th; y++) for (let x = tx * tw, i = (y * img.width + x) * 4 + 3; x < (tx + 1) * tw; x++, i += 4) if (a[i] * s > lim) n++;
    return n / (tw * th);
  };
  const ref = [];
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) ref.push(coverage(img0, tx, ty, 1));
  const levels = [img0];
  let cur = img0;
  while (cur.width / cols >= 8 && cur.height / rows >= 8 && cur.width % 2 === 0 && cur.height % 2 === 0) {
    const w = cur.width / 2, h = cur.height / 2, src = cur.data;
    const out = new ImageData(w, h), o = out.data;
    for (let y = 0; y < h; y++) {
      if (y % 256 === 255) yield;
      for (let x = 0; x < w; x++) {
        const i0 = ((2 * y) * cur.width + 2 * x) * 4, i1 = i0 + 4, i2 = i0 + cur.width * 4, i3 = i2 + 4;
        const a0 = src[i0 + 3], a1 = src[i1 + 3], a2 = src[i2 + 3], a3 = src[i3 + 3];
        const as = a0 + a1 + a2 + a3, j = (y * w + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          o[j + ch] = as > 0
            ? (src[i0 + ch] * a0 + src[i1 + ch] * a1 + src[i2 + ch] * a2 + src[i3 + ch] * a3) / as
            : (src[i0 + ch] + src[i1 + ch] + src[i2 + ch] + src[i3 + ch]) / 4;
        }
        o[j + 3] = as / 4;
      }
    }
    // per tile: scale alpha until the tested share matches level 0
    for (let ty = 0; ty < rows; ty++) {
      yield;
      for (let tx = 0; tx < cols; tx++) {
        const want = ref[ty * cols + tx];
        if (want >= 0.999 || coverage(out, tx, ty, 1) >= want) continue;
        let lo = 1, hi = 8;
        for (let it = 0; it < 10; it++) {
          const mid = (lo + hi) / 2;
          if (coverage(out, tx, ty, mid) < want) lo = mid;
          else hi = mid;
        }
        const tw = w / cols, th = h / rows;
        for (let y = ty * th; y < (ty + 1) * th; y++) for (let x = tx * tw, i = (y * w + x) * 4 + 3; x < (tx + 1) * tw; x++, i += 4) o[i] = Math.min(255, o[i] * hi);
      }
    }
    levels.push(out);
    cur = out;
    yield;
  }
  return levels;
}

// ------------------------------------------------------------------ buildings
/** Apartment facade: one floor per 1/floors of v, balconies + windows; night lights in .emissive. */
export function apartmentTextures(seed = 1) {
  return cached('apt' + seed, () => {
    const W = 512, H = 1024, R = rng(seed);
    const c = canvas(W, H), ctx = c.getContext('2d');
    const e = canvas(W, H), ex = e.getContext('2d');
    ctx.fillStyle = '#e6e1d8';
    ctx.fillRect(0, 0, W, H);
    ex.fillStyle = '#000';
    ex.fillRect(0, 0, W, H);
    const floors = 16, units = 4, fh = H / floors, uw = W / units;
    for (let f = 0; f < floors; f++) {
      const y = f * fh;
      ctx.fillStyle = '#cfc8bc';
      ctx.fillRect(0, y + fh - 6, W, 6); // slab line
      for (let u = 0; u < units; u++) {
        const x = u * uw;
        // balcony glass band
        ctx.fillStyle = '#5d6d78';
        ctx.fillRect(x + 8, y + 10, uw - 16, fh - 22);
        ctx.fillStyle = 'rgba(200,215,225,0.35)';
        ctx.fillRect(x + 8, y + 10, uw - 16, (fh - 22) * 0.4);
        ctx.fillStyle = '#d9d3c9';
        ctx.fillRect(x + 8, y + fh - 26, uw - 16, 14); // balcony rail
        ctx.fillStyle = '#c2bbb0';
        ctx.fillRect(x + uw * 0.5 - 2, y + 10, 4, fh - 22);
        if (R() < 0.42) {
          const warm = R() < 0.75;
          ex.fillStyle = warm ? `rgba(255,${(190 + R() * 30) | 0},${(120 + R() * 40) | 0},1)` : 'rgba(210,230,255,1)';
          ex.fillRect(x + 10, y + 12, uw - 20, fh - 40);
        }
      }
    }
    return { map: finish(c, { repeat: false }), emissive: finish(e, { repeat: false }) };
  });
}

/** Shop-row facade for low commercial buildings: signs, glass, awnings. */
export function shopFacadeTexture(signs, seed = 3) {
  return cached('shop' + seed, () => {
    const W = 1024, H = 512, R = rng(seed);
    const c = canvas(W, H), ctx = c.getContext('2d');
    const e = canvas(W, H), ex = e.getContext('2d');
    ctx.fillStyle = '#b9b2a6';
    ctx.fillRect(0, 0, W, H);
    ex.fillStyle = '#000';
    ex.fillRect(0, 0, W, H);
    const n = signs.length, sw = W / n;
    // upper floor windows
    for (let k = 0; k < n * 3; k++) {
      const x = (k * W) / (n * 3);
      ctx.fillStyle = '#4a5560';
      ctx.fillRect(x + 10, 30, W / (n * 3) - 20, 120);
      ctx.fillStyle = 'rgba(190,205,215,0.3)';
      ctx.fillRect(x + 10, 30, W / (n * 3) - 20, 40);
      if (R() < 0.35) {
        ex.fillStyle = 'rgba(255,220,170,1)';
        ex.fillRect(x + 12, 32, W / (n * 3) - 24, 116);
      }
    }
    signs.forEach((s, i) => {
      const x = i * sw;
      ctx.fillStyle = s.bg;
      ctx.fillRect(x + 6, 190, sw - 12, 70);
      ctx.fillStyle = s.fg;
      ctx.font = `800 ${Math.round(46 * Math.min(1, 6 / s.text.length))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(s.text, x + sw / 2, 226);
      ex.fillStyle = s.fg;
      ex.font = ctx.font;
      ex.textAlign = 'center';
      ex.textBaseline = 'middle';
      ex.fillText(s.text, x + sw / 2, 226);
      // shop glass
      const g = ctx.createLinearGradient(0, 280, 0, H);
      g.addColorStop(0, '#3e4a52');
      g.addColorStop(1, '#2a3036');
      ctx.fillStyle = g;
      ctx.fillRect(x + 10, 280, sw - 20, H - 290);
      ctx.fillStyle = 'rgba(220,230,235,0.18)';
      ctx.fillRect(x + 10, 280, (sw - 20) * 0.35, H - 290);
      ex.fillStyle = 'rgba(255,236,200,0.85)';
      ex.fillRect(x + 12, 284, sw - 24, H - 296);
      ctx.fillStyle = '#5a5550';
      ctx.fillRect(x + sw / 2 - 3, 280, 6, H - 290);
    });
    return { map: finish(c, { repeat: false }), emissive: finish(e, { repeat: false }) };
  });
}

/** Exterior wall of the arcade building: beige porcelain tiles. 3 m tile. */
export function exteriorTileTexture(S = 512) {
  return cached('ext' + S, () => {
    const c = canvas(S), ctx = c.getContext('2d'), R = rng(29);
    ctx.fillStyle = '#8f877c';
    ctx.fillRect(0, 0, S, S);
    const n = 5, w = S / n, h = S / (n * 2);
    for (let r = 0; r < n * 2; r++) {
      for (let k = 0; k < n; k++) {
        const l = 196 + R() * 14;
        ctx.fillStyle = `rgb(${l | 0},${(l - 8) | 0},${(l - 20) | 0})`;
        ctx.fillRect(k * w + 1.5, r * h + 1.5, w - 3, h - 3);
      }
    }
    speckle(ctx, S, R, 30, ['rgba(80,70,60,0.08)'], 30, 90, 1); // grime
    return finish(c);
  });
}

/** Tileable water ripple normal map (RG = slope), computed from summed noise octaves. */
export function waterNormalTexture(S = 256, seed = 1) {
  return cached('wn' + S + ':' + seed, () => {
    const R = rng(seed);
    const h = new Float32Array(S * S);
    // sum of random periodic waves: exactly tileable
    for (let w = 0; w < 48; w++) {
      const kx = Math.round((R() - 0.5) * 2 * (2 + w * 0.5)), ky = Math.round((R() - 0.5) * 2 * (2 + w * 0.5));
      if (kx === 0 && ky === 0) continue;
      const amp = 1 / Math.hypot(kx, ky), ph = R() * Math.PI * 2;
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) h[y * S + x] += amp * Math.sin(((kx * x + ky * y) / S) * Math.PI * 2 + ph);
      }
    }
    const data = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = h[y * S + ((x + 1) % S)] - h[y * S + ((x - 1 + S) % S)];
        const dy = h[((y + 1) % S) * S + x] - h[((y - 1 + S) % S) * S + x];
        const nx = -dx * 2.2, ny = -dy * 2.2, nz = 1;
        const l = Math.hypot(nx, ny, nz);
        const i = (y * S + x) * 4;
        data[i] = ((nx / l) * 0.5 + 0.5) * 255;
        data[i + 1] = ((ny / l) * 0.5 + 0.5) * 255;
        data[i + 2] = ((nz / l) * 0.5 + 0.5) * 255;
        data[i + 3] = 255;
      }
    }
    const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  });
}

/** Soft round particle sprite (fountain spray). */
export function sprayTexture() {
  return cached('spray', () => {
    const S = 64, c = canvas(S), ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(235,245,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    return finish(c, { repeat: false, srgb: true });
  });
}

/** Park entrance sign / map board, drawn from the layout itself. */
export function signTexture(title, sub) {
  return cached('sign:' + title, () => {
    const W = 1024, H = 384, c = canvas(W, H), ctx = c.getContext('2d');
    ctx.fillStyle = '#2f3a2c';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#c9b98a';
    ctx.lineWidth = 8;
    ctx.strokeRect(14, 14, W - 28, H - 28);
    ctx.fillStyle = '#efe6cc';
    ctx.textAlign = 'center';
    ctx.font = '800 120px sans-serif';
    ctx.fillText(title, W / 2, 170);
    ctx.font = '600 52px sans-serif';
    ctx.fillStyle = '#c9b98a';
    ctx.fillText(sub, W / 2, 285);
    return finish(c, { repeat: false });
  });
}
