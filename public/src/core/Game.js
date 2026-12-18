import { gpuInfo, GpuTimer } from '../graphics/GpuProbe.js';
import * as THREE from 'three';
import { MACHINE_LIGHT } from '../machineLighting.js';
import { ECONOMY, PLAYER, PLUSH, GRAPHICS, PERF } from '../config.js';
import { Arcade } from '../world/Arcade.js';
import { PlushFactory, COLLECTION_KEYS } from '../world/PlushFactory.js';
import { ClawMachine, S } from '../machine/ClawMachine.js';
import { RotatingMachine, RS } from '../machine/RotatingMachine.js';
import { ROTARY_LAYOUT } from '../rotaryConfig.js';
import { MACHINE_TYPES, PALETTES, LAYOUT, LOCKERS_PLACE } from '../machine/MachineTypes.js';
import { RewardLockers } from '../world/RewardLockers.js';
import { KEY_GRADES, keyByNumber, isRareLocker } from '../world/KeyData.js';
import { textureStats } from '../graphics/Textures.js';
import { OPT } from './Optimizations.js';
import { SceneFreezer, sceneCost } from '../graphics/SceneFreeze.js';
import { uploadStats } from '../graphics/InstancedPool.js';
import { batchStats } from '../graphics/StaticBatcher.js';
import { PoolRegistry } from '../graphics/InstancedPool.js';
import { Player } from '../player/Player.js';
import { CameraRig } from '../player/CameraRig.js';
import { bakeStatic } from '../graphics/StaticBatcher.js';
import { ClawTest } from './ClawTest.js';
import { MoveBench } from './MoveBench.js';
import { bootLog } from './BootLog.js';
import { SlimeZone } from '../world/SlimeZone.js';
import { Entrance } from '../world/Entrance.js';
import { LakePark } from '../world/park/LakePark.js';
import { PARK } from '../world/park/layout.js';
import { LuckyPower } from './LuckyPower.js';

const _avPos = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _pv = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

const _toItem = new THREE.Vector3();

/**
 * Top-level game: owns the world, the player, the machines, economy and the
 * main loop. Rendering lives in Renderer, physics in Physics.
 */
export class Game {
  constructor({ renderer, physics, input, hud, sound }) {
    this.renderer = renderer;
    this.physics = physics;
    this.input = input;
    this.hud = hud;
    this.sound = sound;

    this.coins = ECONOMY.startCoins;
    this.collection = Object.fromEntries(COLLECTION_KEYS.map((k) => [k, 0]));
    this.lucky = new LuckyPower(); // 3.0
    // frame-rate cap (settings): 0 = display rate, 60, 30 — saved
    this._lastFrameAt = 0;
    this.fpsCap = 0;
    try {
      this.fpsCap = Number(localStorage.getItem('rca-fpscap')) || 0;
    } catch (e) {
      /* ignore */
    }
    // 3.0: short vibrations on phones that support them (setting, saved)
    this.vibration = (() => {
      try {
        return localStorage.getItem('rca-vibrate') !== '0';
      } catch (e) {
        return true;
      }
    })();
    this.mode = 'walk'; // 'walk' | 'machine'
    this.activeMachine = null;
    this.focus = null;
    this.changerCooldown = 0;
    this.running = false;
    this.clock = new THREE.Clock();
    // Keys from the key machines and what they unlocked
    this.keys = {}; // key number -> how many held
    this.keyDex = new Set(); // every key number ever won
    this.specials = new Set(); // special rewards from rare lockers
    this.opened = 0; // lockers opened
    this.uiOpen = false; // a panel that needs the mouse is open
    this.move = { forward: 0, right: 0, run: false, brisk: false }; // reused every frame
    this.brisk = false; // X: walk <-> brisk walk (0.8)
    this._op = {}; // hand/eye targets at the active machine (0.8)
    this._coinTime = -10;
    this._look = [0, 0, 0];
    this.zoneTimer = 0;
    this.stats = { physicsMachines: 0, visibleMachines: 0 };
    this.timings = { frame: 0, logic: 0, step: 0, scene: 0, render: 0 }; // last frame (ms)
    this.autopilot = null; // movement benchmark driver
    this.focusCache = { x: NaN, z: 0, yaw: 0, t: 0 };
    this.freezer = new SceneFreezer();
    this.rotators = []; // 1.0: rotating timing machines (own state, price and prizes)
    this.rotaryRecords = []; // every PUSH judgement this session (newest last)
  }

  /** Touch button set: walking, claw machine, or the rotating machine (1.0). */
  get touchMode() {
    if (this.mode === 'machine' && this.activeMachine?.kind === 'rotary') return 'rotary';
    if (this.mode === 'slime') return 'slime';
    if (this.mode === 'rest') return 'walk'; // 2.4: on a bench: the 이용 button (E) stands up
    return this.mode;
  }

  get keyCount() {
    let n = 0;
    for (const k in this.keys) n += this.keys[k];
    return n;
  }

