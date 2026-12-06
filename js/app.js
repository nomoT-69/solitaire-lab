import {openRestore, importAnswer, restoreFromShareHash} from './restore.js?v=1.26.0';
import {loadAll, D, syncCustomCards, CONTACT} from './data.js?v=1.26.0';
import {S, save, deck, restoreTrees, useSlot} from './store.js?v=1.26.0';
import {h, closePop, popover, toast, modalAlert, modalConfirm} from './ui.js?v=1.26.0';
import {copyReport, shareSetup} from './report.js?v=1.26.0';
import {renderDeck} from './deck.js?v=1.26.0';
import {renderTurn} from './turn.js?v=1.26.0';
import {renderSettings} from './settings.js?v=1.26.0';
import {renderCredits} from './credits.js?v=1.26.0';
import {renderCardSettings} from './cardsettings.js?v=1.26.0';
import {setRerender, RUN, cancelRun} from './run.js?v=1.26.0';

const MAIN = [
  ['turn', 'ソリティア', renderTurn],
  ['deck', 'デッキ', renderDeck],
];
const SUB = [['cards', '札の設定', renderCardSettings], ['settings', '設定', renderSettings], ['credits', 'クレジット', renderCredits]];
const TABS = [...MAIN, ...SUB];
const OLD = {phase: 'turn', result: 'turn', play: 'turn', ...(MAIN.some(t => t[0] === 'loop') ? {} : {loop: 'turn'})};
const app = document.getElementById('app');

const THEME_KEY = 'aegis.theme';
const osTheme = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
const curTheme = () => {
  const t = document.documentElement.dataset.theme;
  return (t === 'dark' || t === 'light') ? t : osTheme();
};
function toggleTheme() {
  const next = curTheme() === 'dark' ? 'light' : 'dark';
  const matchesOs = next === osTheme();
  const meta = document.querySelector('meta[name="color-scheme"]');
  try {
    if (matchesOs) localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, next);
  } catch {}
  if (matchesOs) { delete document.documentElement.dataset.theme; if (meta) meta.content = 'light dark'; }
  else { document.documentElement.dataset.theme = next; if (meta) meta.content = next; }
  render();
}
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
  if (!document.documentElement.dataset.theme) render();
});

function render() {
  closePop();
  const y = window.scrollY;
  if (OLD[S.ui.tab]) S.ui.tab = OLD[S.ui.tab];
  const tab = TABS.find(t => t[0] === S.ui.tab) || (deck() ? TABS[0] : MAIN[MAIN.length - 1]);
  if (tab[0] === 'turn' || tab[0] === 'loop') useSlot(tab[0] === 'loop' ? 'loop' : 'normal');
  const dk = deck();
  document.body.dataset.stance = S.phase?.params?.stance || 'preservation';
  const main = h('main', {class: 'page-' + tab[0]});
  const go = async k => {
    const sl = x => x === 'loop' ? 'loop' : x === 'turn' ? 'normal' : null;
    if (RUN.status === 'running' && sl(k) && sl(k) !== (S.ui.slot || 'normal')) {
      if (!(await modalConfirm('計算中です。タブを切り替えると計算をやめます。よいですか？', {title: '計算を中止しますか？', okLabel: '切り替える', danger: true}))) return;
      cancelRun();
    }
    S.ui.tab = k; save(); render(); window.scrollTo(0, 0);
  };
  const isDark = curTheme() === 'dark';
  app.replaceChildren(
    h('header', {}, h('div.brand', {title: '計算のしくみ：Aegis（Tecnai＋Javelin＋Tomahawk）'}, h('span.brand-bar', {'aria-hidden': 'true'}), 'Solitaire Lab'),
      globalThis.PC_MODE && h('span.pcbadge', {title: `計算はこの PC の Node で行います（メモリ ${globalThis.PC_MODE.mem}MiB・層の上限 ${globalThis.PC_MODE.caps.join(',')}）`}, 'PC で計算'),
      h('nav.tabs', {'aria-label': '画面切り替え'}, MAIN.map(([k, t]) => h('button', {class: k === tab[0] ? 'on' : '', onclick: () => go(k)}, t))),
      S.decks.length ? h('select.deckpick', {'aria-label': 'デッキ切り替え', title: 'デッキを切り替える', onchange: e => { S.deckId = e.target.value; save(); render(); }},
        S.decks.map(d => h('option', {value: d.id, selected: d.id === S.deckId}, 'デッキ：' + d.name))) : h('span.cur', 'デッキ未選択'),
      h('nav.subtabs', {},
        h('button.menu.themebtn', {'aria-label': '画面の明るさを切り替え', title: isDark ? 'ライト表示に切り替え' : 'ダーク表示に切り替え', onclick: toggleTheme}, isDark ? 'ライト表示' : 'ダーク表示'),
        h('button.menu', {onclick: e => popover(e.currentTarget, '', [
          {label: '概要（はじめての方へ）', onclick: () => window.open('manual/summary.html', '_blank', 'noopener')},
          {label: '使い方（詳細マニュアル）', onclick: () => window.open('manual/index.html', '_blank', 'noopener')},
          {label: '答えがおかしい？ 報告用の情報をコピー', onclick: copyReport},
          {label: 'この局面を URL で共有する', onclick: shareSetup},
          {label: `不具合・ご意見を送る（X ${CONTACT.name} の投稿へリプライ）`, onclick: () => window.open(CONTACT.url, '_blank', 'noopener')},
          {label: '匿名でご意見を送る（マシュマロ）', onclick: () => window.open(CONTACT.mshm, '_blank', 'noopener')},
          {label: '報告・ロガーから局面を戻す（貼り付け／ファイル）', onclick: () => openRestore(go)},
          {label: 'PC で計算した答えのファイルを読み込む', onclick: () => importAnswer(go)}])}, 'ヘルプ ▾'),
        h('button.menu', {class: SUB.some(([k]) => k === tab[0]) ? 'on' : '', onclick: e => popover(e.currentTarget, '', SUB.map(([k, t]) => ({label: t, disabled: k === tab[0], onclick: () => go(k)})))},
          (SUB.find(([k]) => k === tab[0])?.[1] || '設定') + ' ▾'))),
    main,
    h('footer', {}, `Solitaire Lab ${D.version.gui}・計算 ${D.version.engine.commit || ''}・データ gakumas-tools ${D.version.data.fetched} 取得・非公式のファンツール（営利目的ではありません）`));
  tab[2](main, render);
  window.scrollTo(0, y);
}

setRerender(render);
if (['localhost', '127.0.0.1'].includes(location.hostname)) { try { const r = await fetch('/__pc/ping'); if (r.ok) globalThis.PC_MODE = await r.json(); } catch {} }
try {
  await loadAll();
  syncCustomCards(S.calcSettings);
  await restoreTrees();
  let hashLoaded = false, hashErr = null;
  if (location.hash.startsWith('#s=')) {
    try {
      hashLoaded = restoreFromShareHash(location.hash);
      if (hashLoaded) history.replaceState(null, '', location.pathname + location.search);
    } catch (e) {
      hashErr = e;
    }
  }
  render();
  if (hashLoaded) toast('共有URLから局面を読み込みました');
  else if (hashErr) await modalAlert('共有URLを読み込めませんでした：' + (hashErr.message || hashErr), {title: '共有URLエラー'});
}
catch (e) { app.replaceChildren(h('div.panel', {}, h('h2', '読み込めませんでした'), h('pre', String(e.stack || e)),
  h('p', 'ファイルを直接開くと読み込めません。Web サーバー経由で開いてください（開発中はリポジトリの直下で node gui/serve.mjs）。'))); }
