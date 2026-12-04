import {createEngine} from '../talos/tecnai.mjs?v=1.24.0';
import {createHekaton, tecnaiSetup, W} from './engine.mjs?v=1.24.0';

export const REQUIRED_PROTOCOL = 2;
export const LEX_ORDERS = ['pda', 'dpa', 'dap', 'pa', 'pad'];
export const FRONTIER_CRITERIA = Object.freeze({'95': '19/20', '99': '99/100', '100': '1'});

const SCORE = 28;
const OPTIONAL = {prev: [12], dirT: [19], pT: [20], sT: [21], lT: [22], cardsUsed: [23], turnUsed: [24], fp: [25, 26, 27]};

function usedWords(K, mode) {
  const skip = new Set();
  if (mode !== 'all') for (const [f, ws] of Object.entries(OPTIONAL)) if (!K.includes(f)) for (const w of ws) skip.add(w);
  const use = [];
  for (let i = 0; i < SCORE; i++) if (!skip.has(i)) use.push(i);
  return use;
}

export function graphSpec(data, setup, keys = 'tecnai') {
  const F = createHekaton(data, setup);
  const E = createEngine(data, tecnaiSetup(setup)), K = E.stats().keyFields;
  if (W !== 29) throw Error('局面の語の数が想定と違います');
  const use = usedWords(K, keys);
  return F.exportSpec(K, use);
}

export function matchesLexObjective(opts) {
  return Boolean(opts) && LEX_ORDERS.includes(opts.order) && Array.isArray(opts.extras) && !opts.extras.length;
}

export function isMaxOnlyLex(opts) {
  return Boolean(opts) && opts.criterion === 'max' && !opts.both && !opts.loopTab && !opts.beyondGoal && matchesLexObjective(opts);
}

export function isFrontierObjective(opts) {
  return Boolean(opts) && Object.hasOwn(FRONTIER_CRITERIA, opts.criterion) && !opts.loopTab && !opts.beyondGoal && matchesLexObjective(opts);
}

export function missingCapabilities(spec, capabilities, extraRequired = []) {
  const caps = capabilities instanceof Set ? capabilities : new Set(Array.isArray(capabilities) ? capabilities : []);
  const req = [...extraRequired, ...(spec?.requiredCapabilities || [])];
  return req.filter(cap => !caps.has(cap));
}