  async init(progress) {
    const scene = this.renderer.scene;

    progress(40, '인형을 만드는 중…');
    await nextFrame();
    // Prizes and moving machine parts are drawn through shared InstancedMeshes
    this.prizeRoot = new THREE.Group();
    this.prizeRoot.name = 'Prizes';
    scene.add(this.prizeRoot);
    this.plushFactory = new PlushFactory(this.prizeRoot);
    await this.plushFactory.loadModels();
    this.partRoot = new THREE.Group();
    this.partRoot.name = 'MachineParts';
    scene.add(this.partRoot);
    this.pools = new PoolRegistry(this.partRoot);

    progress(50, '오락실을 짓는 중…');
    await nextFrame();
    this.arcade = new Arcade({
      renderer: this.renderer,
      physics: this.physics,
      plushFactory: this.plushFactory,
      onChanger: () => this.useChanger(),
    });
    // 1.1: slime zone next door (room, shelf, desks; walls and furniture collide)
    this.slime = new SlimeZone({ scene, physics: this.physics, renderer: this.renderer, sound: this.sound, hud: this.hud, game: this });
    bootLog('[BOOT] 5. collision: hall floor, walls and furniture colliders (+ slime zone)');
    // 2.4: the real front entrance (sliding doors, wind lobby) and the lake park behind it
    this.entrance = new Entrance({ scene, physics: this.physics });
    this.park = new LakePark({ renderer: this.renderer, physics: this.physics, sound: this.sound });
    this.park.onRest = (spec) => this.enterRest(spec);
    const hourParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('hour') : null;
    if (hourParam !== null && Number.isFinite(+hourParam)) this.park.startHours = +hourParam;
    this._deepTime = 0;

    // 1.5: the character right after the hall (it only needs the floor and walls)
    progress(52, '캐릭터를 만드는 중…');
    this.player = new Player({ physics: this.physics, scene });
    this.cameraRig = new CameraRig(this.renderer.camera, this.physics);
    this.player.avatar.setVisible(this.cameraRig.mode === 'third');
    bootLog('[BOOT] 6. character: controller + camera');

    this.machinesRoot = new THREE.Group();
    this.machinesRoot.name = 'Machines';
    scene.add(this.machinesRoot);
    this.machines = [];
    for (let i = 0; i < LAYOUT.length; i++) {
      const L = LAYOUT[i];
      if (i % 4 === 0) {
        progress(55 + Math.round((i / LAYOUT.length) * 25), `뽑기 기계 설치 중… (${i}/${LAYOUT.length})`);
        await nextFrame();
      }
      this.machines.push(
        new ClawMachine({
          scene: this.machinesRoot,
          physics: this.physics,
          plushFactory: this.plushFactory,
          pools: this.pools,
          spec: MACHINE_TYPES[L.type],
          typeKey: L.type,
          palette: PALETTES[L.palette],
          name: L.name,
          position: new THREE.Vector3(L.x, 0, L.z),
          rotationY: L.rotY,
          holeSide: L.hole,
          onEvent: (type, machine, data) => this.onMachineEvent(type, machine, data),
        }),
      );
    }
    // 1.0: rotating timing machines (left wall, front)
    for (const L of ROTARY_LAYOUT) {
      this.rotators.push(
        new RotatingMachine({
          scene: this.machinesRoot,
          physics: this.physics,
          plushFactory: this.plushFactory,
          palette: PALETTES[L.palette],
          name: L.name,
          position: new THREE.Vector3(L.x, 0, L.z),
          rotationY: L.rotY,
          onEvent: (type, machine, data) => this.onRotaryEvent(type, machine, data),
        }),
      );
    }
    // MINI BOX reward lockers for the keys (static parts are batched with the hall)
    this.lockers = new RewardLockers({
      parent: this.arcade.group,
      physics: this.physics,
      plushFactory: this.plushFactory,
      pools: this.pools,
      position: { x: LOCKERS_PLACE.x, z: LOCKERS_PLACE.z },
      rotY: LOCKERS_PLACE.rotY,
    });

    this.prizeCount = this.machines.reduce((n, m) => n + m.plushies.length, 0);
    bootLog(`[BOOT] 7. world: ${this.machines.length} claw/key machines, ${this.rotators.length} rotating machines, ${this.prizeCount} prizes`);
    console.info(`[world] ${this.machines.length} machines, ${this.prizeCount} prizes`);

    // Shadowed play-field lights, moved to the machines nearest the player
    this.spots = [];
    for (let i = 0; i < GRAPHICS.interiorSpots; i++) {
      const light = new THREE.SpotLight(0xfff4ea, 0, 0, MACHINE_LIGHT.spotAngle, MACHINE_LIGHT.spotPenumbra, 2);
      light.castShadow = i < (GRAPHICS.interiorShadowSpots ?? GRAPHICS.interiorSpots);
      light.shadow.mapSize.set(1024, 1024);
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.01;
      light.shadow.autoUpdate = false;
      light.userData.dynamic = true;
      light.target.userData.dynamic = true;
      scene.add(light, light.target);
      this.spots.push({ light, machine: null });
    }
    this.lightTimer = 0;
    this.lodTimer = 0;
    // 1.5: the shadow map size follows the graphics level (high 2048, medium 1024, low 512)
    this.renderer.addListener({
      onQuality: (q, preset) => {
        for (const { light } of this.spots) {
          if ((!light.castShadow && !light.userData.shadowOff) || light.shadow.mapSize.x === preset.shadowSize) continue;
          light.shadow.mapSize.set(preset.shadowSize, preset.shadowSize);
          light.shadow.map?.dispose();
          light.shadow.map = null;
          light.shadow.needsUpdate = true;
        }
      },
    });


    // Interactables: machines + things in the arcade
    this.interactables = [...this.arcade.interactables];
    for (const m of this.machines) {
      this.interactables.push({
        id: 'machine:' + m.name,
        position: m.toWorld(0.0, 1.0, 0.72),
        facing: m.facing,
        radius: PLAYER.interactDistance,
        label: () => `E — ${m.name} · ${m.label} (${m.price}코인)`,
        interact: () => this.enterMachine(m),
      });
    }
    for (const m of this.rotators) {
      this.interactables.push({
        id: 'rotary:' + m.name,
        position: m.toWorld(0.0, 1.0, 0.78),
        facing: m.facing,
        radius: PLAYER.interactDistance,
        label: () => `E — ${m.name} · ${m.label} (${m.price}코인)`,
        interact: () => this.enterMachine(m),
      });
    }
    this.interactables.push(...this.slime.interactables);
    this._lockerInteractable = {
      id: 'lockers',
      position: this.lockers.interactPosition,
      facing: this.lockers.facing,
      radius: 2.0,
      label: () => `E — 열쇠 보상함 MINI BOX (보유 열쇠 ${this.keyCount}개)`,
      interact: () => this.openKeys(),
    };
    this.interactables.push(this._lockerInteractable);
    this.baseInteractables = [...this.interactables];

    // Let the prize piles settle before the doors open (all bodies fall asleep)
    const settleSteps = 200;
    for (let i = 0; i < settleSteps; i++) {
      if (i % 25 === 0) {
        progress(82 + Math.round((i / settleSteps) * 12), `인형 ${this.prizeCount}개를 쌓는 중…`);
        await nextFrame();
      }
      for (const m of this.machines) m.fixedUpdate(this.physics.dt);
      this.physics.world.step();
    }
    // Piles that have settled go to sleep now (they wake on any contact), then
    // the far machines leave the simulation until the player comes close.
    for (const m of this.machines) {
      for (const p of m.plushies) {
        const v = p.body.linvel();
        if (Math.hypot(v.x, v.y, v.z) < 0.05) p.sleep();
      }
    }
    this._updateZones(true);
    for (const m of this.machines) m.update(0);
    this._updateLights(0, true);
    this._updateLod(true);
    this.plushFactory.flush();
    this.pools.flush();

    this.player.updateVisual(0, 1);
    this.cameraRig.update(0, this.player);
    this.hud.setCoins(this.coins);
    this.hud.setCostText('기계마다 1~5 코인');
    this.hud.setCollection(this.collection);
    this.hud.setQuality(this.renderer.quality);
    this.hud.setResolution(this.renderer.resolutionLabel);
    this.hud.setView(this.cameraRig.label);
    this.hud.onUseKey = (n) => this.useKey(n);
    this.hud.onCloseKeys = () => this.closeKeys();
    this._refreshKeysHud();

    this.test = new ClawTest(this);
    this.moveBench = new MoveBench(this);
    document.body.classList.toggle('no-blur', OPT.hudNoBlur);

    // Static batching: merge non-moving meshes per material (fewer draw calls)
    const stats = [bakeStatic(this.arcade.group), bakeStatic(this.machinesRoot), bakeStatic(this.slime.group)];
    this.batchInfo = stats.reduce((a, b) => ({ merged: a.merged + b.merged, removed: a.removed + b.removed }), { merged: 0, removed: 0 });
    console.info(`[perf] static batching: ${this.batchInfo.removed} meshes -> ${this.batchInfo.merged} batches`);

    // Static objects: matrices computed once from here on (see SceneFreeze)
    this.renderer.camera.userData.dynamic = true;
    const frozen = this.freezer.freeze(scene);
    console.info(`[perf] ${frozen} static objects frozen; static batches ${batchStats.buckets} (${batchStats.vcBuckets} colour-merged) from ${batchStats.meshes} meshes`);

    // Warm up shaders so the first frames don't hitch
    this.renderer.renderer.compile(scene, this.renderer.camera);
    this.renderer.render();
    progress(100, '준비 완료!');
  }

