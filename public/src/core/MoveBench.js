import { OPT } from './Optimizations.js';

/**
 * Movement benchmark (settings -> 🧪 테스트 -> "이동 성능 (전/후)").
 *
 * Drives the player along fixed routes (autopilot) in seven situations and
 * measures every frame: FPS, frame time (avg / p95 / worst), 1% low, and the
 * CPU split (game logic, Rapier step, scene update, render) plus draw calls.
 * Each situation runs twice on the same route: "before" with every movement
 * optimisation of 0.6.1 switched off (OPT), "after" with them on. The
 * resolution is locked for the whole run so both see the same pixels.
 */
const ROUTES = {
  slow: [[-2.0, 6.6], [-2.6, 5.2], [-2.6, -6.6]],
  fast: [[0, 8.0], [-2.6, 5.2], [-2.6, -7.4], [2.6, -7.4], [2.6, 5.2], [0, 8.0]],
  tour: [[0, 8.0], [-2.6, 5.2], [-3.4, 0.2], [-8.6, 0.0], [-10.9, -1.0], [-10.9, -7.4], [-2.6, -7.6], [2.6, -7.6], [10.9, -7.4], [11.2, -0.9], [11.2, 4.6], [8.4, 7.4], [5.0, 8.6], [0, 8.0]],
  dense: [[-8.6, -7.6], [8.6, -7.6], [3.8, -7.0], [3.8, -3.0], [-3.8, -3.0], [-3.8, -0.6]],
  loop: [[-3.0, 5.4], [-3.0, -0.8], [3.0, -0.8], [3.0, 5.4], [-3.0, 5.4]],
  wall: [[11.2, -7.4], [11.2, 4.6]],
};
export const SCENARIOS = [
  { id: 'idle', name: '1. 정지', secs: 6, view: 'first', start: [0, 5.0, 0] },
  { id: 'slow', name: '2. 천천히 걷기', secs: 6, view: 'first', route: 'slow', run: false },
  { id: 'fast', name: '3. 빠르게 이동', secs: 6, view: 'first', route: 'fast', run: true },
  { id: 'tour', name: '4. 오락실 전체 순회', secs: 12, view: 'first', route: 'tour', run: true },
  { id: 'dense', name: '5. 기계 밀집 구역', secs: 8, view: 'first', route: 'dense', run: false },
  { id: 'view', name: '6. 1인칭/3인칭 전환', secs: 7, view: 'first', route: 'loop', run: false, toggleEvery: 1.2 },
  { id: 'pass', name: '7. 여러 기계 지나가기', secs: 6, view: 'third', route: 'wall', run: false, lookAround: true },
];
const WARMUP = 1.0;

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);

/** Follows a route (ping-pong), turning smoothly; optional head turns. */
class Autopilot {
  constructor(sc) {
    this.sc = sc;
    this.route = sc.route ? ROUTES[sc.route] : null;
    this.i = 1;
    this.dir = 1;
    this.t = 0;
    this.heading = sc.start ? sc.start[2] : 0;
  }

  drive(dt, move, game) {
    this.t += dt;
    const p = game.player;
    move.forward = 0;
    move.right = 0;
    move.run = !!this.sc.run;
    if (!this.route) return;
    const f = p.feet;
    let [tx, tz] = this.route[this.i];
    if (Math.hypot(tx - f.x, tz - f.z) < 0.5) {
      if (this.i + this.dir < 0 || this.i + this.dir >= this.route.length) this.dir = -this.dir;
      this.i += this.dir;
      [tx, tz] = this.route[this.i];
    }
    const want = yawTo(tx - f.x, tz - f.z);
    this.heading += Math.max(-4 * dt, Math.min(4 * dt, wrap(want - this.heading)));
    // look direction: along the walk, or swinging toward/away from the machines
    const look = this.sc.lookAround ? this.heading + Math.sin(this.t * 1.7) * 1.1 : this.heading;
    p.yaw = look;
    p.pitch = -0.08;
    // walk along `heading` whatever the camera looks at
    const dx = -Math.sin(this.heading);
    const dz = -Math.cos(this.heading);
    const fx = -Math.sin(look);
    const fz = -Math.cos(look);
    const rx = Math.cos(look);
    const rz = -Math.sin(look);
    const turnSlow = Math.abs(wrap(want - this.heading)) > 0.8 ? 0.35 : 1;
    move.forward = (dx * fx + dz * fz) * turnSlow;
    move.right = (dx * rx + dz * rz) * turnSlow;
  }
}

