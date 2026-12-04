import {tecnaiModel} from '../talos/tomahawk.mjs?v=1.25.0';
import {parse, toNum} from '../src/rational.mjs?v=1.25.0';
import {tecnaiSetup} from './engine.mjs?v=1.25.0';
import {materialize, replayPolicy} from './lex-policy.mjs?v=1.25.0';
import {finishBeyondGoal} from './beyond-goal-core.mjs?v=1.25.0';
import {finishFrontier} from './frontier-core.mjs?v=1.25.0';
import {FRONTIER_CRITERIA, graphSpec, matchesLexObjective, missingCapabilities, REQUIRED_PROTOCOL} from './spec.mjs?v=1.25.0';

export const WASM_MAX_STATES = 1_500_000;
export const WASM_MAX_FRONTIER = 16_384;
export const WASM_MAX_FRONTIER_POINTS = 500_000;
export const WASM_RESET_BYTES = 128 * 1024 * 1024;
export const WASM_LOAD_WAIT_MS = 1500;
export const WASM_FETCH_TIMEOUT_MS = 15_000;

const REQUIRED_EXPORTS = [
  'hekaton_alloc',
  'hekaton_dealloc',
  'hekaton_call',
  'hekaton_out_ptr',
  'hekaton_out_len',
  'hekaton_out_free',
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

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

export const WASM_RETRY_COOLDOWN_MS = 60_000;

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

function hasRequiredAbi(inst) {
  const ex = inst?.exports;
  if (!(ex?.memory instanceof WebAssembly.Memory)) return false;
  return REQUIRED_EXPORTS.every(name => typeof ex[name] === 'function');
}

export function createWasmSession(module, {resetBytes = WASM_RESET_BYTES, now = () => performance.now()} = {}) {
  let instance = null;
  let caps = null;
  let lastMemoryBytes = 0;

  function dropInstance() {
    instance = null;
  }

  function ensureInstance() {
    if (instance) return instance;
    if (!module || typeof WebAssembly === 'undefined') return null;
    try {
      instance = new WebAssembly.Instance(module, {env: {host_now_ms: now}});
    } catch {
      instance = null;
      return null;
    }
    if (!hasRequiredAbi(instance)) {
      dropInstance();
      return null;
    }
    if (!caps) {
      let probe;
      try {
        probe = rawCall('--version', '');
      } catch {
        dropInstance();
        return null;
      }
      if (probe.trapped || probe.error) {
        dropInstance();
        return null;
      }
      const info = probe.result;
      if (info?.name !== 'hekaton-rs' || info.protocol !== REQUIRED_PROTOCOL || !Array.isArray(info.capabilities)) {
        dropInstance();
        return null;
      }
      caps = new Set(info.capabilities);
    }
    return instance;
  }

  function rawCall(cmd, reqJson) {
    const inst = instance;
    if (!inst) return {error: 'Wasm instance not initialized'};
    const ex = inst.exports;
    const cmdBytes = encoder.encode(cmd);
    const reqBytes = encoder.encode(reqJson);
    let cmdPtr = 0, reqPtr = 0;
    try {
      cmdPtr = ex.hekaton_alloc(cmdBytes.length) >>> 0;
      reqPtr = ex.hekaton_alloc(reqBytes.length) >>> 0;
      if ((cmdBytes.length > 0 && cmdPtr === 0) || (reqBytes.length > 0 && reqPtr === 0)) {
        dropInstance();
        return {trapped: true};
      }
      if (cmdBytes.length > 0) new Uint8Array(ex.memory.buffer, cmdPtr, cmdBytes.length).set(cmdBytes);
      if (reqBytes.length > 0) new Uint8Array(ex.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);
      const status = ex.hekaton_call(cmdPtr, cmdBytes.length, reqPtr, reqBytes.length);
      ex.hekaton_dealloc(cmdPtr, cmdBytes.length);
      ex.hekaton_dealloc(reqPtr, reqBytes.length);
      cmdPtr = 0;
      reqPtr = 0;
      const outPtr = ex.hekaton_out_ptr() >>> 0;
      const outLen = ex.hekaton_out_len() >>> 0;
      const outCopy = outLen > 0 ? new Uint8Array(ex.memory.buffer, outPtr, outLen).slice() : new Uint8Array(0);
      ex.hekaton_out_free();
      lastMemoryBytes = ex.memory.buffer.byteLength;
      if (lastMemoryBytes > resetBytes) dropInstance();
      const text = decoder.decode(outCopy);
      if (status !== 0) return {error: text || `hekaton-wasm error (${status})`};
      try {
        return {result: JSON.parse(text)};
      } catch {
        dropInstance();
        return {error: 'invalid hekaton-wasm json response'};
      }
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        dropInstance();
        return {trapped: true};
      }
      try {
        if (cmdPtr) ex.hekaton_dealloc(cmdPtr, cmdBytes.length);
        if (reqPtr) ex.hekaton_dealloc(reqPtr, reqBytes.length);
      } catch {
        dropInstance();
      }
      throw err;
    }
  }

  function call(cmd, payload) {
    if (!ensureInstance()) return {unavailable: true};
    return rawCall(cmd, JSON.stringify(payload));
  }

  return {
    call,
    dropInstance,
    get capabilities() { ensureInstance(); return caps; },
    get hasInstance() { return instance !== null; },
    get lastMemoryBytes() { return lastMemoryBytes; },
  };
}

