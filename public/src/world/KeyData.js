import * as THREE from 'three';

/**
 * Key catalog for the key machine and the MINI BOX reward lockers.
 *
 * A key prize is a pink lattice cube with its number written on it and a key
 * tied to it with a plastic loop (like the real machines). Key number N opens
 * locker N. Every key has its own design: grade (cube + metal colour), bow
 * shape and an enamel colour on the bow.
 */
export const KEY_GRADES = {
  N: { name: '일반', css: '#ff8fc0', cube: 0xff8fc0, metal: 0xdfe3ea, stars: 1, weight: 1.0 },
  R: { name: '고급', css: '#ffd23f', cube: 0xffd23f, metal: 0xe0b45a, stars: 2, weight: 0.55 },
  SR: { name: '희귀', css: '#b07cff', cube: 0xa070ff, metal: 0xffcf4a, stars: 3, weight: 0.25 },
  SSR: { name: '전설', css: '#ffd77a', cube: 0x24202c, metal: 0xffa6c9, stars: 4, weight: 0.12 },
};
export const GRADE_ORDER = ['N', 'R', 'SR', 'SSR'];

export const KEY_SHAPES = ['round', 'square', 'heart', 'star', 'clover', 'crown'];
const SHAPE_NAMES = { round: '동그라미', square: '네모', heart: '하트', star: '별', clover: '클로버', crown: '왕관' };
const ENAMEL = [
  0xff5f8f, 0x4fc3ff, 0x7cff9a, 0xffb347, 0xc77dff, 0xff6f61, 0x40e0d0, 0xffe66d,
  0x9b5de5, 0x00bbf9, 0xf15bb5, 0x00f5d4, 0xfee440, 0xff4d6d, 0x80ffdb, 0xffffff,
];

function gradeOf(n) {
  if (n <= 8) return 'N';
  if (n <= 12) return 'R';
  if (n <= 15) return 'SR';
  return 'SSR';
}

/** 16 keys, numbered 1-16 (= locker numbers). */
export const KEYS = Array.from({ length: 16 }, (_, i) => {
  const number = i + 1;
  const grade = gradeOf(number);
  const shape = KEY_SHAPES[(number * 5) % KEY_SHAPES.length];
  const g = KEY_GRADES[grade];
  return {
    number,
    grade,
    shape,
    serial: `KEY-${String(number).padStart(2, '0')}`,
    name: `${number}번 ${SHAPE_NAMES[shape]} 열쇠`,
    cube: g.cube,
    metal: g.metal,
    enamel: ENAMEL[i],
  };
});
export const keyByNumber = (n) => KEYS[n - 1];

/** Weighted pick for spawning (rarer grades show up less often in the machine). */
export function pickKey(rand = Math.random) {
  const total = KEYS.reduce((s, k) => s + KEY_GRADES[k.grade].weight, 0);
  let r = rand() * total;
  for (const k of KEYS) {
    r -= KEY_GRADES[k.grade].weight;
    if (r <= 0) return k;
  }
  return KEYS[0];
}

// ---------------------------------------------------------------------------
// Locker rewards. #1-12 are normal reward boxes, #13-16 rare ones.
// kind: coins | plush (collection) | gift (collection) | special (reward book)
// ---------------------------------------------------------------------------
export const SPECIALS = {
  trophy: { name: '골드 클로 트로피', emoji: '🏆' },
  crystal: { name: '크리스탈 집게 피규어', emoji: '💎' },
  neon: { name: '네온 미니 머신', emoji: '🕹️' },
  crown: { name: '왕관 몽글이', emoji: '👑' },
};
export const SPECIAL_KEYS = Object.keys(SPECIALS);