  start() {
    this.running = true;
    // 2.4: build the park in the background shortly after the doors open (no loading screen)
    if (!this.noPark) setTimeout(() => this.park.state === 'idle' && this._loadPark(), 1200);
    this.hud.show();
    this.clock.start();
    // GPU 1.0 power saving: after 2 minutes without any input while walking around, draw at most
    // 30 frames a second until the next touch / key (settings: 대기 중 절전). A hidden page draws
    // nothing (the browser stops animation frames) and its sound is paused.
    this.lastInputAt = performance.now();
    const touched = () => (this.lastInputAt = performance.now());
    for (const ev of ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel']) window.addEventListener(ev, touched, { passive: true });
    document.addEventListener('visibilitychange', () => {
      const ctx = this.sound?.ctx;
      if (!ctx) return;
      if (document.hidden) ctx.suspend?.().catch(() => {});
      else ctx.resume?.().catch(() => {});
    });
    const loop = (now) => {
      requestAnimationFrame(loop);
      // frame-rate cap chosen in the settings (0 = the display's rate)
      this.idleSaving = this.idleSaver !== false && this.mode === 'walk' && now - this.lastInputAt > 120000;
      const cap = this.idleSaving ? Math.min(this.fpsCap || 30, 30) : this.fpsCap;
      if (cap && now - this._lastFrameAt < 1000 / cap - 2) return;
      this._lastFrameAt = now;
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.update(dt);
    };
    loop();
  }

  // ------------------------------------------------------------ economy
  /**
   * 1.3: one use = exactly ECONOMY.changerAmount (100) coins, added to what the player has (never
   * reset). Separate presses add up; a duplicate trigger of the same press (the key and the touch
   * button together, a double tap, key repeat) inside the cooldown is ignored. The HUD shows the
   * same number the machines read (game.coins). Returns the coins given (0 if ignored).
   */
  useChanger() {
    // wall-clock time, so a slow frame cannot make a second, separate press look like a duplicate
    const now = typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000;
    if (now - (this._changerAt ?? -1e9) < ECONOMY.changerCooldown) return 0;
    this._changerAt = now;
    const amount = ECONOMY.changerAmount;
    this.coins = Math.max(0, Math.floor(this.coins)) + amount;
    this.changerUses = (this.changerUses || 0) + 1;
    this.hud.setCoins(this.coins, true);
    this.hud.toast(`🪙 코인 ${amount}개를 받았습니다 (보유 ${this.coins}개)`, 'info', 1.8);
    this.sound.coin();
    return amount;
  }

  insertCoin(machine) {
    if (this.coins < machine.price) {
      this.hud.toast('코인이 부족합니다 — 입구 양옆의 코인 교환기를 이용하세요', 'warn', 2.6);
      this.sound.error();
      return;
    }
    if (!machine.insertCoin()) {
      this.hud.toast('크레딧이 가득 찼습니다', 'warn', 1.6);
      return;
    }
    this.coins -= machine.price;
    if (machine.mech && machine.setLucky) this.lucky.addCoins(machine.price); // 3.0: claw machines count towards LUCKY POWER
    this.hud.setCoins(this.coins, true);
    this._coinTime = performance.now() / 1000; // the character's hand goes to the slot
  }

  // ------------------------------------------------------------ machines
  enterMachine(machine) {
    if (this.mode === 'cutscene') return;
    // MULTI 1.0: a machine someone else here is playing stays theirs until they leave it
    const busy = this.net?.busyBy(machine);
    if (busy) {
      this.hud.toast(`${busy}님이 이 기계를 이용 중이에요`, 'warn', 2);
      this.sound.error();
      return;
    }
    if (this.slime?.carrying) {
      this.hud.toast('슬라임 용기를 들고 있어요 — 책상에 내려놓거나 진열대에 반납한 뒤 이용하세요', 'warn', 2.4);
      this.sound.error();
      return;
    }
    if (this.uiOpen) this.closeKeys();
    this.mode = 'machine';
    this.activeMachine = machine;
    machine.setPhysicsActive(true); // its prizes must simulate right away
    machine.setVisible(true);
    const spot = machine.playSpot;
    const face = machine.facing; // machine faces the player; the player looks back along -face
    this.player.teleport(spot.x, spot.z, Math.atan2(face.x, face.z));
    // 0.8: the character walks to the play spot and operates the controls; in
    // third person the camera starts behind the player so that is visible
    const third = this.cameraRig.mode === 'third';
    this.player.avatar.setFacing(Math.atan2(-face.x, -face.z));
    this.player.avatar.setMachine(machine.operatorTargets(this._op));
    const views = machine.views || CameraRig.machineViews;
    this.cameraRig.enterMachine(machine, third ? Math.max(0, views.findIndex((v) => v.showsPlayer)) : 0);
    this.player.avatar.setVisible(this.cameraRig.showsPlayer);
    this.hud.setMachine(machine);
    this.hud.setCost(machine.price);
    this.hud.setPrompt(null);
    this.hud.setCrosshair(false);
    this.hud.setView(this.cameraRig.label);
    if (machine.credits === 0 && machine.state === S.IDLE) {
      this.hud.toast(machine.enterHint || `C 키로 코인을 넣으세요 (1회 ${machine.price}코인)`, 'info', machine.enterHint ? 3.4 : 2.4);
    }
  }

  setMusic(on) {
    this.hud.setMusic(on);
    this.hud.toast(on ? '🎵 배경음악 켬' : '🎵 배경음악 끔', 'info', 1.1);
  }

  exitMachine() {
    if (this.test.running) return; // the test bench is driving this machine
    const m = this.activeMachine;
    if (m) m.setControl(0, 0);
    this.sound.setMotor(null);
    this.mode = 'walk';
    this.activeMachine = null;
    this.player.avatar.setMachine(null);
    this.player.avatar.setVisible(this.cameraRig.mode === 'third');
    this.cameraRig.exitMachine();
    this.hud.setMachine(null);
    this.hud.setCostText('기계마다 1~5 코인');
    this.hud.setCrosshair(this.cameraRig.mode === 'first');
    this.hud.setView(this.cameraRig.label);
    if (!this.input.locked) this.input.requestLock();
  }

  /** 3.0: vibrate (if the setting is on and the device supports it; iPhone Safari does not). */
  vibrate(pattern) {
    if (!this.vibration || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    try {
      return navigator.vibrate(pattern);
    } catch (e) {
      return false;
    }
  }

  setFpsCap(fps) {
    this.fpsCap = [30, 60].includes(fps) ? fps : 0;
    this.renderer.targetMs = this.fpsCap ? 1000 / this.fpsCap : 0;
    try {
      localStorage.setItem('rca-fpscap', String(this.fpsCap));
    } catch (e) {
      /* ignore */
    }
  }

  setVibration(on) {
    this.vibration = !!on;
    try {
      localStorage.setItem('rca-vibrate', on ? '1' : '0');
    } catch (e) {
      /* ignore */
    }
  }

  onMachineEvent(type, machine, data) {
    const mine = machine === this.activeMachine;
    switch (type) {
      case 'coin':
        this.sound.coin();
        break;
      case 'start':
        if (mine) this.sound.start();
        // 3.0 LUCKY POWER: rolled at the start of each prize-machine play (not the key machine, not tests)
        if (typeof machine.setLucky === 'function' && machine.typeKey !== 'key' && !this.test?.running) {
          const { hit } = this.lucky.roll();
          machine.setLucky(hit);
          if (hit) {
            this.hud.toast('✨ LUCKY POWER! 이번 한 판 집게 힘 UP', 'prize', 2.6);
            this.sound.lucky();
            this.vibrate([60, 40, 90]);
          }
        } else machine.setLucky?.(false);
        break;
      case 'end':
        machine.setLucky?.(false);
        break;
      case 'drop':
        if (mine) this.sound.drop();
        break;
      case 'grab':
        if (mine) this.sound.grab();
        break;
      case 'release':
        if (mine) this.sound.release();
        break;
      case 'slip':
        if (mine) {
          if (!this.test?.running) this.hud.toast(data?.state === S.LIFTING ? '앗, 들어 올리다 미끄러졌어요!' : '앗, 옮기다가 미끄러졌어요!', 'info', 1.8);
          this.sound.slip();
        }
        break;
      case 'motor':
        if (mine) this.sound.setMotor(data);
        break;
      case 'impact': {
        // audible only near the player
        const d = this.player.feet.distanceTo(machine.group.position);
        if (mine || d < 3.5) this.sound.impact(data * (mine ? 1 : 0.5));
        break;
      }
      case 'prize': {
        const plush = data;
        if (this.test?.running) {
          this.sound.prize();
          break;
        }
        if (plush.keyInfo) {
          this.addKey(plush.keyInfo, machine);
          break;
        }
        const key = plush.big ? 'big' : plush.type;
        this.collection[key] = (this.collection[key] || 0) + 1;
        this.hud.setCollection(this.collection);
        const label = plush.big ? `대형 ${plush.info.name}` : plush.info.name;
        this.hud.toast(`🎉 ${plush.info.emoji} ${label} 획득! (${machine.name})`, 'prize', 3.2);
        this.net?.prize(plush.info.emoji, label, machine.name);
        this.sound.prize();
        break;
      }
      default:
        break;
    }
  }

  // ------------------------------------------------------------ keys
  addKey(key, machine = null) {
    this.keys[key.number] = (this.keys[key.number] || 0) + 1;
    const first = !this.keyDex.has(key.number);
    this.keyDex.add(key.number);
    const g = KEY_GRADES[key.grade];
    this.hud.toast(`🔑 ${key.number}번 열쇠 획득! (${g.name}${first ? ' · 도감 등록' : ''})${machine ? ' — ' + machine.name : ''}`, 'prize', 3.4);
    this.net?.prize('🔑', `${key.number}번 열쇠`, machine ? machine.name : '');
    this.sound.prize();
    this._refreshKeysHud();
  }

  get nearLockers() {
    const p = this.lockers.interactPosition;
    const f = this.player.feet;
    return Math.hypot(p.x - f.x, p.z - f.z) < 2.6;
  }

  _refreshKeysHud() {
    this.hud.setKeys({
      keys: this.keys,
      dex: this.keyDex,
      specials: this.specials,
      lockers: this.lockers.summary,
      near: this.mode === 'walk' && this.nearLockers,
      count: this.keyCount,
      opened: this.opened,
    });
  }

  openKeys() {
    if (this.mode === 'cutscene') return;
    this.uiOpen = true;
    this.input.exitLock();
    this._refreshKeysHud();
    this.hud.openKeys();
  }

  closeKeys() {
    this.uiOpen = false;
    this.hud.closeKeys();
    if (this.mode === 'walk') this.input.requestLock();
  }

  /** Use key n on locker n (must stand at the MINI BOX). */
  useKey(n) {
    if (!(this.keys[n] > 0)) {
      this.hud.toast(`${n}번 열쇠가 없습니다`, 'warn', 1.6);
      this.sound.error();
      return false;
    }
    if (this.mode !== 'walk' || !this.nearLockers) {
      this.hud.toast('열쇠는 MINI BOX 보관함 앞에서 사용할 수 있어요 (KEY ZONE, 오른쪽 벽)', 'warn', 2.6);
      this.sound.error();
      return false;
    }
    const st = this.lockers.status(n);
    if (!st.ok) {
      this.hud.toast(`${n}번 보관함: ${st.text}`, 'warn', 2);
      this.sound.error();
      return false;
    }
    this.keys[n]--;
    if (this.keys[n] <= 0) delete this.keys[n];
    this.uiOpen = false;
    this.hud.closeKeys();
    this.mode = 'cutscene';
    this.hud.setPrompt(null);
    this.hud.setCrosshair(false);
    this.player.avatar.setVisible(false);
    const f = this.lockers.focusFor(n);
    this.cameraRig.setFocus({ pos: f.pos, look: f.look });
    this.sound.keyTurn();
    this.lockers.unlock(n, {
      onReward: (reward) => this._grantReward(n, reward),
      onDone: () => {
        this.mode = 'walk';
        this.cameraRig.setFocus(null);
        this.player.avatar.setVisible(this.cameraRig.mode === 'third');
        this.hud.setCrosshair(this.cameraRig.mode === 'first');
        this._refreshKeysHud();
      },
    });
    this._refreshKeysHud();
    return true;
  }

  _grantReward(n, reward) {
    this.opened++;
    this.coins += reward.coins || 0;
    this.hud.setCoins(this.coins, true);
    if (reward.kind === 'plush') this.collection[reward.plush] = (this.collection[reward.plush] || 0) + 1;
    if (reward.kind === 'gift') this.collection.giftbox = (this.collection.giftbox || 0) + 1;
    if (reward.kind === 'special') this.specials.add(reward.special);
    this.hud.setCollection(this.collection);
    const key = keyByNumber(n);
    this.hud.showReward({ number: n, key, reward, rare: isRareLocker(n) });
    this.sound.reward(isRareLocker(n));
    this._refreshKeysHud();
  }

  // ------------------------------------------------------------ loop
  _handleInput() {
    const inp = this.input;
    if (this.mode === 'cutscene') {
      inp.consumeMouse();
      return;
    }
    if (inp.justPressed('KeyK')) {
      if (this.uiOpen) this.closeKeys();
      else this.openKeys();
    }
    // 1.1: Esc closes the slime picker first
    if (this.uiOpen && this.slime?.ui && !this.slime.ui.pick.classList.contains('hidden') && inp.justPressed('Escape')) {
      this.slime.closePicker();
      inp.pressed.delete('Escape');
    }
    if (this.uiOpen && inp.justPressed('Escape')) this.closeKeys();
    if (inp.justPressed('KeyH')) this.hud.toggleHelp();
    if (inp.justPressed('Tab')) this.hud.toggleCollection();
    if (inp.justPressed('KeyG')) {
      const q = this.renderer.cycleQuality();
      this.hud.setQuality(q);
      this.onGraphics?.();
      const text = { high: '높음 (바닥 반사 + 빛번짐)', medium: '중간 (빛번짐)', low: '낮음 (가볍게)' }[q];
      this.hud.toast(`그래픽: ${text}`, 'info', 1.4);
    }
    if (inp.justPressed('KeyR')) {
      this.renderer.cycleResolution();
      this.hud.setResolution(this.renderer.resolutionLabel);
      this.hud.toast(`해상도: ${this.renderer.resolutionLabel}`, 'info', 1.2);
    }
    if (inp.justPressed('KeyP')) this.hud.togglePerf();
    if (inp.justPressed('KeyT')) this.test.toggle();
    if (inp.justPressed('KeyB')) this.setMusic(this.sound.toggleMusic());
    if (inp.justPressed('KeyM')) {
      const muted = this.sound.toggleMute();
      this.hud.toast(muted ? '🔇 소리 끔' : '🔊 소리 켬', 'info', 1.2);
    }

    if (this.mode === 'slime') {
      this.slime.handleInput(inp);
      return;
    }
    // 2.4: park time of day (N = one hour later)
    if (inp.justPressed('KeyN') && this.park?.ready) {
      this.park.sky.setTime(this.park.sky.hours + 1);
      this.hud.toast(`🕒 공원 시간 ${this.park.sky.label}`, 'info', 1.2);
    }
    if (this.mode === 'rest') {
      const mouse = inp.consumeMouse();
      this.player.look(mouse.x, mouse.y, PLAYER.mouseSensitivity);
      const moving = Math.abs(inp.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp'])) + Math.abs(inp.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight'])) > 0.5;
      if (inp.justPressed('KeyE') || inp.justPressed('KeyQ') || inp.justPressed('Escape') || inp.justPressed('Space') || moving) this.exitRest();
      if (inp.justPressed('KeyF')) this.toggleView();
      return;
    }
    if (this.mode === 'walk') {
      if (inp.justPressed('KeyF')) this.toggleView();
      if (inp.justPressed('KeyX')) {
        this.brisk = !this.brisk;
        this.hud.toast(this.brisk ? '🚶 빠르게 걷기 (X)' : '🚶 보통 걷기 (X)', 'info', 1.2);
      }
      if (inp.justPressed('KeyE') && this.focus && !this.uiOpen) this.focus.interact();
      const mouse = inp.consumeMouse();
      this.player.look(mouse.x, mouse.y, PLAYER.mouseSensitivity);
    } else if (this.mode === 'machine') {
      const m = this.activeMachine;
      inp.consumeMouse();
      if (inp.justPressed('KeyE') || inp.justPressed('KeyQ') || inp.justPressed('Escape')) {
        this.exitMachine();
        return;
      }
      if (inp.justPressed('KeyF')) {
        this.cameraRig.cycleMachineView();
        this.player.avatar.setVisible(this.cameraRig.showsPlayer);
        this.hud.setView(this.cameraRig.label);
      }
      if (inp.justPressed('KeyC') || inp.justPressed('Enter')) this.insertCoin(m);
      if (m.kind === 'rotary') {
        this._rotaryInput(m);
        return;
      }
      if (inp.justPressed('Space')) {
        if (m.state === S.MOVING) m.requestDrop();
        else if (m.state === S.IDLE && m.credits === 0) {
          this.hud.toast('먼저 C 키로 코인을 넣으세요', 'warn', 1.6);
          this.sound.error();
        }
      }
      const x = inp.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
      const z = inp.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
      m.setControl(x, z);
    }
  }

