import {tecnaiModel} from '../talos/tomahawk.mjs?v=1.26.0';
import {ZERO, ONE, R, add, mul, parse, str, toNum, cmp} from '../src/rational.mjs?v=1.26.0';
import {evalPolicyExact} from '../src/policy-eval.mjs?v=1.26.0';
import {materialize} from './policy-plan.mjs?v=1.26.0';
import {exportSetupIr} from './export-ir.mjs?v=1.26.0';

export {
  WASM_LOAD_WAIT_MS,
  WASM_FETCH_TIMEOUT_MS,
  WASM_RETRY_COOLDOWN_MS,
  compileWasmFromResponse,
  compileWasmFromUrl,
  createWasmLoader,
} from './wasm-loader.mjs?v=1.26.0';

export const TECNAI_REQUIRED_PROTOCOL = 1;
export const TECNAI_REQUIRED_CAPS = Object.freeze([
  'solve-javelin',
  'solve-tomahawk',
  'solve-aegis',
  'solve-beyond-goal',
]);
export const WASM_MAX_STATES = 1_500_000;
export const WASM_RESET_BYTES = 128 * 1024 * 1024;
export const WASM_POOL_RESET_BYTES = 64 * 1024 * 1024;
export const WASM_DEFAULT_CAPS = Object.freeze([20_000, 100_000]);

const REQUIRED_EXPORTS = [
  'tecnai_alloc',
  'tecnai_dealloc',
  'tecnai_call',
  'tecnai_out_ptr',
  'tecnai_out_len',
  'tecnai_out_free',
];

const CRITERION_ALPHA = Object.freeze({
  '95': '19/20',
  '99': '99/100',
  '100': '1',
});

