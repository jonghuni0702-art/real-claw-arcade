// On-screen controls for phones/tablets. They feed the same Input object
// the keyboard uses, so the game logic doesn't know the difference.

const BUTTONS = {
  walk: [
    { id: 'use', label: '이용', code: 'KeyE', big: true },
    { id: 'view', label: '시점', code: 'KeyF' },
    { id: 'bag', label: '인형', code: 'Tab' },
    { id: 'gfx', label: '그래픽', code: 'KeyG' },
    { id: 'res', label: '해상도', code: 'KeyR' },
  ],
  rotary: [
    { id: 'push', label: 'PUSH', code: 'Space', big: true },
    { id: 'coin', label: '코인', code: 'KeyC' },
    { id: 'target', label: '목표 ▶', code: 'KeyD' },
    { id: 'level', label: '난이도', code: 'KeyV' },
    { id: 'cam', label: '카메라', code: 'KeyF' },
    { id: 'exit', label: '나가기', code: 'KeyE' },
  ],
  slime: [], // 1.1: the slime toolbar (HUD) has the buttons; fingers touch the slime
  machine: [
    { id: 'drop', label: '내리기', code: 'Space', big: true },
    { id: 'coin', label: '코인', code: 'KeyC' },
    { id: 'cam', label: '카메라', code: 'KeyF' },
    { id: 'exit', label: '나가기', code: 'KeyE' },
    { id: 'gfx', label: '그래픽', code: 'KeyG' },
  ],
};

export function isTouchDevice() {
  return window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window;
}

export class TouchControls {
  constructor(input, getMode) {
    this.input = input;
    this.getMode = getMode;
    this.mode = null;
    this.stickId = null;
    this.lookId = null;
    this.lookLast = { x: 0, y: 0 };

    const root = document.createElement('div');
    root.id = 'touch';
    root.innerHTML = `
      <div id="stick-zone"><div id="stick-base"><div id="stick-knob"></div></div></div>
      <div id="touch-buttons"></div>`;
    document.body.appendChild(root);
    document.body.classList.add('touch');
    this.root = root;
    this.zone = root.querySelector('#stick-zone');
    this.base = root.querySelector('#stick-base');
    this.knob = root.querySelector('#stick-knob');
    this.buttons = root.querySelector('#touch-buttons');

    this._bindStick();
    this._bindLook();
    setInterval(() => this._syncMode(), 150);
    this._syncMode();
  }

  _setKey(code, on) {
    if (on) this.input.keys.add(code);
    else this.input.keys.delete(code);
  }

  _bindStick() {
    const radius = 52;
    const move = (t) => {
      const r = this.base.getBoundingClientRect();
      let dx = t.clientX - (r.left + r.width / 2);
      let dy = t.clientY - (r.top + r.height / 2);
      const len = Math.hypot(dx, dy);
      if (len > radius) {
        dx = (dx / len) * radius;
        dy = (dy / len) * radius;
      }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const x = dx / radius;
      const y = dy / radius;
      this._setKey('KeyD', x > 0.35);
      this._setKey('KeyA', x < -0.35);
      this._setKey('KeyS', y > 0.35);
      this._setKey('KeyW', y < -0.35);
      this._setKey('ShiftLeft', Math.hypot(x, y) > 0.95 && this.mode === 'walk');
    };
    const end = () => {
      this.stickId = null;
      this.knob.style.transform = '';
      for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft']) this._setKey(k, false);
    };
    this.zone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0];
      this.stickId = t.identifier;
      move(t);
    }, { passive: false });
    this.zone.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) if (t.identifier === this.stickId) move(t);
    }, { passive: false });
    const onEnd = (e) => {
      for (const t of e.changedTouches) if (t.identifier === this.stickId) end();
    };
    this.zone.addEventListener('touchend', onEnd);
    this.zone.addEventListener('touchcancel', onEnd);
  }

  _bindLook() {
    // Drag anywhere else on the screen to look around
    const canvas = document.querySelector('#app');
    canvas.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.lookId !== null) return;
      const t = e.changedTouches[0];
      this.lookId = t.identifier;
      this.lookLast = { x: t.clientX, y: t.clientY };
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier !== this.lookId) continue;
        this.input.mouseDX += (t.clientX - this.lookLast.x) * 1.6;
        this.input.mouseDY += (t.clientY - this.lookLast.y) * 1.6;
        this.lookLast = { x: t.clientX, y: t.clientY };
      }
    }, { passive: false });
    const onEnd = (e) => {
      for (const t of e.changedTouches) if (t.identifier === this.lookId) this.lookId = null;
    };
    canvas.addEventListener('touchend', onEnd);
    canvas.addEventListener('touchcancel', onEnd);
  }

  _syncMode() {
    const mode = this.getMode();
    if (mode === this.mode) return;
    this.mode = mode;
    this.buttons.innerHTML = '';
    // at a slime desk every finger is for the slime: no joystick zone
    this.zone.style.display = mode === 'slime' ? 'none' : '';
    for (const b of BUTTONS[mode] || []) {
      const el = document.createElement('button');
      el.className = 'tbtn' + (b.big ? ' big' : '');
      el.textContent = b.label;
      el.addEventListener('touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.input.pressed.add(b.code);
        this.input.pressTime[b.code] = e.timeStamp || performance.now();
        el.classList.add('down');
      }, { passive: false });
      const up = () => el.classList.remove('down');
      el.addEventListener('touchend', up);
      el.addEventListener('touchcancel', up);
      // Mouse fallback (touch laptops / desktop testing)
      el.addEventListener('click', (e) => {
        this.input.pressed.add(b.code);
        this.input.pressTime[b.code] = e.timeStamp || performance.now();
      });
      this.buttons.appendChild(el);
    }
  }

  show(v) {
    this.root.style.display = v ? '' : 'none';
  }
}
