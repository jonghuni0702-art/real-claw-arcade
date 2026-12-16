// REAL CLAW ARCADE — difficulty settings (0.6, balance 3.0 / 4.0)
//
// Everything that decides how often a prize stays in the claw lives here.
// A prize never drops on a dice roll: it drops when the load on the grip
// (weight + acceleration + cable swing) beats what the fingers can hold, when
// fingers lose contact with it, or when it twists out of the grab pose.
//
// The 0.5 values are noted next to each change. Checked with
// `npm run test:grip` (tools/grip_sim.mjs): centred and slightly-off
// 3-finger grabs still deliver every time; 2-finger and off-centre grabs
// slip more often, and the light ones depending on how far they travel.

export const DIFFICULTY = {
  // --- Grip strength (clamp force of each finger resting on the prize) -----
  // (closing torque moved to clawConfig.js as closingTorque in 0.7)
  friction: 1.0, // rubber finger on plush (unchanged)
  partialOpposition: 0.6, // 2 of 3 fingers pinch less well than 3 (unchanged)
  cradleGain: 0.6, // extra hold from fingertips under the centre of mass (unchanged)
  centeringRadius: 0.12, // claw units: hold falls to 0 this far off the claw axis (unchanged)

  // --- How the prize hangs in the claw (inertia) ---------------------------
  springOmega: 16, // rad/s (0.5: 22, 0.6: 17). 3.0: softer, the prize swings and lags more in the claw
  springDamping: 0.45, // (0.5: 0.7, 3.0: 0.5). 4.0: the prize swings longer in the claw when lifted / moved / braked
  maxStretch: 0.06, // m x machine scale (0.5: 0.04). Larger because the sag is larger
  slipTime: 0.15, // s of overload before the prize pops out (unchanged)

  // --- Micro-slip (unstable grips slide in the fingers) --------------------
  // Above creepStart x hold the prize slides down in the fingers, faster the
  // more it is overloaded; after creepLimit of sliding it falls out.
  creepStart: 0.6, // load / hold ratio (0.6: 0.63). 3.0: slides in the fingers a little earlier
  creepRate: 0.1, // m/s per unit of overload ratio (new)
  creepLimit: 0.03, // m x machine scale (new)

  // --- Contact stability ---------------------------------------------------
  // The hold is scaled by the fingers still touching the prize (a finger that
  // loses contact for longer than this no longer counts) and by how far the
  // prize has twisted from its grab pose.
  contactLossTime: 0.08, // s (new)
  tiltLimit: 1.2, // rad: hold reaches 0 at this twist (new)

  // --- Gantry and cable ----------------------------------------------------
  // accelerations and lift ease moved to clawSpeed.js (0.8)
  swayDamping: 1.5, // (0.5: 2.2). The head keeps swinging a little longer
  swayMax: 0.045, // m (0.5: 0.03)

  // --- Key machine ---------------------------------------------------------
  keyGrip: 0.514, // grip multiplier of the small key-machine claw (3.0: 0.45 / 0.875, so the key claw keeps its 0.6 strength)
};

// 3.0 — grip balance (prize machines; the key machine is left as it was)
// The hold computed at the grab (clamp model, see ClawMachine._evaluateGrip) is scaled here.
// Nothing is dropped on purpose: a lower hold only means the existing load / creep / slip physics
// lets go sooner (weight, lift and transport acceleration, cable swing).
export const GRIP_BALANCE = {
  holdScale: 0.97, // grip constraint x0.97 (on top of the -12.5 % finger torque in clawConfig.js)
  // 4.0: prize-machine claws press with this share of the finger motor torque (the real finger
  // contacts AND the grip constraint, which is computed from that torque). Key machine: unchanged.
  fingerTorque: 0.65, // 5.0 HARD: 0.93 x 0.7 (-30 %)
  // prize size vs the middle of the machine's size range: bigger = harder to pinch
  sizeFalloff: 0.8, // hold x (1 - 0.8 x (size / mid - 1)), clamped to sizeRange
  sizeRange: [0.88, 1.1],
  // weak zone in front of the prize hole: distance (machine units) from the hole's edge to the prize
  exitNear: 0.02, // at or nearer than this: weakest
  exitFar: 0.22, // from here on: no change (smooth in between)
  exitHold: 0.65, // hold x0.65 right in front of the hole (4.0: 0.75)
  // 4.0: two-stage claw, as in real machines: the motors hold with full power for the grab and lift,
  // then ease to carry power while the claw travels to the chute (smooth, by the share of the way
  // done). Nothing is dropped on purpose: a weaker hold only lets swing / braking / weight win sooner.
  carryHold: 0.75, // hold x0.75 when the claw arrives above the chute (4.0: 0.84)
  // 4.0: contact variation of each grab (plush squish, where the pads bite): hold x (1 +- up to 10 %),
  // triangular (most grabs close to 1). Off in the test bench.
  variance: 0.1,
};