export const LOCKER_REWARDS = {
  1: { kind: 'coins', coins: 8, name: '작은 코인 주머니', emoji: '👛' },
  2: { kind: 'plush', plush: 'bear', coins: 2, name: '곰인형', emoji: '🧸' },
  3: { kind: 'coins', coins: 10, name: '코인 주머니', emoji: '👛' },
  4: { kind: 'plush', plush: 'rabbit', coins: 2, name: '토끼인형', emoji: '🐰' },
  5: { kind: 'coins', coins: 12, name: '코인 주머니', emoji: '👛' },
  6: { kind: 'plush', plush: 'cat', coins: 2, name: '고양이인형', emoji: '🐱' },
  7: { kind: 'coins', coins: 14, name: '코인 주머니', emoji: '👛' },
  8: { kind: 'plush', plush: 'penguin', coins: 2, name: '펭귄인형', emoji: '🐧' },
  9: { kind: 'gift', coins: 15, name: '선물 상자', emoji: '🎁' },
  10: { kind: 'coins', coins: 20, name: '큰 코인 주머니', emoji: '💰' },
  11: { kind: 'plush', plush: 'mong', coins: 10, name: '몽글이 (캐릭터)', emoji: '🌟' },
  12: { kind: 'coins', coins: 25, name: '큰 코인 주머니', emoji: '💰' },
  13: { kind: 'special', special: 'trophy', coins: 40, name: SPECIALS.trophy.name, emoji: SPECIALS.trophy.emoji },
  14: { kind: 'special', special: 'crystal', coins: 40, name: SPECIALS.crystal.name, emoji: SPECIALS.crystal.emoji },
  15: { kind: 'special', special: 'neon', coins: 50, name: SPECIALS.neon.name, emoji: SPECIALS.neon.emoji },
  16: { kind: 'special', special: 'crown', coins: 100, name: SPECIALS.crown.name, emoji: SPECIALS.crown.emoji },
};
export const isRareLocker = (n) => n >= 13;

// ---------------------------------------------------------------------------
// 2D drawings: bow outlines (for the 3D extrusion and the UI icons)
// ---------------------------------------------------------------------------
/** Bow outline as a THREE.Shape in key units (metres), centred on (0,0), ~2.4 cm wide. */
export function bowShape(shape) {
  const s = new THREE.Shape();
  const r = 0.012;
  switch (shape) {
    case 'square':
      s.moveTo(-r, -r);
      s.lineTo(r, -r);
      s.lineTo(r, r);
      s.lineTo(-r, r);
      s.lineTo(-r, -r);
      break;
    case 'heart':
      s.moveTo(0, -r * 1.05);
      s.bezierCurveTo(r * 1.6, -r * 0.1, r * 0.9, r * 1.25, 0, r * 0.45);
      s.bezierCurveTo(-r * 0.9, r * 1.25, -r * 1.6, -r * 0.1, 0, -r * 1.05);
      break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const a = Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? r * 0.5 : r * 1.12;
        const x = Math.cos(a) * rr;
        const y = Math.sin(a) * rr;
        if (i === 0) s.moveTo(x, y);
        else s.lineTo(x, y);
      }
      s.closePath();
      break;
    case 'clover':
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        const cx = Math.cos(a) * r * 0.5;
        const cy = Math.sin(a) * r * 0.5;
        s.absarc(cx, cy, r * 0.55, a - Math.PI * 0.75, a + Math.PI * 0.75, false);
      }
      s.closePath();
      break;
    case 'crown':
      s.moveTo(-r, -r * 0.8);
      s.lineTo(r, -r * 0.8);
      s.lineTo(r * 1.05, r * 0.9);
      s.lineTo(r * 0.5, r * 0.2);
      s.lineTo(0, r * 1.1);
      s.lineTo(-r * 0.5, r * 0.2);
      s.lineTo(-r * 1.05, r * 0.9);
      s.closePath();
      break;
    default: // round
      s.absarc(0, 0, r, 0, Math.PI * 2, false);
  }
  return s;
}

const hex = (c) => '#' + c.toString(16).padStart(6, '0');
const iconCache = new Map();

