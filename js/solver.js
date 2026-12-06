import {D} from './data.js?v=1.26.0';
import {defaultSettings as defaultCalcSettings, loadDataWithSettings} from '../engine/talos/settings.mjs?v=1.26.0';
import {exportSetupIr} from '../engine/tecnai-rs/export-ir.mjs?v=1.26.0';
import {compileWasmFromUrl, createWasmLoader, validateTecnaiWasmModule} from '../engine/tecnai-rs/wasm-bridge.mjs?v=1.26.0';
import {createWorkerPool} from './worker-pool.js?v=1.26.0';

const TECNAI_WASM_URL = new URL('../engine/tecnai-rs/tecnai.wasm?v=1.26.0', import.meta.url);
const tecnaiWasmLoader = createWasmLoader(async () => {
  const mod = await compileWasmFromUrl(TECNAI_WASM_URL);
  return mod && validateTecnaiWasmModule(mod) ? mod : null;
});
function getTecnaiWasmModule(maxMs) {
  if (globalThis.PC_MODE) return Promise.resolve(null);
  const waitCap = Number.isFinite(maxMs) ? Math.floor(maxMs / 4) : undefined;
  return tecnaiWasmLoader.get(waitCap);
}
let irDataCache = {key: null, data: null};
function compileSetupIrJson(csv, calcSettings, setup) {
  if (!csv || !setup) return null;
  try {
    const key = JSON.stringify(calcSettings || null) + ':' + (csv.skillCards?.length || 0);
    if (irDataCache.key !== key) {
      irDataCache = {key, data: loadDataWithSettings(csv, calcSettings || defaultCalcSettings())};
    }
    return JSON.stringify(exportSetupIr(irDataCache.data, setup));
  } catch {
    return null;
  }
}

class PcWorker {
  constructor(role = 'main') {
    this.role = role;
    this.dead = false;
    this.id = null;
    this.es = null;
    this.idPromise = fetch(PC_BASE() + '__pc/new', {method: 'POST'}).then(async r => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data?.id) {
        const err = new Error(
          data.error || (r.status === 429
            ? 'PC セッションの上限を超えました（不要なタブを閉じるか、しばらく待ってからやり直してください）'
            : `HTTP ${r.status}`)
        );
        err.status = r.status;
        throw err;
      }
      return data;
    }).then(({id}) => {
      this.id = id;
      if (this.dead) {
        fetch(PC_BASE() + '__pc/kill?id=' + id, {method: 'POST'}).catch(() => {});
        return null;
      }
      this.es = new EventSource(PC_BASE() + '__pc/events?id=' + id);
      this.es.onmessage = e => { if (!this.dead) this.onmessage?.({data: JSON.parse(e.data)}); };
      this.es.onerror = () => { if (!this.dead && this.es?.readyState === 2) this.onerror?.({message: 'PC の計算とのつながりが切れました（サーバーを閉じましたか？）'}); };
      return id;
    }).catch(e => {
      if (!this.dead) {
        this.dead = true;
        const message = e?.status === 429 ? e.message : 'PC の計算につなげません：' + e.message;
        this.onerror?.({message, status: e?.status});
      }
      return null;
    });
    this.chain = this.idPromise;
  }
  postMessage(m) {
    if (this.dead) return;
    const payload = this.role ? {...m, role: m.role || this.role} : m;
    this.chain = this.chain.then(async () => {
      if (this.dead || !this.id) return null;
      const r = await fetch(PC_BASE() + '__pc/send?id=' + this.id, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
      if (!r.ok && !this.dead) {
        const data = await r.json().catch(() => ({}));
        this.dead = true;
        this.onerror?.({message: data.error || `PC への送信に失敗しました（HTTP ${r.status}）`, status: r.status});
      }
      return r;
    }).catch(e => {
      if (!this.dead) {
        this.dead = true;
        this.onerror?.({message: 'PC の計算につなげません：' + e.message});
      }
    });
  }
  terminate() {
    if (this.dead) return;
    this.dead = true;
    this.es?.close();
    this.es = null;
    if (this.id) {
      fetch(PC_BASE() + '__pc/kill?id=' + this.id, {method: 'POST'}).catch(() => {});
    } else {
      this.idPromise.then(id => { if (id) fetch(PC_BASE() + '__pc/kill?id=' + id, {method: 'POST'}).catch(() => {}); });
    }
  }
}
const PC_BASE = () => '/';
const mkWorker = (role = 'main') => globalThis.PC_MODE
  ? new PcWorker(role)
  : new Worker(new URL('./worker.js?v=1.26.0', import.meta.url), {type: 'module'});

const pool = createWorkerPool({
  createWorker: mkWorker,
  isPcMode: () => Boolean(globalThis.PC_MODE),
});