  /** 1.0: rotating machine controls (PUSH, target, difficulty, play again). */
  _rotaryInput(m) {
    const inp = this.input;
    if (inp.justPressed('Space')) {
      if (m.state === RS.AIM) m.push(inp.pressTime.Space ?? performance.now());
      else if (m.state === RS.IDLE && m.credits === 0) {
        if (m.plays > 0) this.insertCoin(m); // play again: one PUSH inserts the coin and starts
        else {
          this.hud.toast('먼저 C 키로 코인을 넣으세요', 'warn', 1.6);
          this.sound.error();
        }
      }
    }
    if (inp.justPressed('KeyA') || inp.justPressed('ArrowLeft')) m.cycleTarget(-1);
    if (inp.justPressed('KeyD') || inp.justPressed('ArrowRight')) m.cycleTarget(1);
    if (inp.justPressed('KeyV')) {
      const r = m.cycleDifficulty();
      this.hud.toast(`난이도: ${m.difficultyLabel(r.key)}${r.applied ? '' : ' (다음 판부터)'}`, 'info', 2);
      this.hud.setMachine(m);
      this.sound.click();
    }
  }

  /** Events from the rotating machines. */
  onRotaryEvent(type, machine, data) {
    const mine = machine === this.activeMachine;
    switch (type) {
      case 'coin':
        this.sound.coin();
        break;
      case 'start':
        if (mine) this.sound.start();
        // 3.0 LUCKY POWER: rolled at the start of each prize-machine play (not the key machine, not tests)
        if (typeof machine.setLucky === 'function' && machine.typeKey !== 'key' && !this.test?.running) {
          const { hit } = this.lucky.roll();
          machine.setLucky(hit);
          if (hit) {
            this.hud.toast('✨ LUCKY POWER! 이번 한 판 집게 힘 UP', 'prize', 2.6);
            this.sound.lucky();
            this.vibrate([60, 40, 90]);
          }
        } else machine.setLucky?.(false);
        break;
      case 'end':
        machine.setLucky?.(false);
        break;
      case 'motor':
        if (mine) this.sound.setMotor(data);
        break;
      case 'target':
        if (mine) this.sound.click();
        break;
      case 'push':
        if (mine) this.sound.push();
        break;
      case 'judge': {
        this.rotaryRecords.push(data);
        if (this.rotaryRecords.length > 100) this.rotaryRecords.shift();
        this.hud.setRotaryRecords(this.rotaryRecords);
        if (mine) {
          this.hud.showJudge(data);
          this.sound.judge(data.grade);
          if (data.grade === 'MISS') setTimeout(() => this.sound.tease(), 350);
        }
        break;
      }
      case 'release':
        if (mine) this.sound.release();
        break;
      case 'drop':
        if (mine) this.sound.impact(1.4);
        break;
      case 'rimHit':
        if (mine) {
          this.sound.impact(1.0);
          this.sound.tease();
          this.hud.toast('아깝다! 배출구 가장자리에 걸렸어요', 'info', 2);
        }
        break;
      case 'door':
        if (mine) this.sound.click();
        break;
      case 'prize': {
        const p = data;
        this.collection[p.type] = (this.collection[p.type] || 0) + 1;
        this.hud.setCollection(this.collection);
        const rec = machine.result;
        if (rec) rec.collected = true;
        this.hud.setRotaryRecords(this.rotaryRecords);
        this.hud.toast(`🎉 ${p.info.emoji} ${p.info.name} 획득! (${machine.name}${rec ? ' · ' + rec.grade : ''})`, 'prize', 3.2);
        this.net?.prize(p.info.emoji, p.info.name, machine.name);
        this.sound.prize();
        break;
      }
      default:
        break;
    }
  }

