import {D, LIFE_TIMES} from './data.js?v=1.26.0';
import {S, save, uid, newDeck, newPhase} from './store.js?v=1.26.0';
import {buildSetup} from './setup.js?v=1.26.0';
import {itemsFor} from './run.js?v=1.26.0';
import {h, toast, modalAlert, attachDialogLightDismiss} from './ui.js?v=1.26.0';

export const LOGGER_BRIDGE_SCHEMA = 'solitaire.logger_bridge.v1';
export const SHARE_HASH_MAX = 4096;

const LOCAL_PATH_RE = /(?<![A-Za-z])[A-Za-z]:(?:\\|\/)|(?:\\|\/)(?:Users|home)(?:\\|\/)|file:\/\/|\\\\[^\\"\s]+\\|\/mnt\/[a-z]\/|~(?:\\|\/)|AppData(?:\\|\/)/i;
const PRIVATE_KEY_RE = /^(?:sourcePath|recordPath|localPath|filePath|inputPath|outputPath|fullPath|absPath|dirPath|rootPath|homeDir|userDir|username|userName|email|userEmail)$/i;
const PRIVATE_KEY_SUFFIX_RE = /(?:^|_)(?:source|record|local|file|input|output|full|abs|dir|root|home|user)[_-]?path$/i;
const LONG_BLOB_RE = /[A-Za-z0-9+/=]{400,}/;

export function findPrivateFieldIssue(value, rawText = '', {checkLongBlob = false} = {}) {
  if (rawText && LOCAL_PATH_RE.test(rawText)) return 'ローカルパスを含む文字列は読み込めません';
  const seen = new Set();
  const walk = v => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string') {
      if (LOCAL_PATH_RE.test(v)) return 'ローカルパスを含む値は読み込めません';
      if (checkLongBlob && LONG_BLOB_RE.test(v)) return '画像データなどの長い文字列は読み込めません';
      return null;
    }
    if (typeof v !== 'object' || seen.has(v)) return null;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) { const err = walk(item); if (err) return err; }
      return null;
    }
    for (const k of Object.keys(v)) {
      if (PRIVATE_KEY_RE.test(k) || PRIVATE_KEY_SUFFIX_RE.test(k)) {
        return `非公開項目「${k}」を含むデータは読み込めません`;
      }
      if (LOCAL_PATH_RE.test(k)) return 'ローカルパスを含む項目名は読み込めません';
      const err = walk(v[k]);
      if (err) return err;
    }
    return null;
  };
  return walk(value);
}

export function parseLoggerBridge(input, rawText = '') {
  const o = typeof input === 'string' ? (() => {
    rawText = input;
    try { return JSON.parse(input.trim()); }
    catch (err) { throw Error('JSON の形式が正しくありません：' + (err.message || err)); }
  })() : input;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error('JSON オブジェクトではありません');
  if (o.schema !== LOGGER_BRIDGE_SCHEMA) throw Error(`未対応の schema です（${LOGGER_BRIDGE_SCHEMA} が必要です）`);
  const privErr = findPrivateFieldIssue(o, rawText, {checkLongBlob: true});
  if (privErr) throw Error('プライバシー保護のため拒否しました：' + privErr);
  if (o.status === 'invalid' || o.status === 'unsupported') {
    const detail = Array.isArray(o.errors) && o.errors.length ? '：' + o.errors.join('／') : '';
    throw Error(`このロガー変換データは読み込めません（status=${o.status}${detail}）`);
  }
  if (!o.setup || typeof o.setup !== 'object' || Array.isArray(o.setup)) {
    throw Error('ロガー変換データに局面（setup）がありません');
  }
  return {...o, target: o.target ?? null};
}

