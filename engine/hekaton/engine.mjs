import {parseExpr, parseSequence} from '../talos/dsl.mjs?v=1.25.0';
import {cardVariant, sharedAbilityItem} from '../talos/data.mjs?v=1.25.0';
import {createTables, ONE, q, qadd, qmul} from './tables.mjs?v=1.25.0';

export const MAX_TYPES = 16, MAX_COUNT = 15, MAX_DRINKS = 4, MAX_RECS = 8, MAX_REC_L = 15;
const HAND = 0, DISC = 2, REM = 4;
const HELD = 6;
const DRINKS = 7;
const DECK = 8;
const RECS = 9;
const USES = 10, ST = 11, PREV = 12, HEAT = 13, EXTRA = 14, FACTOR = 15, BONUS = 16, STRB = 17, DONE = 18,
  DIRT = 19, PT = 20, STT = 21, LT = 22, CUSED = 23, TUSED = 24, FP = 25, CFP = 26, FPB = 27, SCORE = 28;
export const W = 29;
export const P_ITEMS_CAPABILITY = 'p-items';
export const ENTERTAINER_CAPABILITY = 'entertainer-growth';
export const CONDITIONAL_ANOMALY_CAPABILITY = 'conditional-anomaly';
export const HOLD_TWO_CAPABILITY = 'hold-two';
export const INLINE_COND_CAPABILITY = 'inline-cond';
export const tecnaiSetup = setup => setup.loop === false ? {...setup, loop: undefined} : setup;
const LIM = {[USES]: 255, [HEAT]: 1 << 20, [EXTRA]: 1 << 16, [FACTOR]: 1 << 16, [BONUS]: 1 << 16, [STRB]: 1 << 16, [DIRT]: 255, [PT]: 255, [STT]: 255, [LT]: 255,
  [CUSED]: 255, [TUSED]: 255, [FP]: 1 << 16, [CFP]: 1 << 16, [FPB]: 1 << 16, [SCORE]: 0x7fffffff};
const FIELD_NAME = {[USES]: 'uses', [HEAT]: 'heat', [EXTRA]: 'extra', [FACTOR]: 'factor', [BONUS]: 'bonus', [STRB]: 'strB', [DIRT]: 'dirT', [PT]: 'pT', [STT]: 'sT', [LT]: 'lT',
  [CUSED]: 'cardsUsed', [TUSED]: 'turnUsed', [FP]: 'fp', [CFP]: 'cfp', [FPB]: 'fpb', [SCORE]: 'score'};
const overflow = what => { throw Error('HEKATON_OVERFLOW：' + what + 'が決まった大きさを超えました'); };
const unsupported = what => { throw Error('HEKATON_UNSUPPORTED：' + what); };

const STANCES = ['preservation', 'preservation2', 'leisure', 'strength', 'strength2', 'fullPower', 'none'];
const K1 = 0, K2 = 1, NON = 2, STR = 3, STR2 = 4, FULL = 5, NOST = 6, NONE = -1;
const isPres = st => st === K1 || st === K2, isStr = st => st === STR || st === STR2;
const MULT4 = [2, 1, 0, 8, 10, 12, 4];

const cnt = (s, z, ty) => (s[z + (ty >> 3)] >>> ((ty & 7) * 4)) & 15;
function addCnt(s, z, ty, d) {
  const v = cnt(s, z, ty) + d;
  if (v < 0) throw Error('札がありません');
  if (v > MAX_COUNT) overflow('同じ種類の札の枚数');
  const w = z + (ty >> 3), sh = (ty & 7) * 4;
  s[w] = (s[w] & ~(15 << sh)) | (v << sh);
}
const GACT_SHIFT = 16, GACT_BITS = 15, GACT_MAX = (1 << GACT_BITS) - 1;
const gact = s => s[HELD] >>> GACT_SHIFT;
const heldLow = s => s[HELD] & 0xffff;
const nib8 = x => { x = (x & 0x0f0f0f0f) + ((x >>> 4) & 0x0f0f0f0f); return Math.imul(x, 0x01010101) >>> 24; };
const zoneTotal = (s, z) => nib8(s[z]) + nib8(s[z + 1]);
const LIMA = Float64Array.from({length: W}, (_, i) => LIM[i] ?? Infinity);
function setField(s, f, v) {
  if (v >= 0 && v <= LIMA[f] && Number.isInteger(v)) { s[f] = v; return; }
  if (!Number.isInteger(v)) unsupported((FIELD_NAME[f] || f) + 'が整数になりません：' + v);
  if (v < 0) unsupported('負の値：' + (FIELD_NAME[f] || f));
  overflow(FIELD_NAME[f] || String(f));
}

const OP = {STANCE: 1, SCORE: 2, FACTOR: 3, EXTRA: 4, BONUS: 5, STRB: 6, USES: 7, DRAW: 8, EXCH: 9, INSERT: 10, FP: 11, FPSUB: 12, HOLD: 13, GROW_ACT: 14, HERBAL: 15, HOLD_THIS: 16, IF_SKIP: 17,
  BEGIN_CARD: 20, END_CARD: 21, BEGIN_DRINK: 22, AFTER_CARD: 23, MAYBE_END: 24, END_TURN: 25};
export const OP_NAMES = Object.fromEntries(Object.entries(OP).map(([k, v]) => [v, k]));
const BRANCHING = new Set([OP.DRAW, OP.EXCH, OP.HERBAL]);
const HERBAL_TARGET = JSON.stringify(parseExpr('pIdol & (deck | discarded)'));
const HOLD_TWO = JSON.stringify(parseSequence('holdSelectedUpto[deck | discarded](2)')[0]);
const HELD_GROWTH = new Map([[753, 6], [754, 2]].map(([id, cost]) =>
  [id, JSON.stringify(parseSequence('target:held { g.scoreTimes+=1; g.cost-=' + cost + ' }')[0])]));
const HELD_SCORE_GROWTH = JSON.stringify(parseSequence('target:held { g.score+=5 }')[0]);
const IN_TURN = new Set(['beforeCardUsed', 'cardUsed', 'activeCardUsed', 'mentalCardUsed', 'afterCardUsed', 'afterActiveCardUsed', 'afterMentalCardUsed', 'stanceChanged',
  'stanceValueChanged', 'endOfTurn', 'staminaDecreased', 'fullPowerChargeIncreased']);
const LATER = new Set(['turn', 'startOfTurn', 'beforeStartOfTurn', 'afterStartOfTurn', 'everyTurn', 'startOfStage', 'afterStartOfStage', 'prestage', 'turnSkipped']);
const ACTIVE_P_ITEMS = new Set([168, 169, 172, 173]);
const MENTAL_P_ITEMS = new Set([257, 258]);
const PILES = ['hand', 'deck', 'discard', 'removed', 'held'];
const isEntertainer = id => id === 773 || id === 774;
const entertainerEffect = parseSequence('at:stanceChanged { if:isDirectEffect & stanceChangedByDirectEffectTimes%3==2 { target:this { g.scoreTimes+=1; g.typedCost+=1 } }; limit:1 }')[0];
const isId = (e, name) => e?.t === 'id' && e.name === name;
const IGNORED = new Set(['enthusiasmExtensionTurns', 'genki', 'fixedGenki', 'stamina', 'fixedStamina', 'halfCostTurns', 'doubleCostTurns', 'costReduction',
  'costIncrease', 'nullifyCostCards', 'nullifyCostActiveCards', 'cost', 'nullifyGenkiTurns', 'doubleBuffCostTurns',
  'g.cost', 'g.typedCost', 'g.genki', 'g.fullPowerCharge', 'g.halfCostTurns']);
const OUT_OF_SCOPE_CALLS = {holdSelectedUpto: '保留（最大 n 枚）', moveRandomToHand: '乱数で札を選ぶ効果',
  removeRandom: '乱数で札を選ぶ効果', useRandomCardFree: '乱数で選んだ札を使う効果', addRandomUpgradedSSRCardToHand: '乱数で札を選ぶ効果'};

const directStaminaCost = card => (card.cost || []).some(x => x.kind === 'action' && x.op === '-=' && x.lhs === 'stamina' && x.rhs?.t === 'num' && x.rhs.v > 0);
const specOf = x => typeof x === 'number' ? {id: x} : x;
const growingEntertainer = x => isEntertainer(x?.id) && x.grown !== 'full';
export const hasGrowingEntertainer = setup => PILES.some(k => (setup[k] || []).some(x => growingEntertainer(specOf(x))));
const num = (e, where) => { if (e?.t !== 'num') unsupported('数でない式（' + where + '）'); return e.v; };
const pct = (v, where) => { const r = Math.round(v * 100); if (Math.abs(r / 100 - v) > 1e-9) unsupported('0.01 単位でない倍率 ' + v + '（' + where + '）'); return r; };

