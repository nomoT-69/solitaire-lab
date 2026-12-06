import {D, CONTACT} from './data.js?v=1.26.0';
import {S, deck} from './store.js?v=1.26.0';
import {buildSetup} from './setup.js?v=1.26.0';
import {itemsFor} from './run.js?v=1.26.0';
import {h, copyText, modalAlert, attachDialogLightDismiss} from './ui.js?v=1.26.0';
import {encodeShareHash, SHARE_HASH_MAX} from './restore.js?v=1.26.0';

export function reportText(note = '') {
  const dk = deck();
  let setup = null, target = null;
  try { if (dk && S.phase) ({setup, target} = buildSetup({deck: dk, phase: S.phase, cards: new Map(D.cards.map(c => [c.id, c])), items: itemsFor(dk)})); } catch {}
  const R = S.result;
  const o = {
    aegis: {
      gui: D.version.gui,
      engine: D.version.engine.commit,
      ...(D.version.engine?.wasmCommit ? {wasmCommit: D.version.engine.wasmCommit} : {}),
      ...(D.version.engine?.wasmSha256 ? {wasmSha256: D.version.engine.wasmSha256} : {}),
      data: D.version.data.commit,
      images: !!D.images,
      browser: navigator.userAgent,
    },
    note, settings: S.settings, calcSettings: S.calcSettings, setup, target,
    mode: {saveDrinks: !!S.phase?.params?.saveDrinks, beyondGoal: !!S.phase?.params?.beyondGoal},
    result: R && {...(R.extractError ? {extractError: R.extractError} : {}), ...(R.loop ? {loop: {p: R.loop.p, pMean: R.loop.pMean, randomShare: R.loop.randomShare, exactShare: R.loop.exactShare, source: R.loop.source, stage: R.loop.stage}} : {}), kind: R.kind, optimalityProven: R.optimalityProven, best: R.best && {p: R.best.p, d: R.best.d, a: R.best.a}, next: R.next, solver: R.solver, trials: R.trials, ms: R.ms, budgetSec: R.budgetSec, steps: S.play?.steps?.map(s => s.label)},
  };
  return '【Solitaire Lab 報告用】\n' + JSON.stringify(o);
}