const ALPHA_LABEL = Object.freeze({
  '19/20': '95%',
  '99/100': '99%',
  '1': '100%',
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function isTecnaiWasmModule(module) {
  if (typeof WebAssembly === 'undefined' || !(module instanceof WebAssembly.Module)) return false;
  try {
    return WebAssembly.Module.exports(module).some(e => e.name === 'tecnai_call' && e.kind === 'function');
  } catch {
    return false;
  }
}

function hasRequiredAbi(inst) {
  const ex = inst?.exports;
  if (!(ex?.memory instanceof WebAssembly.Memory)) return false;
  return REQUIRED_EXPORTS.every(name => typeof ex[name] === 'function');
}

export function validateTecnaiWasmModule(module, requiredCaps = TECNAI_REQUIRED_CAPS) {
  if (!isTecnaiWasmModule(module)) return false;
  const sess = createTecnaiWasmSession(module);
  try {
    const caps = sess.capabilities;
    if (!caps) return false;
    return requiredCaps.every(cap => caps.has(cap));
  } catch {
    return false;
  } finally {
    sess.dropInstance();
  }
}

export function createTecnaiWasmSession(module, {resetBytes = WASM_RESET_BYTES, now = () => performance.now()} = {}) {
  let instance = null;
  let caps = null;
  let lastMemoryBytes = 0;
  let activeOnEvent = null;

  function dropInstance() {
    instance = null;
  }

  function hostOnEvent(ptr, len) {
    if (!activeOnEvent || !instance || !(len > 0)) return;
    try {
      const ex = instance.exports;
      const uPtr = ptr >>> 0;
      const uLen = len >>> 0;
      const bytes = new Uint8Array(ex.memory.buffer, uPtr, uLen).slice();
      lastMemoryBytes = ex.memory.buffer.byteLength;
      const ev = JSON.parse(decoder.decode(bytes));
      activeOnEvent(ev);
    } catch {
    }
  }

  function ensureInstance() {
    if (instance) return instance;
    if (!module || typeof WebAssembly === 'undefined') return null;
    try {
      instance = new WebAssembly.Instance(module, {env: {host_now_ms: now, host_on_event: hostOnEvent}});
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
      if (info?.name !== 'tecnai-rs' || info.protocol !== TECNAI_REQUIRED_PROTOCOL || !Array.isArray(info.capabilities)) {
        dropInstance();
        return null;
      }
      caps = new Set(info.capabilities);
    }
    return instance;
  }

  function rawCall(cmd, reqJson, onEvent = null) {
    const inst = instance;
    if (!inst) return {error: 'Tecnai Wasm instance not initialized'};
    const ex = inst.exports;
    const cmdBytes = encoder.encode(cmd);
    const reqBytes = encoder.encode(reqJson);
    let cmdPtr = 0;
    let reqPtr = 0;
    const prevOnEvent = activeOnEvent;
    activeOnEvent = typeof onEvent === 'function' ? onEvent : null;
    try {
      if (cmdBytes.length > 0) {
        cmdPtr = ex.tecnai_alloc(cmdBytes.length) >>> 0;
        if (cmdPtr === 0) {
          dropInstance();
          return {trapped: true};
        }
        new Uint8Array(ex.memory.buffer, cmdPtr, cmdBytes.length).set(cmdBytes);
      }
      if (reqBytes.length > 0) {
        reqPtr = ex.tecnai_alloc(reqBytes.length) >>> 0;
        if (reqPtr === 0) {
          if (cmdPtr) ex.tecnai_dealloc(cmdPtr, cmdBytes.length);
          dropInstance();
          return {trapped: true};
        }
        new Uint8Array(ex.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);
      }
      const status = ex.tecnai_call(cmdPtr, cmdBytes.length, reqPtr, reqBytes.length);
      if (cmdPtr) ex.tecnai_dealloc(cmdPtr, cmdBytes.length);
      if (reqPtr) ex.tecnai_dealloc(reqPtr, reqBytes.length);
      cmdPtr = 0;
      reqPtr = 0;
      const outPtr = ex.tecnai_out_ptr() >>> 0;
      const outLen = ex.tecnai_out_len() >>> 0;
      const outCopy = outLen > 0 ? new Uint8Array(ex.memory.buffer, outPtr, outLen).slice() : new Uint8Array(0);
      ex.tecnai_out_free();
      lastMemoryBytes = ex.memory.buffer.byteLength;
      if (lastMemoryBytes > resetBytes) dropInstance();
      const text = decoder.decode(outCopy);
      if (status !== 0) return {error: text || `tecnai-wasm error (${status})`};
      try {
        return {result: JSON.parse(text)};
      } catch {
        dropInstance();
        return {error: 'invalid tecnai-wasm json response'};
      }
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        dropInstance();
        return {trapped: true};
      }
      try {
        if (cmdPtr) ex.tecnai_dealloc(cmdPtr, cmdBytes.length);
        if (reqPtr) ex.tecnai_dealloc(reqPtr, reqBytes.length);
      } catch {
        dropInstance();
      }
      throw err;
    } finally {
      activeOnEvent = prevOnEvent;
    }
  }

  function call(cmd, payload, {onEvent = null} = {}) {
    if (!ensureInstance()) return {unavailable: true};
    const jsonStr = payload === undefined ? '' : (typeof payload === 'string' ? payload : JSON.stringify(payload));
    return rawCall(cmd, jsonStr, onEvent);
  }

  return {
    call,
    dropInstance,
    get capabilities() { ensureInstance(); return caps; },
    get hasInstance() { return instance !== null; },
    get lastMemoryBytes() { return lastMemoryBytes; },
  };
}

export const MAX_OPS_LIMIT = 127;
export const GROWTH_BYTES = 600;

export function normalizeSolveBudget(
  opts = {},
  {
    isWasm = false,
    defaultMaxMs = 150_000,
    defaultMaxStates = 20_000_000,
    defaultMaxEstMiB = undefined,
    defaultMaxHeapMiB = undefined,
    defaultCaps = undefined,
    wasmMaxStates = WASM_MAX_STATES,
  } = {},
) {
  const hasExplicitMaxOps = opts?.maxOps !== undefined && opts?.maxOps !== null;
  const validExplicitMaxOps =
    hasExplicitMaxOps &&
    Number.isSafeInteger(opts.maxOps) &&
    opts.maxOps >= 1 &&
    opts.maxOps <= MAX_OPS_LIMIT;
  const maxMs = Math.max(0, Math.floor(opts?.maxMs ?? defaultMaxMs));

  const hasEstMiB = opts != null && 'maxEstMiB' in opts && opts.maxEstMiB !== undefined;
  const rawEstMiB = hasEstMiB ? opts.maxEstMiB : defaultMaxEstMiB;
  const maxHeapMiB = opts?.maxHeapMiB ?? defaultMaxHeapMiB;
  const maxEstMiB = Number.isFinite(opts?.maxHeapMiB)
    ? (Number.isFinite(rawEstMiB) ? Math.min(rawEstMiB, opts.maxHeapMiB) : opts.maxHeapMiB)
    : rawEstMiB;
  const effectiveMemMiB = Number.isFinite(maxEstMiB)
    ? (Number.isFinite(maxHeapMiB) ? Math.min(maxEstMiB, maxHeapMiB) : maxEstMiB)
    : (Number.isFinite(maxHeapMiB) ? maxHeapMiB : undefined);

  const byMem = Number.isFinite(opts?.maxEstMiB)
    ? Math.floor((opts.maxEstMiB * 1_048_576) / GROWTH_BYTES)
    : Infinity;
  const reqStates = Number.isFinite(opts?.maxStates) ? opts.maxStates : defaultMaxStates;
  const capLimit = isWasm ? (opts?.wasmMaxStates ?? wasmMaxStates) : Infinity;
  const maxStates = Math.max(0, Math.floor(Math.min(capLimit, reqStates, byMem)));
  const caps = Array.isArray(opts?.caps)
    ? opts.caps
    : (defaultCaps ? [...defaultCaps] : (isWasm ? [...WASM_DEFAULT_CAPS] : undefined));

  return {
    hasExplicitMaxOps,
    validExplicitMaxOps,
    ...(hasExplicitMaxOps ? {maxOps: opts.maxOps} : {}),
    maxMs,
    maxStates,
    maxEstMiB,
    maxHeapMiB,
    effectiveMemMiB,
    caps,
  };
}



export function solverCallBudgetMs(leftMs) {
  const rem = Math.max(0, Math.floor(leftMs));
  if (rem <= 500) return rem;
  const reserve = Math.min(500, Math.floor(rem * 0.1));
  return Math.max(1, rem - reserve);
}

function fmtVal(v) {
  if (!v) return null;
  const p = String(v.p);
  const d = String(v.d);
  const a = String(v.a);
  const out = {
    p,
    d,
    a,
    pNum: toNum(parse(p)),
    dNum: toNum(parse(d)),
    aNum: toNum(parse(a)),
  };
  if (v.ev != null) {
    out.ev = String(v.ev);
    out.evNum = toNum(parse(out.ev));
  }
  if (v.floor != null) {
    out.floor = String(v.floor);
    out.floorNum = toNum(parse(out.floor));
  }
  if (v.evIfReached !== undefined) {
    out.evIfReached = v.evIfReached == null ? null : String(v.evIfReached);
    out.evIfReachedNum = out.evIfReached == null ? null : toNum(parse(out.evIfReached));
  }
  return out;
}

export function normalizeStreamUpdateOutcome(outcome) {
  if (!outcome || typeof outcome !== 'object') return null;
  if (outcome.status !== 'complete' && outcome.status !== 'provisional') return null;
  return {
    ...outcome,
    status: 'provisional',
    kind: 'provisional',
    optimalityProven: false,
    tableRows: null,
    pMaxWithinHorizon: null,
  };
}

const MAX_LOST_PROOF_STATES = 100_000;

export function evalStoppedAtLost(model, policy, playOnLost, playOnLostDrinks, tick, {horizonFree = false, explicitMaxOps = null} = {}) {
  const fullMemo = new Map();
  const bestDepth = new Map();
  const stopMemo = new Map();
  const useBoundedHorizon = !horizonFree && Number.isSafeInteger(explicitMaxOps) && explicitMaxOps > 0;
  const unreachableMemo = new Set();
  const boundedUnreachableMaxRem = new Map();
  const visiting = new Set();
  const provedMaxRem = new Map();
  let proofVisits = 0;

  function proveUnbounded(u) {
    tick?.();
    if (u.score >= model.target) throw Error('TECNAI_REPLAY_LOST_WINNABLE');
    const vk = model.v6key(u);
    if (unreachableMemo.has(vk)) return;
    if (visiting.has(vk)) throw Error('TECNAI_REPLAY_LOST_UNPROVED');
    if (++proofVisits > MAX_LOST_PROOF_STATES) throw Error('TECNAI_REPLAY_LOST_UNPROVED');
    visiting.add(vk);
    try {
      for (const act of model.choices(u)) {
        for (const b of model.branches(u, act)) {
          proveUnbounded(b.s);
        }
      }
    } finally {
      visiting.delete(vk);
    }
    unreachableMemo.add(vk);
  }

  function proveBounded(u, rem) {
    tick?.();
    if (u.score >= model.target) throw Error('TECNAI_REPLAY_LOST_WINNABLE');
    if (rem <= 0) return;
    const vk = model.v6key(u);
    const prevRem = boundedUnreachableMaxRem.get(vk);
    if (prevRem !== undefined && prevRem >= rem) return;
    if (++proofVisits > MAX_LOST_PROOF_STATES) throw Error('TECNAI_REPLAY_LOST_UNPROVED');
    for (const act of model.choices(u)) {
      for (const b of model.branches(u, act)) {
        proveBounded(b.s, rem - 1);
      }
    }
    const cur = boundedUnreachableMaxRem.get(vk);
    if (cur === undefined || rem > cur) boundedUnreachableMaxRem.set(vk, rem);
  }

  function proveLostUnreachable(s, id, depth) {
    const rem = useBoundedHorizon ? Math.max(0, explicitMaxOps - depth) : Infinity;
    const prevRem = provedMaxRem.get(id);
    if (prevRem !== undefined && prevRem >= rem) return;
    if (useBoundedHorizon) proveBounded(s, rem);
    else proveUnbounded(s);
    provedMaxRem.set(id, rem);
  }

  function walkFull(s, id, inLost, depth) {
    tick?.();
    const n = policy.nodes[id];
    if (!n || n.key !== model.v6key(s)) throw Error('EXACT_STATE');
    if (n.lost) {
      if (!playOnLost) throw Error('TECNAI_REPLAY_UNEXPECTED_LOST');
      if (n.choice === null) throw Error('TECNAI_REPLAY_LOST_LEAF');
      if (s.score >= model.target) throw Error('TECNAI_REPLAY_LOST_GOAL');
      if (!playOnLostDrinks && n.choice.type === 'drink') throw Error('TECNAI_REPLAY_LOST_DRINK');
      if (!inLost) proveLostUnreachable(s, id, depth);
    } else if (inLost && n.choice !== null) {
      throw Error('TECNAI_REPLAY_LOST_ESCAPE');
    }
    const nextInLost = inLost || Boolean(n.lost);
    const cacheKey = nextInLost ? `${id}:L` : `${id}:W`;
    const prevDepth = bestDepth.get(cacheKey);
    if (fullMemo.has(cacheKey) && (!useBoundedHorizon || (prevDepth !== undefined && depth >= prevDepth))) {
      return fullMemo.get(cacheKey);
    }
    bestDepth.set(cacheKey, prevDepth === undefined ? depth : Math.min(prevDepth, depth));

    let p;
    if (n.choice === null) {
      if (nextInLost && s.score >= model.target) throw Error('TECNAI_REPLAY_LOST_GOAL');
      p = s.score >= model.target ? ONE : ZERO;
    } else {
      const actKey = JSON.stringify(n.choice);
      const act = model.choices(s).find(a =>
        JSON.stringify(a.raw ?? a) === actKey || JSON.stringify({...a, raw: undefined}) === actKey
      );
      if (!act) throw Error('EXACT_ACTION');
      const br = model.branches(s, act);
      if (br.length !== n.edges.length) throw Error('EXACT_COVERAGE');
      p = ZERO;
      br.forEach((b, i) => {
        const e = n.edges[i];
        if (e.index !== b.index || e.key !== model.v6key(b.s)) throw Error('EXACT_EDGE');
        const cp = walkFull(b.s, e.next, nextInLost, depth + 1);
        p = add(p, mul(b.p, cp));
      });
    }
    if (nextInLost && p.n !== 0n) throw Error('TECNAI_REPLAY_LOST_WINNABLE');
    fullMemo.set(cacheKey, p);
    return p;
  }

  function walkStopped(s, id) {
    tick?.();
    const n = policy.nodes[id];
    if (!n || n.key !== model.v6key(s)) throw Error('EXACT_STATE');
    if (stopMemo.has(id)) return stopMemo.get(id);
    let v;
    if (n.choice === null || n.lost) {
      v = {p: s.score >= model.target ? ONE : ZERO, d: ZERO, a: ZERO, ev: R(s.score), fl: R(s.score)};
    } else {
      const actKey = JSON.stringify(n.choice);
      const act = model.choices(s).find(a =>
        JSON.stringify(a.raw ?? a) === actKey || JSON.stringify({...a, raw: undefined}) === actKey
      );
      if (!act) throw Error('EXACT_ACTION');
      const br = model.branches(s, act);
      if (br.length !== n.edges.length) throw Error('EXACT_COVERAGE');
      v = {p: ZERO, d: act.type === 'drink' ? ONE : ZERO, a: act.type === 'skip' ? ZERO : ONE, ev: ZERO, fl: null};
      br.forEach((b, i) => {
        const e = n.edges[i];
        if (e.index !== b.index || e.key !== model.v6key(b.s)) throw Error('EXACT_EDGE');
        const c = walkStopped(b.s, e.next);
        v.ev = add(v.ev, mul(b.p, c.ev));
        v.fl = v.fl === null || cmp(c.fl, v.fl) < 0 ? c.fl : v.fl;
        v.p = add(v.p, mul(b.p, c.p));
        v.d = add(v.d, mul(b.p, c.d));
        v.a = add(v.a, mul(b.p, c.a));
      });
    }
    stopMemo.set(id, v);
    return v;
  }

  const fullP = walkFull(model.root, policy.root, false, 0);
  const st = walkStopped(model.root, policy.root);
  if (str(fullP) !== str(st.p)) throw Error('TECNAI_REPLAY_P');
  return {
    p: str(st.p),
    d: str(st.d),
    a: str(st.a),
    ev: str(st.ev),
    floor: str(st.fl),
  };
}

function verifiedBestFromReplay(best, stopped) {
  const out = {
    p: stopped.p,
    d: stopped.d,
    a: stopped.a,
    pNum: toNum(parse(stopped.p)),
    dNum: toNum(parse(stopped.d)),
    aNum: toNum(parse(stopped.a)),
  };
  if (best.ev != null) {
    out.ev = stopped.ev;
    out.evNum = toNum(parse(stopped.ev));
  }
  if (best.floor != null) {
    out.floor = stopped.floor;
    out.floorNum = toNum(parse(stopped.floor));
  }
  return out;
}

function verifyExactReplay(model, policy, best, playOnLost, playOnLostDrinks, tick, lostProofOpts) {
  tick?.();
  const replay = evalPolicyExact(model, policy);
  tick?.();
  if (replay.p !== best.p) throw Error('TECNAI_REPLAY_P');
  const hasLostNodes = policy.nodes.some(n => n.lost);
  let stopped;
  if (!hasLostNodes) {
    stopped = {p: replay.p, d: replay.d, a: replay.a, ev: replay.ev, floor: replay.floor};
  } else {
    stopped = evalStoppedAtLost(model, policy, playOnLost, playOnLostDrinks, tick, lostProofOpts);
  }
  if (stopped.p !== best.p) throw Error('TECNAI_REPLAY_P');
  if (stopped.d !== best.d || stopped.a !== best.a) throw Error('TECNAI_REPLAY_DA');
  if (best.ev != null && stopped.ev !== best.ev) throw Error('TECNAI_REPLAY_EV');
  if (best.floor != null && stopped.floor !== best.floor) throw Error('TECNAI_REPLAY_FLOOR');
  return {replay, verifiedBest: verifiedBestFromReplay(best, stopped)};
}

function buildReqOpts(opts = {}, {isWasm = true} = {}) {
  const isMax = !opts.criterion || opts.criterion === 'max';
  const alpha = isMax
    ? undefined
    : (Object.hasOwn(CRITERION_ALPHA, opts.criterion) ? CRITERION_ALPHA[opts.criterion] : opts.alpha);
  const order = Array.isArray(opts.order) ? opts.order : String(opts.order || 'dpa');
  const extras = Array.isArray(opts.extras) ? opts.extras : [];
  const alsoMax = !isMax && Boolean(opts.alsoMax ?? opts.both);
  const playOnLost = opts.playOnLost !== false;
  const budget = normalizeSolveBudget(opts, {isWasm});
  return {
    criterion: isMax ? 'max' : 'alpha',
    ...(alpha ? {alpha} : {}),
    alsoMax,
    order,
    extras,
    beyondGoal: Boolean(opts.beyondGoal),
    playOnLost,
    maxMs: budget.maxMs,
    maxStates: budget.maxStates,
    ...(Number.isFinite(budget.maxEstMiB) ? {maxEstMiB: Math.floor(budget.maxEstMiB)} : {}),
    ...(Number.isFinite(budget.maxHeapMiB) ? {maxHeapMiB: Math.floor(budget.maxHeapMiB)} : {}),
    ...(budget.caps ? {caps: budget.caps} : {}),
    ...(opts.capKeepProv ? {capKeepProv: true} : {}),
    ...(budget.hasExplicitMaxOps ? {maxOps: budget.maxOps} : {}),
  };
}

export function buildTecnaiSolveRequest(data, setup, target, opts = {}, {workers = 1, isWasm = true} = {}) {
  const ir = exportSetupIr(data, setup);
  const reqOpts = buildReqOpts(opts, {isWasm});
  return {
    ir,
    target,
    ...(Number.isSafeInteger(workers) && workers > 0 ? {workers} : {}),
    opts: reqOpts,
  };
}

function serializeRequestWithOptionalIr(data, setup, target, reqOpts, {workers = 1, stream = false, precompiledIrJson = null} = {}) {
  if (typeof precompiledIrJson === 'string' && precompiledIrJson.length > 0) {
    const parts = [`"ir":${precompiledIrJson}`, `"target":${JSON.stringify(target)}`];
    if (Number.isSafeInteger(workers) && workers > 0) parts.push(`"workers":${workers}`);
    if (stream) parts.push('"stream":true');
    parts.push(`"opts":${JSON.stringify(reqOpts)}`);
    return `{${parts.join(',')}}`;
  }
  const ir = exportSetupIr(data, setup);
  const req = {
    ir,
    target,
    ...(Number.isSafeInteger(workers) && workers > 0 ? {workers} : {}),
    ...(stream ? {stream: true} : {}),
    opts: reqOpts,
  };
  return req;
}

export function finishTecnaiSolve(data, setup, target, native, opts = {}, {solverLabel = 'Tecnai Wasm', start, tick, wasmMemoryBytes = null} = {}) {
  if (!native || (native.status !== 'complete' && native.status !== 'provisional')) {
    return null;
  }
  tick?.();
  const isMax = !opts.criterion || opts.criterion === 'max';
  const alsoMax = !isMax && Boolean(opts.alsoMax ?? opts.both);
  const playOnLost = opts.playOnLost !== false;
  const orderStr = Array.isArray(opts.order) ? opts.order.join('') : String(opts.order || 'dpa');
  const playOnLostDrinks = opts.playOnLostDrinks ?? !orderStr.toLowerCase().startsWith('d');
  const planMaxOps = Number.isSafeInteger(native.stats?.maxOps) && native.stats.maxOps > 0
    ? native.stats.maxOps
    : (opts.maxOps ?? 96);

  const horizonFree = Boolean(native.horizonFree);
  const explicitMaxOps = Number.isSafeInteger(opts.maxOps) && opts.maxOps > 0 ? opts.maxOps : null;
  const lostProofOpts = {horizonFree, explicitMaxOps};

  const model = {...tecnaiModel(data, setup, target, {canonicalOrder: true}), data};

  let maxPolicy = null;
  let maxReplay = null;
  let maxBest = fmtVal(native.maxBest);
  if (alsoMax && maxBest) {
    if (!Array.isArray(native.maxPolicyPlan)) throw Error('TECNAI_MISSING_MAX_PLAN');
    maxPolicy = materialize(model, native.maxPolicyPlan, planMaxOps, tick);
    const v = verifyExactReplay(model, maxPolicy, maxBest, playOnLost, playOnLostDrinks, tick, lostProofOpts);
    maxReplay = v.replay;
    maxBest = v.verifiedBest;
  }

  let best = fmtVal(native.best);
  let policy = null;
  let replay = null;
  if (best) {
    const canReuseMax = Boolean(
      native.alphaSameAsMax
      && maxPolicy
      && maxBest
      && best.p === maxBest.p
      && best.d === maxBest.d
      && best.a === maxBest.a
      && (best.ev ?? null) === (maxBest.ev ?? null)
      && (best.floor ?? null) === (maxBest.floor ?? null)
    );
    if (canReuseMax) {
      policy = maxPolicy;
      replay = maxReplay;
      best = maxBest;
    } else if (Array.isArray(native.policyPlan)) {
      policy = materialize(model, native.policyPlan, planMaxOps, tick);
      const v = verifyExactReplay(model, policy, best, playOnLost, playOnLostDrinks, tick, lostProofOpts);
      replay = v.replay;
      best = v.verifiedBest;
    } else if (!alsoMax) {
      throw Error('TECNAI_MISSING_PLAN');
    } else {
      throw Error('TECNAI_ALPHA_POLICY_MISMATCH');
    }
  } else if (!alsoMax && maxBest && Array.isArray(native.maxPolicyPlan)) {
    policy = materialize(model, native.maxPolicyPlan, planMaxOps, tick);
    const v = verifyExactReplay(model, policy, maxBest, playOnLost, playOnLostDrinks, tick, lostProofOpts);
    replay = v.replay;
    best = v.verifiedBest;
  }

  if (!best && !(alsoMax && maxBest)) {
    throw Error('TECNAI_NO_ANSWER');
  }
  tick();

  let tableRows = null;
  if (Array.isArray(native.tableRows) && native.tableRows.length > 0) {
    const rootActs = target > model.root.score ? model.choices(model.root) : [];
    tableRows = native.tableRows.map(row => {
      const rb = fmtVal(row.best);
      let nextChoice = null;
      if (rb && row.nextAction !== null && row.nextAction !== undefined) {
        const act = rootActs[row.nextAction];
        if (!act) throw Error('TECNAI_TABLE_ACTION');
        nextChoice = act.raw ?? act;
      }
      return {
        alpha: ALPHA_LABEL[row.alpha] ?? row.alpha,
        alphaRat: row.alpha,
        best: rb,
        nextChoice,
      };
    });
  }

  const isProvisional = native.status === 'provisional' || native.kind === 'provisional';
  const kind = isProvisional
    ? 'provisional'
    : (!horizonFree && (native.kind === 'optimal' || !native.kind))
      ? 'restricted'
      : (native.kind || 'optimal');
  const optimalityProven = !isProvisional && Boolean(native.optimalityProven) && horizonFree;
  const kindLabel = kind === 'optimal'
    ? '最適（証明済み）'
    : kind === 'provisional'
      ? '暫定（検証済みの方策、最適は未証明）'
      : !horizonFree
        ? '操作数上限内の最良'
        : '層の上限で展開を絞った範囲での最良（検証済みの方策、最適は未証明）';
  const proven = kind === 'provisional'
    ? ((best?.p === '1' || maxBest?.p === '1')
      ? '達成率 100% は最大（証明済み）。E[D]・E[A] の最適は未証明'
      : '証明できた範囲なし（暫定の達成率が最大かは未証明）')
    : '';

  const stats = {
    ...(native.stats || {}),
    elapsedMs: performance.now() - start,
    ...(wasmMemoryBytes !== null ? {wasmMemoryBytes} : {}),
  };

  return {
    model,
    result: {
      status: native.status,
      solver: solverLabel,
      kind,
      kindLabel,
      optimalityProven,
      horizonFree,
      scope: kind === 'restricted' ? (!horizonFree ? '操作数上限内の最良' : '絞った範囲の最良') : '',
      proven,
      ...(native.alpha ? {alpha: native.alpha} : {}),
      feasible: Boolean(native.feasible),
      ...(!isMax ? {meetsAlpha: Boolean(native.feasible)} : {}),
      ...(native.pMaxWithinHorizon != null ? {pMaxWithinHorizon: native.pMaxWithinHorizon} : {}),
      best,
      ...(native.maxScore && typeof native.maxScore.value === 'number' ? {maxScore: native.maxScore} : {}),
      extract: policy ? () => policy : null,
      policy,
      replay,
      ...(alsoMax && maxBest
        ? {
            maxResult: {
              best: maxBest,
              extract: maxPolicy ? () => maxPolicy : null,
              policy: maxPolicy,
              replay: maxReplay,
              solver: solverLabel,
            },
          }
        : {}),
      ...(tableRows ? {tableRows} : {}),
      ...(Array.isArray(native.trials) ? {trials: native.trials} : {}),
      stats,
    },
  };
}

export function finishTecnaiBeyondGoal(data, setup, target, native, opts = {}, {solverLabel = 'Tecnai Wasm', start, tick, wasmMemoryBytes = null} = {}) {
  if (!native || (native.status !== 'complete' && native.status !== 'provisional')) {
    return null;
  }
  tick?.();
  if (!native.best || !Array.isArray(native.policyPlan)) {
    throw Error('TECNAI_BEYOND_MISSING_PLAN');
  }
  const planMaxOps = Number.isSafeInteger(native.stats?.maxOps) && native.stats.maxOps > 0
    ? native.stats.maxOps
    : (opts.maxOps ?? 24);

  const model = {...tecnaiModel(data, setup, target, {canonicalOrder: true}), data};
  const policy = materialize(model, native.policyPlan, planMaxOps, tick, true);
  tick?.();
  const replay = evalPolicyExact(model, policy);
  tick?.();
  if (replay.p !== native.best.p || replay.ev !== native.best.ev || replay.floor !== native.best.floor) {
    throw Error('TECNAI_BEYOND_MISMATCH ' + JSON.stringify({
      native: {p: native.best.p, ev: native.best.ev, floor: native.best.floor},
      replay: {p: replay.p, ev: replay.ev, floor: replay.floor},
    }));
  }

  const reached = new Map();
  function reachedScore(state, id) {
    if (reached.has(id)) return reached.get(id);
    tick();
    const node = policy.nodes[id];
    let value = ZERO;
    if (node.choice === null) {
      if (state.score >= target) value = R(state.score);
    } else {
      const key = JSON.stringify(node.choice);
      const action = model.choices(state).find(a => JSON.stringify(a.raw ?? a) === key);
      if (!action) throw Error('TECNAI_BEYOND_ACTION');
      model.branches(state, action).forEach((b, i) => {
        value = add(value, mul(b.p, reachedScore(b.s, node.edges[i].next)));
      });
    }
    reached.set(id, value);
    return value;
  }
  const joint = replay.pRat.n ? reachedScore(model.root, policy.root) : null;
  const conditional = joint && R(joint.n * replay.pRat.d, joint.d * replay.pRat.n);
  const evIfReached = conditional ? str(conditional) : null;
  if (native.best.evIfReached !== undefined && native.best.evIfReached !== evIfReached) {
    throw Error('TECNAI_BEYOND_REACH_MISMATCH');
  }
  tick();

  const isProvisional = native.status === 'provisional' || native.kind === 'provisional';
  const dropped = native.stats?.dropped || 0;
  const horizonCut = native.stats?.horizonCut || 0;
  const horizonFree = Boolean(native.horizonFree) && horizonCut === 0;
  const exact = !isProvisional && dropped === 0 && horizonFree;
  const kind = isProvisional ? 'provisional' : (exact ? 'optimal' : 'restricted');
  const {p, pNum, d, dNum, a, aNum, ev, floor} = replay;
  const stats = {
    ...(native.stats || {}),
    policyNodes: policy.nodes.length,
    elapsedMs: performance.now() - start,
    ...(wasmMemoryBytes !== null ? {wasmMemoryBytes} : {}),
  };

  return {
    status: native.status,
    kind,
    optimalityProven: exact,
    horizonFree,
    kindLabel: exact
      ? '最適（証明済み）'
      : isProvisional
        ? '暫定（検証済みの方策、最適は未証明）'
        : !horizonFree
          ? '操作数上限内の最良'
          : '層の上限で展開を絞った範囲での最良（検証済みの方策、最適は未証明）',
    scope: exact
      ? '上限なしでも最適（操作数の上限で切った状態は0件）'
      : !horizonFree && !dropped
        ? `操作数の上限の範囲での最適（上限で切った状態 ${horizonCut} 件）`
        : !horizonFree && dropped
          ? `操作数上限（${horizonCut} 件）と層の上限（${dropped} 状態）で絞った範囲での最良`
          : `層の上限で ${dropped} 状態を展開しなかった範囲での最良`,
    objective: 'beyondGoal',
    solver: solverLabel,
    best: {
      p,
      pNum,
      d,
      dNum,
      a,
      aNum,
      ev,
      evNum: toNum(parse(ev)),
      floor,
      floorNum: Number(floor),
      evIfReached,
      evIfReachedNum: conditional ? toNum(conditional) : null,
    },
    ...(native.maxScore && typeof native.maxScore.value === 'number' ? {maxScore: native.maxScore} : {}),
    extract: () => policy,
    model,
    ...(Array.isArray(native.trials) ? {trials: native.trials} : {}),
    stats,
  };
}

export function tryTecnaiWasmSolve(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target) || opts.loopTab) {
    return {fallback: true, trapped: false};
  }
  if (opts.beyondGoal) {
    const bg = tryTecnaiWasmBeyondGoal(session, data, setup, target, opts);
    if (bg.fallback || bg.fatal) return bg;
    return {fallback: false, trapped: false, model: bg.result.model, result: bg.result};
  }
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 150_000));
  const deadline = start + maxMs;
  const tick = () => { if (performance.now() >= deadline) throw Error('TIME_LIMIT'); };
  try {
    tick();
    const caps = session.capabilities;
    if (!caps || !caps.has('solve-aegis')) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const reqOpts = buildReqOpts({...opts, maxMs}, {isWasm: true});
    const leftMs = Math.floor(deadline - performance.now());
    if (leftMs <= 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    reqOpts.maxMs = solverCallBudgetMs(leftMs);
    const canStream = Boolean((opts.onUpdate || opts.onProgress) && caps.has('stream-updates'));
    const payload = serializeRequestWithOptionalIr(data, setup, target, reqOpts, {
      workers: 1,
      stream: canStream,
      precompiledIrJson: opts.precompiledIrJson,
    });
    const onEvent = canStream ? ev => {
      if (!ev || typeof ev !== 'object' || performance.now() >= deadline) return;
      if (ev.type === 'progress' && typeof ev.stage === 'string') {
        opts.onProgress?.(ev.stage, Math.max(0, performance.now() - start));
        return;
      }
      if (ev.type === 'update' && ev.outcome && opts.onUpdate) {
        try {
          tick();
          const norm = normalizeStreamUpdateOutcome(ev.outcome);
          if (!norm) return;
          const verified = finishTecnaiSolve(data, setup, target, norm, opts, {
            solverLabel: 'Tecnai Wasm',
            start,
            tick,
            wasmMemoryBytes: session.lastMemoryBytes,
          });
          if (!verified || performance.now() >= deadline) return;
          opts.onUpdate(verified);
        } catch {
        }
      }
    } : null;
    const callRes = session.call('solve-aegis', payload, {onEvent});
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) {
      session.dropInstance();
      if (/SCORE_DEPENDENCE/.test(String(callRes.error))) {
        return {fallback: false, trapped: false, fatal: true, reason: 'SCORE_DEPENDENCE'};
      }
      return {fallback: true, trapped: false, reason: callRes.error};
    }
    tick();
    const native = callRes.result;
    if (!native || (native.status !== 'complete' && native.status !== 'provisional')) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    const done = finishTecnaiSolve(data, setup, target, native, opts, {
      solverLabel: 'Tecnai Wasm',
      start,
      tick,
      wasmMemoryBytes: session.lastMemoryBytes,
    });
    if (!done) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    return {fallback: false, trapped: false, model: done.model, result: done.result};
  } catch (e) {
    session.dropInstance();
    return {fallback: true, trapped: false, reason: String(e?.message || e)};
  }
}

