import {eotOf} from './steps.js?v=1.26.0';
import {D} from './data.js?v=1.26.0';
import {S, save, deck, STANCES} from './store.js?v=1.26.0';
import {h, pic, fmt, toast, qtip} from './ui.js?v=1.26.0';
import {RUN, startRun, cancelRun, lastBudget, betterThan, resumeRun, canResume, phaseSig, loopProblems} from './run.js?v=1.26.0';
import {validate, entries, zoneOf, growthAssumed} from './phase.js?v=1.26.0';
import {orderText, critText, isHorizonRestricted, statusOf} from './result.js?v=1.26.0';
import {turnEnd, canExpand, expandSolve, noDrinkRunning} from './solver.js?v=1.26.0';
import {buildNextPhase, playPath} from './nextturn.js?v=1.26.0';
import {copyReport} from './report.js?v=1.26.0';

const EXTRA_NAME = {ev: '期待最終点', floor: '最低最終点'};
const num1 = x => x === null || x === undefined ? '—' : (Math.round(x * 10) / 10).toLocaleString('ja-JP');
const num3 = x => x === null || x === undefined ? '—' : (Math.round(x * 1000) / 1000).toLocaleString('ja-JP');
const secText = ms => ms < 1000 ? '1秒未満' : ms < 10000 ? (ms / 1000).toFixed(1) + '秒' : Math.round(ms / 1000) + '秒';
const headOrder = R => R.objective === 'beyondGoal' ? '点数を伸ばす（届く確率 → 期待最終点）・' : !R.order ? '' : !R.order.includes('d') ? ordWords(R.order) + '・'
  : 'ドリンクを温存（' + (R.criterion === 'max' ? '届く確率 → ' : `達成率 ${R.criterion}% 以上で `) + ordWords(R.order.replace('p', '')) + '）・';
const ordWords = o => o.split('').map(c => ({d: 'ドリンク', p: '届く確率', a: '手数'})[c]).join(' → ');
export const pct = x => {
  if (typeof x !== 'number' || !Number.isFinite(x)) return '—';
  const v = x * 100;
  if (x > 0 && v < 0.01) return Number(v.toPrecision(2)) + '%';
  let s = Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  if (x < 1 && Number(s) >= 100) return '99.99%';
  return s + '%';
};
const drawnText = d => d.length ? 'ドロー札：' + d.map(x => x.name).join('・') : '（ドロー札なし）';
let detailsOpen = false, making = false, makeErr = null, timer = null;
function recompute(over = {}, opt = {}) {
  const dk = deck(), P = S.phase, p = P.params;
  const label = `${STANCES.find(s => s[0] === p.stance)[1]}・手札${entries(dk, P).filter(e => zoneOf(P, e.uid) === 'hand').length}枚・目標${fmt(p.target)}` + (p.currentScore > 0 ? `（いま${fmt(p.currentScore)}）` : '');
  S.history.unshift({at: Date.now(), deckId: dk.id, label, phase: structuredClone(P)}); S.history = S.history.slice(0, 30);
  detailsOpen = false; save(); startRun(over, opt);
}

const normAbilityUses = au => {
  const out = {};
  for (const a of Object.keys(au || {}).sort()) {
    const m = au[a];
    if (!m || typeof m !== 'object') continue;
    const ids = Object.keys(m).sort().filter(id => Number(m[id]) > 0);
    if (ids.length) out[a] = Object.fromEntries(ids.map(id => [id, Number(m[id])]));
  }
  return out;
};
const SAME_KEYS = ['deckId', 'zones', 'held', 'extra', 'assume', 'drinksHeld', 'itemState', 'registered', 'abilityUses', 'params'];
const sig = P => JSON.stringify(SAME_KEYS.map(k => k === 'abilityUses' ? normAbilityUses(P?.abilityUses) : (P?.[k] ?? null)));
export const isStale = () => !!(S.result?.phase && S.phase && (
  sig(S.result.phase) !== sig(S.phase) ||
  S.result.deckChanged ||
  (S.result.deckId && S.phase.deckId && S.result.deckId !== S.phase.deckId) ||
  ('calcSettings' in S.result && JSON.stringify(S.result.calcSettings ?? null) !== JSON.stringify(S.calcSettings ?? null))
));

const STANCE_MULT = {preservation: 0.5, preservation2: 0.25, leisure: 0, strength: 2, strength2: 2.5, fullPower: 3, none: 1};
function firstMovesView(R) {
  const F = R.firstMoves, st = R.setup?.stance ?? F.stance, sName = STANCES.find(s => s[0] === st)?.[1] ?? st, mult = STANCE_MULT[st];
  const cards = F.moves.filter(m => m.kind === 'card');
  const why = [];
  if (!(F.uses > 0)) why.push('行動回数が 0 なので、札を使えません。');
  else if (!F.moves.length) why.push('使える札もドリンクもありません（下の「使えない札」）。');
  else if (st === 'leisure' && cards.length && cards.every(m => m.hi === 0)) why.push('指針が「のんびり」なので、札の点の倍率が 0 倍になり、どの札を使っても点が入りません（計算の決まり）。指針の入力が合っているか確かめてください。');
  else if (cards.length && cards.every(m => m.hi === 0)) why.push('どの札も、この1手では点が入りません。');
  const gain = m => m.lo === m.hi ? `+${fmt(m.lo)} 点` : `+${fmt(m.lo)}〜+${fmt(m.hi)} 点（引きで変わる）`;
  return h('div.firstmoves', {},
    h('div.lbl', 'なぜ届かないか：1手目に取れる点'),
    why.map(t => h('p.warnline', t)),
    F.moves.length ? h('table.tbl.narrow', {}, h('tbody', F.moves.map(m => h('tr', {}, h('th', m.label), h('td.n', gain(m)))))) : null,
    F.unusable.length ? h('table.tbl.narrow', {}, h('tbody', F.unusable.map(u => h('tr', {}, h('th', u.name), h('td', '使えない：' + u.why))))) : null,
    h('p.hint', `この1手で入る点だけです（2手目からの点は入っていません）。計算に使った値：指針 ${sName}（点の倍率 ${mult ?? '?'} 倍）・熱意 ${fmt(R.setup?.enthusiasm ?? F.heat ?? 0)}・試験倍率 ${fmt(Math.round((R.setup?.trial ?? 1) * 100))}%・行動回数 ${F.uses}。ゲームの画面と違えば、局面の入力を直してください。`));
}

