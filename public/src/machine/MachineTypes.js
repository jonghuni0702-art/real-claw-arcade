import { PLUSH_KEYS } from '../world/PlushFactory.js';
import { DIFFICULTY } from '../difficulty.js';

// Colour palettes shared by several machines (shared palettes = shared
// materials = fewer draw calls after static batching).
export const PALETTES = {
  pink: { key: 'pink', body: 0xff4f9a, accent: 0x63e6ff, led: 0xff5fb0, button: 0xff2d6f, accentCss: '#63e6ff', decalCss: '#c2186b', floorA: '#ff8cc6', floorB: '#ffb3d9', backTop: '#ff6fb5', backBottom: '#7a3cff', seed: 3 },
  blue: { key: 'blue', body: 0x2f6bff, accent: 0xffd23f, led: 0x3d8bff, button: 0xffb100, accentCss: '#ffd23f', decalCss: '#10308f', floorA: '#5aa0ff', floorB: '#8cc2ff', backTop: '#3bb4ff', backBottom: '#1b2a8a', seed: 7 },
  mint: { key: 'mint', body: 0x19c4a0, accent: 0xff6fb5, led: 0x5cffd0, button: 0x2dff8a, accentCss: '#ff6fb5', decalCss: '#0b6b58', floorA: '#6fe3c8', floorB: '#a6f0de', backTop: '#47e0c0', backBottom: '#0f6f86', seed: 11 },
  yellow: { key: 'yellow', body: 0xffc21a, accent: 0xff4f9a, led: 0xffd23f, button: 0xff4f2d, accentCss: '#ff4f9a', decalCss: '#a35b00', floorA: '#ffe08a', floorB: '#fff0bf', backTop: '#ffcf4a', backBottom: '#ff6f3c', seed: 13 },
  purple: { key: 'purple', body: 0x8a4dff, accent: 0x63e6ff, led: 0xb45cff, button: 0xd04dff, accentCss: '#63e6ff', decalCss: '#3d1a8a', floorA: '#b99cff', floorB: '#d9c9ff', backTop: '#9a6bff', backBottom: '#2a1b6a', seed: 17 },
  red: { key: 'red', body: 0xe8344e, accent: 0xffd23f, led: 0xff4a5a, button: 0xffb100, accentCss: '#ffd23f', decalCss: '#7a0a1a', floorA: '#ff8a96', floorB: '#ffc0c6', backTop: '#ff5a6a', backBottom: '#6a1030', seed: 19 },
  orange: { key: 'orange', body: 0xff7a1a, accent: 0x3d8bff, led: 0xffa040, button: 0xff4f2d, accentCss: '#3d8bff', decalCss: '#8a3a00', floorA: '#ffb27a', floorB: '#ffd6b5', backTop: '#ff9a4a', backBottom: '#a8326a', seed: 23 },
  sky: { key: 'sky', body: 0x3ec5ff, accent: 0xff6fb5, led: 0x63e6ff, button: 0x2d9bff, accentCss: '#ff6fb5', decalCss: '#0a5a8a', floorA: '#8fdcff', floorB: '#c4eeff', backTop: '#5ad0ff', backBottom: '#2a5ad0', seed: 29 },
  // Premium: dark lacquer + gold
  noir: { key: 'noir', body: 0x15131a, accent: 0xd4af37, led: 0xffcf6a, button: 0xd4af37, accentCss: '#ffd77a', decalCss: '#d4af37', floorA: '#3a0f22', floorB: '#4a1430', backTop: '#2a1a3a', backBottom: '#0a0810', seed: 31, gold: true },
  pearl: { key: 'pearl', body: 0xf3f0ea, accent: 0xd4af37, led: 0xffe4a0, button: 0xd4af37, accentCss: '#c8961e', decalCss: '#b08a2a', floorA: '#e9dfcc', floorB: '#f5efe3', backTop: '#f4e6c8', backBottom: '#b89a6a', seed: 37, gold: true },
  wine: { key: 'wine', body: 0x5a0f2a, accent: 0xd4af37, led: 0xff8fb0, button: 0xd4af37, accentCss: '#ffd77a', decalCss: '#d4af37', floorA: '#2a0614', floorB: '#3a0a1c', backTop: '#5a1a3a', backBottom: '#1a0610', seed: 41, gold: true },
  // Key machines: light pink "mini" booths (white neon, candy-stripe awning)
  sakura: { key: 'sakura', body: 0xf6a3c8, accent: 0xffffff, led: 0xff7fd0, button: 0x4fe6ff, accentCss: '#ffffff', accentCss2: '#ff7fb8', decalCss: '#d6337f', floorA: '#ffffff', floorB: '#f2f2f2', backTop: '#ffe3f0', backBottom: '#ff9fcb', seed: 47 },
  rose: { key: 'rose', body: 0xff8cbf, accent: 0xffffff, led: 0xff5fb0, button: 0xffd23f, accentCss: '#ffffff', accentCss2: '#ff5fa8', decalCss: '#b0105a', floorA: '#ffffff', floorB: '#f2f2f2', backTop: '#ffd6ea', backBottom: '#ff7fb5', seed: 53 },
  navy: { key: 'navy', body: 0x14204a, accent: 0xd4af37, led: 0x8fb0ff, button: 0xd4af37, accentCss: '#ffd77a', decalCss: '#d4af37', floorA: '#0a1430', floorB: '#121c40', backTop: '#1a2a6a', backBottom: '#060a1a', seed: 43, gold: true },
};