// 3.0 — LUCKY POWER: a strong claw for one play, sometimes, after many coins (prize machines only)
// chance per play = 0 below minSpent coins since the last LUCKY, then
// baseChance + stepChance x floor((spent - minSpent) / stepCoins), at most maxChance.
//   e.g. 12 coins: 4 %, 22: 7 %, 32: 10 %, 42: 13 %, 52: 16 %, 62: 19 %, 72+: 22 %
export const LUCKY = {
  minSpent: 12, // coins spent on claw machines since the last LUCKY before there is any chance
  baseChance: 0.04,
  stepCoins: 10,
  stepChance: 0.03,
  maxChance: 0.22, // never a sure thing
  cooldownPlays: 5, // after a LUCKY, the next 5 plays can't be LUCKY (no streaks)
  torqueMul: 1.45, // finger motor torque (3.0: 1.3; x fingerTorque 0.93 = 1.35 of the full torque)
  holdMul: 1.5, // grip constraint (3.0: 1.45; on top of the lower base torque)
  breakMul: 1.4, // the constraint's tear-out cap
  exitRelief: 0.6, // the weak zone near the hole counts only 40 % during LUCKY
  carryRelief: 0.7, // 4.0: the carry-power drop counts only 30 % during LUCKY
};

/** 4.0: hold multiplier while carrying: 1 at the start of the way to the chute, carryHold above it. */
export function carryFactor(progress, lucky = false) {
  const t = Math.min(1, Math.max(0, progress));
  const drop = (1 - GRIP_BALANCE.carryHold) * t * t * (3 - 2 * t) * (lucky ? 1 - LUCKY.carryRelief : 1);
  return 1 - drop;
}

/** 4.0: contact variation of one grab (triangular, +- GRIP_BALANCE.variance). */
export function gripVariation(rand = Math.random) {
  return 1 + GRIP_BALANCE.variance * (rand() - rand());
}

/**
 * 3.0: hold multiplier of one grab on a prize machine.
 * sizeRatio = prize size / middle of the machine's size range; dist = machine units from the prize
 * to the edge of the hole (0 = right in front of it); lucky = LUCKY POWER play.
 */
export function gripBalanceFactor(sizeRatio, dist, lucky = false) {
  const B = GRIP_BALANCE;
  const size = Math.min(B.sizeRange[1], Math.max(B.sizeRange[0], 1 - B.sizeFalloff * (sizeRatio - 1)));
  const t = Math.min(1, Math.max(0, (dist - B.exitNear) / (B.exitFar - B.exitNear)));
  let exit = B.exitHold + (1 - B.exitHold) * t * t * (3 - 2 * t); // smooth
  let factor = B.holdScale * size;
  if (lucky) {
    exit = 1 - (1 - exit) * (1 - LUCKY.exitRelief);
    factor *= LUCKY.holdMul;
  }
  return { factor: factor * exit, size, exit };
}

// 5.0 HARD MODE (prize machines only; the key machine keeps the values in DIFFICULTY) -------------
// How the prize hangs and swings in a prize-machine claw. Softer and less damped than DIFFICULTY:
// it lags and swings more on the lift, the gantry's acceleration / braking and the stop at the top.
export const PRIZE_CLAW = {
  springOmega: 16, // rad/s, same as the key machine: a softer spring sags past maxStretch under its own weight
  springDamping: 0.35, // (key machine: 0.45)
  creepStart: 0.55, // slides in the fingers from 55 % of the hold (key machine: 0.6)
  slipTime: 0.12, // s of overload before it pops out (key machine: 0.15)
  swayDamping: 1.15, // claw head on its cable (key machine: 1.5)
  swayMax: 0.06, // m (key machine: 0.045)
};

// 5.0: how a prize fits the claw. sizeAbs = prize size / claw scale (1 = a size-1 prize in a
// size-1 claw). Small prizes pinch well but need a precise drop (the fingers only find them close
// to the axis); big ones are pinched by the finger sides only and the tips barely reach under them.
export const PRIZE_FIT = {
  pinchFalloff: 1.3, // pinch (friction) hold x (1 - 1.3 x (sizeAbs - 1)), clamped to pinchRange
  pinchRange: [0.55, 1.12],
  cradleFalloff: 2.0, // fingertips under the prize carry x (1 - 2 x (sizeAbs - 1)), clamped
  cradleRange: [0.3, 1.1],
  centerRange: [0.7, 1.15], // centering radius x sizeAbs, clamped (small prize = precise drop needed)
};
export function prizeFit(sizeAbs) {
  const F = PRIZE_FIT;
  const c = (v, [a, b]) => Math.min(b, Math.max(a, v));
  return {
    pinch: c(1 - F.pinchFalloff * (sizeAbs - 1), F.pinchRange),
    cradle: c(1 - F.cradleFalloff * (sizeAbs - 1), F.cradleRange),
    center: c(sizeAbs, F.centerRange),
  };
}