const loopFan = (tree, n) => !!n?.edges && n.edges.length > 1 && n.edges.every(e => !e.drawn?.length && tree.nodes[e.next]?.end);
function walk(tree, steps) {
  let id = tree.root, waiting = false, loopEnd = false;
  for (const s of steps) { const n = tree.nodes[id]; if (s.type === 'act') { if (n.edges.length === 1) id = n.edges[0].next; else if (loopFan(tree, n)) loopEnd = true; else waiting = true; } else { id = n.edges[s.i].next; waiting = false; } }
  return {node: tree.nodes[id], id, waiting, loopEnd};
}
function mergeSub(tree, at, sub) {
  const off = tree.nodes.length;
  for (const n of sub.nodes) { if (n.edges) n.edges = n.edges.map(e => ({...e, next: e.next + off})); tree.nodes.push(n); }
  tree.nodes[at] = tree.nodes[off + sub.root];
}
let expanding = null;
function nextPreview(tree, node, moveNo) {
  if (!node.edges?.length) return null;
  if (node.edges.length === 1) {
    const c = tree.nodes[node.edges[0].next];
    if (!c) return null;
    const fixed = node.edges[0].drawn?.length ? h('p.hint', `引く札は ${node.edges[0].drawn.map(x => x.name).join('・')} に決まっているので、引いた札は聞きません。`) : null;
    if (c.end) return [h('p.preview', {}, h('b', 'そのあと：'), c.cut ? '（この先は省略）' : c.reached ? 'ここで終わり（目標点に届く）' : 'ここで終わり'), fixed];
    return [h('p.preview', {}, h('b', `${moveNo + 1}手目の予定：`), c.icon ? pic(c.icon.kind, c.icon.id, c.act, 28) : null, c.act), fixed];
  }
  const seen = new Map();
  for (const e of node.edges) for (const x of e.drawn) if (!seen.has(x.id)) seen.set(x.id, x.name);
  if (!seen.size) return h('p.preview', {}, h('b', 'そのあと：'), loopFan(tree, node) ? 'ループのターン（点はループの中の引きで変わります）' : '引きによって次の手が変わります');
  return h('div.preview', {}, h('b', '使ったあとに引く可能性がある札：'),
    h('div.prevcards', {}, [...seen].map(([id, name]) => h('span.pc', {}, pic('cards', id, name, 28), name))),
    h('p.hint', `押したあとに、実際に引いた札を選んでもらいます。${moveNo + 1}手目は、引いた札によって変わります。`));
}
function gainOf(tree, node) {
  const a = node.st; if (!a || !node.edges?.length) return null;
  const kids = node.edges.map(e => tree.nodes[e.next]?.st).filter(Boolean); if (!kids.length) return null;
  const ds = kids.map(b => b.score - a.score), lo = Math.min(...ds), hi = Math.max(...ds);
  const sc = lo === hi ? `+${fmt(lo)}` : `+${fmt(lo)}〜+${fmt(hi)}`;
  const tot = kids.map(b => b.score), tlo = Math.min(...tot), thi = Math.max(...tot);
  const parts = [];
  const same = f => kids.every(b => f(b) === f(kids[0]));
  if (same(b => b.heat) && kids[0].heat !== a.heat) parts.push(`熱意 ${fmt(a.heat)} → ${fmt(kids[0].heat)}`);
  if (same(b => b.extra) && kids[0].extra !== a.extra) parts.push(`熱意追加 ${fmt(a.extra)} → ${fmt(kids[0].extra)}`);
  const me = node.act.replace(/（.*$/, '');
  const hitText = x => (x.times > 1 ? `${fmt(x.v)} × ${x.times}回` : fmt(x.v)) + (x.src && x.src !== me ? `（${x.src}${x.phase === 'card' && x.via ? '・再演' : ''}）` : '');
  const eots = node.edges.map(e => eotOf(e));
  const eot = eots[0] && eots.every(x => x && x.total === eots[0].total && x.label === eots[0].label) ? eots[0] : null;
  if (eot) parts.push(`${eot.label} +${fmt(eot.total)}`);
  const hs = node.edges.map(e => e.hits ? e.hits.filter(x => !(eot && x.via === 'endOfTurn')).map(hitText).join(' ＋ ') : null);
  const own = lo - (eot?.total || 0);
  const plain = node.edges[0].hits?.length === 1 && node.edges[0].hits[0].times === 1;
  if (!plain && hs[0] && hs.every(x => x === hs[0]) && lo === hi && lo > 0) return {text: `使うとスコア ${hs[0]} ＝ +${fmt(own)}`, sub: `（このターンの合計 ${fmt(tlo)}${parts.length ? '・' + parts.join('・') : ''}）`, short: `${hs[0]} ＝ +${fmt(lo)}点`};
  if (node.kind === 'loopPlan') return {text: `ループの点 ${sc}`, sub: `（ループの中の引きで変わります。合計 ${tlo === thi ? fmt(tlo) : fmt(tlo) + '〜' + fmt(thi)}）`, short: null};
  return {text: `使うとスコア ${sc}`, sub: `（このターンの合計 ${tlo === thi ? fmt(tlo) : fmt(tlo) + '〜' + fmt(thi)}${parts.length ? '・' + parts.join('・') : ''}）`, short: `${sc}点`};
}

