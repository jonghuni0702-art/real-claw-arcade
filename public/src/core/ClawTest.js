import * as THREE from 'three';
import { CLAW } from '../config.js';
import { DIM } from '../machine/dimensions.js';
import { S } from '../machine/ClawMachine.js';
import { keyByNumber } from '../world/KeyData.js';

/**
 * In-game claw test bench, running the real Rapier simulation on the first
 * machine (LUCKY CLAW, prize hole on the left). Two modes:
 *  - Scenarios: scripted drops on one prize at known offsets.
 *  - 20-cycle run: 20 consecutive plays on the normal prize pile, checking
 *    the state order, timeouts, full finger closure and the return home.
 * Open it from the settings panel or with the T key.
 */
const SCENARIOS = [
  { name: '정중앙 · 앉은 곰', type: 'bear', x: 0.15, z: -0.12, dx: 0, dz: 0, upright: true },
  { name: '2cm 빗나감 · 곰', type: 'bear', x: 0.15, z: -0.12, dx: 0.02, dz: 0, upright: true },
  { name: '4cm 빗나감 · 곰', type: 'bear', x: 0.15, z: -0.12, dx: 0.04, dz: 0, upright: true },
  { name: '7cm 빗나감 · 곰', type: 'bear', x: 0.15, z: -0.12, dx: 0.05, dz: 0.05, upright: true },
  { name: '정중앙 · 누운 강아지', type: 'dog', x: 0.2, z: 0.05, dx: 0, dz: 0, upright: false },
  { name: '정중앙 · 펭귄', type: 'penguin', x: 0.1, z: 0.1, dx: 0, dz: 0, upright: true },
  { name: '정중앙 · 병아리', type: 'chick', x: -0.05, z: -0.2, dx: 0, dz: 0, upright: true },
  { name: '배출구 근처 · 고양이', type: 'cat', x: -0.06, z: 0.02, dx: 0, dz: 0, upright: true },
];
// Key machine (MINI KEY): one cube + key at known offsets
const KEY_SCENARIOS = [
  { name: '정중앙 · 열쇠 큐브', key: 3, x: 0.15, z: -0.12, dx: 0, dz: 0 },
  { name: '1.5cm 빗나감 · 열쇠 큐브', key: 5, x: 0.15, z: -0.12, dx: 0.015, dz: 0 },
  { name: '3cm 빗나감 · 열쇠 큐브', key: 9, x: 0.15, z: -0.12, dx: 0.03, dz: 0 },
  { name: '5cm 빗나감 · 열쇠 큐브', key: 13, x: 0.15, z: -0.12, dx: 0.035, dz: 0.035 },
  { name: '배출구 근처 · 열쇠 큐브', key: 16, x: -0.06, z: 0.02, dx: 0, dz: 0 },
];
// 0.7 grip test: six situations, each repeated (real Rapier physics). x/z are
// machine-local (metres); crowd = extra prizes pressed around the target.
const GRIP_SCENARIOS = [
  { id: 'center', name: '1. 인형 중앙 잡기', type: 'bear', x: 0.15, z: -0.12, dx: 0, dz: 0, upright: true },
  { id: 'edge', name: '2. 인형 가장자리 잡기', type: 'bear', x: 0.15, z: -0.12, dx: 0.045, dz: 0.0, upright: true },
  { id: 'crowd', name: '3. 여러 개 밀어내며 잡기', type: 'bear', x: 0.15, z: -0.12, dx: 0, dz: 0, upright: true, crowd: true },
  { id: 'wrap', name: '4. 감싸기 (누운 인형)', type: 'dog', x: 0.15, z: -0.12, dx: 0, dz: 0, upright: false },
  { id: 'lift', name: '5. 들어 올리기 (가벼운 인형)', type: 'chick', x: 0.15, z: -0.12, dx: 0.01, dz: 0, upright: true },
  { id: 'drop', name: '6. 이동 중 낙하 (어설픈 파지)', type: 'penguin', x: 0.25, z: -0.2, dx: 0.035, dz: 0.03, upright: true },
];
// 6.0 PRIZE CHUTE EDGE: the same prize at the chute barrier / in the machine centre (machine units for
// a hole on the left; mirrored for right-hand holes). sy: spawn height above the deck (3: dropped onto
// the barrier rail so it leans on it).
const CHUTE_SCENARIOS = [
  { id: 'front', name: '1. 배출구 바로 앞 · 정면', type: 'cat', x: -0.125, z: 0.3, dx: 0, dz: 0, upright: true },
  { id: 'side', name: '2. 배출구 바로 앞 · 측면', type: 'cat', x: -0.125, z: 0.3, dx: 0, dz: 0.035, upright: true },
  { id: 'rail', name: '3. 가장자리에 걸친 인형', type: 'cat', x: -0.175, z: 0.3, dx: 0, dz: 0, upright: true, sy: 0.3 },
  { id: 'centre', name: '4. 중앙 인형', type: 'cat', x: 0.15, z: -0.12, dx: 0, dz: 0, upright: true },
  { id: 'wrap', name: '5. 배출구 앞 · 정확히 감싸기', type: 'cat', x: -0.09, z: 0.3, dx: 0, dz: 0, upright: true },
];
// 5.0 HARD MODE long run (real Rapier physics): plays on the standard machine's pile, each aimed at a
// random prize with a player's aiming error (Rayleigh, sigma = aimSigma claw units); the pile is
// restocked every `restock` plays. The last `lucky` plays run with LUCKY POWER on.
const HARD_RUN = { normal: 120, lucky: 40, aimSigma: 0.025, restock: 15 };
const EXPECTED = [
  'IDLE>MOVING', 'MOVING>DESCENDING', 'DESCENDING>CLOSING', 'CLOSING>LIFTING', 'LIFTING>TRANSPORTING',
  'TRANSPORTING>RELEASING', 'RELEASING>RETURNING', 'RETURNING>RESETTING', 'RESETTING>IDLE',
];