function stats(samples) {
  const n = samples.frame.length;
  if (!n) return null;
  const sorted = Array.from(samples.frame).sort((a, b) => a - b);
  const sum = samples.frame.reduce((a, b) => a + b, 0);
  const avg = (k) => samples[k].reduce((a, b) => a + b, 0) / n;
  const r = {
    frames: n,
    fps: (1000 * n) / sum,
    ms: sum / n,
    p95: sorted[Math.floor(n * 0.95)],
    p99: sorted[Math.min(n - 1, Math.floor(n * 0.99))],
    max: sorted[n - 1],
    logic: avg('logic'),
    step: avg('step'),
    scene: avg('scene'),
    render: avg('render'),
    calls: avg('calls'),
    tri: avg('tri'),
  };
  r.low1 = 1000 / r.p99;
  r.cpu = r.logic + r.step + r.scene + r.render;
  r.wait = Math.max(0, r.ms - r.cpu);
  // Bottleneck: what takes most of the frame (a fast frame waits for vsync)
  if (r.p95 < 18.5) r.bottleneck = '여유 (60FPS 유지)';
  else {
    const parts = { '게임 로직': r.logic, '물리 스텝': r.step, '장면 갱신': r.scene, '렌더 CPU(드로우콜)': r.render, 'GPU(화소·그림자)': r.wait };
    r.bottleneck = Object.entries(parts).sort((a, b) => b[1] - a[1])[0][0];
  }
  return r;
}

export class MoveBench {
  constructor(game) {
    this.game = game;
    this.running = false;
    this.results = [];
    this.text = '';
    this.onDone = null;
    this.onProgress = null;
  }

  start({ onProgress, onDone } = {}) {
    const g = this.game;
    if (this.running || g.test.running) return false;
    if (g.mode === 'machine') g.exitMachine();
    if (g.uiOpen) g.closeKeys();
    if (g.mode !== 'walk') return false;
    this.onProgress = onProgress;
    this.onDone = onDone;
    this.running = true;
    this.results = SCENARIOS.map((sc) => ({ sc, before: null, after: null }));
    this.queue = [];
    for (let i = 0; i < SCENARIOS.length; i++) for (const mode of ['before', 'after']) this.queue.push({ i, mode });
    this.prevLock = g.renderer.lockResolution;
    g.renderer.lockResolution = true; // same pixels for both runs
    this.prevView = g.cameraRig.mode;
    this._next();
    return true;
  }

  _setView(view) {
    const g = this.game;
    if (g.cameraRig.mode !== view) g.toggleView();
  }

  _next() {
    const g = this.game;
    this.job = this.queue.shift();
    if (!this.job) return this._finish();
    const sc = SCENARIOS[this.job.i];
    g.setOptimizations(this.job.mode === 'after');
    const r = sc.route ? ROUTES[sc.route] : null;
    const [x, z] = r ? r[0] : sc.start;
    const yaw = r ? yawTo(r[1][0] - r[0][0], r[1][1] - r[0][1]) : sc.start[2];
    g.player.teleport(x, z, yaw);
    this._setView(sc.view);
    this.pilot = new Autopilot({ ...sc, start: [x, z, yaw] });
    g.autopilot = this.pilot;
    this.t = 0;
    this.toggleT = 0;
    this.samples = { frame: [], logic: [], step: [], scene: [], render: [], calls: [], tri: [] };
    this.onProgress?.(`${sc.name} · ${this.job.mode === 'before' ? '수정 전(최적화 끔)' : '수정 후(최적화 켬)'} 측정 중… (${SCENARIOS.length * 2 - this.queue.length}/${SCENARIOS.length * 2})`);
  }

