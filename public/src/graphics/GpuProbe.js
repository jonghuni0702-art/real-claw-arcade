// GPU 1.0: what the browser actually gives us to draw with, and (where supported) how long the GPU
// spends on a frame. Read-only diagnostics for the performance panel.

import * as THREE from 'three';

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic|mesa offscreen/i;

/** WebGL version, GPU name (if the browser tells it), hardware / software, context settings. */
export function gpuInfo(renderer) {
  const gl = renderer.getContext();
  const out = { api: 'WebGL', engine: 'three.js r' + (THREE.REVISION ?? '?') };
  try {
    out.webgl = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 2 : 1;
    out.version = String(gl.getParameter(gl.VERSION));
    out.glsl = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION));
    // Chrome / Safari / Firefox give the real GPU name through this extension (some hide or round it)
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    out.vendor = String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
    out.renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    out.named = !!dbg;
    const a = gl.getContextAttributes() || {};
    out.antialias = !!a.antialias;
    out.powerPreference = a.powerPreference || 'default';
    out.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    out.timerQuery = !!gl.getExtension('EXT_disjoint_timer_query_webgl2');
    out.parallelCompile = !!gl.getExtension('KHR_parallel_shader_compile');
    out.lost = gl.isContextLost();
  } catch (e) {
    out.error = e?.message || String(e);
  }
  // A second, tiny context that refuses a "major performance caveat" (= software rendering or a
  // blocklisted GPU): null means this browser would draw without hardware acceleration.
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const t = c.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    out.caveat = !t;
    t?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch (e) {
    out.caveat = null;
  }
  out.software = SOFTWARE.test(out.renderer || '') || out.caveat === true;
  out.hardware = out.software ? false : out.named || out.caveat === false ? true : null; // null: can't tell
  return out;
}

/**
 * GPU time of what a frame submits (shadow maps, reflection, the scene, post-processing), from
 * EXT_disjoint_timer_query_webgl2. Results arrive a few frames late; frames the driver marks
 * disjoint (power state / clock change) are dropped. Unsupported browsers (iOS Safari, most
 * mobile Chrome builds) leave `ms` null: "not measurable".
 */
export class GpuTimer {
  constructor(renderer) {
    this.gl = renderer.getContext();
    this.ext = null;
    try {
      this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    } catch (e) {
      this.ext = null;
    }
    this.supported = !!this.ext;
    this.pending = [];
    this.cur = null;
    this.ms = null; // smoothed GPU ms per frame
    this.last = null;
    this.dropped = 0;
  }

  begin() {
    if (!this.ext || this.cur || this.pending.length > 4) return;
    const gl = this.gl;
    const q = gl.createQuery();
    if (!q) return;
    gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.cur = q;
  }

  end() {
    if (!this.cur) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.cur);
    this.cur = null;
  }

  poll() {
    if (!this.ext || !this.pending.length) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      this.pending.shift();
      gl.deleteQuery(q);
      if (disjoint) {
        this.dropped++;
        continue;
      }
      const ms = ns / 1e6;
      this.last = ms;
      this.ms = this.ms === null ? ms : this.ms * 0.85 + ms * 0.15;
    }
  }

  /** Stop measuring (panel closed): drop what is in flight. */
  reset() {
    if (this.cur) this.end();
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending.length = 0;
  }
}