export class ClawTest {
  constructor(game) {
    this.game = game;
    this.running = false;
    this.mode = null;
    this.results = [];
    this.panel = document.getElementById('test-panel');
    this.out = document.getElementById('test-output');
    this.torque = document.getElementById('test-grab');
    this.fric = document.getElementById('test-carry');
    this.torqueVal = document.getElementById('test-grab-val');
    this.fricVal = document.getElementById('test-carry-val');
    this.torque.min = '0.05';
    this.torque.max = '0.6';
    this.torque.step = '0.01';
    this.fric.min = '0.3';
    this.fric.max = '1.5';
    this.fric.step = '0.05';
    const sync = () => {
      CLAW.closeTorque = Number(this.torque.value);
      CLAW.friction = Number(this.fric.value);
      this.torqueVal.textContent = CLAW.closeTorque.toFixed(2);
      this.fricVal.textContent = CLAW.friction.toFixed(2);
    };
    this.torque.value = String(CLAW.closeTorque);
    this.fric.value = String(CLAW.friction);
    this.torque.addEventListener('input', sync);
    this.fric.addEventListener('input', sync);
    sync();
    this.machineSel = document.getElementById('test-machine');
    this.repeatSel = document.getElementById('test-repeat');
    document.getElementById('test-run').addEventListener('click', () => this.start('scenarios'));
    document.getElementById('test-grip')?.addEventListener('click', () => this.start('grip'));
    document.getElementById('test-chute')?.addEventListener('click', () => this.start('grip', CHUTE_SCENARIOS));
    document.getElementById('test-loop').addEventListener('click', () => this.start('loop'));
    document.getElementById('test-hard')?.addEventListener('click', () => this.start('hard'));
    document.getElementById('test-close').addEventListener('click', () => this.close());
  }

  open() {
    this.panel.classList.remove('hidden');
    if (!this.results.length) {
      this.out.textContent =
        '실제 물리로 시험합니다. 위에서 기계를 고르세요 (인형: LUCKY CLAW / 열쇠: MINI KEY).\n' +
        '· 상황별 테스트: 정해진 위치/빗나감으로 (약 1~2분)\n' +
        '· 연속 20회: 쌓인 상품 위에서 20번 연속 작동, 상태 순서·타임아웃·집게 닫힘·복귀 확인 (약 3~4분)\n' +
        '· 표시: 접촉 유지(최저) · 최대 기울기 · 미끄러진 거리 · 최대 부하/유지력';
    }
  }

