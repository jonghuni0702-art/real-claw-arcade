// Builds the procedural human off the main thread (0.8).
import { buildHuman } from './body.js';

self.onmessage = (e) => {
  try {
    const h = buildHuman(e.data?.level || 'high');
    const transfer = [];
    for (const p of h.parts) transfer.push(p.positions.buffer, p.normals.buffer, p.colors.buffer, p.skinIndex.buffer, p.skinWeight.buffer, p.indices.buffer);
    transfer.push(h.hair.positions.buffer, h.hair.normals.buffer, h.hair.uvs.buffer, h.hair.indices.buffer);
    self.postMessage({ ok: true, human: h }, transfer);
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.stack ? err.stack : err) });
  }
};
