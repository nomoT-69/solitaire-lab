
import {cardVariant, sharedAbilityItem, LATE_CARD_USED_EFFECTS} from '../talos/data.mjs?v=1.26.0-beta.1';
import {CM} from '../talos/engine.mjs?v=1.26.0-beta.1';
import {checkSetupNumbers, STANCES, CFP_PROVISIONAL} from '../talos/tecnai.mjs?v=1.26.0-beta.1';

export const IR_SCHEMA_VERSION = 1;
export const CSV_FILES = ['skill_cards.csv', 'p_drinks.csv', 'p_items.csv', 'customizations.csv'];

const LATE_IDS = new Set(LATE_CARD_USED_EFFECTS.flatMap(x => x.ids));
const IN_TURN = new Set([
  'beforeCardUsed', 'cardUsed', 'activeCardUsed', 'mentalCardUsed',
  'afterCardUsed', 'afterActiveCardUsed', 'afterMentalCardUsed',
  'stanceChanged', 'stanceValueChanged', 'endOfTurn',
  'staminaDecreased', 'fullPowerChargeIncreased',
]);
const LOOP_PH = new Set([
  'beforeStartOfTurn', 'startOfTurn', 'afterStartOfTurn', 'turn', 'everyTurn',
]);
const LATER = new Set([
  'turn', 'startOfTurn', 'beforeStartOfTurn', 'afterStartOfTurn',
  'everyTurn', 'startOfStage', 'afterStartOfStage', 'prestage', 'turnSkipped',
]);
const IGNORED_FIELDS = new Set([
  'enthusiasmExtensionTurns', 'genki', 'fixedGenki', 'stamina', 'fixedStamina',
  'fullPowerCharge', 'halfCostTurns', 'doubleCostTurns', 'costReduction', 'costIncrease',
  'nullifyCostCards', 'nullifyCostActiveCards', 'cost', 'nullifyGenkiTurns', 'doubleBuffCostTurns',
]);
const IGNORED_GROWTH = new Set(['g.cost', 'g.typedCost', 'g.genki', 'g.fullPowerCharge', 'g.halfCostTurns']);
const IGNORED_CALLS = new Set(['setFullPowerChargeBuff', 'setFullPowerEffectBuff', 'decreaseFullPowerCharge']);
const CALLS = new Set([
  'setStance', 'drawCard', 'exchangeHand', 'addCardToDeck',
  'holdSelected', 'holdSelectedUpto', 'holdThisCard',
  'moveRandomToHand', 'removeRandom', 'useRandomCardFree', 'addRandomUpgradedSSRCardToHand',
  'setScoreBuff', 'setEnthusiasmBuff', 'setEnthusiasmBonus', 'setStrengthEffectBuff',
  ...IGNORED_CALLS,
]);
const ASSIGN = new Set(['score', 'cardUsesRemaining', 'enthusiasm', 'enthusiasmMultiplier', 'effectCounter', 'scoreTimes']);
const READ_FIELD = {
  prevStance: 'prev',
  preservationTimes: 'pT',
  strengthTimes: 'sT',
  leisureTimes: 'lT',
  stanceChangedTimes: 'pTsT',
  stanceChangedByDirectEffectTimes: 'dirT',
  cardsUsed: 'cardsUsed',
  turnCardsUsed: 'turnUsed',
};

const EXPR_ID_MAP = {
  stance: 'stance',
  prevStance: 'prevStance',
  isStrength: 'isStrength',
  isPreservation: 'isPreservation',
  isFullPower: 'isFullPower',
  preservationTimes: 'preservationTimes',
  strengthTimes: 'strengthTimes',
  leisureTimes: 'leisureTimes',
  fullPowerTimes: 'fullPowerTimes',
  stanceChangedTimes: 'stanceChangedTimes',
  stanceChangedByDirectEffectTimes: 'stanceChangedByDirectEffectTimes',
  isDirectEffect: 'isDirectEffect',
  parentPhase: 'parentPhase',
  processCost: 'processCost',
  processCard: 'processCard',
  effectCounter: 'effectCounter',
  cardsUsed: 'cardsUsed',
  turnCardsUsed: 'turnCardsUsed',
  turnsRemaining: 'turnsRemaining',
  cardUsesRemaining: 'cardUsesRemaining',
  enthusiasm: 'enthusiasm',
  score: 'score',
  fullPowerCharge: 'fullPowerCharge',
  cumulativeFullPowerCharge: 'cumulativeFullPowerCharge',
  usedCardBaseId: 'usedCardBaseId',
  usedCardId: 'usedCardId',
  none: 'litNone',
  strength: 'litStrength',
  strength2: 'litStrength2',
  preservation: 'litPreservation',
  preservation2: 'litPreservation2',
  leisure: 'litLeisure',
  fullPower: 'litFullPower',
};

