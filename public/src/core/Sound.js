/**
 * Arcade sound system (Web Audio, no audio files, all original):
 *  - BGM: an original upbeat electro loop played by a small step sequencer
 *    (kick, clap, hats, bass, chord stabs, arpeggio), 124 BPM, 8-bar loop
 *  - SFX: coin, claw motor/servo, descent, finger clack, plush impacts, prize
 *  - Separate BGM / SFX volume, music on/off, master mute, per-sound cooldown
 *    so the same effect never stacks up.
 * Audio starts only after the first user click (browser autoplay policy).
 */

const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

// C - Am - F - G, twice; the second half adds a brighter arpeggio (section B)
const BASS = [36, 33, 41, 43];
const CHORDS = [
  [60, 64, 67],
  [57, 60, 64],
  [53, 57, 60],
  [55, 59, 62],
];
const ARP = [
  [72, 76, 79, 84],
  [69, 72, 76, 81],
  [65, 69, 72, 77],
  [67, 71, 74, 79],
];
const BPM = 124;
const STEP = 60 / BPM / 4; // 16th note
const LOOP_STEPS = 16 * 8;

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem('rca-sound') || '{}');
  } catch {
    return {};
  }
}

export class Sound {
  constructor() {
    this.ctx = null;
    const p = loadPrefs();
    this.musicOn = p.musicOn ?? true;
    this.bgmVolume = p.bgmVolume ?? 0.55;
    this.sfxVolume = p.sfxVolume ?? 0.8;
    // 2.5: park nature sound (separate from music and effects), saved with the other settings
    this.nature = { on: true, water: 0.8, wind: 0.7, fountain: 0.8, ...(p.nature || {}) };
    this.onNature = null; // the live NatureAudio listens here
    this.muted = false;
    this.lastPlayed = new Map();
    this.motorMode = null;
  }

  _savePrefs() {
    try {
      localStorage.setItem('rca-sound', JSON.stringify({ musicOn: this.musicOn, bgmVolume: this.bgmVolume, sfxVolume: this.sfxVolume, nature: this.nature }));
    } catch {
      /* storage unavailable */
    }
  }

  /** Must be called from a user gesture. Safe to call repeatedly. */
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 1;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    this.bgm = ctx.createGain();
    this.bgm.gain.value = this.musicOn ? this.bgmVolume * 0.5 : 0;
    // 2.4: outside in the park the arcade's music fades and turns muffled (heard through the doors)
    this.bgmZone = ctx.createGain();
    this.bgmMuffle = ctx.createBiquadFilter();
    this.bgmMuffle.type = 'lowpass';
    this.bgmMuffle.frequency.value = 20000;
    this.bgm.connect(this.bgmZone).connect(this.bgmMuffle).connect(this.master);
    this.sfx = ctx.createGain();
    this.sfx.gain.value = this.sfxVolume;
    this.sfx.connect(this.master);

