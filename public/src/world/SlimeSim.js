import * as THREE from 'three';
import { SLIME } from '../slimeConfig.js';

/**
 * 1.1 / 1.2: one slime on a desk tray — a 2.5D soft body drawn as a height field.
 *
 * Particles (x, z on the tray, plus a "lift" height for parts pulled up) carry
 * the slime's volume. Springs between neighbours give elasticity; their rest
 * lengths creep towards the current lengths (plasticity: the slime keeps a new
 * shape); over-stretched springs tear and particles that touch again re-link
 * (strands break, folds and kneading merge). A pressure term pushes particles
 * apart where the slime is thick, so it flows flat under its own weight, and
 * velocity damping is its viscosity. Loose bits are pulled back (cohesion).
 *
 * 1.2:
 *  - a full tub holds SLIME.particles; a scoop brings part of it out (the rest stays
 *    in the tub), putting it back merges everything into the tub again
 *  - fingers: grab (held part follows at the slime's own speed: chewy is slow),
 *    hold still to press (spreads, leaves a dent), tap to poke (small hole), rub
 *    (drags the surface along), two hands pull, fold over (a lifted flap lands on
 *    top as a layer that sinks in over time), knead. The fold / knead / pull
 *    buttons drive the same finger physics with a virtual hand — nothing is moved
 *    by a canned animation except the transfer in and out of the tub.
 *  - surface: dents, wrinkles where it was folded / kneaded / rubbed (a normal
 *    map scaled per vertex), thickness → transparency and colour depth
 *  - air bubbles inside (more get trapped by folding / kneading, they squeeze out
 *    of thin parts), glitter flakes and stars, crunch beads
 *  - 바풍 (slime bubble): a film cut out of the spread sheet, pinned on a ring,
 *    inflated with air; film thickness = film volume / bubble surface; it pops
 *    below the slime's limit and the film's particles fly off and re-merge.
 *
 * Tray-local frame: u along the desk (x), v towards the player (z), metres,
 * origin at the tray centre. Every mesh here is a child of `this.mesh`.
 */

const TAU = Math.PI * 2;
const ORDER = { air: 1, sheet: 2, film: 3 };