  close() {
    this.panel.classList.add('hidden');
  }

  toggle() {
    if (this.panel.classList.contains('hidden')) this.open();
    else this.close();
  }

  get scenarios() {
    return this.machine?.spec.prizes.keys ? KEY_SCENARIOS : SCENARIOS;
  }

  _pickMachine() {
    const want = this.machineSel?.value === 'key' ? 'key' : 'standard';
    return this.game.machines.find((m) => m.typeKey === want) ?? this.game.machines[0];
  }

  start(mode, list = GRIP_SCENARIOS) {
    if (this.running) return;
    this.gripList = list; // 6.0: grip test situations (the chute-edge set or the usual one)
    const m = mode === 'grip' || mode === 'hard' ? this.game.machines.find((x) => x.typeKey === 'standard') : this._pickMachine();
    if (m.state !== S.IDLE) {
      this.out.textContent = '기계가 작동 중입니다. 끝난 뒤 다시 실행하세요.';
      return;
    }
    this.machine = m;
    this.mode = mode;
    m.testMode = true;
    m.testVary = mode === 'hard'; // 5.0: the long run keeps the normal contact variation
    this.running = true;
    this.results = [];
    this.index = -1;
    this.game.enterMachine(m);
    this.game.cameraRig.machineView = 1; // side view shows the grip best
    this.timeoutsAtStart = m.timeouts;
    this._next();
  }

  _clear() {
    for (const p of this.machine.plushies) p.dispose();
    this.machine.plushies = [];
  }

  _placeClaw(x, z) {
    const mech = this.machine.mech;
    mech.carriage.set(THREE.MathUtils.clamp(x, this.machine.range.xMin, this.machine.range.xMax), THREE.MathUtils.clamp(z, this.machine.range.zMin, this.machine.range.zMax));
    mech.velocity.set(0, 0);
    mech.prevVelocity.set(0, 0);
    mech.sway.set(0, 0);
    mech.swayVel.set(0, 0);
    mech.teleportHead();
  }

  get repeats() {
    const n = Number(this.repeatSel?.value);
    return Number.isFinite(n) && n > 0 ? n : 4;
  }

