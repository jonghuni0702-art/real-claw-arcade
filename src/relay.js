// MULTI 1.1 relay protocol (shared by the Cloudflare Durable Object and the local test server).
// A room is a set of sockets; each socket carries { id, p } (its player's latest presence).
//   client -> server  { t: 'p', p: {...} }          our player's whole state (absolute)
//   server -> client  { t: 'hi', you, peers: [{ id, p }] }   on join: who is here
//                     { t: 'p', id, p }                       someone's new state
//                     { t: 'bye', id }                        someone left
// The server relays only; nothing is stored. Messages over 4 KB and non-JSON are ignored.
export const MAX_PLAYERS = 8;
export const MAX_BYTES = 4096;

export function newId() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** `sockets`: the room's other sockets, each { send(text), att(): { id, p } }. */
export function hello(me, others) {
  return JSON.stringify({ t: 'hi', you: me.id, peers: others.map((s) => s.att()).filter((a) => a && a.p) });
}

/** A message from `from`: returns the new attachment (or null to ignore) and relays it. */
export function onMessage(from, text, others) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    return null;
  }
  if (!m || m.t !== 'p' || typeof m.p !== 'object' || m.p === null || Array.isArray(m.p)) return null;
  const att = { id: from.att().id, p: m.p };
  const out = JSON.stringify({ t: 'p', id: att.id, p: att.p });
  for (const s of others) {
    try {
      s.send(out);
    } catch (e) {
      /* a closing socket */
    }
  }
  return att;
}

export function onLeave(from, others) {
  const out = JSON.stringify({ t: 'bye', id: from.att().id });
  for (const s of others) {
    try {
      s.send(out);
    } catch (e) {
      /* a closing socket */
    }
  }
}

/** Room names from the page's ?room= (letters, digits, - and _; 32 at most). */
export function roomName(raw) {
  const s = String(raw || 'lobby').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  return s || 'lobby';
}
