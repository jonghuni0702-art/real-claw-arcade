// MULTI 1.1: serves the game (./public) and relays players between pages at /mp?room=NAME.
// One Durable Object per room (free plan: SQLite-backed class, WebSocket hibernation).
import { MAX_PLAYERS, newId, hello, onMessage, onLeave, roomName } from './relay.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/mp') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(roomName(url.searchParams.get('room'))));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

const wrap = (ws) => ({ send: (t) => ws.send(t), att: () => ws.deserializeAttachment() });

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch() {
    const open = this.ctx.getWebSockets();
    if (open.length >= MAX_PLAYERS) return new Response('room full', { status: 429 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const me = { id: newId(), p: null };
    server.serializeAttachment(me);
    server.send(hello(me, open.map(wrap)));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const others = this.ctx.getWebSockets().filter((w) => w !== ws).map(wrap);
    const att = onMessage(wrap(ws), typeof message === 'string' ? message : '', others);
    if (att) ws.serializeAttachment(att);
  }

  async webSocketClose(ws, code) {
    onLeave(wrap(ws), this.ctx.getWebSockets().filter((w) => w !== ws).map(wrap));
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye');
    } catch (e) {
      /* already closed */
    }
  }

  async webSocketError(ws) {
    onLeave(wrap(ws), this.ctx.getWebSockets().filter((w) => w !== ws).map(wrap));
  }
}
