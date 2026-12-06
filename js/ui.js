import {D, has, imgUrl} from './data.js?v=1.26.0';
import {S} from './store.js?v=1.26.0';

export function h(tag, attrs = {}, ...kids) {
  if (attrs === null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const [t0, ...cls] = tag.split('.');
  const [t, id] = t0.split('#');
  const el = document.createElement(t || 'div');
  if (id) el.id = id;
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && k !== 'list' && k !== 'type') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}

export function pic(kind, id, label, size = 56) {
  if (S.settings.images && has(kind, id)) return h('img.pic', {src: imgUrl(kind, id), alt: label, width: size, height: size, loading: 'lazy', draggable: false});
  return h('div.pic.noimg', {style: {width: size + 'px', height: size + 'px'}}, label.slice(0, size < 40 ? 2 : 6));
}

const TYPE_JA = {active: 'アクティブ', mental: 'メンタル', trouble: 'トラブル'};
const STANCE_JA = {strength: '強気', preservation: '温存', leisure: 'のんびり'};
const SIZES = {large: 80, medium: 66, small: 62};
export function cardTile(entry, {marks = [], draggable = false, onclick, size = 'medium', selected = false, count = 0, firstMove = false, quickZones = null} = {}) {
  const c = D.cardById.get(entry.id);
  const name = c ? c.name : '不明な札 ' + entry.id;
  const cust = entry.c11n && Object.values(entry.c11n).some(v => v > 0);
  const tip = [name, c && TYPE_JA[c.type], c?.stance && '指針：' + STANCE_JA[c.stance], entry.hif && 'HIF', cust && 'カスタマイズあり', c?.text].filter(Boolean).join('\n');
  const barParts = [];
  if (firstMove) barParts.push('▶ 1手目');
  else if (c?.stance) barParts.push(STANCE_JA[c.stance]);
  else if (c?.type === 'trouble') barParts.push('トラブル');
  else barParts.push('指針なし');
  if (entry.hif) barParts.push('HIF');
  if (cust) barParts.push('カスタム');
  const qBar = quickZones?.length
    ? h('div.quick-zones', {}, quickZones.map(([zk, zn, short, fn]) =>
        h('button.qz-btn', {type: 'button', title: zn + 'へ', 'aria-label': `${name}を${zn}へ移動`, onclick: e => { e.stopPropagation(); fn(zk); }}, short)))
    : null;
  const el = h('div.card', {class: ['sz-' + size, selected && 'sel', firstMove && 'first-move', c?.type === 'trouble' && 'trouble', c?.stance ? 'st-' + c.stance : 'st-none'].filter(Boolean).join(' '), title: tip,
    draggable, onclick, tabIndex: onclick ? 0 : null, 'data-uid': entry.uid},
    h('div.stbar', barParts.join(' · ')),
    h('div.picwrap', pic('cards', entry.id, name, SIZES[size] || 66),
      count > 1 && h('span.count', '×' + count),
      qBar),
    h('div.nm', name),
    marks.length ? h('div.marks', marks) : null);
  if (onclick) el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onclick(e); } });
  if (draggable) el.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', entry.uid); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
  if (draggable) el.addEventListener('dragend', () => el.classList.remove('dragging'));
  return el;
}

let pop = null, popOnClose = null;
export function closePop(user = false) { const cb = user ? popOnClose : null; popOnClose = null; pop?.remove(); pop = null; document.removeEventListener('keydown', popKey, true); cb?.(); }
function popKey(e) {
  if (!pop) return;
  if (e.key === 'Escape') { closePop(true); e.preventDefault(); return; }
  if (e.target.closest?.('input, select')) return;
  const b = pop.querySelector(`[data-key="${CSS.escape(e.key)}"]`);
  if (b && !b.disabled) { b.click(); e.preventDefault(); }
}
export function popover(anchor, title, items, {onclose = null} = {}) {
  closePop();
  popOnClose = onclose;
  const r = anchor.getBoundingClientRect();
  pop = h('div.pop', {}, title && h('div.pop-t', title),
    items.map(it => it instanceof Node ? it : h('button.pop-i', {class: it.cls, disabled: it.disabled, 'data-key': it.key, onclick: () => { closePop(); it.onclick(); }},
      it.key && h('kbd', it.key), it.label)));
  document.body.append(pop);
  const w = pop.offsetWidth, ht = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
  pop.style.top = (r.bottom + ht + 8 < window.innerHeight ? r.bottom + 4 : Math.max(8, r.top - ht - 4)) + window.scrollY + 'px';
  document.addEventListener('keydown', popKey, true);
}
document.addEventListener('mousedown', e => { if (pop && !pop.contains(e.target)) closePop(true); });

export function toast(msg) {
  const t = h('div.toast', {}, msg); document.body.append(t);
  setTimeout(() => t.classList.add('out'), 1800); setTimeout(() => t.remove(), 2300);
}

export const num = (label, value, onchange, {step = 1, min = null, max = null, hint = '', width = 7, hudKey = null} = {}) =>
  h('label.f', {}, h('span.fl', label), h('input', {type: 'number', inputmode: 'numeric', value: value ?? '', step, min, max, style: {width: width + 'em'}, 'data-hud-key': hudKey || null,
    onchange: e => onchange(e.target.value === '' ? null : Number(e.target.value))}), hint && h('span.hint', hint));

export const sel = (label, value, options, onchange, {hudKey = null} = {}) =>
  h('label.f', {}, label && h('span.fl', label), h('select', {'data-hud-key': hudKey || null, onchange: e => onchange(e.target.value)},
    options.map(([v, t]) => h('option', {value: v, selected: String(v) === String(value)}, t))));

