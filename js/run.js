import {D, itemInputs, staminaTriggered} from './data.js?v=1.26.0-beta.2';
import {S, save, deck} from './store.js?v=1.26.0-beta.2';
import {buildSetup} from './setup.js?v=1.26.0-beta.2';
import {startSolve, cancelSolve, resumeSolve, canResume, noDrinkSolve, cancelNoDrink, claimSpeculativeNoDrink, discardSpeculativeNoDrink} from './solver.js?v=1.26.0-beta.2';
export {canResume};

let lastOpts = null;
let activeRunCtx = null;
export const RUN = {status: 'idle', stage: '', started: 0, interim: null, error: null, prev: null};
export function betterThan(a, b) {
  if (!a?.best) return false; if (!b?.best) return true;
  const x = a.best, y = b.best;
  if ((a.objective ?? b.objective) === 'beyondGoal') {
    if (x.pNum !== y.pNum) return x.pNum > y.pNum;
    const ex = x.evNum ?? -Infinity, ey = y.evNum ?? -Infinity;
    if (ex !== ey) return ex > ey;
    const fx = x.floorNum ?? -Infinity, fy = y.floorNum ?? -Infinity;
    return fx > fy;
  }
  const crit = a.criterion ?? b.criterion;
  if (crit && crit !== 'max') {
    const ma = a.meetsAlpha !== false && x.pNum >= Number(crit) / 100 - 1e-12, mb = b.meetsAlpha !== false && y.pNum >= Number(crit) / 100 - 1e-12;
    if (ma !== mb) return ma;
    if (!ma) return x.pNum > y.pNum;
    for (const k of (a.order || b.order || 'dpa').split('')) {
      const u = x[k + 'Num'], v = y[k + 'Num'];
      if (u !== v) return k === 'p' ? u > v : u < v;
    }
    return false;
  }
  return x.pNum !== y.pNum ? x.pNum > y.pNum : x.dNum !== y.dNum ? x.dNum < y.dNum : x.aNum < y.aNum;
}
let rerender = () => {};
export const setRerender = f => { rerender = () => { if (S.ui.tab === 'turn' || S.ui.tab === 'loop') f(); }; };

const cardsMap = () => new Map(D.cards.map(c => [c.id, c]));
const itemsMap = () => new Map(D.items.map(x => [x.id, x]));
export const itemsFor = dk => { const m = itemsMap(); for (const id of dk?.items || []) { const x = m.get(id); if (x) m.set(id, {...x, inputs: itemInputs(id)?.inputs || null, stamina: staminaTriggered(id)}); } return m; };

export function currentSetup(P = S.phase) { return buildSetup({deck: deck(), phase: P, cards: cardsMap(), items: itemsFor(deck())}); }

export function phaseSig(P) {
  try { const {setup, target} = buildSetup({deck: deck(), phase: P, cards: cardsMap(), items: itemsFor(deck())}); return JSON.stringify([setup, target]); } catch { return null; }
}

export const loopInput = () => { const L = (S.loopIn ||= {turns: 3, trials: [], buffs: [], budget: 300});
  const t0 = Math.round((S.phase?.params?.trial ?? 1) * 100); for (let i = 0; i < L.turns; i++) if (!(L.trials[i] > 0)) L.trials[i] = t0; return L; };