const UN_OP_MAP = {'!': 'Not', '-': 'Neg'};
const BIN_OP_MAP = {
  '&': 'And', '|': 'Or', '==': 'Eq', '!=': 'Ne',
  '>=': 'Ge', '<=': 'Le', '>': 'Gt', '<': 'Lt',
  '+': 'Add', '-': 'Sub', '*': 'Mul', '/': 'Div', '%': 'Mod',
};
const ASSIGN_OP_MAP = {'=': 'set', '+=': 'addAssign', '-=': 'subAssign', '*=': 'mulAssign'};

const NONE = -1;
const stanceOf = name => {
  const i = STANCES.indexOf(name);
  if (i < 0) throw Error('未対応の指針: ' + name);
  return i;
};

const directStaminaCost = card =>
  (card.cost || []).some(x => x.kind === 'action' && x.op === '-=' && x.lhs === 'stamina' && x.rhs?.t === 'num' && x.rhs.v > 0);
const positiveCost = card =>
  (card.cost || []).some(x => x.kind === 'action' && (x.lhs === 'stamina' || x.lhs === 'cost'));
const staminaCostsOf = card =>
  (card.cost || [])
    .filter(x => x.kind === 'action' && x.op === '-=' && x.lhs === 'stamina' && x.rhs?.t === 'num' && x.rhs.v > 0)
    .map(x => x.rhs.v);
const fpCostOf = card => {
  let v = 0;
  for (const x of card.cost || []) {
    if (x.kind === 'action' && x.lhs === 'fullPowerCharge') {
      if (x.op !== '-=' || x.rhs?.t !== 'num') throw Error('全力値のコストの書き方が未対応（' + card.name + '）');
      v += Math.max(0, x.rhs.v - (card.startGrowth?.typedCost ?? 0));
    }
  }
  return v;
};
const hasFpCost = card => (card.cost || []).some(x => x.kind === 'action' && x.lhs === 'fullPowerCharge');
const hasFpAction = card => /"lhs":"fullPowerCharge"/.test(JSON.stringify(card.actions || []));
const readsFP = e => /"t":"id","name":"(fullPowerCharge|cumulativeFullPowerCharge)"/.test(JSON.stringify(e));
const stripPrivateJson = o => JSON.stringify(o, (k, v) => (k.startsWith('_') ? undefined : v));
const sharedLimitIfs = x =>
  x.kind === 'effect' && x.mods?.limit != null && (x.body || []).filter(b => b.kind === 'effect' && !b.phase && b.cond).length >= 2;

function validateItems(items, where) {
  for (const x of items || []) {
    if (x.kind === 'action') {
      if (x.op === 'call') {
        if (!CALLS.has(x.name)) throw Error('未対応の効果 ' + x.name + '（' + where + '）');
      } else if (
        !(ASSIGN.has(x.lhs) || IGNORED_FIELDS.has(x.lhs) || IGNORED_GROWTH.has(x.lhs) || x.lhs === 'g.score' || x.lhs === 'g.scoreTimes')
      ) {
        throw Error('未対応の代入 ' + x.lhs + '（' + where + '）');
      }
    } else if (x.kind === 'effect') {
      if (x.phase && !IN_TURN.has(x.phase) && !LATER.has(x.phase)) {
        throw Error('未対応の発動のきっかけ ' + x.phase + '（' + where + '）');
      }
      if (sharedLimitIfs(x)) {
        throw Error('回数の上限（limit）を複数の条件（if:）で共有する書き方には対応していません（' + where + '）');
      }
      if (!(x.phase && LATER.has(x.phase))) validateItems(x.body || [], where);
    }
  }
}

function needsSnap(items) {
  for (const x of items || []) {
    if (x.kind === 'action') {
      if (x.op === 'call') {
        if ((x.args || []).some(a => a.t !== 'num' && a.t !== 'id')) return true;
      } else if (x.rhs.t !== 'num' && !(IGNORED_FIELDS.has(x.lhs) || IGNORED_GROWTH.has(x.lhs))) {
        return true;
      }
    } else if (x.kind === 'effect' && !x.phase) {
      if (x.cond) return true;
      if (!x.target && needsSnap(x.body)) return true;
    }
  }
  return false;
}

function findSelectRaw(items, name) {
  const isSel = x => x.kind === 'action' && x.op === 'call' && /Selected/.test(x.name);
  const i = (items || []).findIndex(isSel);
  if (i >= 0) {
    if (i > 0) throw Error('選択の行動が最初にない札は未対応: ' + name);
    if (items[i].name !== 'holdSelected' && items[i].name !== 'holdSelectedUpto') {
      throw Error('未対応の選択: ' + items[i].name);
    }
    return items[i];
  }
  for (const x of items || []) {
    if (x.kind !== 'effect' || x.phase || x.target || !x.cond) continue;
    const j = (x.body || []).findIndex(isSel);
    if (j < 0) continue;
    if (j > 0) throw Error('選択の行動が最初にない札は未対応: ' + name);
    if (x.body[j].name !== 'holdSelected') throw Error('未対応の選択: ' + x.body[j].name);
    return {target: x.body[j].target, name: x.body[j].name, cond: x.cond};
  }
  return null;
}