  _updateFocus(dt = 0) {
    // Same spot, same direction: the answer can't change (re-check 5x a second
    // anyway, the labels show counts)
    const fc = this.focusCache;
    const feet = this.player.feet;
    fc.t += dt;
    if (OPT.idlePlayer && this.mode === 'walk' && fc.t < 0.2 && Math.abs(fc.x - feet.x) < 0.01 && Math.abs(fc.z - feet.z) < 0.01 && Math.abs(fc.yaw - this.player.yaw) < 0.005) return;
    fc.x = feet.x;
    fc.z = feet.z;
    fc.yaw = this.player.yaw;
    fc.t = 0;
    this.focus = null;
    if (this.mode !== 'walk') {
      this.hud.setPrompt(null);
      return;
    }
    const fwd = this.player.forward;
    let best = Infinity;
    for (const it of this.interactables) {
      _toItem.set(it.position.x - feet.x, 0, it.position.z - feet.z);
      const dist = _toItem.length();
      if (dist > it.radius) continue;
      _toItem.normalize();
      if (dist > 0.4 && _toItem.dot(fwd) < 0.35) continue; // must look roughly at it
      // must stand on its front side
      if (it.facing && (feet.x - it.position.x) * it.facing.x + (feet.z - it.position.z) * it.facing.z < -0.1) continue;
      if (dist < best) {
        best = dist;
        this.focus = it;
      }
    }
    this.hud.setPrompt(this.focus ? this.focus.label() : null);
  }

  /** Move the shadowed spot lights to the most relevant machines. */
  _updateLights(dt, force = false) {
    this.lightTimer -= dt;
    if (force || this.lightTimer <= 0) {
      const walking = OPT.shadowPolicy && this.player && this.player.speed > 0.3 && !force;
      this.lightTimer = OPT.shadowPolicy ? 0.5 : 0.25;
      let ranked = [...this.machines, ...this.rotators]
        .filter((m) => m === this.activeMachine || (m.inView && m.distance < 8))
        .sort((a, b) => (a === this.activeMachine ? -1 : b === this.activeMachine ? 1 : a.distance - b.distance));
      if (walking) {
        // While walking, keep a lit machine as long as it is still on screen and
        // nearby: a reassignment moves the light and re-renders its shadow map.
        // Only a clearly closer machine (2 m) takes a light over.
        const keep = this.spots.map((s) => s.machine).filter((m) => m && (m === this.activeMachine || (m.inView && m.distance < 9)));
        const far = keep.length ? Math.max(...keep.map((m) => m.distance)) : Infinity;
        const better = ranked.filter((m) => !keep.includes(m) && m.distance < far - 2);
        ranked = [...keep, ...better].slice(0, this.spots.length);
        const order = this.spots.map((s) => (ranked.includes(s.machine) ? s.machine : null));
        const rest = ranked.filter((m) => !order.includes(m));
        ranked = order.map((m) => m ?? rest.shift() ?? null);
      }
      this.spots.forEach((s, i) => {
        const m = ranked[i] ?? null;
        if (m === s.machine) return;
        s.machine = m;
        const L = s.light;
        if (!m) {
          L.intensity = 0;
          L.shadow.needsUpdate = false;
          return;
        }
        m.toWorld(m.cabinet.lightPos.x, m.cabinet.lightPos.y, m.cabinet.lightPos.z, L.position);
        m.toWorld(m.cabinet.lightTarget.x, m.cabinet.lightTarget.y, m.cabinet.lightTarget.z, L.target.position);
        L.target.updateMatrixWorld();
        L.intensity = m.lighting.spot * m.scale * m.scale; // 0.9: per machine (0.8: 8 cd for all)
        L.shadow.camera.near = 0.05 * m.scale;
        L.shadow.camera.far = 1.4 * m.scale;
        L.shadow.camera.updateProjectionMatrix();
        m.shadowWarmup = OPT.shadowPolicy ? 1 : 2;
      });
      this._updateShadowCasters();
    }
    for (const s of this.spots) s.light.shadow.needsUpdate = !!s.machine && s.machine.shadowDirty;
  }

