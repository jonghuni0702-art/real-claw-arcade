/**
 * Motor-driven fingers (0.7): the same interface as FingerController, but the
 * fingers are dynamic Rapier bodies on revolute joints and the physics engine
 * moves them. This class only sets the joint motors and READS the result:
 *
 *  - close(): every motor gets the same target speed (-closingSpeed). A finger
 *    that hits a prize stops because the prize pushes back, not because the
 *    command stops; it keeps pressing with the stall torque. The others keep
 *    closing until they touch something or reach the joint limit.
 *  - angles come from the bodies' rotations (ClawMechanism.readFingerAngle),
 *    so the drawn claw is exactly the simulated one.
 *  - closeComplete: every finger is at its closed limit, or has been still
 *    (blocked) for settleTime.
 */
export class FingerMotors {
  constructor(mech, { openAngle, closedLimit, closingSpeed, openingSpeed, settleTime = 0.15 }) {
    this.mech = mech;
    this.openAngle = openAngle;
    this.closedAngle = closedLimit;
    this.closingSpeed = closingSpeed;
    this.openingSpeed = openingSpeed;
    this.settleTime = settleTime;
    this.target = closedLimit;
    this.elapsed = 0;
    this.fingers = Array.from({ length: mech.fingerCount }, () => ({
      angle: closedLimit,
      omega: 0,
      stalled: false,
      plush: null,
      part: -1,
      force: 0,
      still: 0,
      motor: NaN,
    }));
    this.read(0);
  }

  get closing() {
    return this.target <= this.closedAngle + 1e-6;
  }

  open(target = this.openAngle) {
    this.target = target;
    this.elapsed = 0;
    this._drive();
  }

  close() {
    this.target = this.closedAngle;
    this.elapsed = 0;
    this._drive();
  }

  /** Timeout recovery: put the fingers at the target angle at once. */
  snap() {
    this.mech.snapFingers(this.target);
    this.read(0);
    for (const f of this.fingers) {
      f.still = this.settleTime;
      f.stalled = false;
    }
  }

  _drive() {
    const v = this.closing ? -this.closingSpeed : this.openingSpeed;
    this.mech.wakeFingers();
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      if (f.motor !== v) {
        f.motor = v;
        this.mech.setFingerMotor(i, v);
      }
    }
  }

  read(dt) {
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      const a = this.mech.readFingerAngle(i);
      if (dt > 0) {
        const w = (a - f.angle) / dt;
        f.omega += (w - f.omega) * 0.5; // light filter: contact jitter is not motion
      }
      f.angle = a;
    }
  }

  /** sense(i) -> { blocked, plush, part, force } | null (real contacts of finger i) */
  step(dt, sense) {
    this.elapsed += dt;
    this.read(dt);
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      const s = sense(i);
      f.still = Math.abs(f.omega) < 0.08 ? f.still + dt : 0;
      if (s && s.blocked) {
        f.plush = s.plush;
        f.part = s.part;
        f.force = s.force ?? 0;
        // pressing on a prize: touching it and held back (not at the joint limit)
        f.stalled = Math.abs(f.omega) < 0.15 && f.angle > this.closedAngle + 0.02;
      } else {
        f.stalled = false;
        f.plush = null;
        f.part = -1;
        f.force = 0;
      }
    }
  }

  get commandDone() {
    return this.closing ? this.closeComplete : this.fullyOpen;
  }

  get closeComplete() {
    if (!this.closing || this.elapsed < 0.1) return false;
    return this.fingers.every((f) => f.angle <= this.closedAngle + 0.01 || f.still >= this.settleTime);
  }

  /** Open, or held partly closed by neighbouring prizes and no longer moving. */
  get openDone() {
    if (this.closing || this.elapsed < 0.1) return false;
    return this.fingers.every((f) => f.angle >= this.openAngle - 0.05 || f.still >= this.settleTime);
  }

  get fullyClosed() {
    return this.fingers.every((f) => f.angle <= this.closedAngle + 0.05);
  }

  get fullyOpen() {
    return !this.closing && this.fingers.every((f) => f.angle >= this.openAngle - 0.05);
  }

  stalledOn(plush) {
    const out = [];
    for (let i = 0; i < this.fingers.length; i++) if (this.fingers[i].stalled && this.fingers[i].plush === plush) out.push(i);
    return out;
  }

  angles() {
    return this.fingers.map((f) => f.angle);
  }
}