export function renderAnswer(root, rerender) {
  clearInterval(timer);
  const dk = deck(), P = S.phase;
  const running = RUN.status === 'running' || RUN.status === 'table';
  const v = validate(dk, P);
  if (S.ui.tab === 'loop') { const lp = loopProblems(); v.push(...lp.errors.map(m => ['err', 'ループの入力：' + m]), ...lp.notes.map(m => ['info', m])); }
  const errs = v.filter(x => x[0] === 'err');
  const stale = isStale();
  const compute = () => recompute();
  const checkList = v.length ? h('ul.vlist.compact', v.map(([k, m]) => h('li', {class: k}, {err: '✖ ', warn: '⚠ ', info: 'ℹ '}[k], m))) : null;
  const fresh = S.result && !stale;
  const computeBtn = h('button.big.wide', {class: fresh ? 'sec' : 'pri', disabled: errs.length > 0 || running, onclick: compute},
    running ? '計算中…' : errs.length ? `直すところが ${errs.length} 件あります` : S.result ? '計算し直す' : '計算する');
  const computeBox = h('section.panel.ans.computebox', {}, stale && h('div.stale', '局面を変えました。下の答えは前の局面のものです。'),
    v.some(x => x[0] !== 'info') ? checkList : !fresh ? [h('p.ok.compact', '✔ 入力に問題は見つかりません'), checkList] : null, computeBtn);

  if (running) {
    timer = setInterval(() => { const el = document.getElementById('elapsed'); if (el) el.textContent = ((Date.now() - RUN.started) / 1000).toFixed(1) + '秒'; else clearInterval(timer); }, 200);
    const fromPrev = RUN.prev && !betterThan(RUN.interim, RUN.prev);
    const I = RUN.status === 'running' ? (fromPrev ? RUN.prev : RUN.interim) : null;
    const notMet = I && I.meetsAlpha === false && I.criterion !== 'max';
    root.append(h('section.panel.ans', {},
      h('div.runline', {}, h('span.spin'), h('b', RUN.status === 'table' ? '比較表を計算中' : '計算中'), h('span#elapsed', ((Date.now() - RUN.started) / 1000).toFixed(1) + '秒'), !(RUN.status === 'running' && (RUN.interim?.tree || RUN.interimTree || RUN.prev)) && h('button.danger', {onclick: cancelRun}, RUN.status === 'table' ? '比較表をやめる' : '計算をやめる')),
      h('div.hint', RUN.stage),
      I && h('div.interim', {}, h('div.lbl', fromPrev ? '前の計算の答え（いま、もっと良い答えを探しています）' : '途中の答え（暫定。計算は続いています）'), notMet && h('p.warnline', `まだ指定の達成率 ${I.criterion}% に届いていません`),
        I.best && I.best.pNum === 0 && !fromPrev ? h('p.hint.interim0', 'まだ目標点に届く手順は見つかっていません。いま調べています（届かないと決まったわけではありません）。') : nextView(I, true)),
      RUN.status === 'running' && (RUN.interim?.tree || RUN.interimTree || RUN.prev) && h('div.decide', {},
        h('p.hint', `表示されている答えでよければ「この答えで決める」を押してください。そのまま待つと、もっと良い答えが見つかることがあります（最大 ${Math.round(lastBudget())}秒）。`),
        h('button.wide', {onclick: cancelRun}, !fromPrev && !RUN.interim?.tree && RUN.interimTree ? `この答えで決める（${Math.round((RUN.interimTree.ms || 0) / 1000)}秒の時点の答え）` : 'この答えで決める')),
      RUN.status === 'table' && S.result && resultView(S.result, rerender)));
    return;
  }
  if (RUN.status === 'error') root.append(h('section.panel.ans.errbar', {}, h('b', '計算できませんでした'), h('pre', RUN.error), h('p.hint', '局面の入力や「札の設定」を確かめてください。')));
  if (RUN.status === 'canceled' && !S.result) root.append(h('section.panel.ans.warnbar', {}, '計算をやめました。'));

  root.append(computeBox);
  if (!S.result || stale) {
    if (S.result && stale) root.append(h('section.panel.ans.old', {}, h('div.lbl', '前の局面の答え'), nextView(S.result, false)));
    return;
  }
  root.append(resultView(S.result, rerender, {checkList}));
}