function downloadText(text, filename) {
  const url = URL.createObjectURL(new Blob([text], {type: 'text/plain; charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function copyReport() {
  const titleId = 'sl-report-title';
  const go = url => window.open(url, '_blank', 'noopener');
  const noteInp = h('input', {type: 'text', placeholder: '例：2手目のスコアがゲームと違う（空欄でも可）', autofocus: true});
  const statusEl = h('p.dlg-status', {role: 'status'});
  let lastStatus = '';
  const setStatus = (msg, isErr = false) => {
    const out = msg === lastStatus ? msg + '\u00A0' : msg;
    lastStatus = msg;
    statusEl.className = isErr ? 'dlg-status err' : 'dlg-status';
    statusEl.textContent = out;
  };
  const closeDlg = () => { dlg.close(''); };
  const dlg = attachDialogLightDismiss(h('dialog.restore', {'aria-labelledby': titleId},
    h('h1', {id: titleId}, '報告用の情報をコピー'),
    h('label.dlg-field', {},
      h('span.dlg-msg', '何がおかしかったか、ひとことあれば書いてください（なくてもよい）'),
      noteInp),
    h('div.row.start', {},
      h('button.pri', {type: 'button', onclick: async () => {
        const text = reportText(noteInp.value);
        const ok = await copyText(text);
        if (ok) {
          setStatus('報告用の情報をコピーしました。下の送り先に貼り付けて（Ctrl＋V）送ってください。');
        } else {
          downloadText(text, 'aegis-report.txt');
          setStatus('クリップボードに書き込めなかったため、ファイル（aegis-report.txt）に保存しました。');
        }
      }}, '報告用の情報をコピー'),
      h('button', {type: 'button', onclick: () => {
        downloadText(reportText(noteInp.value), 'aegis-report.txt');
        setStatus('報告用の情報をファイル（aegis-report.txt）に保存しました。');
      }}, 'ファイルに保存')),
    statusEl,
    h('hr.dlg-sep'),
    h('p.dlg-msg', 'コピーしたら、下の送り先を開いて貼り付けて送ってください。'),
    h('div.row.start', {}, h('button.sec', {type: 'button', onclick: () => go(CONTACT.url)}, `X の紹介の投稿にリプライする（${CONTACT.name}）`)),
    h('p.hint', '文字数の上限で入りきらないときは、何回かに分けてリプライしてください。必要なときは DM でもかまいません。'),
    h('div.row', {}, h('button', {type: 'button', onclick: closeDlg}, '閉じる'))));
  dlg.addEventListener('close', () => { dlg.returnValue = ''; dlg.remove(); }, {once: true});
  document.body.append(dlg);
  dlg.showModal();
}

export async function shareSetup() {
  const dk = deck();
  if (!dk || !S.phase) {
    await modalAlert('共有する局面がありません。先にデッキと局面を用意してください。', {title: '局面を共有'});
    return;
  }
  let setup, target;
  try {
    ({setup, target} = buildSetup({deck: dk, phase: S.phase, cards: new Map(D.cards.map(c => [c.id, c])), items: itemsFor(dk)}));
  } catch (e) {
    await modalAlert('局面をまとめられませんでした：' + (e.message || e), {title: '局面を共有'});
    return;
  }
  const {hash, tooLarge, length} = encodeShareHash({
    setup,
    target,
    mode: {saveDrinks: !!S.phase?.params?.saveDrinks, beyondGoal: !!S.phase?.params?.beyondGoal},
  });
  const baseUrl = location.origin && location.origin !== 'null'
    ? `${location.origin}${location.pathname}${location.search}`
    : `${location.href.split('#')[0]}`;
  const shareUrl = baseUrl + hash;
  const titleId = 'sl-share-title';
  const statusEl = h('p.dlg-status', {role: 'status'});
  let lastStatus = '';
  const setStatus = (msg, isErr = false) => {
    const out = msg === lastStatus ? msg + '\u00A0' : msg;
    lastStatus = msg;
    statusEl.className = isErr ? 'dlg-status err' : 'dlg-status';
    statusEl.textContent = out;
  };
  const closeDlg = () => { dlg.close(''); };
  const bodyNodes = tooLarge
    ? [
        h('p.dlg-msg', `局面が大きいため URL 共有の上限（${SHARE_HASH_MAX.toLocaleString('ja-JP')} 文字、現在 ${length.toLocaleString('ja-JP')} 文字）を超えました。下のボタンからテキストをコピーするかファイルに保存して共有してください（「ヘルプ ▾ → 報告・ロガーから局面を戻す」で開けます）。`),
        h('div.row.start', {},
          h('button.pri', {type: 'button', autofocus: true, onclick: async () => {
            const text = reportText('');
            const ok = await copyText(text);
            if (ok) setStatus('局面テキストをコピーしました。');
            else { downloadText(text, 'solitaire-setup.txt'); setStatus('クリップボードに書き込めなかったためファイルに保存しました。'); }
          }}, 'テキストをコピー'),
          h('button', {type: 'button', onclick: () => {
            downloadText(reportText(''), 'solitaire-setup.txt');
            setStatus('ファイル（solitaire-setup.txt）に保存しました。');
          }}, 'ファイルに保存')),
      ]
    : [
        h('p.dlg-msg', 'この URL を開くと、現在のデッキと局面をそのまま読み込めます（個人情報は含みません）。'),
        h('label.dlg-field', {},
          h('span.hint', `共有 URL（${length.toLocaleString('ja-JP')} / ${SHARE_HASH_MAX.toLocaleString('ja-JP')} 文字）`),
          h('input', {type: 'text', value: shareUrl, readOnly: true, onclick: e => e.target.select()})),
        h('div.row.start', {},
          h('button.pri', {type: 'button', autofocus: true, onclick: async () => {
            const ok = await copyText(shareUrl);
            if (ok) setStatus('共有 URL をコピーしました。');
            else setStatus('コピーできませんでした。上の URL 欄を選んで手動でコピーしてください。', true);
          }}, '共有 URL をコピー'),
          h('button', {type: 'button', onclick: () => {
            downloadText(reportText(''), 'solitaire-setup.txt');
            setStatus('局面テキストをファイルに保存しました。');
          }}, 'テキストで保存')),
      ];
  const dlg = attachDialogLightDismiss(h('dialog.restore', {'aria-labelledby': titleId},
    h('h1', {id: titleId}, '局面を共有'),
    ...bodyNodes,
    statusEl,
    h('div.row', {}, h('button', {type: 'button', onclick: closeDlg}, '閉じる'))));
  dlg.addEventListener('close', () => { dlg.returnValue = ''; dlg.remove(); }, {once: true});
  document.body.append(dlg);
  dlg.showModal();
}