export function startSolve({setup, target, opts, calcSettings, follow = null, speculativeNoDrink = null}, handlers) {
  const wantWasm = !globalThis.PC_MODE && !opts?.loopTab;
  const {genId, reuse} = pool.reserveGeneration({reuseFollow: !opts?.loopTab, prewarm: wantWasm});
  if (wantWasm) {
    const waitStart = Date.now();
    getTecnaiWasmModule(opts?.maxMs).then(tecnaiWasmModule => {
      if (genId !== pool.generation) return;
      const waited = Date.now() - waitStart;
      const outOpts = Number.isFinite(opts?.maxMs) && waited > 0
        ? {...opts, maxMs: Math.max(1, opts.maxMs - waited)}
        : opts;
      const outSpecNd = speculativeNoDrink && Number.isFinite(speculativeNoDrink.maxMs) && waited > 0
        ? {...speculativeNoDrink, maxMs: Math.max(1, speculativeNoDrink.maxMs - waited)}
        : speculativeNoDrink;
      const precompiledIrJson = tecnaiWasmModule && !reuse && !follow
        ? compileSetupIrJson(D.csv, calcSettings, setup)
        : null;
      pool.startSolve({
        csv: D.csv,
        setup,
        target,
        opts: outOpts,
        calcSettings,
        follow: reuse ? follow : null,
        tecnaiWasmModule,
        precompiledIrJson,
        speculativeNoDrink: outSpecNd,
        reservedGenId: genId,
        reservedReuse: reuse,
      }, handlers);
    });
  } else {
    pool.startSolve({
      csv: D.csv,
      setup,
      target,
      opts,
      calcSettings,
      follow: reuse ? follow : null,
      speculativeNoDrink,
      reservedGenId: genId,
      reservedReuse: reuse,
    }, handlers);
  }
  return genId;
}
export function canResume() { return pool.canResume(); }
export function resumeSolve(maxMs, handlers) { return pool.resumeSolve(maxMs, handlers); }
export function cancelSolve() { pool.cancelSolve(); }
export const canExpand = key => pool.canExpand(key);
export function expandSolve(key, path, cb) { return pool.expandSolve(key, path, cb); }
export const isRunning = () => pool.isRunning();

let inspector = null;
export function startInspect({ids, calcSettings, opts}, {done, error}) {
  inspector?.terminate();
  inspector = mkWorker('inspect');
  const end = () => { inspector?.terminate(); inspector = null; };
  inspector.onmessage = e => { if (e.data.type === 'inspected') { done(e.data.result); end(); } else if (e.data.type === 'error') { error(e.data.message); end(); } };
  inspector.onerror = e => { error('点検のスレッドで問題が起きました：' + (e.message || '読み込みの失敗')); end(); };
  inspector.postMessage({type: 'inspect', id: 1, csv: D.csv, calcSettings, ids, opts});
}
export function cancelInspect() { inspector?.terminate(); inspector = null; }

let standaloneNdSeq = 0;
export function claimSpeculativeNoDrink(solveId, handlers) { return pool.claimNoDrink(solveId, handlers); }
export function discardSpeculativeNoDrink(solveId) { pool.discardNoDrink(solveId); }
export function noDrinkSolve({setup, target, calcSettings, maxMs}, {done, error}) {
  const ticket = ++standaloneNdSeq;
  pool.discardNoDrink();
  if (!globalThis.PC_MODE) {
    const waitStart = Date.now();
    getTecnaiWasmModule(maxMs).then(tecnaiWasmModule => {
      if (ticket !== standaloneNdSeq) return;
      const waited = Date.now() - waitStart;
      const outMaxMs = Number.isFinite(maxMs) && waited > 0 ? Math.max(1, maxMs - waited) : maxMs;
      pool.noDrinkStandalone({csv: D.csv, setup, target, calcSettings, maxMs: outMaxMs, tecnaiWasmModule}, {done, error});
    });
  } else {
    pool.noDrinkStandalone({csv: D.csv, setup, target, calcSettings, maxMs}, {done, error});
  }
}
export const cancelNoDrink = () => { ++standaloneNdSeq; pool.discardNoDrink(); };
export const noDrinkRunning = () => pool.noDrinkRunning();

export function turnEnd({setup, target, calcSettings, path}, {done, error}) {
  const w = mkWorker('nextTurn');
  w.onmessage = e => { if (e.data.type === 'turnEnd') done(e.data.state); else if (e.data.type === 'error') error(e.data.message); w.terminate(); };
  w.onerror = e => { error('計算のスレッドで問題が起きました：' + (e.message || '読み込みの失敗')); w.terminate(); };
  w.postMessage({type: 'nextTurn', id: 1, csv: D.csv, setup, target, calcSettings, path});
}