// 5.0: each plush kind's own physics (claw-machine prizes; keys and boxes unchanged).
// mass: x collider density (filling); friction: x plush friction (fabric, also in the grip model);
// head: x head-ball density (a heavy head raises the centre of mass: it tips over in the claw).
export const PRIZE_PHYSICS = {
  chick: { mass: 0.62, friction: 1.0, head: 1 }, // small fluffy ball, light filling
  bear: { mass: 1.05, friction: 1.12, head: 1.35 }, // long fur, big heavy head
  rabbit: { mass: 0.9, friction: 1.05, head: 1.2 },
  cat: { mass: 1.0, friction: 1.0, head: 1.25 },
  dog: { mass: 1.0, friction: 0.98, head: 1.3 },
  penguin: { mass: 0.88, friction: 0.85, head: 1 }, // satin: slippery (solid body: already heavy)
  dino: { mass: 1.05, friction: 0.9, head: 1 }, // felt, tail pulls the centre of mass back
  fox: { mass: 1.0, friction: 1.08, head: 1 }, // big tail off the axis
  mong: { mass: 0.85, friction: 0.88, head: 1 }, // smooth minky (solid body: already the heaviest)
};

// 6.0 PRIZE CHUTE EDGE (prize machines) ------------------------------------------------------------
// Prizes in front of the chute barrier (the 14 cm acrylic wall around the hole) are harder to grip
// because of where the fingers can go, not by a dice roll:
// - a fingertip pressed into / past the barrier plane is stopped by the wall: it presses the rail,
//   not the prize, and can't get under it (blockedClamp of its clamp force counts, no carrying);
// - a prize leaning on / over the barrier line is held unevenly (overhang);
// - in the zone in front of the chute, top-only and partial grabs hold less;
// - the hold lost to these makes the grab unstable: it swings more and slides earlier.
// Grabs that wrap the prize cleanly lose nothing here (only the 3.0 weak zone below exitFar).
export const CHUTE_EDGE = {
  zone: [0.07, 0.2], // m (machine units) from the prize centre to the hole: full at 7 cm (touching the barrier), none from 20 cm
  clearance: 0.012, // m: a fingertip closer than this to the barrier plane (or past it) is stopped by the wall
  barrierHeight: 0.14, // m above the deck (DIM.barrierHeight), plus a finger's thickness
  blockedClamp: 0.3,
  overhangLoss: 1.1, // hold x (1 - 1.1 x share of the prize width over the barrier line)
  overhangMin: 0.35,
  topOnly: 0.5, // pinch x (1 - 0.5 w) when no fingertip reaches below the prize's centre of mass
  partialLoss: 0.35, // opposition of a partial grab x (1 - 0.35 w)
  swing: 0.45, // grip spring damping x (1 - 0.45 x lost share)
  creep: 0.12, // micro-slip starts 0.12 x lost share earlier
};

/** Barrier walls of a hole rectangle (machine units): the side wall facing the play field and the back wall. */
export function chuteWalls(hole) {
  const sideX = Math.abs(hole.xMin) < Math.abs(hole.xMax) ? hole.xMin : hole.xMax;
  const sx = sideX === hole.xMax ? 1 : -1; // direction from the side wall into the play field
  return { sideX, sx, backZ: hole.zMin, hole };
}

/** Signed distances (positive = play-field side) of a point to the two barrier planes, where it faces them. */
export function wallDistances(p, walls, reach = 0) {
  const h = walls.hole;
  const sideD = (p.x - walls.sideX) * walls.sx; // > 0: play-field side of the side wall
  const backD = walls.backZ - p.z; // > 0: play-field side of the back wall
  // beside the side wall (or reaching over it), and behind the back wall (or reaching over it)
  const side = p.z > h.zMin - reach && p.z < h.zMax + reach && sideD > -reach ? sideD : Infinity;
  const back = backD > -reach && p.x > h.xMin - reach && p.x < h.xMax + reach && sideD < reach ? backD : Infinity;
  return { side, back };
}

/** 0 (machine centre) .. 1 (touching the barrier): weight of the chute-edge effects. */
export function chuteZone(distToHole) {
  const [a, b] = CHUTE_EDGE.zone;
  const t = Math.min(1, Math.max(0, (distToHole - a) / (b - a)));
  return 1 - t * t * (3 - 2 * t);
}

/** Share of the prize's width that is over a barrier line (leaning on the rail / sticking into the hole). */
export function overhangShare(p, halfW, walls) {
  const d = wallDistances(p, walls, halfW);
  const share = (x) => (x === Infinity ? 0 : Math.min(1, Math.max(0, (halfW - x) / (2 * halfW))));
  return Math.max(share(d.side), share(d.back));
}

/** A fingertip (machine units) that the barrier stops: at / past a barrier plane, below its top. */
export function tipBlocked(t, walls, deckY) {
  if (t.y > deckY + CHUTE_EDGE.barrierHeight + CHUTE_EDGE.clearance) return false;
  const d = wallDistances(t, walls, CHUTE_EDGE.clearance);
  return d.side < CHUTE_EDGE.clearance || d.back < CHUTE_EDGE.clearance;
}
