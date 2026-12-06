import {cmp, parse, R} from '../engine/src/rational.mjs?v=1.26.0';

export const DEFAULT_BROWSER_BUDGET_MIB = 2400;
export const DEFAULT_HEAP_BUDGET_MIB = 3000;
export const LOW_MEM_BROWSER_CAP_MIB = 1200;
export const MIN_PARALLEL_BUDGET_MIB = 256;
export const MAX_BROWSER_POOL_SIZE = 4;

const ALPHA_RAT = Object.freeze({
  '95': R(19, 20),
  '99': R(99, 100),
  '100': R(1, 1),
});

export function postWithWasm(w, msg, {tecnaiWasmModule = null} = {}) {
  if (!tecnaiWasmModule) {
    w.postMessage(msg);
    return;
  }
  try {
    w.postMessage({...msg, tecnaiWasmModule});
  } catch {
    w.postMessage(msg);
  }
}

export function normalizeTotalBudgetMiB(opts = {}, {deviceMemory, isPcMode = false} = {}) {
  const hasEst = opts && 'maxEstMiB' in opts && opts.maxEstMiB !== undefined;
  const hasHeap = opts && 'maxHeapMiB' in opts && opts.maxHeapMiB !== undefined;
  const est = hasEst && Number.isFinite(opts.maxEstMiB) ? opts.maxEstMiB : DEFAULT_BROWSER_BUDGET_MIB;
  const heap = hasHeap && Number.isFinite(opts.maxHeapMiB) ? opts.maxHeapMiB : DEFAULT_HEAP_BUDGET_MIB;
  let total = Math.min(est, heap);
  if (!isPcMode && !hasEst && !hasHeap) {
    const devMem = Number.isFinite(deviceMemory) ? deviceMemory : (globalThis.navigator?.deviceMemory ?? 8);
    if (devMem <= 4) total = Math.min(total, LOW_MEM_BROWSER_CAP_MIB);
  }
  return Math.max(0, Math.floor(total));
}

export function selectPoolSize({hardwareConcurrency, deviceMemory, totalBudgetMiB, isPcMode = false} = {}) {
  const cores = Number.isFinite(hardwareConcurrency)
    ? hardwareConcurrency
    : (globalThis.navigator?.hardwareConcurrency ?? 2);
  if (isPcMode) {
    return cores >= 6 ? 3 : 2;
  }
  if (Number.isFinite(totalBudgetMiB) && totalBudgetMiB < MIN_PARALLEL_BUDGET_MIB) {
    return 1;
  }
  const devMem = Number.isFinite(deviceMemory)
    ? deviceMemory
    : (globalThis.navigator?.deviceMemory ?? 8);
  if (devMem <= 2 || cores <= 1) return 1;
  const raw = Math.min(MAX_BROWSER_POOL_SIZE, Math.max(2, cores >= 4 ? cores - 1 : cores));
  if (devMem <= 4) return Math.min(2, raw);
  return raw;
}

export function partitionMemoryBudget(totalBudgetMiB, roles) {
  if (!Array.isArray(roles) || roles.length === 0) return [];
  const total = Math.max(0, Math.floor(totalBudgetMiB));
  if (roles.length === 1) return [total];
  if (total < roles.length) {
    return roles.map((_, i) => (i < total ? 1 : 0));
  }
  const exactIdx = roles.indexOf('exact');
  const desired = roles.map(role => {
    if (role === 'exact') return 0;
    if (role === 'capLarge') return Math.max(1, Math.min(512, Math.floor(total * 0.22)));
    return Math.max(1, Math.min(384, Math.floor(total * 0.16)));
  });

  if (exactIdx >= 0) {
    const minExact = Math.max(1, Math.floor(total * 0.4));
    const sideAvail = Math.max(roles.length - 1, total - minExact);
    let sideSum = desired.reduce((a, b) => a + b, 0);
    if (sideSum > sideAvail) {
      const scale = sideAvail / sideSum;
      for (let i = 0; i < desired.length; i++) {
        if (i !== exactIdx) desired[i] = Math.max(1, Math.floor(desired[i] * scale));
      }
      sideSum = desired.reduce((a, b) => a + b, 0);
      for (let i = desired.length - 1; i >= 0 && sideSum > sideAvail; i--) {
        if (i !== exactIdx && desired[i] > 1) {
          const cut = Math.min(desired[i] - 1, sideSum - sideAvail);
          desired[i] -= cut;
          sideSum -= cut;
        }
      }
    }
    desired[exactIdx] = Math.max(1, total - sideSum);
    return desired;
  }

  let sum = desired.reduce((a, b) => a + b, 0);
  if (sum > total) {
    const scale = total / sum;
    for (let i = 0; i < desired.length; i++) desired[i] = Math.max(1, Math.floor(desired[i] * scale));
    sum = desired.reduce((a, b) => a + b, 0);
    for (let i = desired.length - 1; i >= 0 && sum > total; i--) {
      if (desired[i] > 1) {
        const cut = Math.min(desired[i] - 1, sum - total);
        desired[i] -= cut;
        sum -= cut;
      }
    }
  } else if (sum < total) {
    const bonus = Math.floor((total - sum) / desired.length);
    let rem = total - sum - bonus * desired.length;
    for (let i = 0; i < desired.length; i++) {
      desired[i] += bonus + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
    }
  }
  return desired;
}

export function buildAegisCapQueue(setup, opts = {}) {
  const caps = Array.isArray(opts.caps) ? opts.caps.filter(c => Number.isSafeInteger(c) && c > 0) : [20_000, 100_000];
  if (!caps.length) return [];
  const hasDrinks = Boolean(setup?.drinks?.length);
  const orderStr = Array.isArray(opts.order) ? opts.order.join('') : String(opts.order || 'dpa');
  const wantsDrinks = hasDrinks && orderStr.includes('d');
  const drinkFirst = wantsDrinks && orderStr.startsWith('d');
  const out = [];
  for (const cap of caps) {
    const heat = {
      kind: 'cap',
      layerCap: cap,
      heatEst: {lambda: 8, hold: 1},
      role: cap > 20_000 ? 'capLarge' : 'cap',
      label: `Tomahawk（層の上限 ${cap}・熱意の見込み）`,
    };
    const drink = {
      kind: 'cap',
      layerCap: cap,
      heatEst: {lambda: 8, hold: 1, drink: 1},
      role: cap > 20_000 ? 'capLarge' : 'cap',
      label: `Tomahawk（層の上限 ${cap}・熱意の見込み・ドリンク後回し）`,
    };
    if (wantsDrinks) {
      out.push(drinkFirst ? drink : heat);
      out.push(drinkFirst ? heat : drink);
    } else {
      out.push(heat);
    }
  }
  for (const cap of caps) {
    out.push({
      kind: 'cap',
      layerCap: cap,
      heatEst: null,
      role: cap > 20_000 ? 'capLarge' : 'cap',
      label: `Tomahawk（層の上限 ${cap}）`,
    });
  }
  return out;
}

