export const WASM_LOAD_WAIT_MS = 1500;
export const WASM_FETCH_TIMEOUT_MS = 15_000;
export const WASM_RETRY_COOLDOWN_MS = 60_000;

export async function compileWasmFromResponse(res) {
  if (!res?.ok || typeof WebAssembly === 'undefined') return null;
  const clone = typeof res.clone === 'function' ? res.clone() : null;
  if (typeof WebAssembly.compileStreaming === 'function') {
    try {
      return await WebAssembly.compileStreaming(Promise.resolve(res));
    } catch {
    }
  }
  const fallback = clone ?? res;
  if (fallback.bodyUsed) return null;
  const bytes = await fallback.arrayBuffer();
  return await WebAssembly.compile(bytes);
}

export async function compileWasmFromUrl(url, {timeoutMs = WASM_FETCH_TIMEOUT_MS} = {}) {
  if (typeof fetch !== 'function' || typeof WebAssembly === 'undefined') return null;
  let ctrl = null, timer = null;
  if (typeof AbortController === 'function' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    ctrl = new AbortController();
    timer = setTimeout(() => ctrl.abort(), timeoutMs);
  }
  try {
    const res = await fetch(url, ctrl ? {signal: ctrl.signal} : undefined);
    return await compileWasmFromResponse(res);
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function createWasmLoader(loadFn, {waitMs = WASM_LOAD_WAIT_MS, retryCooldownMs = WASM_RETRY_COOLDOWN_MS, now = () => Date.now()} = {}) {
  let cached = null;
  let inFlight = null;
  let inFlightTimedOut = false;
  let consecutiveFailures = 0;
  let retryAfter = 0;

  function start() {
    if (cached) return Promise.resolve(cached);
    if (!inFlight) {
      const timedOutBeforeSettle = () => inFlightTimedOut;
      inFlightTimedOut = false;
      inFlight = Promise.resolve()
        .then(() => loadFn())
        .then(mod => {
          if (typeof WebAssembly !== 'undefined' && mod instanceof WebAssembly.Module) {
            cached = mod;
            consecutiveFailures = 0;
            retryAfter = 0;
            return mod;
          }
          consecutiveFailures++;
          if (timedOutBeforeSettle() || consecutiveFailures >= 2) {
            retryAfter = now() + retryCooldownMs;
          }
          return null;
        })
        .catch(() => {
          consecutiveFailures++;
          if (timedOutBeforeSettle() || consecutiveFailures >= 2) {
            retryAfter = now() + retryCooldownMs;
          }
          return null;
        })
        .finally(() => {
          inFlight = null;
          inFlightTimedOut = false;
        });
    }
    return inFlight;
  }

  async function get(budgetMs = waitMs) {
    if (cached) return cached;
    if (inFlight && inFlightTimedOut) return null;
    if (!inFlight && retryAfter > now()) return null;
    const p = start();
    const limit = Number.isFinite(budgetMs) ? Math.max(0, Math.min(waitMs, Math.floor(budgetMs))) : waitMs;
    if (limit <= 0) return null;
    let timer = null;
    const TIMED_OUT = Symbol('wasm-load-timeout');
    try {
      const res = await Promise.race([
        p,
        new Promise(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), limit); }),
      ]);
      if (res === TIMED_OUT) {
        inFlightTimedOut = true;
        return null;
      }
      return res;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  return {get, get cached() { return cached; }};
}