export function tryTecnaiWasmBeyondGoal(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target) || opts.loopTab) {
    return {fallback: true, trapped: false};
  }
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 150_000));
  const deadline = start + maxMs;
  const tick = () => { if (performance.now() >= deadline) throw Error('TIME_LIMIT'); };
  try {
    tick();
    const caps = session.capabilities;
    if (!caps || !caps.has('solve-beyond-goal')) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const reqOpts = buildReqOpts({...opts, beyondGoal: true, maxMs}, {isWasm: true});
    const leftMs = Math.floor(deadline - performance.now());
    if (leftMs <= 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    reqOpts.maxMs = solverCallBudgetMs(leftMs);
    const canStream = Boolean((opts.onUpdate || opts.onProgress) && caps.has('stream-updates'));
    const payload = serializeRequestWithOptionalIr(data, setup, target, reqOpts, {
      workers: 1,
      stream: canStream,
      precompiledIrJson: opts.precompiledIrJson,
    });
    const onEvent = canStream ? ev => {
      if (!ev || typeof ev !== 'object' || performance.now() >= deadline) return;
      if (ev.type === 'progress' && typeof ev.stage === 'string') {
        opts.onProgress?.(ev.stage, Math.max(0, performance.now() - start));
        return;
      }
      if (ev.type === 'update' && ev.outcome && opts.onUpdate) {
        try {
          tick();
          const norm = normalizeStreamUpdateOutcome(ev.outcome);
          if (!norm) return;
          const verified = finishTecnaiBeyondGoal(data, setup, target, norm, opts, {
            solverLabel: 'Tecnai Wasm',
            start,
            tick,
            wasmMemoryBytes: session.lastMemoryBytes,
          });
          if (!verified || performance.now() >= deadline) return;
          opts.onUpdate(verified);
        } catch {
        }
      }
    } : null;
    const callRes = session.call('solve-beyond-goal', payload, {onEvent});
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) {
      session.dropInstance();
      if (/SCORE_DEPENDENCE/.test(String(callRes.error))) {
        return {fallback: false, trapped: false, fatal: true, reason: 'SCORE_DEPENDENCE'};
      }
      return {fallback: true, trapped: false, reason: callRes.error};
    }
    tick();
    const native = callRes.result;
    if (!native || (native.status !== 'complete' && native.status !== 'provisional')) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    const result = finishTecnaiBeyondGoal(data, setup, target, native, opts, {
      solverLabel: 'Tecnai Wasm',
      start,
      tick,
      wasmMemoryBytes: session.lastMemoryBytes,
    });
    if (!result) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    return {fallback: false, trapped: false, result};
  } catch (e) {
    session.dropInstance();
    return {fallback: true, trapped: false, reason: String(e?.message || e)};
  }
}

