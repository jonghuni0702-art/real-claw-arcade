// Local test of the relay (no Cloudflare): static files from ROOT + the same /mp protocol
// (src/relay.js) over a minimal WebSocket server (text frames). node tools/dev-relay.mjs ROOT PORT
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MAX_PLAYERS, newId, hello, onMessage, onLeave, roomName } from '../src/relay.js';

const ROOT = path.resolve(process.argv[2] || '.');
const PORT = Number(process.argv[3] || 8787);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.txt': 'text/plain' };
const rooms = new Map(); // name -> Set of sockets

function frame(text) {
  const data = Buffer.from(text);
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : null;
  if (!head) return null;
  return Buffer.concat([head, data]);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let file = path.join(ROOT, decodeURIComponent(url.pathname));
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    const body = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(body);
  } catch (e) {
    res.writeHead(404).end('not found');
  }
});

server.on('upgrade', (req, sock) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/mp') return sock.destroy();
  const name = roomName(url.searchParams.get('room'));
  const room = rooms.get(name) || new Set();
  rooms.set(name, room);
  if (room.size >= MAX_PLAYERS) return sock.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let att = { id: newId(), p: null };
  const me = { send: (t) => { const f = frame(t); if (f) sock.write(f); }, att: () => att };
  const others = () => [...room].filter((s) => s !== me);
  me.send(hello(att, others()));
  room.add(me);
  let buf = Buffer.alloc(0);
  const leave = () => {
    if (!room.delete(me)) return;
    onLeave(me, others());
  };
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 15;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const masked = buf[1] & 128;
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      const data = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(need);
      if (op === 8) { leave(); sock.end(); return; }
      if (op === 1) {
        const a = onMessage(me, data.toString('utf8'), others());
        if (a) att = a;
      }
    }
  });
  sock.on('close', leave);
  sock.on('error', leave);
});

server.listen(PORT, '127.0.0.1', () => console.log(`dev relay on http://127.0.0.1:${PORT}/ (root ${ROOT})`));
