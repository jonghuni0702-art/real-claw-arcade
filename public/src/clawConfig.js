// REAL CLAW ARCADE — claw mechanics (0.7)
//
// How the fingers are driven and how a grip forms. Units are Rapier's (SI):
// metres, kilograms, seconds, radians, newtons, newton-metres. Values are
// given for claw scale 1 and scaled with the claw: lengths x k, masses x k^3,
// torques x k^4 (k = machine scale x claw scale), so a big claw behaves like a
// small one with bigger prizes.
//
// Each finger is a dynamic Rapier body on a revolute joint (JointData.revolute)
// at its hinge, driven by the joint motor in force mode
// (MotorModel.ForceBased, configureMotorVelocity). A velocity motor with
// damping d gives torque = d x (target speed - finger speed): the finger closes
// at `closingSpeed` while free, and pushes with d x closingSpeed =
// `closingTorque` once a prize blocks it (speeds: clawSpeed.js), without ever stopping the motion
// command. All fingers get the same motor, so they press equally.
// If this Rapier build lacks the joint-motor API, the claw falls back to
// position-driven (kinematic) fingers and says so in the test bench.
//
// Checked with `npm run test:claw` (tools/claw_sim.mjs): finger closing
// dynamics, stall torque, collider fit, grip forces vs prize weights.

export const CLAW_CONFIG = {
  fingerDrive: 'motor', // 'motor' (joint motor, default) | 'kinematic' (0.6 behaviour)

  // --- Closing ---------------------------------------------------------------
  closingTorque: 0.175, // N·m per finger at the hinge when blocked (stall torque). 3.0: was 0.2 (-12.5 %)
  // closingSpeed / openingSpeed: see clawSpeed.js (0.8). The motor damping is
  // closingTorque / closingSpeed, so a faster close keeps the same stall torque.
  openAngle: 0.85, // rad, joint limit when open (0 = finger straight down along its profile)
  maxClosingAngle: -0.08, // rad, joint limit when closed: slightly past straight, the tips meet under a prize

  // --- Finger shape (machine/fingerShape.js) -----------------------------------
  fingerLength: 1.0, // scale of the finger profile (1 = 17 cm prong at claw scale 1)
  fingerMass: 0.016, // kg per finger (aluminium prong)
  fingerFriction: 0.9, // metal prong
  padFriction: 1.6, // rubber pads on the inner side of the tips

  // --- Grip ----------------------------------------------------------------
  contactThreshold: 0.25, // N: a finger pressing at least this hard on a prize counts as gripping
  contactDistance: 0.003, // m: contact manifold points closer than this count
  gripStability: 0.8, // share of the clamp model carried by the damped grip constraint (rest = real friction); 0.8 = smallest value that still carries a 3 cm off-centre 3-finger grab with the constraint alone (as in 0.6)
  breakForce: 6.0, // N: the grip constraint never pulls harder than this (x k^3), above it the prize tears loose
  liftingForce: 4.0, // N: cable motor pull (x k^3); a heavier load lifts more slowly
  landingClearance: 0.004, // m: head stops this far above the top of the prize (0.6: 0.02)
  settleTime: 0.15, // s a blocked finger must be still before closing counts as complete
};