export function createHekaton(data, setup, options = {}) {
  if (setup.loop) unsupported('ループ込みの計算');
  if ((setup.registered || []).length) unsupported('登録された効果');
  for (const k of ['scoreBuff', 'strengthEffectBuff', 'fullPowerChargeBuff', 'enthusiasmBuff', 'trial'])
    if (setup[k] != null && (typeof setup[k] !== 'number' || !(setup[k] >= 0) || Math.abs(Math.round(setup[k] * 100) / 100 - setup[k]) > 1e-9))
      unsupported(k + ' は 0 以上で 0.01 単位の数だけ：' + setup[k]);
  if (setup.drinkCap != null && !(Number.isInteger(setup.drinkCap) && setup.drinkCap >= 0)) unsupported('drinkCap は 0 以上の整数だけ：' + setup.drinkCap);
  if (setup.nullifyCostCardsCarriedFirst) unsupported('nullifyCostCardsCarriedFirst');
  const cap = setup.cap ?? 5;
  const trialNum = Math.round((setup.trial ?? 1) * 100);
  if (Math.abs(trialNum / 100 - (setup.trial ?? 1)) > 1e-9) unsupported('試験の倍率が 0.01 単位でない');

  const types = [], typeIdx = new Map();
  let entertainer = null;
  function typeOf(key, g = {}) {
    const card = data.cards.get(key);
    if (!card) throw Error('未登録の札: ' + key);
    const gs = g.score || 0, gt = g.scoreTimes || 0, tc = directStaminaCost(card) ? g.typedCost || 0 : 0;
    const k = key + '|' + gs + '|' + gt + (tc ? '|' + tc : '');
    let i = typeIdx.get(k);
    if (i === undefined) {
      i = types.length;
      if (i >= MAX_TYPES) overflow('札の種類の数');
      types.push({card, key: k, ck: key, gs, gt, tc, active: card.type === 'active'});
      typeIdx.set(k, i);
    }
    return i;
  }
  const inTurnEffects = card => card.effects.filter(e => e.kind === 'effect' && e.phase && IN_TURN.has(e.phase));
  function selfGrowth(e) {
    const d = {score: 0, scoreTimes: 0, typedCost: 0}; let lim = e.mods?.limit ?? null;
    (function walk(n) {
      for (const x of n.body || []) {
        if (x.kind !== 'effect' || x.phase) continue;
        if (x.mods?.limit != null && lim === null) lim = x.mods.limit;
        if (x.target?.t === 'id' && x.target.name === 'this') {
          for (const y of x.body) if (y.kind === 'action' && y.op === '+=') {
            if (y.lhs === 'g.score') d.score += y.rhs.v; else if (y.lhs === 'g.scoreTimes') d.scoreTimes += y.rhs.v; else if (y.lhs === 'g.typedCost') d.typedCost += y.rhs.v;
          }
        } else walk(x);
      }
    })(e);
    return {d, lim};
  }
  function resolveCard(x0) {
    const x = specOf(x0);
    if (!data.cards.get(x.id)) throw Error('未登録の札: ' + x.id);
    const growing = growingEntertainer(x);
    if (x.limits != null && !growing) unsupported('札の残り回数の指定');
    const ck = cardVariant(data, x.id, {c11n: x.c11n || null, abilities: x.hif ? ['HIF'] : (x.abilities || [])}), card = data.cards.get(ck);
    const g = {score: (x.g?.score || 0) + (card.startGrowth?.score || 0), scoreTimes: (x.g?.scoreTimes || 0) + (card.startGrowth?.scoreTimes || 0), typedCost: x.g?.typedCost || 0};
    const es = inTurnEffects(card);
    if (growing && (es.length || x.limits != null)) {
      const [e] = es, limit = e?.mods?.limit;
      const idx = data.cards.get(x.id).effects.indexOf(e);
      const definition = JSON.stringify(e, (k, v) => k.startsWith('_') ? undefined : v);
      const expected = JSON.stringify({...entertainerEffect, mods: {limit}});
      if (es.length !== 1 || idx < 0 || !Number.isInteger(limit) || limit < 1 || definition !== expected
          || !directStaminaCost(card)) unsupported('エンターテイナーの自己成長の形');
      if (entertainer) unsupported('成長途中のエンターテイナーは1枚まで');
      if (x.limits != null && (!Array.isArray(x.limits) || x.limits.length !== 1
          || !Number.isInteger(x.limits[0]) || x.limits[0] < 0)) unsupported('エンターテイナーの残り回数');
      const remaining = x.limits?.[0] ?? limit;
      if (remaining > MAX_REC_L) overflow('エンターテイナーの残り回数');
      if (['score', 'scoreTimes', 'typedCost'].some(k => !Number.isSafeInteger(g[k]) || g[k] < 0)
          || !Number.isSafeInteger(g.scoreTimes + remaining) || !Number.isSafeInteger(g.typedCost + remaining))
        unsupported('エンターテイナーの初期成長');
      const ty = typeOf(ck, g);
      entertainer = {ty, path: 'c:' + x.id + ':e.' + idx, remaining};
      return ty;
    }
    if (x.grown === 'full') {
      let any = false;
      for (const e of es) {
        const {d, lim} = selfGrowth(e);
        if (!d.score && !d.scoreTimes) continue;
        if (lim === null) throw Error('回数の上限がない自己成長は grown:full にできません: ' + card.name);
        any = true; g.score += d.score * lim; g.scoreTimes += d.scoreTimes * lim; g.typedCost += d.typedCost * lim;
      }
      if (!any) throw Error('自己成長の効果がない札です（grown:full）: ' + card.name);
    }
    for (const e of es) {
      const dead = x.grown === 'full' && e.mods?.limit != null && e.phase !== 'endOfTurn';
      if (!dead) unsupported('札の効果の記録（' + card.name + '：' + e.phase + '）。成長しきりでない自己成長など');
    }
    for (const k of ['score', 'scoreTimes', 'typedCost'])
      if (!(Number.isInteger(g[k]) && g[k] >= 0)) unsupported('札の成長（' + k + '）は 0 以上の整数だけ：' + g[k] + '（' + card.name + '）');
    return typeOf(ck, g);
  }
  const piles = {};
  for (const k of PILES) piles[k] = (setup[k] || []).map(resolveCard);
  if (entertainer && Object.values(piles).flat().filter(ty => isEntertainer(types[ty].card.id)).length !== 1) {
    unsupported('成長途中のエンターテイナーは単一所持のみ');
  }
  if (piles.held.length > 2) unsupported('保留の札が 3 枚以上');
  const pileTypes = new Set(Object.values(piles).flat());

  const drinkIds = [...new Set(setup.drinks || [])].sort((a, b) => a - b);
  const drinks = drinkIds.map(id => { const d = data.drinks.get(id); if (!d) throw Error('未登録のドリンク: ' + id); return {id, def: d}; });
  if ((setup.drinks || []).length > MAX_DRINKS) overflow('ドリンクの本数');

  const recs = [];
  const pItems = setup.pItems ?? [];
  if (!Array.isArray(pItems)) unsupported('P アイテムの指定');
  for (const x0 of pItems) {
    const x = specOf(x0);
    const it = data.items.get(x?.id);
    if (!it) unsupported('未登録の P アイテム: ' + x?.id);
    const where = 'P アイテム（' + it.name + '）';
    const limits = x.limits ?? null;
    if (limits !== null && !Array.isArray(limits)) unsupported(where + 'の残り回数');
    if (x.counter != null && !Number.isFinite(x.counter)) unsupported(where + 'のカウンタ');
    if (it.effects.every(e => e.kind === 'effect' && LATER.has(e.phase))) {
      if (limits?.length) unsupported(where + 'の残り回数');
      continue;
    }

    const active = ACTIVE_P_ITEMS.has(x.id);
    if (!active && !MENTAL_P_ITEMS.has(x.id)) unsupported(where);
    const [e] = it.effects;
    const gate = e?.body?.[0], cond = gate?.cond;
    const filterName = active ? 'active' : 'mental';
    const condOk = active ? isId(cond, 'isStrength')
      : cond?.t === 'bin' && cond.op === '==' && isId(cond.a, 'stance') && isId(cond.b, 'preservation2');
    const limit = e?.mods?.limit;
    if (it.effects.length !== 1 || e.kind !== 'effect' || e.phase !== 'afterCardUsed' || e.target || e.cond
      || !isId(e.filter, filterName)
      || !Number.isInteger(limit) || limit < 0 || Object.keys(e.mods).length !== 1
      || e.body.length !== 1 || gate?.kind !== 'effect' || gate.phase || gate.target || gate.filter
      || Object.keys(gate.mods ?? {}).length || !condOk || !gate.body.every(b => b.kind === 'action')) {
      unsupported(where + 'の効果の形');
    }
    if (x.counter) unsupported(where + 'のカウンタ');
    if (limits !== null && (limits.length !== 1 || !Number.isInteger(limits[0]) || limits[0] < 0)) {
      unsupported(where + 'の残り回数');
    }
    const stanceMask = active ? (1 << STR) | (1 << STR2) : 1 << K2;
    recs.push({node: e, body: gate.body, path: 'i:' + x.id + '.0', limit, l0: limits?.[0] ?? limit, stanceMask, where});
  }
  const hasPItemRecords = recs.length > 0;
  {
    const seen = new Set();
    for (const k of PILES) for (const ty of piles[k]) {
      const c = types[ty].card;
      for (const a of c.abilities || []) {
        const iid = sharedAbilityItem(data, a, c.baseId);
        if (iid === null || seen.has(iid)) continue;
        seen.add(iid);
        const it = data.items.get(iid); const used = setup.abilityUses?.[a]?.[c.baseId] ?? 0;
        it.effects.forEach((e, idx) => {
          if (!IN_TURN.has(e.phase)) return;
          recs.push({node: e, body: e.body, path: 'i:' + iid + '.' + idx, limit: e.mods?.limit ?? null,
            l0: e.mods?.limit != null ? Math.max(0, e.mods.limit - used) : 0, where: 'HIF'});
        });
      }
    }
  }
  const growthRecord = entertainer?.remaining ? entertainer : null;
  if (recs.length + Number(growthRecord !== null) > MAX_RECS) overflow('効果の記録の数');
  const growthShift = 4 * recs.length;
  const growthDelta = s => growthRecord ? growthRecord.remaining - ((s[RECS] >>> growthShift) & 15) : 0;
  const growthKeyOf = growthRecord ? s => gact(s) | (growthDelta(s) << GACT_BITS) : gact;
  for (const r of recs) {
    if (r.l0 > MAX_REC_L) overflow('効果の記録の残り回数');
    if (r.node.phase !== 'afterCardUsed') unsupported('効果のきっかけ ' + r.node.phase);
    if (r.limit === null) unsupported('回数の上限のない効果の記録');
    if (r.node.cond) unsupported('条件つきの効果の記録');
  }

  function matchTarget(e, ty, loc) {
    const c = types[ty].card;
    switch (e.t) {
      case 'bin':
        if (e.op === '&') return matchTarget(e.a, ty, loc) && matchTarget(e.b, ty, loc);
        if (e.op === '|') return matchTarget(e.a, ty, loc) || matchTarget(e.b, ty, loc);
        break;
      case 'un': if (e.op === '!') return !matchTarget(e.a, ty, loc); break;
      case 'num': return c.baseId === e.v;
      case 'id':
        if (e.name === 'all') return true;
        if (e.name === 'active' || e.name === 'mental' || e.name === 'trouble') return c.type === e.name;
        if (e.name === 'pIdol') return c.sourceType === 'pIdol';
        if (e.name === 'T' || e.name === 'N' || e.name === 'R' || e.name === 'SR' || e.name === 'SSR' || e.name === 'L') return c.rarity === e.name;
        if (e.name === 'this') return loc === 'used';
        if (e.name === 'hand' || e.name === 'deck' || e.name === 'held' || e.name === 'removed') return loc === e.name;
        if (e.name === 'discarded') return loc === 'discard';
        if (/^\d+$/.test(e.name)) return c.baseId === Number(e.name);
        break;
      case 'call':
        if (e.name === 'ability') return (c.abilities || []).includes(e.args[0]?.name);
        if (e.name === 'baseId') return c.baseId === num(e.args[0], 'baseId');
        if (e.name === 'id') return c.id === num(e.args[0], 'id');
        break;
    }
    unsupported('札の対象 ' + JSON.stringify(e));
  }

  const pendingCountConds = [];
  let hasInlineCond = false;
  function compileCond(e) {
    if (!e) return null;
    if (e.t === 'id') {
      if (e.name === 'isStrength') return {kind: 'isStrength'};
      if (e.name === 'isPreservation') return {kind: 'isPreservation'};
      if (e.name === 'isFullPower') return {kind: 'isFullPower'};
      return null;
    }
    if (e.t === 'bin') {
      if ((e.op === '==' || e.op === '!=') && isId(e.a, 'stance') && e.b?.t === 'id') {
        const st = STANCES.indexOf(e.b.name);
        if (st >= 0) return {kind: e.op === '==' ? 'stanceEq' : 'stanceNe', v: st};
      }
      if (e.op === '>=' && e.b?.t === 'num' && Number.isInteger(e.b.v) && e.b.v >= -0x80000000 && e.b.v <= 0x7fffffff) {
        const v = e.b.v;
        if (isId(e.a, 'preservationTimes')) return {kind: 'preservationTimesGe', v};
        if (isId(e.a, 'strengthTimes')) return {kind: 'strengthTimesGe', v};
        if (isId(e.a, 'stanceChangedTimes')) return {kind: 'stanceChangedTimesGe', v};
        if (isId(e.a, 'fullPowerCharge')) return {kind: 'fullPowerChargeGe', v};
        if (e.a?.t === 'call' && e.a.name === 'countCards' && !e.a.args?.length && e.a.target) {
          const cond = {kind: 'countCardsGe', masks: null, v, _target: e.a.target};
          pendingCountConds.push(cond);
          return cond;
        }
      }
    }
    return null;
  }
  function evalCond(c, st, fp, pT, sT, s) {
    switch (c.kind) {
      case 'isStrength': return isStr(st);
      case 'isPreservation': return isPres(st) || st === NON;
      case 'isFullPower': return st === FULL;
      case 'stanceNotNone': return st !== NOST;
      case 'stanceEq': return st === c.v;
      case 'stanceNe': return st !== c.v;
      case 'preservationTimesGe': return pT >= c.v;
      case 'strengthTimesGe': return sT >= c.v;
      case 'stanceChangedTimesGe': return pT + sT >= c.v;
      case 'fullPowerChargeGe': return fp >= c.v;
      case 'countCardsGe': {
        const [mHand, mDisc, mRem, mHeld, mDeck] = c.masks;
        let n = 0;
        if (mHand || mDisc || mRem) {
          for (let ty = 0; ty < types.length; ty++) {
            const bit = 1 << ty;
            if (mHand & bit) n += cnt(s, HAND, ty);
            if (mDisc & bit) n += cnt(s, DISC, ty);
            if (mRem & bit) n += cnt(s, REM, ty);
          }
        }
        if (mHeld) {
          const h0 = s[HELD] & 255, h1 = (s[HELD] >>> 8) & 255;
          if (h0 && (mHeld & (1 << (h0 - 1)))) n++;
          if (h1 && (mHeld & (1 << (h1 - 1)))) n++;
        }
        if (mDeck) {
          for (const [ty, k] of tables.contentCounts(s[DECK])) if (mDeck & (1 << ty)) n += k;
        }
        return n >= c.v;
      }
    }
    throw Error('未対応の条件: ' + c.kind);
  }
  const cleanCond = c => c.kind === 'countCardsGe' ? {kind: c.kind, masks: c.masks, v: c.v} : c;

  const holdTarget = [];
  let growsActive = false;
  function compileItems(items, ctx, where, out, drinkId = null, nested = false) {
    for (const x of items || []) {
      if (x.kind === 'action') {
        if (x.op === 'call') {
          if (drinkId === 13 && x.name === 'moveRandomToHand') {
            if (x.args.length || JSON.stringify(x.target) !== HERBAL_TARGET) unsupported('漢方の対象');
            out.push([OP.HERBAL]);
            continue;
          }
          if (OUT_OF_SCOPE_CALLS[x.name]) unsupported(OUT_OF_SCOPE_CALLS[x.name] + '（' + x.name + '、' + where + '）');
          switch (x.name) {
            case 'setStance': {
              const st = STANCES.indexOf(x.args[0]?.name);
              if (st < 0) unsupported('指針 ' + JSON.stringify(x.args[0]));
              out.push([OP.STANCE, st, ctx === 'card' ? 1 : 0]);
              continue;
            }
            case 'holdSelected':
              if (nested || ctx !== 'drink' || out.length !== 1) unsupported('保留（ドリンクの最初の行動でない。' + where + '）');
              out.push([OP.HOLD]); holdTarget.push(x.target); continue;
            case 'holdThisCard':
              if (ctx !== 'card') unsupported('保留（この札：札以外の効果。' + where + '）');
              hasInlineCond = true;
              out.push([OP.HOLD_THIS]);
              continue;
            case 'drawCard': out.push([OP.DRAW, x.args.length ? num(x.args[0], where) : 1]); continue;
            case 'exchangeHand': out.push([OP.EXCH]); continue;
            case 'addCardToDeck': {
              const id = num(x.args[0], where);
              if (entertainer && isEntertainer(id)) unsupported('途中で加わるエンターテイナー');
              out.push([OP.INSERT, typeOf(id)]);
              continue;
            }
            case 'setScoreBuff': out.push([OP.BONUS, pct(num(x.args[0], where), where)]); continue;
            case 'setEnthusiasmBuff': out.push([OP.FACTOR, pct(num(x.args[0], where), where)]); continue;
            case 'setEnthusiasmBonus': out.push([OP.EXTRA, num(x.args[0], where)]); continue;
            case 'setStrengthEffectBuff': unsupported('強気の効果を変える効果（比べで確かめていない。' + where + '）');
          }
          unsupported('効果 ' + x.name + '（' + where + '）');
        }
        const L = x.lhs;
        if (L === 'fullPowerCharge') {
          const v = num(x.rhs, where);
          if (x.op === '+=') out.push([OP.FP, v, ctx === 'card' ? 1 : 0]);
          else if (x.op === '-=') unsupported('全力値を減らす効果（比べで確かめていない。' + where + '）');
          else unsupported('fullPowerCharge の ' + x.op);
          continue;
        }
        if (IGNORED.has(L)) continue;
        const v = num(x.rhs, where);
        if (L === 'score') { if (x.op !== '+=') unsupported('score の ' + x.op); out.push([OP.SCORE, v, ctx === 'card' ? 1 : 0]); continue; }
        if (L === 'cardUsesRemaining') {
          if (x.op === '+=') out.push([OP.USES, v]); else if (x.op === '-=') out.push([OP.USES, -v]); else unsupported('cardUsesRemaining の ' + x.op);
          continue;
        }
        unsupported('代入 ' + L + x.op + '（' + where + '）');
      } else if (x.kind === 'effect') {
        if (x.phase) {
          if (LATER.has(x.phase)) continue;
          unsupported('効果の登録（' + x.phase + '、' + where + '）');
        }
        if (x.target && !x.cond && (x.body || []).every(y => y.kind === 'action' && IGNORED.has(y.lhs))) continue;
        if (x.target?.t === 'id' && x.target.name === 'active' && !x.cond && !x.mods?.limit && (x.body || []).every(y => y.kind === 'action' && (IGNORED.has(y.lhs) || (y.lhs === 'g.score' && y.op === '+=' && y.rhs?.t === 'num' && Number.isInteger(y.rhs.v) && y.rhs.v >= 0)))) {
          const v = x.body.reduce((a, y) => a + (y.lhs === 'g.score' ? y.rhs.v : 0), 0);
          if (v) { out.push([OP.GROW_ACT, v]); growsActive = true; }
          continue;
        }
        if (!x.target && !x.filter && x.cond && !Object.keys(x.mods ?? {}).length) {
          const cond = compileCond(x.cond);
          if (cond) {
            const sub = [];
            compileItems(x.body, ctx, where, sub, drinkId, true);
            if (sub.length) {
              hasInlineCond = true;
              out.push([OP.IF_SKIP, cond, sub.length], ...sub);
            }
            continue;
          }
        }
        unsupported('入れ子の効果（' + where + '）');
      } else unsupported('項目 ' + x.kind + '（' + where + '）');
    }
    return out;
  }

  const fpCostOf = ty => {
    const card = types[ty].card; let v = 0;
    for (const x of card.cost || []) if (x.kind === 'action' && x.lhs === 'fullPowerCharge') {
      if (x.op !== '-=' || x.rhs?.t !== 'num') unsupported('全力値のコストの書き方（' + card.name + '）');
      v += Math.max(0, x.rhs.v - (card.startGrowth?.typedCost ?? 0));
    }
    return v;
  };
  const recBody = recs.map(r => {
    if (r.body.some(b => b.kind === 'effect')) unsupported('記録の効果の入れ子');
    const prog = compileItems(r.body, 'effect', r.where, []);
    if (r.stanceMask !== undefined) {
      const op = r.stanceMask === (1 << K2) ? OP.EXTRA : OP.SCORE;
      if (!prog.length || prog.some(([id]) => id !== op)) unsupported(r.where + 'の効果の本体');
    }
    return prog;
  });
  const cardTypePhase = recs.map(({node}) => hasPItemRecords && (isId(node.filter, 'active') || isId(node.filter, 'mental')));
  const recOrder = recs.map((_, i) => i).sort((a, b) => Number(cardTypePhase[a]) - Number(cardTypePhase[b]));
  const cardProg = [], usable = [], usableMeta = [], fpCost = [], holdTwo = [];
  let hasConditionalAnomaly = false;
  function buildType(ty) {
    const t = types[ty], card = t.card;
    if (!pileTypes.has(ty) && inTurnEffects(card).length) unsupported('途中で加わる札の効果の記録（' + card.name + '）');
    const prog = [[OP.BEGIN_CARD, ty]];
    if (HELD_GROWTH.has(card.id) && card.actions[0]?.name === 'holdSelectedUpto') {
      const [select, grow, ...rest] = card.actions;
      if (JSON.stringify(select) !== HOLD_TWO || JSON.stringify(grow) !== HELD_GROWTH.get(card.id)) {
        unsupported('本領発揮の保留または成長の形');
      }
      holdTwo[ty] = true;
      prog.push([OP.HOLD]);
      const actions = card.id === 754 ? rest.filter(op => JSON.stringify(op) !== HELD_SCORE_GROWTH) : rest;
      compileItems(actions, 'card', card.name, prog);
    } else compileItems(card.actions, 'card', card.name, prog);
    prog.push([OP.END_CARD, ty, card.once ? 1 : 0]);
    prog.push([OP.AFTER_CARD, ty]);
    prog.push([OP.MAYBE_END]);
    cardProg[ty] = prog;
    const uMeta = [];
    usable[ty] = (card.usable || []).map(e => {
      if (e.t === 'id' && e.name === 'isStrength') { uMeta.push({kind: 'isStrength'}); return s => isStr(s[ST]); }
      if (e.t === 'id' && e.name === 'isPreservation') { uMeta.push({kind: 'isPreservation'}); return s => isPres(s[ST]) || s[ST] === NON; }
      if (e.t === 'bin' && e.op === '>=' && e.a?.t === 'id' && e.a.name === 'preservationTimes' && e.b?.t === 'num') { const v = e.b.v; uMeta.push({kind: 'preservationTimesGe', v}); return s => s[PT] >= v; }
      const id = card.id;
      if ((id === 404 || id === 405) && e.t === 'bin' && e.op === '!=' && isId(e.a, 'stance') && isId(e.b, 'none')) {
        hasConditionalAnomaly = true;
        uMeta.push({kind: 'stanceNotNone'});
        return s => s[ST] !== NOST;
      }
      if ((id === 406 || id === 407) && isId(e, 'isFullPower')) {
        hasConditionalAnomaly = true;
        uMeta.push({kind: 'isFullPower'});
        return s => s[ST] === FULL;
      }
      if ((id === 546 || id === 547) && e.t === 'bin' && e.op === '>=' && isId(e.a, 'fullPowerCharge') && e.b?.t === 'num' && e.b.v === 5) {
        hasConditionalAnomaly = true;
        uMeta.push({kind: 'fullPowerChargeGe', v: 5});
        return s => s[FP] >= 5;
      }
      const cond = compileCond(e);
      if (cond) {
        hasInlineCond = true;
        uMeta.push(cond);
        return s => evalCond(cond, s[ST], s[FP], s[PT], s[STT], s);
      }
      unsupported('使える条件 ' + JSON.stringify(e) + '（' + card.name + '）');
    });
    usableMeta[ty] = uMeta;
    fpCost[ty] = fpCostOf(ty);
  }
  const drinkSelT = [];
  const drinkProg = drinks.map((d, i) => {
    const prog = [[OP.BEGIN_DRINK]], n0 = holdTarget.length;
    compileItems(d.def.actions, 'drink', d.def.name, prog, d.id);
    prog.push([OP.MAYBE_END]);
    drinkSelT[i] = holdTarget.length > n0 ? holdTarget[holdTarget.length - 1] : null;
    return prog;
  });
  for (let ty = 0; ty < types.length; ty++) buildType(ty);
  const ZONES_FOR_COUNT = ['hand', 'discard', 'removed', 'held', 'deck'];
  for (const c of pendingCountConds) {
    c.masks = ZONES_FOR_COUNT.map(loc => {
      let mask = 0;
      for (let ty = 0; ty < types.length; ty++) if (matchTarget(c._target, ty, loc)) mask |= 1 << ty;
      return mask;
    });
  }
  const hasHoldTwo = holdTwo.some(Boolean);
  const addedTypes = types.length - pileTypes.size;
  if (hasHoldTwo && (growsActive || addedTypes > 1 || (growthRecord && addedTypes))) {
    unsupported('本領発揮と種類の割当順を変える成長・生成の組み合わせ');
  }
  const recFilter = recs.map(r => types.map((_, ty) => !r.node.filter || matchTarget(r.node.filter, ty, 'used')));
  for (const prog of drinkProg) for (const op of prog) if (op[0] === OP.HERBAL) {
    op.push(types.reduce((mask, t, ty) => t.card.sourceType === 'pIdol' ? mask | (1 << ty) : mask, 0));
  }
  if (growsActive) for (const pr of [...cardProg, ...drinkProg]) for (const op of pr || []) if (op[0] === OP.INSERT && types[op[1]].active) unsupported('アクティブの札の成長と、途中で加わるアクティブの札');
  const holdMatch = drinkSelT.map(t => t && (loc => types.map((_, ty) => matchTarget(t, ty, loc))));
  const holdMatchT = holdMatch.map(f => f && {deck: f('deck'), discard: f('discard'), hand: f('hand')});

  const tables = createTables({cap, types});

  const root = new Array(W).fill(0);
  for (const ty of piles.hand) addCnt(root, HAND, ty, 1);
  for (const ty of piles.discard) addCnt(root, DISC, ty, 1);
  for (const ty of piles.removed) addCnt(root, REM, ty, 1);
  root[HELD] = piles.held.reduce((a, ty, i) => a | ((ty + 1) << (8 * i)), 0);
  const di = (setup.drinks || []).slice().sort((a, b) => a - b).map(id => drinkIds.indexOf(id));
  root[DRINKS] = di.reduce((a, d, i) => a | ((d + 1) << (8 * i)), 0);
  root[DECK] = tables.allStars(piles.deck.slice().sort((a, b) => a - b));
  root[RECS] = recs.reduce((a, r, i) => a | (r.l0 << (4 * i)), 0);
  if (growthRecord) root[RECS] |= growthRecord.remaining << growthShift;
  const st0 = STANCES.indexOf(setup.stance || 'preservation');
  if (st0 < 0) unsupported('指針 ' + setup.stance);
  setField(root, USES, setup.cardUses ?? 1); root[ST] = st0;
  root[PREV] = (setup.prevStance && setup.prevStance !== 'none' ? STANCES.indexOf(setup.prevStance) : NONE) + 1;
  setField(root, HEAT, setup.enthusiasm ?? 0); setField(root, EXTRA, setup.enthusiasmBonus ?? 0);
  setField(root, FACTOR, Math.round((setup.enthusiasmBuff ?? 1) * 100)); setField(root, BONUS, Math.round((setup.scoreBuff ?? 0) * 100));
  setField(root, STRB, Math.round((setup.strengthEffectBuff ?? 0) * 100));
  setField(root, DIRT, setup.stanceChangedByDirectEffectTimes ?? 0); setField(root, PT, setup.preservationTimes ?? 0); setField(root, STT, setup.strengthTimes ?? 0);
  setField(root, LT, setup.leisureTimes ?? 0); setField(root, CUSED, setup.cardsUsed ?? 0); setField(root, TUSED, setup.turnCardsUsed ?? 0);
  setField(root, FP, setup.fullPowerCharge ?? 0); setField(root, CFP, setup.cumulativeFullPowerCharge ?? 7); setField(root, FPB, Math.round((setup.fullPowerChargeBuff ?? 0) * 100));
  root[SCORE] = 0;
  if (zoneTotal(root, HAND) > cap) throw Error('手札上限を超えました');

  const ceilDiv = (a, b) => Math.floor((a + b - 1) / b);
  let roundTecnai = false;
  const ceilS = x => { const n = Math.round(x); return Math.abs(x - n) < 1e-9 ? n : Math.ceil(x); };
  const trialF = setup.trial ?? 1;
  function addEnthusiasm(s, v) {
    const x = (v + s[EXTRA]) * s[FACTOR];
    if (x < 0) unsupported('熱意の増分が負');
    setField(s, HEAT, s[HEAT] + (roundTecnai ? Math.ceil(x / 100 - 1e-9) : ceilDiv(x, 100)));
  }
  const stanceMult100 = s => 25 * MULT4[s[ST]] + (isStr(s[ST]) ? s[STRB] : 0);
  function stageB(a, m, bonus) {
    const x = a * m * (100 + bonus); if (!Number.isSafeInteger(x)) overflow('点の計算の途中の値');
    return ceilDiv(x, 10000);
  }
  function stageG(b) {
    const x = b * trialNum; if (!Number.isSafeInteger(x)) overflow('点の計算の途中の値');
    return ceilDiv(x, 100);
  }
  function addScore(s, v) {
    if (!(v > 0)) return;
    if (roundTecnai) {
      const a = v + s[HEAT], m = stanceMult100(s);
      const bF = ceilS(a * (m / 100) * (1 + s[BONUS] / 100)), bI = stageB(a, m, s[BONUS]);
      if (bF !== bI && !(a * m * (100 + s[BONUS]) % 10000 === 0 && bF === bI + 1)) throw Error('丸めで説明できない点の違い（倍率の段）：' + bF + ' と ' + bI);
      const gF = ceilS(bF * trialF), gI = stageG(bF);
      if (gF !== gI && !(bF * trialNum % 100 === 0 && gF === gI + 1)) throw Error('丸めで説明できない点の違い（試験の倍率の段）：' + gF + ' と ' + gI);
      setField(s, SCORE, s[SCORE] + gF); return;
    }
    const a = v + s[HEAT];
    const b = stageB(a, stanceMult100(s), s[BONUS]);
    setField(s, SCORE, s[SCORE] + stageG(b));
  }
  function setStance(s, target, direct) {
    const prev = s[ST];
    if (prev === FULL && target !== NOST) return;
    if (prev === NON && isPres(target)) return;
    if (prev === NON && target === FULL) unsupported('のんびりから全力');
    const next = isPres(target) && isPres(prev) ? K2 : isStr(target) && isStr(prev) ? STR2 : target;
    s[PREV] = prev + 1; s[ST] = next;
    const change = next !== prev && !(prev === K1 && next === K2) && !(prev === STR && next === STR2);
    if (!change) return;
    if ((prev === K1 || prev === K2 || prev === NON) && next !== NON) {
      setField(s, USES, s[USES] + 1);
      addEnthusiasm(s, prev === K1 ? 5 : prev === K2 ? 8 : 10);
    }
    if (growthRecord && (direct || next === FULL) && s[DIRT] % 3 === 2
        && ((s[RECS] >>> growthShift) & 15)) s[RECS] = (s[RECS] - (1 << growthShift)) | 0;
    if (isPres(next)) setField(s, PT, s[PT] + 1); else if (isStr(next)) setField(s, STT, s[STT] + 1); else if (next === NON) setField(s, LT, s[LT] + 1);
    if (direct) setField(s, DIRT, s[DIRT] + 1);
  }

  function drawOne(s) {
    if (zoneTotal(s, HAND) >= cap) return [[ONE, s]];
    if (!tables.size(s[DECK])) {
      if (!zoneTotal(s, DISC)) return [[ONE, s]];
      const z = []; for (let ty = 0; ty < MAX_TYPES; ty++) for (let k = cnt(s, DISC, ty); k > 0; k--) z.push(ty);
      s[DECK] = tables.allStars(z); s[DISC] = 0; s[DISC + 1] = 0;
    }
    const outs = tables.draw(s[DECK]);
    return outs.map((o, i) => { const t = i === outs.length - 1 ? s : s.slice(); addCnt(t, HAND, o.ty, 1); t[DECK] = o.deck; return [o.p, t]; });
  }

  const DRAW_MEMO_MAX = options.drawMemoMax ?? 200000;
  const drawMemo = new Map(); let drawMemoN = 0;
  function drawMany(s, n) {
    const ht = zoneTotal(s, HAND), key = (s[DECK] * 64 + n) * 256 + ht, d0 = s[DISC], d1 = s[DISC + 1];
    let bucket = n < 64 && ht < 256 ? drawMemo.get(key) : [], m = null;
    if (bucket) { for (let i = 0; i < bucket.length; i += 3) if (bucket[i] === d0 && bucket[i + 1] === d1) { m = bucket[i + 2]; break; } }
    else drawMemo.set(key, bucket = []);
    if (!m) {
      const h0 = new Int32Array(MAX_TYPES); for (let ty = 0; ty < MAX_TYPES; ty++) h0[ty] = cnt(s, HAND, ty);
      let cur = [[ONE, s.slice()]];
      for (let i = 0; i < n; i++) cur = mergeSame(cur.flatMap(([p, t]) => drawOne(t).map(([p2, u]) => [qmul(p, p2), u])));
      m = cur.map(([p, t]) => { const d = []; for (let ty = 0; ty < MAX_TYPES; ty++) { const k = cnt(t, HAND, ty) - h0[ty]; if (k) d.push(ty, k); } return {p, d, deck: t[DECK], d0: t[DISC], d1: t[DISC + 1]}; });
      if (++drawMemoN > DRAW_MEMO_MAX) { drawMemo.clear(); drawMemoN = 1; drawMemo.set(key, bucket = []); }
      bucket.push(d0, d1, m);
    }
    return m.map((o, i) => { const t = i === m.length - 1 ? s : s.slice(); for (let j = 0; j < o.d.length; j += 2) addCnt(t, HAND, o.d[j], o.d[j + 1]); t[DECK] = o.deck; t[DISC] = o.d0; t[DISC + 1] = o.d1; return [o.p, t]; });
  }

  const opCount = new Float64Array(64), cardCount = new Map(), drinkCount = new Map();
  const toObj = (m, keyOf) => { const o = {}; for (const [k, v] of m) if (v) o[keyOf(k)] = v; return o; };
  const stats = {branchContinue: 0, multiCand: 0, hifFired: 0,
    get ops() { const o = {}; for (let i = 0; i < opCount.length; i++) if (opCount[i]) o[i] = opCount[i]; return o; },
    get cards() { return toObj(cardCount, k => k); }, get drinks() { return toObj(drinkCount, k => k); }};
  function pushHeld(s, ty) {
    let a = s[HELD] & 255, b = (s[HELD] >>> 8) & 255;
    const v = ty + 1;
    if (!a) a = v; else if (!b) b = v; else { addCnt(s, DISC, a - 1, 1); a = b; b = v; }
    s[HELD] = (s[HELD] & ~0xffff) | a | (b << 8);
  }
  function step(s, op, ctx) {
    opCount[op[0]]++;
    switch (op[0]) {
      case OP.STANCE: setStance(s, op[1], op[2] === 1); return null;
      case OP.SCORE: {
        const v = op[1] + (op[2] && ctx.ty >= 0 ? types[ctx.ty].gs + (types[ctx.ty].active ? gact(s) : 0) : 0);
        addScore(s, v);
        if (ctx.sTimes > 0) { const n = ctx.sTimes; ctx.sTimes = 0; for (let i = 0; i < n; i++) addScore(s, v); }
        return null;
      }
      case OP.FACTOR: setField(s, FACTOR, s[FACTOR] + op[1]); return null;
      case OP.EXTRA: setField(s, EXTRA, s[EXTRA] + op[1]); return null;
      case OP.BONUS: setField(s, BONUS, s[BONUS] + op[1]); return null;
      case OP.USES: setField(s, USES, s[USES] + op[1]); return null;
      case OP.INSERT: s[DECK] = tables.insert(s[DECK], op[1]); return null;
      case OP.HERBAL: {
        if (zoneTotal(s, HAND) >= cap) return null;
        const hits = [];
        for (let ty = 0; ty < types.length; ty++) {
          const n = cnt(s, DISC, ty);
          if (n && (op[1] & (1 << ty))) hits.push({ty, n, deck: false});
        }
        for (const [ty, n] of tables.contentCounts(s[DECK])) {
          if (op[1] & (1 << ty)) hits.push({ty, n, deck: true});
        }
        if (!hits.length) return null;
        const total = hits.reduce((sum, hit) => sum + hit.n, 0);
        return {branches: hits.map(({ty, n, deck}) => {
          const child = s.slice();
          if (deck) child[DECK] = tables.hold(s[DECK], ty);
          else addCnt(child, DISC, ty, -1);
          addCnt(child, HAND, ty, 1);
          return [q(n, total), child];
        })};
      }
      case OP.HOLD: {
        if (!ctx.sel) return null;
        for (const sel of ctx.sel) {
          if (sel.from === 'discard') addCnt(s, DISC, sel.ty, -1);
          else if (sel.from === 'hand') addCnt(s, HAND, sel.ty, -1);
          else s[DECK] = tables.hold(s[DECK], sel.ty);
          pushHeld(s, sel.ty);
        }
        return null;
      }
      case OP.HOLD_THIS: ctx.holdThis = true; return null;
      case OP.IF_SKIP: return evalCond(op[1], ctx.snapSt, ctx.snapFp, ctx.snapPt, ctx.snapStt, s) ? null : {skip: op[2]};
      case OP.GROW_ACT: {
        const g = gact(s) + op[1]; if (g > GACT_MAX) overflow('アクティブの札の成長');
        s[HELD] = (s[HELD] & 0xffff) | (g << GACT_SHIFT); return null;
      }
      case OP.FP: {
        let x = op[1] + (op[2] && ctx.ty >= 0 ? types[ctx.ty].card.startGrowth?.fullPowerCharge ?? 0 : 0);
        if (x > 0) { x = x * (100 + s[FPB]) / 100; setField(s, CFP, s[CFP] + x); }
        setField(s, FP, s[FP] + x); return null;
      }
      case OP.BEGIN_CARD: {
        const ty = op[1];
        addCnt(s, HAND, ty, -1); setField(s, USES, s[USES] - 1); setField(s, FP, s[FP] - fpCost[ty]);
        ctx.ty = ty; ctx.sTimes = types[ty].gt + (growthRecord?.ty === ty ? growthDelta(s) : 0);
        ctx.snapSt = s[ST]; ctx.snapFp = s[FP]; ctx.snapPt = s[PT]; ctx.snapStt = s[STT]; ctx.holdThis = false;
        return null;
      }
      case OP.END_CARD: {
        const ty = op[1];
        const holdThis = ctx.holdThis;
        ctx.ty = -1; ctx.sTimes = 0; ctx.holdThis = false;
        setField(s, CUSED, s[CUSED] + 1); setField(s, TUSED, s[TUSED] + 1);
        if (holdThis) pushHeld(s, ty);
        else addCnt(s, op[2] ? REM : DISC, ty, 1);
        return null;
      }
      case OP.BEGIN_DRINK:
        ctx.ty = -1; ctx.sTimes = 0;
        ctx.snapSt = s[ST]; ctx.snapFp = s[FP]; ctx.snapPt = s[PT]; ctx.snapStt = s[STT]; ctx.holdThis = false;
        return null;
      case OP.AFTER_CARD: {
        const ty = op[1]; let ins = null;
        for (const i of recOrder) {
          if (!recFilter[i][ty]) continue;
          const {stanceMask} = recs[i];
          if (stanceMask !== undefined && !(stanceMask & (1 << s[ST]))) continue;
          const l = (s[RECS] >>> (4 * i)) & 15;
          if (l < 1) continue;
          s[RECS] = (s[RECS] & ~(15 << (4 * i))) | ((l - 1) << (4 * i));
          if (stanceMask === undefined) stats.hifFired++;
          (ins ??= []).push(...recBody[i]);
        }
        return ins && ins.length ? {insert: ins} : null;
      }
      case OP.MAYBE_END: if (s[USES] < 1 && !s[DONE]) s[DONE] = 1; return null;
      case OP.DRAW: {
        if (op[1] === 1) return {branches: drawOne(s)};
        return {branches: drawMany(s, op[1])};
      }
      case OP.EXCH: {
        const n = zoneTotal(s, HAND);
        for (let ty = 0; ty < MAX_TYPES; ty++) { const k = cnt(s, HAND, ty); if (k) addCnt(s, DISC, ty, k); }
        s[HAND] = 0; s[HAND + 1] = 0;
        return {branches: drawMany(s, n)};
      }
    }
    throw Error('命令 ' + op[0]);
  }
  const sameWords = (a, b) => { for (let i = 0; i < W; i++) if (a[i] !== b[i]) return false; return true; };
  function mergeSame(list) {
    if (list.length < 2) return list;
    const out = [];
    if (list.length <= 12) { for (const [p, s] of list) { const o = out.find(x => sameWords(x[1], s)); if (o) o[0] = qadd(o[0], p); else out.push([p, s]); } return out; }
    const m = new Map();
    for (const e of list) {
      const s = e[1]; let h = 0x811c9dc5 | 0; for (let i = 0; i < W; i++) h = Math.imul(h ^ s[i], 0x01000193);
      const bucket = m.get(h);
      if (bucket) { const o = bucket.find(x => sameWords(x[1], s)); if (o) { o[0] = qadd(o[0], e[0]); continue; } const n = [e[0], s]; bucket.push(n); out.push(n); }
      else { const n = [e[0], s]; m.set(h, [n]); out.push(n); }
    }
    return out;
  }
  function run(s0, prog, sel = null) {
    const done = [];
    let ops = prog, pc = 0;
    const ctx0 = {ty: -1, sTimes: 0, sel, snapSt: s0[ST], snapFp: s0[FP], snapPt: s0[PT], snapStt: s0[STT], holdThis: false};
    for (;;) {
      if (pc >= ops.length) { done.push([ONE, s0]); return done; }
      const r = step(s0, ops[pc], ctx0);
      if (r === null) { pc++; continue; }
      if (r.skip) { pc += 1 + r.skip; continue; }
      if (r.insert) { ops = ops.slice(0, pc + 1).concat(r.insert, ops.slice(pc + 1)); pc++; continue; }
      if (r.branches.length === 1 && r.branches[0][0] === ONE) { s0 = r.branches[0][1]; pc++; continue; }
      const many = r.branches.length > 1;
      const work = [];
      for (const [p, t] of r.branches) work.push({p, s: t, ops, pc: pc + 1, ctx: {...ctx0}, branched: many});
      return runWork(work, done);
    }
  }
  function runWork(work, done) {
    while (work.length) {
      const w = work.pop();
      if (w.pc >= w.ops.length) { done.push([w.p, w.s]); continue; }
      const op = w.ops[w.pc];
      if (w.branched) stats.branchContinue++;
      const r = step(w.s, op, w.ctx);
      if (r === null) { w.pc++; work.push(w); continue; }
      if (r.skip) { w.pc += 1 + r.skip; work.push(w); continue; }
      if (r.insert) { w.ops = w.ops.slice(0, w.pc + 1).concat(r.insert, w.ops.slice(w.pc + 1)); w.pc++; work.push(w); continue; }
      const many = r.branches.length > 1;
      for (const [p, t] of r.branches) work.push({p: qmul(w.p, p), s: t, ops: w.ops, pc: w.pc + 1, ctx: {...w.ctx}, branched: w.branched || many});
    }
    return done;
  }

  const drinkAt = (s, i) => ((s[DRINKS] >>> (8 * i)) & 255) - 1;
  const drinkCap = setup.drinkCap ?? null, drinkBase = (setup.drinks || []).length;
  const drinksLeft = s => { let n = 0; for (let i = 0; i < MAX_DRINKS; i++) if (drinkAt(s, i) >= 0) n++; return n; };
  const cardActs = [], drinkActs = [];
  const cardAct = ty => cardActs[ty] ??= Object.freeze({type: 'card', ty}), drinkAct = d => drinkActs[d] ??= Object.freeze({type: 'drink', d});
  const selActs = new Map();
  const drinkSelAct = (d, o) => { const k = d + ':' + (o ? o.ty + ':' + o.from : '-'); let a = selActs.get(k); if (!a) { a = Object.freeze(o ? {type: 'drink', d, select: Object.freeze({ty: o.ty, from: o.from})} : {type: 'drink', d, noSelect: true}); selActs.set(k, a); } return a; };
  const cardSelActs = [];
  const selectionKey = sel => sel ? 1 + sel.ty * 2 + Number(sel.from === 'discard') : 0;
  function holdAct(ty, first, second) {
    const cache = cardSelActs[ty] ??= new Map();
    const key = selectionKey(first) * (MAX_TYPES * 2 + 1) + selectionKey(second);
    let a = cache.get(key);
    if (a) return a;
    const multi = first ? [Object.freeze(first)] : null;
    if (second) multi.push(Object.freeze(second));
    a = Object.freeze(multi ? {type: 'card', ty, select: Object.freeze({multi: Object.freeze(multi)})} : {type: 'card', ty, noSelect: true});
    cache.set(key, a);
    return a;
  }
  function addHoldChoices(s, ty, out) {
    const deck = new Map(tables.contentCounts(s[DECK])), opts = [];
    for (let t = 0; t < types.length; t++) {
      const inDeck = deck.get(t) ?? 0, inDiscard = cnt(s, DISC, t);
      if (inDeck) opts.push({sel: {ty: t, from: 'deck'}, count: inDeck});
      if (inDiscard) opts.push({sel: {ty: t, from: 'discard'}, count: inDiscard});
    }
    if (growthRecord && growthDelta(s)) {
      const grown = growthRecord.ty;
      opts.sort((a, b) => Number(a.sel.ty === grown) - Number(b.sel.ty === grown));
    }
    out.push(holdAct(ty));
    for (let i = 0; i < opts.length; i++) {
      const {sel, count} = opts[i];
      out.push(holdAct(ty, sel));
      for (let j = count >= 2 ? i : i + 1; j < opts.length; j++) {
        out.push(holdAct(ty, sel, opts[j].sel));
      }
    }
  }
  function choices(s) {
    if (s[DONE]) return [];
    const out = [];
    if (s[USES] > 0) {
      for (let ty = 0; ty < types.length; ty++) {
        if (!cnt(s, HAND, ty)) continue;
        if (!cardProg[ty]) buildType(ty);
        const us = usable[ty]; let ok = true; for (let i = 0; i < us.length; i++) if (!us[i](s)) { ok = false; break; }
        if (!ok) continue;
        if (s[FP] < fpCost[ty]) continue;
        if (holdTwo[ty]) addHoldChoices(s, ty, out);
        else out.push(cardAct(ty));
      }
      const capped = drinkCap !== null && drinkBase - drinksLeft(s) >= drinkCap;
      let prev = -1;
      if (!capped) for (let i = 0; i < MAX_DRINKS; i++) {
        const d = drinkAt(s, i); if (d < 0 || d === prev) continue; prev = d;
        const hm = holdMatchT[d]; if (!hm) { out.push(drinkAct(d)); continue; }
        const opts = [];
        for (let ty = 0; ty < types.length; ty++) { if (hm.discard[ty] && cnt(s, DISC, ty)) opts.push({ty, from: 'discard'}); if (hm.hand[ty] && cnt(s, HAND, ty)) opts.push({ty, from: 'hand'}); }
        for (const [ty] of tables.contentCounts(s[DECK])) if (hm.deck[ty]) opts.push({ty, from: 'deck'});
        opts.sort((a, b) => a.ty - b.ty || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
        if (!opts.length) out.push(drinkSelAct(d, null)); else for (const o of opts) out.push(drinkSelAct(d, o));
      }
    }
    return out;
  }
  function transition(s0, a, opt) {
    if (opt?.rounding === 'tecnai') { roundTecnai = true; try { return transition(s0, a); } finally { roundTecnai = false; } }
    const s = new Array(W); for (let i = 0; i < W; i++) s[i] = s0[i];
    let prog;
    if (a.type === 'card') { if (!cardProg[a.ty]) buildType(a.ty); prog = cardProg[a.ty]; const bid = types[a.ty].card.baseId; cardCount.set(bid, (cardCount.get(bid) || 0) + 1); }
    else if (a.type === 'drink') {
      const ds = []; for (let i = 0; i < MAX_DRINKS; i++) { const d = drinkAt(s, i); if (d >= 0) ds.push(d); }
      ds.splice(ds.indexOf(a.d), 1);
      s[DRINKS] = ds.reduce((x, d, i) => x | ((d + 1) << (8 * i)), 0);
      prog = drinkProg[a.d]; drinkCount.set(drinkIds[a.d], (drinkCount.get(drinkIds[a.d]) || 0) + 1);
    } else throw Error('未対応の行動: ' + a.type);
    const raw = run(s, prog, a.select?.multi ?? (a.select ? [a.select] : null));
    const out = [];
    for (const [p, t] of raw) {
      if (zoneTotal(t, HAND) > cap) throw Error('手札上限を超えました');
      const o = out.find(x => { for (let i = 0; i < W; i++) if (i !== SCORE && x.s[i] !== t[i]) return false; return true; });
      if (o) { if (o.s[SCORE] !== t[SCORE]) unsupported('同じ局面で点が違う枝'); o.p = qadd(o.p, p); } else out.push({p, s: t});
    }
    for (const b of out) if (tables.cands(b.s[DECK]) > 1) stats.multiCand++;
    return {branches: out};
  }

  const descG = (ty, g) => {
    const t = types[ty];
    if (!g || !t.active) return t.key;
    const delta = growthRecord?.ty === ty ? g >>> GACT_BITS : 0;
    const tc = t.tc + delta;
    return t.ck + '|' + (t.gs + (g & GACT_MAX)) + '|' + (t.gt + delta) + (tc ? '|' + tc : '');
  };
  const zoneDesc = (s, z, g) => { const a = []; for (let ty = 0; ty < types.length; ty++) for (let k = cnt(s, z, ty); k > 0; k--) a.push(descG(ty, g)); return JSON.stringify(a.sort()); };
  const memo2 = () => { const m = new Map(); return (a, b, make) => { let mb = m.get(a); if (!mb) { mb = new Map(); m.set(a, mb); } let v = mb.get(b); if (v === undefined) { v = make(); mb.set(b, v); } return v; }; };
  const memo1 = () => { const m = new Map(); return (a, make) => { let v = m.get(a); if (v === undefined) { v = make(); m.set(a, v); } return v; }; };
  const byG = make => { const m = new Map(); return g => { let v = m.get(g); if (!v) { v = make(); m.set(g, v); } return v; }; };
  const zoneMemoG = byG(() => ({[HAND]: memo2(), [DISC]: memo2(), [REM]: memo2()})), heldMemo = memo1(), drMemo = memo1(), effMemo = memo1(), deckMemoG = byG(memo1);
  const zoneDescM = (s, z) => { const g = growthKeyOf(s); return zoneMemoG(g)[z](s[z], s[z + 1], () => zoneDesc(s, z, g)); };
  const heldDesc = s => {
    const g = growthKeyOf(s);
    return heldMemo(heldLow(s) + g * 65536, () => {
      const held = [];
      for (let i = 0; i < 2; i++) { const v = (s[HELD] >>> (8 * i)) & 255; if (v) held.push(descG(v - 1, g)); }
      return JSON.stringify(held);
    });
  };
  const deckDesc = s => { const g = growthKeyOf(s); return deckMemoG(g)(s[DECK], () => JSON.stringify(tables.canon(s[DECK], ty => descG(ty, g)))); };
  const drDesc = s => drMemo(s[DRINKS], () => { let dr = ''; for (let i = 0; i < MAX_DRINKS; i++) { const d = drinkAt(s, i); if (d >= 0) dr += String.fromCharCode(0x100 + drinkIds[d]); } return dr; });
  const effDesc = s => effMemo(s[RECS], () => JSON.stringify(recs.map((r, i) => [r.path, [(s[RECS] >>> (4 * i)) & 15], 0, null])));
  const cardEffMemo = memo1();
  const cardEffDesc = s => {
    if (!growthRecord) return '[]';
    const g = growthKeyOf(s);
    return cardEffMemo(g, () => JSON.stringify([[growthRecord.path, [(s[RECS] >>> growthShift) & 15], 0, descG(growthRecord.ty, g)]]));
  };
  let lastK = null, lastKSet = null;
  function canon(s, keyFields) {
    const K = keyFields === lastK ? lastKSet : (lastKSet = new Set(keyFields), lastK = keyFields, lastKSet);
    const f = (k, i) => K.has(k) ? s[i] : 0;
    const scal = [s[USES], s[ST], s[HEAT], s[EXTRA], s[FACTOR], s[BONUS], s[STRB], s[DONE], 1, 0, -1, K.has('prev') ? s[PREV] - 1 : 0, f('pT', PT), f('sT', STT), f('lT', LT), f('dirT', DIRT),
      f('cardsUsed', CUSED), f('turnUsed', TUSED), 0, 0, ...(K.has('fp') ? [s[FP], s[CFP], s[FPB]] : [])];
    if (K.has('nc')) unsupported('コストを0にする回数を数える局面');
    return [zoneDescM(s, HAND), zoneDescM(s, DISC), zoneDescM(s, REM), heldDesc(s), drDesc(s), deckDesc(s), effDesc(s), cardEffDesc(s), scal.join(',')].join('\x01');
  }
  const parts = (s, i) => i === 0 ? zoneDescM(s, HAND) : i === 1 ? zoneDescM(s, DISC) : i === 2 ? zoneDescM(s, REM)
    : i === 3 ? heldDesc(s) : i === 4 ? drDesc(s) : i === 5 ? deckDesc(s) : effDesc(s);
  function canonCmp(a, b, keyFields) {
    for (let i = 0; i < 7; i++) { const x = parts(a, i), y = parts(b, i); if (x !== y) return x < y ? -1 : 1; }
    const x = canon(a, keyFields), y = canon(b, keyFields); return x < y ? -1 : x > y ? 1 : 0;
  }
  const actName = (a, s) => {
    const g = s ? growthKeyOf(s) : 0;
    const base = a.type === 'card' ? 'card:' + descG(a.ty, g) : 'drink:' + drinkIds[a.d];
    if (a.noSelect) return base + ':none';
    if (a.select?.multi) return base + ':multi:' + JSON.stringify(a.select.multi.map(x => [descG(x.ty, g), x.from]));
    return a.select ? base + ':' + descG(a.select.ty, g) + ':' + a.select.from : base;
  };
  const score = s => s[SCORE];
  const selectOrGrowth = growsActive || growthRecord !== null || hasHoldTwo || holdMatchT.some(Boolean);
  const bitsOf = w => {
    if (w === HAND + 1 || w === DISC + 1 || w === REM + 1) return Math.max(0, Math.min(8, types.length - 8)) * 4;
    if (w === HAND || w === DISC || w === REM) return Math.min(8, types.length) * 4;
    if (w === HELD) return 31;
    if (w === DRINKS || w === DECK || w === RECS) return 32;
    if (w === ST || w === PREV) return 3;
    if (w === DONE) return 1;
    const L = LIM[w]; if (L === undefined) throw Error('詰めた形：範囲のない語 ' + w);
    return 32 - Math.clz32(L);
  };
  function packer(keyWords) {
    const key = keyWords.filter(w => w !== SCORE), rest = []; for (let w = 0; w < W; w++) if (w !== SCORE && !key.includes(w)) rest.push(w);
    const fields = []; let bit = 0;
    const place = ws => { for (const w of ws) { const b = bitsOf(w); if (b) fields.push([w, bit, b]); bit += b; } };
    place(key); const KW = Math.ceil(bit / 32); bit = KW * 32; place(rest); const PW = Math.ceil(bit / 32);
    const F = Int32Array.from(fields.flat());
    function pack(a, out, o) {
      for (let i = 0; i < PW; i++) out[o + i] = 0;
      for (let i = 0; i < F.length; i += 3) {
        const v = a[F[i]] >>> 0, at = F[i + 1], b = F[i + 2], wi = at >>> 5, sh = at & 31;
        if (b < 32 && v >>> b) throw Error('詰めた形：語 ' + F[i] + ' の値 ' + v + ' が ' + b + ' ビットを超えました');
        out[o + wi] |= v << sh;
        if (sh + b > 32) out[o + wi + 1] |= v >>> (32 - sh);
      }
    }
    function unpack(src, o, a) {
      for (let i = 0; i < W; i++) a[i] = 0;
      for (let i = 0; i < F.length; i += 3) {
        const at = F[i + 1], b = F[i + 2], wi = at >>> 5, sh = at & 31;
        let v = src[o + wi] >>> sh; if (sh + b > 32) v |= src[o + wi + 1] << (32 - sh);
        a[F[i]] = b === 32 ? v | 0 : v & ((1 << b) - 1);
      }
      return a;
    }
    return {KW, PW, pack, unpack};
  }
  const exportProg = prog => prog.map(op => op[0] === OP.IF_SKIP ? [op[0], cleanCond(op[1]), op[2]] : op);
  function exportSpec(keyFields, useWords) {
    return {
      requiredCapabilities: [
        ...(pItems.length ? [P_ITEMS_CAPABILITY] : []),
        ...(entertainer ? [ENTERTAINER_CAPABILITY] : []),
        ...(hasConditionalAnomaly ? [CONDITIONAL_ANOMALY_CAPABILITY] : []),
        ...(hasHoldTwo ? [HOLD_TWO_CAPABILITY] : []),
        ...(hasInlineCond ? [INLINE_COND_CAPABILITY] : []),
        ...(drinkIds.includes(13) ? ['herbal-drink'] : []),
      ],
      cap,
      trialNum,
      drinkCap,
      drinkBase,
      selectOrGrowth,
      types: types.map((t, ty) => ({
        key: String(t.key),
        ck: String(t.ck),
        gs: t.gs,
        gt: t.gt,
        tc: t.tc,
        active: t.active,
        fpStartGrowth: t.card.startGrowth?.fullPowerCharge ?? 0,
        fpCost: fpCost[ty],
        holdTwo: holdTwo[ty],
        usable: usableMeta[ty].map(cleanCond),
        prog: exportProg(cardProg[ty]),
      })),
      drinkIds,
      drinkProgs: drinkProg.map(exportProg),
      holdMatch: holdMatchT,
      recs: recs.map((r, i) => ({
        path: r.path,
        body: recBody[i],
        filter: recFilter[i],
        stanceMask: r.stanceMask,
        cardTypePhase: cardTypePhase[i] || undefined,
      })),
      entertainer: growthRecord ?? undefined,
      root: root.slice(),
      rootDeckTys: piles.deck.slice().sort((a, b) => a - b),
      keyFields: [...keyFields],
      useWords: [...useWords],
    };
  }
  return {root, choices, transition, canon, canonCmp, actName, score, types, recs, tables, stats, W, selectOrGrowth, gactOf: gact, growthKeyOf, packer, exportSpec};
}