  /** Only the claws under a shadowed spot light cast shadows. */
  _updateShadowCasters() {
    for (const m of this.machines) m.mech.setShadowed(this.spots.some((s) => s.machine === m));
  }

  /**
   * Physics zones: machines near the player (or in use) simulate; far idle
   * machines whose prizes all rest are taken out of the simulation.
   */
  _updateZones(force = false, dt = 0) {
    this.zoneTimer -= dt;
    if (!force && this.zoneTimer > 0) return;
    this.zoneTimer = 0.25;
    const f = this.player ? this.player.feet : PLAYER.spawn;
    let active = 0;
    for (const m of this.machines) {
      const d = Math.hypot(m.group.position.x - f.x, m.group.position.z - f.z);
      const busy = m === this.activeMachine || m.state !== S.IDLE || m.credits > 0 || m.testMode;
      if (busy || d < PERF.physicsOn) m.setPhysicsActive(true);
      else if (d > PERF.physicsOff) m.setPhysicsActive(false);
      if (m.physicsActive) active++;
    }
    this.stats.physicsMachines = active;
  }

  // ------------------------------------------------------------ 2.4 lake park
  _loadPark() {
    if (this.park.state !== 'idle') return;
    this.park.load().then(() => {
      if (!this.park.ready) return;
      this.entrance.parkReady = true;
      this.interactables = [...this.baseInteractables, ...this.park.interactables];
      this._characterOutdoor(this.zone === 'park'); // compile the character's park look ahead of time
    });
  }

  _unloadPark() {
    this.park.unload();
    this.entrance.parkReady = false;
    this.interactables = [...this.baseInteractables];
  }

  /**
   * Which scene the camera is in (arcade or park), the other one drawn through the doorway when it
   * is on screen, the camera's far plane, the park's per-frame work, the arcade music outside, and
   * loading / releasing the park.
   */
  _updateWorld(dt) {
    const cam = this.renderer.camera;
    const park = this.park;
    const ready = park.ready;
    const indoor = !ready || this.entrance.isIndoor(cam.position);
    let rect = null;
    if (ready) {
      // from more than ~16 m outside, the doorway shows a picture of the hall instead of the hall
      const dz = cam.position.z - PARK.door.z;
      const farAway = !indoor && Math.hypot(cam.position.x, dz, cam.position.y - 1.4) > 16;
      if (!farAway) {
        const { w, h } = this.renderer.drawSize;
        rect = this.entrance.portalRect(cam, w, h);
      }
      const card = park.props.porchCard;
      if (!indoor && this._wasIndoor !== false) {
        card.material.map = this.entrance.snapshot(this.renderer.renderer, this.renderer.indoorScene);
        card.material.color.setRGB(1, 1, 1);
        card.material.needsUpdate = true;
      }
      card.visible = !indoor && !rect;
      this._wasIndoor = indoor;
    }
    const indoorScene = this.renderer.indoorScene;
    const main = indoor ? indoorScene : park.scene;
    const portal = rect ? (indoor ? park.scene : indoorScene) : null;
    this.renderer.setView(main, portal, rect);
    this.zone = indoor ? 'arcade' : 'park';
    const far = indoor && !rect ? 40 : 900;
    if (cam.far !== far) {
      cam.far = far;
      cam.updateProjectionMatrix();
    }
    // the player's body is drawn (and lit) in the scene the camera is in
    const body = this.player.avatar.group;
    if (body.parent !== main) {
      main.add(body);
      // 2.7: outside, the sun casts the character's shadow on the ground like everything else
      const outside = main !== indoorScene;
      body.traverse((o) => {
        if (o.isMesh && o !== this.player.avatar.blob) o.castShadow = outside;
      });
      this._characterOutdoor(outside);
    }
    if (ready) park.update(dt, { camera: cam, main: !indoor, portalArea: rect === 'full' ? 1 : rect ? rect.area : 0, feet: this.player.feet });
    // the arcade's music fades and muffles outside
    const f = this.player.feet;
    const outside = !this.entrance.isIndoor(f);
    this.sound.setOutdoor?.(outside ? Math.min(1, 0.4 + Math.max(0, f.z - PARK.door.z) / 30) : 0);
    // load when heading for the door, release after two minutes deep inside the arcade
    const deep = this.entrance.isIndoor(f) && f.z < 1.5;
    this._deepTime = deep && this.mode !== 'rest' ? this._deepTime + dt : 0;
    const retry = !park.failedAt || performance.now() - park.failedAt > 30000;
    if (!this.noPark && park.state === 'idle' && this.running && f.z > 3 && retry) this._loadPark();
    if (park.state !== 'idle' && this._deepTime > 120) this._unloadPark();
    if (!this.focus && this.entrance.waiting(f) && this.mode === 'walk') this.hud.setPrompt(`문 밖 공원을 준비하는 중… ${Math.round(park.progress * 100)}%`);
  }

  /**
   * 2.7.1: outside, the character takes the park's light like everything else: clothes 15 % less
   * saturated and matte (roughness >= 0.8), a darker contact shadow. Indoors the look is unchanged.
   * The shader patch is added once (uniforms switch between the two looks, no recompiles).
   */
  _characterOutdoor(outside) {
    const av = this.player.avatar;
    if (av.blob) av.blob.material.opacity = outside ? 0.65 : 0.55;
    for (const m of av.mocap?.materials || []) {
      if (!m.userData.parkLook) {
        const u = { uSat: { value: 1 }, uRoughMin: { value: 0 } };
        m.userData.parkLook = u;
        const prev = m.onBeforeCompile;
        m.onBeforeCompile = (sh, r) => {
          prev?.call(m, sh, r);
          Object.assign(sh.uniforms, u);
          sh.fragmentShader = sh.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uSat, uRoughMin;')
            .replace('#include <map_fragment>', '#include <map_fragment>\n{ float l = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)); diffuseColor.rgb = mix(vec3(l), diffuseColor.rgb, uSat); }')
            .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = max(roughnessFactor, uRoughMin);');
        };
        m.customProgramCacheKey = () => 'charParkLook:' + m.name;
        m.needsUpdate = true;
      }
      m.userData.parkLook.uSat.value = outside ? 0.85 : 1;
      m.userData.parkLook.uRoughMin.value = outside ? 0.8 : 0;
    }
  }