export function loopProblems(L = loopInput(), setup = null) {
  const errors = [], notes = [], NM = {enthusiasmBuff: '熱意倍率', scoreBuff: 'スコア上昇'};
  try { setup ||= currentSetup().setup; } catch { setup = null; }
  L.buffs.forEach((b, i) => {
    const nm = `期限つきの倍率 ${i + 1}（${NM[b.type] || b.type}）`;
    if (!NM[b.type]) errors.push(`${nm}：この種類はまだ入れられません。消してください`);
    if (b.value == null || b.value === '') errors.push(`${nm}：＋何% かを入れてください`); else if (b.value < 0) errors.push(`${nm}：負の値は入れられません`);
    if (!(Number.isInteger(+b.turns) && +b.turns >= 1)) errors.push(`${nm}：何ターンで切れるかを 1 以上の整数で入れてください`);
    else if (+b.turns >= L.turns) notes.push(`${nm}：ループのターン数（${L.turns}）より前には切れないので、入れなくても同じです`);
  });
  if (setup) for (const [k, base, lab] of [['enthusiasmBuff', (setup.enthusiasmBuff ?? 1) - 1, '熱意倍率'], ['scoreBuff', setup.scoreBuff ?? 0, 'スコア上昇']]) {
    const sum = L.buffs.filter(b => b.type === k && b.value > 0).reduce((a, b) => a + b.value / 100, 0);
    if (sum > base + 1e-9) errors.push(`期限つきの${lab}の合計（＋${Math.round(sum * 100)}%）が、局面の${lab}（＋${Math.round(base * 100)}%）を超えています。期限つきの分は、局面の${lab}に含まれる分だけを入れてください`);
  }
  if (L.turns >= 5) notes.push('ループ5ターン以上：センブリソーダのドローは5回までです。計算もとても重くなります');
  return {errors, notes};
}
const wantNoDrink = R => { const b = R?.best; return !!(R?.saveD && R.objective !== 'beyondGoal' && S.ui.tab !== 'loop' && b && b.dNum > 0 && b.pNum > 0 && R.setup?.drinks?.length); };
function queueNoDrink(R) { if (R && RUN.status === 'table' && wantNoDrink(R)) R.noDrink = {queued: true}; }
function startNoDrink(R) {
  if (!wantNoDrink(R)) { if (R?.noDrink?.queued) delete R.noDrink; return; }
  if (R.noDrink && !R.noDrink.queued) return;
  R.noDrink = {pending: true};
  const fin = v => { R.noDrink = v; save(); if (S.result === R) rerender(); };
  noDrinkSolve({setup: R.setup, target: R.target, calcSettings: R.calcSettings ?? null, maxMs: Math.min(30, S.settings.budgetSec ?? 60) * 1000}, {
    done: x => fin(x), error: msg => fin({error: msg})});
}
export function startRun(over = {}, {keep = false} = {}) {
  cancelNoDrink();
  const prev = keep ? S.result : null;
  const dk = deck(), P = S.phase;
  const {setup, target} = buildSetup({deck: dk, phase: P, cards: cardsMap(), items: itemsFor(dk)});
  const deckId0 = dk?.id;
  const phase0 = structuredClone(P);
  const calcSettings0 = structuredClone(S.calcSettings ?? null);
  const st = S.settings;
  const beyond = !!P.params?.beyondGoal;
  const saveD = !beyond && !!P.params?.saveDrinks;
  const opts = {...(!saveD || st.both === false ? {criterion: 'max'} : {criterion: '95', both: true}), order: saveD ? st.order : 'pa', ...(beyond ? {beyondGoal: true} : {}), ...(st.testTree ? {treeLimit: st.testTree.limit, topPaths: st.testTree.top} : {}), extras: ['ev', 'floor'].filter(k => st.extras[k]), maxMs: Math.max(1, over.budgetSec ?? st.budgetSec) * 1000, maxStates: over.maxStates ?? st.maxStates};
  if (S.ui.tab === 'loop') {
    const L = loopInput();
    const pr = loopProblems(L, setup);
    if (pr.errors.length) { Object.assign(RUN, {status: 'error', error: 'ループの入力を直してください：' + pr.errors.join(' ／ ')}); rerender(); return; }
    setup.loop = {trials: L.trials.slice(0, L.turns).map(v => v / 100), ...(L.buffs.length ? {buffs: L.buffs.filter(b => b.value != null && b.turns > 0).map(b => ({type: b.type, value: b.value / 100, turns: b.turns}))} : {})};
    const fp = P.params.fullPowerCharge; if (fp != null && fp !== '') setup.fullPowerCharge = Number(fp);
    for (const k of Object.keys(opts)) delete opts[k];
    Object.assign(opts, {criterion: 'max', order: 'pa', loopTab: true, maxMs: L.budget * 1000, maxStates: st.maxStates, extras: {}, ...(globalThis.SL_DEBUG_LOOP_OPTS ? {loopDebug: globalThis.SL_DEBUG_LOOP_OPTS} : {}), ...(globalThis.SL_DEBUG_THROW_EXTRACT ? {debugThrowExtract: true} : {})});
  }
  const setup0 = structuredClone(setup);
  const runCtx = {
    deckId: deckId0,
    phase: structuredClone(phase0),
    calcSettings: structuredClone(calcSettings0),
    setup: setup0,
    target,
    saveD,
  };
  lastOpts = opts;
  activeRunCtx = runCtx;
  Object.assign(RUN, {status: 'running', stage: '準備中', started: Date.now(), interim: null, interimTree: null, error: null, prev});
  S.result = null; S.play = null; save();
  const fw = P.carry?.follow;
  const follow = fw?.path?.length && fw.sig && fw.sig === JSON.stringify([setup, target]) && JSON.stringify(fw.calcSettings ?? null) === JSON.stringify(calcSettings0) ? {path: fw.path} : null;
  const canSpecNoDrink = Boolean(saveD && !beyond && S.ui.tab !== 'loop' && setup?.drinks?.length);
  const speculativeNoDrink = canSpecNoDrink
    ? {setup: structuredClone(setup0), target, calcSettings: structuredClone(calcSettings0), maxMs: Math.min(30, st.budgetSec ?? 60) * 1000}
    : null;
  let solveId = 0;
  solveId = startSolve({setup, target, opts, calcSettings: calcSettings0, follow, speculativeNoDrink}, {
    progress: m => { RUN.stage = m.stage; rerender(); },
    update: m => { RUN.interim = m.result; if (m.result?.tree && (!m.result.alt || m.result.alt.tree)) RUN.interimTree = m.result; rerender(); },
    result: m => {
      if (activeRunCtx === runCtx) activeRunCtx = null;
      const fresh = {...m.result, target, setup: structuredClone(setup0), phase: structuredClone(phase0), budgetSec: opts.maxMs / 1000, maxStates: opts.maxStates, calcSettings: structuredClone(calcSettings0), deckId: deckId0, table: null, at: Date.now(), saveD};
      S.result = prev && (prev.tree || !fresh.tree) && fresh.kind !== 'optimal' && betterThan(prev, fresh) ? {...prev, budgetSec: fresh.budgetSec, maxStates: fresh.maxStates, keptPrev: true, table: prev.table} : fresh;
      if (S.result.keptPrev) { discardSpeculativeNoDrink(solveId); RUN.status = 'done'; RUN.prev = null; save(); rerender(); return; }
      RUN.status = m.result.kind === 'incomplete' ? 'done' : 'table'; RUN.prev = null; RUN.stage = '比較表を計算中';
      const R = S.result;
      if (wantNoDrink(R)) {
        const fin = v => { R.noDrink = v; save(); if (S.result === R) rerender(); };
        const stNd = claimSpeculativeNoDrink(solveId, {done: x => fin(x), error: msg => fin({error: msg})});
        if (stNd === 'pending') R.noDrink = {pending: true};
        else if (!stNd) queueNoDrink(R);
      } else {
        discardSpeculativeNoDrink(solveId);
      }
      save(); rerender(); },
    table: m => { if (S.result?.keptPrev) return; if (S.result) S.result.table = m.rows ? {rows: m.rows} : {note: m.note}; RUN.status = 'done'; startNoDrink(S.result); save(); rerender(); },
    error: m => { if (activeRunCtx === runCtx) activeRunCtx = null; discardSpeculativeNoDrink(solveId); RUN.status = 'error'; RUN.error = m.message; rerender(); },
  });
  rerender();
}