export function tryTecnaiWasmNoDrink(
  session,
  data,
  setup,
  target,
  {maxMs = 150_000, maxStates = WASM_MAX_STATES, wasmMaxStates = WASM_MAX_STATES, maxEstMiB, maxHeapMiB} = {},
) {
  if (!session || !Number.isSafeInteger(target)) {
    return {fallback: true, trapped: false};
  }
  const start = performance.now();
  const limitMs = Math.max(0, Math.floor(maxMs));
  const deadline = start + limitMs;
  const tick = () => { if (performance.now() >= deadline) throw Error('TIME_LIMIT'); };
  try {
    tick();
    const caps = session.capabilities;
    if (!caps || !caps.has('solve-aegis')) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const cleanSetup = {...setup, drinks: []};
    const req = buildTecnaiSolveRequest(
      data,
      cleanSetup,
      target,
      {
        criterion: 'max',
        order: 'pa',
        extras: [],
        playOnLost: false,
        maxMs: limitMs,
        maxStates: Math.min(maxStates, wasmMaxStates),
        ...(Number.isFinite(maxEstMiB) ? {maxEstMiB} : {}),
        ...(Number.isFinite(maxHeapMiB) ? {maxHeapMiB} : {}),
      },
      {workers: 1, isWasm: true},
    );
    const leftMs = Math.floor(deadline - performance.now());
    if (leftMs <= 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    req.opts.maxMs = solverCallBudgetMs(leftMs);
    const callRes = session.call('solve-aegis', req);
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) {
      session.dropInstance();
      if (/SCORE_DEPENDENCE/.test(String(callRes.error))) {
        return {fallback: false, trapped: false, fatal: true, reason: 'SCORE_DEPENDENCE'};
      }
      return {fallback: true, trapped: false, reason: callRes.error};
    }
    tick();
    const native = callRes.result;
    if (!native || native.status !== 'complete' || !native.best || !native.horizonFree || !Array.isArray(native.policyPlan)) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason || 'TECNAI_NODRINK_MISSING_PLAN'};
    }
    const planMaxOps = Number.isSafeInteger(native.stats?.maxOps) && native.stats.maxOps > 0 ? native.stats.maxOps : 96;
    const model = tecnaiModel(data, cleanSetup, target, {canonicalOrder: true});
    const policy = materialize(model, native.policyPlan, planMaxOps, tick);
    tick();
    const replay = evalPolicyExact(model, policy);
    tick();
    if (replay.p !== native.best.p) throw Error('TECNAI_NODRINK_REPLAY');
    return {
      fallback: false,
      trapped: false,
      result: {
        best: {...native.best, pNum: toNum(parse(native.best.p))},
        kind: 'optimal',
        solver: 'Tecnai Wasm',
      },
    };
  } catch (e) {
    session.dropInstance();
    return {fallback: true, trapped: false, reason: String(e?.message || e)};
  }
}