function wasmStateLimit(opts, capLimit = WASM_MAX_STATES) {
  const est = Number.isFinite(opts?.maxEstMiB) ? Math.floor(opts.maxEstMiB * 1048576 / 600) : Infinity;
  const req = Number.isFinite(opts?.maxStates) ? opts.maxStates : Infinity;
  return Math.max(0, Math.min(capLimit, req, est));
}

export function tryWasmLexPolicy(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target) || !matchesLexObjective(opts)) return {fallback: true, trapped: false};
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 600_000));
  const maxOps = opts.maxOps ?? 24;
  const maxStates = wasmStateLimit(opts, opts.wasmMaxStates ?? WASM_MAX_STATES);
  const tick = () => { if (performance.now() - start >= maxMs) throw Error('TIME_LIMIT'); };
  try {
    tick();
    setup = tecnaiSetup(setup);
    const spec = graphSpec(data, setup, 'tecnai');
    const caps = session.capabilities;
    if (!caps || missingCapabilities(spec, caps, ['solve-lex-policy', 'lex-order']).length) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const leftMs = Math.max(0, Math.floor(maxMs - (performance.now() - start)));
    if (leftMs === 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    const playOnLost = opts.playOnLost !== false;
    const playOnLostDrinks = opts.playOnLostDrinks ?? !opts.order.startsWith('d');
    const callRes = session.call('solve-lex-policy', {
      spec, target, order: opts.order, maxOps, maxStates, workers: 1, maxMs: leftMs,
      goalPrune: false, playOnLost, playOnLostDrinks,
    });
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) throw Error(callRes.error);
    const native = callRes.result;
    if (native?.status !== 'complete') {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }

    const model = tecnaiModel(data, setup, target, {canonicalOrder: true});
    const policy = materialize(model, native.policyPlan, maxOps, tick);
    const replay = replayPolicy(model, policy, native.best, playOnLost);
    tick();
    const {p, d, a} = native.best;
    const horizonFree = Boolean(native.horizonFree);
    return {
      fallback: false,
      trapped: false,
      model: {...model, data},
      result: {
        status: 'complete',
        solver: 'Hekaton Wasm',
        kind: horizonFree ? 'optimal' : 'restricted',
        kindLabel: horizonFree ? '最適（証明済み）' : '操作数上限内の最良',
        optimalityProven: horizonFree,
        horizonFree,
        pMaxWithinHorizon: p,
        scope: horizonFree ? '' : '操作数上限内の最良',
        best: {p, d, a, pNum: toNum(parse(p)), dNum: toNum(parse(d)), aNum: toNum(parse(a))},
        policy,
        replay,
        extract: () => policy,
        stats: {...native.stats, elapsedMs: performance.now() - start, wasmMemoryBytes: session.lastMemoryBytes},
      },
    };
  } catch (e) {
    if (e.message === 'TIME_LIMIT' || /HEKATON_(UNSUPPORTED|OVERFLOW)/.test(e.message)) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: e.message};
    }
    throw e;
  }
}

export function tryWasmNoDrink(session, data, setup, target, {maxMs = 150_000, maxStates = WASM_MAX_STATES, wasmMaxStates = WASM_MAX_STATES} = {}) {
  if (!session || !Number.isSafeInteger(target)) return {fallback: true, trapped: false};
  const start = performance.now();
  try {
    const clean = tecnaiSetup({...setup, drinks: []});
    const spec = graphSpec(data, clean, 'tecnai');
    const caps = session.capabilities;
    if (!caps || missingCapabilities(spec, caps, ['solve-lex', 'lex-order']).length) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const leftMs = Math.max(0, Math.floor(maxMs - (performance.now() - start)));
    if (leftMs === 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    const callRes = session.call('solve-lex', {
      spec, target, order: 'pa', maxOps: 24,
      maxStates: Math.max(0, Math.min(wasmMaxStates, maxStates)),
      workers: 1, maxMs: leftMs, goalPrune: false,
    });
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) throw Error(callRes.error);
    const r = callRes.result;
    if (r?.status !== 'complete' || !r.horizonFree) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: r?.reason};
    }
    return {
      fallback: false,
      trapped: false,
      result: {best: {...r.best, pNum: toNum(parse(r.best.p))}, kind: 'optimal', solver: 'Hekaton Wasm'},
    };
  } catch (e) {
    if (e.message === 'TIME_LIMIT' || /HEKATON_(UNSUPPORTED|OVERFLOW)/.test(e.message)) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: e.message};
    }
    throw e;
  }
}