function convertTarget(e) {
  switch (e.t) {
    case 'bin':
      if (e.op === '&') return {t: 'and', a: convertTarget(e.a), b: convertTarget(e.b)};
      if (e.op === '|') return {t: 'or', a: convertTarget(e.a), b: convertTarget(e.b)};
      break;
    case 'un':
      if (e.op === '!') return {t: 'not', a: convertTarget(e.a)};
      break;
    case 'num':
      return {t: 'baseId', id: e.v};
    case 'id':
      switch (e.name) {
        case 'all': return {t: 'all'};
        case 'hand': case 'deck': case 'held': case 'removed':
          return {t: 'zone', zone: e.name};
        case 'discarded': return {t: 'zone', zone: 'discard'};
        case 'active': case 'mental': case 'trouble':
          return {t: 'cardType', card_type: e.name};
        case 'pIdol': return {t: 'pIdol'};
        case 'T': case 'N': case 'R': case 'SR': case 'SSR': case 'L':
          return {t: 'rarity', rarity: e.name};
        case 'this': return {t: 'this'};
      }
      if (/^\d+$/.test(e.name)) return {t: 'baseId', id: Number(e.name)};
      break;
    case 'call': {
      const v = e.args[0]?.t === 'num' ? e.args[0].v : Number(e.args[0]?.name);
      if (e.name === 'baseId') return {t: 'baseId', id: v};
      if (e.name === 'id') return {t: 'cardId', id: v};
      if (e.name === 'effect') return {t: 'hasEffect', name: e.args[0].name};
      if (e.name === 'ability') return {t: 'hasAbility', name: e.args[0].name};
      break;
    }
  }
  throw Error('未対応の対象: ' + JSON.stringify(e));
}

function convertExpr(e) {
  switch (e.t) {
    case 'num':
      return {t: 'num', v: e.v};
    case 'id': {
      const id = EXPR_ID_MAP[e.name];
      if (!id) throw Error('未対応の変数: ' + e.name);
      return {t: 'id', id};
    }
    case 'un': {
      const op = UN_OP_MAP[e.op];
      if (!op) throw Error('未対応の単項演算子: ' + e.op);
      return {t: 'un', op, a: convertExpr(e.a)};
    }
    case 'bin': {
      const op = BIN_OP_MAP[e.op];
      if (!op) throw Error('未対応の二項演算子: ' + e.op);
      return {t: 'bin', op, a: convertExpr(e.a), b: convertExpr(e.b)};
    }
    case 'call':
      if (e.name === 'cardHasEffect') {
        const name = e.args[0].t === 'id' ? e.args[0].name : String(e.args[0].v);
        return {t: 'cardHasEffect', name};
      }
      if (e.name === 'countCards') {
        return {t: 'countCards', target: convertTarget(e.target)};
      }
      if (e.name === 'effectCounter') {
        return {t: 'effectCounterCall'};
      }
      throw Error('未対応の関数: ' + e.name);
  }
  throw Error('未対応の式: ' + JSON.stringify(e));
}

function convertCallArg(callName, a) {
  if (callName === 'setStance' && a.t === 'id') {
    return {t: 'str', s: a.name};
  }
  if (callName === 'addCardToDeck' && a.t === 'id') {
    return {t: 'num', v: Number(a.name)};
  }
  return convertExpr(a);
}

function convertEffectNode(raw, path, {natsuNodes, slotState = null, carriedGate = false, loopMode = false} = {}) {
  const phase = raw.phase ?? null;
  if (phase && !IN_TURN.has(phase) && !(loopMode && LOOP_PH.has(phase))) {
    return {
      node: {
        phase,
        cond: null,
        filter: null,
        target: null,
        limit: null,
        slot: null,
        body: [],
        natsu: false,
        carried_gate: false,
        path,
        delay: raw.mods?.delay ?? null,
        ttl: raw.mods?.ttl ?? null,
      },
      slots: [],
    };
  }
  const ownState = phase ? {slots: []} : (slotState ?? {slots: []});
  const limit = raw.mods?.limit ?? null;
  let slot = null;
  if (limit != null) {
    slot = ownState.slots.length;
    ownState.slots.push(limit);
  }
  const body = convertStmts(raw.body || [], path, {natsuNodes, slotState: ownState, loopMode});
  return {
    node: {
      phase,
      cond: raw.cond ? convertExpr(raw.cond) : null,
      filter: raw.filter ? convertTarget(raw.filter) : null,
      target: raw.target ? convertTarget(raw.target) : null,
      limit,
      slot,
      body,
      natsu: natsuNodes.has(raw),
      carried_gate: carriedGate,
      path,
      delay: raw.mods?.delay ?? null,
      ttl: raw.mods?.ttl ?? null,
    },
    slots: ownState.slots,
  };
}