    // White noise buffer for drums and impacts
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    this._initMotor();
    this.step = 0;
    this.nextTime = ctx.currentTime + 0.1;
    this.timer = setInterval(() => this._schedule(), 25);
  }

  /** 2.5: nature sound settings: { on } and/or { water | wind | fountain: 0..1 } (saved). */
  setNature(partial) {
    Object.assign(this.nature, partial);
    this._savePrefs();
    this.onNature?.(this.nature);
  }

  /** 2.4: k = 0 inside the arcade .. 1 well outside (music level and muffling only). */
  setOutdoor(k) {
    if (!this.bgmZone || this._outdoorK === k) return;
    this._outdoorK = k;
    const t = this.ctx.currentTime;
    this.bgmZone.gain.setTargetAtTime(Math.max(0, 1 - k * 1.05), t, 0.25);
    this.bgmMuffle.frequency.setTargetAtTime(k > 0.02 ? 900 + 19000 * Math.pow(1 - k, 3) : 20000, t, 0.25);
  }

  // ------------------------------------------------------------- settings
  setBgmVolume(v) {
    this.bgmVolume = v;
    if (this.bgm && this.musicOn) this.bgm.gain.setTargetAtTime(v * 0.5, this.ctx.currentTime, 0.05);
    this._savePrefs();
  }

  setSfxVolume(v) {
    this.sfxVolume = v;
    if (this.sfx) this.sfx.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
    this._savePrefs();
  }

  setMusic(on) {
    this.musicOn = on;
    if (this.bgm) this.bgm.gain.setTargetAtTime(on ? this.bgmVolume * 0.5 : 0, this.ctx.currentTime, 0.15);
    this._savePrefs();
  }

  toggleMusic() {
    this.setMusic(!this.musicOn);
    return this.musicOn;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.03);
    return this.muted;
  }

  /** Same effect not more often than `sec`. */
  _cool(name, sec) {
    if (!this.ctx) return false;
    const now = this.ctx.currentTime;
    const last = this.lastPlayed.get(name) ?? -1;
    if (now - last < sec) return false;
    this.lastPlayed.set(name, now);
    return true;
  }

  // ------------------------------------------------------------- primitives
  _osc(type, freq, t0, dur, vol, dest, slideTo = null) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(dest);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
    return o;
  }

  _noise(t0, dur, vol, dest, type, freq, q = 1) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t0, Math.random() * 0.5);
    src.stop(t0 + dur + 0.02);
  }

  // ------------------------------------------------------------- BGM
  _schedule() {
    if (!this.ctx) return;
    // keep the sequencer clock running even when muted so it resumes in time
    while (this.nextTime < this.ctx.currentTime + 0.12) {
      if (this.musicOn) (this.calm ? this._playCalm(this.step, this.nextTime) : this._playStep(this.step, this.nextTime));
      this.nextTime += STEP;
      this.step = (this.step + 1) % LOOP_STEPS;
    }
  }

  _playStep(step, t) {
    const out = this.bgm;
    const s = step % 16;
    const bar = Math.floor(step / 16);
    const chord = bar % 4;
    const sectionB = bar >= 4;

    // Drums
    if (s % 4 === 0) this._osc('sine', 150, t, 0.16, 0.9, out, 42);
    if (s === 4 || s === 12) {
      this._noise(t, 0.14, 0.32, out, 'bandpass', 1800, 0.8);
      this._osc('triangle', 220, t, 0.06, 0.15, out, 140);
    }
    if (s % 4 === 2) this._noise(t, 0.05, 0.16, out, 'highpass', 7500);
    else if (sectionB && s % 2 === 1) this._noise(t, 0.025, 0.06, out, 'highpass', 9000);
    if (bar === 7 && s >= 12) this._noise(t, 0.08, 0.1 + (s - 12) * 0.05, out, 'highpass', 4000); // fill

    // Bass: driving offbeat pattern
    const root = BASS[chord];
    const bassSteps = { 0: root, 3: root, 6: root + 12, 8: root, 11: root, 14: root + 12 };
    if (bassSteps[s] !== undefined) this._bass(midi(bassSteps[s]), t, STEP * 1.6, out);

    // Chord stabs on the offbeats
    if (s === 2 || s === 10 || (sectionB && s === 7)) {
      for (const n of CHORDS[chord]) this._stab(midi(n + 12), t, out);
    }

    // Arpeggio lead
    const arp = ARP[chord];
    if (sectionB) {
      const n = arp[s % 4] + (s >= 8 ? 12 : 0);
      this._osc('square', midi(n), t, STEP * 0.9, 0.045, out);
    } else if (s % 2 === 0) {
      this._osc('square', midi(arp[(s / 2) % 4]), t, STEP * 1.4, 0.04, out);
    }
  }

  /** 1.1: slime zone music — slow pads, a soft music-box melody, no drums. */
  setCalm(on) {
    if (this.calm === on) return;
    this.calm = on;
    if (!this.bgm || !this.ctx) return;
    // short dip so the switch is not abrupt
    const t = this.ctx.currentTime;
    const v = this.musicOn ? this.bgmVolume * 0.5 : 0;
    this.bgm.gain.cancelScheduledValues(t);
    this.bgm.gain.setTargetAtTime(v * 0.15, t, 0.08);
    this.bgm.gain.setTargetAtTime(v, t + 0.5, 0.4);
  }

  _playCalm(step, t) {
    const out = this.bgm;
    const s = step % 16;
    const bar = Math.floor(step / 16);
    // Fmaj7 - Em7 - Dm7 - Cmaj7 (two bars each: slow)
    const prog = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]];
    const ch = prog[Math.floor(bar / 2) % 4];
    if (s === 0 && bar % 2 === 0) for (const n of ch) this._pad(midi(n), t, STEP * 32, out);
    if (s === 0) this._osc('sine', midi(ch[0] - 12), t, STEP * 15, 0.06, out);
    const mel = [76, 0, 72, 0, 74, 0, 0, 71, 72, 0, 67, 0, 69, 0, 0, 0];
    const n = mel[s];
    if (n && (bar % 2 === 0 || s < 8)) this._bell(midi(n - (Math.floor(bar / 2) % 4 === 3 ? 2 : 0)), t, out);
  }

  _pad(freq, t, dur, out) {
    const ctx = this.ctx;
    for (const det of [-6, 6]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = freq;
      o.detune.value = det;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.022, t + 1.2);
      g.gain.setValueAtTime(0.022, t + dur - 1.4);
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 1400;
      o.connect(f).connect(g).connect(out);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
  }

  _bell(freq, t, out) {
    this._osc('sine', freq, t, 1.1, 0.05, out);
    this._osc('sine', freq * 2.01, t, 0.5, 0.012, out);
  }

  // ------------------------------------------------------------- slime
  // The slime's own sounds (press, poke, stretch, fold, knead, pop) are in core/SlimeAudio.js:
  // real recordings from audio/slime/ (2.1). Only the plastic tub sounds stay here.
  /** Tub: pick up / put down / lid open (pop) / lid close (click). */
  slimeTub(kind) {
    if (!this._cool('slimeTub' + kind, 0.15)) return;
    const t = this.ctx.currentTime;
    if (kind === 'open') {
      this._noise(t, 0.03, 0.2, this.sfx, 'bandpass', 3000, 4); // thread clicks
      this._noise(t + 0.12, 0.03, 0.2, this.sfx, 'bandpass', 3400, 4);
      this._osc('sine', 900, t + 0.34, 0.09, 0.14, this.sfx, 260); // suction pop
      this._noise(t + 0.34, 0.06, 0.2, this.sfx, 'lowpass', 1200);
    } else if (kind === 'close') {
      this._noise(t, 0.03, 0.22, this.sfx, 'bandpass', 2600, 4);
      this._noise(t + 0.1, 0.04, 0.25, this.sfx, 'bandpass', 2000, 3);
    } else {
      this._noise(t, 0.05, 0.25, this.sfx, 'bandpass', 1500, 2); // plastic tub on wood / in hand
      this._osc('triangle', 330, t, 0.06, 0.06, this.sfx, 200);
    }
  }

  _bass(freq, t, dur, out) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(900, t);
    f.frequency.exponentialRampToValueAtTime(220, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(f).connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  _stab(freq, t, out) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    o.detune.value = (Math.random() - 0.5) * 12;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(2600, t);
    f.frequency.exponentialRampToValueAtTime(500, t + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(f).connect(g).connect(out);
    o.start(t);
    o.stop(t + 0.25);
  }

  // ------------------------------------------------------------- claw motor
  _initMotor() {
    const ctx = this.ctx;
    this.motorGain = ctx.createGain();
    this.motorGain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500;
    this.motorOsc = ctx.createOscillator();
    this.motorOsc.type = 'sawtooth';
    this.motorOsc.frequency.value = 62;
    const osc2 = ctx.createOscillator();
    osc2.type = 'square';
    osc2.frequency.value = 124.5;
    const g2 = ctx.createGain();
    g2.gain.value = 0.22;
    this.motorOsc.connect(filter);
    osc2.connect(g2).connect(filter);
    filter.connect(this.motorGain).connect(this.sfx);
    this.motorOsc.start();
    osc2.start();

    // Servo whine of the gantry belt
    this.servoGain = ctx.createGain();
    this.servoGain.gain.value = 0;
    this.servoOsc = ctx.createOscillator();
    this.servoOsc.type = 'triangle';
    this.servoOsc.frequency.value = 540;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 9;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 12;
    lfo.connect(lfoGain).connect(this.servoOsc.frequency);
    this.servoOsc.connect(this.servoGain).connect(this.sfx);
    this.servoOsc.start();
    lfo.start();
  }

  /** mode: null | 'move' | 'descend' | 'lift' */
  setMotor(mode) {
    if (!this.ctx || mode === this.motorMode) return;
    this.motorMode = mode;
    const t = this.ctx.currentTime;
    const hum = { move: 0.07, descend: 0.09, lift: 0.1 }[mode] ?? 0;
    const pitch = { move: 62, descend: 48, lift: 74 }[mode] ?? 62;
    this.motorGain.gain.setTargetAtTime(hum, t, 0.04);
    this.motorOsc.frequency.setTargetAtTime(pitch, t, 0.08);
    this.servoGain.gain.setTargetAtTime(mode === 'move' ? 0.025 : 0, t, 0.04);
  }

  motor(on) {
    this.setMotor(on ? 'move' : null);
  }

  // ------------------------------------------------------------- SFX
  coin() {
    if (!this._cool('coin', 0.12)) return;
    const t = this.ctx.currentTime;
    this._osc('square', 988, t, 0.09, 0.1, this.sfx);
    this._osc('square', 1319, t + 0.08, 0.32, 0.1, this.sfx);
    this._noise(t, 0.05, 0.08, this.sfx, 'bandpass', 5000, 3); // metal clink
  }

  start() {
    if (!this._cool('start', 0.3)) return;
    const t = this.ctx.currentTime;
    [523, 659, 784].forEach((f, i) => this._osc('triangle', f, t + i * 0.07, 0.12, 0.12, this.sfx));
  }

  /** Descent starts: button clunk + falling tone */
  drop() {
    if (!this._cool('drop', 0.3)) return;
    const t = this.ctx.currentTime;
    this._noise(t, 0.06, 0.25, this.sfx, 'lowpass', 900);
    this._osc('triangle', 660, t, 0.25, 0.12, this.sfx, 300);
  }

  /** Fingers snapping shut: solenoid clack */
  grab() {
    if (!this._cool('grab', 0.3)) return;
    const t = this.ctx.currentTime;
    this._noise(t, 0.05, 0.4, this.sfx, 'bandpass', 2400, 2);
    this._osc('square', 140, t, 0.08, 0.18, this.sfx, 80);
    this._noise(t + 0.07, 0.04, 0.2, this.sfx, 'bandpass', 3200, 3);
  }

  release() {
    if (!this._cool('release', 0.3)) return;
    const t = this.ctx.currentTime;
    this._noise(t, 0.05, 0.3, this.sfx, 'bandpass', 2000, 2);
    this._osc('triangle', 300, t, 0.12, 0.1, this.sfx, 520);
  }

  /** A plush hitting something: soft thud, louder for faster hits */
  impact(speed) {
    if (!this._cool('impact', 0.07)) return;
    const t = this.ctx.currentTime;
    const v = Math.min(1, speed / 3);
    this._noise(t, 0.12 + v * 0.08, 0.15 + v * 0.45, this.sfx, 'lowpass', 380 + v * 300);
    this._osc('sine', 110 + v * 40, t, 0.12, 0.12 + v * 0.25, this.sfx, 55);
  }

  slip() {
    if (!this._cool('slip', 0.5)) return;
    const t = this.ctx.currentTime;
    this._osc('triangle', 600, t, 0.35, 0.1, this.sfx, 180);
  }

  /** "So close!" - a falling, wobbling sigh for drops right before the chute */
  tease() {
    if (!this._cool('tease', 0.8)) return;
    const t = this.ctx.currentTime;
    this._osc('triangle', 784, t, 0.18, 0.1, this.sfx, 740);
    this._osc('triangle', 659, t + 0.16, 0.18, 0.1, this.sfx, 620);
    this._osc('triangle', 523, t + 0.32, 0.55, 0.11, this.sfx, 260);
    this._osc('sine', 130, t + 0.32, 0.4, 0.08, this.sfx, 70);
  }

  prize() {
    if (!this._cool('prize', 1.0)) return;
    const t = this.ctx.currentTime;
    const notes = [523, 659, 784, 1047, 784, 1047, 1319];
    notes.forEach((f, i) => this._osc('square', f, t + i * 0.09, 0.16, 0.08, this.sfx));
    this._noise(t, 0.6, 0.06, this.sfx, 'highpass', 8000); // sparkle
  }

  error() {
    if (!this._cool('error', 0.25)) return;
    this._osc('square', 140, this.ctx.currentTime, 0.22, 0.09, this.sfx);
  }

  click() {
    if (!this._cool('click', 0.05)) return;
    this._osc('square', 1200, this.ctx.currentTime, 0.03, 0.04, this.sfx);
  }

  /** A key going into a lock and turning: two metal clicks + a latch */
  keyTurn() {
    if (!this._cool('keyTurn', 0.5)) return;
    const t = this.ctx.currentTime;
    this._noise(t, 0.04, 0.25, this.sfx, 'bandpass', 4200, 4);
    this._noise(t + 0.55, 0.05, 0.3, this.sfx, 'bandpass', 3000, 3);
    this._osc('square', 220, t + 0.6, 0.06, 0.12, this.sfx, 120);
    this._noise(t + 0.75, 0.08, 0.25, this.sfx, 'bandpass', 1800, 2);
  }

  /** 1.0: big PUSH button: plastic clunk + solenoid */
  push() {
    if (!this._cool('push', 0.15)) return;
    const t = this.ctx.currentTime;
    this._noise(t, 0.05, 0.35, this.sfx, 'bandpass', 1600, 2);
    this._osc('square', 180, t, 0.07, 0.16, this.sfx, 90);
    this._noise(t + 0.06, 0.05, 0.25, this.sfx, 'bandpass', 3800, 3);
  }

  /** 1.0: timing judgement jingle (PERFECT brightest, MISS a low buzz) */
  judge(grade) {
    if (!this._cool('judge', 0.3)) return;
    const t = this.ctx.currentTime;
    const notes = { PERFECT: [784, 988, 1175, 1568, 2093], GREAT: [659, 880, 1175], GOOD: [587, 740] }[grade];
    if (!notes) {
      this._osc('sawtooth', 160, t, 0.35, 0.07, this.sfx, 110);
      return;
    }
    notes.forEach((f, i) => this._osc('square', f, t + i * 0.06, 0.12, 0.07, this.sfx));
    if (grade === 'PERFECT') this._noise(t, 0.5, 0.06, this.sfx, 'highpass', 8000);
  }

  /** 3.0 LUCKY POWER: a quick rising sparkle with a soft power-up sweep */
  lucky() {
    if (!this.ctx || !this._cool('lucky', 0.8)) return;
    const t = this.ctx.currentTime;
    [784, 988, 1175, 1568, 1976].forEach((f, i) => this._osc('triangle', f, t + i * 0.055, 0.18, 0.085, this.sfx));
    [392, 523].forEach((f, i) => this._osc('sawtooth', f, t + i * 0.12, 0.25, 0.03, this.sfx));
    this._noise(t + 0.2, 0.6, 0.05, this.sfx, 'highpass', 9000);
  }

  /** Reward fanfare (brighter for rare lockers) */
  reward(rare = false) {
    if (!this._cool('reward', 1.0)) return;
    const t = this.ctx.currentTime;
    const notes = rare ? [523, 659, 784, 1047, 1319, 1568, 2093] : [659, 784, 988, 1319];
    notes.forEach((f, i) => this._osc('triangle', f, t + i * 0.08, 0.22, 0.09, this.sfx));
    notes.forEach((f, i) => this._osc('square', f * 2, t + i * 0.08, 0.08, 0.03, this.sfx));
    this._noise(t, rare ? 1.2 : 0.7, 0.07, this.sfx, 'highpass', 7000);
  }
}
