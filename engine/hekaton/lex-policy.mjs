import {evalPolicyExact} from '../src/policy-eval.mjs?v=1.26.0-beta.4';

export function materialize(model, plan, maxOps, checkTime, continueAfterGoal = false, checkChoice = null) {
  const nodes = [], goals = new Map(), visited = new Map();
  let altNodes = 0, decisionNodes = 0;
  function walk(state, step, depth) {
    checkTime();
    const key = model.v6key(state);
    if (!continueAfterGoal && state.score >= model.target) {
      if (step !== null) throw Error('EXTRACT_GOAL');
      if (goals.has(key)) return goals.get(key);
      const id = nodes.length;
      goals.set(key, id);
      nodes.push({id, key, choice: null, edges: []});
      return id;
    }
    const decision = plan[step];
    if (!Number.isSafeInteger(step) || !decision) throw Error('EXTRACT_GRAPH');
    if (visited.has(step)) {
      const id = visited.get(step);
      if (nodes[id].key !== key) throw Error('EXTRACT_STATE');
      return id;
    }
    const acts = depth === maxOps ? [] : model.choices(state);
    if (acts.length !== decision.actions) throw Error('EXTRACT_ACTIONS');
    if (!continueAfterGoal && (!Number.isSafeInteger(decision.ties) || decision.ties < 1 || decision.ties > acts.length + 1)) {
      throw Error('EXTRACT_TIES');
    }
    const act = acts[decision.action];
    if (act && checkChoice) checkChoice(state, acts, decision);
    if (decision.action !== null && (!Number.isSafeInteger(decision.action) || !act)) throw Error('EXTRACT_ACTION');
    const id = nodes.length;
    const node = {id, key, choice: act?.raw ?? act ?? null, edges: []};
    if (!continueAfterGoal) node.sameEval = decision.ties;
    if (decision.lost) node.lost = true;
    visited.set(step, id);
    nodes.push(node);
    if (acts.length) {
      decisionNodes++;
      if (decision.ties > 1) altNodes++;
    }
    const branches = act ? model.branches(state, act) : [];
    if (branches.length !== decision.edges.length) throw Error('EXTRACT_COVERAGE');
    node.edges = branches.map((b, i) => {
      const [next, gain, n, d] = decision.edges[i];
      if (next !== null && !(Number.isSafeInteger(next) && next > step && next < plan.length)) throw Error('EXTRACT_EDGE');
      if (gain !== b.s.score - state.score || b.p.n !== BigInt(n) || b.p.d !== BigInt(d)) throw Error('EXTRACT_BRANCH');
      return {index: b.index, p: b.pFloat, key: model.v6key(b.s), drawn: [], next: walk(b.s, next, depth + 1)};
    });
    return id;
  }
  const root = walk(model.root, plan.length ? 0 : null, 0);
  if (visited.size !== plan.length) throw Error('EXTRACT_UNUSED');
  const policy = {version: 'gas-finite-dag-v1', root, nodes};
  if (!continueAfterGoal) policy.sameEval = {root: nodes[root].sameEval ?? null, altNodes, decisionNodes};
  return policy;
}

export function replayPolicy(model, policy, best, playOnLost) {
  const {p, d, a} = evalPolicyExact(model, policy);
  if (p !== best.p || (!playOnLost && (d !== best.d || a !== best.a))) throw Error('EXTRACT_REPLAY');
  return {p, d, a};
}
