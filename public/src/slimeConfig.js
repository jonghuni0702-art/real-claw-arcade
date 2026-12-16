// REAL CLAW ARCADE 1.1 / 1.2 — slime experience zone (슬라임 체험존)
//
// A pastel room next to the arcade (through a door in the left wall). Pick a
// slime at the display shelf, carry the tub to a desk, open it, scoop slime out
// and play with it: drag to stretch, hold to press, tap to poke, rub, pull with
// two fingers (or Shift+drag), fold, knead, blow a slime bubble (바풍), put it
// back in the tub.
//
// Each slime is a 2.5D soft body (particles + springs + pressure) rendered as a
// height field over the desk tray; the numbers below are its material.
//   spring   elasticity (how hard it snaps back)
//   damping  viscosity (how fast motion dies; high = slow, buttery)
//   plastic  how quickly it accepts a new shape (high = stays where you leave it)
//   tear     (1.1/1.2 only; 1.3: the slime never tears into bits, a pulled part just gets long and thin)
//   xsph     viscosity between neighbours: how much they move as one (high = thick, smooth, slow)
//   spread   how fast it flows flat under its own weight
//   lift     how high a pulled part follows the finger (strands in the air)
//   sag      how fast a lifted strand falls back
//   bulk     height per volume (cloud slime is airy: taller for the same amount)
//   follow   how fast the held part follows the finger (/s; low = slow, chewy stretch)
//   merge    seconds for a folded-over layer to sink into the slime
//   recover  seconds for a press / poke dent to fill back in
//   smooth   seconds for wrinkles from folding / kneading to relax
//   cohesion pull of loose bits back to the slime (drops after a burst re-merge)
//   bubbles  air bubbles inside (more are trapped when you fold / knead)
//   thin     look by thickness: alpha thin → thick, t0 = thickness (mm) where it is ~63 % "full"
//   bapung   slime bubble: burst = film thickness (mm) where it pops, film = how much of the sheet joins the bubble (radius, m)
//   memory   shape memory (jiggly: springs back to its own shape fast)
//   ripple   surface waves when pressed / poked / released (jiggly wobbles)
//   compress, airyFold  cloud: pressing squeezes the air out, folding traps air (more volume)

