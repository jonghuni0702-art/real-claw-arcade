// REAL CLAW ARCADE — claw speeds and motion profile (0.8)
//
// Every speed of the claw lives here: gantry, cable, fingers, waits.
// Units: metres per second (machine-local, x machine scale in the world),
// m/s² for accelerations, m/s³ for jerk, rad/s for the fingers, seconds.
//
// 0.8 made the claw about 1.5x faster than 0.7 (values in brackets) while
// the grip physics stay the same: the fingers still close on Rapier joint
// motors with the same stall torque (closingTorque in clawConfig.js), the
// carry with a prize keeps gentler accelerations than the empty claw, and
// every start and stop goes through a jerk-limited S-curve (no sudden jolts
// that would shake a prize loose). Checked with `npm run test:speed`
// (tools/speed_sim.mjs): stable grips still reach the chute.

export const CLAW_SPEED = {
  // --- Gantry, player-controlled (MOVING) ------------------------------------
  moveSpeed: 0.3, // m/s per axis (0.2)
  moveAccel: 1.8, // m/s² to speed up (1.1)
  brakeAccel: 2.4, // m/s² to stop (1.1)
  moveJerk: 30, // m/s³: how fast the acceleration itself builds up (S-curve)
  inputResponse: 0.03, // s: joystick smoothing (0 = raw keys); short, so it feels immediate

  // --- Gantry, automatic -----------------------------------------------------
  carrySpeed: 0.3, // m/s with a prize, to the chute (0.24)
  carryAccel: 1.2, // m/s² (1.1): a prize hangs in the fingers, starts stay soft
  carryBrake: 1.3, // m/s² (1.1)
  returnSpeed: 0.42, // m/s empty, back home (0.24)
  returnAccel: 2.0, // m/s²
  returnBrake: 2.4, // m/s²
  autoJerk: 20, // m/s³

  // --- Cable -----------------------------------------------------------------
  descendSpeed: 0.42, // m/s (0.26)
  descendEaseTime: 0.12, // s to reach full descent speed
  landingSlowZone: 0.05, // m above the prize/floor where the descent slows down
  landingSpeed: 0.16, // m/s at the moment of touch-down
  liftSpeed: 0.34, // m/s (0.22)
  liftEaseTime: 0.3, // s to reach lift speed (0.4)
  liftArriveZone: 0.035, // m below the top where the lift slows down (no jolt at the stop)

  // --- Fingers (Rapier joint motors) ----------------------------------------
  closingSpeed: 2.0, // rad/s while free: open -> closed in ~0.47 s (1.3 rad/s, 0.68 s)
  openingSpeed: 2.8, // rad/s (1.8)

  // --- Waits -----------------------------------------------------------------
  releaseWait: 0.6, // s with the fingers open over the chute (0.9)
};
