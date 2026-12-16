/**
 * Finger drive for a 2- or 3-finger claw - pure logic, no Three.js / Rapier,
 * so it can be unit-tested.
 *
 * Two values per finger, never written by two systems:
 *  - `command`: ONE shared commanded angle, animated at constant speed toward
 *    the target (fully open / fully closed). All fingers share it, so the claw
 *    stays symmetric.
 *  - `angle`: the actual finger angle. It follows the command, except that a
 *    closing finger stops ("stalls") when it presses against a prize, like a
 *    real solenoid claw. If the prize goes away, the finger resumes closing.
 * The visual mesh and the physics collider are both driven from `angle` only.
 *
 * Closing is "complete" only when the command has reached fully-closed and
 * every finger is either fully closed or stalled and still.
 */
export class FingerController {
  constructor(count, { openAngle, closedAngle, openSpeed, closeSpeed, backoffSpeed = 0.25, settleTime = 0.12, eps = 1e-3 }) {
    this.count = count;
    this.openAngle = openAngle;
    this.closedAngle = closedAngle;
    this.openSpeed = openSpeed;
    this.closeSpeed = closeSpeed;
    this.backoffSpeed = backoffSpeed;
    this.settleTime = settleTime;
    this.eps = eps;
    this.command = closedAngle;
    this.target = closedAngle;
    this.fingers = Array.from({ length: count }, () => ({ angle: closedAngle, stalled: false, plush: null, part: -1, still: 0 }));
  }

  open(target = this.openAngle) {
    this.target = target;
  }

  close() {
    this.target = this.closedAngle;
  }

  /** Snap everything to the target (timeout recovery). */
  snap() {
    this.command = this.target;
    for (const f of this.fingers) {
      f.angle = this.target;
      f.stalled = false;
      f.plush = null;
      f.still = 0;
    }
  }

  /**
   * sense(i) -> { blocked, plush, part, deep } : is finger i pressing on a prize?
   * Only called for fingers that still need to close.
   */
  step(dt, sense) {
    const d = this.target - this.command;
    const speed = d < 0 ? this.closeSpeed : this.openSpeed;
    this.command = Math.abs(d) <= speed * dt ? this.target : this.command + Math.sign(d) * speed * dt;

    for (let i = 0; i < this.count; i++) {
      const f = this.fingers[i];
      const before = f.angle;
      if (f.angle > this.command + this.eps) {
        // needs to close: blocked by a prize?
        const s = sense(i);
        if (s && s.blocked) {
          f.stalled = true;
          f.plush = s.plush ?? null;
          f.part = s.part ?? -1;
          if (s.deep) f.angle = Math.min(this.openAngle, f.angle + this.backoffSpeed * dt);
        } else {
          f.stalled = false;
          f.plush = null;
          f.part = -1;
          f.angle = Math.max(this.command, f.angle - this.closeSpeed * dt);
        }
      } else if (f.angle < this.command - this.eps) {
        // opening is never blocked
        f.stalled = false;
        f.plush = null;
        f.angle = Math.min(this.command, f.angle + this.openSpeed * dt);
      } else {
        f.angle = this.command;
        f.stalled = false;
        f.plush = null;
        f.part = -1;
      }
      f.still = Math.abs(f.angle - before) < 1e-5 ? f.still + dt : 0;
    }
  }

  get commandDone() {
    return Math.abs(this.command - this.target) < this.eps;
  }

  /** Close finished: command fully closed, each finger closed or stalled & still. */
  get closeComplete() {
    if (!this.commandDone || Math.abs(this.target - this.closedAngle) > this.eps) return false;
    return this.fingers.every((f) => Math.abs(f.angle - this.closedAngle) < this.eps || (f.stalled && f.still >= this.settleTime));
  }

  /** Open as far as it goes (kinematic fingers always reach the target). */
  get openDone() {
    return this.fullyOpen;
  }

  get fullyClosed() {
    return this.commandDone && this.fingers.every((f) => Math.abs(f.angle - this.closedAngle) < this.eps);
  }

  get fullyOpen() {
    return this.commandDone && this.fingers.every((f) => Math.abs(f.angle - this.target) < this.eps) && this.target >= this.openAngle - this.eps;
  }

  /** Fingers stalled on a given prize. */
  stalledOn(plush) {
    const out = [];
    this.fingers.forEach((f, i) => {
      if (f.stalled && f.plush === plush) out.push(i);
    });
    return out;
  }

  angles() {
    return this.fingers.map((f) => f.angle);
  }
}