  _next() {
    this.index++;
    const total = this.mode === 'loop' ? 20 : this.mode === 'hard' ? HARD_RUN.normal + HARD_RUN.lucky : this.mode === 'grip' ? this.gripList.length * this.repeats : this.scenarios.length;
    if (this.index >= total) return this._finish();
    this.settleT = this.mode === 'loop' && this.index > 0 ? 0.3 : 1.2;
    if (this.mode === 'hard') return this._nextHard(total);
    if (this.mode === 'grip') {
      const sc = this.gripList[this.index % this.gripList.length];
      const rep = Math.floor(this.index / this.gripList.length) + 1;
      const M = this.machine;
      const mx = this.gripList === CHUTE_SCENARIOS ? M.m : 1; // keep the chute cases at the chute
      this._clear();
      const spawn = (type, x, z, upright, yaw, sy = 0.12) => {
        const p = M._spawnPlush(type, x, DIM.baseHeight + sy, z, { size: 1, upright, yaw, palette: rep % 3 });
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(upright ? 0 : -Math.PI / 2, yaw, 0, 'YXZ')).premultiply(M.group.quaternion);
        p.teleport(p.position, q);
        return p;
      };
      // a little variety between repeats (yaw), same situation
      spawn(sc.type, sc.x * mx, sc.z, sc.upright, (rep - 1) * 0.7, sc.sy);
      if (sc.crowd) {
        for (const [ox, oz, t] of [[0.13, 0, 'rabbit'], [-0.13, 0.01, 'cat'], [0.01, 0.13, 'dog'], [0, -0.13, 'penguin']]) spawn(t, sc.x + ox, sc.z + oz, true, rep);
      }
      this._placeClaw((sc.x + sc.dx) * mx, sc.z + sc.dz);
      this._render(`파지 테스트 ${this.index + 1}/${total}: ${sc.name} (${rep}회차)…`);
      this.transStart = this.machine.transitions;
      this.phase = 'settle';
      this.t = 0;
      return;
    }
    if (this.mode === 'scenarios') {
      const sc = this.scenarios[this.index];
      this._clear();
      if (sc.key) {
        // m.x mirrors for right-hand chutes so "near the chute" stays near it
        const x = sc.x * this.machine.m;
        this.machine._spawnPlush('cage', x, DIM.baseHeight + 0.06, sc.z, { size: 0.072, upright: true, yaw: 0, keyInfo: keyByNumber(sc.key) });
        this._placeClaw(x + sc.dx, sc.z + sc.dz);
        this._render(`테스트 ${this.index + 1}/${total}: ${sc.name}…`);
        this.transStart = this.machine.transitions;
        this.phase = 'settle';
        this.t = 0;
        return;
      }
      const p = this.machine._spawnPlush(sc.type, sc.x, DIM.baseHeight + 0.12, sc.z, { size: 1, upright: sc.upright, yaw: 0, palette: 0 });
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(sc.upright ? 0 : -Math.PI / 2, 0, 0)).premultiply(this.machine.group.quaternion);
      p.teleport(p.position, q);
      this._placeClaw(sc.x + sc.dx, sc.z + sc.dz);
      this._render(`테스트 ${this.index + 1}/${total}: ${sc.name}…`);
    } else {
      if (this.index === 0) {
        this._clear();
        this.machine._spawnInitial();
      }
      // aim somewhere over the pile
      const r = this.machine.range;
      this._placeClaw(THREE.MathUtils.randFloat(r.xMin, r.xMax) * 0.8 - this.machine.m * 0.05, THREE.MathUtils.randFloat(r.zMin, r.zMax) * 0.8 - 0.05);
      this._render(`연속 작동 ${this.index + 1}/20…`);
    }
    this.transStart = this.machine.transitions;
    this.phase = 'settle';
    this.t = 0;
  }

  /** Called every frame by the game loop (with the sped-up dt). */
  update(dt) {
    if (!this.running) return;
    this.t += dt;
    const m = this.machine;
    if (this.phase === 'settle' && this.t > (this.settleT ?? 1.2)) {
      m.testDrop();
      this.phase = 'run';
      this.t = 0;
    } else if (this.phase === 'run' && ((m.state === S.IDLE && this.t > 1) || this.t > 45)) {
      this.phase = 'chute';
      this.t = 0;
    } else if (this.phase === 'chute' && this.t > 1.2) {
      this._record();
      this._next();
    }
  }

  _record() {
    const m = this.machine;
    const tm = { ...m.telemetry };
    if (this.mode === 'hard') return this._recordHard(tm);
    const seq = m.lastPlayLog.map((s) => s.replace(/\(.*\)$/, ''));
    const seqOk = seq.length === EXPECTED.length && EXPECTED.every((e, i) => seq[i] === e);
    const timeouts = m.lastPlayLog.filter((s) => s.includes('timeout')).length;
    const fresh = m.transitions > this.transStart;
    const home = Math.hypot(m.mech.carriage.x - m.home.x, m.mech.carriage.y - m.home.z) < 0.01;
    let outcome;
    if (tm.prize) outcome = '✅ 획득';
    else if (tm.slipped && tm.slipState === S.LIFTING) outcome = '⚠️ 들어올리다 미끄러짐';
    else if (tm.slipped) outcome = '⚠️ 옮기다 미끄러짐';
    else if (tm.heldAtLift && tm.released) outcome = '🟡 놓았지만 배출구 밖';
    else if (!tm.contact) outcome = '❌ 접촉 없음';
    else if (tm.scraped) outcome = '❌ 긁고 놓침';
    else outcome = '❌ 못 잡음';
    this.results.push({
      name: this.mode === 'loop' ? `#${this.index + 1}` : this.mode === 'grip' ? this.gripList[this.index % this.gripList.length].name : this.scenarios[this.index].name,
      sid: this.mode === 'grip' ? this.gripList[this.index % this.gripList.length].id : null,
      outcome,
      tm,
      seqOk: seqOk && fresh,
      timeouts,
      closed: m.fingers.fullyClosed,
      home,
    });
  }

  _render(status) {
    if (this.mode === 'hard') {
      const name = { won: '✅ 획득', lift: '⚠️ 상승 중 낙하', carry: '⚠️ 운반 중 낙하', near: '⚠️ 배출구 근처 낙하', notLifted: '❌ 못 들어 올림', miss: '❌ 못 잡음', other: '🟡 기타' };
      const last = this.results.slice(-8).map((r) => `${r.name} ${name[r.res] ?? r.res} · ${r.kind} ${(r.mass * 1000).toFixed(0)}g · 조준 오차 ${(r.off * 100).toFixed(1)}cm${r.lucky ? ' · LUCKY' : ''}${r.tm.onPrize ? ` · 유지력/무게 ${(r.tm.hold / Math.max(1e-6, r.tm.mass * 9.81)).toFixed(2)}` : ''}`);
      this.out.textContent = [...last, '', status].join('\n');
      return;
    }
    const lines = this.results.map((r, i) => {
      const t = r.tm;
      const checks = `${r.seqOk ? '순서O' : '순서X'} 닫힘${t.closeOk ? 'O' : 'X'} 끝닫힘${r.closed ? 'O' : 'X'} 복귀${r.home ? 'O' : 'X'}${r.timeouts ? ' 타임아웃' + r.timeouts : ''}`;
      const grip = t.onPrize ? `발 ${t.onPrize}개 · 받침 ${t.support} · 중심 ${(t.centering * 100).toFixed(0)}% · 유지력 ${t.hold.toFixed(2)}N / 무게 ${(t.mass * 9.81).toFixed(2)}N` : '잡힌 상품 없음';
      const stab = t.onPrize ? `접촉 유지 ${(t.minContact * 100).toFixed(0)}% · 기울기 ${((t.maxTilt * 180) / Math.PI).toFixed(0)}° · 미끄러짐 ${(t.slid * 100).toFixed(1)}cm · 최대 부하 ${(t.peakLoad * 100).toFixed(0)}%` : '';
      return `${String(i + 1).padStart(2)}. ${r.outcome} ${r.name}\n    ${grip}${stab ? '\n    ' + stab : ''}\n    ${checks}`;
    });
    this.out.textContent = [...lines, '', status].join('\n');
  }

  /** 5.0: next play of the long run: restock now and then, pick a prize, aim at it with an error. */
  _nextHard(total) {
    const M = this.machine;
    const H = HARD_RUN;
    if (this.index % H.restock === 0) {
      this._clear();
      M._spawnInitial();
      this.settleT = 2.5;
    } else this.settleT = 0.6;
    const pool = M.plushies.filter((p) => !p.removed && !p.awarded && p.body);
    const p = pool[Math.floor(Math.random() * pool.length)];
    const lucky = this.index >= H.normal;
    M.setLucky?.(lucky);
    this.aim = null;
    if (p) {
      const loc = M.toLocal(p.position);
      const unit = M.group.getWorldScale(new THREE.Vector3()).x || 1; // world size of one machine-local unit
      const err = (H.aimSigma * M.k * Math.sqrt(-2 * Math.log(1 - Math.random()))) / unit;
      const ang = Math.random() * Math.PI * 2;
      this._placeClaw(loc.x + Math.cos(ang) * err, loc.z + Math.sin(ang) * err);
      this.aim = { kind: p.type, mass: p.totalMass, off: (err * unit) / M.k, lucky };
    }
    this._render(`하드 모드 연속 테스트 ${this.index + 1}/${total}${lucky ? ' (LUCKY)' : ''}…`);
    this.transStart = M.transitions;
    this.phase = 'settle';
    this.t = 0;
  }

  _recordHard(tm) {
    const a = this.aim ?? { kind: '?', mass: 0, off: 0, lucky: false };
    const near = tm.slipped && tm.slipState === S.TRANSPORTING && (tm.slipProgress ?? 0) >= 0.66;
    let res = 'miss';
    if (tm.prize) res = 'won';
    else if (tm.slipped && tm.slipState === S.LIFTING) res = 'lift';
    else if (tm.slipped) res = near ? 'near' : 'carry';
    else if (tm.onPrize && !tm.heldAtLift) res = 'notLifted';
    else if (tm.heldAtLift) res = 'other';
    this.results.push({ name: `#${this.index + 1}`, hard: true, res, kind: tm.kind || a.kind, mass: tm.mass || a.mass, off: a.off, lucky: a.lucky, tm, outcome: res });
    const done = this.results.filter((r) => !r.lucky);
    const won = done.filter((r) => r.res === 'won').length;
    this._render(`지금까지 일반 ${done.length}회 중 획득 ${won}회`);
  }

  /** 5.0: long-run summary (real physics). */
  _hardReport() {
    const all = this.results.filter((r) => r.hard);
    const N = all.filter((r) => !r.lucky);
    const L = all.filter((r) => r.lucky);
    const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}% (${a}/${b})` : '-');
    const rate = (rs) => pct(rs.filter((r) => r.res === 'won').length, rs.length);
    const lines = [`하드 모드 연속 테스트 · ${this.machine.name} · 실제 Rapier 물리 · 조준 오차 σ ${(HARD_RUN.aimSigma * 100).toFixed(1)}cm`];
    lines.push(`손가락 토크 ${(CLAW.closingTorque * (this.machine._baseGripMul?.() ?? 1)).toFixed(3)} N·m (기본의 ${((this.machine._baseGripMul?.() ?? 1) * 100).toFixed(0)}%)`);
    lines.push('');
    lines.push(`전체 성공률(일반): ${rate(N)}`);
    lines.push(`LUCKY POWER: ${rate(L)}`);
    const kinds = [...new Set(N.map((r) => r.kind))].sort();
    lines.push(`인형별: ${kinds.map((k) => `${k} ${rate(N.filter((r) => r.kind === k))}`).join(' · ')}`);
    const W = [[0, 0.2, '0.2kg 미만'], [0.2, 0.27, '0.2~0.27kg'], [0.27, 99, '0.27kg 이상']];
    lines.push(`무게별: ${W.map(([a, b, l]) => `${l} ${rate(N.filter((r) => r.mass >= a && r.mass < b))}`).join(' · ')}`);
    lines.push(`중앙 파지(1.5cm 이내): ${rate(N.filter((r) => r.off < 0.015))} · 가장자리(3cm 이상): ${rate(N.filter((r) => r.off >= 0.03))}`);
    const c = (k) => N.filter((r) => r.res === k).length;
    const drops = c('lift') + c('carry') + c('near');
    const lifted = drops + c('won') + c('other');
    lines.push(`들어 올림 ${lifted}회 · 상승 중 낙하 ${c('lift')} · 운반 중 낙하 ${c('carry')} · 배출구 근처 낙하 ${c('near')} (낙하 중 ${pct(c('near'), drops)})`);
    lines.push(`못 들어 올림 ${c('notLifted')} · 못 잡음/빗나감 ${c('miss')} · 기타 ${c('other')}`);
    lines.push('* 이 화면을 캡처해 보내 주시면 목표(10~20%)에 맞춰 손가락 토크를 조정합니다.');
    return lines.join('\n');
  }

  /** Grip test summary: per situation, how often the claw wrapped, lifted, delivered, dropped, scraped. */
  _gripReport() {
    const m = this.machine;
    const lines = [`${this.gripList === CHUTE_SCENARIOS ? '배출구 앞 파지 테스트' : '집게 파지 테스트'} · ${m.name} · 구동: ${m.mech.driveMode === 'motor' ? 'Rapier 관절 모터' : '키네마틱(대체 모드)'} · 상황당 ${this.repeats}회`];
    lines.push(`닫힘 토크 ${CLAW.closingTorque.toFixed(2)} N·m · 닫힘 속도 ${CLAW.closingSpeed} rad/s · 접촉 임계 ${CLAW.contactThreshold} N · 안정 계수 ${CLAW.gripStability}`);
    lines.push('');
    lines.push('상황                          감쌈(2발+)  들어올림  획득   운반중낙하  긁기   평균 접촉힘');
    let tot = { n: 0, wrap: 0, lift: 0, won: 0, drop: 0, scrape: 0 };
    for (const sc of this.gripList) {
      const rs = this.results.filter((r) => r.sid === sc.id);
      if (!rs.length) continue;
      const c = (fn) => rs.filter(fn).length;
      const wrap = c((r) => r.tm.wrap >= 2);
      const lift = c((r) => r.tm.heldAtLift);
      const won = c((r) => r.tm.prize);
      const drop = c((r) => r.tm.slipped && r.tm.slipState === S.TRANSPORTING);
      const scrape = c((r) => r.tm.scraped);
      const f = rs.reduce((a, r) => a + (r.tm.pressN || 0), 0) / rs.length;
      const n = rs.length;
      const cell = (v) => `${v}/${n}`.padEnd(10);
      lines.push(`${sc.name.padEnd(24)}  ${cell(wrap)}  ${cell(lift)}${cell(won)} ${cell(drop)}  ${cell(scrape)} ${f.toFixed(2)} N`);
      if (this.gripList === CHUTE_SCENARIOS) {
        // 6.0: what the chute edge did to these grabs (avg over the grabs that touched the prize)
        const es = rs.filter((r) => r.tm.edge);
        const avg = (fn) => (es.length ? es.reduce((a, r) => a + fn(r.tm.edge), 0) / es.length : 0);
        const ratio = rs.filter((r) => r.tm.onPrize).reduce((a, r, _, arr) => a + r.tm.hold / Math.max(1e-6, r.tm.mass * 9.81) / arr.length, 0);
        lines.push(`   └ 유지력/무게 ${ratio.toFixed(2)} · 막힌 손가락 ${avg((e) => e.blocked).toFixed(2)} · 걸침 ${(avg((e) => e.overhang) * 100).toFixed(0)}% · 구역 ${avg((e) => e.zone).toFixed(2)} · 가장자리로 잃은 유지력 ${(avg((e) => e.loss) * 100).toFixed(0)}%`);
      }
      tot = { n: tot.n + n, wrap: tot.wrap + wrap, lift: tot.lift + lift, won: tot.won + won, drop: tot.drop + drop, scrape: tot.scrape + scrape };
    }
    lines.push('');
    lines.push(`합계 ${tot.n}회: 감쌈 ${tot.wrap} · 들어올림 ${tot.lift} · 획득 ${tot.won} · 운반 중 낙하 ${tot.drop} · 긁고 놓침 ${tot.scrape} · 상태 오류 ${this.results.filter((r) => !r.seqOk || r.timeouts).length}`);
    lines.push('* 긁고 놓침 = 발이 인형에 닿았지만 잡지 못하고 인형만 밀린 경우');
    return lines.join('\n');
  }

  _finish() {
    this.running = false;
    const m = this.machine;
    m.testVary = false;
    if (this.mode === 'hard') {
      m.setLucky?.(false);
      this._clear();
      m._spawnInitial();
      m.testMode = false;
      this.out.textContent = this._hardReport();
      return;
    }
    if (this.mode === 'grip') {
      this._clear();
      m._spawnInitial();
      m.testMode = false;
      this.out.textContent = this._gripReport();
      return;
    }
    if (this.mode === 'scenarios') {
      this._clear();
      m._spawnInitial();
    }
    m.testMode = false;
    const won = this.results.filter((r) => r.outcome.startsWith('✅')).length;
    const ok = this.results.filter((r) => r.seqOk && r.closed && r.home && !r.timeouts).length;
    let note = `${m.name} 결과: 획득 ${won}/${this.results.length} · 정상 작동 ${ok}/${this.results.length} · 닫힘 토크 ${CLAW.closeTorque.toFixed(2)} · 마찰 ${CLAW.friction.toFixed(2)}`;
    if (this.results.every((r) => !r.tm.contact)) note += '\n⚠️ 접촉이 한 번도 측정되지 않았습니다. 이 화면을 캡처해 보내 주세요.';
    this._render(note);
  }
}
