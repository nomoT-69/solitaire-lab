export const STATUS = {
  optimal: ['最善（確定）', 'ok', 'すべての手順を調べ終えた、いちばん良い答えです。'],
  provisional: ['今のところの最善', 'warn', '時間内に見つけた一番よい答えです。値は正確ですが、もっと良い答えがあるかもしれません。'],
  restricted: ['絞った範囲の最良', 'warn', '操作数上限や、調べる手・状態を絞った範囲での一番よい答えです（操作数上限に達したときは「操作数上限内の最良」と表示）。値は正確ですが、範囲外にもっと良い答えがあるかもしれません。'],
  incomplete: ['答えが出ていません', 'err', '答えが出ていません（時間切れ・中止・エラー）。'],
};
export const isHorizonRestricted = R => Boolean(R && R.kind === 'restricted' && (R.horizonFree === false || (R.horizonFree == null && /操作数上限/.test(R.kindLabel || R.scope || ''))));
export function statusOf(R, kind = R?.kind) {
  if (kind === 'restricted' && isHorizonRestricted(R)) {
    return ['操作数上限内の最良', 'warn', '操作数上限（1回の計算でたどる手数の上限）に達した手順があるため、上限内の範囲で一番よい答えを表示しています。時間切れではありませんが、さらに長い手順にもっと良い答えがあるかもしれません。'];
  }
  return STATUS[kind] || STATUS.incomplete;
}
export const ORDER_NAME = {d: 'D（ドリンク）', p: 'P（達成率）', a: 'A（操作）'};
export const orderText = o => o.split('').map(c => ORDER_NAME[c]).join(' → ');
export const critText = c => c === 'max' ? '100%にできれば100%、できなければ届く最大の達成率' : `達成率 ${c}% 以上`;
const EXTRA_NAME = {ev: '期待最終点', floor: '最低最終点'};
const num3 = x => x === null || x === undefined ? '—' : (Math.round(x * 1000) / 1000).toLocaleString('ja-JP');
const frac = s => s && s.includes('/') ? `（${s}）` : '';

