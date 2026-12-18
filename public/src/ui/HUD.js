import { COLLECTION_KEYS as KEYS, COLLECTION_INFO as INFO } from '../world/PlushFactory.js';
import { KEYS as KEY_LIST, KEY_GRADES, LOCKER_REWARDS, SPECIALS, SPECIAL_KEYS, keyIcon } from '../world/KeyData.js';

const $ = (id) => document.getElementById(id);

/** DOM overlay: wallet, prompts, machine panel, toasts, collection. */
export class HUD {
  constructor() {
    this.root = $('hud');
    this.coins = $('hud-coins');
    this.cost = $('hud-cost');
    this.view = $('hud-view');
    this.quality = $('hud-quality');
    this.mini = $('hud-mini-collection');
    this.crosshair = $('crosshair');
    this.prompt = $('prompt');
    this.machinePanel = $('machine-panel');
    this.machineName = $('machine-name');
    this.machineCredit = $('machine-credit');
    this.machineTimer = $('machine-timer');
    this.machineState = $('machine-state');
    this.help = $('help-panel');
    this.toasts = $('toasts');
    this.collectionPanel = $('collection-panel');
    this.collectionGrid = $('collection-grid');
    this.res = $('hud-res');
    this.perf = $('perf-panel');
    this.perfText = $('perf-text');
    this.perfGraph = $('perf-graph');
    this.fpsBadge = $('fps-badge');
    this.perfAcc = 0;
    this.perfFrames = 0;
    this.perfWorst = 0;
    this.frameTimes = new Float32Array(180); // last 3 s of frame times (ms) for the graph
    this.frameIdx = 0;
    this.badgeAcc = 0;
    this.badgeFrames = 0;
    // Key inventory / dex panel
    this.keyPanel = $('key-panel');
    this.keyList = $('key-list');
    this.keyHint = $('key-hint');
    this.keyButton = $('btn-keys');
    this.rewardModal = $('reward-modal');
    this.keyTab = 'bag';
    this.keysOpen = false;
    this.keyState = null;
    this.onUseKey = null;
    this.onCloseKeys = null;
    for (const b of document.querySelectorAll?.('.ktab') ?? []) {
      b.addEventListener('click', () => {
        this.keyTab = b.dataset.tab;
        this._renderKeys();
      });
    }
    $('key-close').addEventListener('click', () => this.onCloseKeys?.());
    $('reward-ok').addEventListener('click', () => this.rewardModal.classList.add('hidden'));
    this.keyList.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('[data-use]');
      if (btn) this.onUseKey?.(Number(btn.dataset.use));
    });
    // Tap/click the status box to toggle the performance panel
    $('hud-status').addEventListener('click', () => this.togglePerf());
    this.lastPrompt = null;
    this.lastMachineKey = '';
  }

  show() {
    this.root.classList.remove('hidden');
  }

  setCoins(n, bump = false) {
    this.coins.textContent = String(n);
    if (bump) {
      this.coins.classList.remove('coin-bump');
      void this.coins.offsetWidth; // restart the animation
      this.coins.classList.add('coin-bump');
    }
  }

  setCost(n) {
    this.cost.textContent = `${n} 코인 / 1회`;
  }

  setCostText(text) {
    this.cost.textContent = text;
  }

  setView(text) {
    this.view.textContent = text;
  }

  setQuality(q) {
    this.quality.textContent = { high: '높음', medium: '중간', low: '낮음' }[q] ?? q;
  }

  setResolution(label) {
    this.res.textContent = label;
  }

  setMusic(on) {
    const t = on ? '🎵 음악 켬' : '🔇 음악 끔';
    document.getElementById('btn-music').textContent = t;
    document.getElementById('set-music').textContent = on ? '배경음악 끄기' : '배경음악 켜기';
  }

  togglePerf() {
    this.perf.classList.toggle('hidden');
  }

  toggleFps() {
    return !this.fpsBadge.classList.toggle('hidden');
  }

  /**
   * Performance monitor. Every frame: frame-time history (graph) and the
   * small FPS badge. Twice a second, if the panel is open: FPS / 1% low,
   * time split (game logic, Rapier step, scene update, render), physics and
   * rendering counters. `collect` gathers the counters only when needed.
   */
  /** GPU 1.0: is the performance panel open (GPU timing runs only then)? */
  get perfOpen() {
    return !!this.perf && !this.perf.classList.contains('hidden');
  }

  updatePerf(dt, collect) {
    const ms = dt * 1000;
    this.frameTimes[this.frameIdx] = ms;
    this.frameIdx = (this.frameIdx + 1) % this.frameTimes.length;
    this.badgeAcc += dt;
    this.badgeFrames++;
    if (this.badgeAcc >= 0.5) {
      if (!this.fpsBadge.classList.contains('hidden')) this.fpsBadge.textContent = `${Math.round(this.badgeFrames / this.badgeAcc)} FPS`;
      this.badgeAcc = 0;
      this.badgeFrames = 0;
    }
    this.perfAcc += dt;
    this.perfFrames++;
    this.perfWorst = Math.max(this.perfWorst, dt);
    if (this.perfAcc < 0.5 || this.perf.classList.contains('hidden')) {
      if (this.perfAcc >= 0.5) { this.perfAcc = 0; this.perfFrames = 0; this.perfWorst = 0; }
      return;
    }
    const s = typeof collect === 'function' ? collect() : collect;
    const fps = this.perfFrames / this.perfAcc;
    // 1% low over the graph window
    const sorted = Array.from(this.frameTimes).filter((v) => v > 0).sort((a, b) => b - a);
    const low = sorted.length ? 1000 / sorted[Math.max(0, Math.floor(sorted.length * 0.01))] : fps;
    const r = s.info.render;
    const mem = s.info.memory;
    this.perfText.textContent =
      `FPS ${fps.toFixed(0)} · 1% 최저 ${low.toFixed(0)} · 최악 ${(1 / this.perfWorst).toFixed(0)}\n` +
      `프레임 ${(1000 / fps).toFixed(1)} ms\n` +
      ` ├ 게임 로직 ${s.logicMs.toFixed(2)} ms\n` +
      ` ├ 물리 스텝 ${s.stepMs.toFixed(2)} ms @ ${s.physicsHz} Hz\n` +
      ` ├ 장면 갱신 ${s.sceneMs.toFixed(2)} ms\n` +
      ` └ 렌더 CPU ${s.renderMs.toFixed(2)} ms\n` +
      `물리 기계 ${s.physicsMachines}/${s.machines} · 화면 기계 ${s.visibleMachines}/${s.machines}\n` +
      `상품 ${s.prizes} · 시뮬 ${s.simulated} · 움직임 ${s.awake} · 재사용 대기 ${s.parked}\n` +
      `강체 ${s.bodies} · 인스턴스 ${s.instances} · 업로드 ${s.uploadKBps.toFixed(0)} KB/s\n` +
      `장면 노드 ${s.sceneNodes} (매 프레임 계산 ${s.sceneComposes})\n` +
      `충돌검사 ${s.kccPerSec.toFixed(0)}/s · 카메라 레이 ${s.raysPerSec.toFixed(0)}/s · 생략한 물리 스텝 ${s.skippedPerSec.toFixed(0)}/s · 해상도 변경 ${s.resizes}회\n` +
      `드로우콜 ${r.calls} · 삼각형 ${(r.triangles / 1000).toFixed(0)}k\n` +
      `텍스처 ${mem.textures} (절차 ${s.texCount}개 ≈${s.texMB.toFixed(1)} MB) · 지오메트리 ${mem.geometries}\n` +
      `품질 ${s.quality} · 해상도 ${s.res} · AO ${s.ao}${s.idle ? ' · 대기 절전 중(30 FPS)' : ''}\n` +
      this._gpuLines(s, fps);
    this.lastPerf = { s, fps, low, worst: 1 / Math.max(1e-6, this.perfWorst) };
    this._drawGraph();
    this.perfAcc = 0;
    this.perfFrames = 0;
    this.perfWorst = 0;
  }

  /** GPU 1.0: GPU / WebGL lines and a CPU-or-GPU verdict, with its grounds. */
  _gpuLines(s, fps) {
    const g = s.gpu || {};
    const frame = 1000 / Math.max(1, fps);
    const cpu = s.logicMs + s.stepMs + s.sceneMs + s.renderMs;
    const accel = g.hardware === true ? '하드웨어 가속' : g.hardware === false ? '⚠ 소프트웨어 렌더링 (GPU 미사용)' : '가속 여부 확인 불가';
    const gpuMs = typeof s.gpuMs === 'number' ? `${s.gpuMs.toFixed(2)} ms` : '측정 불가 (이 브라우저는 GPU 타이머 미지원)';
    let verdict;
    if (typeof s.gpuMs === 'number') {
      const top = Math.max(cpu, s.gpuMs);
      verdict = frame < 18 && top < 14 ? '여유 (화면 주사율 한도)' : s.gpuMs > cpu ? `GPU 병목 (GPU ${s.gpuMs.toFixed(1)} > CPU ${cpu.toFixed(1)} ms)` : `CPU 병목 (CPU ${cpu.toFixed(1)} ≥ GPU ${s.gpuMs.toFixed(1)} ms)`;
    } else if (frame < 18) verdict = '여유 (화면 주사율 한도)';
    else if (cpu > frame * 0.75) verdict = `CPU 병목 추정 (CPU ${cpu.toFixed(1)} / 프레임 ${frame.toFixed(1)} ms)`;
    else verdict = `GPU 병목 추정 (CPU ${cpu.toFixed(1)} ms뿐인데 프레임 ${frame.toFixed(1)} ms)`;
    return (
      `엔진 ${g.engine || '?'} · ${g.api || 'WebGL'} ${g.webgl || '?'}${g.lost ? ' · ⚠ 컨텍스트 손실' : ''}\n` +
      `GPU ${g.renderer || '알 수 없음'}${g.named ? '' : ' (브라우저가 이름을 숨김)'} · ${accel}\n` +
      `GPU 시간 ${gpuMs} · CPU 합계 ${cpu.toFixed(2)} ms\n` +
      (s.parkMs !== null && s.parkMs !== undefined ? `공원 갱신 ${s.parkMs.toFixed(2)} ms (반사 ${(s.reflMs || 0).toFixed(2)} ms)\n` : '') +
      `판정: ${verdict}`
    );
  }

  /** GPU 1.0: the panel's numbers as text (copied with the 진단 복사 button). */
  perfReport(extra = '') {
    const p = this.lastPerf;
    if (!p) return '측정 중…';
    const g = p.s.gpu || {};
    return [
      `REAL CLAW ARCADE 성능 진단 · ${new Date().toLocaleString()}`,
      `기기 ${navigator.userAgent}`,
      `화면 ${screen.width}×${screen.height} @${devicePixelRatio} · 렌더 해상도 ${p.s.res}`,
      `GPU ${g.vendor || '?'} / ${g.renderer || '?'} · WebGL ${g.webgl} (${g.version}) · 가속 ${g.hardware === true ? '하드웨어' : g.hardware === false ? '소프트웨어' : '확인 불가'} · caveat ${g.caveat} · AA ${g.antialias} · power ${g.powerPreference} · 타이머 ${g.timerQuery} · 병렬 컴파일 ${g.parallelCompile}`,
      `FPS ${p.fps.toFixed(1)} · 1% 최저 ${p.low.toFixed(1)} · 최악 ${p.worst.toFixed(1)}`,
      this.perfText.textContent,
      extra,
    ].join('\n');
  }

  _drawGraph() {
    const c = this.perfGraph;
    const ctx = c.getContext?.('2d');
    if (!ctx) return;
    const w = c.width;
    const h = c.height;
    ctx.clearRect(0, 0, w, h);
    const max = 50; // ms at the top of the graph
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    for (const t of [16.7, 33.3]) {
      const y = h - (t / max) * h;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    const n = this.frameTimes.length;
    const bw = w / n;
    for (let i = 0; i < n; i++) {
      const v = this.frameTimes[(this.frameIdx + i) % n];
      ctx.fillStyle = v > 33.3 ? '#ff5a6a' : v > 17.5 ? '#ffd23f' : '#5cffd0';
      const bh = Math.min(h, (v / max) * h);
      ctx.fillRect(i * bw, h - bh, Math.max(1, bw - 0.2), bh);
    }
  }

  // ------------------------------------------------------------- keys
  setKeys(state) {
    this.keyState = state;
    this.keyButton.textContent = `🔑 열쇠 ${state.count}`;
    if (this.keysOpen) this._renderKeys();
  }

  openKeys() {
    this.keysOpen = true;
    this.keyPanel.classList.remove('hidden');
    this._renderKeys();
  }

  closeKeys() {
    this.keysOpen = false;
    this.keyPanel.classList.add('hidden');
  }

  _renderKeys() {
    const st = this.keyState;
    if (!st) return;
    for (const b of document.querySelectorAll?.('.ktab') ?? []) b.classList.toggle('active', b.dataset.tab === this.keyTab);
    const lockers = st.lockers;
    let html = '';
    if (this.keyTab === 'bag') {
      this.keyHint.textContent = st.near
        ? '보관함 앞입니다. 열쇠를 골라 같은 번호 칸을 여세요.'
        : 'KEY ZONE(오른쪽 벽)의 MINI BOX 앞에서 열쇠를 사용할 수 있어요.';
      const owned = KEY_LIST.filter((k) => st.keys[k.number] > 0);
      if (!owned.length) html = '<div class="muted center pad">아직 열쇠가 없습니다. 열쇠 뽑기 기계(MINI KEY · KEY BOX)에서 뽑아 보세요!</div>';
      for (const k of owned) {
        const g = KEY_GRADES[k.grade];
        const L = lockers[k.number - 1];
        const reward = LOCKER_REWARDS[k.number];
        let btn;
        if (!st.near) btn = '<button class="sbtn small" disabled>보관함 앞에서</button>';
        else if (L.state !== 'locked') btn = `<button class="sbtn small" disabled>준비 중 ${Math.ceil(L.restock)}초</button>`;
        else btn = `<button class="sbtn small use" data-use="${k.number}">${k.number}번 칸 열기</button>`;
        html += `<div class="key-item" style="--g:${g.css}">
          <img src="${keyIcon(k)}" alt="" />
          <div class="key-info"><div class="key-name">${k.name} <span class="count">×${st.keys[k.number]}</span></div>
          <div class="key-grade">${'★'.repeat(g.stars)} ${g.name} · ${k.serial}</div>
          <div class="key-reward">${L.rare ? '희귀 보상 상자' : '일반 보상 상자'}: ${reward.emoji} ${reward.name}${reward.coins ? ` +${reward.coins}코인` : ''}</div></div>
          ${btn}</div>`;
      }
    } else if (this.keyTab === 'dex') {
      this.keyHint.textContent = `열쇠 도감 ${st.dex.size}/${KEY_LIST.length} · 열어 본 보관함 ${st.opened}회`;
      for (const k of KEY_LIST) {
        const got = st.dex.has(k.number);
        const g = KEY_GRADES[k.grade];
        html += got
          ? `<div class="dex-item" style="--g:${g.css}"><img src="${keyIcon(k)}" alt="" /><div class="dex-name">${k.number}. ${k.name.replace(/^\d+번 /, '')}</div><div class="key-grade">${'★'.repeat(g.stars)} ${g.name}</div></div>`
          : `<div class="dex-item empty"><div class="dex-q">?</div><div class="dex-name">${k.number}번</div><div class="key-grade">${'★'.repeat(g.stars)} ${g.name}</div></div>`;
      }
    } else {
      this.keyHint.textContent = `희귀 보상 ${st.specials.size}/${SPECIAL_KEYS.length} · 희귀 보상 상자(13~16번)에서 얻습니다`;
      for (const id of SPECIAL_KEYS) {
        const sp = SPECIALS[id];
        const got = st.specials.has(id);
        html += `<div class="dex-item ${got ? '' : 'empty'}" style="--g:#ffd77a"><div class="dex-q">${got ? sp.emoji : '?'}</div><div class="dex-name">${got ? sp.name : '???'}</div></div>`;
      }
    }
    this.keyList.className = this.keyTab === 'bag' ? 'key-list' : 'key-grid';
    this.keyList.innerHTML = html;
  }

  /** Big reward card after a locker opens. */
  showReward({ number, key, reward, rare }) {
    const g = KEY_GRADES[key.grade];
    $('reward-icon').textContent = reward.emoji;
    $('reward-title').textContent = `${number}번 ${rare ? '희귀 ' : ''}보상 상자 오픈!`;
    $('reward-desc').textContent = `${reward.name}${reward.coins ? ` · +${reward.coins} 코인` : ''} (${g.name} 열쇠)`;
    this.rewardModal.classList.toggle('rare', !!rare);
    this.rewardModal.classList.remove('hidden');
    clearTimeout(this._rewardTimer);
    this._rewardTimer = setTimeout(() => this.rewardModal.classList.add('hidden'), 4200);
  }

  setCrosshair(visible) {
    this.crosshair.classList.toggle('hidden', !visible);
  }

  setPrompt(text) {
    if (text && document.body.classList.contains('touch')) text = text.replace(/^E — /, '이용 버튼 ▶ ');
    if (text === this.lastPrompt) return;
    this.lastPrompt = text;
    if (!text) {
      this.prompt.classList.add('hidden');
    } else {
      this.prompt.textContent = text;
      this.prompt.classList.remove('hidden');
    }
  }

  setMachine(machine) {
    this.machinePanel.classList.toggle('hidden', !machine);
    this.help.classList.toggle('hidden', !!machine || this.helpHidden);
    if (machine) this.machineName.textContent = `${machine.name} · ${machine.label} · ${machine.price}코인`;
    // 1.0: the rotating machine has its own controls
    const keys = this.machinePanel.querySelector('.machine-keys');
    if (keys) {
      this.defaultKeys ??= keys.innerHTML;
      keys.innerHTML = machine?.keyHelp || this.defaultKeys;
    }
    this.lastMachineKey = '';
  }

  /** 1.0: PERFECT / GREAT / GOOD / MISS over the play view. */
  showJudge(rec) {
    let el = document.getElementById('judge');
    if (!el) {
      el = document.createElement('div');
      el.id = 'judge';
      this.root.appendChild(el);
    }
    const side = rec.timeout ? '시간 초과' : Math.abs(rec.errDeg) < 0.05 ? '정확!' : `${Math.abs(rec.errDeg).toFixed(1)}° ${rec.errDeg < 0 ? '빠름' : '늦음'}`;
    const result = rec.success ? '획득!' : rec.contact ? '배출구 가장자리에 걸림' : '빗나감';
    el.className = 'judge ' + rec.grade.toLowerCase();
    el.innerHTML = `<div class="judge-grade">${rec.grade}</div><div class="judge-sub">${side} · ${result}</div>`;
    void el.offsetWidth; // restart the animation
    el.classList.add('show');
    clearTimeout(this._judgeTimer);
    this._judgeTimer = setTimeout(() => el.classList.remove('show'), this.judgeHold ?? 2600);
  }

  /** 1.0: rotating-machine play records in the collection panel. */
  setRotaryRecords(list) {
    let box = document.getElementById('rotary-records');
    if (!box) {
      box = document.createElement('div');
      box.id = 'rotary-records';
      box.className = 'rotary-records';
      this.collectionGrid.after(box);
    }
    if (!list.length) {
      box.innerHTML = '';
      return;
    }
    const won = list.filter((r) => r.success).length;
    const counts = { PERFECT: 0, GREAT: 0, GOOD: 0, MISS: 0 };
    for (const r of list) counts[r.grade]++;
    const rows = list
      .slice(-6)
      .reverse()
      .map((r) => `<div class="rr ${r.grade.toLowerCase()}"><b>${r.grade}</b> ${r.timeout ? '시간 초과' : `${r.errDeg >= 0 ? '+' : ''}${r.errDeg.toFixed(1)}°`} ${r.emoji || ''} ${r.success ? '획득' : '실패'} <span class="muted">${r.machine}</span></div>`)
      .join('');
    box.innerHTML = `<div class="rr-title">회전 뽑기 기록 · ${list.length}회 도전 · ${won}개 획득 <span class="muted">(P ${counts.PERFECT} · G ${counts.GREAT} · g ${counts.GOOD} · M ${counts.MISS})</span></div>${rows}`;
  }

  updateMachine(machine) {
    const time = machine.timerSeconds !== undefined ? machine.timerSeconds : machine.state === 'MOVING' ? Math.ceil(machine.timer) : null;
    const key = `${machine.credits}|${time}|${machine.statusText}`;
    if (key === this.lastMachineKey) return;
    this.lastMachineKey = key;
    this.machineCredit.textContent = String(machine.credits);
    this.machineTimer.textContent = time === null ? '--' : `${time}초`;
    this.machineState.textContent = machine.statusText;
  }

  toggleHelp() {
    this.helpHidden = !this.helpHidden;
    if (this.machinePanel.classList.contains('hidden')) this.help.classList.toggle('hidden', this.helpHidden);
  }

  toast(text, kind = 'prize', life = 2.6) {
    if (document.body.classList.contains('slime-mode')) return; // 1.4.4: nothing pops up over the slime
    if (document.body.classList.contains('touch')) text = text.replace(/C 키로/g, '코인 버튼으로');
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'prize' ? '' : ' ' + kind);
    el.textContent = text;
    el.style.setProperty('--life', `${life}s`);
    this.toasts.appendChild(el);
    setTimeout(() => el.remove(), (life + 0.5) * 1000);
    while (this.toasts.children.length > 4) this.toasts.firstChild.remove();
  }

  setCollection(counts) {
    const total = KEYS.reduce((s, k) => s + (counts[k] || 0), 0);
    this.mini.textContent = total
      ? KEYS.filter((k) => counts[k]).map((k) => `${INFO[k].emoji}${counts[k]}`).join(' ')
      : '획득한 인형 없음';
    this.collectionGrid.innerHTML = '';
    for (const k of KEYS) {
      const n = counts[k] || 0;
      const item = document.createElement('div');
      item.className = 'collection-item' + (n ? '' : ' empty');
      item.innerHTML = `<div class="emoji">${INFO[k].emoji}</div><div class="name">${INFO[k].name}</div><div class="count">×${n}</div>`;
      this.collectionGrid.appendChild(item);
    }
  }

  toggleCollection(force) {
    const show = force ?? this.collectionPanel.classList.contains('hidden');
    this.collectionPanel.classList.toggle('hidden', !show);
    return show;
  }
}