function drinkPlan(tree) {
  if (!tree?.nodes?.length) return null;
  const seqOf = []; let id = tree.root, move = 0;
  for (let k = 0; k < 400; k++) {
    const n = tree.nodes[id]; if (!n || n.end || !n.edges?.length) break;
    move++; if (n.kind === 'drink') seqOf.push(`${move}手目に${n.act}`);
    id = n.edges.reduce((a, e) => e.p > a.p ? e : a).next;
  }
  const seqs = new Set(); let cut = false;
  const walk = (id, move, acc, depth) => { if (seqs.size > 1 || depth > 400) return; const n = tree.nodes[id]; if (!n) return;
    if (n.end) { if (n.cut) cut = true; seqs.add(acc); return; }
    const acc2 = n.kind === 'drink' ? acc + `|${move + 1}:${n.act}` : acc; for (const e of n.edges || []) walk(e.next, move + 1, acc2, depth + 1); };
  walk(tree.root, 0, '', 0);
  return {seq: seqOf, varies: seqs.size > 1, cut};
}
function drinksWhenMissed(tree) {
  if (!tree?.nodes?.length) return null;
  let missP = 0, missD = 0, hitP = 0, hitD = 0, cut = false;
  const walk = (id, p, d, depth) => { const n = tree.nodes[id]; if (!n || depth > 400) return;
    if (n.end) { if (n.cut) { cut = true; return; } if (!n.reached) { missP += p; missD += p * d; } else { hitP += p; hitD += p * d; } return; }
    const d2 = d + (n.kind === 'drink' ? 1 : 0); for (const e of n.edges || []) walk(e.next, p * e.p, d2, depth + 1); };
  walk(tree.root, 1, 0, 0);
  return {missP, avg: missP > 0 ? missD / missP : 0, hitP, hitAvg: hitP > 0 ? hitD / hitP : null, cut};
}
function drinkLine(R) {
  const b = R.best, dp = drinkPlan(R.tree);
  if (!b || !dp || R.objective === 'beyondGoal' || R.loop) return null;
  if (!dp.seq.length && !(b.dNum > 0)) return null;
  const main = dp.seq.length ? '飲むドリンク：' + dp.seq.join('、') : 'いちばん起きやすい引きでは、ドリンクを飲みません';
  const nd = R.noDrink;
  const ndText = !nd ? null : nd.queued ? (RUN.status === 'table' ? 'ドリンクを飲まないときの達成率は、比較表のあとに計算します' : null)
    : nd.pending ? (noDrinkRunning() ? 'ドリンクを飲まないときの達成率を計算しています…' : null) : nd.error ? null
    : nd.pNum == null ? 'ドリンクを飲まないときの達成率は、時間内に出せませんでした'
    : `ドリンクを飲まないと：達成率 ${nd.pText}` + (nd.kind === 'optimal' ? '' : nd.kind === 'restricted' ? '（操作数上限など絞った範囲内での値。これより高いことがあります）' : '（時間内に見つかった中で一番よい手順の値。これより高いことがあります）');
  const wm = b.pNum < 1 && b.dNum > 0 ? drinksWhenMissed(R.tree) : null;
  const wmText = wm && wm.missP > 1e-9 && wm.avg > 0 ? `届かない引き（${pct(wm.missP)}）のときにも、平均 ${num1(wm.avg)} 本飲みます` + (wm.hitAvg != null && wm.hitP > 1e-9 ? `（届く引きでは平均 ${num1(wm.hitAvg)} 本）` : '') + (wm.cut ? '（全手順の表で省略した引きは数えていません）' : '') : null;
  return [h('p.hint.drinkplan', main + (dp.varies || (b.dNum % 1) ? '（いちばん起きやすい引きのとき。引きによって変わります。全手順の表で道筋ごとに見られます）' : '')),
    wmText && h('p.hint.drinkmiss', wmText),
    ndText && h('p.hint.nodrink', ndText)];
}
function nextView(R, interim) {
  const b = R.best;
  const ms = R.maxScore;
  const evNum = R.objective === 'beyondGoal' ? b?.evNum : R.natural?.evNum;
  const flNum = R.objective === 'beyondGoal' ? b?.floorNum : R.natural?.floorNum;
  const showZeroScore = !interim && b && b.pNum === 0 && (ms != null || evNum != null);
  const msLabel = ms?.exact ? '最高点' : '最高点（探索範囲）';
  const msTip = ms?.exact
    ? 'どう引いても取れる最大の最終点（厳密）'
    : '探索した範囲で取れる最大の最終点（これより高い場合があります）';
  return h('div.nextv', {},
    h('div.nmain', {}, R.nextIcon ? pic(R.nextIcon.kind, R.nextIcon.id, R.next, 64) : null, h('div.ntext', R.next || '—')),
    b && R.objective === 'beyondGoal' && b.pNum === 0 && h('div.kpis', {},
      kpi('達成率', b.pText, '', '目標点に届く確率'),
      kpi('期待最終点', evNum == null ? '—' : fmt(Math.round(evNum)), evNum == null ? '' : '点', '目標点に届かないため、期待最終点が最も高くなる手順を選んでいます'),
      kpi(msLabel, ms == null ? '—' : fmt(ms.value), ms == null ? '' : '点', msTip)),
    b && R.objective === 'beyondGoal' && b.pNum !== 0 && h('div.kpis', {}, kpi('達成率', b.pText, '', '目標点に届く確率'), kpi('届いたときの平均点', b.evIfReachedNum == null ? (b.pNum === 0 ? '届かない' : '—') : fmt(Math.round(b.evIfReachedNum)), b.evIfReachedNum == null ? '' : '点', '目標点に届いた場合の、最終点の平均（届かない場合は含めない）。手は、届かない場合も含めた平均で選んでいます'), kpi('最低最終点', b.floorNum == null || b.pNum === 0 ? '—' : fmt(Math.round(b.floorNum)), b.floorNum == null || b.pNum === 0 ? '' : '点', '一番悪い引きのときの最終点')),
    b && R.objective === 'beyondGoal' && h('p.hint', (b.pNum === 0 && flNum != null ? `最低最終点 ${fmt(Math.round(flNum))}点・` : '') + `ドリンク ${num1(b.dNum)}本・手数 ${num1(b.aNum)}回（比べていません）`),
    b && R.objective !== 'beyondGoal' && showZeroScore && h('div.kpis', {},
      kpi('達成率', b.pText, '', R.loop ? 'ループの点を含めた達成率（ソリティアのあとのループのターンの点も含めて、目標点に届く確率の下限）' : '目標点に届く確率'),
      kpi(msLabel, ms == null ? '—' : fmt(ms.value), ms == null ? '' : '点', msTip),
      kpi('期待最終点', evNum == null ? '—' : fmt(Math.round(evNum)), evNum == null ? '' : '点', '目標点に届かないため、期待最終点が最も高くなるおすすめ手順の平均点です')),
    b && R.objective !== 'beyondGoal' && showZeroScore && h('p.hint', (flNum != null ? `最低最終点 ${fmt(Math.round(flNum))}点・` : '') + '目標点に届かないため、期待最終点が最も高くなるおすすめ手順を表示しています'),
    b && R.objective !== 'beyondGoal' && !showZeroScore && h('div.kpis', {}, kpi('達成率', b.pText, '', R.loop ? 'ループの点を含めた達成率（ソリティアのあとのループのターンの点も含めて、目標点に届く確率の下限）' : '目標点に届く確率'), kpi('ドリンク（使う）', num1(b.dNum), '本', 'このあと使う（飲む）ドリンクの本数の見込み（引く札によって変わる数の平均）。残る本数ではありません'), kpi('手数', num1(b.aNum), '回', 'このあと札やドリンクを使う回数の見込み（平均）')),
    !interim && drinkLine(R));
}
export const loopPct = x => x == null ? '—' : pct(x);
function loopRange(tree) {
  if (!tree) return null;
  let id = tree.root;
  for (let k = 0; k < 400; k++) {
    const n = tree.nodes[id];
    if (!n || n.end || !n.edges?.length) return null;
    if (loopFan(tree, n)) { const v = n.edges.map(e => (e.hits || []).filter(x => x.phase === 'loop').reduce((t, x) => t + x.v * (x.times || 1), 0)); return {lo: Math.min(...v), hi: Math.max(...v), mean: n.edges.reduce((t, e, i) => t + e.p * v[i], 0)}; }
    id = n.edges.reduce((a, e) => e.p > a.p ? e : a).next;
  }
  return null;
}
function loopView(R) {
  const L = R.loop, pl = L.plan, pc = loopPct;
  const stageShort = L.stage == null ? '—' : L.stage === '厳密' ? '厳密' : L.stage === 'Javelin' ? '最初の段' : `上限 ${L.stage >= 10000 ? L.stage / 10000 + '万' : fmt(L.stage)}`;
  const stageTip = L.stage === '厳密' ? '全部調べた最適の答えです' : L.stage === 'Javelin' ? '最初の速い段だけで終わりました' : `層の上限 ${fmt(L.stage)} の段の答えです（いちばん上の段は ${fmt(L.stageMax)}）`;
  const low = L.stage === 'Javelin' || (typeof L.stage === 'number' && L.stageMax && L.stage < L.stageMax);
  const other = L.source === '1回目' ? (L.second ? `比べ直し ${pc(L.second.p)}` : '比べ直しはなし') : `1回目 ${pc(L.first?.p)}`;
  const diff = pl && R.target != null ? pl.total - R.target : null;
  const atLeast = L.exactShare < 1 || L.randomShare > 0;
  const rng = loopRange(R.tree);
  return h('div.loopans', {},
    L.interim && h('p.warnline', L.p == null ? `途中の答え（${L.phase || '1回目'}の段）：達成率はまだ数え直していないので、ループの引きを平均で数えた ${pc(L.pMean)} です。` : `途中の答え（${L.phase}）です。`),
    L.noAnswer && h('p.warnline', '時間が足りず、手順を探せていません。表示の値は、何もせずターンを終えてループだけを回した場合です。予算を伸ばして計算し直してください（重い局面は PC モードもどうぞ）。'),
    h('div.kpis.k2', {}, kpi('達成率（ループ込み）', L.p == null ? '—' : L.noAnswer ? pc(L.p) + ' 以上' : pc(L.p) + (atLeast ? ' 以上' : ''), '', 'ソリティアのあとのループのターンの点も含めて、目標点に届く確率（下限）です'),
      kpi('正確に数えた割合', pc(L.exactShare)), kpi('探し方', L.source, '', 'もう一方：' + other), kpi('終わった段', stageShort, '', stageTip)),
    !L.interim && !L.noAnswer && (L.lowerBoundOnly ?? L.exactShare === 0) && h('p.warnline', 'ループの点の数え直しが間に合っていません（正確に数えた割合 0%）。達成率は確かな下限ですが、本当はもっと高いことがあります。予算を伸ばすと良くなります。'),
    L.pMean != null && Math.abs(L.pMean - L.p) > 1e-12 && h('p.hint', `ループの引きを平均で数えると ${pc(L.pMean)}（ループの中に引きの運がある終わり方 ${pc(L.randomShare)}）`),
    L.randomShare > 0 && h('p.warnline', 'ループの引きに運があります。達成率はその運も数えた値です（計算機は平均の点で手順を選ぶので、もっと良い打ち方がある場合があります）。'),
    R.extractError && h('p.warnline', 'ループ込みの手順を取り出せませんでした（計算の部品の不具合。達成率の数字は出ています）：' + R.extractError),
    low && h('p.warnline', '重い局面で、予算を伸ばすと良くなることがあります。'),
    pl && rng && rng.lo < rng.hi && h('table.tbl.loopsum', {}, h('tbody',
      h('tr', {}, h('th', 'ソリティアだけの点'), h('td.n', fmt(pl.solitaireScore))),
      h('tr', {}, h('th', 'ループの点'), h('td.n', `平均 ${fmt(Math.round(rng.mean))}`, h('small', `（${fmt(rng.lo)}〜${fmt(rng.hi)}、ループの中の引きで変わります）`))),
      R.target != null && h('tr', {}, h('th', '目標まで'), h('td.n', R.target - pl.solitaireScore > 0 ? `あと ${fmt(R.target - pl.solitaireScore)} 点` : '届いています',
        R.target - pl.solitaireScore > 0 && h('small', '（これをループで取れれば届きます。届く確率は上の達成率）'))))),
    pl && !(rng && rng.lo < rng.hi) && h('table.tbl.loopsum', {}, h('tbody',
      h('tr', {}, h('th', 'ソリティアだけの点'), h('td.n', fmt(pl.solitaireScore))),
      h('tr', {}, h('th', 'ループの点'), h('td.n', fmt(pl.loopScore), pl.loopMean != null && Math.round(pl.loopMean) !== pl.loopScore && h('small', `（引きの平均 ${fmt(Math.round(pl.loopMean))}）`))),
      h('tr', {}, h('th', '合計（一番起きやすい引きの場合）'), h('td.n', h('b', fmt(pl.total)))),
      diff != null && h('tr', {}, h('th', '目標点との差'), h('td.n', {class: diff >= 0 ? 'ok' : 'ng'}, (diff >= 0 ? '+' : '−') + fmt(Math.abs(diff)) + (diff >= 0 ? '（届く）' : '（届かない）'))))),
    pl && !pl.reachedGoal && !pl.turns.length && h('p.hint', '一番起きやすい引きでは目標に届かないので、計算はそこで手を止めています（点の内訳は、その引きの場合）。届く引きの手順は、下の案内と全手順の表で見られます。'),
    h('p.hint', 'ループの各ターンの手順は、左の欄にあります。全手順の表では、ループの点を最後の「ターン終わり：オバドラループ」の行に分けています。'));
}
const kpi = (label, v, unit = '', tip = '') => h('div.kpi', {}, h('div.kl', label, tip && qtip(tip)), h('div.kv', v, h('small', unit)));