export class SlimeSim {
  constructor(type, spec, material, { flakeMat = null, beadMat = null, bubbleMat = null, filmMat = null, dropMat = null, tone = 1 } = {}) {
    this.type = type;
    this.spec = spec;
    const [gx, gz] = SLIME.grid;
    const { w, d } = SLIME.tray;
    this.gx = gx;
    this.gz = gz;
    this.w = w;
    this.d = d;
    this.dx = w / (gx - 1);
    this.dz = d / (gz - 1);
    this.R = SLIME.kernel;
    this.R2 = this.R * this.R;
    this.kNorm = 4 / (Math.PI * Math.pow(this.R, 8)); // 2D poly6: ∫K = 1
    const N = SLIME.particles;
    this.N = N;
    this.n = 0; // particles out of the tub
    this.vp = SLIME.volume / N; // m³ per particle
    this.vol = this.vp * spec.bulk; // height volume (airy slimes stand taller)
    // particles push apart closer than this: sets the resting thickness (more spread = thinner)
    this.restThickness = 0.0125 * (1 - 0.45 * spec.spread);
    this.rPress = Math.sqrt(this.vp / this.restThickness);
    const F = () => new Float32Array(N);
    this.px = F();
    this.pz = F();
    this.vx = F();
    this.vz = F();
    this.lift = F();
    this.lv = F(); // lift velocity
    this.grab = F(); // 0..1 grab weight (hand 0)
    this.grab2 = F(); // hand 1 (second finger / mirrored hand / virtual hand)
    this.gox = F(); // grab offsets
    this.goz = F();
    this.go2x = F();
    this.go2z = F();
    this.pv = F(); // 0..1 how much of the particle is drawn (fades in on a scoop)
    this.layer = F(); // 1 = lying on top of the slime after a fold (sinks in over `merge` s)
    this.crump = F(); // 0..1 wrinkles carried by the particle
    this.wdir = F(); // wrinkle ridge direction
    this.film = new Uint8Array(N); // part of the 바풍 film
    this.fluff = new Float32Array(N).fill(1); // cloud: air in it (pressed out < 1 < folded in)
    this.fib = new Float32Array(N * 3); // cloud: fibre direction (cos 2θ, sin 2θ) and strength per particle
    this.deg = new Uint8Array(N); // springs per particle (cohesion for loose bits)
    this.springs = []; // [i, j, rest]
    this.h = new Float32Array(gx * gz);
    this.lsum = new Float32Array(gx * gz);
    this.csum = new Float32Array(gx * gz);
    this.dent = new Float32Array(gx * gz); // press / poke dents: 0 none .. 1 through (negative = rim bulge)
    this.active = false;
    this.time = 0;
    this.stats = blankStats();
    this.events = []; // sound cues produced by the last step (read by SlimeZone)
    this.anim = null; // transfer in / out of the tub
    this.gest = null; // virtual-hand gesture (fold, knead, pull, place)
    this.bp = null; // 바풍
    this.rubLevel = 0;
    this.pressLevel = 0;
    this.linkDist = 2.3 * this.rPress * 0.95;
    this._rand = rng(91 + type.length * 7);
    this.maxDt = 0.05; // longest frame simulated in real time (tests on a software renderer raise it)

    // mesh: plane over the tray, y displaced per vertex
    const geo = new THREE.PlaneGeometry(w, d, gx - 1, gz - 1);
    geo.rotateX(-Math.PI / 2); // vertices row by row: z from -d/2 to +d/2, x from -w/2 to +w/2
    this.geo = geo;
    this.pos = geo.attributes.position;
    this.nrm = geo.attributes.normal;
    // per-vertex colour + alpha (thickness), wrinkle strength (scales the normal map)
    this.col = new THREE.BufferAttribute(new Float32Array(gx * gz * 4), 4);
    this.wrk = new THREE.BufferAttribute(new Float32Array(gx * gz), 1);
    geo.setAttribute('color', this.col);
    geo.setAttribute('wrinkle', this.wrk);
    if (spec.fibres) {
      // cloud: fibre direction (cos 2θ, sin 2θ) and how stretched (0..1) per vertex
      this.fibAttr = new THREE.BufferAttribute(new Float32Array(gx * gz * 3), 3);
      this.fibAttr.setUsage?.(THREE.DynamicDrawUsage);
      geo.setAttribute('fibre', this.fibAttr);
    }
    for (const a of [this.pos, this.nrm, this.col, this.wrk]) a.setUsage?.(THREE.DynamicDrawUsage);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.userData.noBatch = true;
    this.mesh.userData.dynamic = true;
    this.mesh.renderOrder = ORDER.sheet;
    // colours by thickness (linear): thin = paler, thick = deep
    const base = new THREE.Color(spec.color).multiplyScalar(tone); // tone: the room's albedo scale
    if (spec.thin.a0 < 0.5) {
      // see-through slime tints and darkens what is behind it (like coloured glass), it does not
      // whiten it: the colour blended over the mat is the slime's own, dimmed; deeper where thick
      this.cThin = base.clone().multiplyScalar(0.7);
      this.cThick = base.clone().multiplyScalar(0.42);
    } else {
      this.cThin = base.clone().lerp(new THREE.Color(0xffffff).multiplyScalar(tone), 0.45 - spec.thin.tint);
      this.cThick = base.clone().multiplyScalar(0.62 + 0.28 * spec.thin.a0);
    }

    // embedded bits that ride with the slime: glitter flakes + stars, crunch beads
    this.bits = null;
    const bitCount = spec.flakes || spec.beads || 0;
    if (bitCount) {
      const g = spec.flakes ? flakeGeometry() : new THREE.SphereGeometry(0.0034, 8, 6);
      const im = new THREE.InstancedMesh(g, spec.flakes ? flakeMat : beadMat, bitCount);
      im.frustumCulled = false;
      im.renderOrder = ORDER.air;
      const r = rng(7 + bitCount);
      const owner = new Uint16Array(bitCount);
      const ox = new Float32Array(bitCount);
      const oz = new Float32Array(bitCount);
      const fy = new Float32Array(bitCount);
      const size = new Float32Array(bitCount).fill(1);
      const rot = [];
      const col = new THREE.Color();
      for (let i = 0; i < bitCount; i++) {
        owner[i] = Math.floor(r() * N);
        const a = r() * TAU;
        const rr = Math.sqrt(r()) * this.R * 0.7;
        ox[i] = Math.cos(a) * rr;
        oz[i] = Math.sin(a) * rr;
        fy[i] = spec.beads ? 0.55 + r() * 0.5 : 0.25 + r() * 0.7;
        rot.push(new THREE.Euler(r() * TAU, r() * TAU, r() * TAU));
        if (spec.flakes) {
          // mixed glitter: gold, silver, pink, cyan, lilac and holographic (any hue), all sizes
          const pal = [0xffcf4a, 0xe9eef6, 0xff6fc0, 0x5fdcff, 0xb98cff];
          if (i % 6 === 5) col.setHSL(r(), 0.85, 0.66);
          else col.setHex(pal[i % 5]);
          col.multiplyScalar(0.85 + r() * 0.35);
          size[i] = 0.45 + Math.pow(r(), 2.2) * 1.9;
        } else col.setHSL([0.92, 0.12, 0.55, 0.33][i % 4], 0.65, 0.78);
        im.setColorAt(i, col);
      }
      this.bits = { mesh: im, owner, ox, oz, fy, rot, size };
      this.mesh.add(im);
    }
    // air bubbles: a few always, more trapped by folds / kneading
    this.air = null;
    if (spec.bubbles && bubbleMat) {
      const base = spec.bubbles;
      const max = base + 36;
      const im = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), bubbleMat, max);
      im.frustumCulled = false;
      im.renderOrder = ORDER.air;
      const r = rng(31 + base);
      const A = { mesh: im, base, max, owner: new Uint16Array(max), ox: new Float32Array(max), oz: new Float32Array(max), fy: new Float32Array(max), r: new Float32Array(max), life: new Float32Array(max) };
      for (let i = 0; i < max; i++) this._seedBubble(A, i, r, i < base ? 1 : 0, Math.floor(r() * N));
      // clusters: some bubbles sit next to each other
      for (let i = 1; i < base; i += 4) {
        A.owner[i] = A.owner[i - 1];
        A.ox[i] = A.ox[i - 1] + 0.004;
        A.oz[i] = A.oz[i - 1] + 0.002;
      }
      this.air = A;
      this.mesh.add(im);
    }
    // 바풍 film + burst droplets
    this.filmMesh = null;
    if (filmMat) {
      this.filmMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), filmMat);
      this.filmMesh.visible = false;
      this.filmMesh.renderOrder = ORDER.film;
      this.filmMesh.frustumCulled = false;
      this.mesh.add(this.filmMesh);
    }
    this.drops = null;
    if (dropMat) {
      const nDrop = 14; // a few fine droplets from the pop (they land and merge back)
      const im = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), dropMat, nDrop);
      im.frustumCulled = false;
      im.visible = false;
      im.renderOrder = ORDER.sheet;
      this.drops = { mesh: im, n: nDrop, p: new Float32Array(nDrop * 3), v: new Float32Array(nDrop * 3), r: new Float32Array(nDrop), t: 0, on: false, landed: new Uint8Array(nDrop) };
      this.mesh.add(im);
    }
  }

  _seedBubble(A, i, r, life, owner) {
    const a = r() * TAU;
    const rr = Math.sqrt(r()) * this.R * 0.8;
    A.owner[i] = owner;
    A.ox[i] = Math.cos(a) * rr;
    A.oz[i] = Math.sin(a) * rr;
    A.fy[i] = 0.25 + r() * 0.55;
    A.r[i] = 0.0006 + Math.pow(r(), 2.2) * 0.0024;
    A.life[i] = life;
  }

  get busy() {
    return !!(this.anim || this.gest);
  }

  /** Resting area (m²) of what is out: volume over the resting thickness. */
  restArea() {
    return (this.n * this.vp) / this.restThickness;
  }

  // ------------------------------------------------------------ tub transfer
  /**
   * Take `count` particles out of the tub: they appear at (u, v) (the tub side of
   * the tray) as a lifted lump and a virtual hand lays them on the tray at
   * (tu, tv), where they merge with what is already there.
   */
  scoop(count, u, v, tu, tv) {
    if (this.busy || this.n >= this.N) return 0;
    const n0 = this.n;
    const add = Math.min(count, this.N - n0);
    const rad = Math.sqrt((add * Math.pow(this.rPress * 0.95, 2)) / Math.PI) * 0.75;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let k = 0; k < add; k++) {
      const i = n0 + k;
      const r = rad * Math.sqrt((k + 0.5) / add);
      const a = k * golden;
      this.px[i] = u + Math.cos(a) * r;
      this.pz[i] = v + Math.sin(a) * r;
      this.vx[i] = this.vz[i] = this.lv[i] = this.grab[i] = this.grab2[i] = 0;
      this.lift[i] = 0.05;
      this.pv[i] = 0;
      this.layer[i] = 0;
      this.crump[i] = 0;
      this.wdir[i] = this._rand() * Math.PI;
      this.film[i] = 0;
    }
    this.n = n0 + add;
    // springs inside the new lump
    const L = 2.3 * rad * Math.sqrt(Math.PI / add) / 0.75;
    for (let i = n0; i < this.n; i++) {
      for (let j = i + 1; j < this.n; j++) {
        const d = Math.hypot(this.px[j] - this.px[i], this.pz[j] - this.pz[i]);
        if (d < L) { const r = Math.max(d / 0.75, this.rPress * 0.9); this.springs.push([i, j, r, r]); }
      }
    }
    // the virtual hand carries the lump to (tu, tv) and lets go
    const G = this.grab2;
    G.fill(0);
    for (let i = n0; i < this.n; i++) {
      G[i] = 1;
      this.go2x[i] = this.px[i] - u;
      this.go2z[i] = this.pz[i] - v;
    }
    this.hand2 = { u, v, u0: u, v0: v, liftMax: 0.05 };
    this.gest = {
      kind: 'place',
      t: 0,
      dur: 0.9,
      tick: (e) => {
        this.hand2.u = u + (tu - u) * e;
        this.hand2.v = v + (tv - v) * e;
        this.hand2.liftHold = 0.05 * (1 - e) + 0.004;
      },
      end: () => this.release(1),
    };
    this.events.push({ kind: 'scoop' });
    return add;
  }

  /** Everything back into the tub at (u, v); `done` when it is in. */
  returnTo(u, v, done) {
    this.release(0);
    this.release(1);
    this.gest = null;
    if (this.bp) this._endFilm(false);
    this.anim = { kind: 'return', t: 0, dur: 1.4, u, v, done };
  }

  // ------------------------------------------------------------ fingers
  /** Hand k (0 | 1) grabs the slime near (u, v). Returns true if it touched slime. */
  grabAt(k, u, v, radius = 0.045) {
    const G = k ? this.grab2 : this.grab;
    const ox = k ? this.go2x : this.gox;
    const oz = k ? this.go2z : this.goz;
    let any = false;
    G.fill(0);
    for (let i = 0; i < this.n; i++) {
      if (this.film[i]) continue;
      const dx = this.px[i] - u;
      const dz = this.pz[i] - v;
      const d = Math.hypot(dx, dz);
      const w = d < radius ? 1 - d / radius : 0;
      G[i] = w * w;
      ox[i] = dx;
      oz[i] = dz;
      if (w > 0) any = true;
    }
    this[k ? 'hand2' : 'hand'] = any ? { u, v, u0: u, v0: v } : null;
    if (any) this.stats.stretches++;
    return any;
  }

  moveHand(k, u, v) {
    const h = this[k ? 'hand2' : 'hand'];
    if (!h) return;
    h.u = u;
    h.v = v;
  }

  /** Let go: a part lifted over the slime lands on top of it as a layer (a fold). */
  release(k) {
    const G = k ? this.grab2 : this.grab;
    const hand = this[k ? 'hand2' : 'hand'];
    if (hand) {
      let flap = 0;
      for (let i = 0; i < this.n; i++) {
        if (!G[i] || (this.lift[i] < 0.012 && !hand.fold) || (hand.fold && G[i] < 0.25)) continue;
        if (this._under(i) > 1) {
          this.layer[i] = 1;
          this.crump[i] = Math.max(this.crump[i], 0.75);
          if (this.spec.airyFold) this.fluff[i] = Math.min(1 + this.spec.airyFold, this.fluff[i] + this.spec.airyFold);
          flap++;
        }
      }
      if (flap >= 4) {
        this.stats.folds++;
        this._trapAir(5 + Math.min(10, flap / 3));
        this._landing = { t: 0, n: flap };
      }
    }
    if (hand && (this.spec.ripple || 0) > 0) this.kick(hand.u, hand.v, 0.006, 0.04);
    if (hand) this.released = { t: this.time, u: hand.u, v: hand.v };
    G.fill(0);
    this[k ? 'hand2' : 'hand'] = null;
  }

  /** Particles lying (not lifted) under particle i. */
  _under(i) {
    let c = 0;
    const r2 = Math.pow(this.rPress * 1.3, 2);
    for (let j = 0; j < this.n; j++) {
      if (j === i || this.lift[j] > 0.01 || this.grab[j] || this.grab2[j]) continue;
      const dx = this.px[j] - this.px[i];
      const dz = this.pz[j] - this.pz[i];
      if (dx * dx + dz * dz < r2) c++;
    }
    return c;
  }

  /** A press at (u, v): pushes the slime aside, spreads it and leaves a dent. */
  press(u, v, strength = 1, radius = 0.05) {
    if (this._hitFilm(u, v)) return false;
    let hit = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.film[i]) continue;
      const dx = this.px[i] - u;
      const dz = this.pz[i] - v;
      const d = Math.hypot(dx, dz) + 1e-5;
      if (d > radius) continue;
      const f = (1 - d / radius) * strength;
      this.vx[i] += (dx / d) * f * 0.55;
      this.vz[i] += (dz / d) * f * 0.55;
      this.lv[i] -= f * 0.12;
      this.crump[i] = Math.min(1, this.crump[i] + f * 0.15);
      hit += f;
    }
    if (hit > 0.05) {
      this.pressAt = { u, v, t: this.time };
      this._squeezeAir(u, v, radius, 0.6 * strength);
      this.kick(u, v, -0.004 * strength, 0.03);
      this._dent(u, v, radius * 0.75, Math.min(0.7, 0.35 * strength));
      this.stats.presses++;
      this.events.push({ kind: 'squish', amount: Math.min(1, hit / 6) });
    }
    return hit > 0.05;
  }

  /** Holding a finger still on the slime: keeps pressing (it spreads out under it). */
  pressHold(u, v, dt, held) {
    if (this._hitFilm(u, v)) return 0;
    const radius = 0.03 + Math.min(0.025, held * 0.012);
    let hit = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.film[i]) continue;
      const dx = this.px[i] - u;
      const dz = this.pz[i] - v;
      const d = Math.hypot(dx, dz) + 1e-5;
      if (d > radius) continue;
      const f = (1 - d / radius) * dt;
      this.vx[i] += (dx / d) * f * 2.2;
      this.vz[i] += (dz / d) * f * 2.2;
      this.lv[i] -= f * 0.6;
      this.crump[i] = Math.min(1, this.crump[i] + f * 0.25);
      hit += f;
    }
    if (hit > 0) {
      this._dent(u, v, radius * 0.7, Math.min(0.85, 0.12 + held * 0.35), dt * 4);
      this._squeezeAir(u, v, radius, dt * 1.5);
      if (held < 0.4) this.kick(u, v, -0.006 * dt * 8, radius);
    }
    this.pressLevel = hit > 0 ? Math.min(1, 0.3 + held) : 0;
    return hit;
  }

  /** Cloud: pressing squeezes the air out of the slime under the finger (it gets flatter, then fluffs back). */
  _squeezeAir(u, v, radius, amount) {
    const c = this.spec.compress;
    if (!c) return;
    for (let i = 0; i < this.n; i++) {
      const d = Math.hypot(this.px[i] - u, this.pz[i] - v);
      if (d > radius) continue;
      this.fluff[i] = Math.max(1 - c, this.fluff[i] - amount * (1 - d / radius) * c);
    }
  }

  /** Surface waves (jiggly, a little in clear): a push of `amp` metres at (u, v) over radius r. */
  kick(u, v, amp, r) {
    const k = this.spec.ripple || 0;
    if (!k) return;
    const { gx, gz, dx, dz } = this;
    this.rpH ||= new Float32Array(gx * gz);
    this.rpV ||= new Float32Array(gx * gz);
    const x0 = -this.w / 2;
    const z0 = -this.d / 2;
    const c0 = Math.max(0, Math.floor((u - r - x0) / dx));
    const c1 = Math.min(gx - 1, Math.ceil((u + r - x0) / dx));
    const r0 = Math.max(0, Math.floor((v - r - z0) / dz));
    const r1 = Math.min(gz - 1, Math.ceil((v + r - z0) / dz));
    for (let rr = r0; rr <= r1; rr++) {
      for (let c = c0; c <= c1; c++) {
        const q = Math.hypot(x0 + c * dx - u, z0 + rr * dz - v) / r;
        if (q < 1) this.rpV[rr * gx + c] += amp * k * (1 - q * q) * 40;
      }
    }
    this.rippleEnergy = Math.min(1, (this.rippleEnergy || 0) + Math.abs(amp) * k * 120);
  }

  /** Damped wave equation on the grid, only inside the slime. */
  _ripples(dt) {
    const k = this.spec.ripple || 0;
    if (!k || !this.rpH) return;
    const { gx, gz, dx } = this;
    const H = this.rpH;
    const V = this.rpV;
    const p = this.pos.array;
    const c2 = 0.32 * 0.32; // wave speed (m/s)²
    const steps = Math.max(1, Math.ceil(dt / 0.006));
    const h = dt / steps;
    const damp = Math.exp(-h * (3.2 / Math.max(0.2, k)));
    let e = 0;
    for (let s = 0; s < steps; s++) {
      for (let r = 1; r < gz - 1; r++) {
        for (let c = 1; c < gx - 1; c++) {
          const i = r * gx + c;
          if (p[i * 3 + 1] < 0.0015) {
            V[i] = 0;
            H[i] *= 0.5;
            continue;
          }
          const lap = (H[i - 1] + H[i + 1] + H[i - gx] + H[i + gx] - 4 * H[i]) / (dx * dx);
          V[i] = (V[i] + c2 * lap * h - H[i] * 60 * h) * damp;
        }
      }
      for (let i = 0; i < H.length; i++) H[i] += V[i] * h;
    }
    for (let i = 0; i < H.length; i += 7) e += Math.abs(V[i]);
    this.rippleEnergy = Math.min(1, e * 0.08);
  }

  // ------------------------------------------------------------ air (바풍 without a button)
  /**
   * 1.4: air gets under the slime by itself. A thin sheet that a hand lifts / drags quickly, or that two
   * hands pull apart, draws air in under it; once enough is trapped it is a bubble (the film = the thin
   * sheet around that spot). With a bubble there, pulling the slime around it outwards (or lifting it)
   * keeps drawing air in; it leaks slowly; pressing on it lets the air out; a poke pops it.
   */
  _airIntake(dt) {
    if (!this.n || this.anim || this.gest?.kind === 'place') return;
    const A = SLIME.air;
    const thinMax = A.thin * this.spec.bulk;
    const hands = [];
    for (const k of [0, 1]) {
      const H = k ? this.hand2 : this.hand;
      if (!H || H.fold) continue;
      const G = k ? this.grab2 : this.grab;
      let su = 0;
      let sv = 0;
      let sl = 0;
      let w = 0;
      for (let i = 0; i < this.n; i++) {
        if (G[i] < 0.2) continue;
        su += this.px[i] * G[i];
        sv += this.pz[i] * G[i];
        sl += this.lift[i] * G[i];
        w += G[i];
      }
      if (!w) continue;
      const c = { u: su / w, v: sv / w, lift: sl / w };
      const last = H._last;
      const sp = last ? Math.hypot(c.u - last.u, c.v - last.v, c.lift - last.lift) / Math.max(1e-3, dt) : 0;
      H._last = c;
      H.speed = (H.speed || 0) * 0.6 + sp * 0.4; // how fast the slime held in this hand really moves (audio)
      hands.push({ c, sp, H });
    }
    const B = this.bp;
    if (B) {
      // pulling the slime around the bubble outwards / lifting it: more air in
      let add = 0;
      for (const { c, H } of hands) {
        const d = Math.hypot(c.u - B.u, c.v - B.v);
        if (d > B.a + 0.3) continue;
        const prev = H._lastR ?? d;
        const out = (d - prev) / Math.max(1e-3, dt);
        H._lastR = d;
        // pulling outwards, or lifting the sheet beside it, opens it up and draws air in
        const up = Math.max(0, (c.lift - (H._lastL ?? c.lift)) / Math.max(1e-3, dt));
        H._lastL = c.lift;
        if (out > 0 || up > 0) add += (Math.max(0, out) + up * 2) * A.intake * 2.4e-3 * (1 + Math.min(2, B.air / 0.0015));
      }
      B.inflow = add;
      B.air += add * dt;
      // a bubble nobody is pulling at loses air slowly through the film
      if (!add && !B.deflating) B.air = Math.max(0, B.air - B.air * A.leak * dt);
      return;
    }
    // 1.4.4: no bubble yet. Only the real move makes one: the slime is spread thin, BOTH hands lift
    // its edges off the mat (a tent of slime with air under it), then lay it down again / let go ->
    // the air is trapped. One hand dragging, poking, rubbing or kneading never makes a bubble.
    // a thin sheet lies between the two hands (some slime there, nowhere thick): returns where the
    // air goes (the slime point nearest the middle), or null
    const sheetBetween = (a, b) => {
      let slime = 0;
      let at = null;
      for (const k of [3, 2, 4, 1, 5]) {
        const f = k / 6;
        const u = a.u + (b.u - a.u) * f;
        const v = a.v + (b.v - a.v) * f;
        const t = this.heightAt(u, v);
        if (t > thinMax * 1.8) return null;
        if (t > 0.0012) {
          slime++;
          at ??= { u, v };
        }
      }
      return slime >= 2 ? at : null;
    };
    if (this.gest && this.gest.kind !== 'pull') {
      this._tent = null; // spreading / kneading / folding hands never trap air
      return;
    }
    if (hands.length === 2) {
      const [a, b] = hands;
      const lift = Math.min(a.c.lift, b.c.lift);
      const d = Math.hypot(a.c.u - b.c.u, a.c.v - b.c.v);
      const T = this._tent;
      const at = lift > 0.005 && d > 0.06 ? sheetBetween(a.c, b.c) : null;
      if (at) {
        // the air under the tent: about a quarter of lift x span² (clamped to what the sheet can hold)
        const air = Math.min(3e-4, 0.3 * lift * d * d * A.intake);
        this._tent = { u: at.u, v: at.v, air: Math.max(air, T?.air ?? 0), lift: Math.max(lift, T?.lift ?? 0) };
      } else if (T && lift < 0.0025) {
        this._layDown(); // both edges back on the mat while still held
      }
    } else if (this._tent) this._layDown(); // a hand let go: the lifted edge falls onto the mat
    this.airPending = null;
  }

  /** The lifted sheet has come down on the mat: the air under it is trapped as a 바풍 pocket. */
  _layDown() {
    const T = this._tent;
    this._tent = null;
    if (!T || T.air < SLIME.air.pocket) return;
    this.makePocket(T.u, T.v, { air: T.air, natural: true });
  }

  /** A quick finger poke: a small deep hole. Poking a 바풍 pops it. */
  poke(u, v) {
    if (this._hitFilm(u, v)) {
      this.burst();
      return 'pop';
    }
    let hit = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.film[i]) continue;
      const dx = this.px[i] - u;
      const dz = this.pz[i] - v;
      const d = Math.hypot(dx, dz) + 1e-5;
      if (d > 0.024) continue;
      const f = 1 - d / 0.024;
      this.vx[i] += (dx / d) * f * 0.3;
      this.vz[i] += (dz / d) * f * 0.3;
      hit += f;
    }
    if (!hit && !this.touches(u, v)) return null;
    this._dent(u, v, 0.011, 0.97);
    this.kick(u, v, -0.004, 0.015);
    this.pokeAt = { u, v, t: this.time };
    this.stats.pokes++;
    this.events.push({ kind: 'poke' });
    return 'poke';
  }

  /** A finger rubbing over the surface from (u, v) by (du, dv) in dt. */
  rub(u, v, du, dv, dt) {
    if (dt <= 0) return 0;
    const fu = du / dt;
    const fv = dv / dt;
    const sp = Math.hypot(fu, fv);
    let hit = 0;
    const r = 0.04;
    const ang = Math.atan2(dv, du) + Math.PI / 2; // ridges across the rub direction
    for (let i = 0; i < this.n; i++) {
      if (this.film[i]) continue;
      const dx = this.px[i] - u;
      const dz = this.pz[i] - v;
      const d = Math.hypot(dx, dz);
      if (d > r) continue;
      const w = 1 - d / r;
      const k = Math.min(1, w * 9 * dt);
      this.px[i] += du * w * 0.8; // the finger's friction drags the surface along
      this.pz[i] += dv * w * 0.8;
      this.vx[i] += (fu * 0.5 - this.vx[i]) * k;
      this.vz[i] += (fv * 0.5 - this.vz[i]) * k;
      this.lv[i] -= w * dt * 0.2;
      this.crump[i] = Math.min(1, this.crump[i] + w * Math.min(0.5, sp) * dt * 7);
      this.wdir[i] += (ang - this.wdir[i]) * Math.min(1, w * dt * 6);
      hit += w;
    }
    this.rubLevel = hit > 0 ? Math.min(1, sp * 3) : 0;
    if (hit > 0) this.stats.rubTime += Math.min(dt, 0.1);
    return hit;
  }

  _dent(u, v, r, depth, rate = 1) {
    const { gx, gz, dx, dz } = this;
    const x0 = -this.w / 2;
    const z0 = -this.d / 2;
    const R = r * 2.2;
    const c0 = Math.max(0, Math.floor((u - R - x0) / dx));
    const c1 = Math.min(gx - 1, Math.ceil((u + R - x0) / dx));
    const r0 = Math.max(0, Math.floor((v - R - z0) / dz));
    const r1 = Math.min(gz - 1, Math.ceil((v + R - z0) / dz));
    for (let rr = r0; rr <= r1; rr++) {
      for (let c = c0; c <= c1; c++) {
        const q = Math.hypot(x0 + c * dx - u, z0 + rr * dz - v) / r;
        // a hollow with a raised rim around it
        const target = q < 1 ? depth * (1 - q * q) : q < 2.2 ? -depth * 0.28 * Math.sin(((q - 1) / 1.2) * Math.PI) : 0;
        const idx = rr * gx + c;
        const cur = this.dent[idx];
        if (target > 0 ? target > cur : target < cur) this.dent[idx] = cur + (target - cur) * Math.min(1, rate);
      }
    }
  }

  // ------------------------------------------------------------ virtual-hand gestures
  /** Fold the slime over onto itself across its long axis (a virtual hand turns one half over). */
  fold() {
    if (this.bp && !this.busy) this.burst(); // folding over a bubble bursts it
    if (this.busy || this.bp || this.n < 8) return false;
    const c = this.centroid();
    const ax = this._mainAxis(c);
    let sMax = 0;
    for (let i = 0; i < this.n; i++) sMax = Math.max(sMax, (this.px[i] - c.u) * ax.x + (this.pz[i] - c.v) * ax.z);
    if (sMax < 0.02) return false;
    const G = this.grab2;
    G.fill(0);
    for (let i = 0; i < this.n; i++) {
      const s = (this.px[i] - c.u) * ax.x + (this.pz[i] - c.v) * ax.z;
      if (s <= 0) continue;
      G[i] = Math.min(1, s / (sMax * 0.35)); // the hinge bends, the far part is held
      this.go2x[i] = s; // distance from the fold line
      this.go2z[i] = (this.px[i] - c.u) * -ax.z + (this.pz[i] - c.v) * ax.x; // along the line
    }
    this.hand2 = { u: c.u, v: c.v, u0: c.u, v0: c.v, fold: { c, ax, theta: 0 } };
    this.gest = {
      kind: 'fold',
      t: 0,
      dur: 1.0,
      tick: (e) => {
        this.hand2.fold.theta = e * Math.PI * 0.94;
      },
      end: () => this.release(1),
    };
    return true;
  }

  /** Knead: four squeezes — grab a side, push it into the middle, press it flat. */
  knead() {
    if (this.bp && !this.busy) this.burst(); // squeezing a bubble bursts it
    if (this.busy || this.bp || this.n < 8) return false;
    this.stats.kneads++;
    const beats = 4;
    const per = 0.5;
    let beat = -1;
    let a = this._rand() * TAU;
    let from = null;
    let to = null;
    this.gest = {
      kind: 'knead',
      t: 0,
      dur: beats * per,
      tick: (e, t) => {
        const b = Math.min(beats - 1, Math.floor(t / per));
        const ph = (t - b * per) / per;
        if (b !== beat) {
          beat = b;
          this.release(1);
          const c = this.centroid();
          const reach = Math.max(0.03, this.span() * 0.32);
          a += 1.9;
          from = { u: c.u + Math.cos(a) * reach, v: c.v + Math.sin(a) * reach };
          to = { u: c.u - Math.cos(a) * reach * 0.2, v: c.v - Math.sin(a) * reach * 0.2 };
          this.grabAt(1, from.u, from.v, 0.055);
          this.stats.stretches = Math.max(0, this.stats.stretches - 1);
          if (this.hand2) this.hand2.liftMax = 0.025;
        }
        if (ph < 0.6) {
          const k = smooth(ph / 0.6);
          this.moveHand(1, from.u + (to.u - from.u) * k, from.v + (to.v - from.v) * k);
        } else if (this.hand2) {
          this.release(1);
          const c = this.centroid();
          for (let i = 0; i < this.n; i++) this.crump[i] = Math.min(1, this.crump[i] + 0.12);
          this.press(c.u, c.v, 1.1, 0.06);
          this.stats.presses = Math.max(0, this.stats.presses - 1);
          this._trapAir(3);
          this.events.push({ kind: 'knead', amount: 0.8 });
        }
      },
      end: () => this.release(1),
    };
    return true;
  }

  /** Spread it flat and wide (for a 바풍): palms push the slime out from the middle, four strokes. */
  spreadOut() {
    if (this.bp && !this.busy) this.burst();
    if (this.busy || this.bp || this.n < 8) return false;
    const c0 = this.centroid();
    const ax = this._mainAxis(c0);
    const dirs = [
      [-ax.z, ax.x], [ax.z, -ax.x], [ax.x, ax.z], [-ax.x, -ax.z],
      [-ax.z + ax.x, ax.x + ax.z], [ax.z - ax.x, -ax.x - ax.z],
    ];
    const per = 0.4;
    let last = null;
    this.gest = {
      kind: 'spread',
      c0,
      t: 0,
      dur: dirs.length * per,
      tick: (e, t) => {
        const b = Math.min(dirs.length - 1, Math.floor(t / per));
        const k = smooth(Math.min(1, (t - b * per) / (per * 0.85)));
        const [dx, dz] = dirs[b];
        const l = Math.hypot(dx, dz);
        const reach = 0.04 + this.span() * 0.18;
        const u = c0.u + (dx / l) * (0.01 + reach * k);
        const v = c0.v + (dz / l) * (0.01 + reach * k);
        if (last && last.b === b) this._palm(last.u, last.v, u - last.u, v - last.v);
        last = { b, u, v };
        this.pressLevel = 0.6;
      },
    };
    this.stats.spreads++;
    this.events.push({ kind: 'spread' });
    return true;
  }

  /** A flat palm pushing the slime along (wide, gentle rub that thins it out). */
  _palm(u, v, du, dv) {
    const r = 0.06;
    this.palmAt = { u, v, t: this.time, cu: this.gest?.c0?.u ?? u, cv: this.gest?.c0?.v ?? v };
    this._palmed ||= new Uint8Array(this.N);
    for (let i = 0; i < this.n; i++) {
      if (this.film[i]) continue;
      const d = Math.hypot(this.px[i] - u, this.pz[i] - v);
      if (d > r) continue;
      const w = 1 - d / r;
      this.px[i] += du * w * 0.8;
      this.pz[i] += dv * w * 0.8;
      this.lv[i] -= w * 0.02;
      this.crump[i] = Math.min(1, this.crump[i] + w * 0.04);
      this._palmed[i] = 1;
    }
    // under the pressure of a palm the slime yields: the bonds it stretched keep their new length
    for (const sp of this.springs) {
      if (!this._palmed[sp[0]] && !this._palmed[sp[1]]) continue;
      const d = Math.hypot(this.px[sp[1]] - this.px[sp[0]], this.pz[sp[1]] - this.pz[sp[0]]);
      if (d > sp[2]) sp[2] += (d - sp[2]) * 0.45;
    }
    this._palmed.fill(0);
    this._dent(u, v, 0.03, 0.15, 0.3);
  }

  /** Both hands take the two ends and pull them apart. */
  pullApart(across = 'auto') {
    if (this.busy || this.n < 6) return false; // with a bubble: pulling the sheet outwards draws more air in
    const c = this.centroid();
    let ax = this._mainAxis(c);
    if (across === true || (across === 'auto' && this._aspect(c, ax) > 1.6)) ax = { x: -ax.z, z: ax.x };
    let sMin = 0;
    let sMax = 0;
    for (let i = 0; i < this.n; i++) {
      const s = (this.px[i] - c.u) * ax.x + (this.pz[i] - c.v) * ax.z;
      sMin = Math.min(sMin, s);
      sMax = Math.max(sMax, s);
    }
    const reach = (sMax - sMin) * 0.3;
    const a = { u: c.u + ax.x * (sMin + reach * 0.5), v: c.v + ax.z * (sMin + reach * 0.5) };
    const b = { u: c.u + ax.x * (sMax - reach * 0.5), v: c.v + ax.z * (sMax - reach * 0.5) };
    this.grabAt(0, a.u, a.v, reach + 0.01);
    this.grabAt(1, b.u, b.v, reach + 0.01);
    this.gest = {
      kind: 'pull',
      t: 0,
      dur: 1.6,
      tick: (e) => {
        const off = 0.12 * Math.sin(Math.min(1, e * 1.2) * Math.PI * 0.5);
        this.moveHand(0, a.u - ax.x * off, a.v - ax.z * off);
        this.moveHand(1, b.u + ax.x * off, b.v + ax.z * off);
      },
      end: () => {
        this.release(0);
        this.release(1);
      },
    };
    return true;
  }

  /** Length / width of the slime along axis ax. */
  _aspect(c, ax) {
    let a = 0;
    let b = 0;
    for (let i = 0; i < this.n; i++) {
      const x = this.px[i] - c.u;
      const z = this.pz[i] - c.v;
      a = Math.max(a, Math.abs(x * ax.x + z * ax.z));
      b = Math.max(b, Math.abs(-x * ax.z + z * ax.x));
    }
    return a / Math.max(1e-3, b);
  }

  _mainAxis(c) {
    let sxx = 0;
    let szz = 0;
    let sxz = 0;
    for (let i = 0; i < this.n; i++) {
      const x = this.px[i] - c.u;
      const z = this.pz[i] - c.v;
      sxx += x * x;
      szz += z * z;
      sxz += x * z;
    }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    return { x: Math.cos(ang), z: Math.sin(ang) };
  }

  _trapAir(count) {
    const A = this.air;
    if (!A || !this.n) return;
    let made = 0;
    for (let i = A.base; i < A.max && made < count; i++) {
      if (A.life[i] > 0.05) continue;
      this._seedBubble(A, i, this._rand, 1, Math.floor(this._rand() * this.n));
      made++;
    }
  }

  // ------------------------------------------------------------ 바풍 (slime bubble)
  /** How far the slime is spread: area covered / resting area. */
  spreadRatio() {
    if (!this.n) return 0;
    return this.area() / (this.restArea() * 0.75);
  }

  /** Area covered by slime thicker than 1.2 mm (m²), from the last mesh update. */
  area() {
    let c = 0;
    const p = this.pos.array;
    for (let i = 0; i < this.gx * this.gz; i++) if (p[i * 3 + 1] > 0.0012) c++;
    return c * this.dx * this.dz;
  }

  /** Make the air pocket at (u, v): the sheet around it becomes the bubble film. */
  makePocket(u, v, opts = {}) {
    const natural = !!opts.natural;
    if (this.bp || !this.n || this.anim || (this.busy && !(natural && this.gest?.kind !== 'fold' && this.gest?.kind !== 'knead'))) return 'busy';
    if (!this.touches(u, v)) return 'edge';
    // air only stays under a thin sheet (a thick lump just closes over it)
    if (this.heightAt(u, v) > SLIME.air.thin * this.spec.bulk * 1.8) return 'thick';
    // the film: the sheet within `film` of the pocket (a little wider on a thin sheet, so there is
    // enough slime for a bubble), cut where the sheet ends
    const lying = [];
    for (let i = 0; i < this.n; i++) if (this.lift[i] <= (natural ? 0.03 : 0.01) && this.layer[i] < 0.5) lying.push(i);
    let rf = this.spec.bapung.film;
    let members = [];
    for (let grow = 0; grow < 4; grow++) {
      members = lying.filter((i) => Math.hypot(this.px[i] - u, this.pz[i] - v) < rf);
      if (members.length >= 16) break;
      rf *= 1.12;
    }
    // slime must remain around it to hold the film's edge
    let around = 0;
    for (const i of lying) {
      const d = Math.hypot(this.px[i] - u, this.pz[i] - v);
      if (d >= rf && d < rf + 0.06) around++;
    }
    if (members.length < 10 || around < 4) return 'edge';
    const a0 = rf * 0.72;
    const ring = new Float32Array(this.N * 2);
    for (const i of members) {
      this.film[i] = 1;
      let ddx = this.px[i] - u;
      let ddz = this.pz[i] - v;
      let d = Math.hypot(ddx, ddz);
      if (d < 1e-4) {
        const a = this._rand() * TAU;
        ddx = Math.cos(a);
        ddz = Math.sin(a);
        d = 1;
      }
      ring[i * 2] = ddx / d;
      ring[i * 2 + 1] = ddz / d;
      this.grab[i] = this.grab2[i] = 0;
    }
    const Vm = members.length * this.vp;
    this.bp = {
      u, v, a0, a: a0, ring, members, Vm,
      air: Math.max(2e-6, opts.air || 0), R: a0, H: 0.002, inflow: 0, c: 0, t: Infinity, D: 0, maxD: 0,
      burstAt: this.spec.bapung.burst * 1e-3 * (0.85 + this._rand() * 0.3),
      blowing: 0, deflating: 0, edge: false, still: 0, success: false, wob: 0, wobT: 0,
      started: this.time,
    };
    this.stats.bapungTries++;
    this.events.push({ kind: 'pocket' });
    return 'ok';
  }

  /** Best spot for the air pocket: where the most sheet lies around (null if none). */
  bestPocket() {
    if (!this.n) return null;
    const rf = this.spec.bapung.film;
    const rf2 = rf * rf;
    const ring2 = Math.pow(rf + 0.06, 2);
    const p = this.pos.array;
    let best = null;
    let bestN = 0;
    for (let r = 2; r < this.gz - 2; r += 2) {
      for (let c = 2; c < this.gx - 2; c += 2) {
        if (p[(r * this.gx + c) * 3 + 1] < 0.0015) continue;
        const u = -this.w / 2 + c * this.dx;
        const v = -this.d / 2 + r * this.dz;
        let m = 0;
        let a = 0;
        for (let i = 0; i < this.n; i++) {
          if (this.lift[i] > 0.01) continue;
          const d2 = (this.px[i] - u) ** 2 + (this.pz[i] - v) ** 2;
          if (d2 < rf2) m++;
          else if (d2 < ring2) a++;
        }
        if (a >= 4 && m > bestN) {
          bestN = m;
          best = { u, v, members: m };
        }
      }
    }
    return best;
  }

  /** Is (u, v) on the bubble (inside its base, seen from above)? */
  _hitFilm(u, v) {
    const B = this.bp;
    if (!B || B.H < 0.004) return false;
    return Math.hypot(u - B.u, v - B.v) < Math.max(B.a, B.H > B.R ? B.R : B.a) * 0.95;
  }

  /** Is (u, v) on the band around the bubble's base where a finger holds the film edge? */
  onFilmEdge(u, v) {
    const B = this.bp;
    if (!B) return false;
    const d = Math.hypot(u - B.u, v - B.v);
    return Math.abs(d - B.a) < 0.03 || (B.H < 0.01 && d < B.a + 0.03);
  }

  /** Blow (rate 0..1) while a finger holds the edge; negative deflates. */
  setBlow(level) {
    const B = this.bp;
    if (!B) return;
    B.blowing = Math.max(0, level);
    B.deflating = Math.max(0, -level);
  }

  burst() {
    const B = this.bp;
    if (!B) return;
    const D = B.D;
    this.events.push({ kind: 'pop', size: D });
    this.stats.bapungBursts++;
    this.stats.bapungMax = Math.max(this.stats.bapungMax, D);
    this.lastBapung = { result: 'burst', D, H: B.H, time: this.time };
    // 1.3: the film splits and its slime falls back as one sheet: it is lifted over the hole where the
    // bubble was, flops down over it with a little outward splash and joins the rest (no bits flying off)
    for (const i of B.members) {
      const dx = B.ring[i * 2];
      const dz = B.ring[i * 2 + 1];
      const k = this._rand();
      // spread the film's slime over the base disc (it was all on the ring)
      const r = B.a * (0.25 + 0.75 * Math.sqrt(k));
      this.px[i] = B.u + dx * r;
      this.pz[i] = B.v + dz * r;
      this.vx[i] = dx * (0.12 + D * 0.5);
      this.vz[i] = dz * (0.12 + D * 0.5);
      this.lift[i] = Math.min(0.05, B.H * 0.25) * (0.6 + 0.4 * k);
      this.lv[i] = 0;
      this.pv[i] = 1;
      this.crump[i] = 1;
      this.layer[i] = 0;
    }
    this._spray(B);
    this._endFilm(true);
  }

  _endFilm(popped) {
    const B = this.bp;
    if (!B) return;
    for (const i of B.members) {
      this.film[i] = 0;
      if (!popped) this.pv[i] = Math.max(this.pv[i], 0.4);
    }
    if (this.filmMesh) this.filmMesh.visible = false;
    this.bp = null;
  }

  _spray(B) {
    const D = this.drops;
    if (!D) return;
    D.on = true;
    D.t = 0;
    D.mesh.visible = true;
    const r = this._rand;
    for (let k = 0; k < D.n; k++) {
      // from a point on the film, outwards and up
      const th = r() * TAU;
      const ph = Math.acos(1 - r() * 1.2);
      const sx = Math.sin(ph) * Math.cos(th);
      const sy = Math.cos(ph);
      const sz = Math.sin(ph) * Math.sin(th);
      D.p[k * 3] = B.u + sx * B.R;
      D.p[k * 3 + 1] = Math.max(0.004, B.c + sy * B.R);
      D.p[k * 3 + 2] = B.v + sz * B.R;
      const sp = 0.3 + r() * 0.6;
      D.v[k * 3] = sx * sp;
      D.v[k * 3 + 1] = 0.25 + sy * sp * 0.6;
      D.v[k * 3 + 2] = sz * sp;
      D.r[k] = 0.0012 + r() * 0.0022;
      D.landed[k] = 0;
    }
  }

  _bubbleStep(dt) {
    const B = this.bp;
    if (!B) return;
    const S = this.spec;
    const before = B.air;
    // air in (holding the edge and blowing) / out (pressing on it)
    const rate = S.bapung.air * 1e-6;
    if (B.blowing && B.edge) B.air += rate * B.blowing * dt * (1 + Math.min(2, B.air / 0.0015));
    if (B.deflating) B.air = Math.max(0, B.air - rate * 1.6 * B.deflating * dt * (1 + B.air / 0.001));
    // base ring opens a little as the bubble grows (pulls the sheet around it outwards)
    const a = B.a0 * (1 + 0.22 * Math.min(1, B.air / 0.0012));
    B.a += (a - B.a) * Math.min(1, dt * 3);
    // sphere through the base circle with that much air above the sheet: H³ + 3a²H − 6V/π = 0
    const p = 3 * B.a * B.a;
    const q = (-6 * B.air) / Math.PI;
    const disc = Math.sqrt((q * q) / 4 + (p * p * p) / 27);
    const H = Math.cbrt(-q / 2 + disc) + Math.cbrt(-q / 2 - disc);
    B.H += (H - B.H) * Math.min(1, dt * 8); // the film lags a little: it swells, not jumps
    B.R = (B.a * B.a + B.H * B.H) / (2 * Math.max(1e-5, B.H));
    B.c = B.H - B.R;
    const area = 2 * Math.PI * B.R * B.H; // film surface
    B.t = B.Vm / Math.max(1e-6, area);
    B.D = B.H > B.R ? 2 * B.R : 2 * B.a;
    B.maxD = Math.max(B.maxD, B.D);
    B.grow = (B.air - before) / Math.max(1e-4, dt);
    // close to its limit the film trembles; past it, it pops
    const risk = B.burstAt / Math.max(1e-7, B.t);
    B.risk = risk;
    B.wob += ((risk > 0.7 ? (risk - 0.7) * 2.2 : 0) + Math.min(0.4, Math.abs(B.grow) * 400) - B.wob) * Math.min(1, dt * 4);
    B.wobT += dt * (6 + risk * 10);
    if (B.t < B.burstAt && B.H > 0.01) {
      this.burst();
      return;
    }
    // a big enough round bubble that is held (no blowing, no pressing) counts as made
    const round = B.H > B.a * 0.75;
    if (!B.blowing && !B.deflating && !(B.inflow > 2e-5) && round && B.D >= SLIME.bapung.minDiameter) {
      B.still += dt;
      if (B.still >= SLIME.bapung.hold && (!B.success || B.D > B.success + 0.005)) {
        const first = !B.success;
        B.success = B.D;
        this.stats.bapungBest = Math.max(this.stats.bapungBest, B.D);
        if (first) this.stats.bapungSuccess++;
        this.lastBapung = { result: 'success', D: B.D, H: B.H, time: this.time };
        this.events.push({ kind: 'bapung', size: B.D, first });
      }
    } else B.still = 0;
    // all the air out: the film becomes part of the sheet again
    if (B.air <= 0 && B.deflating) {
      this.events.push({ kind: 'flat' });
      this._endFilm(false);
    }
  }

  _dropsStep(dt) {
    const D = this.drops;
    if (!D || !D.on) return;
    D.t += dt;
    let alive = 0;
    for (let k = 0; k < D.n; k++) {
      const o = k * 3;
      if (!D.landed[k]) {
        D.v[o + 1] -= 9.8 * dt;
        D.p[o] += D.v[o] * dt;
        D.p[o + 1] += D.v[o + 1] * dt;
        D.p[o + 2] += D.v[o + 2] * dt;
        const hw = this.w / 2;
        const hd = this.d / 2;
        D.p[o] = Math.max(-hw, Math.min(hw, D.p[o]));
        D.p[o + 2] = Math.max(-hd, Math.min(hd, D.p[o + 2]));
        if (D.p[o + 1] <= D.r[k] * 0.4) {
          D.p[o + 1] = D.r[k] * 0.4;
          D.landed[k] = 1;
          if (k % 5 === 0) this.events.push({ kind: 'drip' });
        }
        alive++;
      } else {
        // a landed drop creeps back into the slime and merges
        D.r[k] *= Math.exp(-dt * 1.6);
        if (D.r[k] > 0.0006) alive++;
      }
    }
    if (!alive || D.t > 4) {
      D.on = false;
      D.mesh.visible = false;
    }
  }

  // ------------------------------------------------------------ queries
  /** Distance from (u, v) to the nearest particle. */
  nearest(u, v) {
    let best = Infinity;
    for (let i = 0; i < this.n; i++) best = Math.min(best, Math.hypot(this.px[i] - u, this.pz[i] - v));
    return best;
  }

  centroid() {
    let u = 0;
    let v = 0;
    const n = Math.max(1, this.n);
    for (let i = 0; i < this.n; i++) {
      u += this.px[i];
      v += this.pz[i];
    }
    return { u: u / n, v: v / n };
  }

  /** Width of the slime's bounding box diagonal (m). */
  span() {
    if (!this.n) return 0;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < this.n; i++) {
      minU = Math.min(minU, this.px[i]);
      maxU = Math.max(maxU, this.px[i]);
      minV = Math.min(minV, this.pz[i]);
      maxV = Math.max(maxV, this.pz[i]);
    }
    return Math.hypot(maxU - minU, maxV - minV);
  }

  // ------------------------------------------------------------ simulation
  step(frameDt) {
    if (!this.active) return;
    // simulated time: real time down to 20 fps (more substeps on a slow frame), slow motion below that;
    // gestures, the bubble and every slow process run on the same clock as the particles
    const dt = Math.min(frameDt, this.maxDt);
    this.time += dt;
    if (this.n) this.stats.seconds += dt;
    const S = this.spec;
    const sub = Math.max(SLIME.substeps, Math.ceil(dt * 120 - 1e-6));
    const h = dt / sub;
    this._gesture(dt);
    for (let s = 0; s < sub; s++) this._substep(h, S);
    this._anim(dt);
    this._airIntake(dt);
    this._bubbleStep(dt);
    this._dropsStep(dt);
    this._ripples(dt);
    // slow processes: layers sink in, wrinkles relax, dents fill, trapped air escapes, scooped slime fades in
    const kL = dt / S.merge;
    const kC = Math.exp(-dt / S.smooth);
    for (let i = 0; i < this.n; i++) {
      if (this.layer[i] > 0 && this.lift[i] < 0.01) this.layer[i] = Math.max(0, this.layer[i] - kL);
      this.crump[i] *= kC;
      if (!this.film[i] && this.pv[i] < 1 && !(this.anim && this.anim.kind === 'return')) this.pv[i] = Math.min(1, this.pv[i] + dt * 2);
      if (this.film[i]) this.pv[i] += (0.32 - this.pv[i]) * Math.min(1, dt * 3);
      // cloud: squeezed-out air comes back slowly (it fluffs up), air folded in escapes slowly
      if (this.fluff[i] !== 1) this.fluff[i] += (1 - this.fluff[i]) * Math.min(1, dt / (this.fluff[i] < 1 ? S.recover : 18));
    }
    const kD = Math.exp(-dt / S.recover);
    for (let i = 0; i < this.dent.length; i++) if (this.dent[i]) this.dent[i] = Math.abs(this.dent[i]) < 1e-3 ? 0 : this.dent[i] * kD;
    if (this.air) for (let i = this.air.base; i < this.air.max; i++) if (this.air.life[i] > 0) this.air.life[i] = Math.max(0, this.air.life[i] - dt / 25);
    // the folded-over flap lands: a slap
    if (this._landing) {
      this._landing.t += dt;
      if (this._landing.t > 0.18) {
        this.events.push({ kind: 'fold', amount: Math.min(1, this._landing.n / 30) });
        this._landing = null;
      }
    }
    const span = this.span();
    if (span > this.stats.maxStretch) this.stats.maxStretch = span;
    this.rubLevel *= Math.exp(-dt * 8);
    this.pressLevel *= Math.exp(-dt * 8);
  }

  _gesture(dt) {
    const G = this.gest;
    if (!G) return;
    G.t += dt;
    const k = Math.min(1, G.t / G.dur);
    G.tick(smooth(k), G.t);
    if (k >= 1) {
      this.gest = null;
      G.end?.();
    }
  }

  _substep(h, S) {
    const n = this.n;
    if (!n) return;
    const { px, pz, vx, vz, lift, lv, layer } = this;
    const ax = (this._ax ||= new Float32Array(this.N));
    const az = (this._az ||= new Float32Array(this.N));
    const al = (this._al ||= new Float32Array(this.N));
    ax.fill(0);
    az.fill(0);
    al.fill(0);
    this.deg.fill(0);
    // springs: elasticity and plasticity. 1.3: they never tear — the slime stays one connected mass;
    // a pulled part gets long and thin instead of breaking into bits
    let flow = 0;
    const rMin = this.rPress * 0.9;
    const sp = this.springs;
    const kPl = Math.min(1, S.plastic * h);
    const mem = Math.min(1, (S.memory || 0) * h * 4);
    for (let s = 0; s < sp.length; s++) {
      const spring = sp[s];
      const i = spring[0];
      const j = spring[1];
      const dx = px[j] - px[i];
      const dz = pz[j] - pz[i];
      const d = Math.hypot(dx, dz) + 1e-6;
      // very long strands stiffen a little (they thin out but hold together)
      const over = d / spring[2];
      const f = S.spring * (d - spring[2]) * (over > 2.5 ? 1 + (over - 2.5) * 0.6 : 1);
      const fx = (dx / d) * f;
      const fz = (dz / d) * f;
      ax[i] += fx;
      az[i] += fz;
      ax[j] -= fx;
      az[j] -= fz;
      // lifted parts pull their neighbours up a little and sag together
      const dl = (lift[j] - lift[i]) * S.spring * 0.45;
      al[i] += dl;
      al[j] -= dl;
      // plastic: a stretched bond keeps its new length; squeezing is not remembered (thick parts flow out)
      const grow = (d - spring[2]) * kPl;
      if (grow > 0) flow += grow;
      spring[2] = Math.max(rMin, spring[2] + grow);
      // shape memory (jiggly): the bond creeps back to the length it was made with — it springs back
      if (mem) spring[2] += (spring[3] - spring[2]) * mem;
      this.deg[i]++;
      this.deg[j]++;
    }
    this.flow = (this.flow || 0) + flow; // read (and reset) by the sound: how fast it is being stretched
    // pressure (keeps particles apart, spreads thick parts). A flap in the air passes over the
    // slime, and a folded-over layer lies on top of it (weak push between layers).
    const R = this.rPress;
    const R2 = R * R;
    const Rs = R * 1.9; // viscosity / cohesion neighbourhood
    const Rs2 = Rs * Rs;
    const P = 2.5 + 6 * S.spread;
    const xv = (this._xv ||= new Float32Array(this.N * 3));
    xv.fill(0, 0, n * 3);
    let crunch = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = px[j] - px[i];
        if (dx > Rs || dx < -Rs) continue;
        const dz = pz[j] - pz[i];
        const d2 = dx * dx + dz * dz;
        if (d2 >= Rs2) continue;
        const d = Math.sqrt(d2) + 1e-6;
        const sameLayer = Math.abs(layer[i] - layer[j]) <= 0.35 && Math.abs(lift[i] - lift[j]) < 0.008;
        // viscosity (XSPH): each particle takes on part of its neighbours' motion
        if (sameLayer) {
          const wv = 1 - d / Rs;
          xv[i * 3] += (vx[j] - vx[i]) * wv;
          xv[i * 3 + 1] += (vz[j] - vz[i]) * wv;
          xv[i * 3 + 2] += wv;
          xv[j * 3] += (vx[i] - vx[j]) * wv;
          xv[j * 3 + 1] += (vz[i] - vz[j]) * wv;
          xv[j * 3 + 2] += wv;
        }
        if (d2 >= R2) continue;
        const q = 1 - d / R;
        let f = q * q * (1 + 2 * q) * P;
        const dLift = Math.abs(lift[i] - lift[j]);
        if (dLift > 0.004) f *= Math.max(0.05, 1 - (dLift - 0.004) / 0.008);
        if (Math.abs(layer[i] - layer[j]) > 0.35) f *= 0.15;
        ax[i] -= (dx / d) * f;
        az[i] -= (dz / d) * f;
        ax[j] += (dx / d) * f;
        az[j] += (dz / d) * f;
        if (q > 0.72) {
          crunch += q - 0.72;
          // hard squeezed (kneading, pushing together): wrinkles
          if (q > 0.82) {
            // only while it is being moved: a slime resting under its own weight is smooth
            const mv = Math.min(1, (Math.abs(vx[i]) + Math.abs(vz[i]) + Math.abs(vx[j]) + Math.abs(vz[j])) * 12);
            this.crump[i] = Math.min(1, this.crump[i] + (q - 0.82) * h * 3 * mv);
            this.crump[j] = Math.min(1, this.crump[j] + (q - 0.82) * h * 3 * mv);
          }
        }
      }
    }
    const xs = Math.min(0.5, (S.xsph ?? 0.35) * h * 60);
    for (let i = 0; i < n; i++) {
      const wsum = xv[i * 3 + 2];
      if (wsum <= 0) continue;
      vx[i] += (xv[i * 3] / wsum) * xs;
      vz[i] += (xv[i * 3 + 1] / wsum) * xs;
    }
    // cohesion: a loose bit (few bonds) is drawn back to the slime near it
    const coh = S.cohesion;
    for (let i = 0; i < n; i++) {
      if (this.deg[i] > 2 || this.film[i]) continue;
      let cx = 0;
      let cz = 0;
      let m = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = px[j] - px[i];
        const dz = pz[j] - pz[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.0064) {
          cx += dx;
          cz += dz;
          m++;
        }
      }
      if (m) {
        ax[i] += (cx / m) * 30 * coh;
        az[i] += (cz / m) * 30 * coh;
      }
    }
    // grabbed parts are lifted towards the finger (strands in the air)
    const lifting = (G, hand) => {
      if (!hand) return;
      const far = Math.hypot(hand.u - hand.u0, hand.v - hand.v0);
      const cap = hand.liftMax ?? 0.14;
      for (let i = 0; i < n; i++) {
        const g = G[i];
        if (!g) continue;
        let tl;
        if (hand.fold) tl = Math.max(0, this.go2x[i] * Math.sin(hand.fold.theta));
        else if (hand.liftHold != null) tl = hand.liftHold;
        else tl = Math.min(cap, far * S.lift * 0.9);
        al[i] += (tl * g - lift[i]) * 400 * g;
      }
    };
    lifting(this.grab, this.hand);
    lifting(this.grab2, this.hand2);
    // integrate: viscosity (damping), lift sags back to the tray (slowly: slime droops)
    const damp = Math.exp(-S.damping * h);
    // the part lying on the tray sticks to it (a pull drags only what it holds, not the whole slime)
    const stick = Math.exp(-(S.stick ?? 10) * h);
    const hw = this.w / 2 - 0.01;
    const hd = this.d / 2 - 0.01;
    let speed = 0;
    const support = (i) => (layer[i] > 0.05 ? 0.004 * layer[i] : 0);
    for (let i = 0; i < n; i++) {
      const st = lift[i] < 0.008 && !this.grab[i] && !this.grab2[i] ? stick : 1;
      vx[i] = (vx[i] + ax[i] * h) * damp * st;
      vz[i] = (vz[i] + az[i] * h) * damp * st;
      px[i] += vx[i] * h;
      pz[i] += vz[i] * h;
      if (px[i] < -hw) { px[i] = -hw; vx[i] *= -0.2; }
      if (px[i] > hw) { px[i] = hw; vx[i] *= -0.2; }
      if (pz[i] < -hd) { pz[i] = -hd; vz[i] *= -0.2; }
      if (pz[i] > hd) { pz[i] = hd; vz[i] *= -0.2; }
      const rest = support(i);
      lv[i] = (lv[i] + (al[i] - (lift[i] - rest) * 30 * S.sag) * h) * Math.exp(-(6 - 4 * (S.ripple || 0)) * h);
      if (!this.grab[i] && !this.grab2[i]) {
        // a free part near the tray rests on it (its weight); a strand higher up droops down slowly
        if (lift[i] - rest < 0.02) lv[i] -= (lift[i] - rest) * 140 * h;
        else lv[i] -= (0.9 + 1.2 * S.sag) * h;
      }
      lift[i] += lv[i] * h;
      if (lift[i] < -0.006) { lift[i] = -0.006; lv[i] = 0; }
      speed += Math.abs(vx[i]) + Math.abs(vz[i]);
    }
    // fingers hold what they grabbed: the held part moves towards the finger at the slime's own
    // pace (`follow`: chewy slime lags behind and stretches slowly), the rest follows through the
    // springs or tears off
    const follow = 1 - Math.exp(-S.follow * h * 8);
    const hold = (G, ox, oz, hand) => {
      if (!hand) return;
      const du = hand.u - hand.u0;
      const dv = hand.v - hand.v0;
      const F = hand.fold;
      const cs = F ? Math.cos(F.theta) : 0;
      for (let i = 0; i < n; i++) {
        const g = G[i];
        if (!g) continue;
        const k = Math.min(1, g * 1.3) * (F ? 1 : follow);
        let tx;
        let tz;
        if (F) {
          // turn over the fold line: distance s goes to s·cosθ (and up by s·sinθ)
          const s = ox[i] * cs;
          tx = F.c.u + F.ax.x * s - F.ax.z * oz[i];
          tz = F.c.v + F.ax.z * s + F.ax.x * oz[i];
        } else {
          tx = hand.u0 + ox[i] + du;
          tz = hand.v0 + oz[i] + dv;
        }
        const nx = px[i] + (tx - px[i]) * k;
        const nz = pz[i] + (tz - pz[i]) * k;
        vx[i] = vx[i] * (1 - k) + ((nx - px[i]) / h) * k * 0.6;
        vz[i] = vz[i] * (1 - k) + ((nz - pz[i]) / h) * k * 0.6;
        px[i] = nx;
        pz[i] = nz;
      }
    };
    hold(this.grab, this.gox, this.goz, this.hand);
    hold(this.grab2, this.go2x, this.go2z, this.hand2);
    // the 바풍 film is pinned on the bubble's base ring
    const B = this.bp;
    if (B) {
      for (const i of B.members) {
        const tx = B.u + B.ring[i * 2] * B.a;
        const tz = B.v + B.ring[i * 2 + 1] * B.a;
        px[i] += (tx - px[i]) * 0.25;
        pz[i] += (tz - pz[i]) * 0.25;
        vx[i] *= 0.5;
        vz[i] *= 0.5;
        lift[i] *= 0.8;
      }
    }
    this.motion = speed / n;
    this.crunch = crunch;
    // re-link particles that touch again (merging after a fold / knead / burst)
    this._relinkTimer = (this._relinkTimer || 0) + h;
    if (this._relinkTimer > 0.05 && !(this.anim && this.anim.kind === 'return')) {
      this._relinkTimer = 0;
      this._relink();
    }
  }

  _relink() {
    const n = this.n;
    const L = this.linkDist * 0.8;
    const L2 = L * L;
    const has = (this._has ||= new Set());
    has.clear();
    for (const [i, j] of this.springs) has.add(i * 1024 + j);
    let added = 0;
    for (let i = 0; i < n && added < 40; i++) {
      if (this.lift[i] > 0.012) continue;
      for (let j = i + 1; j < n; j++) {
        if (this.lift[j] > 0.012 || Math.abs(this.layer[i] - this.layer[j]) > 0.35) continue;
        const dx = this.px[j] - this.px[i];
        const dz = this.pz[j] - this.pz[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < L2 && !has.has(i * 1024 + j)) {
          // a new bond starts at the resting spacing: merging does not pull the slime together
          const r = Math.max(Math.sqrt(d2), this.rPress * 0.95);
          this.springs.push([i, j, r, r]);
          has.add(i * 1024 + j);
          added++;
        }
      }
    }
  }

  _anim(dt) {
    const A = this.anim;
    if (!A) return;
    A.t += dt;
    const k = Math.min(1, A.t / A.dur);
    if (A.kind === 'return') {
      for (let i = 0; i < this.n; i++) {
        this.vx[i] += (A.u - this.px[i]) * dt * 14;
        this.vz[i] += (A.v - this.pz[i]) * dt * 14;
        this.lift[i] = Math.max(this.lift[i], 0.05 * Math.sin(k * Math.PI));
        this.pv[i] = Math.min(this.pv[i], Math.max(0, 1 - Math.max(0, k - 0.35) / 0.6));
      }
    }
    if (k >= 1) {
      this.anim = null;
      if (A.kind === 'return') {
        this.n = 0;
        this.springs.length = 0;
        this.dent.fill(0);
        if (this.air) for (let i = this.air.base; i < this.air.max; i++) this.air.life[i] = 0;
        A.done?.();
      }
    }
  }

  // ------------------------------------------------------------ surface
  updateMesh() {
    const { gx, gz, dx: cdx, dz: cdz, R, R2, kNorm } = this;
    const h = this.h;
    const ls = this.lsum;
    const cs = this.csum;
    h.fill(0);
    ls.fill(0);
    cs.fill(0);
    const x0 = -this.w / 2;
    const z0 = -this.d / 2;
    // 1.3: a stretched bond carries part of its two particles' volume along its length, so a pulled
    // strand is one continuous (thinner) band, never a row of separate beads
    const share = (this._share ||= new Float32Array(this.N));
    share.fill(0, 0, this.n);
    const strands = (this._strands ||= []);
    strands.length = 0;
    const sR = R * 0.62;
    for (const sp of this.springs) {
      const i = sp[0];
      const j = sp[1];
      if (this.film[i] || this.film[j]) continue; // the 바풍 film is drawn as the bubble
      const ddx = this.px[j] - this.px[i];
      const ddz = this.pz[j] - this.pz[i];
      const d = Math.hypot(ddx, ddz);
      if (d < R * 1.25) continue; // closer than that, the particles' own kernels still overlap
      const f = Math.min(0.35, (d / R - 1.25) * 0.45);
      strands.push(i, j, f, d);
      share[i] += f;
      share[j] += f;
    }
    // cloud: fibre direction per particle — bonds drawn out past the length they were made with line up
    // the fibres along them (doubled angle, so a bond and its reverse agree)
    const fibres = !!this.spec.fibres;
    const F = this.fib;
    if (fibres) {
      F.fill(0, 0, this.n * 3);
      for (const sp of this.springs) {
        const i = sp[0];
        const j = sp[1];
        const ddx = this.px[j] - this.px[i];
        const ddz = this.pz[j] - this.pz[i];
        const d = Math.hypot(ddx, ddz) + 1e-6;
        const w = Math.min(1, Math.max(0, (d / (sp[3] || sp[2]) - 1.04) * 1.6));
        if (!w) continue;
        const c2 = (ddx * ddx - ddz * ddz) / (d * d);
        const s2 = (2 * ddx * ddz) / (d * d);
        F[i * 3] += c2 * w;
        F[i * 3 + 1] += s2 * w;
        F[i * 3 + 2] += w;
        F[j * 3] += c2 * w;
        F[j * 3 + 1] += s2 * w;
        F[j * 3 + 2] += w;
      }
      const fx = (this._fx ||= new Float32Array(gx * gz));
      const fz = (this._fz ||= new Float32Array(gx * gz));
      fx.fill(0);
      fz.fill(0);
    }
    const fxA = this._fx;
    const fzA = this._fz;
    // splat particles into the grid (each touches the cells within the kernel radius)
    let fc = 0;
    let fs = 0;
    const splat = (pxi, pzi, vi, li, ci, Rk, Rk2, kN) => {
      const r0 = Math.max(0, Math.ceil((pzi - Rk - z0) / cdz));
      const r1 = Math.min(gz - 1, Math.floor((pzi + Rk - z0) / cdz));
      const kv = kN * vi;
      for (let r = r0; r <= r1; r++) {
        const z = z0 + r * cdz - pzi;
        const rem = Rk2 - z * z;
        if (rem <= 0) continue;
        // only the columns inside the kernel's circle on this row
        const half = Math.sqrt(rem);
        const c0 = Math.max(0, Math.ceil((pxi - half - x0) / cdx));
        const c1 = Math.min(gx - 1, Math.floor((pxi + half - x0) / cdx));
        let idx = r * gx + c0;
        let x = x0 + c0 * cdx - pxi;
        for (let c = c0; c <= c1; c++, idx++, x += cdx) {
          const q = rem - x * x;
          if (q <= 0) continue;
          const k = kv * q * q * q;
          h[idx] += k;
          ls[idx] += k * li;
          cs[idx] += k * ci;
          if (fibres) {
            fxA[idx] += k * fc;
            fzA[idx] += k * fs;
          }
        }
      }
    };
    const liftOf = (i) => this.lift[i] + (this.layer[i] > 0.05 ? 0.002 * this.layer[i] : 0);
    for (let i = 0; i < this.n; i++) {
      // a particle's own share: what it does not lend to its stretched bonds (at most half)
      const keep = 1 - Math.min(0.5, share[i]);
      const vi = this.vol * this.pv[i] * keep * this.fluff[i];
      if (vi <= 0) continue;
      if (fibres) {
        const fw = F[i * 3 + 2];
        const m = fw > 0 ? Math.min(1, fw * 0.5) / fw : 0;
        fc = F[i * 3] * m;
        fs = F[i * 3 + 1] * m;
      }
      splat(this.px[i], this.pz[i], vi, liftOf(i), this.crump[i], R, R2, kNorm);
    }
    const sR2 = sR * sR;
    const sN = 4 / (Math.PI * Math.pow(sR, 8));
    for (let k = 0; k < strands.length; k += 4) {
      const i = strands[k];
      const j = strands[k + 1];
      const f = strands[k + 2];
      const d = strands[k + 3];
      const si = Math.min(0.5, share[i]) / Math.max(1e-6, share[i]);
      const sj = Math.min(0.5, share[j]) / Math.max(1e-6, share[j]);
      const vol = this.vol * (this.pv[i] * f * si + this.pv[j] * f * sj);
      const steps = Math.max(1, Math.ceil(d / sR));
      const vs = vol / steps;
      if (fibres) {
        const ddx = this.px[j] - this.px[i];
        const ddz = this.pz[j] - this.pz[i];
        fc = (ddx * ddx - ddz * ddz) / (d * d);
        fs = (2 * ddx * ddz) / (d * d);
      }
      for (let t = 0; t < steps; t++) {
        const a = (t + 0.5) / steps;
        splat(
          this.px[i] + (this.px[j] - this.px[i]) * a,
          this.pz[i] + (this.pz[j] - this.pz[i]) * a,
          vs,
          liftOf(i) + (liftOf(j) - liftOf(i)) * a,
          Math.max(this.crump[i], this.crump[j]),
          sR,
          sR2,
          sN,
        );
      }
    }
    // smooth surface: a light blur (volume preserving) rounds off the little bumps between particles
    this._blur(h);
    if (this.spec.wrinkles < 1) this._blur(h); // jiggly: a smooth, rounded jelly surface
    this._blur(ls);
    this._blur(cs);
    if (fibres) {
      this._blur(fxA);
      this._blur(fzA);
      const fa = this.fibAttr.array;
      for (let i = 0; i < gx * gz; i++) {
        const hh = h[i];
        if (hh < 1e-7) {
          fa[i * 3 + 2] = 0;
          continue;
        }
        const c = fxA[i] / hh;
        const sn = fzA[i] / hh;
        const m = Math.hypot(c, sn);
        fa[i * 3] = m > 1e-4 ? c / m : 1;
        fa[i * 3 + 1] = m > 1e-4 ? sn / m : 0;
        fa[i * 3 + 2] = Math.min(1, m * 1.3);
      }
      this.fibAttr.needsUpdate = true;
    }
    const pos = this.pos.array;
    const col = this.col.array;
    const wr = this.wrk.array;
    const T = this.spec.thin;
    const t0 = T.t0 * 1e-3;
    const cT = this.cThin;
    const cK = this.cThick;
    // continuous surface: the kernel's soft falloff rounds the edges, which end just under the
    // mat (no stair steps at the grid); lift fades out with the slime; dents press it down
    for (let idx = 0; idx < gx * gz; idx++) {
      let hh = h[idx];
      const lift = hh > 1e-6 ? (ls[idx] / hh) * Math.min(1, hh / 0.0025) : 0;
      const wk = hh > 1e-6 ? cs[idx] / hh : 0;
      const dn = this.dent[idx];
      if (dn) hh *= 1 - Math.min(0.92, dn);
      const y = Math.min(0.07, hh);
      const rip = this.rpH ? this.rpH[idx] * Math.min(1, y / 0.004) : 0;
      pos[idx * 3 + 1] = y - 0.0012 + lift + rip;
      // thickness → transparency and colour depth (Beer–Lambert-ish); the very edge fades out
      const th = y + lift * 0.15;
      const a = 1 - Math.exp(-th / t0);
      const edge = Math.min(1, y / 0.0016);
      const o = idx * 4;
      col[o] = cT.r + (cK.r - cT.r) * a;
      col[o + 1] = cT.g + (cK.g - cT.g) * a;
      col[o + 2] = cT.b + (cK.b - cT.b) * a;
      col[o + 3] = (T.a0 + (T.a1 - T.a0) * a) * edge;
      const wn = Math.min(1, Math.max(0, (wk - 0.25) * 1.9)); // only real folding / kneading / rubbing wrinkles it; at rest it is smooth
      wr[idx] = wn * wn * (3 - 2 * wn) * Math.min(1, y / 0.003);
    }
    // normals from the height field (central differences)
    const nr = this.nrm.array;
    for (let r = 0; r < gz; r++) {
      for (let c = 0; c < gx; c++) {
        const idx = r * gx + c;
        const yl = pos[(r * gx + Math.max(0, c - 1)) * 3 + 1];
        const yr = pos[(r * gx + Math.min(gx - 1, c + 1)) * 3 + 1];
        const yd = pos[(Math.max(0, r - 1) * gx + c) * 3 + 1];
        const yu = pos[(Math.min(gz - 1, r + 1) * gx + c) * 3 + 1];
        const nx = (yl - yr) / (2 * cdx);
        const nz = (yd - yu) / (2 * cdz);
        const len = Math.hypot(nx, 1, nz);
        nr[idx * 3] = nx / len;
        nr[idx * 3 + 1] = 1 / len;
        nr[idx * 3 + 2] = nz / len;
      }
    }
    this.pos.needsUpdate = true;
    this.nrm.needsUpdate = true;
    this.col.needsUpdate = true;
    this.wrk.needsUpdate = true;
    this._updateBits();
    this._updateAir();
    this._updateFilm();
    this._updateDrops();
  }

  /** Separable [1 2 1] blur over the grid (keeps the total). */
  _blur(a) {
    const { gx, gz } = this;
    const t = (this._tmp ||= new Float32Array(gx * gz));
    for (let r = 0; r < gz; r++) {
      const o = r * gx;
      for (let c = 0; c < gx; c++) {
        const l = c > 0 ? a[o + c - 1] : a[o + c];
        const rr = c < gx - 1 ? a[o + c + 1] : a[o + c];
        t[o + c] = (l + 2 * a[o + c] + rr) * 0.25;
      }
    }
    for (let r = 0; r < gz; r++) {
      for (let c = 0; c < gx; c++) {
        const u = r > 0 ? t[(r - 1) * gx + c] : t[r * gx + c];
        const d = r < gz - 1 ? t[(r + 1) * gx + c] : t[r * gx + c];
        a[r * gx + c] = (u + 2 * t[r * gx + c] + d) * 0.25;
      }
    }
  }

  /** Height of the slime surface at (u, v) (bilinear in the grid). */
  heightAt(u, v) {
    const c = (u + this.w / 2) / this.dx;
    const r = (v + this.d / 2) / this.dz;
    const c0 = Math.max(0, Math.min(this.gx - 2, Math.floor(c)));
    const r0 = Math.max(0, Math.min(this.gz - 2, Math.floor(r)));
    const fc = Math.min(1, Math.max(0, c - c0));
    const fr = Math.min(1, Math.max(0, r - r0));
    const p = this.pos.array;
    const y = (rr, cc) => p[(rr * this.gx + cc) * 3 + 1];
    return (y(r0, c0) * (1 - fc) + y(r0, c0 + 1) * fc) * (1 - fr) + (y(r0 + 1, c0) * (1 - fc) + y(r0 + 1, c0 + 1) * fc) * fr;
  }

  /** Is there slime under (u, v)? */
  touches(u, v) {
    return this.heightAt(u, v) > 0.0015;
  }

  _updateBits() {
    const B = this.bits;
    if (!B) return;
    const m = _m;
    const q = _q;
    const p = _p;
    const s = _s;
    const flakes = !!this.spec.flakes;
    for (let i = 0; i < B.owner.length; i++) {
      const o = B.owner[i];
      const on = o < this.n && this.pv[o] > 0.3 && !this.film[o];
      if (on && flakes && this.motion > 0.002) {
        // flakes drift inside the moving slime and turn: they sparkle as it is played with
        B.ox[i] += (this._rand() - 0.5) * this.motion * 0.02;
        B.oz[i] += (this._rand() - 0.5) * this.motion * 0.02;
        const l = Math.hypot(B.ox[i], B.oz[i]);
        if (l > this.R * 0.8) {
          B.ox[i] *= (this.R * 0.8) / l;
          B.oz[i] *= (this.R * 0.8) / l;
        }
        B.rot[i].z += this.motion * 0.5;
        B.rot[i].x += this.motion * 0.3;
      }
      const u = this.px[o] + B.ox[i];
      const v = this.pz[o] + B.oz[i];
      const top = on ? this.heightAt(u, v) : 0;
      const sc = on && top > 0.002 ? B.size[i] : 0;
      s.set(sc, sc, sc);
      p.set(u, Math.max(0.0005, top * B.fy[i]), v);
      q.setFromEuler(B.rot[i]);
      m.compose(p, q, s);
      B.mesh.setMatrixAt(i, m);
    }
    B.mesh.instanceMatrix.needsUpdate = true;
  }

  _updateAir() {
    const A = this.air;
    if (!A) return;
    for (let i = 0; i < A.max; i++) {
      const o = A.owner[i] % Math.max(1, this.n);
      const on = this.n > 0 && A.life[i] > 0.02 && this.pv[o] > 0.5 && !this.film[o];
      let sc = 0;
      const u = this.px[o] + A.ox[i];
      const v = this.pz[o] + A.oz[i];
      let top = 0;
      if (on) {
        top = this.heightAt(u, v);
        // a bubble only fits where the slime is thicker than it: stretched thin, it squeezes out
        sc = Math.min(A.r[i], top * 0.3) * Math.min(1, A.life[i] * 3);
        if (sc < 0.0003) sc = 0;
      }
      _s.set(sc, sc * 0.85, sc);
      _p.set(u, Math.max(sc, top * A.fy[i]), v);
      _m.compose(_p, _q0, _s);
      A.mesh.setMatrixAt(i, _m);
    }
    A.mesh.instanceMatrix.needsUpdate = true;
  }

  _updateFilm() {
    const M = this.filmMesh;
    if (!M) return;
    const B = this.bp;
    if (!B || B.H < 0.0025) {
      M.visible = false;
      return;
    }
    M.visible = true;
    // wobble: the film trembles as air goes in, and more near its limit
    const wob = Math.min(0.08, B.wob * 0.05);
    const sx = 1 + Math.sin(B.wobT * 1.7) * wob;
    const sy = 1 + Math.sin(B.wobT * 2.3 + 1) * wob * 0.8;
    const sz = 1 + Math.cos(B.wobT * 1.9) * wob;
    const base = this.heightAt(B.u + B.a * 1.15, B.v) * 0.6;
    M.position.set(B.u, base + B.c, B.v);
    M.scale.set(B.R * sx, B.R * sy, B.R * sz);
    // thinner film: clearer, more rainbow, less colour
    const mat = M.material;
    const T = this.spec.thin;
    const tmm = B.t * 1e3;
    const a = 1 - Math.exp(-tmm / (T.t0 * 0.12));
    mat.opacity = Math.min(0.95, 0.07 + (T.a0 + (T.a1 - T.a0) * a) * 0.85);
    if ('iridescence' in mat) mat.iridescence = Math.max(0, Math.min(1, 1.2 - tmm * 0.9));
    mat.color.copy(this.cThin).lerp(this.cThick, a);
  }

  _updateDrops() {
    const D = this.drops;
    if (!D || !D.on) return;
    for (let k = 0; k < D.n; k++) {
      const r = D.r[k];
      _p.set(D.p[k * 3], D.p[k * 3 + 1], D.p[k * 3 + 2]);
      _s.set(r * 1.3, D.landed[k] ? r * 0.45 : r, r * 1.3);
      _m.compose(_p, _q0, _s);
      D.mesh.setMatrixAt(k, _m);
    }
    D.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    for (const m of [this.bits?.mesh, this.air?.mesh, this.filmMesh, this.drops?.mesh]) m?.geometry?.dispose?.();
  }
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q0 = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function blankStats() {
  return {
    stretches: 0, presses: 0, pokes: 0, folds: 0, kneads: 0, spreads: 0, rubTime: 0, maxStretch: 0, seconds: 0,
    bapungTries: 0, bapungSuccess: 0, bapungBursts: 0, bapungBest: 0, bapungMax: 0,
  };
}

function smooth(k) {
  return k * k * (3 - 2 * k);
}

/** Glitter: hexagon flakes and small five-pointed stars (one geometry, alternating). */
function flakeGeometry() {
  const hex = new THREE.CircleGeometry(0.0022, 6);
  const star = new THREE.ShapeGeometry(
    (() => {
      const s = new THREE.Shape();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 0.0014 : 0.0034;
        const a = (i / 10) * TAU + Math.PI / 2;
        if (i) s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        else s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      return s;
    })(),
  );
  star.translate(0.006, 0, 0);
  try {
    return mergeTwo(hex, star);
  } catch {
    return hex;
  }
}

function mergeTwo(a, b) {
  // one flake per instance: a hexagon with a tiny star beside it reads as mixed glitter
  const A = a.index ? a.toNonIndexed() : a;
  const B = b.index ? b.toNonIndexed() : b;
  const pa = A.attributes.position.array;
  const pb = B.attributes.position.array;
  const out = new Float32Array(pa.length + pb.length);
  out.set(pa, 0);
  out.set(pb, pa.length);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  g.computeVertexNormals();
  return g;
}

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