export function verifyTecnaiTableRows(data, setup, target, native, opts = {}, tick = null) {
  if (typeof opts === 'function') {
    tick = opts;
    opts = {};
  }
  const checkTick = typeof tick === 'function' ? tick : () => {};
  checkTick();
  if (!native || native.status !== 'complete' || !Array.isArray(native.tableRows) || native.tableRows.length === 0) {
    return null;
  }
  const playOnLost = opts.playOnLost !== false;
  const orderStr = Array.isArray(opts.order) ? opts.order.join('') : String(opts.order || 'dpa');
  const playOnLostDrinks = opts.playOnLostDrinks ?? !orderStr.startsWith('d');
  const planMaxOps = Number.isSafeInteger(native.stats?.maxOps) && native.stats.maxOps > 0
    ? native.stats.maxOps
    : (opts.maxOps ?? 96);

  const model = {...tecnaiModel(data, setup, target, {canonicalOrder: true}), data};
  const verifiedBest = fmtVal(native.best);
  if (verifiedBest) {
    if (!Array.isArray(native.policyPlan)) throw Error('TECNAI_TABLE_MISSING_PLAN');
    const policy = materialize(model, native.policyPlan, planMaxOps, checkTick);
    verifyExactReplay(model, policy, verifiedBest, playOnLost, playOnLostDrinks, checkTick);
  }

  const rootActs = target > model.root.score ? model.choices(model.root) : [];
  const tableRows = native.tableRows.map(row => {
    checkTick();
    const rb = fmtVal(row.best);
    if (!verifiedBest && rb) throw Error('TECNAI_TABLE_INFEASIBLE_MISMATCH');
    if (verifiedBest && row.alpha === '19/20') {
      if (!rb || rb.p !== verifiedBest.p || rb.d !== verifiedBest.d || rb.a !== verifiedBest.a) {
        throw Error('TECNAI_TABLE_BEST_MISMATCH');
      }
    }
    let nextChoice = null;
    if (rb && row.nextAction !== null && row.nextAction !== undefined) {
      const act = rootActs[row.nextAction];
      if (!act) throw Error('TECNAI_TABLE_ACTION');
      nextChoice = act.raw ?? act;
    }
    return {
      alpha: ALPHA_LABEL[row.alpha] ?? row.alpha,
      alphaRat: row.alpha,
      best: rb,
      nextChoice,
    };
  });
  const horizonFree = Boolean(native.horizonFree);
  const kind = !horizonFree && (native.kind === 'optimal' || !native.kind)
    ? 'restricted'
    : (native.kind || 'optimal');
  return {model, tableRows, kind, horizonFree};
}