function convertStmts(items, prefix, {natsuNodes, slotState = null, loopMode = false} = {}) {
  const out = [];
  (items || []).forEach((x, idx) => {
    const p = `${prefix}.${idx}`;
    if (x.kind === 'action') {
      if (x.op === 'call') {
        if (!CALLS.has(x.name)) throw Error('未対応の効果: ' + x.name);
        out.push({
          kind: 'call',
          name: x.name,
          args: (x.args || []).map(a => convertCallArg(x.name, a)),
          target: x.target ? convertTarget(x.target) : null,
        });
      } else {
        const op = ASSIGN_OP_MAP[x.op];
        if (!op) throw Error('未対応の代入演算子: ' + x.lhs + x.op);
        out.push({
          kind: 'assign',
          lhs: x.lhs,
          op,
          rhs: convertExpr(x.rhs),
          reads_fp: readsFP(x.rhs),
        });
      }
    } else if (x.kind === 'effect') {
      const {node} = convertEffectNode(x, p, {natsuNodes, slotState, loopMode});
      out.push({kind: 'effect', node});
    }
  });
  return out;
}

function convertSelectSpec(items, name) {
  const sel = findSelectRaw(items, name);
  if (!sel) return null;
  return {
    name: sel.name,
    target: convertTarget(sel.target),
    max_count: sel.name === 'holdSelectedUpto' ? (sel.args?.[0]?.v ?? 1) : 1,
    cond: sel.cond ? convertExpr(sel.cond) : null,
  };
}

function ephaseOf(raw) {
  const f = raw.filter;
  if (f && f.t === 'id' && (f.name === 'active' || f.name === 'mental') && (raw.phase === 'cardUsed' || raw.phase === 'afterCardUsed')) {
    return raw.phase === 'cardUsed'
      ? f.name + 'CardUsed'
      : 'after' + (f.name === 'active' ? 'Active' : 'Mental') + 'CardUsed';
  }
  return raw.phase;
}

function hasSelfGrowRaw(raw) {
  for (const x of raw.body || []) {
    if (x.kind !== 'effect' || x.phase) continue;
    if (x.target?.t === 'id' && x.target.name === 'this') return true;
    if (hasSelfGrowRaw(x)) return true;
  }
  return false;
}

function selfGrowth(e) {
  const d = {score: 0, scoreTimes: 0, typedCost: 0};
  let lim = e.mods?.limit ?? null;
  (function walk(n) {
    for (const x of n.body || []) {
      if (x.kind !== 'effect' || x.phase) continue;
      if (x.mods?.limit != null && lim === null) lim = x.mods.limit;
      if (x.target?.t === 'id' && x.target.name === 'this') {
        for (const y of x.body) {
          if (y.kind === 'action' && y.op === '+=') {
            if (y.lhs === 'g.score') d.score += y.rhs.v;
            else if (y.lhs === 'g.scoreTimes') d.scoreTimes += y.rhs.v;
            else if (y.lhs === 'g.typedCost') d.typedCost += y.rhs.v;
          }
        }
      } else {
        walk(x);
      }
    }
  })(e);
  return {d, lim};
}

function inTurnEffects(card, loopMode = false) {
  return (card.effects || []).filter(e => e.kind === 'effect' && e.phase && (IN_TURN.has(e.phase) || (loopMode && LOOP_PH.has(e.phase))));
}

function buildPathMap(data) {
  const pathOf = new Map();
  const walk = (items, pre) => {
    (items || []).forEach((x, i) => {
      if (x.kind === 'effect' || x.kind === 'level') {
        const p = `${pre}.${i}`;
        if (x.kind === 'effect' && !pathOf.has(x)) pathOf.set(x, p);
        walk(x.body || [], p);
      }
    });
  };
  for (const c of data.cards.values()) {
    const k = String(c.key ?? c.id);
    walk(c.actions, `c:${k}:a`);
    walk(c.effects, `c:${k}:e`);
  }
  for (const d of data.drinks.values()) walk(d.actions, `d:${d.id}`);
  for (const it of data.items.values()) walk(it.effects, `i:${it.id}`);
  return pathOf;
}