export function tryWasmBeyondGoal(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target)) return {fallback: true, trapped: false};
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 600_000));
  const maxOps = opts.maxOps ?? 24;
  const maxStates = wasmStateLimit(opts, opts.wasmMaxStates ?? WASM_MAX_STATES);
  const legacyOrder = opts.legacyOrder !== false;
  const tick = () => { if (performance.now() - start >= maxMs) throw Error('TIME_LIMIT'); };
  try {
    tick();
    setup = tecnaiSetup(setup);
    const spec = graphSpec(data, setup, 'tecnai');
    const caps = session.capabilities;
    if (!caps || missingCapabilities(spec, caps, ['beyond-goal']).length) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const leftMs = Math.max(0, Math.floor(maxMs - (performance.now() - start)));
    if (leftMs === 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    const callRes = session.call('solve-beyond-goal', {
      spec, target, maxOps, maxStates, workers: 1, maxMs: leftMs, preferOriginalOrder: legacyOrder,
    });
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) throw Error(callRes.error);
    const native = callRes.result;
    if (native?.status !== 'complete') {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    const result = finishBeyondGoal(data, setup, target, native, {maxOps, legacyOrder, solver: 'Hekaton Wasm', start, tick});
    result.stats.wasmMemoryBytes = session.lastMemoryBytes;
    return {fallback: false, trapped: false, result};
  } catch (e) {
    if (e.message === 'TIME_LIMIT' || /HEKATON_(UNSUPPORTED|OVERFLOW)/.test(e.message)) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: e.message};
    }
    throw e;
  }
}

export function tryWasmFrontier(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target) || opts.loopTab || opts.beyondGoal || !matchesLexObjective(opts)) {
    return {fallback: true, trapped: false};
  }
  const alphaStr = opts.criterion && Object.hasOwn(FRONTIER_CRITERIA, opts.criterion)
    ? FRONTIER_CRITERIA[opts.criterion]
    : opts.alpha;
  if (typeof alphaStr !== 'string' || !alphaStr) return {fallback: true, trapped: false};
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 600_000));
  const maxOps = opts.maxOps ?? 24;
  const maxStates = wasmStateLimit(opts, opts.wasmMaxStates ?? WASM_MAX_STATES);
  const maxFrontier = Math.max(0, Math.min(opts.wasmMaxFrontier ?? WASM_MAX_FRONTIER, opts.maxFrontier ?? WASM_MAX_FRONTIER));
  const estPoints = Number.isFinite(opts.maxEstMiB) ? Math.floor(opts.maxEstMiB * 1048576 / 256) : Infinity;
  const maxTotalPoints = Math.max(0, Math.min(opts.wasmMaxTotalPoints ?? WASM_MAX_FRONTIER_POINTS, opts.maxTotalPoints ?? WASM_MAX_FRONTIER_POINTS, estPoints));
  const alsoMax = opts.alsoMax ?? opts.both !== false;
  const playOnLost = opts.playOnLost !== false;
  const playOnLostDrinks = opts.playOnLostDrinks ?? !String(opts.order || '').startsWith('d');
  const tick = () => { if (performance.now() - start >= maxMs) throw Error('TIME_LIMIT'); };
  try {
    tick();
    setup = tecnaiSetup(setup);
    const spec = graphSpec(data, setup, 'tecnai');
    const caps = session.capabilities;
    if (!caps || missingCapabilities(spec, caps, ['solve-frontier', 'lex-order']).length) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const leftMs = Math.max(0, Math.floor(maxMs - (performance.now() - start)));
    if (leftMs === 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    const callRes = session.call('solve-frontier', {
      spec,
      target,
      alpha: alphaStr,
      order: opts.order,
      alsoMax,
      ...(opts.tableAlphas ? {tableAlphas: opts.tableAlphas} : {}),
      maxOps,
      maxStates,
      maxFrontier,
      maxTotalPoints,
      workers: 1,
      maxMs: leftMs,
      playOnLost,
      playOnLostDrinks,
    });
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) throw Error(callRes.error);
    const native = callRes.result;
    if (native?.status !== 'complete') {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    const {model, result} = finishFrontier(data, setup, target, native, {
      maxOps,
      alsoMax,
      playOnLost,
      playOnLostDrinks,
      solver: 'Hekaton Wasm',
      start,
      tick,
    });
    result.stats.wasmMemoryBytes = session.lastMemoryBytes;
    return {fallback: false, trapped: false, model, result};
  } catch (e) {
    if (e.message === 'TIME_LIMIT' || /HEKATON_(UNSUPPORTED|OVERFLOW)/.test(e.message)) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: e.message};
    }
    throw e;
  }
}
