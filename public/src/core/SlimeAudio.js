/**
 * Slime sound (2.1): real slime recordings only.
 *
 * Seven recordings live in `audio/slime/` (Vite: `public/audio/slime/`). `audio/slime/manifest.json`
 * says where in each file the usable sounds are (cut by tools/audio/slices.py):
 *   squish  short wet squishes        -> pressing, poking
 *   squelch long thick squeezes       -> folding, kneading
 *   click   short sticky pops         -> sticky release, beads, a film tearing
 *   water   watery bursts             -> jiggly's bounce / wobble
 *   impact  a slap                    -> slime landing on the mat
 *   stream_sticky / stream_wet        -> continuous texture, read grain by grain while the hands move
 *
 * Nothing is synthesized: if the manifest or a file cannot be loaded, the sounds that need it stay
 * silent and `error` says which file failed (the slime panel shows it). There is no fallback sound.
 *
 * Playback follows the hands (see SlimeZone._audioState), never a timer:
 *   IDLE    nothing touches the slime -> every sound stops (20 ms fade)
 *   TOUCH   a finger rests on it -> one light contact sound; rubbing reads the texture stream
 *   PRESS   pressing -> a squish when the press starts and another each time it sinks deeper
 *   STRETCH drawing it out -> the texture stream is read as fast as the slime moves; it stops when
 *           the hand stops
 *   FOLD    the fold lands -> squelch + slap (from the simulation's fold event)
 *   RELEASE just let go -> one release sound
 * One-shots go through a shuffled list (each take once before any repeats, never the same twice in
 * a row); pitch and level follow how hard / fast the action is.
 */

const BASE = 'audio/slime/';

/**
 * Per slime: which recordings each action uses, the tone (low-pass) and playback speed.
 * cloud: fluffy — everything muffled and a little slower (soft, puffy); jiggly: elastic — watery
 * bounces and the wet "jello" stream, slightly faster.
 */
export const VOICES = {
  clear: { lp: 9000, rate: 1.0, touch: 'click', press: 'squish', poke: 'squish', fold: 'squelch', slap: 'impact', release: 'click', knead: 'squelch', stream: ['stream_sticky', 'stream_wet'], streamGain: 0.9 },
  butter: { lp: 2600, rate: 0.92, touch: null, press: 'squelch', poke: 'squish', fold: 'squelch', slap: 'impact', release: null, knead: 'squelch', stream: ['stream_wet'], streamGain: 0.8 },
  cloud: { lp: 2200, rate: 0.86, touch: null, press: 'squelch', poke: 'squish', fold: 'squelch', slap: 'squelch', release: null, knead: 'squelch', stream: ['stream_sticky'], streamGain: 1.1 },
  glitter: { lp: 7000, rate: 1.0, touch: 'click', press: 'squish', poke: 'squish', fold: 'squelch', slap: 'impact', release: 'squish', knead: 'squelch', stream: ['stream_wet'], streamGain: 0.9 },
  crunch: { lp: 9000, rate: 1.0, touch: 'click', press: 'squish', poke: 'click', fold: 'squelch', slap: 'impact', release: 'click', knead: 'squish', stream: ['stream_sticky'], streamGain: 1.4 },
  jiggly: { lp: 8000, rate: 1.08, touch: 'water', press: 'water', poke: 'water', fold: 'impact', slap: 'impact', release: 'water', knead: 'water', stream: ['stream_wet'], streamGain: 0.8 },
  chewy: { lp: 6000, rate: 0.95, touch: 'click', press: 'squish', poke: 'squish', fold: 'squelch', slap: 'impact', release: 'click', knead: 'squelch', stream: ['stream_sticky', 'stream_wet'], streamGain: 0.9 },
};

const GRAIN = 0.14; // stream grain length (s), 50 % overlap

export class SlimeAudio {
  constructor(sound) {
    this.sound = sound;
    this.ready = false;
    this.loading = false;
    this.error = null; // text for the panel when a file is missing / fails
    this.slices = {}; // category -> [{ buf, gain }]
    this.bags = {}; // category -> shuffled play order
    this.active = new Set();
    this.streams = {};
    this.state = 'IDLE';
    this.type = 'clear';
    this.voice = VOICES.clear;
    this.played = 0;
  }

  /** Start loading the recordings (once). Returns true when they are ready. */
  init() {
    const ctx = this.sound.ctx;
    if (this.ready || this.loading || this.loaded || !ctx) return this.ready; // loads once: a failure is reported, not retried every frame
    this.loading = true;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0.9;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.Q.value = 0.5;
    this.tone.frequency.value = this.voice.lp;
    this.bus.connect(this.tone).connect(this.sound.sfx);
    this.loaded = this._load(ctx).finally(() => {
      this.loading = false;
    });
    return false;
  }