export function parseReport(text) {
  const raw = String(text ?? '');
  const i = raw.indexOf('{');
  if (i < 0) throw Error('報告の文または JSON が見つかりません（「【Solitaire Lab 報告用】」または JSON 全体を貼ってください）');
  const slice = raw.slice(i).trim();
  let o;
  try { o = JSON.parse(slice); }
  catch (err) { throw Error('報告の文が途中で切れているか、JSON の形が違います（' + (err.message || err) + '）'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error('JSON オブジェクトではありません');
  if (o.schema === LOGGER_BRIDGE_SCHEMA) return parseLoggerBridge(o, slice);
  if (!o.setup) throw Error('報告に局面が入っていません（デッキか局面がないときにコピーした報告です）');
  return o;
}

export function phaseFromReport(o) {
  if (!D.cards.length) throw Error('札のデータを読み込み中です。少し待ってからもう一度どうぞ');
  const st = o.setup, cards = new Map(D.cards.map(c => [c.id, c]));
  const missing = [];
  const ts = new Date().toLocaleString('ja-JP', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'});
  const deckTitle = o.schema === LOGGER_BRIDGE_SCHEMA
    ? `ロガー T${o.turn ?? '?'} ${ts}`
    : o._share
      ? `共有局面 ${ts}`
      : '報告から ' + ts;
  const dk = newDeck(deckTitle);
  const P = newPhase(dk.id);
  const add = (spec, zone) => {
    const x = typeof spec === 'number' ? {id: spec} : spec;
    if (!cards.has(x.id)) missing.push(x.id);
    const en = {uid: uid(), id: x.id, c11n: {...(x.c11n || {})}, hif: !!x.hif};
    dk.cards.push(en);
    if (zone !== 'deck') P.zones[en.uid] = zone;
    const c = cards.get(x.id), a = {};
    let gs = x.g?.score || 0, gt = x.g?.scoreTimes || 0;
    if (c?.growth && x.grown !== 'full' && Array.isArray(x.limits)) {
      const lim = c.growth.limit || 1, n = Math.max(0, lim - x.limits[0]);
      a.grown = n; gs -= n * (c.growth.score || 0); gt -= n * (c.growth.times || 0);
    }
    if (c?.baseId === 849) { if (gt >= LIFE_TIMES) gt -= LIFE_TIMES; else en.life = false; }
    if (gs) a.score = gs; if (gt) a.times = gt;
    if (Object.keys(a).length) P.assume[en.uid] = a;
    return en;
  };
  for (const z of ['hand', 'deck', 'discard', 'removed']) for (const sp of st[z] || []) add(sp, z);
  for (const sp of st.held || []) { const en = add(sp, 'held'); P.held.push(en.uid); }
  dk.drinks = [...new Set(st.drinks || [])];
  P.drinksHeld = (st.drinks || []).slice();
  const pItemObjs = (st.pItems || []).map(x => typeof x === 'number' ? {id: x} : x).filter(x => x && Number.isInteger(x.id));
  dk.items = pItemObjs.map(x => x.id);
  const items = itemsFor(dk);
  for (const x of pItemObjs) {
    const slots = items.get(x.id)?.inputs?.filter(s => s.key === 'fired');
    const s = {counter: x.counter || 0, fired: []};
    if (slots && Array.isArray(x.limits)) s.fired = slots.map((sl, i) => Math.max(0, sl.max - (x.limits[i] ?? sl.max)));
    else if (Array.isArray(x.limits)) s.remaining = x.limits[0];
    P.itemState[x.id] = s;
  }
  P.registered = (st.registered || []).map(r => { const lim = cards.get(r.card)?.registers?.limit; const item = {card: r.card, counter: r.counter || 0, used: 0}; if (lim && Array.isArray(r.limits)) item.used = lim - r.limits[0]; return item; });
  const p = P.params;
  Object.assign(p, {cardUses: st.cardUses ?? 1, stance: st.stance || 'preservation', prevStance: st.prevStance || 'none', enthusiasm: st.enthusiasm || 0, enthusiasmBonus: st.enthusiasmBonus || 0,
    enthusiasmBuff: st.enthusiasmBuff ?? 1, scoreBuff: st.scoreBuff || 0, trial: st.trial ?? 1, turnsRemaining: st.turnsRemaining ?? 1,
    preservationTimes: st.preservationTimes || 0, strengthTimes: st.strengthTimes || 0, leisureTimes: st.leisureTimes || 0, directStanceTimes: st.stanceChangedByDirectEffectTimes || 0,
    drinkCap: st.drinkCap ?? null, nullifyCostCards: st.nullifyCostCards || 0, fullPowerCharge: st.fullPowerCharge ?? null, cumulativeFullPowerCharge: st.cumulativeFullPowerCharge ?? null,
    target: o.target ?? null, saveDrinks: !!o.mode?.saveDrinks, beyondGoal: !!o.mode?.beyondGoal});
  if (st.abilityUses) P.abilityUses = structuredClone(st.abilityUses);
  if (o.schema === LOGGER_BRIDGE_SCHEMA) {
    const warns = [...(Array.isArray(o.warnings) ? o.warnings : [])];
    if (Array.isArray(o.missingFields) && o.missingFields.length) {
      warns.push('未観測のため仮の値を入れた項目：' + o.missingFields.join('・'));
    }
    const notes = [...(Array.isArray(o.assumptions) ? o.assumptions : [])];
    if (warns.length || notes.length) P.carry = {mid: true, warns, notes};
  }
  return {dk, P, missing};
}

export function sameAsReport(o, dk, P) {
  try { const {setup, target} = buildSetup({deck: dk, phase: P, cards: new Map(D.cards.map(c => [c.id, c])), items: itemsFor(dk)}); return JSON.stringify(norm(setup)) === JSON.stringify(norm(o.setup)) && target === o.target; }
  catch { return false; }
}
const norm = s => JSON.parse(JSON.stringify(s), (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(token) {
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw Error('共有URLの形式が正しくありません');
  const pad = token.length % 4 === 0 ? '' : '='.repeat(4 - (token.length % 4));
  const bin = atob(token.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function encodeShareHash({setup, target = null, mode = {}}) {
  const payload = {
    v: 1,
    s: setup,
    ...(target != null ? {t: target} : {}),
    ...(mode.saveDrinks || mode.beyondGoal ? {m: {...(mode.saveDrinks ? {d: 1} : {}), ...(mode.beyondGoal ? {b: 1} : {})}} : {}),
  };
  const json = JSON.stringify(payload);
  const hash = '#s=' + bytesToBase64Url(new TextEncoder().encode(json));
  return {hash, tooLarge: hash.length > SHARE_HASH_MAX, length: hash.length};
}

export function decodeShareHash(hash) {
  const rawHash = String(hash ?? '');
  if (!rawHash.startsWith('#s=')) return null;
  const token = rawHash.slice(3);
  if (!token || token.length > 32768) throw Error('共有URLのデータが空か大きすぎます');
  let json;
  try { json = new TextDecoder('utf-8', {fatal: true}).decode(base64UrlToBytes(token)); }
  catch { throw Error('共有URLが壊れています（途中で切れている可能性があります）'); }
  let o;
  try { o = JSON.parse(json); }
  catch (err) { throw Error('共有URLの中身を読めませんでした：' + (err.message || err)); }
  const privErr = findPrivateFieldIssue(o, json);
  if (privErr) throw Error('プライバシー保護のため拒否しました：' + privErr);
  if (!o || typeof o !== 'object' || Array.isArray(o) || o.v !== 1 || !o.s || typeof o.s !== 'object' || Array.isArray(o.s)) {
    throw Error('未対応の共有URL形式です');
  }
  return {
    _share: true,
    setup: o.s,
    target: o.t ?? null,
    mode: {saveDrinks: !!o.m?.d, beyondGoal: !!o.m?.b},
  };
}

export function restoreFromShareHash(hash) {
  const o = decodeShareHash(hash);
  if (!o) return false;
  const {dk, P, missing} = phaseFromReport(o);
  if (missing.length) throw Error('このデータにない札があります（番号 ' + missing.join('・') + '）。データの版が違うかもしれません');
  if (S.phase) { S.history.unshift({at: Date.now(), deckId: S.phase.deckId, label: '共有URLを読み込む前の局面', phase: structuredClone(S.phase)}); S.history = S.history.slice(0, 30); }
  S.decks.push(dk); S.deckId = dk.id; S.phase = P; S.result = null; S.play = null; S.ui.tab = 'turn';
  save();
  return true;
}

export function openRestore(go) {
  const titleId = 'sl-restore-title';
  const ta = h('textarea.restoreta', {rows: 8, autofocus: true, placeholder: '【Solitaire Lab 報告用】{…} または solitaire.logger_bridge.v1 JSON を貼り付けてください'});
  const msg = h('p.hint', '「報告用の情報をコピー」の文、またはロガー変換 JSON（solitaire.logger_bridge.v1）を貼り付けるかファイルから選ぶと、新しいデッキと局面として作ります。今のデッキ・局面は残ります（設定は変えません）。');
  const err = h('p.warnline', {role: 'alert', hidden: true});
  const fileInp = h('input', {type: 'file', accept: '.json,.txt,application/json,text/plain', hidden: true, onchange: async e => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      ta.value = await f.text();
      err.hidden = true;
    } catch (ex) {
      err.textContent = 'ファイルを読めませんでした：' + (ex.message || ex);
      err.hidden = false;
    }
  }});
  const closeDlg = () => { dlg.close(''); };
  const dlg = attachDialogLightDismiss(h('dialog.restore', {'aria-labelledby': titleId},
    h('h1', {id: titleId}, '報告・ロガーから局面を戻す'), msg, ta, err,
    h('div.row', {},
      h('label.button', {}, 'JSON / テキストを選ぶ', fileInp),
      h('button.pri', {type: 'button', onclick: () => {
        try {
          const o = parseReport(ta.value);
          const {dk, P, missing} = phaseFromReport(o);
          if (missing.length) throw Error('このデータにない札があります（番号 ' + missing.join('・') + '）。データの版が違うかもしれません');
          const isBridge = o.schema === LOGGER_BRIDGE_SCHEMA;
          const ok = isBridge ? true : sameAsReport(o, dk, P);
          if (S.phase) { S.history.unshift({at: Date.now(), deckId: S.phase.deckId, label: isBridge ? 'ロガーから読み込む前の局面' : '報告から戻す前の局面', phase: structuredClone(S.phase)}); S.history = S.history.slice(0, 30); }
          S.decks.push(dk); S.deckId = dk.id; S.phase = P; S.result = null; S.play = null; save();
          closeDlg();
          const s = o.settings || {};
          toast(isBridge
            ? `ロガー（ターン ${o.turn ?? '?'}）から局面を読み込みました${o.missingFields?.length ? '（未観測項目あり・上の案内を確認してください）' : ''}`
            : ((ok ? '局面を戻しました' : '局面を戻しました（報告と少し違うところがあります。報告の版が古いのかもしれません）') + (s.budgetSec ? `。報告の予算は ${s.budgetSec}秒でした` : '')));
          go('turn');
        } catch (e) { err.textContent = e.message; err.hidden = false; }
      }}, '戻す'),
      h('button', {type: 'button', onclick: closeDlg}, 'やめる'))));
  dlg.addEventListener('close', () => { dlg.returnValue = ''; dlg.remove(); }, {once: true});
  document.body.append(dlg);
  dlg.showModal();
}

export function importAnswer(go) {
  const inp = h('input', {type: 'file', accept: '.json,application/json'});
  inp.onchange = async () => {
    try {
      const f = inp.files[0]; if (!f) return;
      const a = JSON.parse(await f.text());
      if (a.format !== 'solitaire-lab-answer' || !a.result || !a.report?.setup) throw Error('答えのファイルではありません（solve-report.mjs が作る ○○.answer.json を選んでください）');
      const {dk, P, missing} = phaseFromReport({setup: a.report.setup, target: a.report.target, mode: a.report.mode});
      if (missing.length) throw Error('このデータにない札があります（番号 ' + missing.join('・') + '）');
      if (S.phase) { S.history.unshift({at: Date.now(), deckId: S.phase.deckId, label: '答えのファイルを読み込む前の局面', phase: structuredClone(S.phase)}); S.history = S.history.slice(0, 30); }
      dk.name = 'PC の答え ' + dk.name.replace(/^報告から /, '');
      S.decks.push(dk); S.deckId = dk.id; S.phase = P;
      S.result = {...a.result, target: a.report.target, setup: a.report.setup, phase: structuredClone(P), budgetSec: a.sec, calcSettings: a.report.calcSettings ?? null, deckId: dk.id, at: Date.now(),
        imported: true, resumable: false, canFollow: false};
      S.play = null; save();
      toast(`PC で計算した答えを読み込みました（予算 ${a.sec}秒）`);
      go('turn');
    } catch (e) { await modalAlert('読み込めませんでした：' + e.message, {title: '読み込みエラー'}); }
  };
  inp.click();
}