export function resumeRun(addSec) {
  const prev = S.result;
  if (!prev || !canResume()) return false;
  const deckId0 = prev.deckId;
  const phase0 = structuredClone(prev.phase);
  const calcSettings0 = structuredClone(Object.hasOwn(prev, 'calcSettings') ? (prev.calcSettings ?? null) : null);
  const setup0 = prev.setup !== undefined ? structuredClone(prev.setup) : undefined;
  const runCtx = {
    deckId: deckId0,
    phase: structuredClone(phase0),
    calcSettings: structuredClone(calcSettings0),
    setup: setup0,
    target: prev.target,
    saveD: prev.saveD,
  };
  Object.assign(RUN, {status: 'running', stage: '続きから計算中', started: Date.now(), interim: null, interimTree: null, error: null, prev});
  lastOpts = {maxMs: (prev.budgetSec + addSec) * 1000, maxStates: prev.maxStates};
  activeRunCtx = runCtx;
  const ok = resumeSolve(addSec * 1000, {
    progress: m => { RUN.stage = m.stage; rerender(); },
    update: m => { RUN.interim = m.result; if (m.result?.tree && (!m.result.alt || m.result.alt.tree)) RUN.interimTree = m.result; rerender(); },
    result: m => {
      if (activeRunCtx === runCtx) activeRunCtx = null;
      const fresh = {...m.result, target: prev.target, setup: setup0 !== undefined ? structuredClone(setup0) : prev.setup, phase: structuredClone(phase0), budgetSec: prev.budgetSec + addSec, maxStates: prev.maxStates,
        calcSettings: structuredClone(calcSettings0), deckId: deckId0, ...(prev.deckChanged ? {deckChanged: true} : {}), table: null, at: Date.now(), resumedSec: (prev.resumedSec || 0) + addSec, saveD: prev.saveD};
      S.result = (prev.tree || !fresh.tree) && fresh.kind !== 'optimal' && betterThan(prev, fresh) ? {...prev, budgetSec: fresh.budgetSec, resumable: fresh.resumable, keptPrev: true} : fresh;
      S.play = null; RUN.status = m.result.kind === 'incomplete' ? 'done' : 'table'; RUN.prev = null;
      if (!S.result.keptPrev) queueNoDrink(S.result);
      save(); rerender(); },
    table: m => { if (!S.result?.keptPrev && S.result) S.result.table = m.rows ? {rows: m.rows} : {note: m.note}; RUN.status = 'done'; if (!S.result?.keptPrev) startNoDrink(S.result); save(); rerender(); },
    error: m => { if (activeRunCtx === runCtx) activeRunCtx = null; RUN.status = 'error'; RUN.error = m.message; rerender(); },
  });
  if (!ok && activeRunCtx === runCtx) activeRunCtx = null;
  rerender();
  return ok;
}