export const SLIME_TYPES = {
  clear: {
    name: '클리어 슬라임', emoji: '💧', short: '투명 · 길게 늘어남',
    desc: '유리처럼 투명하고 길게 늘어납니다. 얇게 늘린 곳은 거의 보이지 않을 만큼 맑아요.',
    color: 0x8fd2ff, lid: 0x63c8ff, roughness: 0.05, clearcoat: 1, metalness: 0, sheen: 0,
    thin: { a0: 0.16, a1: 0.66, t0: 9, tint: 0.25 },
    stick: 9, spring: 62, damping: 3.6, plastic: 0.85, tear: 6.5, spread: 0.55, lift: 1.25, sag: 0.32, bulk: 1.0,
    follow: 11, xsph: 0.3, merge: 3.5, recover: 1.6, smooth: 5, cohesion: 1.0, bubbles: 70, memory: 0.04, ripple: 0.25,
    bapung: { burst: 0.6, air: 520, film: 0.06 },
    sound: { stretch: 1.25, squish: 1.1 },
  },
  butter: {
    name: '버터 슬라임', emoji: '🧈', short: '부드러움 · 크리미하게 퍼짐',
    desc: '버터처럼 부드럽고 크리미합니다. 무겁게, 천천히 퍼지고 만든 모양이 오래 남아요.',
    color: 0xffe0a0, lid: 0xffc861, roughness: 0.6, clearcoat: 0.18, metalness: 0, sheen: 0.45,
    thin: { a0: 0.86, a1: 1, t0: 2, tint: 0.12 },
    stick: 13, spring: 30, damping: 11, plastic: 1.5, tear: 2.8, spread: 0.6, lift: 0.55, sag: 0.9, bulk: 1.05,
    follow: 8, xsph: 0.5, merge: 2.2, recover: 9, smooth: 10, cohesion: 1.2, bubbles: 0, memory: 0, ripple: 0,
    bapung: { burst: 0.85, air: 390, film: 0.055 },
    sound: { stretch: 0.7, squish: 0.75 },
  },
  cloud: {
    name: '클라우드 슬라임', emoji: '☁️', short: '폭신 · 솜사탕 결',
    desc: '구름처럼 뽀얗고 폭신합니다. 늘리면 솜사탕처럼 가느다란 결이 길게 이어지고, 누르면 푹 꺼졌다가 천천히 부풀어요.',
    // 1.4.2: creamy pastel colour (was 0xfff2fb, lost on the mat)
    color: 0xf6e2ec, lid: 0xffb3dd, roughness: 0.97, clearcoat: 0, metalness: 0, sheen: 1, fluffy: true, fibres: true,
    thin: { a0: 0.78, a1: 1, t0: 3, tint: 0.08 },
    stick: 8, spring: 24, damping: 6.5, plastic: 0.95, tear: 1.9, spread: 0.32, lift: 1.35, sag: 0.24, bulk: 1.7,
    compress: 0.5, airyFold: 0.35, // pressing squeezes the air out (it fluffs back up slowly); a fold traps air: more volume
    follow: 15, xsph: 0.42, merge: 2.8, recover: 4, smooth: 6, cohesion: 0.8, bubbles: 0, memory: 0, ripple: 0,
    bapung: { burst: 1.3, air: 600, film: 0.06, spread: 1.3 },
    sound: { stretch: 0.9, squish: 0.6 },
  },
  glitter: {
    name: '글리터 슬라임', emoji: '✨', short: '반짝이 · 부드러운 점성',
    desc: '투명한 슬라임 안에 크기와 색이 다른 반짝이가 가득합니다. 부드럽고 쫀득하게 늘어나며, 늘리면 반짝이가 넓게 퍼지고 접으면 다시 겹쳐요.',
    color: 0xcdbdf5, lid: 0x9a6bff, roughness: 0.06, clearcoat: 1, metalness: 0, sheen: 0, flakes: 340,
    thin: { a0: 0.2, a1: 0.72, t0: 8, tint: 0.22 },
    stick: 12, spring: 34, damping: 8.5, plastic: 1.05, tear: 5, spread: 0.45, lift: 1.0, sag: 0.42, bulk: 1.0,
    follow: 7, xsph: 0.55, merge: 2.6, recover: 3.5, smooth: 6, cohesion: 1.1, bubbles: 30, memory: 0, ripple: 0,
    bapung: { burst: 0.7, air: 460, film: 0.06 },
    sound: { stretch: 1.0, squish: 1.0 },
  },
  crunch: {
    name: '크런치 슬라임', emoji: '🫧', short: '비즈 · 바삭바삭',
    desc: '안에 든 폼 비즈가 움직이며 누르고 주무를 때 바삭바삭 소리가 납니다.',
    color: 0xffb07a, lid: 0xff8a4a, roughness: 0.38, clearcoat: 0.55, metalness: 0, sheen: 0.2, beads: 180,
    thin: { a0: 0.62, a1: 0.97, t0: 4, tint: 0.12 },
    stick: 11, spring: 48, damping: 6, plastic: 0.75, tear: 2.4, spread: 0.35, lift: 0.75, sag: 0.6, bulk: 1.1,
    follow: 9, xsph: 0.4, merge: 3, recover: 4, smooth: 7, cohesion: 1.1, bubbles: 14, memory: 0, ripple: 0,
    bapung: { burst: 1.0, air: 390, film: 0.055 },
    sound: { stretch: 0.85, squish: 0.9, crunch: 1 },
  },
  jiggly: {
    name: '지글리 슬라임', emoji: '🍮', short: '탱글탱글 · 출렁',
    desc: '두툼하고 투명하며 말캉하게 탱글탱글합니다. 누르면 주변이 물결처럼 출렁이고, 놓으면 빠르게 제 모양으로 돌아와요.',
    color: 0xff5476, lid: 0xff4f7a, roughness: 0.05, clearcoat: 1, metalness: 0, sheen: 0,
    thin: { a0: 0.34, a1: 0.86, t0: 6, tint: 0.3 },
    stick: 6, spring: 210, damping: 1.0, plastic: 0.03, tear: 3, spread: 0.05, lift: 0.75, sag: 0.55, bulk: 1.6, wrinkles: 0.2,
    follow: 18, xsph: 0.1, merge: 1.8, recover: 0.35, smooth: 1.5, cohesion: 1.4, bubbles: 36, memory: 1.0, ripple: 1.0,
    bapung: { burst: 0.9, air: 420, film: 0.055 },
    sound: { stretch: 1.1, squish: 1.3 },
  },
  chewy: {
    name: '쫀득 슬라임', emoji: '🍡', short: '쫀득 · 천천히 늘어남',
    desc: '점성이 높아 손을 따라 천천히, 쫀득하게 늘어납니다. 잘 끊어지지 않고 바풍도 잘 돼요.',
    color: 0x63d6a5, lid: 0x2fbf86, roughness: 0.26, clearcoat: 0.65, metalness: 0, sheen: 0,
    thin: { a0: 0.58, a1: 0.97, t0: 4, tint: 0.16 },
    stick: 13, spring: 70, damping: 8.5, plastic: 0.35, tear: 5.5, spread: 0.4, lift: 1.0, sag: 0.4, bulk: 1.0,
    follow: 4.5, xsph: 0.5, merge: 4, recover: 3, smooth: 7, cohesion: 1.2, bubbles: 22, memory: 0, ripple: 0,
    bapung: { burst: 0.55, air: 450, film: 0.065 },
    sound: { stretch: 0.8, squish: 0.95 },
  },
};
export const SLIME_KEYS = Object.keys(SLIME_TYPES);

