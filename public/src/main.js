import { Physics } from './physics/Physics.js';
import { loadRapier, physicsState } from './physics/RapierLoader.js';
import { bootLog, bootLogText, BootError } from './core/BootLog.js';
import { Renderer } from './graphics/Renderer.js';
import { CHARACTER } from './characterConfig.js';
import { setMaxAnisotropy, setLabelTextureScale } from './graphics/Textures.js';
import { detectGraphicsLevel, loadGraphicsPrefs } from './graphics/deviceTier.js';
import { Input } from './core/Input.js';
import { Sound } from './core/Sound.js';
import { HUD } from './ui/HUD.js';
import { Game } from './core/Game.js';
import { Multiplayer } from './net/Multiplayer.js';
import { TouchControls, isTouchDevice } from './ui/TouchControls.js';

// 1.5: tell the inline bootstrap in index.html that the game code has loaded
window.__bootStarted = true;

const $ = (id) => document.getElementById(id);
let started = false;

function setProgress(pct, text) {
  $('loading-fill').style.width = `${pct}%`;
  if (text) $('loading-text').textContent = text;
}

function showError(err) {
  console.error(err);
  const box = $('error');
  box.textContent = `오류가 발생했습니다.\n\n${err && err.stack ? err.stack : err}\n\nWebGL2를 지원하는 최신 브라우저(Chrome, Edge, Firefox)에서 실행해 주세요.`;
  box.classList.remove('hidden');
}

/**
 * 1.5: start-up in a fixed order, every stage logged ([BOOT] / [PHYSICS]) and
 * on screen. A failure stops with the stage, the reason and a retry button
 * (the physics stages retry in place); nothing waits forever.
 *   1 engine  2 renderer  3 physics engine  4 physics world
 *   5 collision (hall)  6 character  7 game world  8 start
 */
const ctx = {};
const STAGES = [
  ['engine', 4, '게임 엔진 준비 중…', async () => {
    ctx.touch = isTouchDevice();
    bootLog(`[BOOT] screen ${innerWidth}x${innerHeight} @${devicePixelRatio || 1}x · touch ${ctx.touch} · WebGL2 ${typeof WebGL2RenderingContext !== 'undefined'}`);
  }],
  ['renderer', 8, '렌더러를 준비하는 중…', async () => {
    if (ctx.renderer) return;
    const renderer = new Renderer($('app'));
    // 8x anisotropic filtering is visually the same as 16x on these textures;
    // phones get 4x (texture bandwidth)
    setMaxAnisotropy(Math.min(ctx.touch ? 4 : 8, renderer.renderer.capabilities.getMaxAnisotropy()));
    if (ctx.touch) setLabelTextureScale(0.5); // phones: signs/labels at half resolution (1/4 memory)
    // 2.8: starting level from the device (phone low, tablet medium, PC high/medium); a saved
    // choice (settings / G) wins. 'auto' still steps down when frames are slow.
    const tier = detectGraphicsLevel(renderer.renderer.getContext(), ctx.touch);
    renderer.autoLevel = tier.level;
    renderer.autoReason = tier.reason;
    const saved = loadGraphicsPrefs();
    renderer.setGraphics(saved?.mode || 'auto', saved?.custom || null);
    bootLog(`[GFX] auto ${tier.level} (${tier.reason}${tier.gpu ? ' · ' + tier.gpu : ''}) · mode ${renderer.gfxMode} → ${renderer.quality}`);
    ctx.renderer = renderer;
  }],
  ['physics-engine', 14, '물리 엔진(Rapier · WebAssembly)을 불러오는 중…', async () => {
    await loadRapier();
  }],
  ['physics-world', 30, '물리 월드를 만드는 중…', async () => {
    ctx.physics = await Physics.create();
    bootLog('[PHYSICS] Initialization completed');
  }],
  ['game', 34, '오락실을 준비하는 중…', async () => {
    // stages 5-7 (hall colliders, character, machines) happen inside Game.init
    const input = new Input(ctx.renderer.renderer.domElement);
    const sound = new Sound();
    const hud = new HUD();
    const game = new Game({ renderer: ctx.renderer, physics: ctx.physics, input, hud, sound });
    window.__game = game; // debugging / automated browser checks
    await game.init(setProgress);
    // MULTI 1.0: play together with whoever has this page open (needs the page platform's room)
    game.net = new Multiplayer(game);
    game.net.start();
    Object.assign(ctx, { input, sound, hud, game });
  }],
];

