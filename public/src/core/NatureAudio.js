/**
 * 2.5 Procedural nature sound for the lake park — Web Audio only, no sound files.
 *
 * Nothing here is a plain beep or a bare noise loop: every sound is several filtered layers whose
 * levels and filter frequencies are moved by slow random walks and by scheduled events.
 *
 *  Lake (3 emitters that follow the nearest stretch of shore, one moves under a deck over water)
 *    - wash: two bands of filtered noise that swell and fall with each wave (irregular intervals,
 *      wave sets, strength follows the wind)
 *    - slap: a pre-synthesised wave-hits-the-bank transient (noise with a falling resonance + small
 *      bubbles), 10 variants, random pitch and level
 *    - recede: high "fizz" that rises at the slap and drains away (water running back off the stones)
 *    - drops: bubble "plips" (rising-pitch resonance, van den Doel's bubble model), 14 variants
 *  Wind
 *    - stereo bed of darkened noise through a moving low-pass and a "whoosh" band
 *    - a faint airy whistle band in gusts
 *    - leaves: soft high noise with an irregular flutter (amplitude driven by very slow noise),
 *      two emitters placed in the nearest trees
 *    - gusts at random intervals: rise, hold, die away
 *  Fountain (one emitter at the basin)
 *    - jet rush, falling-water patter (fast irregular flutter), pool body, spray hiss, and a stream
 *      of small plips from drops hitting the pool; all follow the fountain's show
 *
 * 3D: PannerNodes (HRTF on desktop, equal-power on phones), inverse distance roll-off and an extra
 * low-pass per emitter that softens far sounds. The listener follows the camera.
 * Buffers and nodes are made once and reused; only the one-shots (drops, slaps) are short
 * AudioBufferSourceNodes, which is how Web Audio plays samples. The looping sources stop while the
 * player is indoors or the sound is off (no CPU), and start again on the way out.
 */

const TAU = Math.PI * 2;
const LEVEL = 2.2; // overall nature level into the game's master bus (before its compressor)
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// ------------------------------------------------------------------ buffers (made once per context)
const bufferCache = new WeakMap();

function seamless(data, sr) {
  // cross-fade the last 0.25 s into the start: the loop point has no click or thump
  const n = Math.min(Math.floor(sr * 0.25), Math.floor(data.length / 4));
  const L = data.length;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    data[i] = data[i] * t + data[L - n + i] * (1 - t);
  }
  return data.subarray(0, L - n);
}

function noiseBuffer(ctx, kind, seconds, seed) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const raw = new Float32Array(len);
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
  if (kind === 'white') for (let i = 0; i < len; i++) raw[i] = rand() * 0.5;
  else if (kind === 'pink') {
    // Paul Kellet's refined pink filter
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = rand();
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  } else {
    // brown (leaky integrator)
    let y = 0;
    for (let i = 0; i < len; i++) {
      y = (y + rand() * 0.02) * 0.998;
      raw[i] = y * 3.2;
    }
  }
  const data = seamless(raw, sr);
  const b = ctx.createBuffer(1, data.length, sr);
  b.copyToChannel ? b.copyToChannel(data, 0) : b.getChannelData(0).set(data);
  return b;
}

/** A bubble: a damped sine whose pitch rises as it closes (van den Doel 2005). */
function bubble(sr, f0, gain = 1) {
  const d = 0.13 * f0 + 0.0072 * Math.pow(f0, 1.5);
  const xi = 0.1 + Math.random() * 0.05;
  const dur = Math.min(0.12, 6 / d);
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f0 * (1 + xi * d * t);
    ph += (TAU * f) / sr;
    const a = Math.exp(-d * t) * Math.min(1, t * sr / 24); // 0.5 ms fade-in: no click
    out[i] = Math.sin(ph) * a * gain;
  }
  return out;
}

