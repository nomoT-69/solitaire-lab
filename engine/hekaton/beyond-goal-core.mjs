import {tecnaiModel} from '../talos/tomahawk.mjs?v=1.25.1';
import {evalPolicyExact} from '../src/policy-eval.mjs?v=1.25.1';
import {ZERO, R, add, mul, parse, str, toNum} from '../src/rational.mjs?v=1.25.1';
import {materialize} from './lex-policy.mjs?v=1.25.1';

export function finishBeyondGoal(data, setup, target, result, {maxOps = 24, legacyOrder = false, solver = 'Hekaton Rust', start, tick}) {
  const {best, policyPlan, stats} = result;
  const model = tecnaiModel(data, setup, target, {canonicalOrder: true});
  const checkChoice = legacyOrder ? (state, acts, decision) => {
    if (!decision.equalActions.length) return;
    const engine = model.engine;
    const selected = engine.canonAct(acts[decision.action].raw);
    const tied = new Set([selected, ...decision.equalActions.map(i => engine.canonAct(acts[i].raw))]);
    const first = engine.choices(state).find(a => tied.has(engine.canonAct(a)));
    if (engine.canonAct(first) !== selected) throw Error('HEKATON_UNSUPPORTED：点数を伸ばす同点手の順序');
  } : null;
  const policy = materialize(model, policyPlan, maxOps, tick, true, checkChoice);
  const replay = evalPolicyExact(model, policy);
  if (replay.p !== best.p || replay.ev !== best.ev || replay.floor !== best.floor) {
    throw Error('BEYOND_MISMATCH ' + JSON.stringify({native: best, replay: {p: replay.p, ev: replay.ev, floor: replay.floor}}));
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
      model.branches(state, action).forEach((b, i) => {
        value = add(value, mul(b.p, reachedScore(b.s, node.edges[i].next)));
      });
    }
    reached.set(id, value);
    return value;
  }
  const joint = replay.pRat.n ? reachedScore(model.root, policy.root) : null;
  const conditional = joint && R(joint.n * replay.pRat.d, joint.d * replay.pRat.n);
  tick();
  const {p, pNum, d, dNum, a, aNum, ev, floor} = replay;
  const exact = stats.horizonCut === 0;
  return {status: 'complete', kind: exact ? 'optimal' : 'restricted', optimalityProven: exact,
    horizonFree: exact,
    kindLabel: exact ? '最適（証明済み）' : '操作数上限内の最良',
    scope: exact ? '上限なしでも最適（操作数の上限で切った状態は0件）' :
      '操作数の上限の範囲での最適（上限で切った状態 ' + stats.horizonCut + ' 件）',
    objective: 'beyondGoal', solver,
    best: {p, pNum, d, dNum, a, aNum, ev, evNum: toNum(parse(ev)),
      floor, floorNum: Number(floor), evIfReached: conditional && str(conditional), evIfReachedNum: conditional && toNum(conditional)},
    extract: () => policy, model,
    stats: {...stats, policyNodes: policy.nodes.length, elapsedMs: performance.now() - start}};
}