async function runStages(from = 0) {
  for (let i = from; i < STAGES.length; i++) {
    const [name, pct, text, fn] = STAGES[i];
    ctx.stage = i;
    setProgress(pct, text);
    bootLog(name === 'game' ? '[BOOT] 5-7. game world (hall colliders, character, machines)' : `[BOOT] ${i + 1}. ${name}`);
    try {
      await fn();
    } catch (e) {
      throw e instanceof BootError ? e : new BootError(name, e && e.message ? e.message : String(e), e);
    }
  }
}

const STAGE_TEXT = {
  engine: '게임 엔진', renderer: '렌더러 (WebGL2)', 'physics-engine': '물리 엔진', 'wasm-check': '물리 엔진 · WebAssembly 확인',
  import: '물리 엔진 · 파일 다운로드', init: '물리 엔진 · WebAssembly 초기화', 'physics-world': '물리 월드', world: '물리 월드', game: '게임 월드',
};

/** Failure screen: stage, reason, log, retry (physics in place, later stages by reload). */
function showBootError(err) {
  const stage = err && err.stage ? err.stage : 'game';
  bootLog(`[BOOT] FAILED at ${stage}: ${err && err.message ? err.message : err}`, 'error');
  if (err && err.cause) console.error(err.cause);
  $('loading-text').textContent = '시작하지 못했습니다';
  $('be-stage').textContent = `실패한 단계: ${STAGE_TEXT[stage] || stage}`;
  $('be-msg').textContent = err && err.message ? err.message : String(err);
  $('be-log').textContent = bootLogText();
  $('boot-error').classList.remove('hidden');
  const retryable = ctx.stage <= 3; // engine, renderer, physics: nothing half-built yet
  $('be-retry').onclick = () => {
    $('boot-error').classList.add('hidden');
    if (!retryable) return location.reload();
    bootLog(`[BOOT] retry from stage ${ctx.stage + 1} (physics attempts so far ${physicsState.attempts})`);
    start(ctx.stage);
  };
  $('be-reload').onclick = () => location.reload();
  $('be-copy').onclick = () => navigator.clipboard?.writeText(bootLogText()).catch(() => {});
}

function start(from = 0) {
  runStages(from).then(afterLoad).catch(showBootError);
}

