import {D, startGrowthOf, itemInputs, hifSharedLimit, lifeOn, LIFE_TIMES} from './data.js?v=1.26.0-beta.2';
const settingsOf = () => S.calcSettings;
import {S, uid, newPhase, STANCES} from './store.js?v=1.26.0-beta.2';

export function variantKey(en) {
  const cs = Object.entries(en.c11n || {}).map(([k, v]) => [Number(k), Number(v)]).filter(([, v]) => v > 0).sort((a, b) => a[0] - b[0]);
  const ab = en.hif ? ['HIF'] : [];
  return String(en.id) + (cs.length ? '#c' + cs.map(([k, v]) => k + ':' + v).join(',') : '') + (ab.length ? '#a' + ab.join(',') : '');
}

export function playPath(tree, steps) {
  const path = []; let id = tree.root, pending = null;
  for (const s of steps) {
    const n = tree.nodes[id];
    if (s.type === 'act') { if (n.edges.length === 1) { path.push({choice: n.choice, ck: n.ck, edge: 0}); id = n.edges[0].next; } else pending = n; }
    else { path.push({choice: pending.choice, ck: pending.ck, edge: s.i}); id = pending.edges[s.i].next; pending = null; }
  }
  return path;
}

export function buildNextPhase(deck, prev, st, {mid = false} = {}) {
  const P = newPhase(deck.id);
  const notes = [], warns = [];
  const entries = [...deck.cards, ...prev.extra];
  const free = new Set(entries.map(e => e.uid));
  const byKey = new Map(); for (const e of entries) { const k = variantKey(e); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(e); }
  const place = (c, zone) => {
    const en = (byKey.get(c.key) || []).find(e => free.has(e.uid));
    let e = en;
    if (!e) { e = {uid: uid(), id: c.id, c11n: {}, hif: false}; P.extra.push(e); if (D.cardById.get(c.id)) notes.push(`ターンの中で入った札：${D.cardById.get(c.id).name}（追加の札にしました）`); }
    free.delete(e.uid);
    if (zone !== 'deck') P.zones[e.uid] = zone;
    if (zone === 'held') P.held.push(e.uid);
    growthOf(e, c, st, P);
    return e;
  };
  for (const c of st.hand) place(c, mid ? 'hand' : 'discard');
  for (const c of st.discard) place(c, 'discard');
  for (const c of st.removed) place(c, 'removed');
  for (const c of st.held) place(c, 'held');
  for (const c of st.deck) place(c, 'deck');
  for (const u of free) { const e = entries.find(x => x.uid === u); P.zones[u] = 'removed'; warns.push(`最後の局面に見つからない札：${D.cardById.get(e.id)?.name || e.id}（除外に置きました。確かめてください）`); }

  P.drinksHeld = st.drinks.slice();
  for (const id of deck.items) {
    const it = D.items.find(x => x.id === id);
    const slots = itemInputs(id)?.inputs.filter(x => x.key === 'fired') || (it?.limit ? [{max: it.limit}] : []);
    const r = st.effs.find(x => x.path.startsWith('i:' + id + '.'));
    P.itemState[id] = r ? {counter: r.c, fired: slots.map((x, i) => Number.isInteger(r.l[i]) ? Math.max(0, x.max - r.l[i]) : 0)}
      : {counter: prev.itemState[id]?.counter ?? 0, fired: slots.map(x => x.max)};
  }
  for (const en of entries.filter(e => e.hif)) {
    const bid = D.cardById.get(en.id)?.baseId, lim = bid && hifSharedLimit(settingsOf(prev), bid); if (!lim) continue;
    const r = st.effs.find(x => x.path.startsWith('i:' + (-1000000 - bid) + '.'));
    ((P.abilityUses ||= {}).HIF ||= {})[bid] = r && Number.isInteger(r.l?.[0]) ? Math.max(0, lim - r.l[0]) : lim;
  }
  P.registered = st.effs.filter(x => /^c:-?\d+:a/.test(x.path)).map(x => {
    const card = Number(x.path.match(/^c:(-?\d+)/)[1]), lim = D.cardById.get(card)?.registers?.limit;
    return lim ? {card, counter: x.c, used: Number.isInteger(x.l?.[0]) ? Math.max(0, lim - x.l[0]) : 0} : {card, counter: x.c};
  });

  const p = {...prev.params};
  p.stance = st.stance; p.prevStance = st.prevStance || 'none';
  if (Number.isFinite(st.nullifyCostCards)) p.nullifyCostCards = st.nullifyCostCards;
  if (Number.isFinite(st.fullPowerCharge)) p.fullPowerCharge = st.fullPowerCharge;
  if (Number.isFinite(st.cumulativeFullPowerCharge)) p.cumulativeFullPowerCharge = st.cumulativeFullPowerCharge;
  p.preservationTimes = st.times.preservation; p.strengthTimes = st.times.strength; p.leisureTimes = st.times.leisure; p.directStanceTimes = st.times.direct;
  if (Number.isFinite(st.enthusiasm)) p.enthusiasm = st.enthusiasm;
  if (Number.isFinite(st.extra)) p.enthusiasmBonus = st.extra;
  if (Number.isFinite(st.factor)) p.enthusiasmBuff = st.factor / 100;
  if (Number.isFinite(st.bonus)) p.scoreBuff = st.bonus / 100;
  const sn = v => STANCES.find(x => x[0] === v)?.[1] || v;
  if (mid) {
    p.cardUses = Math.max(1, st.uses ?? 1);
    p.currentScore = (p.currentScore || 0) + (st.score || 0);
    p.gameDeckCount = null;
    P.params = p;
    notes.unshift(`プレイの途中（${st.steps} 手打った後）から作った局面です。手札・山札・行動回数（残り ${p.cardUses}）・熱意（${st.enthusiasm}）・指針（${sn(st.stance)}）・ドリンクなどは、その時点の値です。`,
      `それまでに入った ${(st.score || 0).toLocaleString('ja-JP')} 点を「いまのスコア」に足して ${(p.currentScore || 0).toLocaleString('ja-JP')} 点にしました（目標点はそのまま。残り ${Math.max(0, (p.target || 0) - p.currentScore).toLocaleString('ja-JP')} 点で計算します）。`,
      '実際のゲームと違うところ（引いた札など）があれば直してから「計算する」を押してください。元の局面は「詳しい条件」の「前の局面から始める」に残っています。');
  } else {
    p.cardUses = 1;
    p.turnsRemaining = Math.max(1, (prev.params.turnsRemaining ?? 1) - 1);
    p.gameDeckCount = null;
    P.params = p;
    notes.unshift('手札は空です。次のターンに引いた札を、山札から手札へ動かしてください（山札が足りなければ、ゲームでは捨て札が山札に戻ります）。',
      `指針（${sn(st.stance)}）・指針の回数・ドリンク・成長・P アイテムと継続効果のカウンタは、前のターンの終わりから引き継ぎました。`,
      `熱意（${st.enthusiasm}）・熱意追加・熱意倍率・スコア上昇は、前のターンの終わりの値にしました。行動回数は1にしました。`,
      'ソリティアのターンが始まった時点（ターン開始時の効果が起きた後）の値になるよう、行動回数・熱意・目標点・試験倍率などをゲームの画面と見比べて直してください。');
  }
  P.carry = {at: Date.now(), notes, warns, mid};
  return P;
}

function growthOf(e, c, st, P) {
  const card = D.cardById.get(e.id);
  const a = {};
  const sg = startGrowthOf(e);
  const raw = c;
  c = {...c, g: {score: c.g.score - (sg.score || 0), scoreTimes: c.g.scoreTimes - (sg.scoreTimes || 0) - (lifeOn(e) ? LIFE_TIMES : 0)}};
  if (card?.growth?.limit) {
    const lim = card.growth.limit;
    const rec = st.cardEffs.find(r => r.src && r.src.key === raw.key && r.src.g.score === raw.g.score && r.src.g.scoreTimes === raw.g.scoreTimes && r.l.length);
    const n = rec ? Math.max(0, Math.min(lim, lim - rec.l[0])) : lim;
    a.grown = n;
    a.score = Math.max(0, c.g.score - n * (card.growth.score || 0));
    a.times = Math.max(0, c.g.scoreTimes - n * (card.growth.times || 0));
  } else { a.score = c.g.score; a.times = c.g.scoreTimes; }
  if (!a.score) delete a.score; if (!a.times) delete a.times;
  if (Object.keys(a).length) P.assume[e.uid] = a;
}