function resultView(R, rerender, {checkList} = {}) {
  let kind = R.canceled ? (R.kind === 'optimal' ? 'optimal' : 'provisional') : R.kind;
  if (kind === 'optimal' && R.optimalityProven === false) kind = 'provisional';
  const [stName, stCls, stDesc] = statusOf(R, kind);
  const horizonCut = kind === 'restricted' && isHorizonRestricted(R);
  const b = R.best;
  const box = h('section.panel.ans', {});
  const add = (...xs) => box.append(...xs.flat(Infinity).filter(x => x));
  add(h('div.ansHead', {}, h('span.status', {class: stCls, title: stDesc}, stName + (R.canceled ? '（途中で決定）' : '')),
    h('span.hint', {title: R.criterion === 'max' ? '達成率最大の答え' : `${R.criterion}%で良ければの答え`}, headOrder(R) + secText(R.ms) + 'で計算')));
  if (horizonCut) add(h('p.warnline', '操作数上限に達した手順があるため、上限内の範囲での最良を表示しています（時間切れではありません）。さらに長い手順にもっと良い答えがあるかもしれません。数手進めて「ここから局面を作る」で計算し直すと確定できることがあります。'));
  { const dkR = deck(); const g = R.phase && dkR && dkR.id === R.deckId ? growthAssumed(dkR, R.phase) : [];
    if (g.length) add(h('p.hint.premise', '前提：' + g.map(x => `${x.name} は自己成長 ${x.n >= x.lim ? 'MAX' : x.n + '回'}（${x.n}/${x.lim}）`).join('・') + ' として計算しました。ゲームで違うなら、局面の札を押して直してから計算し直してください')); }
  if (R.loop) add(loopView(R));
  for (const n of R.notes || []) {
    if (R.loop && /^オバドラループ/.test(n)) { add(h('details.loopnote', {}, h('summary', 'ループ込みの計算の前提（試作・未検証）'), h('p.hint', n))); continue; }
    add(h('p.warnline', n));
    if (/^本領発揮/.test(n)) add(h('p.warnline', '保留から出てくる順番は、実はゲーム内ではわかりません。山札の札を2枚保留に送ると、山札の中で順番が早い方が先に保留に送られますが、ゲーム内では山札の中の順番はわからないためです。つまり、GUI で出てくる保留と、実際のゲーム内の保留の挙動が違うときがあります。そのときは、その局面から計算し直してください。'));
  }
  const tags = [R.followed && ['前の答えから即答', '前の局面の答えから読み出しました（計算し直していません。答えは計算し直したときと同じです）'],
    R.retargeted && ['前の計算を使用', '同じ局面の前の計算を使って、目標・基準を変えた答えを出しました（答えは計算し直したときと同じです）'],
    R.imported && ['PC で計算した答え', 'PC の道具（solve-report.mjs）で計算した答えを読み込みました。手順の木の「ほかの引き」の先は、ここから局面を作って計算し直してください'],
    R.keptPrev && ['前の答えを残した', '予算を増やして計算し直しましたが、前の答えより良い答えは見つからなかったので、前の答えを残しました']].filter(Boolean);
  if (tags.length) add(h('div.tags', {}, tags.map(([t, d]) => h('span.tag', {title: d}, t))));
  if (R.meetsAlpha === false && R.criterion !== 'max') add(h('p.warnline', horizonCut
    ? `この答えは、指定した達成率 ${R.criterion}% に届いていません。操作数上限内で見つかった中で一番よい手順です。数手進めて「ここから局面を作る」で計算し直すと届く手順が見つかることがあります。`
    : `この答えは、指定した達成率 ${R.criterion}% に届いていません。時間内に見つかった中で一番よい手順です。「続きから計算する」で届く手順が見つかることがあります。`));
  const ms = R.maxScore;
  if (b && b.pNum === 0 && (kind === 'optimal' || (ms?.exact && !ms.reached))) {
    add(h('p.warnline', '目標点に届く手順がありません（届く最大 0%）。' + (ms?.exact && !ms.reached ? `どう引いても、最大で ${fmt(ms.value)} 点です。` : ms && !ms.reached ? `探索した範囲では、最大で ${fmt(ms.value)} 点です。` : '')));
  } else if (b && b.pNum === 0 && ms && !ms.reached) {
    add(h('p.warnline', `探索した範囲では目標点に届きませんでした（この範囲での最大 ${fmt(ms.value)} 点）。`));
  } else if (ms?.exact && !ms.reached) {
    add(h('p.hint', `どう打っても、取れる点は最大で ${fmt(ms.value)} 点です（目標点に届かない）。`));
  }
  if (R.firstMoves && !R.firstMoves.error) add(firstMovesView(R));
  if (R.tree) {
    S.play ||= {steps: []};
    const steps = S.play.steps;
    const {node, id: nodeId, waiting, loopEnd} = walk(R.tree, steps);
    const push = s => { steps.push(s); save(); rerender(); };
    const moveNo = steps.filter(x => x.type === 'act').length + (waiting || loopEnd ? 0 : 1);
    const liveSt = (waiting && node.edges?.length && R.tree.nodes[node.edges[0].next]?.st) ? R.tree.nodes[node.edges[0].next].st : node.st;
    if (liveSt?.stance && steps.length) document.body.dataset.stance = liveSt.stance;
    if (!steps.length) add(h('div.lbl', '1手目'), nextView(R, false));
    if (R.target > 0 && (liveSt || node.score != null)) {
      const curSc = liveSt?.score ?? node.score ?? 0;
      const pctBar = Math.min(100, Math.max(0, (curSc / R.target) * 100));
      const stNameJa = STANCES.find(s => s[0] === liveSt?.stance)?.[1] || (liveSt?.stance === 'none' ? '指針なし' : null);
      add(h('div.score-meter', {},
        h('div.meter-top', {}, h('span', 'このターンの合計スコア'), h('span.num', {}, h('b', fmt(curSc)), ` / ${fmt(R.target)} 点`)),
        h('div.meter-track', {}, h('div.meter-fill', {class: curSc >= R.target ? 'done' : '', style: {width: pctBar.toFixed(1) + '%'}})),
        liveSt && h('div.live-stats.num', {},
          stNameJa && h('span', {}, '指針：', h('b.st-val', stNameJa)),
          liveSt.heat != null && h('span', {}, '熱意：', h('b', fmt(liveSt.heat))),
          liveSt.uses != null && h('span', {}, '残り行動：', h('b', String(liveSt.uses))))));
    }
    if (node.end && node.cut && !node.expandErr && node.expandable !== false && canExpand(node.key)) {
      if (expanding !== node) { expanding = node; const tree = R.tree;
        if (!expandSolve(node.key, node.path, d => { expanding = null; if (d.tree) mergeSub(tree, nodeId, d.tree); else node.expandErr = d.error || '取り寄せられませんでした'; save(); rerender(); })) {
          expanding = null; node.expandable = false;
        }
      }
      if (expanding === node) {
        add(h('div.lbl', '次の手'), h('p.hint', '続きの手順を取り寄せています…'));
      }
    }
    if (node.end && node.cut && expanding !== node && (node.expandErr || node.expandable === false || !canExpand(node.key))) {
      add(h('div.lbl', 'この先の案内は省略しました'), h('p.hint', `答えが大きいので、この先の手順は画面に入れていません（この先の達成率 ${pct(node.p)}）。「ここから局面を作る」で計算し直すと、続きの手順が出ます。`),
        R.setup && deck()?.id === R.deckId && h('button.big.pri.wide', {disabled: making, onclick: () => makePhase(R, steps, rerender, true)}, making ? '作っています…' : 'ここから局面を作る →'),
        makeErr && h('p.warnline', '作れませんでした：' + makeErr));
    } else if (node.end) {
      add(h('div.lbl', 'ここで終わり'), h('div.ntext.mid', node.reached ? '目標点に届きました' : 'これ以上は打ちません'),
        R.setup && deck()?.id === R.deckId && h('button.big.pri.wide', {disabled: making, onclick: () => makePhase(R, steps, rerender, false)}, making ? '作っています…' : '次のターンの局面を作る →'),
        makeErr && h('p.warnline', '作れませんでした：' + makeErr));
    } else if (loopEnd) {
      const other = node.choice?.type === 'loopPlan' && node.choice.i !== (R.loop?.plan?.plan ?? 0);
      add(h('div.lbl', 'ここからループのターン'), h('div.ntext.mid', 'ソリティアのターンはここまでです'),
        h('div.kpis', {}, kpi('この先の達成率', pct(node.p))),
        h('p.hint', other ? `ループのターンは「${node.act.replace(/^ループの回し方：/, '')}」。左の欄の「ループの各ターン」（一番起きやすい引きの場合）とは違う回し方です。点はループの中の引きで変わります。` : 'ループのターンは、左の欄の「ループの各ターン」の手順で回します。点はループの中の引きで変わります。'));
    } else if (waiting) {
      add(...drawPicker(node, push, steps.length, rerender));
    } else {
      if (steps.length) add(h('div.lbl', `${moveNo}手目`), h('div.nmain', {}, node.icon ? pic(node.icon.kind, node.icon.id, node.act, 64) : null, h('div.ntext', node.act)),
        h('div.kpis', {}, kpi('この先の達成率', pct(node.p))));
      if (node.lost) add(h('p.lostline', {}, h('b', '目標点には届きません。'), '点を伸ばす手（札だけで、点の平均が一番高い手）を案内しています。', h('small.unsup', '試作・未検証')));
      if (node.sameEval > 1) add(h('p.hint', `この局面では、同じ評価の手が ${node.sameEval} 通りあります。`));
      const g = gainOf(R.tree, node);
      if (g) add(h('p.gainline', {}, h('b', g.text), g.sub && h('span', g.sub)));
      if (node.kind === 'loopPlan') {
        add(h('ol.howto', {}, h('li', 'このあとのループのターンを、この回し方で回す（今はゲームでの操作はありません）'), h('li', '分かったら、下のボタンを押す')));
        const lpi = R.loop?.plan?.plan ?? 0;
        if ((node.choice?.i ?? 0) !== lpi) add(h('p.warnline', '左の欄の「ループの各ターン」は、一番起きやすい引きの場合の回し方の手順です。ここまでの引きでは、それとは違う回し方を選んでいます。'));
        else add(h('p.hint', '回し方の手順は、左の欄の「ループの各ターン」にあります。'));
        add(h('button.big.pri.wide', {onclick: () => push({type: 'act', label: node.act, gain: null})}, '分かったら押す →'));
      } else {
        const verb = node.kind === 'endTurn' ? 'ターンを終える' : node.kind === 'drink' ? `${node.act} を飲む` : `${node.act} を使う`;
        add(h('ol.howto', {}, h('li', `ゲームで ${verb}`), h('li', '終わったら、下のボタンを押す（次の手を案内します）')));
        if (steps.length && node.p != null && R.objective !== 'beyondGoal') add(h('p.hint.ahead', `この先の見込み：達成率 ${pct(node.p)}・ドリンク（使う）${num1(node.d)}本・手数 ${num1(node.a)}回`));
        add(h('button.big.pri.wide', {onclick: () => push({type: 'act', label: node.act, gain: g?.short || null})}, node.kind === 'endTurn' ? 'ターンを終えたら押す →' : node.kind === 'drink' ? 'ゲームで飲んだら押す →' : 'ゲームで使ったら押す →'));
      }
      add(nextPreview(R.tree, node, moveNo));
      if (steps.length && R.setup && deck()?.id === R.deckId) add(h('button.wide.midbtn', {disabled: making, title: '今の手札・行動回数・熱意などのまま、局面の入力にします。ここまでに入った点は「いまのスコア」に足します（目標点はそのまま）',
        onclick: () => makePhase(R, steps, rerender, true)}, making ? '作っています…' : 'ここから局面を作る（今の手札・行動回数のまま）'),
        makeErr && h('p.warnline', '作れませんでした：' + makeErr));
    }
    if (steps.length) add(h('div.histline', {}, h('ol', steps.map(s => h('li', {class: s.type}, s.type === 'act' ? s.label.replace(/ を(使う|飲む)$/, '') + (s.gain ? `（${s.gain}）` : '') : s.label))),
      h('div.row', {}, h('button.mini', {onclick: () => { clearPick(); steps.pop(); save(); rerender(); }}, '1つ戻す'), h('button.mini', {onclick: () => { clearPick(); S.play = {steps: []}; save(); rerender(); }}, '最初から'))));
  } else add(h('div.lbl', '次の手'), nextView(R, false), R.treeDropped && h('p.hint', '答えが大きいので、プレイの案内（使った → 引いた札）は保存していません。続けて案内を使うときは、計算し直してください。'));

  if (R.alt && !(S.play?.steps?.length)) add(altView(R, rerender));
  else if (R.altSame && !(S.play?.steps?.length)) add(h('p.hint.altsame', `${R.altSame}%で良ければの答えも、上の答え（達成率最大）と同じでした。`));
  if (kind !== 'optimal') {
    const sec = Math.round((R.budgetSec ?? S.settings.budgetSec) * 2), states = Math.round((R.maxStates ?? S.settings.maxStates) * 2);
    const addSec = Math.max(10, Math.round(S.settings.budgetSec));
    const resumeOk = R.resumable && canResume();
    const horizonStop = horizonCut && !R.resumable;
    const memStop = !R.resumable && /MEMORY_LIMIT|GROWTH_LIMIT/.test(R.resumeReason || '');
    if (horizonStop) {
      if (b && b.pNum === 0) add(h('div.budget', {},
        h('p.warnline', '操作数上限内では目標点に届く手順が見つかりませんでした', qtip('届かないと決まったわけではありません。数手進めて「ここから局面を作る」で計算し直すと、操作数上限内で届く手順が見つかることがあります'))));
    } else if (memStop) { add(h('div.budget', {},
      h('p.hint', 'このブラウザでは、これ以上良くできません（メモリの上限）', qtip('今の答えは、ここまでに見つかった一番よい手順です。引いた札が決まったら「ここから局面を作る」で計算し直すと、最善の手が分かることがあります。「詳しい条件」でドリンクの上限を入れると、計算が軽くなります。（' + (R.resumeReason || '') + '）')))); }
    else add(h('div.budget', {},
      b && b.pNum === 0 ? h('p.warnline', 'まだ目標点に届く手順が見つかっていません', qtip('届かないと決まったわけではありません。「続きから計算する」で見つかることがあります'))
        : null,
      resumeOk
        ? h('button.wide', {disabled: !!checkList?.querySelector?.('.err'), onclick: () => resumeRun(addSec)}, `続きから計算する（＋${addSec}秒。ここまでの計算を使う）`)
        : h('button.wide', {disabled: !!checkList?.querySelector?.('.err'), onclick: () => recompute({budgetSec: sec, maxStates: states}, {keep: true})}, `予算を2倍にして計算し直す（${sec}秒・状態 ${fmt(states)}）`),
      !resumeOk && R.resumeReason && h('p.hint', '続きからはできません', qtip(R.resumeReason))));
  }


  if (R.tree) add(h('button.wide.stepsbtn', {onclick: () => { S.ui.steps = !S.ui.steps; save(); rerender(); if (S.ui.steps) setTimeout(() => document.getElementById('steps')?.scrollIntoView({behavior: 'smooth'}), 50); }},
    S.ui.steps ? '全手順の表を閉じる' : '全手順の表（くわしく見たい人向け） ↓'));
  add(h('button.more', {onclick: () => { detailsOpen = !detailsOpen; rerender(); }}, (detailsOpen ? '▾' : '▸') + ' 詳しく（比較表・自然さ・答えの確かさ）'));
  if (detailsOpen) add(details(R, kind, stName, stCls));
  add(h('button.more', {title: '版・設定・局面・答えをコピーします（個人情報は入りません）', onclick: copyReport}, '答えがおかしい？ 報告用の情報をコピー'));
  return box;
}