  async _load(ctx) {
    const t0 = performance.now();
    const base = new URL(BASE, document.baseURI);
    let man;
    try {
      const r = await fetch(new URL('manifest.json', base));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      man = await r.json();
    } catch (e) {
      this._fail(`manifest.json (${e.message})`);
      return;
    }
    const failed = [];
    const wanted = new Set();
    for (const list of Object.values(man.slices || {})) for (const s of list) wanted.add(s.f);
    // all files fetched and decoded in parallel (decoding runs off the main thread); each one's slices
    // are copied out (mono) as soon as it is decoded, then the full file is let go (memory)
    await Promise.all(
      [...wanted].map(async (key) => {
        const file = man.files?.[key]?.src;
        try {
          if (!file) throw new Error('not in the manifest');
          const r = await fetch(new URL(file, base));
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const audio = await ctx.decodeAudioData(await r.arrayBuffer());
          for (const [cat, list] of Object.entries(man.slices)) {
            for (const s of list) {
              if (s.f !== key) continue;
              const buf = this._cut(ctx, audio, s.t0, s.t1, cat.startsWith('stream') ? 0.005 : 0.008);
              if (buf) (this.slices[cat] ||= []).push({ buf, gain: s.gain ?? 1 });
            }
          }
        } catch (e) {
          failed.push(`${file || key} (${e.message || e})`);
        }
      }),
    );
    for (const cat of Object.keys(this.slices)) this.bags[cat] = { order: [], last: -1 };
    this.loadMs = performance.now() - t0;
    if (failed.length) this._fail(failed.join(', '));
    this.ready = Object.keys(this.slices).length > 0;
  }

  _fail(what) {
    this.error = `슬라임 소리 파일을 불러오지 못했습니다: ${what}`;
    console.error(`[slime audio] ${this.error}`);
  }