/** Small canvas drawing of a key prize (cube + key) for the UI; returns a data URL. */
export function keyIcon(key, size = 96) {
  const id = key.number + '|' + size;
  if (iconCache.has(id)) return iconCache.get(id);
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const u = size / 96;
  // cube (lattice)
  ctx.lineWidth = 4 * u;
  ctx.strokeStyle = hex(key.cube);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  const x0 = 10 * u;
  const y0 = 22 * u;
  const w = 44 * u;
  ctx.fillRect(x0, y0, w, w);
  ctx.strokeRect(x0, y0, w, w);
  ctx.beginPath();
  ctx.moveTo(x0 + w / 2, y0);
  ctx.lineTo(x0 + w / 2, y0 + w);
  ctx.moveTo(x0, y0 + w / 2);
  ctx.lineTo(x0 + w, y0 + w / 2);
  ctx.stroke();
  ctx.fillStyle = key.grade === 'SSR' ? '#ffd77a' : '#1a1a1a';
  ctx.font = `900 ${20 * u}px "Comic Sans MS", "Marker Felt", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(key.number), x0 + w * 0.27, y0 + w * 0.27);
  // loop
  ctx.strokeStyle = '#f4f4f4';
  ctx.lineWidth = 2.5 * u;
  ctx.beginPath();
  ctx.ellipse(x0 + w + 4 * u, y0 + w * 0.62, 6 * u, 9 * u, 0, 0, Math.PI * 2);
  ctx.stroke();
  // key: bow + blade
  ctx.save();
  ctx.translate(x0 + w + 16 * u, y0 + w * 0.62);
  const sh = bowShape(key.shape);
  const pts = sh.getPoints(24);
  const k = 900 * u; // metres -> px
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x * k, -p.y * k) : ctx.moveTo(p.x * k, -p.y * k)));
  ctx.closePath();
  ctx.fillStyle = hex(key.metal);
  ctx.fill();
  ctx.scale(0.62, 0.62);
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x * k, -p.y * k) : ctx.moveTo(p.x * k, -p.y * k)));
  ctx.closePath();
  ctx.fillStyle = hex(key.enamel);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = hex(key.metal);
  const bx = x0 + w + 26 * u;
  const by = y0 + w * 0.62;
  ctx.fillRect(bx, by - 3 * u, 30 * u, 6 * u);
  ctx.fillRect(bx + 18 * u, by + 3 * u, 4 * u, 6 * u);
  ctx.fillRect(bx + 25 * u, by + 3 * u, 4 * u, 4 * u);
  const url = typeof c.toDataURL === 'function' ? c.toDataURL() : '';
  iconCache.set(id, url);
  return url;
}

// ---------------------------------------------------------------------------
// Numbers written on the cubes: one shared atlas texture + per-number quads
// ---------------------------------------------------------------------------
let atlas = null;
let labelMat = null;
const labelGeos = new Map();
const CELLS = 4; // 4 x 4 cells = numbers 1..16

function numberAtlas() {
  if (atlas) return atlas;
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cell = size / CELLS;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const key of KEYS) {
    const i = key.number - 1;
    const cx = (i % CELLS) * cell + cell / 2;
    const cy = Math.floor(i / CELLS) * cell + cell / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(((i * 37) % 13) / 100 - 0.06); // hand-written look
    ctx.font = `900 ${cell * 0.62}px "Comic Sans MS", "Marker Felt", "Segoe Print", sans-serif`;
    ctx.lineWidth = cell * 0.05;
    ctx.strokeStyle = key.grade === 'SSR' ? '#5a4410' : '#ffffff';
    ctx.strokeText(String(key.number), 0, 0);
    ctx.fillStyle = key.grade === 'SSR' ? '#ffd77a' : '#141414';
    ctx.fillText(String(key.number), 0, 0);
    ctx.restore();
  }
  atlas = new THREE.CanvasTexture(c);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  return atlas;
}

export function keyLabelMaterial() {
  if (!labelMat) {
    labelMat = new THREE.MeshStandardMaterial({
      map: numberAtlas(),
      transparent: true,
      alphaTest: 0.35,
      depthWrite: false,
      roughness: 0.6,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
  }
  return labelMat;
}

/**
 * Quads for the number on the top, front and back faces of a unit cage
 * (half size 0.5); shared by every cube with that number.
 */
export function keyLabelGeometry(number) {
  if (labelGeos.has(number)) return labelGeos.get(number);
  const i = number - 1;
  const u0 = (i % CELLS) / CELLS;
  const v1 = 1 - Math.floor(i / CELLS) / CELLS;
  const u1 = u0 + 1 / CELLS;
  const v0 = v1 - 1 / CELLS;
  const h = 0.3; // half size of the number on the face
  const o = 0.505; // just outside the bars
  const pos = [];
  const uv = [];
  const nrm = [];
  const quad = (corners, n) => {
    const [a, b, c, d] = corners; // bl, br, tr, tl
    for (const p of [a, b, c, a, c, d]) pos.push(...p);
    uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    for (let k = 0; k < 6; k++) nrm.push(...n);
  };
  quad([[-h, o, h], [h, o, h], [h, o, -h], [-h, o, -h]], [0, 1, 0]); // top
  quad([[-h, -h, o], [h, -h, o], [h, h, o], [-h, h, o]], [0, 0, 1]); // front
  quad([[h, -h, -o], [-h, -h, -o], [-h, h, -o], [h, h, -o]], [0, 0, -1]); // back
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeBoundingSphere();
  labelGeos.set(number, g);
  return g;
}

/** Atlas cell UVs for a number (used by the locker number tags). */
export function numberCell(number) {
  const i = number - 1;
  const u0 = (i % CELLS) / CELLS;
  const v1 = 1 - Math.floor(i / CELLS) / CELLS;
  return { u0, v0: v1 - 1 / CELLS, u1: u0 + 1 / CELLS, v1 };
}