let pick = {key: null, ids: []};
const clearPick = () => { pick = {key: null, ids: []}; };
function drawPicker(node, push, key, rerender) {
  if (pick.key !== key) pick = {key, ids: []};
  const rest = e => { const r = e.drawn.map(x => x.id); for (const id of pick.ids) { const i = r.indexOf(id); if (i < 0) return null; r.splice(i, 1); } return r; };
  const cand = node.edges.map((e, i) => ({e, i, rest: rest(e)})).filter(c => c.rest);
  const go = c => { clearPick(); push({type: 'draw', i: c.i, label: drawnText(c.e.drawn)}); };
  const names = new Map(node.edges.flatMap(e => e.drawn.map(x => [x.id, x.name])));
  const allIds = [...new Set(node.edges.flatMap(e => e.drawn.map(x => x.id)))];
  const possible = new Set(cand.flatMap(c => c.rest));
  const counts = [...new Set(node.edges.map(e => e.drawn.length))];
  const choose = id => { pick.ids.push(id); const left = node.edges.filter(e => rest(e)); if (left.length === 1) go({e: left[0], i: node.edges.indexOf(left[0])}); else rerender(); };
  const exact = cand.filter(c => !c.rest.length);
  return [h('div.lbl', '何を引きましたか？'),
    h('p.hint', (pick.ids.length ? `${pick.ids.length + 1}枚目は？（順は関係ありません）` : 'ゲームで引いた札を、1枚ずつ押してください（順は関係ありません）') + (counts.length === 1 && counts[0] > 1 ? `。全部で ${counts[0]} 枚です` : '')),
    pick.ids.length ? h('div.row.picked', {}, h('span', '選んだ札：' + pick.ids.map(id => names.get(id)).join('・')), h('button.mini', {onclick: () => { pick.ids.pop(); rerender(); }}, '1つ戻す')) : null,
    h('div.draws.chips', allIds.map(id => h('button.drawbtn', {disabled: !possible.has(id), title: possible.has(id) ? '' : 'もう選べません（選んだ札と一緒には引けない札です）', style: possible.has(id) ? {} : {opacity: '0.35'}, onclick: () => choose(id)}, pic('cards', id, names.get(id), 40), h('b', names.get(id))))),
    ...exact.map(c => h('button.wide', {onclick: () => go(c)}, (c.e.drawn.length ? `これで全部（${drawnText(c.e.drawn)}）` : 'ドロー札なし') + (exact.length > 1 && c.e.hand ? `　手札：${c.e.hand.map(x => x.name).join('・')}` : '')))];
}

