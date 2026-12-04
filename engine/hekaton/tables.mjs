const gcd = (a, b) => { while (b) { const t = a % b; a = b; b = t; } return a; };
export function q(n, d) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0) throw Error('HEKATON_OVERFLOW：確率の分数が決まった大きさ（2^53）を超えました');
  const g = gcd(n, d); return g === 1 ? [n, d] : [n / g, d / g];
}
export const ONE = [1, 1];
export const qmul = (a, b) => a[0] === 1 && a[1] === 1 ? b : b[0] === 1 && b[1] === 1 ? a : q(a[0] * b[0], a[1] * b[1]);
export const qadd = (a, b) => { const g = gcd(a[1], b[1]); return q(a[0] * (b[1] / g) + b[0] * (a[1] / g), a[1] / g * b[1]); };
const qdiv = (a, b) => q(a[0] * b[1], a[1] * b[0]);

const BASE = 0x100, C = String.fromCharCode;
const msOf = ids => ids.slice().sort((a, b) => a - b).map(i => C(BASE + i)).join('');
const msIds = z => { const a = []; for (let i = 0; i < z.length; i++) a.push(z.charCodeAt(i) - BASE); return a; };
function msAdd(z, ty) { const c = BASE + ty; let i = 0; while (i < z.length && z.charCodeAt(i) <= c) i++; return z.slice(0, i) + C(c) + z.slice(i); }
function msRuns(z, fn) { for (let i = 0; i < z.length;) { const c = z.charCodeAt(i); let j = i + 1; while (j < z.length && z.charCodeAt(j) === c) j++; fn(c - BASE, j - i, i); i = j; } }
const msCount = (z, ty) => { const c = BASE + ty; let n = 0; for (let i = 0; i < z.length; i++) if (z.charCodeAt(i) === c) n++; return n; };
const msDel = (z, ty) => { const i = z.indexOf(C(BASE + ty)); if (i < 0) throw Error('札がありません'); return z.slice(0, i) + z.slice(i + 1); };
const msMerge = (a, b) => !a ? b : !b ? a : msOf([...msIds(a), ...msIds(b)]);