/** A wave hitting the stone bank: noise through a falling resonance, a short wash, small bubbles. */
function slap(sr) {
  const dur = 0.75;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // state-variable band-pass with a swept centre
  let low = 0, band = 0;
  let low2 = 0, band2 = 0;
  const fHi = rnd(1700, 2600), fLo = rnd(450, 750);
  const atk = rnd(0.004, 0.012), tau = rnd(0.035, 0.07), tauWash = rnd(0.16, 0.28);
  let pk = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const w = Math.random() * 2 - 1;
    const fc = fLo + (fHi - fLo) * Math.exp(-t / 0.08);
    const F = 2 * Math.sin((Math.PI * fc) / sr), q = 0.9;
    low += F * band;
    const high = w - low - q * band;
    band += F * high;
    const env = Math.min(1, t / atk) * Math.exp(-t / tau);
    // the wash: lower, longer
    const F2 = 2 * Math.sin((Math.PI * 650) / sr);
    low2 += F2 * band2;
    const high2 = w - low2 - 1.2 * band2;
    band2 += F2 * high2;
    const env2 = Math.min(1, t / 0.03) * Math.exp(-t / tauWash);
    out[i] = band * env * 1.1 + band2 * env2 * 0.55;
    pk = Math.max(pk, Math.abs(out[i]));
  }
  // a few bubbles in the foam
  const k = 2 + Math.floor(Math.random() * 4);
  for (let j = 0; j < k; j++) {
    const b = bubble(sr, rnd(600, 2600), rnd(0.15, 0.35) * pk);
    const at = Math.floor(sr * rnd(0.01, 0.25));
    for (let i = 0; i < b.length && at + i < n; i++) out[at + i] += b[i];
  }
  let m = 0;
  for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(out[i]));
  const g = 0.6 / (m || 1);
  // fade the tail to silence
  const tail = Math.floor(sr * 0.05);
  for (let i = 0; i < n; i++) out[i] *= g * Math.min(1, (n - i) / tail);
  return out;
}

function buffers(ctx) {
  if (bufferCache.has(ctx)) return bufferCache.get(ctx);
  const sr = ctx.sampleRate;
  const mk = (data) => {
    const b = ctx.createBuffer(1, data.length, sr);
    b.getChannelData(0).set(data);
    return b;
  };
  const B = {
    // different lengths: the loops never line up again
    pinkA: noiseBuffer(ctx, 'pink', 7.3, 11),
    pinkB: noiseBuffer(ctx, 'pink', 8.9, 23),
    brownA: noiseBuffer(ctx, 'brown', 9.7, 37),
    whiteA: noiseBuffer(ctx, 'white', 6.1, 41),
    drops: [],
    slaps: [],
  };
  for (let i = 0; i < 14; i++) {
    const f0 = 450 * Math.pow(2400 / 450, i / 13) * rnd(0.94, 1.06);
    B.drops.push(mk(bubble(sr, f0, 0.8)));
  }
  for (let i = 0; i < 10; i++) B.slaps.push(mk(slap(sr)));
  bufferCache.set(ctx, B);
  return B;
}

// ------------------------------------------------------------------ the system
export class NatureAudio {
  /**
   * @param ctx    BaseAudioContext (an OfflineAudioContext works too: tests render it to a file)
   * @param dest   AudioNode to connect to
   * @param prefs  { on, water, wind, fountain } (0..1)
   * @param mobile cheaper panning (equal-power instead of HRTF)
   */
  constructor(ctx, dest, prefs, { mobile = false } = {}) {
    this.ctx = ctx;
    this.mobile = mobile;
    this.B = buffers(ctx);
    this.sources = []; // looping sources: { node, buffer, rate, dest }
    this.running = false;
    this.oneShots = 0; // started (stats)
    this.liveOneShots = 0;
    this.nodes = 0;
    this.wind = 0.3; // 0..1 smoothed strength (base + gusts)
    this.gust = 0;
    this._gustPlan = null;
    this._nextGust = ctx.currentTime + rnd(6, 14);
    this._wander = 0;
    this._t = 0;
    this._nextDrop = 0;
    this._nextPlink = 0;

    this.master = this._gain(0);
    this.master.connect(dest);
    this.tone = ctx.createBiquadFilter(); // indoor muffling
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 20000;
    this.nodes++;
    this.tone.connect(this.master);
    this.bus = { water: this._gain(0.8), wind: this._gain(0.7), fountain: this._gain(0.8) };
    for (const b of Object.values(this.bus)) b.connect(this.tone);
    this.applyPrefs(prefs);

    this._buildWater();
    this._buildWind();
    this._buildFountain();
  }

