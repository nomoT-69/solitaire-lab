import {tecnaiModel} from '../talos/tomahawk.mjs?v=1.24.0';
import {parse, toNum} from '../src/rational.mjs?v=1.24.0';
import {materialize, replayPolicy} from './lex-policy.mjs?v=1.24.0';

const ALPHA_LABEL = {'19/20': '95%', '99/100': '99%', '1': '100%'};

function fmtLex(v) {
  if (!v) return null;
  const {p, d, a} = v;
  return {p, d, a, pNum: toNum(parse(p)), dNum: toNum(parse(d)), aNum: toNum(parse(a))};
}

function verifyReplay(model, policy, best, playOnLost, playOnLostDrinks) {
  const replay = replayPolicy(model, policy, best, playOnLost);
  if (playOnLost && !playOnLostDrinks && replay.d !== best.d) {
    throw Error('EXTRACT_REPLAY_DRINKS');
  }
  return replay;
}

export function finishFrontier(
  data,
  setup,
  target,
  native,
  {
    maxOps = 24,
    alsoMax = true,
    playOnLost = true,
    playOnLostDrinks = false,
    solver = 'Hekaton Rust',
    start,
    tick,
  },
) {
  const model = {...tecnaiModel(data, setup, target, {canonicalOrder: true}), data};

  let maxPolicy = null;
  let maxReplay = null;
  if (alsoMax) {
    maxPolicy = materialize(model, native.maxPolicyPlan, maxOps, tick);
    maxReplay = verifyReplay(model, maxPolicy, native.maxBest, playOnLost, playOnLostDrinks);
  }

  let alphaPolicy = null;
  let alphaReplay = null;
  if (native.feasible && native.best) {
    if (native.alphaSameAsMax && maxPolicy) {
      alphaPolicy = maxPolicy;
      alphaReplay = maxReplay;
    } else {
      alphaPolicy = materialize(model, native.alphaPolicyPlan, maxOps, tick);
      alphaReplay = verifyReplay(model, alphaPolicy, native.best, playOnLost, playOnLostDrinks);
    }
  }
  tick();

  const rootActs = target > 0 ? model.choices(model.root) : [];
  const tableRows = (native.tableRows || []).map(row => {
    const best = fmtLex(row.best);
    let nextChoice = null;
    if (best && row.nextAction !== null && row.nextAction !== undefined) {
      const act = rootActs[row.nextAction];
      if (!act) throw Error('EXTRACT_TABLE_ACTION');
      nextChoice = act.raw ?? act;
    }
    return {
      alpha: ALPHA_LABEL[row.alpha] ?? row.alpha,
      alphaRat: row.alpha,
      best,
      nextChoice,
    };
  });

  const horizonFree = Boolean(native.horizonFree);
  const maxBest = fmtLex(native.maxBest);
  const best = fmtLex(native.best);
  return {
    model,
    result: {
      status: 'complete',
      solver,
      kind: horizonFree ? 'optimal' : 'restricted',
      kindLabel: horizonFree ? '最適（証明済み）' : '操作数上限内の最良',
      optimalityProven: horizonFree,
      horizonFree,
      alpha: native.alpha,
      feasible: Boolean(native.feasible),
      meetsAlpha: Boolean(native.feasible),
      pMaxWithinHorizon: native.pMaxWithinHorizon,
      scope: horizonFree ? '' : '操作数上限内の最良',
      best,
      extract: alphaPolicy ? () => alphaPolicy : null,
      policy: alphaPolicy,
      replay: alphaReplay,
      ...(alsoMax
        ? {
            maxResult: {
              best: maxBest,
              extract: () => maxPolicy,
              policy: maxPolicy,
              replay: maxReplay,
              solver,
            },
          }
        : {}),
      tableRows,
      stats: {...native.stats, elapsedMs: performance.now() - start},
    },
  };
}