export function createTables() {
  const beliefs = [], beliefIdx = new Map();
  const st = {buildMs: 0, drawBuilt: 0, insertBuilt: 0, starsBuilt: 0};
  const segKey = g => C(33 + g[0]) + g[1];
  const candKey = c => { let k = c.bag + '\x02'; for (let i = 0; i < c.segs.length; i++) k += (i ? '\x03' : '') + segKey(c.segs[i]); return k; };
  function canonCand(w, bag, segs) {
    if (bag.length && bag.charCodeAt(0) === bag.charCodeAt(bag.length - 1)) {
      const ty = bag.charCodeAt(0) - BASE;
      segs = segs.map(([s, f]) => { if (!s) return [0, f]; let z = f; for (let i = 0; i < s; i++) z = msAdd(z, ty); return [0, z]; });
      bag = '';
    }
    const out = [];
    for (const g of segs) {
      if (!g[0] && !g[1].length) continue;
      const last = out[out.length - 1];
      if (last) {
        if (!last[1].length && !g[1].length) { out[out.length - 1] = [last[0] + g[0], '']; continue; }
        if (!last[0] && !g[0] && last[1].charCodeAt(0) === last[1].charCodeAt(last[1].length - 1) && g[1].charCodeAt(0) === g[1].charCodeAt(g[1].length - 1) && last[1].charCodeAt(0) === g[1].charCodeAt(0)) {
          out[out.length - 1] = [0, last[1] + g[1]]; continue;
        }
      }
      out.push(g);
    }
    return {w, bag, segs: out};
  }
  function beliefOf(parts) {
    const m = new Map();
    for (const x of parts) {
      if (x.w[0] === 0) continue;
      const c = canonCand(x.w, x.bag, x.segs); const k = candKey(c); const o = m.get(k);
      if (o) o.w = qadd(o.w, c.w); else m.set(k, c);
    }
    if (!m.size) throw Error('PROBABILITY');
    let cands = [...m.entries()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    let key;
    if (cands.length === 1) { key = cands[0][0]; cands = [{...cands[0][1], w: ONE}]; }
    else {
      let tot = [0, 1]; for (const [, c] of cands) tot = qadd(tot, c.w);
      cands = cands.map(([k, c]) => ({w: qdiv(c.w, tot), bag: c.bag, segs: c.segs, k}));
      key = ''; for (const c of cands) key += c.w[0] + '/' + c.w[1] + '\x04' + c.k + '\x05';
    }
    let id = beliefIdx.get(key); if (id !== undefined) return id;
    id = beliefs.length;
    const c0 = cands[0]; let size = c0.bag.length; for (const g of c0.segs) size += g[1].length;
    let content = c0.bag; for (const g of c0.segs) content = msMerge(content, g[1]);
    for (const c of cands) {
      let z = c.bag; for (const g of c.segs) z = msMerge(z, g[1]);
      if (z !== content) throw Error('山札の中身が候補によって違います');
      let stars = 0; for (const g of c.segs) stars += g[0];
      if (stars !== c.bag.length) throw Error('山札の★と袋の数が違います');
    }
    beliefs.push({cands, size, content, draw: null, ins: new Map(), hold: new Map()}); beliefIdx.set(key, id);
    return id;
  }
  const timed = fn => { const t = performance.now(); try { return fn(); } finally { st.buildMs += performance.now() - t; } };
  const starIdx = new Map();
  function allStars(tys) {
    const z = msOf(tys); let id = starIdx.get(z);
    if (id === undefined) { id = timed(() => beliefOf([{w: ONE, bag: z, segs: [[z.length, '']]}])); starIdx.set(z, id); st.starsBuilt++; }
    return id;
  }
  const repSeg = (segs, j, ...rep) => { const a = segs.slice(0, j); for (const x of rep) a.push(x); for (let i = j + 1; i < segs.length; i++) a.push(segs[i]); return a; };
  function draw(bid) {
    const B = beliefs[bid]; if (B.draw) return B.draw;
    return timed(() => {
      const obs = new Map(); const push = (ty, part) => { let o = obs.get(ty); if (!o) { o = []; obs.set(ty, o); } o.push(part); };
      for (const c of B.cands) {
        const [s0, f0] = c.segs[0], m = s0 + f0.length;
        msRuns(f0, (ty, cnt, at) => push(ty, {w: qmul(c.w, q(cnt, m)), bag: c.bag, segs: repSeg(c.segs, 0, [s0, f0.slice(0, at) + f0.slice(at + 1)])}));
        if (s0 > 0) { const bn = c.bag.length; msRuns(c.bag, (ty, cnt, at) => push(ty, {w: qmul(c.w, q(s0 * cnt, m * bn)), bag: c.bag.slice(0, at) + c.bag.slice(at + 1), segs: repSeg(c.segs, 0, [s0 - 1, f0])})); }
      }
      const out = [];
      for (const [ty, parts] of obs) { let p = parts[0].w; for (let i = 1; i < parts.length; i++) p = qadd(p, parts[i].w); out.push({ty, p, deck: beliefOf(parts)}); }
      B.draw = out; st.drawBuilt++;
      return out;
    });
  }
  function insert(bid, ty) {
    const B = beliefs[bid]; let r = B.ins.get(ty); if (r !== undefined) return r;
    return timed(() => {
      const X = C(BASE + ty), n = B.size, parts = [];
      for (const c of B.cands) {
        if (!n) { parts.push({w: c.w, bag: c.bag, segs: [[0, X]]}); continue; }
        c.segs.forEach(([s, f], j) => {
          if (s > 0) parts.push({w: qmul(c.w, q(s, n)), bag: c.bag, segs: repSeg(c.segs, j, [s - 1, msAdd(f, ty)], [1, ''])});
          msRuns(f, (t2, cnt, at) => parts.push({w: qmul(c.w, q(cnt, n)), bag: c.bag, segs: repSeg(c.segs, j, [s, msAdd(f.slice(0, at) + f.slice(at + 1), ty)], [0, C(BASE + t2)])}));
        });
      }
      r = beliefOf(parts); B.ins.set(ty, r); st.insertBuilt++;
      return r;
    });
  }
  function hold(bid, ty) {
    const B = beliefs[bid]; let r = B.hold.get(ty); if (r !== undefined) return r;
    return timed(() => {
      const parts = [];
      for (const c of B.cands) {
        const nBag = msCount(c.bag, ty); let n = nBag, stars = 0;
        for (const [sj, fj] of c.segs) { stars += sj; n += msCount(fj, ty); }
        if (!n) throw Error('選んだ札が山札にありません');
        if (nBag) { const bag = msDel(c.bag, ty); c.segs.forEach(([sj, fj], j) => { if (sj > 0) parts.push({w: qmul(c.w, q(nBag * sj, n * stars)), bag, segs: repSeg(c.segs, j, [sj - 1, fj])}); }); }
        c.segs.forEach(([sj, fj], j) => { const k = msCount(fj, ty); if (k) parts.push({w: qmul(c.w, q(k, n)), bag: c.bag, segs: repSeg(c.segs, j, [sj, msDel(fj, ty)])}); });
      }
      r = beliefOf(parts); B.hold.set(ty, r); st.holdBuilt = (st.holdBuilt || 0) + 1;
      return r;
    });
  }
  const contentCounts = bid => { const out = []; msRuns(beliefs[bid].content, (ty, cnt) => out.push([ty, cnt])); return out; };
  const msDesc = (z, desc) => msIds(z).map(desc).sort();
  function canon(bid, desc) {
    return beliefs[bid].cands.map(c => [JSON.stringify([msDesc(c.bag, desc), c.segs.map(([n, f]) => [n, msDesc(f, desc)])]), c.w])
      .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(([k, w]) => [w[0], w[1], k]);
  }
  const exportBelief = bid => beliefs[bid].cands.map(c => [c.w[0], c.w[1], c.bag, c.segs]);
  const importBelief = x => beliefOf(x.map(([n, d, bag, segs]) => ({w: [n, d], bag, segs})));
  return {allStars, draw, insert, hold, contentCounts, canon, exportBelief, importBelief, count: () => beliefs.length, size: bid => beliefs[bid].size, cands: bid => beliefs[bid].cands.length, maxSegs: bid => Math.max(...beliefs[bid].cands.map(c => c.segs.length)),
    stats: () => ({beliefs: beliefs.length, ...st})};
}