const ALT_LABEL = R => R.criterion === 'max' ? '達成率最大なら' : `${R.criterion}%で良ければ`;
function altView(R, rerender) {
  const A = R.alt, b = A.best;
  const swap = () => {
    const {alt, ...main} = R;
    const own = ['kind', 'kindLabel', 'status', 'solver', 'scope', 'proven', 'reason', 'best', 'pMax', 'optimalityProven', 'horizonFree', 'meetsAlpha', 'natural', 'sameEval', 'tree', 'next', 'nextIcon', 'criterion', 'trials', 'stats', 'maxScore', 'notes'];
    const mainOwn = Object.fromEntries(own.map(k => [k, main[k]]));
    S.result = {...main, ...Object.fromEntries(own.map(k => [k, A[k]])), alt: mainOwn};
    S.play = {steps: []}; save(); rerender();
  };
  return h('div.altans', {},
    h('div.altline', {}, h('b', ALT_LABEL(A) + '：'), b ? `達成率 ${b.pText}・ドリンク ${num1(b.dNum)}本・手数 ${num1(b.aNum)}回` : '—', A.next && h('span.altnext', '・次の手 ' + A.next)),
    A.meetsAlpha === false && A.criterion !== 'max' && h('p.hint', isHorizonRestricted(A)
      ? `まだ ${A.criterion}% に届いていません（操作数上限内で見つかった中で一番よい手順）。`
      : `まだ ${A.criterion}% に届いていません（時間内に見つかった中で一番よい手順）。`),
    h('button', {onclick: swap}, 'こちらでプレイする'));
}

