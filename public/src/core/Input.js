const PREVENT = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** Keyboard + pointer-lock mouse input with per-frame edge detection. */
export class Input {
  constructor(element) {
    this.element = element;
    this.keys = new Set();
    this.pressed = new Set();
    this.pressTime = {}; // code -> event time (performance.now() clock) of the last press (1.0: timing judgement)
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.locked = false;
    this.onLockChange = null;
    this.lockWorks = false;

    window.addEventListener('keydown', (e) => {
      if (PREVENT.has(e.code)) e.preventDefault();
      if (!e.repeat) {
        this.pressed.add(e.code);
        this.pressTime[e.code] = e.timeStamp || performance.now();
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    document.addEventListener('mousemove', (e) => {
      // Without pointer lock (e.g. inside a sandboxed frame), drag to look.
      if (!this.locked && !(e.buttons & 1)) return;
      // Some browsers report spikes on lock/unlock; clamp them.
      this.mouseDX += Math.max(-250, Math.min(250, e.movementX || 0));
      this.mouseDY += Math.max(-250, Math.min(250, e.movementY || 0));
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.element;
      if (this.locked) this.lockWorks = true;
      this.mouseDX = 0;
      this.mouseDY = 0;
      this.onLockChange?.(this.locked);
    });
  }

  requestLock() {
    if (this.locked || !this.element.requestPointerLock) return;
    try {
      const r = this.element.requestPointerLock();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch {
      /* the browser refused (e.g. too soon after leaving lock) */
    }
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  down(code) {
    return this.keys.has(code);
  }

  anyDown(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  justPressed(code) {
    return this.pressed.has(code);
  }

  /** -1..1 from two sets of keys. */
  axis(negCodes, posCodes) {
    return (posCodes.some((c) => this.keys.has(c)) ? 1 : 0) - (negCodes.some((c) => this.keys.has(c)) ? 1 : 0);
  }

  consumeMouse() {
    const d = this._mouse || (this._mouse = { x: 0, y: 0 });
    d.x = this.mouseDX;
    d.y = this.mouseDY;
    this.mouseDX = 0;
    this.mouseDY = 0;
    return d;
  }

  endFrame() {
    this.pressed.clear();
  }
}
