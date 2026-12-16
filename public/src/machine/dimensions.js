// Claw machine dimensions in machine-local metres.
// Origin = floor centre of the cabinet footprint, +z = front (player side),
// +x = player's right when facing the machine.

export const DIM = {
  halfWidth: 0.56, // lower cabinet x extent
  halfDepth: 0.5, // lower cabinet z extent
  baseHeight: 0.85, // play-field floor surface
  glassTop: 1.78,
  headerTop: 2.18,
  inner: { x: 0.5, z: 0.45 }, // play field half extents (inside the glass)
  hole: { xMin: -0.5, xMax: -0.2, zMin: 0.15, zMax: 0.45 }, // prize hole (front-left)
  barrierHeight: 0.14,
  railY: 1.745,
  carriageY: 1.7, // carriage centre
  cableTopY: 1.672, // where the cable leaves the carriage
  headRestY: 1.52, // claw head origin (finger pivot plane) when parked
  clawRange: { x: 0.34, z: 0.29 }, // carriage travel limits (|x|, |z|)
  home: { x: -0.34, z: 0.29 }, // parked above the prize hole
  playSpot: { x: 0.05, z: 1.05 }, // where the player stands while playing
};

// Finger geometry (finger-local frame: origin = hinge, +x = radially outward,
// +y = up). Positive hinge angle opens the finger.
export const FINGER = {
  pivotRadius: 0.032,
  p0: [0, 0],
  p1: [0.038, -0.105],
  p2: [-0.012, -0.17],
  tipRadius: 0.01,
  halfThick: 0.0075,
  halfWidth: 0.011,
};

/** Lowest point of a closed finger below the hinge plane. */
export const CLOSED_TIP_DEPTH = -FINGER.p2[1] + FINGER.tipRadius;