  /** Sit on a bench / stand at a viewpoint (movement locked, free look; E, Q, Esc or moving stands up). */
  enterRest(spec) {
    if (this.mode !== 'walk') return;
    const T = this.park.terrain;
    this.mode = 'rest';
    this.rest = spec;
    this.input.requestLock?.();
    this.hud.setPrompt(null);
    if (spec.kind === 'sit') {
      const b = spec.bench;
      const ground = b.y;
      this.player.teleport(b.stand.x, b.stand.z, b.yaw + Math.PI, T ? T.heightAt(b.stand.x, b.stand.z) : ground);
      this.player.pitch = -0.04;
      this.cameraRig.seat = { x: b.seat.x, y: ground, z: b.seat.z, drop: 0.42 };
      this.cameraRig._beginTransition?.();
      const canSit = this.player.avatar.kind === 'mocap';
      this.player.avatar.seat = canSit ? { x: b.seat.x, y: b.seat.y, z: b.seat.z, ground, yaw: b.yaw } : null;
      this._restView = null;
      if (!canSit && this.cameraRig.mode === 'third') {
        this._restView = 'third';
        this.toggleView(); // no seated pose for this character model: look from the seat instead
      }
      this.hud.toast('🪑 벤치에 앉았어요 — 둘러보세요 (E·Q·이동: 일어나기)', 'info', 2.2);
    } else {
      const v = spec.view;
      this.player.teleport(v.x, v.z, v.yaw + Math.PI, T ? T.heightAt(v.x, v.z) : v.y);
      this.player.pitch = v.pitch ? -v.pitch : -0.02;
      this.hud.toast(`👀 ${v.label} — 둘러보세요 (E·Q·이동: 돌아가기)`, 'info', 2.2);
    }
    this.restCount = (this.restCount || 0) + 1;
  }

  exitRest() {
    if (this.mode !== 'rest') return;
    this.mode = 'walk';
    this.cameraRig.seat = null;
    this.cameraRig._beginTransition?.();
    this.player.avatar.seat = null;
    if (this._restView === 'third' && this.cameraRig.mode !== 'third') this.toggleView();
    this._restView = null;
    this.rest = null;
  }

  /** Full-detail prizes only in machines close to the camera. */
  _updateLod(force = false) {
    this.lodTimer -= force ? 1 : 1 / 60;
    if (!force && this.lodTimer > 0) return;
    this.lodTimer = 0.3;
    // 2.8: full-detail prizes reach less far on lower settings (the played machine is always full)
    const reach = PLUSH.lodNear * (PLUSH.lodScale[this.renderer.quality] ?? 1);
    for (const m of this.machines) {
      const d = m.distance ?? 99;
      const near = reach * Math.max(1, m.scale);
      if (!m.visible) continue; // off-screen machines hold no prize instances ('off')
      if (m.lod === 'off') m.setLod(d < near && (m.inView || m === this.activeMachine) ? 'high' : 'low');
      else if (m.lod === 'low' && d < near - 0.4 && (m.inView || m === this.activeMachine)) m.setLod('high');
      else if (m.lod === 'high' && (d > near + 0.4 || !m.inView) && m !== this.activeMachine) m.setLod('low');
    }
  }