export const fmt = n => n === null || n === undefined ? '—' : Number(n).toLocaleString('ja-JP');

let dlgSeq = 0;
export function attachDialogLightDismiss(dlg) {
  dlg.setAttribute('closedby', 'any');
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = e => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', e => { pressedOutside = outside(e); });
    dlg.addEventListener('pointerup', e => {
      if (pressedOutside && outside(e)) dlg.close('');
      pressedOutside = false;
    });
  }
  return dlg;
}

function legacyCopy(text) {
  const prev = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try { return document.execCommand('copy'); }
  catch { return false; }
  finally {
    field.remove();
    prev?.focus?.({preventScroll: true});
  }
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
  }
  return legacyCopy(text);
}

export function modalAlert(message, {title = 'お知らせ', okLabel = '閉じる'} = {}) {
  return new Promise(resolve => {
    const tid = 'sl-dlg-title-' + (++dlgSeq);
    const okBtn = h('button.pri', {type: 'submit', value: 'ok', autofocus: true}, okLabel);
    const dlg = attachDialogLightDismiss(h('dialog.modal-dlg', {'aria-labelledby': tid},
      h('h1', {id: tid}, title),
      h('p.dlg-msg', String(message ?? '')),
      h('form.dlg-actions', {method: 'dialog'}, okBtn)));
    dlg.addEventListener('close', () => {
      dlg.returnValue = '';
      dlg.remove();
      resolve();
    }, {once: true});
    document.body.append(dlg);
    dlg.showModal();
  });
}

export function modalConfirm(message, {title = '確認', okLabel = 'OK', cancelLabel = 'キャンセル', danger = false} = {}) {
  return new Promise(resolve => {
    const tid = 'sl-dlg-title-' + (++dlgSeq);
    const cancelBtn = h('button', {type: 'submit', value: 'cancel', autofocus: true}, cancelLabel);
    const okBtn = h('button', {type: 'submit', class: danger ? 'danger' : 'pri', value: 'ok'}, okLabel);
    const dlg = attachDialogLightDismiss(h('dialog.modal-dlg', {'aria-labelledby': tid},
      h('h1', {id: tid}, title),
      h('p.dlg-msg', String(message ?? '')),
      h('form.dlg-actions', {method: 'dialog'}, cancelBtn, okBtn)));
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      dlg.returnValue = '';
      dlg.remove();
      resolve(ok);
    }, {once: true});
    document.body.append(dlg);
    dlg.showModal();
  });
}

export function modalPrompt(message, defaultValue = '', {title = '入力', placeholder = '', okLabel = '決定', cancelLabel = 'キャンセル', inputType = 'text', validate = null} = {}) {
  return new Promise(resolve => {
    const tid = 'sl-dlg-title-' + (++dlgSeq);
    const inp = h('input', {type: inputType, value: defaultValue ?? '', placeholder, autofocus: true});
    const errEl = h('p.warnline', {role: 'alert', hidden: true});
    const form = h('form', {method: 'dialog'},
      h('label.dlg-field', {}, h('span.dlg-msg', String(message ?? '')), inp),
      errEl,
      h('div.dlg-actions', {},
        h('button', {type: 'button', onclick: () => dlg.close('cancel')}, cancelLabel),
        h('button.pri', {type: 'submit', value: 'ok'}, okLabel)));
    form.addEventListener('submit', e => {
      if (validate) {
        const msg = validate(inp.value);
        if (msg) {
          e.preventDefault();
          errEl.textContent = msg;
          errEl.hidden = false;
          inp.focus();
          return;
        }
      }
      dlg.returnValue = 'ok';
    });
    const dlg = attachDialogLightDismiss(h('dialog.modal-dlg', {'aria-labelledby': tid},
      h('h1', {id: tid}, title),
      form));
    dlg.addEventListener('close', () => {
      const res = dlg.returnValue === 'ok' ? inp.value : null;
      dlg.returnValue = '';
      dlg.remove();
      resolve(res);
    }, {once: true});
    document.body.append(dlg);
    dlg.showModal();
    if (defaultValue) inp.select?.();
  });
}

export const qtip = text => h('span.qtip', {'data-tip': text, tabIndex: 0, 'aria-label': text, role: 'note'}, '?');
let tipEl = null, tipFor = null;
function showTip(el) {
  if (tipFor === el) return; hideTip();
  tipEl = document.createElement('div'); tipEl.className = 'tipbox'; tipEl.textContent = el.dataset.tip; document.body.append(tipEl); tipFor = el;
  const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, hgt = tipEl.offsetHeight;
  let x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8), y = r.bottom + 6;
  if (y + hgt > innerHeight - 8) y = r.top - hgt - 6;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
}
function hideTip() { tipEl?.remove(); tipEl = null; tipFor = null; }
const tipOf = e => e.target?.closest?.('.qtip[data-tip]');
document.addEventListener('mouseover', e => { const el = tipOf(e); if (el) showTip(el); });
document.addEventListener('mouseout', e => { const el = tipOf(e); if (el && !el.contains(e.relatedTarget)) hideTip(); });
document.addEventListener('focusin', e => { const el = tipOf(e); if (el) showTip(el); });
document.addEventListener('focusout', e => { if (tipOf(e)) hideTip(); });
document.addEventListener('mousedown', e => { const el = tipOf(e); if (el) { e.preventDefault(); el.focus(); showTip(el); } }, true);
document.addEventListener('click', e => { const el = tipOf(e); if (el) { e.stopPropagation(); e.preventDefault(); showTip(el); } else hideTip(); }, true);
document.addEventListener('scroll', hideTip, true);