  /** A mono copy of [t0, t1] with tiny fades (no clicks at the cut). */
  _cut(ctx, audio, t0, t1, fade) {
    const sr = audio.sampleRate;
    const a = Math.max(0, Math.floor(t0 * sr));
    const b = Math.min(audio.length, Math.floor(t1 * sr));
    if (b - a < sr * 0.02) return null;
    const out = ctx.createBuffer(1, b - a, sr);
    const o = out.getChannelData(0);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const d = audio.getChannelData(c);
      for (let i = a; i < b; i++) o[i - a] += d[i] / audio.numberOfChannels;
    }
    const f = Math.floor(fade * sr);
    for (let i = 0; i < f && i < o.length; i++) {
      const k = i / f;
      o[i] *= k;
      o[o.length - 1 - i] *= k;
    }
    return out;
  }

  setType(type) {
    this._stopStreams(0.02);
    this.type = type;
    this.voice = VOICES[type] || VOICES.clear;
    if (this.tone) this.tone.frequency.setTargetAtTime(this.voice.lp, this.sound.ctx.currentTime, 0.03);
  }

  /** Next take of a category: every take once (shuffled) before any repeats, never twice in a row. */
  _pick(cat) {
    const list = this.slices[cat];
    if (!list?.length) return null;
    const bag = (this.bags[cat] ||= { order: [], last: -1 });
    if (!bag.order.length) {
      bag.order = list.map((_, i) => i);
      for (let i = bag.order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag.order[i], bag.order[j]] = [bag.order[j], bag.order[i]];
      }
      if (bag.order.length > 1 && bag.order[bag.order.length - 1] === bag.last) bag.order.unshift(bag.order.pop());
    }
    const i = bag.order.pop();
    bag.last = i;
    return list[i];
  }

  /**
   * Play one take of a category. `amount` (0..1) is how hard / big the action is: it sets the level
   * and nudges the pitch (a harder press sounds a little lower and fuller).
   */
  play(cat, amount = 0.7, at = 0) {
    const ctx = this.sound.ctx;
    if (!this.ready || !ctx || !cat || this.active.size > 24) return false;
    const take = this._pick(cat);
    if (!take) return false;
    const a = Math.max(0.1, Math.min(1, amount));
    const src = ctx.createBufferSource();
    src.buffer = take.buf;
    src.playbackRate.value = this.voice.rate * (1.04 - a * 0.08);
    const g = ctx.createGain();
    g.gain.value = take.gain * (0.35 + 0.65 * a);
    src.connect(g).connect(this.bus);
    src.start(ctx.currentTime + at);
    const node = { src, g };
    this.active.add(node);
    this.played++;
    src.onended = () => {
      this.active.delete(node);
      g.disconnect();
    };
    return true;
  }

  /** Old name used by a few callers: a category or an action of the current slime. */
  grain(cat, gain = 0.5) {
    return this.play(this.slices[cat] ? cat : this.voice[cat] ?? 'click', gain);
  }

  /** Every sound stops (short fade, no click). */
  silence() {
    const ctx = this.sound.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const n of this.active) {
      try {
        n.g.gain.cancelScheduledValues(t);
        n.g.gain.setTargetAtTime(0, t, 0.006);
        n.src.stop(t + 0.04);
      } catch {
        /* already stopped */
      }
    }
    this._stopStreams(0.006);
  }

  /**
   * Called every frame with the hands' state (SlimeZone._audioState):
   * { state, speed (m/s of the held slime), pressure 0..1, rub 0..1, jiggle, air }.
   */
  update(dt, st) {
    if (!this.ready || dt <= 0) return;
    const prev = this.state;
    const s = st.state;
    const V = this.voice;
    const p = st.pressure || 0;
    if (s !== prev) {
      this.state = s;
      this.transitions = (this.transitions || 0) + 1;
      if (s === 'IDLE') this.silence();
      else if (s === 'TOUCH' && (prev === 'IDLE' || prev === 'RELEASE')) this.play(V.touch, 0.3);
      else if (s === 'PRESS') {
        this.play(V.press, 0.45 + 0.55 * Math.min(1, p));
        this._pressMark = p;
      } else if (s === 'RELEASE' && prev !== 'IDLE' && prev !== 'TOUCH') {
        this._stopStreams(0.012); // the contact sound ends at once
        this.play(V.release, 0.5);
      }
      if (s !== 'STRETCH' && s !== 'TOUCH' && s !== 'PRESS') this._stopStreams(0.012);
    }
    // pressing deeper: another squish each time the press sinks a step further
    if (s === 'PRESS' && p - (this._pressMark ?? p) > 0.22) {
      this._pressMark = p;
      this.play(V.press, 0.5 + 0.5 * p);
    }
    // texture: only while the slime is really drawn out / rubbed / worked by the hands
    let level = 0;
    if (s === 'STRETCH') level = Math.min(1, (st.speed || 0) * 4);
    else if (s === 'TOUCH') level = Math.min(1, st.rub || 0);
    else if (s === 'PRESS') level = Math.min(1, (st.speed || 0) * 3); // kneading / spreading hands
    this._stream(level, st.speed || 0);
  }

  /** Read the texture recording grain by grain; the read position moves with the hands. */
  _stream(level, speed) {
    const ctx = this.sound.ctx;
    const names = this.voice.stream || [];
    if (level < 0.03) {
      if (this._streaming) this._stopStreams(0.012);
      return;
    }
    this._streaming = true;
    const now = ctx.currentTime;
    names.forEach((name, k) => {
      const take = this.slices[name]?.[0];
      if (!take) return;
      const S = (this.streams[name] ||= { pos: Math.random() * take.buf.duration, next: 0, nodes: new Set() });
      if (S.next < now) S.next = now;
      const g = take.gain * this.voice.streamGain * level * (k === 0 ? 1 : 0.55);
      while (S.next < now + 0.06) {
        const src = ctx.createBufferSource();
        src.buffer = take.buf;
        src.playbackRate.value = this.voice.rate;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, S.next);
        env.gain.linearRampToValueAtTime(g, S.next + GRAIN * 0.5);
        env.gain.linearRampToValueAtTime(0, S.next + GRAIN);
        src.connect(env).connect(this.bus);
        if (S.pos + GRAIN > take.buf.duration) S.pos = 0;
        src.start(S.next, S.pos, GRAIN);
        const node = { src, g: env };
        S.nodes.add(node);
        this.played++;
        src.onended = () => {
          S.nodes.delete(node);
          env.disconnect();
        };
        // faster hands read through the recording faster: more of its events per second
        S.pos += GRAIN * 0.5 * (0.5 + Math.min(2.5, speed * 10));
        S.next += GRAIN * 0.5;
      }
    });
  }

  _stopStreams(tc = 0.012) {
    this._streaming = false;
    const ctx = this.sound.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const S of Object.values(this.streams)) {
      for (const n of S.nodes) {
        try {
          n.g.gain.cancelScheduledValues(t);
          n.g.gain.setTargetAtTime(0, t, tc);
          n.src.stop(t + tc * 6);
        } catch {
          /* already stopped */
        }
      }
      S.next = 0;
    }
  }

  get streamRunning() {
    return Object.values(this.streams).some((S) => S.nodes.size > 0);
  }

  // old names kept for the tests: there is no synthesized air / friction loop any more
  get frictionRunning() {
    return this.streamRunning;
  }

  get airRunning() {
    return false;
  }

  /** One-off moments the simulation reports (amount 0..1). */
  event(kind, amount = 0.7) {
    if (!this.ready) return;
    const V = this.voice;
    const a = Math.max(0.2, Math.min(1, amount));
    switch (kind) {
      case 'poke':
        this.play(V.poke, 0.6 + 0.4 * a);
        break;
      case 'fold': // the folded part lands
        this.play(V.fold, 0.5 + 0.5 * a);
        if (V.slap !== V.fold) this.play(V.slap, 0.35 * a, 0.02);
        break;
      case 'knead':
        this.play(V.knead, 0.5 + 0.4 * a);
        break;
      case 'scoop':
        this.play(V.fold, 0.5);
        break;
      case 'pop': // the bubble's film tears
        this.play(this.slices.click ? 'click' : V.poke, 0.5 + 0.4 * a);
        this.play(V.slap, 0.25 * a, 0.03);
        break;
      case 'drip':
        this.play(V.poke, 0.15);
        break;
      case 'flat':
        this.play(V.knead, 0.35);
        break;
      case 'snap': // the strand from the tub lets go
        this.play(V.release || V.poke, 0.3);
        break;
      default:
        break;
    }
  }

  stop() {
    this.state = 'IDLE';
    this.silence();
  }
}
