// MULTI 1.0: play together with whoever has this page open right now (2 players in mind).
// Built on the page platform's `room` capability (claude.use('room')): no game server. Only
// `presence` is used (anyone in the room may set it; topics would need Contributor rights):
// each page publishes its own player as absolute state ~12 times a second and draws the others.
//   presence = { v, n (nickname), z ('arcade' | 'park'), p [x, y, z], f (facing), s (speed),
//                y (move yaw | null), seat ([x, y, z, ground, yaw] | null), m (machine index | -1),
//                w ({ t, e, l, at } last prize: time stamp, emoji, label, machine name) }
// What is shared: the friend's character (walking, sitting, in the arcade or the park), which
// machine they are playing (it is locked for you meanwhile) and their prizes (a toast).
// Not shared (each page keeps its own): the prize piles, claw physics, coins and inventory.
// Without the capability (the Vite build, a signed-out or public-link viewer) the game is unchanged.
import * as THREE from 'three';
import { PlayerAvatar } from '../player/PlayerAvatar.js';

const SEND_HZ = 12;
const NAME_KEY = 'rca-mp-name';

function loadName() {
  try {
    const n = localStorage.getItem(NAME_KEY);
    if (n) return n.slice(0, 16);
  } catch (e) {
    /* storage unavailable */
  }
  return '플레이어' + Math.floor(10 + Math.random() * 90);
}

/** Canvas name tag (text only, never markup). */
function makeTag() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // not tone-mapped: the label keeps its own colours in the dim hall and the bright park
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
  sprite.scale.set(1.6, 0.4, 1);
  sprite.renderOrder = 999;
  sprite.userData.noBatch = true;
  sprite.userData.dynamic = true;
  let last = '';
  const set = (name, sub) => {
    const key = name + '|' + sub;
    if (key === last) return;
    last = key;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, 512, 128);
    g.font = '800 50px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    g.textAlign = 'center';
    const w = Math.min(500, Math.max(g.measureText(name).width, sub ? 300 : 0) + 48);
    g.fillStyle = 'rgba(20, 16, 40, 0.8)';
    g.beginPath();
    if (g.roundRect) g.roundRect(256 - w / 2, sub ? 8 : 30, w, sub ? 112 : 66, 30);
    else g.rect(256 - w / 2, sub ? 8 : 30, w, sub ? 112 : 66);
    g.fill();
    g.fillStyle = '#ffffff';
    g.fillText(name, 256, sub ? 56 : 78);
    if (sub) {
      g.font = '700 34px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      g.fillStyle = '#ffd34d';
      g.fillText(sub, 256, 102);
    }
    tex.needsUpdate = true;
  };
  return { sprite, set, dispose: () => (tex.dispose(), sprite.material.dispose()) };
}

/**
 * MULTI 1.1: the same calls as the platform room (presence / onPeers / onConnection / peers), over
 * a WebSocket to the relay that serves this page (/mp on Cloudflare, see mp-server/). Resolves the
 * room once connected, or null when there is no relay here (claude.ai, the Vite dev server).
 */
