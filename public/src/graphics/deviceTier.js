/**
 * 2.8: starting graphics level. Since the 'HIGH on all devices' policy: always 'high' (the device
 * kind is only shown in the settings). The player can choose any level (saved in localStorage 'rca-gfx').
 */
const KEY = 'rca-gfx';

export function detectGraphicsLevel(gl, touch) {
  let gpu = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
  } catch (e) {
    gpu = '';
  }
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const cores = nav.hardwareConcurrency || 0;
  const mem = nav.deviceMemory || 0; // Chromium only
  const sw = typeof screen !== 'undefined' ? Math.min(screen.width, screen.height) : 1080;
  const info = { gpu, cores, mem, shortSide: sw };
  // HIGH on every device (policy since 'HIGH GRAPHICS ALL DEVICES'): phones and tablets are no longer
  // dropped to a lower level automatically; the player picks resolution / frame rate / level instead,
  // and is offered those choices if the game runs slowly (Renderer._adaptCalm -> 'suggest').
  let kind = 'PC';
  if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu)) kind = '소프트웨어 렌더러';
  else if (touch) kind = sw < 600 ? '휴대폰' : '태블릿';
  return { level: 'high', reason: kind, ...info };
}

export function loadGraphicsPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

export function saveGraphicsPrefs(mode, custom) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ mode, custom }));
  } catch (e) {
    /* private mode / storage full: the choice lasts for this visit only */
  }
}