const ALL = PLUSH_KEYS;

/**
 * Machine kinds. `scale` scales the whole cabinet (physics included),
 * `clawScale` the claw on top of that. Prize `size` is relative to the
 * cabinet scale. `grip` multiplies the claw's hold strength.
 */
export const MACHINE_TYPES = {
  standard: {
    label: '일반 3발 집게', fingers: 3, finger: 'prong', scale: 1, clawScale: 1, price: 2, grip: 1.0,
    prizes: { kinds: ALL, count: [17, 20], size: [0.92, 1.1] },
  },
  large: {
    label: '대형 인형 뽑기', fingers: 3, finger: 'prong', scale: 1.38, clawScale: 1.22, price: 5, grip: 1.0,
    prizes: { kinds: ['bear', 'rabbit', 'dog', 'penguin', 'dino', 'mong', 'fox'], count: [15, 16], size: [1.45, 1.62], big: true },
  },
  twin: {
    label: '2발 집게', fingers: 2, finger: 'paddle', scale: 1, clawScale: 1, price: 2, grip: 0.95,
    prizes: { kinds: ALL, count: [16, 19], size: [0.9, 1.05] },
  },
  mini: {
    label: '미니 뽑기', fingers: 3, finger: 'prong', scale: 0.62, clawScale: 1, price: 1, grip: 1.0, pedestal: 0.42,
    prizes: { kinds: ['chick', 'mong', 'bear', 'penguin', 'cat', 'rabbit'], count: [22, 25], size: [0.84, 1.0] },
  },
  box: {
    label: '박스 뽑기', fingers: 2, finger: 'paddle', scale: 1.05, clawScale: 1, price: 3, grip: 1.0,
    prizes: { kinds: ['giftbox'], count: [15, 18], box: true },
  },
  // Key machine: small claw, light lattice cubes with a key tied on (see world/KeyData.js)
  key: {
    label: '열쇠 뽑기', fingers: 3, finger: 'prong', scale: 0.9, clawScale: 0.8, price: 2, grip: DIFFICULTY.keyGrip, pedestal: 0.3,
    prizes: { keys: true, kinds: ['cage'], count: [16, 19], size: [0.068, 0.075] },
  },
  premium: {
    label: '프리미엄 뽑기', fingers: 3, finger: 'prong', scale: 1.15, clawScale: 1.05, price: 5, grip: 0.9, gold: true,
    prizes: { kinds: ALL, count: [15, 17], size: [1.12, 1.28] },
  },
};