export function tryTecnaiWasmStage(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target) || opts.loopTab) {
    return {fallback: true, trapped: false};
  }
  const stageKind = opts.stageKind || 'cap';
  if (opts.beyondGoal) {
    if (stageKind === 'exact') {
      const bg = tryTecnaiWasmBeyondGoal(session, data, setup, target, {...opts, caps: []});
      if (bg.fallback || bg.fatal) return bg;
      return {fallback: false, trapped: false, model: bg.result.model, result: bg.result};
    }
    const start = performance.now();
    const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 150_000));
    const deadline = start + maxMs;
    const tick = () => { if (performance.now() >= deadline) throw Error('TIME_LIMIT'); };
    try {
      tick();
      const caps = session.capabilities;
      if (!caps || !caps.has('solve-beyond-goal')) {
        session.dropInstance();
        return {fallback: true, trapped: false};
      }
      const reqOpts = buildReqOpts({...opts, beyondGoal: true, maxMs, maxStates: 1}, {isWasm: true});
      reqOpts.growthLimit = 1;
      const leftMs = Math.floor(deadline - performance.now());
      if (leftMs <= 0) {
        session.dropInstance();
        return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
      }
      reqOpts.maxMs = solverCallBudgetMs(leftMs);
      const canStream = Boolean((opts.onUpdate || opts.onProgress) && caps.has('stream-updates'));
      const payload = serializeRequestWithOptionalIr(data, setup, target, reqOpts, {
        workers: 1,
        stream: canStream,
        precompiledIrJson: opts.precompiledIrJson,
      });
      const onEvent = canStream ? ev => {
        if (!ev || typeof ev !== 'object' || performance.now() >= deadline) return;
        if (ev.type === 'progress' && typeof ev.stage === 'string') {
          opts.onProgress?.(ev.stage, Math.max(0, performance.now() - start));
          return;
        }
        if (ev.type === 'update' && ev.outcome && opts.onUpdate) {
          try {
            tick();
            const verified = finishTecnaiBeyondGoal(data, setup, target, ev.outcome, opts, {
              solverLabel: 'Tecnai Wasm',
              start,
              tick,
              wasmMemoryBytes: session.lastMemoryBytes,
            });
            if (!verified || performance.now() >= deadline) return;
            opts.onUpdate(verified);
          } catch {
          }
        }
      } : null;
      const callRes = session.call('solve-beyond-goal', payload, {onEvent});
      if (callRes.trapped) return {fallback: true, trapped: true};
      if (callRes.unavailable) return {fallback: true, trapped: false};
      if (callRes.error) {
        session.dropInstance();
        if (/SCORE_DEPENDENCE/.test(String(callRes.error))) {
          return {fallback: false, trapped: false, fatal: true, reason: 'SCORE_DEPENDENCE'};
        }
        return {fallback: true, trapped: false, reason: callRes.error};
      }
      tick();
      const native = callRes.result;
      if (!native || (native.status !== 'complete' && native.status !== 'provisional')) {
        session.dropInstance();
        return {fallback: true, trapped: false, reason: native?.reason};
      }
      const result = finishTecnaiBeyondGoal(data, setup, target, native, opts, {
        solverLabel: 'Tecnai Wasm',
        start,
        tick,
        wasmMemoryBytes: session.lastMemoryBytes,
      });
      if (!result) {
        session.dropInstance();
        return {fallback: true, trapped: false, reason: native?.reason};
      }
      return {fallback: false, trapped: false, model: result.model, result};
    } catch (e) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: String(e?.message || e)};
    }
  }

  if (stageKind === 'exact') {
    return tryTecnaiWasmSolve(session, data, setup, target, {...opts, caps: []});
  }

  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 150_000));
  const deadline = start + maxMs;
  const tick = () => { if (performance.now() >= deadline) throw Error('TIME_LIMIT'); };
  try {
    tick();
    const caps = session.capabilities;
    if (!caps || !caps.has('solve-tomahawk')) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const isMax = !opts.criterion || opts.criterion === 'max';
    const frontierEps = isMax ? 0 : (opts.frontierEps ?? 1e-3);
    const reqOpts = buildReqOpts({...opts, maxMs, maxOps: opts.maxOps ?? 24}, {isWasm: true});
    delete reqOpts.caps;
    reqOpts.layerCap = opts.layerCap ?? 20_000;
    reqOpts.frontierEps = frontierEps;
    reqOpts.tableAlphas = !isMax;
    reqOpts.withSameEval = false;
    if (opts.heatEst) reqOpts.heatEst = opts.heatEst;
    const leftMs = Math.floor(deadline - performance.now());
    if (leftMs <= 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    reqOpts.maxMs = solverCallBudgetMs(leftMs);
    const payload = serializeRequestWithOptionalIr(data, setup, target, reqOpts, {
      workers: 1,
      stream: false,
      precompiledIrJson: opts.precompiledIrJson,
    });
    const callRes = session.call('solve-tomahawk', payload);
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) {
      session.dropInstance();
      if (/SCORE_DEPENDENCE/.test(String(callRes.error))) {
        return {fallback: false, trapped: false, fatal: true, reason: 'SCORE_DEPENDENCE'};
      }
      return {fallback: true, trapped: false, reason: callRes.error};
    }
    tick();
    const native = callRes.result;
    if (!native || (native.status !== 'complete' && native.status !== 'provisional')) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    const dropped = native.stats?.dropped ?? 0;
    const exactWin = Boolean(
      native.status === 'complete'
      && native.optimalityProven
      && native.horizonFree
      && dropped === 0
      && frontierEps === 0,
    );
    const label = opts.stageLabel || `Tomahawk（層の上限 ${reqOpts.layerCap}）`;
    const trial = {
      solver: exactWin ? `${label}・上限に当たらず完了` : label,
      status: native.status,
      reason: native.reason || null,
      ms: Math.round(performance.now() - start),
      ...(native.best ? {best: [native.best.p, native.best.d, native.best.a]} : {}),
    };
    const normalized = exactWin
      ? {...native, trials: [trial]}
      : {...native, status: 'provisional', kind: 'provisional', optimalityProven: false, trials: [trial]};
    const done = finishTecnaiSolve(data, setup, target, normalized, opts, {
      solverLabel: 'Tecnai Wasm',
      start,
      tick,
      wasmMemoryBytes: session.lastMemoryBytes,
    });
    if (!done) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: native?.reason};
    }
    return {fallback: false, trapped: false, model: done.model, result: done.result};
  } catch (e) {
    session.dropInstance();
    return {fallback: true, trapped: false, reason: String(e?.message || e)};
  }
}

