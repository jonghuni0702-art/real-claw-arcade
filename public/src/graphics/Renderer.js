import * as THREE from 'three';
import { saveGraphicsPrefs } from './deviceTier.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { GRAPHICS } from '../config.js';
import { createEnvironmentTexture } from './Environment.js';
import { OPT } from '../core/Optimizations.js';
import { setupBloom, setBloomStrength, scaleBloom, setupGrading, installBloomLimit, TONE_MAPPINGS } from './PostFX.js';
import { MACHINE_LIGHT } from '../machineLighting.js';

/**
 * 2.4: draws the *other* zone (park seen from the arcade, or the arcade seen from the park) first,
 * only inside the doorway's screen rectangle: same camera, a sub-frustum (setViewOffset) so only
 * what can be seen through the door is culled in and shaded. No shadow-map refresh for it. The main
 * scene is then drawn over it without clearing, so depth decides what shows through the doorway.
 */
class PortalPass {
  constructor(camera, owner) {
    this.camera = camera;
    this.owner = owner;
    this.scene = null;
    this.rect = null; // {x, y, w, h} in render-target pixels (origin bottom-left) or 'full'
    this.enabled = false;
    this.needsSwap = false;
    this.clear = true;
    this.renderToScreen = false;
  }
  setSize() {}
  dispose() {}
  render(renderer, writeBuffer, readBuffer) {
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(readBuffer);
    renderer.clear(true, true, false);
    const cam = this.camera;
    const r = this.rect;
    const W = readBuffer.width, H = readBuffer.height;
    const partial = r && r !== 'full';
    if (partial) {
      readBuffer.viewport.set(r.x, r.y, r.w, r.h);
      readBuffer.scissor.set(r.x, r.y, r.w, r.h);
      readBuffer.scissorTest = true;
      renderer.setRenderTarget(readBuffer);
      cam.setViewOffset(W, H, r.x, H - r.y - r.h, r.w, r.h);
    }
    const shadow = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = false;
    this.owner.inPortal = true;
    renderer.render(this.scene, cam);
    this.owner.inPortal = false;
    renderer.shadowMap.needsUpdate = shadow;
    if (partial) {
      cam.clearViewOffset();
      readBuffer.viewport.set(0, 0, W, H);
      readBuffer.scissor.set(0, 0, W, H);
      readBuffer.scissorTest = false;
      renderer.setRenderTarget(readBuffer);
    }
    renderer.autoClear = ac;
  }
}

/**
 * WebGL renderer + HDR post-processing (bloom for LEDs/neon, ACES tone mapping).
 * Owns the scene and the camera.
 */