// Hall layout (room x: -14..14, z: -10..10; entrance at +z)
const H = Math.PI / 2;
export const LAYOUT = [
  // Back wall: classic 3-prong row, two groups of four around the neon wall
  { name: 'LUCKY CLAW', type: 'standard', palette: 'pink', x: -7.6, z: -9.35, rotY: 0, hole: 'left' },
  { name: 'CANDY CATCH', type: 'standard', palette: 'blue', x: -6.25, z: -9.35, rotY: 0, hole: 'right' },
  { name: 'STAR GRAB', type: 'standard', palette: 'yellow', x: -4.9, z: -9.35, rotY: 0, hole: 'left' },
  { name: 'DREAM CLAW', type: 'standard', palette: 'purple', x: -3.55, z: -9.35, rotY: 0, hole: 'right' },
  { name: 'HAPPY CATCH', type: 'standard', palette: 'mint', x: 3.55, z: -9.35, rotY: 0, hole: 'left' },
  { name: 'PINK PARTY', type: 'standard', palette: 'red', x: 4.9, z: -9.35, rotY: 0, hole: 'right' },
  { name: 'MINT POP', type: 'standard', palette: 'orange', x: 6.25, z: -9.35, rotY: 0, hole: 'left' },
  { name: 'SUNNY CLAW', type: 'standard', palette: 'sky', x: 7.6, z: -9.35, rotY: 0, hole: 'right' },
  // Left wall: big prizes
  { name: 'GIANT HUG', type: 'large', palette: 'red', x: -13.05, z: -7.2, rotY: H, hole: 'left' },
  { name: 'BIG BEAR', type: 'large', palette: 'purple', x: -13.05, z: -5.15, rotY: H, hole: 'right' },
  { name: 'MEGA CATCH', type: 'large', palette: 'blue', x: -13.05, z: -3.1, rotY: H, hole: 'left' },
  { name: 'JUMBO DREAM', type: 'large', palette: 'orange', x: -13.05, z: -1.05, rotY: H, hole: 'right' },
  // Right wall: premium
  { name: 'ROYAL CLAW', type: 'premium', palette: 'noir', x: 13.25, z: -7.2, rotY: -H, hole: 'right' },
  { name: 'GOLDEN CROWN', type: 'premium', palette: 'pearl', x: 13.25, z: -5.4, rotY: -H, hole: 'left' },
  { name: 'VELVET STAR', type: 'premium', palette: 'wine', x: 13.25, z: -3.6, rotY: -H, hole: 'right' },
  { name: 'DIAMOND PICK', type: 'premium', palette: 'navy', x: 13.25, z: -1.8, rotY: -H, hole: 'left' },
  // Right wall, front: the key zone (two pink booths side by side + MINI BOX lockers)
  { name: 'MINI KEY', type: 'key', palette: 'sakura', x: 13.4, z: 0.45, rotY: -H, hole: 'left' },
  { name: 'KEY BOX', type: 'key', palette: 'rose', x: 13.4, z: 1.5, rotY: -H, hole: 'right' },
  // Island left: 2-prong machines back to back
  { name: 'TWIN PICK', type: 'twin', palette: 'sky', x: -6.7, z: -2.5, rotY: 0, hole: 'left' },
  { name: 'DOUBLE UP', type: 'twin', palette: 'pink', x: -5.35, z: -2.5, rotY: 0, hole: 'right' },
  { name: 'PAIR CATCH', type: 'twin', palette: 'mint', x: -6.7, z: -3.52, rotY: Math.PI, hole: 'right' },
  { name: 'BUDDY CLAW', type: 'twin', palette: 'yellow', x: -5.35, z: -3.52, rotY: Math.PI, hole: 'left' },
  // Island right: gift boxes back to back
  { name: 'GIFT BOX', type: 'box', palette: 'red', x: 5.35, z: -2.5, rotY: 0, hole: 'left' },
  { name: 'SURPRISE BOX', type: 'box', palette: 'blue', x: 6.7, z: -2.5, rotY: 0, hole: 'right' },
  { name: 'LUCKY BOX', type: 'box', palette: 'purple', x: 5.35, z: -3.58, rotY: Math.PI, hole: 'right' },
  { name: 'MYSTERY BOX', type: 'box', palette: 'mint', x: 6.7, z: -3.58, rotY: Math.PI, hole: 'left' },
  // Round stage near the entrance: minis facing outward
  ...[
    ['MINI PON', 'yellow'],
    ['TINY TOY', 'pink'],
    ['POCKET CLAW', 'mint'],
    ['CHIBI CATCH', 'sky'],
  ].map(([name, palette], i) => {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    return { name, type: 'mini', palette, x: Math.sin(a) * 0.95, z: 2.2 + Math.cos(a) * 0.95, rotY: a, hole: i % 2 ? 'right' : 'left' };
  }),
];

export const MINI_STAGE = { x: 0, z: 2.2, radius: 1.9 };

/** MINI BOX reward lockers next to the key machines (right wall). */
export const LOCKERS_PLACE = { x: 13.7, z: 3.3, rotY: -H };
