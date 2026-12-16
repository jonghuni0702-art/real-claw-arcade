import { bootLog, withTimeout, BootError } from '../core/BootLog.js';

// 1.5: Rapier loader — one shared initialisation for the whole page.
//
// The engine is @dimforge/rapier3d-compat 0.14.0. "compat" means the
// WebAssembly binary is embedded in the JavaScript module as base64 and
// instantiated from bytes: there is no separate .wasm file to fetch, so no
// .wasm path, MIME type (application/wasm) or streaming-compilation issue on
// any static server. The failure points are: the module download, WebAssembly
// being unavailable (e.g. iOS Lockdown Mode turns it off), memory for the
// instance, and compile/instantiate errors. Each stage is logged and bounded
// by a timeout, so a failure is reported instead of an endless loading screen.

export const RAPIER_VERSION = '0.14.0';
// Second source if the import-mapped module cannot be fetched (same version,
// the package's own self-contained ES build).
const FALLBACK_URL = `https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@${RAPIER_VERSION}/rapier.es.js`;

/** URL the page's import map gives a bare name (null without an import map, e.g. the Vite build). */
function mappedUrl(name) {
  try {
    const el = document.querySelector('script[type="importmap"]');
    const url = el && JSON.parse(el.textContent).imports[name];
    return url ? new URL(url, document.baseURI).href : null;
  } catch {
    return null;
  }
}

const bust = (url, n) => `${url}${url.includes('?') ? '&' : '?'}retry=${n}`;

export const physicsState = { status: 'idle', stage: null, error: null, attempts: 0, source: null, version: null, ms: {} };

let shared = null; // the one in-flight / finished initialisation
let engine = null;

function timeouts() {
  // ?physicsTimeout=ms shortens every stage (automated failure tests)
  let t = 0;
  try {
    t = Number(new URLSearchParams(location.search).get('physicsTimeout')) || 0;
  } catch {
    /* no location (Node) */
  }
  return { import: t || 45000, init: t || 30000 };
}

/** Loads and initialises Rapier once; later calls get the same promise. A failed attempt can be retried. */
export function loadRapier() {
  if (engine) return Promise.resolve(engine);
  if (shared) {
    bootLog('[PHYSICS] initialisation already running: sharing it (no second init)');
    return shared;
  }
  shared = run().then(
    (r) => {
      engine = r;
      return r;
    },
    (e) => {
      shared = null; // allow a retry
      physicsState.status = 'failed';
      physicsState.error = e;
      throw e;
    },
  );
  return shared;
}

export function rapierReady() {
  return engine;
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

async function run() {
  const S = physicsState;
  const T = timeouts();
  S.attempts++;
  S.status = 'loading';
  S.error = null;
  const t0 = now();
  bootLog(`[PHYSICS] Initialization started (Rapier ${RAPIER_VERSION} compat, attempt ${S.attempts})`);

  // 1. WebAssembly available and working?
  S.stage = 'wasm-check';
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.instantiate !== 'function') {
    throw new BootError('wasm-check', 'WebAssembly를 사용할 수 없습니다. iPhone/iPad의 "잠금 모드(Lockdown Mode)"가 켜져 있으면 WebAssembly가 꺼집니다. 설정 > 개인정보 보호 및 보안 > 잠금 모드에서 이 사이트를 예외로 두거나 잠금 모드를 끈 뒤 다시 시도해 주세요.');
  }
  try {
    // smallest valid module: "\0asm" version 1
    const ok = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    if (!ok) throw new Error('WebAssembly.validate() returned false');
    await withTimeout(WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])), 5000, 'wasm-check', 'WebAssembly 시험 인스턴스');
  } catch (e) {
    if (e instanceof BootError) throw e;
    throw new BootError('wasm-check', `WebAssembly가 동작하지 않습니다: ${e && e.message ? e.message : e}`, e);
  }
  try {
    // 32 MB test allocation: low-memory tabs fail here with a clear message
    // instead of inside the engine
    new WebAssembly.Memory({ initial: 512 });
  } catch (e) {
    throw new BootError('wasm-check', `WebAssembly 메모리를 확보하지 못했습니다 (${e && e.message ? e.message : e}). 다른 탭과 앱을 닫고 다시 시도해 주세요.`, e);
  }
  bootLog('[PHYSICS] WebAssembly OK (validate + instantiate + 32 MB memory)');

  // 2. download the engine module
  S.stage = 'import';
  bootLog('[PHYSICS] WASM loading (engine module download)');
  const t1 = now();
  let mod = null;
  let firstError = null;
  try {
    // without native import maps (Safari < 16.4) the es-module-shims polyfill
    // loaded by index.html resolves the name; dynamic import() is not polyfilled
    const shim = typeof window !== 'undefined' && window.__noImportMaps === true && typeof window.importShim === 'function' ? window.importShim : null;
    // a retry asks for a fresh copy: browsers remember a failed module fetch,
    // so the import-mapped URL is requested again with a cache-busting query
    const mapped = S.attempts > 1 ? mappedUrl('@dimforge/rapier3d-compat') : null;
    const p = shim ? shim('@dimforge/rapier3d-compat') : mapped ? import(/* @vite-ignore */ bust(mapped, S.attempts)) : import('@dimforge/rapier3d-compat');
    mod = await withTimeout(p, T.import, 'import', 'Rapier 모듈 다운로드');
    S.source = shim ? 'import map (es-module-shims)' : 'import map';
  } catch (e) {
    firstError = e;
    bootLog(`[PHYSICS] module download failed: ${e && e.message ? e.message : e} — trying ${FALLBACK_URL}`, 'warn');
  }
  if (!mod) {
    try {
      mod = await withTimeout(import(/* @vite-ignore */ S.attempts > 1 ? bust(FALLBACK_URL, S.attempts) : FALLBACK_URL), T.import, 'import', 'Rapier 모듈 다운로드 (예비 경로)');
      S.source = FALLBACK_URL;
    } catch (e) {
      throw new BootError('import', `물리 엔진 파일을 받지 못했습니다. 네트워크, 콘텐츠 차단기(광고 차단 앱), cdn.jsdelivr.net 접속을 확인해 주세요. (${(firstError && firstError.message) || firstError} / ${(e && e.message) || e})`, e);
    }
  }
  const R = mod.default && mod.default.init ? mod.default : mod;
  if (!R || typeof R.init !== 'function') throw new BootError('import', 'Rapier 모듈에 init()이 없습니다 (잘못된 파일)');
  S.ms.import = Math.round(now() - t1);
  bootLog(`[PHYSICS] module loaded in ${S.ms.import} ms (${S.source})`);

  // 3. compile + instantiate the embedded WASM
  S.stage = 'init';
  const t2 = now();
  try {
    await withTimeout(Promise.resolve(R.init()), T.init, 'init', 'WebAssembly 컴파일/초기화');
  } catch (e) {
    if (e instanceof BootError) throw e;
    throw new BootError('init', `물리 엔진(WebAssembly) 초기화 실패: ${e && e.message ? e.message : e}`, e);
  }
  S.ms.init = Math.round(now() - t2);
  try {
    const v = typeof R.version === 'function' ? R.version() : null;
    S.version = typeof v === 'string' && v ? v : RAPIER_VERSION;
  } catch {
    S.version = RAPIER_VERSION;
  }
  bootLog(`[PHYSICS] WASM loaded (compiled + instantiated in ${S.ms.init} ms, Rapier ${S.version})`);
  S.status = 'ready';
  S.stage = 'ready';
  S.ms.total = Math.round(now() - t0);
  return R;
}