export function exportSetupIr(data, setup, opts = {}) {
  checkSetupNumbers(setup);
  const loopMode = Boolean(opts.loopMode || setup.loop);
  if (setup.loop && !opts.loopMode) {
    throw Error('exportSetupIr: setup.loop is Phase 3 (not yet supported in Phase 0/1 SetupIr)');
  }
  const activePhase = ph => IN_TURN.has(ph) || (loopMode && LOOP_PH.has(ph));
  const laterPhase = ph => LATER.has(ph) && !(loopMode && LOOP_PH.has(ph));

  const cfg = {
    cap: setup.cap ?? 5,
    trial: setup.trial ?? 1,
    turns_remaining: setup.turnsRemaining ?? 1,
    drink_cap: Number.isInteger(setup.drinkCap) ? setup.drinkCap : null,
    drink_base: (setup.drinks || []).length,
    limit_on_cond: opts.limitOnCond !== false,
    nullify_cost_cards_carried_first: !!setup.nullifyCostCardsCarriedFirst,
  };

  let poolCache = null;
  function aojiruPool() {
    if (poolCache) return poolCache;
    poolCache = setup.aojiruPool
      ? setup.aojiruPool.slice()
      : [...data.cards.values()]
          .filter(c => typeof c.key !== 'string' && c.upgraded && c.rarity === 'SSR' && c.sourceType === 'produce' && (c.plan === 'anomaly' || c.plan === 'free'))
          .map(c => c.id);
    if (!poolCache.length) throw Error('青汁の候補がありません');
    return poolCache;
  }

  const cardList = [];
  const cardIdxByKey = new Map();
  const cardByIdMap = new Map();

  function ensureCard(cardKeyOrId) {
    const card = data.cards.get(cardKeyOrId);
    if (!card) throw Error('未登録の札: ' + cardKeyOrId);
    const ck = String(card.key ?? card.id);
    let idx = cardIdxByKey.get(ck);
    if (idx === undefined) {
      idx = cardList.length;
      cardList.push(card);
      cardIdxByKey.set(ck, idx);
      if (typeof card.key !== 'string') {
        cardByIdMap.set(card.id, idx);
      }
    }
    return idx;
  }

  const types = [];
  const typeIdx = new Map();
  function typeOf(cardId, g = {}) {
    const card = data.cards.get(cardId);
    if (!card) throw Error('未登録の札: ' + cardId);
    const gs = g.score || 0;
    const gt = g.scoreTimes || 0;
    const tc = directStaminaCost(card) ? (g.typedCost || 0) : 0;
    const k = `${cardId}|${gs}|${gt}${tc ? '|' + tc : ''}`;
    let i = typeIdx.get(k);
    if (i === undefined) {
      validateItems(card.actions, card.name);
      validateItems(card.effects, card.name);
      const card_idx = ensureCard(cardId);
      i = types.length;
      types.push({card, card_idx, g: {score: gs, score_times: gt, typed_cost: tc}});
      typeIdx.set(k, i);
    }
    return i;
  }

  const specOf = x => (typeof x === 'number' ? {id: x} : x);
  function resolveCard(x) {
    x = specOf(x);
    if (!data.cards.get(x.id)) throw Error('未登録の札: ' + x.id);
    const ck = cardVariant(data, x.id, {c11n: x.c11n || null, abilities: x.hif ? ['HIF'] : (x.abilities || [])});
    const card = data.cards.get(ck);
    const g = {
      score: (x.g?.score || 0) + (card.startGrowth?.score || 0),
      scoreTimes: (x.g?.scoreTimes || 0) + (card.startGrowth?.scoreTimes || 0),
      typedCost: x.g?.typedCost || 0,
    };
    if (x.grown === 'full') {
      let any = false;
      for (const e of inTurnEffects(card, loopMode)) {
        const {d, lim} = selfGrowth(e);
        if (!d.score && !d.scoreTimes) continue;
        if (lim === null) throw Error('回数の上限がない自己成長は grown:full にできません: ' + card.name);
        any = true;
        g.score += d.score * lim;
        g.scoreTimes += d.scoreTimes * lim;
        g.typedCost += d.typedCost * lim;
      }
      if (!any) throw Error('自己成長の効果がない札です（grown:full）: ' + card.name);
    }
    return {ty: typeOf(ck, g), full: x.grown === 'full', limits: x.limits || null};
  }

  const piles = {};
  for (const k of ['hand', 'deck', 'discard', 'removed', 'held']) {
    piles[k] = (setup[k] || []).map(resolveCard);
  }
  const tys = k => piles[k].map(x => x.ty);

  const sharedItems = [];
  {
    const seen = new Set();
    for (const k of ['hand', 'deck', 'discard', 'removed', 'held']) {
      for (const x of piles[k]) {
        const c = types[x.ty].card;
        for (const a of c.abilities || []) {
          const iid = sharedAbilityItem(data, a, c.baseId);
          if (iid === null || seen.has(iid)) continue;
          seen.add(iid);
          sharedItems.push({iid, ability: a, baseId: c.baseId});
        }
      }
    }
  }

  const natsuNodes = new Set();
  for (const c of data.cards.values()) {
    if (!LATE_IDS.has(c.variantOf ?? c.id)) continue;
    (function w(items) {
      for (const x of items || []) {
        if (x.kind === 'effect') {
          if (x.phase === 'cardUsed') natsuNodes.add(x);
          w(x.body);
        }
      }
    })(c.actions);
  }

  const pathOf = buildPathMap(data);

  const defs = [];
  const defIdx = new Map();
  function defOf(rawNode, {carriedGate = false} = {}) {
    const keyObj = carriedGate ? `${pathOf.get(rawNode)}#carried` : rawNode;
    let i = defIdx.get(keyObj);
    if (i !== undefined) return i;
    validateItems([rawNode], '効果');
    const basePath = pathOf.get(rawNode) ?? `anon:${defs.length}`;
    const fullPath = carriedGate ? `${basePath}#carried` : basePath;
    const {node, slots} = convertEffectNode(rawNode, fullPath, {natsuNodes, carriedGate, loopMode});
    i = defs.length;
    defs.push({
      raw: rawNode,
      ir: {
        node,
        slots,
        phase: rawNode.phase,
        ephase: ephaseOf(rawNode),
        early: false,
        natsu: natsuNodes.has(rawNode),
        resv: false,
        self_grow: hasSelfGrowRaw(rawNode),
        label: null,
      },
    });
    defIdx.set(keyObj, i);
    return i;
  }

  const makeRec = (d, src = -1) => ({d, l: defs[d].ir.slots.slice(), c: 0, src});
  function applyLimits(R, limits, full, where) {
    if (full) {
      R.l = R.l.map(() => 0);
      return;
    }
    if (!limits) return;
    if (limits.length !== R.l.length) throw Error('残り回数の数が違います（' + where + '）：' + R.l.length + '個');
    R.l = limits.slice();
  }
  const deadRec = r => {
    const n = defs[r.d].ir.node;
    return n.slot !== null && r.l[n.slot] < 1 && n.phase !== 'endOfTurn';
  };

  const drinkIds = (setup.drinks || []).slice().sort((a, b) => a - b);
  for (const d of drinkIds) {
    const dr = data.drinks.get(d);
    if (!dr) throw Error('未登録のドリンク: ' + d);
    validateItems(dr.actions, dr.name);
  }

  const effs = [];
  const cardEffs = [];

  for (const x0 of setup.pItems || []) {
    const x = specOf(x0);
    const it = data.items.get(x.id);
    if (!it) throw Error('未登録の P アイテム: ' + x.id);
    let li = 0;
    for (const e of it.effects) {
      if (e.kind !== 'effect' || !e.phase) throw Error('P アイテムの形が未対応: ' + it.name);
      if (activePhase(e.phase)) {
        const d = defOf(e);
        defs[d].ir.early = true;
        defs[d].ir.label ??= it.name;
        const R = makeRec(d);
        R.c = x.counter ?? 0;
        const n = R.l.length;
        applyLimits(R, x.limits ? x.limits.slice(li, li + n) : null, false, it.name);
        li += n;
        effs.push(R);
      }
    }
    if (x.limits && li !== x.limits.length) throw Error('残り回数の数が違います（' + it.name + '）：' + li + '個');
  }

  for (const {iid, ability, baseId} of sharedItems) {
    const it = data.items.get(iid);
    const used = setup.abilityUses?.[ability]?.[baseId] ?? 0;
    for (const e of it.effects) {
      if (!activePhase(e.phase)) continue;
      const d = defOf(e);
      defs[d].ir.early = true;
      defs[d].ir.label ??= it.name;
      const R = makeRec(d);
      R.l = R.l.map(v => Math.max(0, v - used));
      effs.push(R);
    }
  }

  for (const r of setup.registered || []) {
    const card = data.cards.get(r.card);
    if (!card) throw Error('未登録の札: ' + r.card);
    const nodes = [];
    (function f(items) {
      for (const x of items) {
        if (x.kind === 'effect') {
          if (x.phase) nodes.push(x);
          else f(x.body);
        }
      }
    })(card.actions);
    const n0 = nodes[r.index ?? 0];
    if (!n0) throw Error('登録する効果がありません: ' + card.name);
    const carriedGate = !!(setup.nullifyCostCardsCarriedFirst && stripPrivateJson(n0).includes('nullifyCostCards'));
    const d = defOf(n0, {carriedGate});
    defs[d].ir.label ??= card.name;
    const R = makeRec(d);
    R.c = r.counter ?? 0;
    applyLimits(R, r.limits, false, card.name);
    effs.push(R);
  }

  for (const k of ['hand', 'deck', 'discard', 'removed', 'held']) {
    for (const x of piles[k]) {
      const card = types[x.ty].card;
      const es = inTurnEffects(card, loopMode);
      let li = 0;
      for (const e of es) {
        const d = defOf(e);
        const R = makeRec(d, x.ty);
        const n = R.l.length;
        applyLimits(R, x.limits ? x.limits.slice(li, li + n) : null, x.full, card.name);
        li += n;
        if (!deadRec(R)) cardEffs.push(R);
      }
      if (x.limits && li !== x.limits.length) throw Error('残り回数の数が違います（' + card.name + '）：' + li + '個');
    }
  }

  const reads = new Set();
  const scannedCards = new Set();
  let usesAojiru = false;

  function scanExpr(e) {
    if (!e) return;
    if (e.t === 'id') {
      if (READ_FIELD[e.name]) reads.add(READ_FIELD[e.name]);
    } else if (e.t === 'call') {
      for (const a of e.args || []) scanExpr(a);
      if (e.target) scanExpr(e.target);
    } else if (e.t === 'un') {
      scanExpr(e.a);
    } else if (e.t === 'bin') {
      scanExpr(e.a);
      scanExpr(e.b);
    }
  }

  function scanReads(items) {
    for (const x of items || []) {
      if (x.kind === 'action') {
        if (x.rhs) scanExpr(x.rhs);
        for (const a of x.args || []) scanExpr(a);
        if (x.target) scanExpr(x.target);
      } else if (x.kind === 'effect') {
        if (x.phase && laterPhase(x.phase)) continue;
        if (x.phase === 'staminaDecreased') reads.add('nc');
        if (x.cond) scanExpr(x.cond);
        if (x.filter) scanExpr(x.filter);
        if (x.target) scanExpr(x.target);
        scanReads(x.body);
      } else if (x.kind === 'cond') {
        scanExpr(x.cond);
      }
    }
  }

  function scanCard(card) {
    if (scannedCards.has(card)) return;
    scannedCards.add(card);
    ensureCard(card.key ?? card.id);
    for (const e of card.usable || []) scanExpr(e);
    scanReads(card.actions);
    scanReads(card.effects);
    (function f(items) {
      for (const x of items || []) {
        if (x.kind === 'action' && x.op === 'call' && x.name === 'addCardToDeck') {
          const id = x.args[0]?.t === 'num' ? x.args[0].v : Number(x.args[0]?.name);
          const c = data.cards.get(id);
          if (c) scanCard(c);
        } else if (x.kind === 'effect') {
          f(x.body);
        }
      }
    })(card.actions);
    (function f(items) {
      for (const x of items || []) {
        if (x.kind === 'action' && x.op === 'call' && x.name === 'addRandomUpgradedSSRCardToHand') {
          usesAojiru = true;
          for (const id of aojiruPool()) scanCard(data.cards.get(id));
        } else if (x.kind === 'effect') {
          f(x.body);
        }
      }
    })(card.actions);
  }

  for (const t of types) scanCard(t.card);
  for (const d of drinkIds) {
    const dr = data.drinks.get(d);
    scanReads(dr.actions);
    (function f(items) {
      for (const x of items || []) {
        if (x.kind === 'action' && x.op === 'call') {
          if (x.name === 'addCardToDeck') {
            const id = x.args[0]?.t === 'num' ? x.args[0].v : Number(x.args[0]?.name);
            const c = data.cards.get(id);
            if (c) scanCard(c);
          }
          if (x.name === 'addRandomUpgradedSSRCardToHand') {
            usesAojiru = true;
            for (const id of aojiruPool()) scanCard(data.cards.get(id));
          }
        } else if (x.kind === 'effect') {
          f(x.body);
        }
      }
    })(dr.actions);
  }
  for (const r of [...effs, ...cardEffs]) {
    const rawNode = defs[r.d].raw;
    scanReads([rawNode]);
    (function f(items) {
      for (const x of items || []) {
        if (x.kind === 'action' && x.op === 'call') {
          if (x.name === 'addCardToDeck') {
            const id = x.args[0]?.t === 'num' ? x.args[0].v : Number(x.args[0]?.name);
            const c = data.cards.get(id);
            if (c) scanCard(c);
          }
          if (x.name === 'addRandomUpgradedSSRCardToHand') {
            usesAojiru = true;
            for (const id of aojiruPool()) scanCard(data.cards.get(id));
          }
        } else if (x.kind === 'effect' && !(x.phase && laterPhase(x.phase))) {
          f(x.body);
        }
      }
    })(rawNode.body || []);
  }

  if (opts.keepAllFields) {
    for (const f of Object.values(READ_FIELD)) reads.add(f);
  }

  {
    const RE = /"t":"id","name":"(fullPowerCharge|cumulativeFullPowerCharge)"|"name":"decreaseFullPowerCharge"|"phase":"fullPowerChargeIncreased"/;
    const costFP = c => (c.cost || []).some(x => x.kind === 'action' && x.lhs === 'fullPowerCharge');
    let fp = false;
    for (const c of scannedCards) {
      if (costFP(c) || RE.test(stripPrivateJson([c.usable, c.actions, c.effects]))) {
        fp = true;
        break;
      }
    }
    if (!fp) {
      for (const d of drinkIds) {
        if (RE.test(stripPrivateJson(data.drinks.get(d).actions))) {
          fp = true;
          break;
        }
      }
    }
    if (!fp) {
      for (const r of [...effs, ...cardEffs]) {
        if (RE.test(stripPrivateJson(defs[r.d].raw))) {
          fp = true;
          break;
        }
      }
    }
    if (fp || opts.keepAllFields || loopMode) reads.add('fp');
  }

  const keepFlag = f => (f === 'pT' || f === 'sT' ? reads.has(f) || reads.has('pTsT') : reads.has(f));
  const keep = {
    prev: keepFlag('prev'),
    p_t: keepFlag('pT'),
    s_t: keepFlag('sT'),
    l_t: keepFlag('lT'),
    dir_t: keepFlag('dirT'),
    cards_used: keepFlag('cardsUsed'),
    turn_used: keepFlag('turnUsed'),
    nc: keepFlag('nc'),
    fp: keepFlag('fp'),
  };

  const cardsIr = cardList.map(card => {
    const ck = String(card.key ?? card.id);
    const sg = card.startGrowth || {};
    return {
      id: card.id,
      key: ck,
      base_id: card.baseId,
      variant_of: card.variantOf ?? null,
      name: card.name,
      card_type: card.type,
      source_type: card.sourceType ?? '',
      rarity: card.rarity ?? '',
      once: !!card.once,
      effect_names: [...(card.effectNames || [])],
      abilities: card.abilities ? [...card.abilities] : [],
      direct_stamina_cost: directStaminaCost(card),
      positive_cost: positiveCost(card),
      stamina_costs: staminaCostsOf(card),
      fp_cost: fpCostOf(card),
      has_fp_cost: hasFpCost(card),
      has_fp_action: hasFpAction(card),
      start_growth: {
        score: sg.score || 0,
        score_times: sg.scoreTimes || 0,
        typed_cost: sg.typedCost || 0,
        full_power_charge: sg.fullPowerCharge || 0,
      },
      usable: (card.usable || []).map(convertExpr),
      actions: convertStmts(card.actions || [], `c:${ck}:a`, {natsuNodes, loopMode}),
      effects: convertStmts(card.effects || [], `c:${ck}:e`, {natsuNodes, loopMode}),
      needs_snap: needsSnap(card.actions || []),
      select_spec: convertSelectSpec(card.actions || [], card.name),
    };
  });

  const uniqueDrinkIds = [...new Set(drinkIds)];
  const drinksIr = uniqueDrinkIds.map(id => {
    const dr = data.drinks.get(id);
    return {
      id: dr.id,
      name: dr.name,
      actions: convertStmts(dr.actions || [], `d:${dr.id}`, {natsuNodes, loopMode}),
      needs_snap: needsSnap(dr.actions || []),
      select_spec: convertSelectSpec(dr.actions || [], dr.name),
    };
  });

  const aojiru_pool = usesAojiru ? aojiruPool().map(id => ensureCard(id)) : [];
  const card_by_id = [...cardByIdMap.entries()].sort((a, b) => a[0] - b[0]);

  const initial_types = types.map(t => ({
    card_idx: t.card_idx,
    g: t.g,
  }));

  const initial_defs = defs.map(d => d.ir);

  const root = {
    hand: tys('hand'),
    deck: tys('deck'),
    discard: tys('discard'),
    removed: tys('removed'),
    held: tys('held'),
    drinks: drinkIds,
    effs,
    ce: cardEffs,
    uses: setup.cardUses ?? 1,
    st: stanceOf(setup.stance || 'preservation'),
    prev: setup.prevStance && setup.prevStance !== 'none' ? stanceOf(setup.prevStance) : NONE,
    heat: setup.enthusiasm ?? 0,
    extra: setup.enthusiasmBonus ?? 0,
    factor: Math.round((setup.enthusiasmBuff ?? 1) * 100),
    bonus: Math.round((setup.scoreBuff ?? 0) * 100),
    str_b: Math.round((setup.strengthEffectBuff ?? 0) * 100),
    p_t: setup.preservationTimes ?? 0,
    s_t: setup.strengthTimes ?? 0,
    l_t: setup.leisureTimes ?? 0,
    dir_t: setup.stanceChangedByDirectEffectTimes ?? 0,
    cards_used: setup.cardsUsed ?? 0,
    turn_used: setup.turnCardsUsed ?? 0,
    fp: keep.fp ? (setup.fullPowerCharge ?? 0) : 0,
    cfp: keep.fp ? (setup.cumulativeFullPowerCharge ?? CFP_PROVISIONAL) : 0,
    fpb: keep.fp ? Math.round((setup.fullPowerChargeBuff ?? 0) * 100) : 0,
    nc: setup.nullifyCostCardsCarriedFirst && keep.nc ? 0 : (setup.nullifyCostCards ?? 0),
    nco: setup.nullifyCostCardsCarriedFirst && keep.nc ? (setup.nullifyCostCards ?? 0) : 0,
    cm: keep.nc
      ? CM.make(
          (setup.halfCostTurns ?? 0) > 0,
          (setup.doubleCostTurns ?? 0) > 0,
          setup.costReduction ?? 0,
          setup.costIncrease ?? 0,
        )
      : 0,
  };

  return {
    cfg,
    keep,
    cards: cardsIr,
    drinks: drinksIr,
    aojiru_pool,
    card_by_id,
    initial_types,
    initial_defs,
    root,
  };
}