export const lastBudget = () => (lastOpts?.maxMs ?? S.settings.budgetSec * 1000) / 1000;
export function cancelRun() {
  cancelNoDrink();
  cancelSolve();
  const ctx = activeRunCtx;
  activeRunCtx = null;
  if (RUN.status === 'running') {
    const interimBest = RUN.interim?.tree && (!RUN.interim.alt || RUN.interim.alt.tree) ? RUN.interim : RUN.interimTree || RUN.interim;
    if (RUN.prev && (RUN.prev.tree || !interimBest?.tree) && !betterThan(interimBest, RUN.prev)) S.result = RUN.prev;
    else if (interimBest) {
      const deckId = ctx && Object.hasOwn(ctx, 'deckId') ? ctx.deckId : deck()?.id;
      const phase = structuredClone(ctx && Object.hasOwn(ctx, 'phase') ? ctx.phase : S.phase);
      const calcSettings = structuredClone(ctx && Object.hasOwn(ctx, 'calcSettings') ? ctx.calcSettings : (S.calcSettings ?? null));
      S.result = {
        ...interimBest,
        ...(ctx?.target !== undefined ? {target: ctx.target} : {}),
        ...(ctx?.setup !== undefined ? {setup: structuredClone(ctx.setup)} : {}),
        ...(ctx?.saveD !== undefined ? {saveD: ctx.saveD} : {}),
        ...(RUN.prev?.deckChanged ? {deckChanged: true} : {}),
        final: true,
        canceled: true,
        table: null,
        at: Date.now(),
        deckId,
        phase,
        calcSettings,
        budgetSec: lastBudget(),
        maxStates: lastOpts?.maxStates ?? S.settings.maxStates,
      };
    }
    RUN.status = 'canceled'; RUN.prev = null;
  } else if (RUN.status === 'table') { if (S.result) S.result.table = {note: '比較表は途中でやめました'}; RUN.status = 'done'; }
  save(); rerender();
}
