// 1.5: start-up log shared with the inline bootstrap in index.html (window.__bootLog).
// Every line goes to the console and to the loading screen, so a phone without
// developer tools still shows where the start-up stopped and why.

const g = typeof window !== 'undefined' ? window : globalThis;
const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
if (!Array.isArray(g.__bootLog)) g.__bootLog = [];

export function bootLog(msg, level = 'info') {
  const t = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0) / 1000;
  const line = `[${t.toFixed(2)}s] ${msg}`;
  g.__bootLog.push(line);
  if (g.__bootLog.length > 200) g.__bootLog.shift();
  try {
    (level === 'error' ? console.error : level === 'warn' ? console.warn : console.info)(msg);
  } catch {
    /* no console */
  }
  if (typeof document !== 'undefined') {
    const el = document.getElementById('boot-log');
    if (el) el.textContent = g.__bootLog.slice(-10).join('\n');
  }
  return line;
}

export function bootLogText() {
  return g.__bootLog.join('\n');
}

/** Rejects with a stage-tagged error if `promise` does not settle within `ms`. */
export function withTimeout(promise, ms, stage, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new BootError(stage, `${what}: ${Math.round(ms / 1000)}초 안에 끝나지 않았습니다 (시간 초과)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** An error that knows which start-up stage failed. */
export class BootError extends Error {
  constructor(stage, message, cause) {
    super(message);
    this.name = 'BootError';
    this.stage = stage;
    if (cause) this.cause = cause;
  }
}
