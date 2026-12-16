import { LUCKY } from '../difficulty.js';

/**
 * 3.0 LUCKY POWER bookkeeping: coins spent on claw machines since the last LUCKY, plays since it,
 * and the roll at the start of each prize-machine play (chance table in difficulty.js LUCKY).
 * Saved in localStorage 'rca-lucky' so the count survives a reload.
 */
const KEY = 'rca-lucky';

export class LuckyPower {
  constructor(rand = Math.random) {
    this.rand = rand;
    this.spent = 0; // coins since the last LUCKY
    this.playsSince = LUCKY.cooldownPlays; // plays since the last LUCKY (starts outside the cooldown)
    this.total = 0; // LUCKY count (stats)
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (v) Object.assign(this, { spent: +v.spent || 0, playsSince: +v.playsSince || 0, total: +v.total || 0 });
    } catch (e) {
      /* no storage: this visit only */
    }
  }

  _save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ spent: this.spent, playsSince: this.playsSince, total: this.total }));
    } catch (e) {
      /* ignore */
    }
  }

  /** Coins put into a claw machine. */
  addCoins(n) {
    this.spent += n;
    this._save();
  }

  /** Chance (0..maxChance) that the next prize-machine play is LUCKY. */
  get chance() {
    if (this.playsSince < LUCKY.cooldownPlays || this.spent < LUCKY.minSpent) return 0;
    const steps = Math.floor((this.spent - LUCKY.minSpent) / LUCKY.stepCoins);
    return Math.min(LUCKY.maxChance, LUCKY.baseChance + steps * LUCKY.stepChance);
  }

  /** A prize-machine play starts: is it LUCKY? (one play only; the count starts over) */
  roll() {
    const p = this.chance;
    const hit = p > 0 && this.rand() < p;
    if (hit) {
      this.spent = 0;
      this.playsSince = 0;
      this.total++;
    } else {
      this.playsSince++;
    }
    this._save();
    return { hit, chance: p };
  }
}