  update(dt) {
    this.changerCooldown = Math.max(0, this.changerCooldown - dt);
    this._handleInput();

    const inp = this.input;
    const walking = this.mode === 'walk';
    const move = this.move;
    move.forward = walking ? inp.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) : 0;
    move.right = walking ? inp.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) : 0;
    move.run = inp.anyDown('ShiftLeft', 'ShiftRight');
    move.brisk = this.brisk;
    if (this.autopilot) this.autopilot.drive(dt, move, this); // movement benchmark

    // 120 Hz only while a claw touches prizes; 60 Hz otherwise
    let precise = false;
    let busy = false;
    let awake = 0;
    for (const m of this.machines) {
      if (m.needsPrecisePhysics) precise = true;
      if (m.state !== S.IDLE || m.credits > 0) busy = true;
      if (m.physicsActive) awake += m.awake;
    }
    this.physics.setActive(precise);
    this._updateZones(false, dt);
    this.entrance.update(dt, this.player.feet); // 2.4: sliding doors (their colliders) before the step
    // Nothing can move (player still, no claw, every prize asleep): skip Rapier's step
    const idleWorld = OPT.idleWorld && !precise && !busy && awake === 0 && this.player.idle && !this.test.running && move.forward === 0 && move.right === 0;
    // The claw test bench runs the simulation 2.5x faster (same fixed steps)
    const testing = this.test.running;
    const simDt = testing ? dt * 2.5 : dt;
    const t0 = performance.now();
    // GPU 1.0: GPU time of everything this frame submits (only while the performance panel is open)
    if (this.hud.perfOpen && !this.gpuTimer) this.gpuTimer = new GpuTimer(this.renderer.renderer);
    const gpuOn = this.hud.perfOpen && this.gpuTimer?.supported;
    if (!gpuOn && this.gpuTimer?.pending.length) this.gpuTimer.reset();
    if (gpuOn) this.gpuTimer.begin();
    this.physics.update(
      simDt,
      (fdt) => {
        this.player.fixedUpdate(fdt, move, walking);
        for (const m of this.machines) m.fixedUpdate(fdt);
      },
      testing ? 12 : undefined,
      idleWorld,
    );
    const t1 = performance.now();
    const alpha = this.physics.accumulator / this.physics.dt;

    // 0.8: character targets (hands at the machine, idle head look in third person)
    const av = this.player.avatar;
    if (this.mode === 'machine' && this.activeMachine) {
      this.activeMachine.operatorTargets(this._op);
      this._op.coinAge = performance.now() / 1000 - this._coinTime;
      av.setMachine(this._op);
    }
    if (this.mode === 'walk' && this.cameraRig.mode === 'third' && this.player.speed < 0.2) {
      const p = this.player;
      const cp = Math.cos(p.pitch);
      this._look[0] = p.feet.x - Math.sin(p.yaw) * cp * 4;
      this._look[1] = p.feet.y + 1.6 + Math.sin(p.pitch) * 4;
      this._look[2] = p.feet.z - Math.cos(p.yaw) * cp * 4;
      av.setLook(this._look);
    } else av.setLook(null);
    av.cameraDistance = this.renderer.camera.position.distanceTo(_avPos.set(this.player.feet.x, this.player.feet.y + 1.4, this.player.feet.z));
    this.player.updateVisual(dt, alpha);
    for (const m of this.machines) m.update(simDt, m.near || m === this.activeMachine);
    for (const r of this.rotators) r.update(dt, r.near || r === this.activeMachine);
    this.test.update(simDt);
    this.arcade.update(dt);
    this.slime.update(dt);
    this.lockers.update(dt);

    this._updateFocus(dt);
    if (this.activeMachine) this.hud.updateMachine(this.activeMachine);

    this.cameraRig.update(dt, this.player);
    this._updateWorld(dt);

    // Visibility: which machines are on screen / close (drives animation,
    // play-field light assignment, prize LOD and shadow refreshes)
    const cam = this.renderer.camera;
    cam.updateMatrixWorld();
    _frustum.setFromProjectionMatrix(_pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    let visible = 0;
    for (const m of this.machines) {
      _sphere.center.copy(m.group.position);
      _sphere.center.y += 1.1 * m.scale;
      _sphere.radius = 1.3 * m.scale;
      m.inView = _frustum.intersectsSphere(_sphere);
      m.distance = _sphere.center.distanceTo(cam.position);
      m.near = m.inView && m.distance < 12;
      // Off-screen machines release their instances (prizes, claw, bulbs);
      // a wider sphere so they come back just before they enter the view.
      // They hide only after 0.6 s out of view, so looking around doesn't
      // release and re-create the same instances over and over.
      _sphere.radius *= PERF.viewMargin;
      const inWide = m === this.activeMachine || _frustum.intersectsSphere(_sphere);
      m.outTime = inWide ? 0 : (m.outTime ?? 0) + dt;
      const show = inWide || (OPT.visHysteresis && m.outTime < 0.6);
      m.setVisible(show);
      if (show) visible++;
      // far machines: no marquee bulbs (a pixel or two at that distance)
      m.cabinet.setFarDetail(OPT.farDetail && m !== this.activeMachine && m.distance > (m.cabinet.detailNear ? 16 : 14));
    }
    // 1.0: rotating machines: visibility + prize detail (shared plush pools)
    for (const r of this.rotators) {
      _sphere.center.copy(r.group.position);
      _sphere.center.y += 1.2;
      _sphere.radius = 1.3;
      r.inView = _frustum.intersectsSphere(_sphere);
      r.distance = _sphere.center.distanceTo(cam.position);
      r.near = r.inView && r.distance < 12;
      _sphere.radius *= PERF.viewMargin;
      const mine = r === this.activeMachine;
      const inWide = mine || _frustum.intersectsSphere(_sphere);
      r.outTime = inWide ? 0 : (r.outTime ?? 0) + dt;
      const show = inWide || (OPT.visHysteresis && r.outTime < 0.6);
      r.setVisible(show);
      if (show) {
        visible++;
        // full-detail prizes only when playing it or standing right at it: from the hall the
        // low-detail pools already drawn for the claw machines are reused (no extra draw calls)
        const near = mine ? PLUSH.lodNear : 3.0;
        const close = r.inView || mine;
        let lod = r.lod;
        if (lod === 'off') lod = r.distance < near && close ? 'high' : 'low';
        else if (lod === 'low' && r.distance < near - 0.4 && close) lod = 'high';
        else if (lod === 'high' && (r.distance > near + 0.4 || !close)) lod = 'low';
        r.setLod(lod);
      }
    }
    this.stats.visibleMachines = visible;
    this._updateLights(dt);
    this._updateLod();
    this.plushFactory.flush();
    this.pools.flush();

    // 1.1: resolution changes are applied before drawing. Resizing the canvas clears it, and a
    // resize after the frame was drawn left that cleared (black) canvas on screen for one frame.
    const adapted = this.renderer.adapt(dt * 1000, dt);
    if (adapted) this.hud.setResolution(this.renderer.resolutionLabel);
    if (adapted === 'suggest') this.onPerfSuggest?.();
    // memory (Chromium only: other browsers don't report it): offer the same choices when the JS heap is nearly full
    this._memCheck = (this._memCheck || 0) + dt;
    if (this._memCheck > 10) {
      this._memCheck = 0;
      const m = typeof performance !== 'undefined' && performance.memory;
      if (m && m.jsHeapSizeLimit && m.usedJSHeapSize / m.jsHeapSizeLimit > 0.85 && !this._memWarned) {
        this._memWarned = true;
        this.onPerfSuggest?.('memory');
      }
    }
    if (adapted === 'quality') {
      this.hud.setQuality(this.renderer.quality);
      this.onGraphics?.();
      this.hud.toast(`성능이 부족해 그래픽을 '${{ high: '높음', medium: '중간', low: '낮음' }[this.renderer.quality]}'으로 자동 조절했습니다 (G로 직접 선택)`, 'info', 3);
    }
    this.net?.update(dt); // MULTI 1.0: publish our player, move the others
    const t2 = performance.now();
    this.renderer.render();
    if (gpuOn) {
      this.gpuTimer.end();
      this.gpuTimer.poll();
    }
    const t3 = performance.now();
    inp.endFrame();
    const T = this.timings;
    T.frame = dt * 1000;
    T.logic = this.physics.frameLogicMs;
    T.step = this.physics.frameStepMs;
    T.scene = t2 - t1;
    T.render = t3 - t2;
    T.calls = this.renderer.renderer.info.render.calls;
    T.triangles = this.renderer.renderer.info.render.triangles;

    // Measurements drive the dynamic resolution and the perf panel
    this.moveBench.update(dt);
    this.hud.updatePerf(dt, () => this._perfStats(t1 - t0, t3 - t2, t2 - t1));
    if (this.hud.keysOpen) {
      this.keysHudTimer = (this.keysHudTimer ?? 0) - dt;
      if (this.keysHudTimer <= 0) {
        this.keysHudTimer = 0.5;
        this._refreshKeysHud(); // restock countdowns, "near the lockers"
      }
    }
  }

  /** F while walking: first <-> third person. */
  toggleView() {
    const mode = this.cameraRig.toggleMode();
    this.player.avatar.setVisible(mode === 'third');
    if (mode === 'third') this.player.avatar.place(this.player.feet);
    this.hud.setCrosshair(mode === 'first');
    this.hud.setView(this.cameraRig.label);
    return mode;
  }

  /** Benchmark: every movement optimisation off ("before") or on ("after"). */
  setOptimizations(on) {
    for (const k of Object.keys(OPT)) OPT[k] = on;
    this.freezer.setEnabled(on);
    document.body.classList.toggle('no-blur', on);
    for (const m of this.machines) {
      m.mech.setDetached(on);
      m.cabinet.setDetached(on);
      if (!on) m.cabinet.setFarDetail(false);
    }
  }

  /** Numbers for the performance panel (collected only while it is shown). */
  _perfStats(physicsMs, renderMs, sceneMs) {
    let prizes = 0;
    let simulated = 0;
    let awake = 0;
    let parked = 0;
    for (const m of this.machines) {
      parked += m.parkedPrizes.length;
      for (const p of m.plushies) {
        prizes++;
        if (p.enabled) {
          simulated++;
          if (!p.sleeping) awake++;
        }
      }
    }
    let instances = 0;
    for (const reg of [this.plushFactory.registry, this.pools]) for (const pool of reg.pools.values()) instances += pool.count;
    const tex = textureStats();
    const sc = sceneCost(this.renderer.scene);
    const now = performance.now();
    const span = Math.max(0.001, (now - (this._perfLast?.t ?? now - 500)) / 1000);
    const last = this._perfLast ?? { kcc: this.player.kccCalls, rays: this.cameraRig.rayCasts, bytes: uploadStats.bytes, skipped: this.physics.skippedSteps, frames: 0 };
    const extra = {
      sceneNodes: sc.nodes,
      sceneComposes: sc.composes,
      kccPerSec: (this.player.kccCalls - last.kcc) / span,
      raysPerSec: (this.cameraRig.rayCasts - last.rays) / span,
      uploadKBps: (uploadStats.bytes - last.bytes) / 1024 / span,
      skippedPerSec: (this.physics.skippedSteps - last.skipped) / span,
      resizes: this.renderer.resizes,
    };
    this._perfLast = { t: now, kcc: this.player.kccCalls, rays: this.cameraRig.rayCasts, bytes: uploadStats.bytes, skipped: this.physics.skippedSteps };
    // GPU 1.0: GPU name / hardware or software, GPU time, the park's own per-frame work
    if (!this.gpuInfo) this.gpuInfo = gpuInfo(this.renderer.renderer);
    const P = this.park;
    extra.gpu = this.gpuInfo;
    extra.gpuMs = this.gpuTimer?.supported ? this.gpuTimer.ms : null;
    extra.parkMs = P?.state === 'ready' ? P.stats.updateMs || 0 : null;
    extra.reflMs = P?.state === 'ready' ? P.stats.reflMs || 0 : null;
    extra.ao = this.renderer.aoPass?.enabled ? (this.renderer.aoScale < 1 ? `켜짐 (${Math.round(this.renderer.aoScale * 100)}% 해상도)` : '켜짐') : '꺼짐';
    extra.idle = this.idleSaving;
    return {
      ...extra,
      physicsMs,
      stepMs: this.physics.frameStepMs,
      logicMs: this.physics.frameLogicMs,
      renderMs,
      sceneMs,
      physicsHz: Math.round(1 / this.physics.dt),
      info: this.renderer.renderer.info,
      res: this.renderer.resolutionLabel,
      quality: this.renderer.quality,
      bodies: typeof this.physics.world.bodies?.len === 'function' ? this.physics.world.bodies.len() : 0,
      prizes,
      simulated,
      awake,
      parked,
      machines: this.machines.length,
      physicsMachines: this.stats.physicsMachines,
      visibleMachines: this.stats.visibleMachines,
      instances,
      texCount: tex.count,
      texMB: tex.mb,
      zone: this.zone,
      park: this.park?.ready ? { ...this.park.stats, buildMs: Math.round(this.park.buildMs) } : this.park?.state,
    };
  }
}

function nextFrame() {
  return new Promise((r) => requestAnimationFrame(r));
}

