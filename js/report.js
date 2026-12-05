import {D, CONTACT} from './data.js?v=1.26.0-beta.4';
import {S, deck} from './store.js?v=1.26.0-beta.4';
import {buildSetup} from './setup.js?v=1.26.0-beta.4';
import {itemsFor} from './run.js?v=1.26.0-beta.4';
import {h} from './ui.js?v=1.26.0-beta.4';

export function reportText(note = '') {
  const dk = deck();
  let setup = null, target = null;
  try { if (dk && S.phase) ({setup, target} = buildSetup({deck: dk, phase: S.phase, cards: new Map(D.cards.map(c => [c.id, c])), items: itemsFor(dk)})); } catch {}
  const R = S.result;
  const o = {
    aegis: {gui: D.version.gui, engine: D.version.engine.commit, data: D.version.data.commit, images: !!D.images, browser: navigator.userAgent},
    note, settings: S.settings, calcSettings: S.calcSettings, setup, target,
    mode: {saveDrinks: !!S.phase?.params?.saveDrinks, beyondGoal: !!S.phase?.params?.beyondGoal},
    result: R && {...(R.extractError ? {extractError: R.extractError} : {}), ...(R.loop ? {loop: {p: R.loop.p, pMean: R.loop.pMean, randomShare: R.loop.randomShare, exactShare: R.loop.exactShare, source: R.loop.source, stage: R.loop.stage}} : {}), kind: R.kind, optimalityProven: R.optimalityProven, best: R.best && {p: R.best.p, d: R.best.d, a: R.best.a}, next: R.next, solver: R.solver, trials: R.trials, ms: R.ms, budgetSec: R.budgetSec, steps: S.play?.steps?.map(s => s.label)},
  };
  return '【Solitaire Lab 報告用】\n' + JSON.stringify(o);
}
function sendGuide(copied) {
  const go = url => window.open(url, '_blank', 'noopener');
  const dlg = h('dialog.restore', {},
    h('h3', copied ? '報告用の情報をコピーしました' : '報告用の情報をファイルに保存しました'),
    h('p', copied ? '下の送り先を開いて、貼り付けて（Ctrl＋V）送ってください。' : '保存したファイルを開いて中身をコピーし、下の送り先に貼り付けて送ってください。'),
    h('div.row', {}, h('button.pri', {onclick: () => go(CONTACT.url)}, `X の紹介の投稿にリプライする（${CONTACT.name}）`)),
    h('p.hint', '文字数の上限で入りきらないときは、何回かに分けてリプライしてください。必要なときは DM でもかまいません。'),
    h('div.row', {}, h('button', {onclick: () => { dlg.close(); dlg.remove(); }}, '閉じる')));
  document.body.append(dlg); dlg.showModal();
}
export async function copyReport() {
  const note = prompt('何がおかしかったか、ひとことあれば書いてください（なくてもよい）', '') ?? '';
  const t = reportText(note);
  try { await navigator.clipboard.writeText(t); sendGuide(true); }
  catch { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], {type: 'text/plain'})); a.download = 'aegis-report.txt'; a.click(); sendGuide(false); }
}
