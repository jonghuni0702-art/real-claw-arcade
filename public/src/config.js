// Central tuning values. Everything gameplay- or look-related that you may want
// to tweak lives here; grip difficulty lives in difficulty.js.
import { DIFFICULTY } from './difficulty.js';
import { CLAW_CONFIG } from './clawConfig.js';
import { CLAW_SPEED } from './clawSpeed.js';

export const PHYSICS = {
  gravity: -9.81,
  // Adaptive fixed step: 60 Hz while nothing delicate happens, 120 Hz while a
  // claw is working (finger contacts need the smaller step to stay stable).
  idleDt: 1 / 60,
  activeDt: 1 / 120,
  idleIterations: 4,
  activeIterations: 8,
  maxStepsPerFrame: 4,
};

export const ECONOMY = {
  startCoins: 20,
  changerAmount: 100, // 1.3: coins given by one use of a coin changer (prices are per machine)
  changerCooldown: 0.35, // a second trigger of the same press (key + touch, double tap) inside this is ignored
};
export const PLAYER = {
  radius: 0.28,
  halfHeight: 0.55, // capsule total height = 2*(halfHeight+radius) = 1.66 m
  eyeHeight: 1.6,
  // 0.8: walk / brisk walk (X) / run (Shift); the character's stride follows these
  walkSpeed: 1.75,
  briskSpeed: 2.4,
  runSpeed: 4.4,
  accel: 10, // 1/s to speed up (0.7: 14 both ways)
  decel: 7, // 1/s to slow down: a short, natural run-out when you let go
  mouseSensitivity: 0.0022,
  thirdPersonDistance: 2.75,
  thirdPersonHeight: 1.42, // pivot (chest/neck height): the body sits in the middle of the view
  thirdPersonShoulder: 0.0, // 0.8: centred (0.7: 0.35 m over the shoulder)
  cameraSmoothing: 18, // 1/s, third-person follow and rotation smoothing
  headBob: 1, // first-person head bob multiplier (settings: 0 / 1 / 1.6)
  interactDistance: 1.6,
  spawn: { x: 0, y: 0, z: 8.2 },
};

// Claw. Speeds live in clawSpeed.js, finger mechanics in clawConfig.js,
// grip difficulty in difficulty.js; they override anything here.
export const CLAW = {
  playTime: 30, // seconds to aim before auto-drop
  closedAngle: 0.0, // rad, rest angle of a closed finger (kinematic drive)
  stallDistance: 0.0015, // m: a finger this close to a prize counts as pressing on it
  maxPenetration: 0.004, // m: deeper than this, the finger backs off
  landingSteps: 4, // physics steps of head contact before the descent stops
  ...DIFFICULTY,
  ...CLAW_CONFIG,
  ...CLAW_SPEED,
  // names used by the kinematic fallback / older code
  openSpeed: CLAW_SPEED.openingSpeed,
  closeSpeed: CLAW_SPEED.closingSpeed,
};
// the 0.6 name of the stall torque (test bench slider, grip maths)
Object.defineProperty(CLAW, 'closeTorque', { get: () => CLAW.closingTorque, set: (v) => { CLAW.closingTorque = v; }, enumerable: false });

export const PLUSH = {
  // Bean-filled bottoms: the body is denser than the head, so the centre of
  // mass sits low like a real plush (Rapier derives mass + COM from colliders).
  bodyDensity: 105, // kg/m^3
  headDensity: 55,
  earDensity: 35,
  boxDensity: 70,
  friction: 0.8,
  restitution: 0.02,
  linearDamping: 0.25,
  angularDamping: 0.9,
  restockBelow: 5, // empty space stays visible; refill only when nearly empty
  lodNear: 6.5, // m: machines closer than this show full-detail prizes
  lodScale: { high: 1, medium: 0.8, low: 0.6 }, // 2.8: × lodNear per graphics level
};

// Optional GLB models for the plushies (public/models/*.glb). null = procedural.
export const PLUSH_MODELS = {
  bear: null,
  rabbit: null,
  cat: null,
  dog: null,
  chick: null,
  penguin: null,
  dino: null,
  fox: null,
  mong: null,
};