  /** Called every frame by the game (after the frame's timings are known). */
  update(dt) {
    if (!this.running || !this.job) return;
    const g = this.game;
    const sc = SCENARIOS[this.job.i];
    this.t += dt;
    if (sc.toggleEvery) {
      this.toggleT += dt;
      if (this.toggleT >= sc.toggleEvery) {
        this.toggleT = 0;
        g.toggleView();
      }
    }
    if (this.t > WARMUP) {
      const T = g.timings;
      const s = this.samples;
      s.frame.push(T.frame);
      s.logic.push(T.logic);
      s.step.push(T.step);
      s.scene.push(T.scene);
      s.render.push(T.render);
      s.calls.push(T.calls || 0);
      s.tri.push(T.triangles || 0);
    }
    if (this.t >= WARMUP + sc.secs) {
      this.results[this.job.i][this.job.mode] = stats(this.samples);
      this._next();
    }
  }

  _finish() {
    const g = this.game;
    this.running = false;
    this.job = null;
    g.autopilot = null;
    g.setOptimizations(true);
    g.renderer.lockResolution = this.prevLock;
    this._setView(this.prevView);
    g.player.teleport(0, 7.6, 0);
    this.text = this.report();
    this.onDone?.(this.text);
  }

  report() {
    const g = this.game;
    const R = g.renderer;
    const f = (v, d = 0) => (v === undefined || v === null || !Number.isFinite(v) ? '-' : v.toFixed(d));
    const pad = (s, n) => {
      // pad by display width (Korean characters count double)
      const w = [...String(s)].reduce((a, ch) => a + (/[ᄀ-ￜ]/.test(ch) ? 2 : 1), 0);
      return String(s) + ' '.repeat(Math.max(1, n - w));
    };
    const lines = [];
    lines.push(`이동 성능 테스트 · 품질 ${R.quality} · 해상도 ${R.resolutionLabel} 고정 · 화면 ${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio || 1}x · CPU 스레드 ${navigator.hardwareConcurrency ?? '?'}`);
    lines.push('전 = 0.6.1 최적화 끔, 후 = 켬 (같은 경로)');
    lines.push('');
    lines.push(pad('상황', 22) + pad('FPS 전→후', 14) + pad('1%최저 전→후', 15) + pad('프레임ms 전→후', 17) + pad('p95 전→후', 15) + '후 병목');
    for (const { sc, before: b, after: a } of this.results) {
      if (!b || !a) continue;
      lines.push(
        pad(sc.name, 22) +
          pad(`${f(b.fps)}→${f(a.fps)}`, 14) +
          pad(`${f(b.low1)}→${f(a.low1)}`, 15) +
          pad(`${f(b.ms, 1)}→${f(a.ms, 1)}`, 17) +
          pad(`${f(b.p95, 1)}→${f(a.p95, 1)}`, 15) +
          a.bottleneck,
      );
    }
    lines.push('');
    lines.push('CPU 시간 (ms, 전→후): 로직 · 물리 스텝 · 장면 갱신 · 렌더 / 드로우콜 · 최악 프레임');
    for (const { sc, before: b, after: a } of this.results) {
      if (!b || !a) continue;
      lines.push(
        pad(sc.name, 22) +
          `${f(b.logic, 2)}→${f(a.logic, 2)} · ${f(b.step, 2)}→${f(a.step, 2)} · ${f(b.scene, 2)}→${f(a.scene, 2)} · ${f(b.render, 2)}→${f(a.render, 2)}` +
          ` / ${f(b.calls)}→${f(a.calls)} · ${f(b.max, 0)}→${f(a.max, 0)}ms`,
      );
    }
    lines.push('');
    lines.push('* 브라우저는 화면 주사율(보통 60Hz)에 맞춰 그리므로 FPS는 60 근처에서 멈춥니다. 차이는 1% 최저·p95·CPU 시간에서 보입니다.');
    return lines.join('\n');
  }
}
void OPT;