export const SLIME = {
  particles: 180, // 1.4: soft-body particles of a full tub (all of it out on the tray)
  scoops: 2, // a scoop takes this share of the tub (90 particles, about 225 ml)
  volume: 4.5e-4, // m³ in a full tub (450 ml, ~92 % of the tub); 2.5 ml per particle
  tray: { w: 0.6, d: 0.44 }, // play area on the desk (m)
  grid: [64, 47], // height-field resolution over the tray (≈ 1 cm)
  kernel: 0.034, // particle radius of influence (m)
  substeps: 2, // 120 Hz while a slime is out
  bapung: { minDiameter: 0.1, hold: 1.2 }, // success = a round bubble this wide, held for `hold` s
  // 1.4: no bapung button — air gets under the slime by itself: a thin sheet lifted or pulled apart
  // quickly draws air in under it; once there is enough, it is a bubble that the same moves keep
  // inflating; it leaks slowly, pressing on it lets the air out, a poke pops it
  air: { thin: 0.01, intake: 0.9, pocket: 6e-6, leak: 0.05 },
};

// Room: x -21.6..-14 (door in the arcade's left wall at z 0..2), z -2.6..4.6
export const SLIME_ROOM = {
  x0: -21.6, x1: -14, z0: -2.6, z1: 4.6, height: 3.0,
  door: { z0: 0.0, z1: 2.0, height: 2.5 },
};

// Desks (centre, facing: the player stands on the +z side)
export const SLIME_DESKS = [
  { x: -16.6, z: -1.0 }, { x: -19.2, z: -1.0 },
  { x: -16.6, z: 1.3 }, { x: -19.2, z: 1.3 },
  { x: -16.6, z: 3.5 }, { x: -19.2, z: 3.5 },
];