  // ---------------------------------------------------------------- helpers
  _gain(v) {
    const g = this.ctx.createGain();
    g.gain.value = v;
    this.nodes++;
    return g;
  }
  _filter(type, f, q = 0.7) {
    const b = this.ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    this.nodes++;
    return b;
  }
  _chain(...nodes) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return nodes[nodes.length - 1];
  }
  /** Registers a looping noise source (started / stopped with the system). */
  _loop(buffer, rate, dest) {
    const s = { buffer, rate, dest, node: null };
    this.sources.push(s);
    return s;
  }
  _panner(ref, rolloff = 1) {
    const p = this.ctx.createPanner();
    p.panningModel = this.mobile ? 'equalpower' : 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = rolloff;
    p.maxDistance = 10000;
    this.nodes++;
    return p;
  }
  _setPos(p, x, y, z, t, tau = 0.15) {
    if (p.positionX) {
      p.positionX.setTargetAtTime(x, t, tau);
      p.positionY.setTargetAtTime(y, t, tau);
      p.positionZ.setTargetAtTime(z, t, tau);
    } else p.setPosition(x, y, z);
  }
  _ramp(param, v, t, tau) {
    param.setTargetAtTime(v, t, tau);
  }
  /** Plays a one-shot buffer (drop / slap) into `dest` at time t. */
  _shot(buffer, dest, t, gain, rate) {
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    s.connect(g).connect(dest);
    s.start(Math.max(t, this.ctx.currentTime));
    this.oneShots++;
    this.liveOneShots++;
    s.onended = () => {
      this.liveOneShots--;
      s.disconnect();
      g.disconnect();
    };
  }

  // ---------------------------------------------------------------- lake
  _buildWater() {
    this.water = [];
    for (let k = 0; k < 3; k++) {
      const e = { k, nextWave: this.ctx.currentTime + rnd(0.3, 2.5), active: 0, dist: 999 };
      e.panner = this._panner(3.5, 1.0);
      e.air = this._filter('lowpass', 12000, 0.5);
      e.out = this._gain(1);
      this._chain(e.out, e.air, e.panner, this.bus.water);
      // wash: low band and mid band, each with its own level (waves move them)
      e.lowF = this._filter('bandpass', 360, 0.8);
      e.lowG = this._gain(0.1);
      this._chain(e.lowF, e.lowG, e.out);
      this._loop(this.B.brownA, rnd(0.9, 1.1), e.lowF);
      e.midF = this._filter('bandpass', 1050, 0.9);
      e.midG = this._gain(0.04);
      this._chain(e.midF, e.midG, e.out);
      this._loop(this.B.pinkA, rnd(0.92, 1.08), e.midF);
      // recede: water draining back through the stones
      e.hiF = this._filter('highpass', 2400, 0.6);
      e.hiF2 = this._filter('lowpass', 7500, 0.5);
      e.hiG = this._gain(0.0);
      this._chain(e.hiF, e.hiF2, e.hiG, e.out);
      this._loop(this.B.pinkB, rnd(0.94, 1.06), e.hiF);
      e.shots = this._gain(1);
      e.shots.connect(e.out);
      this.water.push(e);
    }
  }

  /** One wave on emitter e, starting at t0 with strength a (0..1). */
  _wave(e, t0, a) {
    const rise = rnd(0.7, 1.4);
    const t1 = t0 + rise;
    // the swell: quiet trough, a clear rise, the water falling back (well apart from the next wave)
    const lowBase = 0.03, midBase = 0.012;
    this._ramp(e.lowG.gain, lowBase + 0.55 * a, t0, rise / 3);
    this._ramp(e.lowG.gain, lowBase, t1, rnd(0.45, 0.85));
    this._ramp(e.midG.gain, midBase + 0.3 * a, t0 + rise * 0.35, rise / 3.5);
    this._ramp(e.midG.gain, midBase, t1 + 0.1, rnd(0.4, 0.7));
    this._ramp(e.lowF.frequency, 330 + 190 * a, t0, rise / 2);
    this._ramp(e.lowF.frequency, 300, t1, 1.2);
    if (a > 0.22) {
      this._shot(this.B.slaps[(Math.random() * this.B.slaps.length) | 0], e.shots, t1 - rnd(0, 0.08), 0.5 * a * rnd(0.6, 1), rnd(0.82, 1.2));
      // the water running back off the bank
      this._ramp(e.hiG.gain, 0.22 * a, t1, 0.04);
      this._ramp(e.hiG.gain, 0.003, t1 + 0.15, rnd(0.45, 0.9));
      const drops = Math.floor(rnd(0, 3.5) * a);
      for (let i = 0; i < drops; i++) {
        this._shot(this.B.drops[(Math.random() * 14) | 0], e.shots, t1 + rnd(0.05, 0.9), rnd(0.04, 0.12) * a, rnd(0.8, 1.3));
      }
    }
  }

  _scheduleWater(now, env) {
    const wind = this.wind;
    for (const e of this.water) {
      if (!e.active) {
        e.nextWave = Math.max(e.nextWave, now + 0.2);
        continue;
      }
      while (e.nextWave < now + 0.7) {
        // a set of three bigger waves now and then
        if (!e.set && Math.random() < 0.12) e.set = 3;
        let a = rnd(0.45, 1) * (0.7 + 0.5 * wind) * (e.k === 0 ? 1 : 0.8);
        if (e.set) {
          a = Math.min(1, a * 1.35);
          e.set--;
        }
        if (env.overWater && e.k === 0) a *= 0.55; // small lapping against the deck piles
        this._wave(e, e.nextWave, Math.min(1, a));
        const rise = 1.6;
        e.nextWave += Math.max(rise + 0.3, rnd(2.3, 5.6) / (0.65 + 0.7 * wind)) * (e.set ? 0.75 : 1);
      }
    }
    // stray drops (small fish, a leaf, a drip from the bank)
    if (now > this._nextDrop) {
      const near = this.water.filter((e) => e.active && e.dist < 25);
      if (near.length) {
        const e = near[(Math.random() * near.length) | 0];
        this._shot(this.B.drops[(Math.random() * 14) | 0], e.shots, now + 0.05, rnd(0.03, 0.09), rnd(0.75, 1.35));
      }
      this._nextDrop = now + rnd(0.6, 3.2);
    }
  }

  // ---------------------------------------------------------------- wind
  _buildWind() {
    const W = (this.windNodes = {});
    W.bedG = this._gain(0.05);
    W.bedG.connect(this.bus.wind);
    W.lp = [];
    W.whoosh = [];
    for (const [side, buf, rate] of [[-0.7, this.B.pinkA, 0.5], [0.7, this.B.pinkB, 0.55]]) {
      const lp = this._filter('lowpass', 500, 0.5);
      const bp = this._filter('bandpass', 380, 0.7);
      const pan = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : this._gain(1);
      if (pan.pan) pan.pan.value = side;
      this.nodes++;
      this._chain(lp, bp, pan, W.bedG);
      this._loop(buf, rate * rnd(0.96, 1.04), lp);
      W.lp.push(lp);
      W.whoosh.push(bp);
    }
    // faint airy whistle in gusts
    W.whF = this._filter('bandpass', 850, 5);
    W.whG = this._gain(0);
    this._chain(W.whF, W.whG, this.bus.wind);
    this._loop(this.B.pinkA, 0.97, W.whF);
    // leaves in the two nearest trees: high soft noise with an irregular flutter
    W.leaves = [];
    for (let k = 0; k < 2; k++) {
      const L = {};
      L.hp = this._filter('highpass', 1500, 0.5);
      L.bp = this._filter('bandpass', k ? 5200 : 3900, 0.45);
      L.am = this._gain(0.35);
      L.level = this._gain(0);
      L.panner = this._panner(4, 1);
      L.air = this._filter('lowpass', 14000, 0.5);
      this._chain(L.hp, L.bp, L.am, L.level, L.air, L.panner, this.bus.wind);
      this._loop(k ? this.B.pinkB : this.B.pinkA, rnd(0.96, 1.04), L.hp);
      // flutter: very slow brown noise added onto the gain (leaves shiver in bursts)
      L.modF = this._filter('lowpass', k ? 7 : 11, 0.5);
      L.modG = this._gain(2.4);
      this._chain(L.modF, L.modG);
      L.modG.connect(L.am.gain);
      this._loop(this.B.brownA, k ? 1.9 : 2.6, L.modF);
      W.leaves.push(L);
    }
  }

  _updateWind(dt, now, env) {
    // base strength follows the visible breeze, wandering a little on its own
    this._wander += (Math.random() - 0.5) * dt * 0.25;
    this._wander *= 1 - dt * 0.08;
    const base = clamp01((env.wind - 0.2) / 0.85 + this._wander);
    // gusts: rise 1.5-3 s, hold 1-3 s, die away 3-6 s, every 7-22 s
    if (!this._gustPlan && now > this._nextGust) {
      const rise = rnd(1.5, 3), hold = rnd(1, 3), fall = rnd(3, 6);
      this._gustPlan = { t0: now, rise, hold, fall, a: rnd(0.35, 0.85) };
    }
    if (this._gustPlan) {
      const g = this._gustPlan, t = now - g.t0;
      if (t < g.rise) this.gust = g.a * (t / g.rise) ** 1.5;
      else if (t < g.rise + g.hold) this.gust = g.a;
      else if (t < g.rise + g.hold + g.fall) this.gust = g.a * (1 - (t - g.rise - g.hold) / g.fall) ** 2;
      else {
        this.gust = 0;
        this._gustPlan = null;
        this._nextGust = now + rnd(7, 22);
      }
    }
    const s = clamp01(base * 0.75 + this.gust * 0.9);
    this.wind = s;
    const W = this.windNodes;
    const tau = 0.35;
    const open = 0.55 + 0.45 * (1 - env.trees * 0.4); // under trees the bed is a bit damped
    this._ramp(W.bedG.gain, (0.03 + 0.3 * s ** 1.3) * open, now, tau);
    const sweep = Math.sin(now * 0.13) * 60 + Math.sin(now * 0.041 + 1.7) * 90;
    W.lp.forEach((lp, i) => this._ramp(lp.frequency, 320 + 1300 * s + sweep * (i ? 1 : -0.7), now, tau));
    W.whoosh.forEach((bp, i) => this._ramp(bp.frequency, 240 + 520 * s + sweep * (i ? -0.6 : 1), now, tau));
    this._ramp(W.whG.gain, 0.012 * this.gust ** 2, now, 0.5);
    this._ramp(W.whF.frequency, 700 + 500 * this.gust + sweep, now, 0.6);
    W.leaves.forEach((L, i) => {
      const tr = env.treesAt?.[i];
      const lvl = tr ? (0.05 + 0.5 * s ** 1.4) * env.trees : 0;
      this._ramp(L.level.gain, lvl, now, 0.4);
      this._ramp(L.bp.frequency, (i ? 4800 : 3600) + 1400 * s, now, 0.5);
      if (tr) {
        this._setPos(L.panner, tr.x, tr.y, tr.z, now, 0.4);
        this._ramp(L.air.frequency, airCut(tr.d), now, 0.3);
      }
    });
  }

  // ---------------------------------------------------------------- fountain
  _buildFountain() {
    const F = (this.fountainNodes = {});
    F.panner = this._panner(5, 1);
    F.air = this._filter('lowpass', 14000, 0.5);
    F.out = this._gain(0);
    this._chain(F.out, F.air, F.panner, this.bus.fountain);
    // jet rushing up
    F.jetF = this._filter('bandpass', 1500, 0.6);
    F.jetG = this._gain(0.05);
    this._chain(F.jetF, F.jetG, F.out);
    this._loop(this.B.pinkA, 1.02, F.jetF);
    // falling water patter: broadband with a fast irregular flutter
    F.patF = this._filter('highpass', 1100, 0.5);
    F.patF2 = this._filter('lowpass', 8500, 0.5);
    F.patAm = this._gain(0.55);
    F.patG = this._gain(0.2);
    this._chain(F.patF, F.patF2, F.patAm, F.patG, F.out);
    this._loop(this.B.whiteA, 1, F.patF);
    F.modF = this._filter('lowpass', 38, 0.5);
    F.modG = this._gain(1.6);
    this._chain(F.modF, F.modG);
    F.modG.connect(F.patAm.gain);
    this._loop(this.B.brownA, 3.1, F.modF);
    // the pool's body (water landing on water)
    F.bodyF = this._filter('bandpass', 280, 0.9);
    F.bodyG = this._gain(0.12);
    this._chain(F.bodyF, F.bodyG, F.out);
    this._loop(this.B.brownA, 1.07, F.bodyF);
    // fine spray hiss
    F.hissF = this._filter('highpass', 6500, 0.5);
    F.hissG = this._gain(0.015);
    this._chain(F.hissF, F.hissG, F.out);
    this._loop(this.B.pinkB, 1.03, F.hissF);
    F.shots = this._gain(1);
    F.shots.connect(F.out);
  }

  _updateFountain(now, env) {
    const F = this.fountainNodes;
    const f = env.fountain;
    if (!f) return;
    const d = f.d;
    const on = d < 95 ? 1 : 0;
    const centre = clamp01((f.centreH - 4.2) / 3), ring = clamp01((f.ringH - 1.6) / 1.3);
    this._ramp(F.out.gain, on, now, 0.6);
    this._ramp(F.jetG.gain, 0.035 + 0.05 * centre, now, 0.4);
    this._ramp(F.jetF.frequency, 1300 + 500 * centre, now, 0.5);
    this._ramp(F.patG.gain, 0.15 + 0.09 * centre + 0.06 * ring, now, 0.4);
    this._ramp(F.bodyG.gain, 0.08 + 0.06 * centre, now, 0.5);
    this._setPos(F.panner, f.x, 1.2, f.z, now, 0.05);
    this._ramp(F.air.frequency, airCut(d), now, 0.3);
    // drops landing in the pool (only when close enough to hear them)
    if (d < 32) {
      while (this._nextPlink < now + 0.25) {
        const t = Math.max(this._nextPlink, now);
        this._shot(this.B.drops[(Math.random() * 14) | 0], F.shots, t, rnd(0.03, 0.1) * (0.6 + 0.4 * centre), rnd(0.9, 1.6));
        this._nextPlink = t + rnd(0.035, 0.16);
      }
    } else this._nextPlink = now;
  }

  // ---------------------------------------------------------------- per frame
  /**
   * env: {
   *   listener: { x, y, z, fx, fy, fz, ux, uy, uz },
   *   water: [{ x, y, z, d }] x3 (nearest shore points, or under the deck), overWater,
   *   treesAt: [{ x, y, z, d }] x2, trees 0..1 (how wooded around), wind 0..1 (the visible breeze),
   *   fountain: { x, z, d, centreH, ringH }, outdoor 0..1, muffle (indoors)
   * }
   */
  update(dt, env) {
    if (!this.running) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this._t += dt;
    const Lr = env.listener;
    const l = ctx.listener;
    if (l.positionX) {
      l.positionX.setTargetAtTime(Lr.x, now, 0.03);
      l.positionY.setTargetAtTime(Lr.y, now, 0.03);
      l.positionZ.setTargetAtTime(Lr.z, now, 0.03);
      l.forwardX.setTargetAtTime(Lr.fx, now, 0.03);
      l.forwardY.setTargetAtTime(Lr.fy, now, 0.03);
      l.forwardZ.setTargetAtTime(Lr.fz, now, 0.03);
      l.upX.setTargetAtTime(Lr.ux, now, 0.03);
      l.upY.setTargetAtTime(Lr.uy, now, 0.03);
      l.upZ.setTargetAtTime(Lr.uz, now, 0.03);
    } else {
      l.setPosition(Lr.x, Lr.y, Lr.z);
      l.setOrientation(Lr.fx, Lr.fy, Lr.fz, Lr.ux, Lr.uy, Lr.uz);
    }
    this._ramp(this.out.gain, this.enabled ? env.outdoor * LEVEL : 0, now, 0.6);
    this._ramp(this.tone.frequency, env.muffle ? 900 : 20000, now, 0.3);
    // water emitters
    this.water.forEach((e, i) => {
      const w = env.water?.[i];
      e.active = w && w.d < 140 ? 1 : 0;
      if (!w) return;
      e.dist = w.d;
      this._setPos(e.panner, w.x, w.y, w.z, now, 0.25);
      this._ramp(e.air.frequency, airCut(w.d), now, 0.3);
      this._ramp(e.out.gain, e.active, now, 0.8);
    });
    this._updateWind(dt, now, env);
    this._scheduleWater(now, env);
    this._updateFountain(now, env);
  }

  get out() {
    return this.master;
  }

  get enabled() {
    return this.prefs?.on !== false;
  }

  applyPrefs(p) {
    this.prefs = { on: true, water: 0.8, wind: 0.7, fountain: 0.8, ...(p || {}) };
    const now = this.ctx.currentTime;
    this.bus.water.gain.setTargetAtTime(this.prefs.water, now, 0.1);
    this.bus.wind.gain.setTargetAtTime(this.prefs.wind * 0.9, now, 0.1);
    this.bus.fountain.gain.setTargetAtTime(this.prefs.fountain, now, 0.1);
    if (!this.prefs.on) this.master.gain.setTargetAtTime(0, now, 0.3);
  }

  /** Starts the looping layers (new source nodes on the same buffers, filters and gains). */
  start() {
    if (this.running) return;
    const now = this.ctx.currentTime;
    for (const s of this.sources) {
      const n = this.ctx.createBufferSource();
      n.buffer = s.buffer;
      n.loop = true;
      n.playbackRate.value = s.rate;
      n.connect(s.dest);
      n.start(now + 0.02, Math.random() * s.buffer.duration);
      s.node = n;
    }
    this.master.gain.cancelScheduledValues?.(now);
    this.master.gain.setValueAtTime(0, now);
    for (const e of this.water) e.nextWave = now + rnd(0.3, 2.5);
    this._nextGust = now + rnd(5, 12);
    this.running = true;
  }

  /** Fades out and stops the looping sources (no processing while indoors or switched off). */
  stop(fade = 0.4) {
    if (!this.running) return;
    const now = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(0, now, fade / 4);
    for (const s of this.sources) {
      try {
        s.node?.stop(now + fade + 0.05);
      } catch {}
      const n = s.node;
      if (n) n.onended = () => n.disconnect();
      s.node = null;
    }
    this.running = false;
  }

  dispose() {
    this.stop(0.2);
    setTimeout(() => {
      try {
        this.master.disconnect();
      } catch {}
    }, 400);
  }

  stats() {
    return { running: this.running, loops: this.sources.length, nodes: this.nodes, oneShots: this.oneShots, liveOneShots: this.liveOneShots, wind: +this.wind.toFixed(2), gust: +this.gust.toFixed(2) };
  }
}

/** Air absorption: far sounds lose their top end (a little beyond the distance roll-off). */
function airCut(d) {
  return Math.max(900, Math.min(18000, 18000 * Math.exp(-d / 38)));
}