export function buildBeyondGoalCapQueue(opts = {}) {
  const caps = Array.isArray(opts.caps) ? opts.caps.filter(c => Number.isSafeInteger(c) && c > 0) : [20_000, 100_000];
  return caps.map(cap => ({
    kind: 'cap',
    caps: [cap],
    layerCap: cap,
    role: cap > 20_000 ? 'capLarge' : 'cap',
    label: `Tomahawk（届いた先まで、層の上限 ${cap}・熱意の見込み）`,
  }));
}

function ratOf(valStr, numFallback = null) {
  if (valStr != null) {
    try { return parse(valStr); } catch {}
  }
  if (Number.isFinite(numFallback)) return R(Math.round(numFallback * 1e6), 1e6);
  return null;
}

function cmpMetric(x, y, key) {
  const rx = ratOf(x?.[key], x?.[key + 'Num']);
  const ry = ratOf(y?.[key], y?.[key + 'Num']);
  if (!rx && !ry) return 0;
  if (!rx) return -1;
  if (!ry) return 1;
  const c = cmp(rx, ry);
  return key === 'p' || key === 'ev' || key === 'floor' ? c : -c;
}

export function sameBestVal(a, b, extras = []) {
  if (!a || !b) return false;
  if (a.p !== b.p || a.d !== b.d || a.a !== b.a) return false;
  for (const ex of extras || []) {
    if ((a[ex] ?? null) !== (b[ex] ?? null)) return false;
  }
  return true;
}

export function compareGuiBest(a, b, opts = {}) {
  if (!a?.best) return false;
  if (!b?.best) return true;
  const x = a.best, y = b.best;
  if (opts.beyondGoal) {
    for (const k of ['p', 'ev', 'floor']) {
      const c = cmpMetric(x, y, k);
      if (c !== 0) return c > 0;
    }
    return false;
  }
  const crit = opts.criterion || 'max';
  const order = Array.isArray(opts.order) ? opts.order : String(opts.order || 'dpa').split('');
  const extras = Array.isArray(opts.extras) ? opts.extras : [];
  if (crit !== 'max') {
    const al = ALPHA_RAT[crit] ?? R(Number(crit), 100);
    const px = ratOf(x.p, x.pNum), py = ratOf(y.p, y.pNum);
    const ma = px ? cmp(px, al) >= 0 : false;
    const mb = py ? cmp(py, al) >= 0 : false;
    if (ma !== mb) return ma;
    if (!ma) {
      const pc = cmpMetric(x, y, 'p');
      if (pc !== 0) return pc > 0;
    }
    for (const k of order) {
      const c = cmpMetric(x, y, k);
      if (c !== 0) return c > 0;
    }
    for (const ex of extras) {
      const c = cmpMetric(x, y, ex);
      if (c !== 0) return c > 0;
    }
    return false;
  }
  const pc = cmpMetric(x, y, 'p');
  if (pc !== 0) return pc > 0;
  const rest = order.filter(k => k !== 'p');
  if (!rest.includes('d') && order.includes('d')) rest.push('d');
  for (const k of rest) {
    const c = cmpMetric(x, y, k);
    if (c !== 0) return c > 0;
  }
  for (const ex of extras) {
    const c = cmpMetric(x, y, ex);
    if (c !== 0) return c > 0;
  }
  return false;
}

export function mergeBothResults(bestMax, bestAlpha, opts = {}) {
  if (!bestMax && !bestAlpha) return null;
  const crit = opts.criterion || '95';
  const al = ALPHA_RAT[crit] ?? R(Number(crit), 100);
  const base = bestMax ?? bestAlpha;
  const out = {...base, criterion: 'max', meetsAlpha: null};
  delete out.alt;
  delete out.altSame;
  delete out.alphaSameAsMax;
  if (!bestAlpha || !bestAlpha.best) return out;
  const same = sameBestVal(out.best, bestAlpha.best, opts.extras);
  if (same) {
    out.altSame = crit;
    out.alphaSameAsMax = true;
  } else {
    const px = ratOf(bestAlpha.best.p, bestAlpha.best.pNum);
    out.alt = {
      ...bestAlpha,
      criterion: crit,
      meetsAlpha: Boolean(px && cmp(px, al) >= 0),
    };
    delete out.alt.alt;
    delete out.alt.altSame;
    delete out.alt.alphaSameAsMax;
    out.alphaSameAsMax = false;
  }
  return out;
}