export class Renderer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({
      antialias: false, // MSAA is done on the composer's render target
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, GRAPHICS.maxPixelRatio));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = (TONE_MAPPINGS[GRAPHICS.toneMapping] ?? TONE_MAPPINGS.aces)();
    this.renderer.toneMappingExposure = GRAPHICS.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadows are refreshed once per frame manually (see render()); this keeps
    // the floor mirror's nested render from re-rendering every shadow map.
    this.renderer.shadowMap.autoUpdate = false;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // 2.4: no scene background (it would clear a second scene drawn through the doorway); the
    // render pass clears to the same colour instead
    this.scene.background = null;
    this.renderer.setClearColor(0x020205, 1);
    this.indoorScene = this.scene;
    this.scene.environment = createEnvironmentTexture(this.renderer);
    if ('environmentIntensity' in this.scene) {
      this.scene.environmentIntensity = GRAPHICS.environmentIntensity;
    }
    if (GRAPHICS.haze) this.scene.fog = new THREE.FogExp2(GRAPHICS.haze.color, GRAPHICS.haze.density);

    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.03, 40);
    // Layer 0 = everything, layer 1 = small/moving detail that the floor
    // mirror skips (plushies, claw parts, glass). The main camera sees both.
    this.camera.layers.enable(1);
    this.scene.add(this.camera);
    // renderer.info is reset manually once per frame so multi-pass totals are correct
    this.renderer.info.autoReset = false;

    // --- Post processing -------------------------------------------------
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    // 1.5: keep the main depth (resolved from MSAA) so ambient occlusion needs no extra scene render
    rt.depthTexture = new THREE.DepthTexture(size.x, size.y);
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.renderPass = new RenderPass(this.scene, this.camera);
    // 0.9: lit surfaces never exceed the bloom threshold, only emitters glow
    this.bloomLimited = installBloomLimit(MACHINE_LIGHT.surfaceMax);
    const B = GRAPHICS.bloom;
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), B.strength, 0, B.threshold);
    // 0.8: HDR knee on the brightest channel, tight spread, optional lower resolution
    this.bloomLevel = 'normal';
    this.bloomScale = B.scale.high;
    this.bloomPatched = setupBloom(this.bloomPass, B);
    scaleBloom(this.bloomPass, this);
    this.outputPass = new OutputPass();
    this.gradePatched = setupGrading(this.outputPass, GRAPHICS.grade);
    this.portalPass = new PortalPass(this.camera, this);
    this.inPortal = false;
    this.composer.addPass(this.portalPass);
    this.composer.addPass(this.renderPass);
    this.aoPass = this._makeAO(size);
    if (this.aoPass) this.composer.addPass(this.aoPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.frame = 0;
    this.quality = 'high';
    /** @type {string | number} */
    this.resolution = 'auto'; // 'auto' or a fixed scale (1, 0.85, ...)
    this.resScale = 1;
    this.frameMsAvg = 16;
    this.adaptTimer = 0;
    // Dynamic resolution (0.6.1): frame-time history, streaks and cooldown
    this.frameHist = new Float32Array(120);
    this.frameHistN = 0;
    this.slowStreak = 0;
    this.fastStreak = 0;
    this.verySlowStreak = 0;
    this.cooldown = 0;
    this.manualQuality = false; // the player picked a quality: never change it automatically
    // 2.8: graphics mode — 'auto' (picked from the device, may step down when slow), a fixed
    // level, or 'custom' (a base level with its own shadow / reflection / AO / bloom switches)
    this.gfxMode = 'auto';
    this.custom = { base: 'medium', shadows: true, mirror: false, water: true, ao: false, bloom: true };
    this.autoLevel = 'high';
    this.autoReason = '';
    this.shadowsOn = true;
    this._scenes = new Set();
    this.preset = { ...GRAPHICS.presets.high, shadows: true, water: true };
    this.lockResolution = false; // benchmark: keep the resolution fixed
    this.resizes = 0; // render-target reallocations (each one is a hitch)
    /** Objects that want to know about resize / quality (floor mirror, lights). */
    this.listeners = [];

    window.addEventListener('resize', () => this.resize());
  }

  /**
   * 1.5: GTAO ambient occlusion — deep contact shading under the machines, between the plushies, where
   * the ceiling beams cross. It reads the main render's depth (normals rebuilt from depth), so the scene
   * is not drawn a second time. 'high' only.
   */
  _makeAO(size) {
    try {
      const A = GRAPHICS.ao;
      const pass = new GTAOPass(this.scene, this.camera, size.x, size.y); // (builds its own g-buffer target, unused)
      const swap = (dt) => {
        pass.depthTexture = dt;
        pass.gtaoMaterial.uniforms.tDepth.value = dt;
        pass.pdMaterial.uniforms.tDepth.value = dt;
      };
      pass.setGBuffer(this.composer.readBuffer.depthTexture); // depth from the main render, no normal pass
      pass.updateGtaoMaterial({ radius: A.radius, thickness: A.thickness, samples: A.samples, distanceExponent: 1, scale: 1 });
      pass.updatePdMaterial({ samples: 12, rings: 2, radius: 6 });
      pass.blendIntensity = A.intensity;
      // GPU 1.0: half-resolution AO on touch devices (its own targets only; depth and the blend stay full size)
      const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
      this.aoScale = coarse ? (A.touchScale ?? 1) : 1;
      if (this.aoScale < 1) {
        const k = this.aoScale;
        const setSize = pass.setSize.bind(pass);
        pass.setSize = (w, h) => setSize(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
        pass.setSize(size.x, size.y);
      }
      const render = pass.render.bind(pass);
      pass.render = (renderer, writeBuffer, readBuffer, ...rest) => {
        if (readBuffer.depthTexture && pass.depthTexture !== readBuffer.depthTexture) swap(readBuffer.depthTexture);
        render(renderer, writeBuffer, readBuffer, ...rest);
      };
      pass.enabled = !!GRAPHICS.presets.high.ao;
      return pass;
    } catch (e) {
      console.warn('[render] ambient occlusion unavailable:', e?.message);
      return null;
    }
  }

  addListener(listener) {
    this.listeners.push(listener);
    listener.onQuality?.(this.quality, this.preset);
  }

  get pixelRatio() {
    const base = Math.min(window.devicePixelRatio, GRAPHICS.maxPixelRatio);
    const q = this.quality === 'low' ? Math.min(base, 1) : base;
    return Math.max(0.5, q * this.resScale);
  }

  resize() {
    this.resizes++;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    for (const l of this.listeners) l.onResize?.(w, h, this.renderer.getPixelRatio());
  }

  /** G key: high -> medium -> low (a manual choice: auto quality stops). */
  cycleQuality() {
    const order = ['high', 'medium', 'low'];
    return this.setGraphics(order[(order.indexOf(this.quality) + 1) % order.length]);
  }

  toggleQuality() {
    return this.cycleQuality();
  }

  setQuality(q) {
    this.quality = q;
    const preset = this._mergePreset(q);
    this.bloomScale = GRAPHICS.bloom.scale[q] ?? 1;
    this.bloomPass.enabled = preset.bloom && this.bloomLevel !== 'off';
    if (this.aoPass) this.aoPass.enabled = !!preset.ao;
    for (const l of this.listeners) l.onQuality?.(q, preset);
    this._applyShadows(preset.shadows);
    this.resize();
  }

  /** 2.8: the level's preset, with the custom switches when the mode is 'custom'. */
  _mergePreset(q) {
    const p = { ...GRAPHICS.presets[q], shadows: true, water: true };
    if (this.gfxMode === 'custom') {
      const c = this.custom;
      p.shadows = !!c.shadows;
      p.mirror = !!c.mirror;
      p.water = !!c.water;
      p.ao = !!c.ao;
      p.bloom = !!c.bloom;
    }
    this.preset = p;
    return p;
  }

  /**
   * 2.8: settings menu — mode 'auto' | 'low' | 'medium' | 'high' | 'custom'.
   * Returns the level now in use.
   */
  setGraphics(mode, custom = null) {
    if (custom) this.custom = { ...this.custom, ...custom };
    if (!['auto', 'low', 'medium', 'high', 'custom'].includes(mode)) mode = 'auto';
    this.gfxMode = mode;
    this.manualQuality = mode !== 'auto';
    const q = mode === 'auto' ? this.autoLevel : mode === 'custom' ? this.custom.base : mode;
    this.setQuality(GRAPHICS.presets[q] ? q : 'medium');
    saveGraphicsPrefs(this.gfxMode, this.custom);
    return this.quality;
  }

  /**
   * 2.8: shadows off = every shadow-casting light in the known scenes stops casting (and is
   * remembered, so switching back restores exactly those lights).
   */
  _applyShadows(on) {
    this.shadowsOn = on;
    for (const sc of this._scenes) this._shadowScene(sc, on);
  }

  _shadowScene(scene, on) {
    scene.userData.shadowsOn = on;
    scene.traverse((o) => {
      if (!o.isLight) return;
      if (!on && o.castShadow) {
        o.userData.shadowOff = true;
        o.castShadow = false;
      } else if (on && o.userData.shadowOff) {
        delete o.userData.shadowOff;
        o.castShadow = true;
        o.shadow.needsUpdate = true;
      }
    });
  }

  /** Settings: light bleed 'off' | 'low' | 'normal' | 'high' (multiplies the bloom strength). */
  setBloomLevel(level) {
    const k = GRAPHICS.bloom.levels[level];
    if (k === undefined) return;
    this.bloomLevel = level;
    setBloomStrength(this.bloomPass, GRAPHICS.bloom.strength * k);
    this.bloomPass.enabled = this.preset.bloom && level !== 'off';
  }

  /** Settings: tone mapping curve ('aces' | 'agx' | 'neutral'). */
  setToneMapping(name) {
    const f = TONE_MAPPINGS[name];
    if (!f) return;
    this.renderer.toneMapping = f();
    this.toneMappingName = name;
  }

  /** R key: auto -> 100 % -> 85 % -> 70 % -> 55 %. */
  cycleResolution() {
    const steps = GRAPHICS.resolutionSteps;
    const i = steps.indexOf(this.resolution);
    this.resolution = steps[(i + 1) % steps.length];
    if (this.resolution !== 'auto') this.resScale = Number(this.resolution);
    this.resize();
    return this.resolution;
  }

  get resolutionLabel() {
    const pct = Math.round(this.resScale * 100) + '%';
    return this.resolution === 'auto' ? `자동 ${pct}` : pct;
  }

  /**
   * Dynamic resolution: from the measured frame time, lower or raise the
   * render scale (once per second, in small steps) to hold ~60 FPS.
   */
  adapt(frameMs, dt) {
    if (OPT.resolutionPolicy) return this._adaptCalm(frameMs, dt);
    this.frameMsAvg += (frameMs - this.frameMsAvg) * Math.min(1, dt * 2);
    if (this.resolution !== 'auto' || this.lockResolution) return false;
    this.adaptTimer += dt;
    if (this.adaptTimer < 1) return false;
    this.adaptTimer = 0;
    const { targetMs, min, max } = GRAPHICS.autoResolution;
    let next = this.resScale;
    if (this.frameMsAvg > targetMs * 1.15) next = Math.max(min, this.resScale - 0.08);
    else if (this.frameMsAvg < targetMs * 0.8) next = Math.min(max, this.resScale + 0.05);
    if (Math.abs(next - this.resScale) < 1e-3) return false;
    this.resScale = next;
    this.resize();
    return true;
  }

  /**
   * Calmer dynamic resolution. Every resize reallocates the render targets
   * (multisampled HDR buffer, bloom chain, floor mirror): a visible hitch. So:
   *  - decisions use the median of the last 2 s (one slow frame changes nothing),
   *  - lower only after 2 slow checks in a row, raise only after 5 fast ones,
   *  - 3 s cooldown after any change, steps of 0.1 down / 0.05 up,
   *  - at the lowest resolution and still slow for 3 s: one quality step down
   *    (bloom/mirror), unless the player chose the quality.
   * Returns false, 'resolution' or 'quality'.
   */
  _adaptCalm(frameMs, dt) {
    this.frameHist[this.frameHistN % this.frameHist.length] = frameMs;
    this.frameHistN++;
    this.frameMsAvg += (frameMs - this.frameMsAvg) * Math.min(1, dt * 2);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.adaptTimer += dt;
    if (this.adaptTimer < 1) return false;
    this.adaptTimer = 0;
    if (this.resolution !== 'auto' || this.lockResolution || this.frameHistN < 60) return false;
    const n = Math.min(this.frameHistN, this.frameHist.length);
    const sorted = Array.from(this.frameHist.subarray(0, n)).sort((a, b) => a - b);
    const median = sorted[Math.floor(n / 2)];
    const p90 = sorted[Math.floor(n * 0.9)];
    const { min, max } = GRAPHICS.autoResolution;
    const targetMs = this.targetMs || GRAPHICS.autoResolution.targetMs; // follows the frame-rate cap
    this.slowStreak = median > targetMs * 1.12 ? this.slowStreak + 1 : 0;
    this.fastStreak = p90 < targetMs * 0.85 ? this.fastStreak + 1 : 0;
    this.verySlowStreak = median > targetMs * 1.25 && this.resScale <= min + 1e-3 ? this.verySlowStreak + 1 : 0;
    if (this.cooldown > 0) return false;
    if (this.verySlowStreak >= 3) {
      // HIGH policy: never lower the graphics level on its own; offer the player the choices instead
      // (at most once every 2 minutes, and not again after "keep as is")
      this.verySlowStreak = 0;
      this.cooldown = 4;
      if (!this.suggestMuted && performance.now() - (this._suggestAt || -1e9) > 120000) {
        this._suggestAt = performance.now();
        return 'suggest';
      }
    }
    let next = this.resScale;
    if (this.slowStreak >= 2) next = Math.max(min, this.resScale - 0.1);
    else if (this.fastStreak >= 5) next = Math.min(max, this.resScale + 0.05);
    if (Math.abs(next - this.resScale) < 1e-3) return false;
    this.resScale = Math.round(next * 100) / 100;
    this.slowStreak = this.fastStreak = 0;
    this.cooldown = 3;
    this.resize();
    return 'resolution';
  }

  /**
   * 2.4: which scene is walked in (`main`), and the other one seen through the doorway (`portal`,
   * drawn first inside `rect`), or none.
   */
  setView(main, portal = null, rect = null) {
    // 2.8: a scene drawn now follows the shadow switch (2.9: only the scenes in use are kept, so
    // an unloaded park scene can be garbage-collected)
    for (const sc of [main, portal]) {
      if (sc && (sc.userData.shadowsOn ?? true) !== this.shadowsOn) this._shadowScene(sc, this.shadowsOn);
    }
    this._scenes.clear();
    for (const sc of [this.indoorScene, main, portal]) if (sc) this._scenes.add(sc);
    this.renderPass.scene = main;
    this.portalPass.scene = portal;
    this.portalPass.rect = rect;
    this.portalPass.enabled = !!(portal && rect);
    this.renderPass.clear = !this.portalPass.enabled;
    if (this.aoPass) this.aoPass.scene = main;
  }

  /** Size of the main render target (pixels). */
  get drawSize() {
    const rt = this.composer.readBuffer;
    return { w: rt.width, h: rt.height };
  }

  render() {
    this.frame++;
    this.renderer.info.reset();
    // Global gate; each shadow-casting light decides itself (shadow.autoUpdate = false)
    this.renderer.shadowMap.needsUpdate = true;
    this.composer.render();
  }
}