async function afterLoad() {
  const { renderer, input, sound, hud, game, touch } = ctx;
  bootLog('[BOOT] 8. start: ready');
  window.__bootDone = true;

  $('loading').classList.add('hidden');
  const startButton = $('start-button');
  startButton.classList.remove('hidden');

  const pause = $('pause');

  startButton.addEventListener('click', () => {
    started = true;
    $('overlay').classList.add('hidden');
    sound.init();
    input.requestLock();
    game.start();
    if (touch) new TouchControls(input, () => game.touchMode);
  });

  // Click the canvas or the pause overlay to (re)capture the mouse
  const relock = () => {
    if (started && game.mode === 'walk' && !game.uiOpen) input.requestLock();
  };
  renderer.renderer.domElement.addEventListener('click', relock);
  pause.addEventListener('click', relock);

  // ---- Sound settings / claw test UI
  const bgm = $('vol-bgm');
  const sfx = $('vol-sfx');
  const showVol = () => {
    $('vol-bgm-val').textContent = Math.round(sound.bgmVolume * 100) + '%';
    $('vol-sfx-val').textContent = Math.round(sound.sfxVolume * 100) + '%';
  };
  bgm.value = String(sound.bgmVolume);
  sfx.value = String(sound.sfxVolume);
  showVol();
  hud.setMusic(sound.musicOn);
  bgm.addEventListener('input', () => { sound.setBgmVolume(Number(bgm.value)); showVol(); });
  sfx.addEventListener('input', () => { sound.setSfxVolume(Number(sfx.value)); showVol(); sound.click(); });
  // 2.5: park nature sound (on/off, water / wind / fountain levels; saved)
  const natureKeys = ['water', 'wind', 'fountain'];
  const showNature = () => {
    for (const k of natureKeys) $(`vol-${k}-val`).textContent = Math.round(sound.nature[k] * 100) + '%';
    $('set-nature').textContent = sound.nature.on ? '자연 소리 끄기' : '자연 소리 켜기';
  };
  for (const k of natureKeys) {
    const el = $(`vol-${k}`);
    el.value = String(sound.nature[k]);
    el.addEventListener('input', () => { sound.setNature({ [k]: Number(el.value) }); showNature(); });
  }
  $('set-nature').addEventListener('click', () => { sound.init(); sound.setNature({ on: !sound.nature.on }); showNature(); });
  showNature();
  const toggleMusic = () => { sound.init(); game.setMusic(sound.toggleMusic()); };
  $('btn-music').addEventListener('click', toggleMusic);
  $('set-music').addEventListener('click', toggleMusic);
  const settings = $('settings-panel');
  $('btn-settings').addEventListener('click', () => { settings.classList.toggle('hidden'); input.exitLock(); });
  $('set-close').addEventListener('click', () => settings.classList.add('hidden'));
  $('set-test').addEventListener('click', () => { settings.classList.add('hidden'); game.test.open(); });
  $('set-gfx').addEventListener('click', () => input.pressed.add('KeyG'));
  // 2.8: graphics mode (자동 / 낮음 / 중간 / 높음 / 사용자 지정) and the custom switches
  const LV = { low: '낮음', medium: '중간', high: '높음' };
  const gfxSel = $('set-quality');
  const gfxSwitches = { shadows: '그림자', mirror: '바닥 반사', water: '호수 반사', ao: '주변 차폐', bloom: '빛 번짐' };
  const showGfx = () => {
    gfxSel.value = renderer.gfxMode;
    $('set-quality-info').textContent = LV[renderer.quality];
    gfxSel.options[0].textContent = renderer.autoReason ? `자동 (${renderer.autoReason})` : '자동';
    $('gfx-custom').classList.toggle('hidden', renderer.gfxMode !== 'custom');
    $('gfx-base').value = renderer.custom.base;
    for (const k in gfxSwitches) $(`gfx-${k}`).textContent = `${gfxSwitches[k]} ${renderer.custom[k] ? '켬' : '끔'}`;
    hud.setQuality(renderer.quality);
  };
  game.onGraphics = showGfx; // G key / automatic step-down
  // frame-rate cap (settings) and the "running slowly" choices (HIGH policy: nothing is lowered on its own)
  const capSel = $('set-fps-cap');
  capSel.value = String(game.fpsCap);
  game.setFpsCap(game.fpsCap);
  capSel.addEventListener('change', () => game.setFpsCap(Number(capSel.value)));
  // GPU 1.0: power saving when nobody touches the game for 2 minutes (on by default)
  const idleSel = $('set-idle-saver');
  if (idleSel) {
    let on = true;
    try {
      on = localStorage.getItem('rca-idle') !== 'off';
    } catch (e) {
      /* storage unavailable */
    }
    game.idleSaver = on;
    idleSel.value = on ? 'on' : 'off';
    idleSel.addEventListener('change', () => {
      game.idleSaver = idleSel.value === 'on';
      try {
        localStorage.setItem('rca-idle', idleSel.value);
      } catch (e) {
        /* storage unavailable */
      }
    });
  }
  // GPU 1.0: copy the performance panel as text (to send it for a diagnosis)
  $('perf-copy')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const text = hud.perfReport();
    const done = () => hud.toast('성능 진단을 복사했어요', 'info', 1.6);
    const fallback = () => {
      const t = document.createElement('textarea');
      t.value = text;
      t.style.cssText = 'position:fixed;left:0;top:0;width:90vw;height:40vh;z-index:9999;font-size:12px';
      document.body.appendChild(t);
      t.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (err) {
        ok = false;
      }
      if (ok) {
        t.remove();
        done();
      } else {
        hud.toast('길게 눌러 전체 선택 후 복사해 주세요 (바깥을 누르면 닫혀요)', 'info', 3);
        setTimeout(() => document.addEventListener('pointerdown', (ev) => ev.target !== t && t.remove(), { once: true }), 300);
      }
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  });
  const perf = $('perf-suggest');
  const closePerf = () => perf.classList.add('hidden');
  game.onPerfSuggest = (why) => {
    $('perf-suggest-text').textContent = why === 'memory'
      ? '메모리가 거의 찼습니다. 아래에서 선택할 수 있습니다.'
      : '화면이 느리게 움직이고 있습니다(기기 성능·발열). 아래에서 선택할 수 있습니다.';
    perf.classList.remove('hidden');
  };
  $('perf-res').addEventListener('click', () => {
    renderer.resolution = 0.85;
    renderer.resScale = 0.85;
    renderer.resize();
    hud.setResolution(renderer.resolutionLabel);
    closePerf();
  });
  $('perf-30').addEventListener('click', () => { game.setFpsCap(30); capSel.value = '30'; closePerf(); });
  $('perf-medium').addEventListener('click', () => { renderer.setGraphics('medium'); showGfx(); closePerf(); });
  $('perf-keep').addEventListener('click', () => { renderer.suggestMuted = true; closePerf(); });
  gfxSel.addEventListener('change', () => {
    if (gfxSel.value === 'custom' && renderer.gfxMode !== 'custom') {
      // start the custom set from what is on screen now
      const p = renderer.preset;
      renderer.custom = { base: renderer.quality, shadows: p.shadows, mirror: p.mirror, water: p.water, ao: p.ao, bloom: p.bloom };
    }
    renderer.setGraphics(gfxSel.value);
    showGfx();
  });
  $('gfx-base').addEventListener('change', (e) => { renderer.setGraphics('custom', { base: e.target.value }); showGfx(); });
  for (const k in gfxSwitches) {
    $(`gfx-${k}`).addEventListener('click', () => { renderer.setGraphics('custom', { [k]: !renderer.custom[k] }); showGfx(); });
  }
  showGfx();
  $('set-perf').addEventListener('click', () => hud.togglePerf());
  $('set-fps').addEventListener('click', () => hud.toggleFps());
  // 3.0: vibration (LUCKY POWER); browsers without navigator.vibrate (iPhone Safari) simply don't vibrate
  const showVib = () => { $('set-vibrate').textContent = game.vibration ? '진동 끄기' : '진동 켜기'; };
  $('set-vibrate').addEventListener('click', () => { game.setVibration(!game.vibration); showVib(); if (game.vibration) game.vibrate(40); });
  showVib();
  // 0.8: light bleed, tone mapping, head bob, character model
  $('set-bloom').addEventListener('change', (e) => renderer.setBloomLevel(e.target.value));
  $('set-tone').addEventListener('change', (e) => renderer.setToneMapping(e.target.value));
  $('set-bob').addEventListener('change', (e) => { game.cameraRig.bobScale = Number(e.target.value); });
  const charStatus = $('char-status');
  const avatar = game.player.avatar;
  const showChar = () => { charStatus.textContent = avatar.status; };
  const charTimer = setInterval(() => { showChar(); if (avatar.ready) clearInterval(charTimer); }, 500);
  $('char-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    charStatus.textContent = `불러오는 중: ${file.name}`;
    try {
      const text = await avatar.loadGLB(await file.arrayBuffer());
      charStatus.textContent = text;
      hud.toast('캐릭터를 바꿨습니다 (F: 3인칭)', 'info', 2);
    } catch (err) {
      charStatus.textContent = `불러오지 못했습니다: ${err.message || err}`;
    }
    e.target.value = '';
  });
  $('char-default').addEventListener('click', () => { avatar.useDefault(); showChar(); });
  // Vite project: a user model at public/models/custom.glb is picked up automatically if it exists
  if (import.meta.env && CHARACTER.glbUrl) {
    fetch(CHARACTER.glbUrl, { method: 'HEAD' }).then((r) => {
      if (r.ok && (r.headers.get('content-type') || '').indexOf('html') < 0) return avatar.loadGLB(CHARACTER.glbUrl).then(showChar);
      return null;
    }).catch(() => {});
  }
  // Key inventory (also K, or E at the MINI BOX lockers)
  $('btn-keys').addEventListener('click', () => (game.uiOpen ? game.closeKeys() : game.openKeys()));
  // Movement benchmark: 7 situations, before/after the movement optimisations
  $('test-move').addEventListener('click', () => {
    const panel = $('test-panel');
    const out = $('test-output');
    const status = $('bench-status');
    panel.classList.add('hidden'); // nothing in front of the 3D view while measuring
    status.classList.remove('hidden');
    status.textContent = '이동 성능 측정 준비 중…';
    input.exitLock();
    const ok = game.moveBench.start({
      onProgress: (text) => { status.textContent = text; },
      onDone: (text) => {
        status.classList.add('hidden');
        out.textContent = text;
        panel.classList.remove('hidden');
      },
    });
    if (!ok) {
      status.classList.add('hidden');
      panel.classList.remove('hidden');
      out.textContent = '지금은 시작할 수 없습니다. 집게 테스트나 보상함 연출이 끝난 뒤 다시 눌러 주세요.';
    }
  });
  $('test-copy').addEventListener('click', () => {
    const text = $('test-output').textContent;
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => hud.toast('결과를 복사했습니다', 'info', 1.4), () => {});
  });
  // Panels need the mouse cursor
  window.addEventListener('keydown', (e) => { if (e.code === 'KeyT' || e.code === 'KeyK') input.exitLock(); });
  // Keep the audio context alive after the first interaction (autoplay policy)
  window.addEventListener('pointerdown', () => { if (started) sound.init(); });

  input.onLockChange = (locked) => {
    pause.classList.toggle('hidden', locked || !started || game.mode !== 'walk' || game.uiOpen || game.moveBench.running);
  };
  // Hide the pause card when entering a machine (mouse not needed there)
  setInterval(() => {
    if (!started) return;
    const shouldShow = input.lockWorks && !input.locked && game.mode === 'walk' && !game.uiOpen && !game.moveBench.running;
    pause.classList.toggle('hidden', !shouldShow);
  }, 200);
}

start();
window.addEventListener('error', (e) => {
  // Before the game starts, surface errors on screen; afterwards keep playing.
  if (!started) showError(e.error || e.message);
});
