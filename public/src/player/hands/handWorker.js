// 1.3: builds the first-person hand mesh off the main thread.
import { buildHand } from './handModel.js';

self.onmessage = () => {
  try {
    const h = buildHand();
    self.postMessage({ ok: true, hand: h }, [h.positions.buffer, h.normals.buffer, h.colors.buffer, h.skinIndex.buffer, h.skinWeight.buffer, h.indices.buffer]);
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.stack ? err.stack : err) });
  }
};