export function tryTecnaiWasmTable(session, data, setup, target, opts = {}) {
  if (!session || !Number.isSafeInteger(target) || opts.loopTab) {
    return {fallback: true, trapped: false};
  }
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 150_000));
  const deadline = start + maxMs;
  const tick = () => { if (performance.now() >= deadline) throw Error('TIME_LIMIT'); };
  try {
    tick();
    const caps = session.capabilities;
    if (!caps || !caps.has('solve-tomahawk')) {
      session.dropInstance();
      return {fallback: true, trapped: false};
    }
    const reqOpts = buildReqOpts({
      criterion: '95',
      alsoMax: false,
      order: opts.order || 'dpa',
      extras: opts.extras || [],
      playOnLost: opts.playOnLost !== false,
      maxMs,
      maxStates: opts.maxStates,
      maxEstMiB: opts.maxEstMiB,
      maxHeapMiB: opts.maxHeapMiB,
      wasmMaxStates: opts.wasmMaxStates,
      ...(opts.maxOps !== undefined && opts.maxOps !== null ? {maxOps: opts.maxOps} : {}),
    }, {isWasm: true});
    delete reqOpts.caps;
    reqOpts.tableAlphas = true;
    reqOpts.withSameEval = false;
    if (opts.maxOps === undefined || opts.maxOps === null) {
      reqOpts.autoHorizon = true;
      reqOpts.horizonSteps = [24, 48, 96];
    }
    const estMem = Number.isFinite(opts.maxEstMiB) && Number.isFinite(opts.maxHeapMiB)
      ? Math.min(opts.maxEstMiB, opts.maxHeapMiB)
      : (Number.isFinite(opts.maxEstMiB) ? opts.maxEstMiB : opts.maxHeapMiB);
    const byMem = Number.isFinite(estMem) ? Math.floor(estMem * 1_048_576 / GROWTH_BYTES) : Infinity;
    const growthLimit = Math.min(reqOpts.maxStates, byMem);
    if (Number.isFinite(growthLimit)) reqOpts.growthLimit = Math.max(0, growthLimit);
    const leftMs = Math.floor(deadline - performance.now());
    if (leftMs <= 0) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    }
    reqOpts.maxMs = solverCallBudgetMs(leftMs);
    const payload = serializeRequestWithOptionalIr(data, setup, target, reqOpts, {
      workers: 1,
      stream: false,
      precompiledIrJson: opts.precompiledIrJson,
    });
    const callRes = session.call('solve-tomahawk', payload);
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) {
      session.dropInstance();
      if (/SCORE_DEPENDENCE/.test(String(callRes.error))) {
        return {fallback: false, trapped: false, fatal: true, reason: 'SCORE_DEPENDENCE'};
      }
      return {fallback: true, trapped: false, reason: callRes.error};
    }
    const verified = verifyTecnaiTableRows(data, setup, target, callRes.result, opts, tick);
    if (!verified) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: callRes.result?.reason || 'INCOMPLETE'};
    }
    return {fallback: false, trapped: false, ...verified};
  } catch (e) {
    session.dropInstance();
    return {fallback: true, trapped: false, reason: String(e?.message || e)};
  }
}