function wsRoom(name) {
  return new Promise((resolve) => {
    let ws;
    try {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/mp?room=${encodeURIComponent(name)}`);
    } catch (e) {
      return resolve(null);
    }
    const others = new Map(); // id -> presence
    let me = null;
    let mine = {};
    let up = false;
    const peerSubs = new Set(), connSubs = new Set();
    const mk = (id, p, isMe) => Object.freeze({ peer: id, by: null, isMe, sameTab: isMe, kind: 'viewer', guest: false, presence: p || {}, updatedAt: Date.now() });
    const snapshot = () => Object.freeze([mk(me || 'me', mine, true), ...[...others].map(([id, p]) => mk(id, p, false))]);
    const tell = (joined, left) => {
      const peers = snapshot();
      for (const f of peerSubs) f({ peers, joined, left, updated: [] });
    };
    const conn = (v) => {
      up = v;
      for (const f of connSubs) f(v);
    };
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch (e) {
        /* ignore */
      }
      resolve(null);
    }, 6000);
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      if (m.t === 'hi') {
        me = m.you;
        for (const q of m.peers || []) others.set(q.id, q.p);
        clearTimeout(timer);
        conn(true);
        resolve(room);
        tell(snapshot(), []);
      } else if (m.t === 'p') {
        const isNew = !others.has(m.id);
        others.set(m.id, m.p);
        tell(isNew ? [mk(m.id, m.p, false)] : [], []);
      } else if (m.t === 'bye') {
        if (others.delete(m.id)) tell([], [{ peer: m.id }]);
      }
    };
    ws.onclose = () => {
      clearTimeout(timer);
      if (!me) return resolve(null);
      const gone = [...others.keys()].map((id) => ({ peer: id }));
      others.clear();
      conn(false);
      tell([], gone);
    };
    ws.onerror = () => {};
    const room = {
      presence: async (patch) => {
        mine = { ...mine, ...patch };
        if (up && ws.readyState === 1) ws.send(JSON.stringify({ t: 'p', p: mine }));
      },
      peers: snapshot,
      onPeers: (f) => {
        peerSubs.add(f);
        setTimeout(() => f({ peers: snapshot(), joined: snapshot(), left: [], updated: [] }));
        return () => peerSubs.delete(f);
      },
      onConnection: (f) => {
        connSubs.add(f);
        setTimeout(() => f(up));
        return () => connSubs.delete(f);
      },
      connected: () => up,
    };
  });
}

export class Multiplayer {
  constructor(game) {
    this.game = game;
    this.room = null;
    this.name = loadName();
    this.remotes = new Map(); // peer -> { avatar, tag, feet, target, pres, seen }
    this.state = 'off'; // 'off' | 'connecting' | 'on' | 'unavailable'
    this._t = 0;
    this._sent = '';
    this._win = null;
    this._lastWin = new Map(); // peer -> last prize time stamp already toasted
    this._ui();
  }

  /** Asks the platform for the room; the game runs on alone meanwhile (or for good). */
  async start() {
    this._status('connecting');
    // MULTI 1.1: served by our own relay (Cloudflare): ?room=NAME picks the room (default 'lobby')
    if (typeof window !== 'undefined' && !window.claude && typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
      const name = new URLSearchParams(location.search).get('room') || 'lobby';
      const ws = await wsRoom(name);
      if (ws) {
        this.roomName = name;
        return this._attach(ws);
      }
    }
    // the page platform's runtime can arrive a little after the game: wait for it up to 15 s
    let use = null;
    for (let i = 0; i < 60 && !use; i++) {
      const c = typeof window !== 'undefined' ? window.claude : null;
      if (c && typeof c.use === 'function') use = c.use.bind(c);
      else await new Promise((r) => setTimeout(r, 250));
    }
    if (!use) return this._fail('no-runtime');
    let room = null;
    try {
      room = await use('room');
    } catch (e) {
      room = null;
    }
    if (!room) return this._fail('no-room');
    this._attach(room);
  }

  _attach(room) {
    this.room = room;
    room.onPeers(
      (ch) => this._onPeers(ch),
      (e) => this._fail(e?.code || 'peers-error'),
    );
    room.onConnection(
      (c) => {
        this._status(c ? 'on' : 'connecting');
        this._sent = ''; // (re)connected: send our state again
        if (!c && this.roomName && room === this.room) this._retry();
      },
      (e) => this._fail(e?.code || 'connection-error'),
    );
  }

  /** MULTI 1.1: our relay dropped (phone asleep, network change): reconnect every 3 s. */
  _retry() {
    if (this._retrying) return;
    this._retrying = true;
    setTimeout(async () => {
      const ws = await wsRoom(this.roomName);
      this._retrying = false;
      if (ws) this._attach(ws);
      else this._retry();
    }, 3000);
  }

  _fail(reason) {
    this.reason = String(reason).slice(0, 40);
    console.warn('[multi] unavailable:', this.reason);
    this._status('unavailable');
  }

  // ------------------------------------------------------------ game hooks
  /** Is this machine being played by someone else here? */
  busyBy(machine) {
    const i = this.game.machines.indexOf(machine);
    if (i < 0) return null;
    for (const r of this.remotes.values()) if (r.pres?.m === i) return r.pres.n || '다른 플레이어';
    return null;
  }

  /** Local prize: shared with the others as a toast. */
  prize(emoji, label, machineName) {
    this._win = { t: Date.now(), e: String(emoji || ''), l: String(label || '').slice(0, 24), at: String(machineName || '').slice(0, 24) };
    this._sent = ''; // send now
  }

  /** Per frame, before drawing: publish our state, move the others. */
  update(dt) {
    if (!this.room || this.state === 'unavailable') return;
    const g = this.game;
    this._t += dt;
    if (this._t >= 1 / SEND_HZ) {
      this._t = 0;
      const pl = g.player;
      const av = pl.avatar;
      const r2 = (v) => Math.round(v * 100) / 100;
      const st = av.seat;
      const pres = {
        v: 1,
        n: this.name,
        z: g.zone === 'park' ? 'park' : 'arcade',
        p: [r2(pl.feet.x), r2(pl.feet.y), r2(pl.feet.z)],
        f: r2(av.facing || 0),
        s: r2(pl.speed || 0),
        y: pl.moveYaw === null || pl.moveYaw === undefined ? null : r2(pl.moveYaw),
        seat: st ? [r2(st.x), r2(st.y), r2(st.z), r2(st.ground), r2(st.yaw)] : null,
        m: g.mode === 'machine' && g.activeMachine ? g.machines.indexOf(g.activeMachine) : -1,
        w: this._win,
      };
      const json = JSON.stringify(pres);
      if (json !== this._sent) {
        this._sent = json;
        this.room.presence(pres).catch(() => {});
      }
    }
    for (const r of this.remotes.values()) this._drive(r, dt);
  }

  // ------------------------------------------------------------ the others
  _onPeers(ch) {
    for (const p of ch.peers) {
      if (p.sameTab || p.kind !== 'viewer') continue; // your own other tab counts (handy for a solo test)
      const pres = p.presence;
      if (!pres || pres.v !== 1 || !Array.isArray(pres.p)) continue;
      let r = this.remotes.get(p.peer);
      if (!r) r = this._add(p.peer, pres);
      r.pres = pres;
      r.target.set(+pres.p[0] || 0, +pres.p[1] || 0, +pres.p[2] || 0);
      this._toastWin(p.peer, pres);
    }
    for (const p of ch.left) this._remove(p.peer);
    // a peer that stopped publishing (closed page) also goes
    const here = new Set(ch.peers.map((p) => p.peer));
    for (const k of [...this.remotes.keys()]) if (!here.has(k)) this._remove(k);
    this._refreshUi();
  }

  _add(peer, pres) {
    const avatar = new PlayerAvatar({ level: this.game.player.avatar.level });
    avatar.group.userData.dynamic = true;
    avatar.cameraDistance = 3;
    const tag = makeTag();
    const feet = new THREE.Vector3(+pres.p[0] || 0, +pres.p[1] || 0, +pres.p[2] || 0);
    avatar.place(feet);
    const r = { peer, avatar, tag, feet, target: feet.clone(), pres, scene: null };
    this.remotes.set(peer, r);
    this.game.hud.toast(`👥 ${String(pres.n || '플레이어').slice(0, 16)}님이 들어왔어요`, 'info', 2.4);
    this._lastWin.set(peer, pres.w?.t || 0); // don't toast a prize from before we met
    return r;
  }

  _remove(peer) {
    const r = this.remotes.get(peer);
    if (!r) return;
    r.avatar.group.parent?.remove(r.avatar.group);
    r.tag.sprite.parent?.remove(r.tag.sprite);
    r.tag.dispose();
    this.remotes.delete(peer);
    this._lastWin.delete(peer);
    this.game.hud.toast(`👋 ${String(r.pres?.n || '플레이어').slice(0, 16)}님이 나갔어요`, 'info', 2);
  }

  _toastWin(peer, pres) {
    const w = pres.w;
    if (!w || typeof w.t !== 'number') return;
    if ((this._lastWin.get(peer) || 0) >= w.t) return;
    this._lastWin.set(peer, w.t);
    const who = String(pres.n || '플레이어').slice(0, 16);
    this.game.hud.toast(`🎉 ${who}님이 ${String(w.e || '').slice(0, 4)} ${String(w.l || '').slice(0, 24)} 획득! (${String(w.at || '').slice(0, 24)})`, 'prize', 3);
  }

  /** The friend's character: in the scene of their zone, eased towards their published feet. */
  _drive(r, dt) {
    const g = this.game;
    const pres = r.pres;
    const park = g.park;
    const scene = pres.z === 'park' ? (park && park.state === 'ready' ? park.scene : null) : g.renderer.indoorScene;
    if (scene !== r.scene) {
      r.avatar.group.parent?.remove(r.avatar.group);
      r.tag.sprite.parent?.remove(r.tag.sprite);
      if (scene) {
        scene.add(r.avatar.group);
        scene.add(r.tag.sprite);
        const outside = pres.z === 'park';
        r.avatar.group.traverse((o) => {
          if (o.isMesh && o !== r.avatar.blob) o.castShadow = outside;
        });
        r.feet.copy(r.target);
        r.avatar.place(r.feet);
      }
      r.scene = scene;
    }
    if (!scene) return;
    // a jump (door, teleport) snaps; otherwise ease (the published state arrives ~12 times a second)
    if (r.feet.distanceToSquared(r.target) > 9) {
      r.feet.copy(r.target);
      r.avatar.place(r.feet);
    } else r.feet.lerp(r.target, 1 - Math.exp(-dt * 12));
    const s = pres.seat;
    r.avatar.seat = Array.isArray(s) && s.length === 5 ? { x: +s[0], y: +s[1], z: +s[2], ground: +s[3], yaw: +s[4] } : null;
    const moveYaw = typeof pres.y === 'number' ? pres.y : null;
    if (moveYaw === null && typeof pres.f === 'number') r.avatar.setFacing(pres.f);
    r.avatar.cameraDistance = g.renderer.camera.position.distanceTo(r.feet);
    r.avatar.update(dt, r.feet, Math.max(0, +pres.s || 0), moveYaw);
    const m = typeof pres.m === 'number' && pres.m >= 0 ? g.machines[pres.m] : null;
    r.tag.set(String(pres.n || '플레이어').slice(0, 16), m ? `🎮 ${String(m.name || '').slice(0, 20)}` : '');
    r.tag.sprite.position.set(r.feet.x, r.feet.y + (r.avatar.seat ? 1.65 : 2.15), r.feet.z);
  }

  // ------------------------------------------------------------ settings UI
  _ui() {
    if (typeof document === 'undefined') return;
    const input = document.getElementById('mp-name');
    this.statusEl = document.getElementById('mp-status');
    if (input) {
      input.value = this.name;
      // typing a name must not walk the character (the game listens for keys on the window)
      for (const ev of ['keydown', 'keyup', 'keypress']) input.addEventListener(ev, (e) => e.stopPropagation());
      input.addEventListener('change', () => {
        const v = input.value.replace(/\s+/g, ' ').trim().slice(0, 16);
        this.name = v || this.name;
        input.value = this.name;
        try {
          localStorage.setItem(NAME_KEY, this.name);
        } catch (e) {
          /* storage unavailable */
        }
        this._sent = '';
      });
    }
    this._refreshUi();
  }

  _status(s) {
    this.state = s;
    this._refreshUi();
  }

  _refreshUi() {
    if (!this.statusEl) return;
    const names = [...this.remotes.values()].map((r) => String(r.pres?.n || '플레이어').slice(0, 16));
    const t = {
      off: '멀티플레이 준비 중…',
      connecting: '연결 중…',
      unavailable: `여기서는 함께하기를 쓸 수 없어요 (${{ 'no-runtime': '연결할 서버나 claude.ai 연결 기능이 없음', 'no-room': '이 계정·화면에는 실시간 연결이 허용되지 않음', not_granted: '연결 권한 없음', revoked: '공유 권한이 바뀜' }[this.reason] || '코드 ' + (this.reason || '?')})`,
      on: (names.length ? `함께하는 중: ${names.join(', ')}` : '연결됨 — 친구가 이 페이지를 열면 함께 보여요') + (this.roomName && this.roomName !== 'lobby' ? ` · 방 ${this.roomName}` : ''),
    }[this.state];
    this.statusEl.textContent = t;
  }
}