function makePhase(R, steps, rerender, mid) {
  making = true; makeErr = null; rerender();
  const path = playPath(R.tree, steps);
  turnEnd({setup: R.setup, target: R.target, calcSettings: R.calcSettings ?? null, path}, {
    done: st => {
      making = false; const old = R.phase || S.phase;
      S.history.unshift({at: Date.now(), deckId: old.deckId, label: mid ? 'プレイの途中から作る前の局面' : '次のターンを作る前の局面', phase: structuredClone(S.phase)}); S.history = S.history.slice(0, 30);
      S.phase = buildNextPhase(deck(), old, {...st, steps: steps.filter(x => x.type === 'act').length}, {mid});
      if (mid && R.canFollow && path.length) S.phase.carry.follow = {path, sig: phaseSig(S.phase), calcSettings: R.calcSettings ?? null};
      S.result = null; S.play = null; save();
      toast(mid ? 'ここからの局面を作りました' : '次のターンの局面を作りました'); rerender();
    },
    error: m => { making = false; makeErr = m; rerender(); }});
}

function details(R, kind, stName, stCls) {
  const b = R.best, T = R.table, n = R.natural;
  const rows = [...(T?.rows || []).map(r => ({...r, cur: R.criterion !== 'max' && r.alpha === R.criterion + '%'})),
    ...(R.criterion === 'max' && b ? [{alpha: '届く最大', best: b, next: R.next, cur: true}] : [])];
  const se = R.sameEval;
  return h('div.details', {},
    se && (se.root > 1 || se.altNodes > 0) && h('div.same', {},
      se.root > 1 && h('div', `今の局面で、同じ評価の手が ${se.root} 通りあります。`),
      se.altNodes > 0 && h('div', `同じ評価の別の手順があります（${se.altNodes} か所）。` + (R.extras?.length ? '' : '自然さで選ぶ場合は、設定で自然さにチェックを入れてください。'))),
    h('h3', '達成率ごとの比較'),
    h('table.tbl', {}, h('thead', h('tr', ['基準', '達成率', 'ドリンク', '操作', '次の手'].map(t => h('th', t)))),
      h('tbody', rows.map(r => h('tr', {class: r.cur ? 'cur' : ''}, h('td', r.alpha),
        ...(r.best ? [h('td.n', r.best.pText), h('td.n', num3(r.best.dNum)), h('td.n', num3(r.best.aNum)), h('td', r.next || '—')] : [h('td', {colSpan: 4}, '届きません')]))))),
    !T && h('p.hint', '比較表はありません（予算切れ・中止）。'),
    h('p.hint', `比べる順：${headOrder(R).replace(/・$/, '') || orderText(R.order)}。基準：${critText(R.criterion)}。`),
    b && h('p.hint', `正確な値：達成率 ${b.p}、ドリンク ${b.d}、操作 ${b.a}`),
    h('h3', '自然さ'),
    n && !n.error ? h('div', {},
      h('p.hint', R.extras?.length ? `自然さで選びました（${R.extras.map(k => EXTRA_NAME[k]).join('・')}）。` : '参考：選んだ手順の値です。自然さで選んだのではないので、自然さが最良とは限りません。'),
      h('table.tbl.narrow', {}, h('tbody', h('tr', h('th', '期待最終点'), h('td.n', fmt(Math.round(n.evNum)))), h('tr', h('th', '最低最終点'), h('td.n', fmt(n.floorNum))))))
      : h('p.hint', n?.error ? '自然さの値を計算できませんでした：' + n.error : '—'),
    h('h3', '答えの確かさ'),
    h('table.tbl.narrow', {}, h('tbody',
      h('tr', h('th', '種類'), h('td', h('span.status', {class: stCls}, stName))),
      (R.scope || (kind === 'restricted' && R.kindLabel)) && h('tr', h('th', '範囲'), h('td', R.scope || R.kindLabel)),
      R.proven && kind !== 'optimal' && h('tr', h('th', '証明できた範囲'), h('td', R.proven)),
      h('tr', h('th', '解いた部品'), h('td', R.solver)),
      R.solver === 'Hekaton Wasm' && !R.canFollow && h('tr', h('th', '続きの局面'), h('td', '続きの局面は都度 Wasm で計算し直します')),
      R.trials?.length ? h('tr', h('th', '試した順'), h('td', R.trials.join(' → '))) : null,
      h('tr', h('th', '調べた状態'), h('td.n', R.stats?.nodes ? fmt(R.stats.nodes) : '—')),
      h('tr', h('th', R.phase?.params?.currentScore > 0 ? '計算した目標（残り）' : '目標点'), h('td.n', fmt(R.target) + (R.phase?.params?.currentScore > 0 ? `（目標点 ${fmt(R.phase.params.target)} − いまのスコア ${fmt(R.phase.params.currentScore)}）` : ''))),
      h('tr', h('th', '版'), h('td', `計算 ${D.version.engine.commit || ''}・データ ${D.version.data.commit || ''}`)))));
}