export const GRAPHICS = {
  maxPixelRatio: 1.5,
  // --- Tone (0.8) ----------------------------------------------------------
  exposure: 0.92, // 1.5: AgX at 0.92 (was ACES 0.95)
  toneMapping: 'agx', // 'aces' | 'agx' | 'neutral' (settings panel)
  grade: { contrast: 1.06, saturation: 1.05, vignette: 0.16 }, // in the output pass, before tone mapping
  // --- Bloom (0.8) -----------------------------------------------------------
  // Only the part of a pixel above `threshold` (brightest RGB channel, linear
  // HDR) glows. LEDs and neon are 2.6-3.4; lit surfaces, chrome and glass
  // reflections stay below 2, so they keep their detail instead of glowing.
  bloom: {
    threshold: 2.0,
    knee: 0.3, // soft knee as a fraction of the threshold (no hard edge)
    strength: 0.22, // 1.5 (1.4.1: 0.25, before 0.7) — only neon / LEDs glow softly, sign lettering stays sharp
    // weight per blur size, small -> wide. 0.7 effectively used 0.76/0.68/0.6/0.52/0.44
    // (radius 0.3): the wide blurs laid a veil over the whole screen.
    mips: [1.0, 0.6, 0.28, 0.1, 0.03],
    maxInput: 24, // one very bright pixel can't flood the blur
    levels: { off: 0, low: 0.55, normal: 1, high: 1.45 }, // settings panel ("빛 번짐")
    scale: { high: 1, medium: 0.5 }, // bloom resolution per quality
  },
  // Floor mirror (high quality): Fresnel-weighted, softened, clamped below the bloom threshold
  mirror: { f0: 0.12, gloss: 1.6, maxRadiance: 1.6 }, // 2.0: was f0 0.04, gloss 1 — a polished mall floor
  // Image-based light from the baked arcade environment: the cheap way to get
  // "a whole ceiling of LED panels" without dozens of real-time lights.
  environmentIntensity: 0.9,
  // 2.0: a faint depth haze (exponential fog) so the far end of the hall recedes like in a photo
  haze: { color: 0x1c1822, density: 0.016 },
  interiorSpots: 2, // play-field lights, moved to the nearest machines
  interiorShadowSpots: 1, // 1.4.5: only the nearest one renders a real-time shadow map (mobile)
  reflectionScale: 0.4, // floor mirror resolution relative to the screen
  // 1.5: screen-space ambient occlusion (GTAO) on 'high', from the main depth buffer (no extra scene pass)
  // GPU 1.0: touchScale: on touch devices (tablets / phones) the AO is computed at half the render
  // resolution and blended at full (emulated iPad: AO cost 16-25 % of a frame at full resolution)
  ao: { radius: 0.35, samples: 12, intensity: 0.85, thickness: 1.0, touchScale: 0.5 },
  // Quality presets (G key): what each level turns on
  presets: {
    // 1.5: high = everything (floor mirror, ambient occlusion, 2048 shadows); lower levels for weak devices
    high: { mirror: true, bloom: true, ao: true, shadowSize: 2048 },
    medium: { mirror: false, bloom: true, ao: false, shadowSize: 1024 },
    low: { mirror: false, bloom: false, ao: false, shadowSize: 512 },
  },
  // Resolution scale steps (R key). 'auto' adapts to the measured frame time.
  resolutionSteps: ['auto', 1, 0.85, 0.7, 0.55],
  autoResolution: { targetMs: 16.7, min: 0.75, max: 1 }, // HIGH policy: auto resolution goes down to 75 % at most (was 55 %)
};

// Performance: physics zones, visibility margin (see core/Game.js)
export const PERF = {
  physicsOn: 7.5, // m: machines closer than this always simulate their prizes
  physicsOff: 9.5, // m: idle machines with every prize at rest pause beyond this
  viewMargin: 1.4, // visibility sphere grows by this factor (no popping at the edges)
};

// Collision groups (membership bits). See physics/Physics.js -> groups()
export const GROUP = {
  WORLD: 1 << 0, // room walls / floor / furniture
  PLAYER: 1 << 1,
  PLUSH: 1 << 2,
  CLAW: 1 << 3,
  SHELL: 1 << 4, // machine outer shell: blocks the player only
  INNER: 1 << 5, // machine interior: blocks plushies only
};