export function tryTecnaiWasmMaxScore(session, data, setup, opts = {}) {
  if (!session) return {fallback: true, trapped: false};
  const start = performance.now();
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? 30_000));
  const deadline = start + maxMs;
  try {
    const caps = session.capabilities;
    if (!caps || !caps.has('solve-max-score')) {
      return {fallback: true, trapped: false};
    }
    const reqOpts = buildReqOpts({...opts, maxMs}, {isWasm: true});
    const leftMs = Math.floor(deadline - performance.now());
    if (leftMs <= 0) return {fallback: true, trapped: false, reason: 'TIME_LIMIT'};
    reqOpts.maxMs = solverCallBudgetMs(leftMs);
    const target = Number.isSafeInteger(opts.target) ? opts.target : 0;
    const payload = serializeRequestWithOptionalIr(data, setup, target, reqOpts, {
      workers: 1,
      stream: false,
      precompiledIrJson: opts.precompiledIrJson,
    });
    const callRes = session.call('solve-max-score', payload);
    if (callRes.trapped) return {fallback: true, trapped: true};
    if (callRes.unavailable) return {fallback: true, trapped: false};
    if (callRes.error) {
      session.dropInstance();
      return {fallback: true, trapped: false, reason: callRes.error};
    }
    return {fallback: false, trapped: false, result: callRes.result};
  } catch (e) {
    session.dropInstance();
    return {fallback: true, trapped: false, reason: String(e?.message || e)};
  }
}