export function createWorkerPool({createWorker, isPcMode = () => Boolean(globalThis.PC_MODE), getHardware = null} = {}) {
  let solveGen = 0;
  let idleWorkers = [];
  let activeWorkers = new Set();
  let pinnedWorkers = new Set();
  let pinnedBusyWorkers = new Set();
  let mainWorker = null;
  let resumable = false;
  let followable = false;
  let partial = false;
  let expandSeq = 0;
  let expandCb = new Map();
  let expandTargets = new Map();
  let nextPoolTreeKey = 1;
  let activeTimer = null;
  let noDrinkState = null;
  const workerCsvMap = new WeakMap();

  function hardware() {
    if (typeof getHardware === 'function') return getHardware() || {};
    return {
      hardwareConcurrency: globalThis.navigator?.hardwareConcurrency ?? 2,
      deviceMemory: globalThis.navigator?.deviceMemory ?? 8,
    };
  }

  function acquireWorker(role = 'main') {
    if (!isPcMode() && idleWorkers.length > 0) {
      const w = idleWorkers.pop();
      activeWorkers.add(w);
      return w;
    }
    const w = createWorker(role);
    activeWorkers.add(w);
    return w;
  }

  function postForWorker(w, msg, {csv = null, tecnaiWasmModule = null} = {}) {
    if (!isPcMode() && csv) {
      if (workerCsvMap.get(w) !== csv) {
        workerCsvMap.set(w, csv);
        w.postMessage({type: 'init', csv});
      }
      postWithWasm(w, msg, {tecnaiWasmModule});
    } else {
      postWithWasm(w, csv ? {...msg, csv} : msg, {tecnaiWasmModule});
    }
  }

  function releaseWorker(w, {keepWarm = true, maxIdle = MAX_BROWSER_POOL_SIZE} = {}) {
    if (!w) return;
    activeWorkers.delete(w);
    w.onmessage = null;
    w.onerror = null;
    if (pinnedWorkers.has(w)) return;
    if (keepWarm && !isPcMode() && idleWorkers.length < maxIdle) {
      idleWorkers.push(w);
    } else {
      try { w.terminate(); } catch {}
    }
  }

  function resolveExpand(at, payload) {
    const entry = expandCb.get(at);
    if (!entry) return;
    expandCb.delete(at);
    entry.cb?.(payload);
  }

  function failPendingExpandsForWorker(w, error = '中止しました') {
    for (const [at, entry] of [...expandCb.entries()]) {
      if (entry.worker === w) {
        expandCb.delete(at);
        entry.cb?.({error});
      }
    }
  }

  function killWorker(w, {expandError = '中止しました'} = {}) {
    if (!w) return;
    activeWorkers.delete(w);
    pinnedWorkers.delete(w);
    pinnedBusyWorkers.delete(w);
    idleWorkers = idleWorkers.filter(x => x !== w);
    for (const [k, target] of expandTargets) {
      if (target.worker === w) expandTargets.delete(k);
    }
    w.onmessage = null;
    w.onerror = null;
    try { w.terminate(); } catch {}
    failPendingExpandsForWorker(w, expandError);
  }

  function remapTree(tree, worker, genId) {
    if (!tree || typeof tree !== 'object') return tree;
    const localKey = tree.key;
    if (localKey === undefined || localKey === null) return tree;
    const poolKey = nextPoolTreeKey++;
    expandTargets.set(poolKey, {worker, localKey, genId});
    const nodes = Array.isArray(tree.nodes)
      ? tree.nodes.map(n => (n && n.cut && n.key === localKey ? {...n, key: poolKey} : n))
      : tree.nodes;
    return {...tree, key: poolKey, nodes};
  }

  function remapResultTrees(result, worker, genId) {
    if (!result || typeof result !== 'object') return result;
    const out = {...result};
    if (out.tree) out.tree = remapTree(out.tree, worker, genId);
    if (out.alt?.tree) out.alt = {...out.alt, tree: remapTree(out.alt.tree, worker, genId)};
    return out;
  }

  function clearTimer() {
    if (activeTimer !== null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
  }

  function clearExpandState({keepIdle = true} = {}) {
    for (const entry of [...expandCb.values()]) entry.cb?.({error: '中止しました'});
    expandCb.clear();
    expandTargets.clear();
    for (const w of [...pinnedWorkers]) {
      pinnedWorkers.delete(w);
      const wasBusy = pinnedBusyWorkers.delete(w);
      if (w !== mainWorker && !activeWorkers.has(w)) {
        w.onmessage = null;
        w.onerror = null;
        if (!wasBusy && keepIdle && !isPcMode() && idleWorkers.length < MAX_BROWSER_POOL_SIZE) {
          idleWorkers.push(w);
        } else {
          try { w.terminate(); } catch {}
        }
      }
    }
    pinnedBusyWorkers.clear();
  }

  function discardNoDrink(genId = undefined) {
    if (!noDrinkState) return;
    if (genId !== undefined && noDrinkState.genId !== genId) return;
    const st = noDrinkState;
    noDrinkState = null;
    if (st.worker) killWorker(st.worker);
  }

  function launchNoDrink(genId, {csv, setup, target, calcSettings, maxMs, maxEstMiB, maxHeapMiB, tecnaiWasmModule}, onFinishFree = null) {
    discardNoDrink();
    const w = acquireWorker('noDrink');
    const st = {genId, status: 'pending', result: null, error: null, worker: w, listener: null};
    noDrinkState = st;
    const finish = (ok, val) => {
      if (noDrinkState !== st || genId !== solveGen) {
        killWorker(w);
        return;
      }
      st.worker = null;
      releaseWorker(w, {keepWarm: !isPcMode()});
      st.status = ok ? 'done' : 'error';
      if (ok) st.result = val;
      else st.error = val;
      const l = st.listener;
      st.listener = null;
      if (l) {
        if (ok) l.done?.(val);
        else l.error?.(val);
      }
      onFinishFree?.();
    };
    w.onmessage = e => {
      const d = e.data;
      if (noDrinkState !== st || genId !== solveGen) return;
      if (d.genId !== undefined && d.genId !== genId) return;
      if (d.type === 'noDrink') finish(true, d.result);
      else if (d.type === 'error') finish(false, d.message);
    };
    w.onerror = e => finish(false, '計算のスレッドで問題が起きました：' + (e?.message || '読み込みの失敗'));
    const msg = {
      type: 'noDrink',
      id: genId,
      genId,
      role: 'noDrink',
      setup,
      target,
      calcSettings,
      maxMs,
      ...(Number.isFinite(maxEstMiB) ? {maxEstMiB} : {}),
      ...(Number.isFinite(maxHeapMiB) ? {maxHeapMiB} : {}),
      dropAfterCall: true,
    };
    postForWorker(w, msg, {csv, tecnaiWasmModule});
    return st;
  }

  function claimNoDrink(genId, handlers) {
    if (!noDrinkState || noDrinkState.genId !== genId) return false;
    const st = noDrinkState;
    if (st.status === 'done') {
      noDrinkState = null;
      handlers.done?.(st.result);
      return 'done';
    }
    if (st.status === 'error') {
      noDrinkState = null;
      handlers.error?.(st.error);
      return 'done';
    }
    st.listener = handlers;
    return 'pending';
  }

  function noDrinkRunning() {
    return Boolean(noDrinkState && noDrinkState.status === 'pending');
  }

  function cancelSolve({keepNoDrink = false, keepIdle = false} = {}) {
    ++solveGen;
    clearTimer();
    if (!keepNoDrink) discardNoDrink();
    for (const w of [...activeWorkers]) {
      if (keepNoDrink && noDrinkState?.worker === w) continue;
      killWorker(w);
    }
    if (!keepIdle) {
      for (const w of [...idleWorkers]) {
        killWorker(w);
      }
    }
    if (mainWorker) {
      killWorker(mainWorker);
      mainWorker = null;
    }
    resumable = false;
    followable = false;
    partial = false;
    clearExpandState({keepIdle});
  }

  function reserveGeneration({reuseFollow = false, prewarm = false, prewarmMain = false} = {}) {
    const canReuse = Boolean(reuseFollow && mainWorker && followable);
    if (!canReuse) {
      cancelSolve({keepIdle: true});
      if ((prewarm || prewarmMain) && !isPcMode() && idleWorkers.length === 0) {
        idleWorkers.push(createWorker('main'));
      }
    } else {
      ++solveGen;
      clearTimer();
      discardNoDrink();
    }
    return {genId: solveGen, reuse: canReuse};
  }

  function runTableWorker(genId, {csv, setup, target, opts, calcSettings, maxMs, budgetMiB, tecnaiWasmModule, precompiledIrJson = null}, onDone) {
    if (genId !== solveGen) return;
    const w = acquireWorker('table');
    const finish = msg => {
      if (genId !== solveGen) { killWorker(w); return; }
      releaseWorker(w, {keepWarm: !isPcMode()});
      onDone(msg);
    };
    w.onmessage = e => {
      const d = e.data;
      if (genId !== solveGen) return;
      if (d.genId !== undefined && d.genId !== genId) return;
      if (d.type === 'table') finish(d);
      else if (d.type === 'error') finish({type: 'table', id: genId, genId, rows: null, note: '時間内に比較表を作れませんでした'});
    };
    w.onerror = () => finish({type: 'table', id: genId, genId, rows: null, note: '時間内に比較表を作れませんでした'});
    const msg = {
      type: 'tableSolve',
      id: genId,
      genId,
      role: 'table',
      setup,
      target,
      calcSettings,
      maxMs,
      ...(precompiledIrJson ? {precompiledIrJson} : {}),
      ...(Number.isFinite(budgetMiB) ? {maxEstMiB: budgetMiB, maxHeapMiB: budgetMiB} : {}),
      opts: {
        ...opts,
        maxMs,
        ...(Number.isFinite(budgetMiB) ? {maxEstMiB: budgetMiB, maxHeapMiB: budgetMiB} : {}),
      },
      dropAfterCall: true,
    };
    postForWorker(w, msg, {csv, tecnaiWasmModule});
  }

  function startSolve({
    csv,
    setup,
    target,
    opts,
    calcSettings,
    follow = null,
    tecnaiWasmModule = null,
    precompiledIrJson = null,
    speculativeNoDrink = null,
    reservedGenId = null,
    reservedReuse = false,
  }, handlers) {
    let genId, reuse;
    if (reservedGenId !== null) {
      if (reservedGenId !== solveGen) return reservedGenId;
      genId = reservedGenId;
      reuse = Boolean(reservedReuse && mainWorker && followable && !opts?.loopTab);
      if (reservedReuse && !reuse) {
        if (mainWorker) { killWorker(mainWorker); mainWorker = null; }
      }
    } else {
      const r = reserveGeneration({reuseFollow: !opts?.loopTab});
      genId = r.genId;
      reuse = r.reuse;
    }

    const tStart = Date.now();
    const maxMs = Number.isFinite(opts?.maxMs) ? Math.max(1, Math.floor(opts.maxMs)) : 60_000;
    const leftMs = () => Math.max(0, maxMs - (Date.now() - tStart));
    const hw = hardware();
    const pc = isPcMode();
    const totalBudgetMiB = normalizeTotalBudgetMiB(opts, {deviceMemory: hw.deviceMemory, isPcMode: pc});
    const poolSize = selectPoolSize({
      hardwareConcurrency: hw.hardwareConcurrency,
      deviceMemory: hw.deviceMemory,
      totalBudgetMiB,
      isPcMode: pc,
    });
    const hasExplicitMaxOps = opts?.maxOps !== undefined && opts?.maxOps !== null;
    const capQueue = opts?.beyondGoal ? buildBeyondGoalCapQueue(opts) : buildAegisCapQueue(setup, opts);
    const useParallelStages = Boolean(
      !pc
      && !reuse
      && !follow
      && !opts?.loopTab
      && !hasExplicitMaxOps
      && tecnaiWasmModule
      && poolSize >= 2
      && totalBudgetMiB >= MIN_PARALLEL_BUDGET_MIB
      && capQueue.length > 0,
    );
    const launchSpecNoDrink = Boolean(
      speculativeNoDrink
      && !opts?.beyondGoal
      && !opts?.loopTab
      && (pc || poolSize >= 2),
    );

    if (!useParallelStages) {
      resumable = false;
      followable = false;
      partial = false;
      const offloadTable = Boolean(
        !reuse
        && !follow
        && !opts?.beyondGoal
        && !opts?.loopTab
        && !opts?.maxOnly
        && (opts?.criterion === 'max' || !opts?.criterion)
        && (pc || (poolSize >= 2 && tecnaiWasmModule)),
      );
      const roles = ['exact', ...(launchSpecNoDrink ? ['noDrink'] : [])];
      const budgets = partitionMemoryBudget(totalBudgetMiB, roles);
      const mainBudget = pc ? undefined : budgets[0];
      const noDrinkBudget = launchSpecNoDrink ? (pc ? undefined : budgets[1]) : undefined;

      if (launchSpecNoDrink) {
        launchNoDrink(genId, {
          csv,
          setup: speculativeNoDrink.setup,
          target: speculativeNoDrink.target,
          calcSettings: speculativeNoDrink.calcSettings,
          maxMs: speculativeNoDrink.maxMs,
          maxEstMiB: noDrinkBudget,
          maxHeapMiB: noDrinkBudget,
          tecnaiWasmModule,
        });
      }

      if (!reuse) mainWorker = acquireWorker('main');
      const w = mainWorker;
      let waitingTable = false;
      w.onmessage = e => {
        const d = e.data;
        if (genId !== solveGen || mainWorker !== w) return;
        if (d.id !== genId && d.genId !== genId) return;
        if (d.type === 'expanded') {
          resolveExpand(d.at, d);
          return;
        }
        if (d.type === 'result') {
          resumable = Boolean(d.result?.resumable);
          followable = Boolean(d.result?.canFollow);
          partial = Boolean(d.result?.tree?.cut || d.result?.alt?.tree?.cut);
          handlers.result?.(d);
          if (offloadTable) {
            waitingTable = true;
            const rem = leftMs();
            if (d.result?.kind === 'incomplete' || resumable || rem <= 500) {
              waitingTable = false;
              handlers.table?.({
                type: 'table',
                id: genId,
                rows: null,
                note: d.result?.kind === 'incomplete' ? '' : '予算（時間）が残っていないので、比較表は作っていません',
              });
              if (!resumable && !followable && !partial) {
                releaseWorker(w, {keepWarm: !pc});
                if (mainWorker === w) mainWorker = null;
              }
            } else {
              const tBudget = pc ? undefined : Math.min(384, Math.max(1, Math.floor(totalBudgetMiB * 0.25)));
              runTableWorker(genId, {
                csv,
                setup,
                target,
                opts,
                calcSettings,
                maxMs: rem,
                budgetMiB: tBudget,
                tecnaiWasmModule,
                precompiledIrJson,
              }, tableMsg => {
                waitingTable = false;
                handlers.table?.(tableMsg);
                if (!resumable && !followable && !partial && mainWorker === w) {
                  releaseWorker(w, {keepWarm: !pc});
                  mainWorker = null;
                }
              });
            }
          }
          return;
        }
        if (d.type === 'table') {
          if (offloadTable && waitingTable) return;
          handlers.table?.(d);
          if (!resumable && !followable && !partial) {
            releaseWorker(w, {keepWarm: !pc});
            if (mainWorker === w) mainWorker = null;
          }
          return;
        }
        if (d.type === 'error') {
          handlers.error?.(d);
          cancelSolve();
          return;
        }
        handlers[d.type]?.(d);
      };
      w.onerror = e => {
        if (genId !== solveGen) return;
        handlers.error?.({message: '計算のスレッドで問題が起きました：' + (e?.message || '読み込みの失敗')});
        cancelSolve();
      };
      const outOpts = !pc && Number.isFinite(mainBudget)
        ? {...opts, maxEstMiB: mainBudget, maxHeapMiB: mainBudget}
        : opts;
      const msg = {
        type: 'solve',
        id: genId,
        genId,
        role: 'main',
        calcSettings,
        setup,
        target,
        opts: outOpts,
        follow: reuse ? follow : null,
        reuse,
        ...(precompiledIrJson ? {precompiledIrJson} : {}),
        ...(offloadTable ? {skipTable: true} : {}),
        ...(launchSpecNoDrink && pc ? {hasSideJob: true} : {}),
      };
      postForWorker(w, msg, {csv, tecnaiWasmModule});
      return genId;
    }

    resumable = false;
    followable = false;
    partial = false;
    let finalized = false;
    let stageSeq = 0;
    let pendingStages = 0;
    let anyTrapped = false;
    const queue = capQueue.slice();
    const stageWorkers = new Map();
    const trials = [];
    const isBoth = Boolean(!opts.beyondGoal && opts.criterion && opts.criterion !== 'max' && opts.both);
    let bestSingle = null;
    let bestMax = null;
    let bestAlpha = null;
    let bestPlayableSingle = null;
    let bestPlayableMax = null;
    let bestPlayableAlpha = null;
    let bestTable = null;
    let winnerWorkers = new Set();

    const initialRoles = ['exact'];
    if (launchSpecNoDrink) initialRoles.push('noDrink');
    const initialCapSlots = Math.max(0, poolSize - initialRoles.length);
    for (let i = 0; i < initialCapSlots && i < queue.length; i++) {
      initialRoles.push(queue[i].role || 'cap');
    }
    const initialBudgets = partitionMemoryBudget(totalBudgetMiB, initialRoles);
    const exactBudget = initialBudgets[0];
    const noDrinkBudget = launchSpecNoDrink ? initialBudgets[1] : 0;
    let allocatedMiB = 0;
    let noDrinkAlloc = 0;

    function shouldAcceptCandidate(cand, cur, cmpOpts, {isFinalStage = false, requireTree = false} = {}) {
      if (!cand?.best) return false;
      if (requireTree && !cand.tree) return false;
      if (!cur?.best) return true;
      if (compareGuiBest(cand, cur, cmpOpts)) return true;
      if (compareGuiBest(cur, cand, cmpOpts)) return false;
      if (Boolean(cand.tree) !== Boolean(cur.tree)) return Boolean(cand.tree);
      if (isFinalStage && (cur.interimTree || cur.final === false)) return true;
      return false;
    }

    function currentMerged(finalFlag) {
      let merged;
      if (finalFlag) {
        const finSingle = bestPlayableSingle ?? bestSingle;
        merged = isBoth
          ? mergeBothResults(bestPlayableMax ?? bestMax, bestPlayableAlpha ?? bestAlpha, opts)
          : (finSingle ? {...finSingle} : null);
      } else {
        merged = isBoth
          ? mergeBothResults(bestMax, bestAlpha, opts)
          : (bestSingle ? {...bestSingle} : null);
      }
      if (!merged) return null;
      merged.final = finalFlag;
      if (finalFlag) {
        delete merged.interimTree;
        if (merged.alt) {
          merged.alt = {...merged.alt, final: true};
          delete merged.alt.interimTree;
        }
      }
      merged.ms = Date.now() - tStart;
      if (trials.length) merged.trials = trials.slice();
      return merged;
    }

    function offerCandidate(rawOut, worker, table, {isFinalStage = false} = {}) {
      if (!rawOut?.best) return false;
      const out = remapResultTrees(rawOut, worker, genId);
      let improved = false;
      if (isBoth) {
        const maxOpts = {...opts, criterion: 'max'};
        const candMax = {...out};
        delete candMax.alt;
        const candAlpha = out.alt ? {...out.alt} : {...out};
        if (shouldAcceptCandidate(candMax, bestMax, maxOpts, {isFinalStage})) {
          bestMax = candMax;
          improved = true;
          if (candMax.tree?.cut) winnerWorkers.add(worker);
        }
        if (shouldAcceptCandidate(candMax, bestPlayableMax, maxOpts, {isFinalStage, requireTree: true})) {
          bestPlayableMax = candMax;
          if (candMax.tree?.cut) winnerWorkers.add(worker);
        }
        if (shouldAcceptCandidate(candAlpha, bestAlpha, opts, {isFinalStage})) {
          bestAlpha = candAlpha;
          improved = true;
          if (candAlpha.tree?.cut) winnerWorkers.add(worker);
          if (table?.rows) bestTable = table;
        }
        if (shouldAcceptCandidate(candAlpha, bestPlayableAlpha, opts, {isFinalStage, requireTree: true})) {
          bestPlayableAlpha = candAlpha;
          if (candAlpha.tree?.cut) winnerWorkers.add(worker);
          if (table?.rows) bestTable = table;
        }
      } else {
        if (shouldAcceptCandidate(out, bestSingle, opts, {isFinalStage})) {
          bestSingle = out;
          improved = true;
          if (out.tree?.cut) winnerWorkers.add(worker);
          if (table?.rows) bestTable = table;
        }
        if (shouldAcceptCandidate(out, bestPlayableSingle, opts, {isFinalStage, requireTree: true})) {
          bestPlayableSingle = out;
          if (out.tree?.cut) winnerWorkers.add(worker);
          if (table?.rows) bestTable = table;
        }
      }
      if (!bestTable && table?.rows) bestTable = table;
      if (isFinalStage && Array.isArray(rawOut.trials)) {
        for (const tr of rawOut.trials) trials.push(tr);
      }
      return improved;
    }

    function killAllStageWorkers(preserveWorkers = null) {
      for (const [, entry] of stageWorkers) {
        allocatedMiB = Math.max(0, allocatedMiB - entry.budgetMiB);
        const w = entry.worker;
        if (preserveWorkers?.has(w)) {
          activeWorkers.delete(w);
          idleWorkers = idleWorkers.filter(x => x !== w);
          pinnedWorkers.add(w);
          pinnedBusyWorkers.add(w);
          w.onmessage = e => {
            const d = e.data;
            if (genId !== solveGen) return;
            if (d.genId !== undefined && d.genId !== genId) return;
            if (d.type === 'stageResult') {
              pinnedBusyWorkers.delete(w);
              return;
            }
            if (d.type === 'expanded') {
              if (d.tree) d.tree = remapTree(d.tree, w, genId);
              resolveExpand(d.at, d);
            }
          };
          w.onerror = e => {
            pinnedBusyWorkers.delete(w);
            killWorker(w, {expandError: '展開用のスレッドで問題が起きました：' + (e?.message || '異常終了')});
            if (genId === solveGen) partial = expandTargets.size > 0;
          };
        } else {
          killWorker(w);
        }
      }
      stageWorkers.clear();
    }

    function finalizeMulti({exactWin = false, exactResult = null, exactTable = null, exactWorker = null} = {}) {
      if (finalized || genId !== solveGen) return;
      finalized = true;
      clearTimer();

      let finalOut = null;
      let finalTable = bestTable;
      if (exactWin && exactResult) {
        finalOut = remapResultTrees(exactResult, exactWorker, genId);
        finalOut.final = true;
        finalOut.ms = Date.now() - tStart;
        if (exactTable?.rows) finalTable = exactTable;
        winnerWorkers = new Set(exactWorker && (finalOut.tree?.cut || finalOut.alt?.tree?.cut) ? [exactWorker] : []);
      } else {
        finalOut = currentMerged(true);
      }

      const keepKeys = new Set();
      if (finalOut?.tree?.cut && finalOut.tree.key !== undefined && expandTargets.has(finalOut.tree.key)) {
        keepKeys.add(finalOut.tree.key);
      }
      if (finalOut?.alt?.tree?.cut && finalOut.alt.tree.key !== undefined && expandTargets.has(finalOut.alt.tree.key)) {
        keepKeys.add(finalOut.alt.tree.key);
      }
      const keepWorkers = new Set();
      for (const k of keepKeys) {
        const tgt = expandTargets.get(k);
        if (tgt?.worker) keepWorkers.add(tgt.worker);
      }

      killAllStageWorkers(keepWorkers);

      if (!finalOut) {
        const rem = leftMs();
        if (rem > 500) {
          const w = acquireWorker('main');
          mainWorker = w;
          w.onmessage = e => {
            const d = e.data;
            if (genId !== solveGen || mainWorker !== w) return;
            if (d.id !== genId && d.genId !== genId) return;
            if (d.type === 'expanded') { resolveExpand(d.at, d); return; }
            if (d.type === 'result') {
              resumable = Boolean(d.result?.resumable);
              followable = Boolean(d.result?.canFollow);
              partial = Boolean(d.result?.tree?.cut || d.result?.alt?.tree?.cut);
            }
            handlers[d.type]?.(d);
            if (d.type === 'error' || (d.type === 'table' && !resumable && !followable && !partial)) {
              releaseWorker(w, {keepWarm: true});
              if (mainWorker === w) mainWorker = null;
            }
          };
          w.onerror = e => {
            if (genId !== solveGen) return;
            handlers.error?.({message: '計算のスレッドで問題が起きました：' + (e?.message || '読み込みの失敗')});
            cancelSolve();
          };
          const fallbackOpts = {
            ...opts,
            maxMs: rem,
            ...(anyTrapped && Array.isArray(opts.caps) ? {caps: opts.caps.slice(0, 1)} : {}),
          };
          postForWorker(w, {
            type: 'solve',
            id: genId,
            genId,
            calcSettings,
            setup,
            target,
            opts: fallbackOpts,
            follow: null,
            reuse: false,
          }, {csv, tecnaiWasmModule: null});
          return;
        }
        finalOut = {
          kind: 'incomplete',
          kindLabel: '未完了',
          status: 'incomplete',
          final: true,
          solver: 'Tecnai Wasm',
          reason: 'TIME_LIMIT',
          best: null,
          ms: Date.now() - tStart,
          canFollow: false,
          resumable: false,
          trials: trials.slice(),
        };
      }

      const markUnexpandable = tree => {
        if (!tree || !tree.cut) return tree;
        if (tree.key !== undefined && keepKeys.has(tree.key)) return tree;
        const nodes = Array.isArray(tree.nodes)
          ? tree.nodes.map(n => (n && n.cut ? {...n, key: undefined, expandable: false} : n))
          : tree.nodes;
        return {...tree, key: undefined, expandable: false, nodes};
      };
      if (finalOut.tree?.cut && !(finalOut.tree.key !== undefined && keepKeys.has(finalOut.tree.key))) {
        finalOut = {...finalOut, tree: markUnexpandable(finalOut.tree)};
      }
      if (finalOut.alt?.tree?.cut && !(finalOut.alt.tree.key !== undefined && keepKeys.has(finalOut.alt.tree.key))) {
        finalOut = {...finalOut, alt: {...finalOut.alt, tree: markUnexpandable(finalOut.alt.tree)}};
      }
      for (const k of [...expandTargets.keys()]) {
        if (!keepKeys.has(k)) expandTargets.delete(k);
      }
      for (const pw of [...pinnedWorkers]) {
        if (!keepWorkers.has(pw)) {
          pinnedWorkers.delete(pw);
          const wasBusy = pinnedBusyWorkers.delete(pw);
          if (pw !== mainWorker && !activeWorkers.has(pw)) {
            if (wasBusy) killWorker(pw);
            else releaseWorker(pw, {keepWarm: true});
          }
        }
      }
      for (const kw of keepWorkers) {
        pinnedWorkers.add(kw);
        activeWorkers.delete(kw);
        idleWorkers = idleWorkers.filter(x => x !== kw);
      }
      partial = keepKeys.size > 0;
      handlers.result?.({type: 'result', id: genId, genId, result: finalOut});

      if (opts.beyondGoal) {
        handlers.table?.({type: 'table', id: genId, genId, rows: null, note: '点数を伸ばす計算では、比較表は作りません'});
        return;
      }
      if (finalTable?.rows) {
        handlers.table?.({type: 'table', id: genId, genId, rows: finalTable.rows, kind: finalTable.kind});
        return;
      }
      const rem = leftMs();
      if (finalOut.kind === 'incomplete' || rem <= 500) {
        handlers.table?.({
          type: 'table',
          id: genId,
          genId,
          rows: null,
          note: finalOut.kind === 'incomplete' ? '' : '予算（時間）が残っていないので、比較表は作っていません',
        });
        return;
      }
      const tBudget = Math.min(384, Math.max(1, totalBudgetMiB - noDrinkAlloc));
      runTableWorker(genId, {
        csv,
        setup,
        target,
        opts,
        calcSettings,
        maxMs: rem,
        budgetMiB: tBudget,
        tecnaiWasmModule,
        precompiledIrJson,
      }, tableMsg => handlers.table?.(tableMsg));
    }

    function dispatchStage(stage, preferredBudget = null) {
      if (finalized || genId !== solveGen) return;
      const rem = leftMs();
      if (rem <= 50) return;
      const avail = Math.max(0, totalBudgetMiB - allocatedMiB);
      if (avail < 1) return;
      const desired = preferredBudget !== null
        ? preferredBudget
        : (stage.kind === 'exact'
          ? exactBudget
          : Math.min(stage.role === 'capLarge' ? 512 : 384, Math.max(1, Math.floor(avail / Math.max(1, poolSize - stageWorkers.size)))));
      const stageBudget = Math.max(1, Math.min(desired, avail));

      const stageId = ++stageSeq;
      const w = acquireWorker(stage.kind === 'exact' ? 'main' : 'cap');
      allocatedMiB += stageBudget;
      stageWorkers.set(stageId, {worker: w, budgetMiB: stageBudget});
      pendingStages++;

      w.onmessage = e => {
        const d = e.data;
        const entry = stageWorkers.get(stageId);
        if (finalized || genId !== solveGen || !entry || entry.worker !== w) return;
        if (d.genId !== undefined && d.genId !== genId) return;
        if (d.type === 'stageProgress') {
          handlers.progress?.({type: 'progress', id: genId, stage: d.stage, ms: Date.now() - tStart});
          return;
        }
        if (d.type === 'stageUpdate') {
          if (offerCandidate(d.result, w, null, {isFinalStage: false})) {
            const interim = currentMerged(false);
            if (interim) handlers.update?.({type: 'update', id: genId, result: interim});
          }
          return;
        }
        if (d.type === 'stageResult') {
          stageWorkers.delete(stageId);
          allocatedMiB = Math.max(0, allocatedMiB - entry.budgetMiB);
          pendingStages--;
          if (d.trapped) anyTrapped = true;
          if (d.fatal || /SCORE_DEPENDENCE/.test(String(d.reason || ''))) {
            releaseWorker(w, {keepWarm: true});
            finalized = true;
            clearTimer();
            killAllStageWorkers();
            discardNoDrink(genId);
            handlers.error?.({
              type: 'error',
              id: genId,
              genId,
              reason: 'SCORE_DEPENDENCE',
              message: 'SCORE_DEPENDENCE：累積得点に依存する条件（if:score）を含む局面は、この計算経路では厳密に計算できません',
            });
            return;
          }
          if (d.ok && d.exactWin) {
            if (d.result?.tree?.cut || d.result?.alt?.tree?.cut) pinnedWorkers.add(w);
            releaseWorker(w, {keepWarm: true});
            finalizeMulti({exactWin: true, exactResult: d.result, exactTable: d.table, exactWorker: w});
            return;
          }
          if (d.ok && d.result) {
            const improved = offerCandidate(d.result, w, d.table, {isFinalStage: true});
            if (improved) {
              const interim = currentMerged(false);
              if (interim) handlers.update?.({type: 'update', id: genId, result: interim});
            }
          }
          if (winnerWorkers.has(w)) pinnedWorkers.add(w);
          releaseWorker(w, {keepWarm: true});

          if (!finalized && queue.length > 0 && leftMs() > 150) {
            dispatchStage(queue.shift());
          } else if (!finalized && pendingStages === 0) {
            finalizeMulti();
          }
          return;
        }
      };
      w.onerror = () => {
        const entry = stageWorkers.get(stageId);
        if (finalized || genId !== solveGen || !entry || entry.worker !== w) return;
        stageWorkers.delete(stageId);
        allocatedMiB = Math.max(0, allocatedMiB - entry.budgetMiB);
        pendingStages--;
        killWorker(w);
        if (queue.length > 0 && leftMs() > 150) dispatchStage(queue.shift());
        else if (pendingStages === 0) finalizeMulti();
      };

      const stageOpts = {
        ...opts,
        maxMs: rem,
        maxEstMiB: stageBudget,
        maxHeapMiB: stageBudget,
      };
      const msg = {
        type: 'solveStage',
        id: genId,
        genId,
        stageId,
        calcSettings,
        setup,
        target,
        opts: stageOpts,
        stage,
        ...(precompiledIrJson ? {precompiledIrJson} : {}),
        dropAfterCall: stage.kind === 'cap',
      };
      postForWorker(w, msg, {csv, tecnaiWasmModule});
    }

    handlers.progress?.({
      type: 'progress',
      id: genId,
      stage: opts.beyondGoal
        ? '点数を伸ばす手順を並列計算中（Wasm）'
        : (opts.criterion === 'max' ? '達成率と手数を並列計算中（Wasm）' : `ドリンク温存・${opts.criterion}% を並列計算中（Wasm）`),
      ms: 0,
    });

    activeTimer = setTimeout(() => {
      if (!finalized && genId === solveGen) finalizeMulti();
    }, maxMs);

    if (launchSpecNoDrink) {
      noDrinkAlloc = noDrinkBudget;
      allocatedMiB += noDrinkAlloc;
      launchNoDrink(genId, {
        csv,
        setup: speculativeNoDrink.setup,
        target: speculativeNoDrink.target,
        calcSettings: speculativeNoDrink.calcSettings,
        maxMs: speculativeNoDrink.maxMs,
        maxEstMiB: noDrinkBudget,
        maxHeapMiB: noDrinkBudget,
        tecnaiWasmModule,
      }, () => {
        allocatedMiB = Math.max(0, allocatedMiB - noDrinkAlloc);
        noDrinkAlloc = 0;
        if (!finalized && genId === solveGen && queue.length > 0 && stageWorkers.size < poolSize && leftMs() > 150) {
          dispatchStage(queue.shift());
        }
      });
    }

    dispatchStage({kind: 'exact', role: 'exact', label: 'Exact'}, exactBudget);

    const capStartIdx = launchSpecNoDrink ? 2 : 1;
    for (let i = 0; i < initialCapSlots && queue.length > 0; i++) {
      dispatchStage(queue.shift(), initialBudgets[capStartIdx + i]);
    }

    return genId;
  }

  function canResume() {
    return Boolean(mainWorker && resumable);
  }

  function resumeSolve(maxMs, handlers) {
    if (!canResume()) return false;
    resumable = false;
    const genId = solveGen;
    const w = mainWorker;
    w.onmessage = e => {
      const d = e.data;
      if (genId !== solveGen || mainWorker !== w) return;
      if (d.id !== genId && d.genId !== genId) return;
      if (d.type === 'expanded') { resolveExpand(d.at, d); return; }
      if (d.type === 'result') {
        resumable = Boolean(d.result?.resumable);
        followable = Boolean(d.result?.canFollow);
        partial = Boolean(d.result?.tree?.cut || d.result?.alt?.tree?.cut);
      }
      handlers[d.type]?.(d);
      if (d.type === 'error' || (d.type === 'table' && !resumable && !followable && !partial)) {
        releaseWorker(w, {keepWarm: !isPcMode()});
        if (mainWorker === w) mainWorker = null;
      }
    };
    w.postMessage({type: 'resume', id: genId, genId, maxMs});
    return true;
  }

  function canExpand(key) {
    if (key !== undefined && key !== null) {
      if (expandTargets.has(key)) return true;
      return Boolean(mainWorker && (partial || resumable || followable));
    }
    return Boolean(
      (mainWorker && (partial || resumable || followable))
      || (partial && expandTargets.size > 0),
    );
  }

  function expandSolve(key, path, cb) {
    if (!canExpand(key)) return false;
    const target = expandTargets.get(key);
    const w = target ? target.worker : mainWorker;
    const localKey = target ? target.localKey : key;
    if (!w) return false;
    const genId = solveGen;
    const at = ++expandSeq;
    expandCb.set(at, {cb, worker: w});
    if (target) {
      w.onmessage = e => {
        const d = e.data;
        if (genId !== solveGen) return;
        if (d.genId !== undefined && d.genId !== genId) return;
        if (d.type === 'stageResult') {
          pinnedBusyWorkers.delete(w);
          return;
        }
        if (d.type === 'expanded') {
          if (d.tree) d.tree = remapTree(d.tree, w, genId);
          resolveExpand(d.at, d);
        }
      };
      w.onerror = e => {
        pinnedBusyWorkers.delete(w);
        killWorker(w, {expandError: '展開用のスレッドで問題が起きました：' + (e?.message || '異常終了')});
        if (genId === solveGen) partial = expandTargets.size > 0;
      };
    }
    w.postMessage({type: 'expand', id: genId, genId, at, key: localKey, path});
    return true;
  }

  function isRunning() {
    return Boolean(mainWorker || activeWorkers.size > 0);
  }

  function noDrinkStandalone({csv, setup, target, calcSettings, maxMs, tecnaiWasmModule}, handlers) {
    const genId = solveGen;
    const hw = hardware();
    const pc = isPcMode();
    const total = normalizeTotalBudgetMiB({}, {deviceMemory: hw.deviceMemory, isPcMode: pc});
    const ndBudget = pc ? undefined : Math.min(384, Math.max(1, Math.floor(total * 0.25)));
    const st = launchNoDrink(genId, {
      csv,
      setup,
      target,
      calcSettings,
      maxMs,
      maxEstMiB: ndBudget,
      maxHeapMiB: ndBudget,
      tecnaiWasmModule,
    });
    st.listener = handlers;
  }

  function dispose() {
    cancelSolve();
    for (const w of idleWorkers) {
      try { w.terminate(); } catch {}
    }
    idleWorkers = [];
  }

  return {
    reserveGeneration,
    startSolve,
    canResume,
    resumeSolve,
    cancelSolve,
    canExpand,
    expandSolve,
    isRunning,
    claimNoDrink,
    discardNoDrink,
    noDrinkRunning,
    noDrinkStandalone,
    dispose,
    get generation() { return solveGen; },
    get idleCount() { return idleWorkers.length; },
  };
}
