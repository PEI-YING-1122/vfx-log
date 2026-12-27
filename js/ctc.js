// 把辨識模型的輸出變成字。每個時間點對每個字有一個機率（P[t*C+c]，0 是空白）。
const DIG = { 0: '0OoQ〇○。Dの', 1: '1lIi|｜/丨!！', 2: '2Zzㄗ乙', 3: '3ヨ彐了ろ', 4: '4屮キA午ψ幺中', 5: '5Ss亍', 6: '6bGɓ', 7: '7ㄇ刀り)）ㄱη勹门つノ⺆冂ワヮnŋ', 8: '8&B日', 9: '9gqㄅ夕' };
const ALIAS = { ...DIG, E_: '', F: 'FfE下千', A: 'AaΑ人丛£Ą', B: 'Bb8ßВ房', C: 'CcСc(（〔[匚ㄈ<‹L', D: 'DdО', E: 'EeΕ巳F巨', P: 'PpРρ卩户尸', S: 'Ss5Ѕ$、', K: 'KkКk以くl化', m: 'mMnwh㎜爪', ':': ':：;；.。·,，=-、', '-': '-—–一~_－―.', '/': '/丨|1lI／丿,)', '.': '.。·,，:', '&': '&8、dU', a: 'a@α0o', b: 'b6', i: 'iI1l|Tíìī!jJ', n: 'nNhmrη', s: 'sS5$', c: 'c(', d: 'd' };
const SETS = { '#': '0123456789', '@': 'ABCD', '*': 'ABD', '~': 'abcd', '+': '123456789' }; // 樣板裡的代號

let IDX = null;
export function setChars(chars) { IDX = new Map(chars.map((c, i) => [c, i + 1])); IDX.chars = chars; }
// 樣板允許的每個字，各時間點的機率
function emission(P, T, C, syms) {
  const E = {};
  for (const s of syms) {
    const [main, ...more] = [...(ALIAS[s] || s)], ids = [IDX.get(s)].filter(x => x), alt = [main, ...more].map(c => IDX.get(c)).filter(x => x && x !== ids[0]), out = new Float64Array(T);
    for (let t = 0; t < T; t++) { let v = 0; for (const i of ids) v += P[t * C + i]; const w = /\d/.test(s) ? .5 : 1; for (const i of alt) v += w * P[t * C + i]; out[t] = v; }
    E[s] = out;
  }
  return E;
}
// 只在樣板允許的寫法裡找答案。回傳 [{ s, p }]：p 是在合法寫法裡佔的比例；abs 是這個答案和模型自己看到的差多少（越接近 0 越像）
export function decode(lg, templates, { beam = 60, top = 4 } = {}) {
  const { P, T, C } = lg, pri = templates.map(t => (Array.isArray(t) ? t[1] : 0)), tpl = templates.map(t => (Array.isArray(t) ? t[0] : t)).map(t => [...t].map(ch => (SETS[ch] ? [...SETS[ch]] : [ch]))), syms = new Set(tpl.flat(2)), sum = new Map();   if (!lg.blank) { lg.free = 0; lg.blank = new Float64Array(T); lg.em = {};  for (let t = 0; t < T; t++) { let m = 0; for (let c = 0; c < C; c++) { const v = P[t * C + c]; if (v > m) m = v; } lg.free += Math.log(m + 1e-9); lg.blank[t] = P[t * C] + 0.004; } }
  const { free, blank } = lg, E = lg.em; Object.assign(E, emission(P, T, C, [...syms].filter(s => !E[s]))); // 多出來的雜點當空白，但要扣分
  for (const [ti, pos] of tpl.entries()) {
    let cur = new Map([['', { b: 1, n: 0 }]]), scale = 0;
    for (let t = 0; t < T; t++) {
      const nx = new Map(), add = (k, f, v) => { if (!v) return; const o = nx.get(k); if (o) o[f] += v; else nx.set(k, { b: 0, n: 0, [f]: v }); };
      for (const [k, { b, n }] of cur) {
        add(k, 'b', (b + n) * blank[t]); const last = k[k.length - 1]; if (last) add(k, 'n', n * E[last][t]);
        if (k.length < pos.length) for (const s of pos[k.length]) add(k + s, 'n', (s === last ? b : b + n) * E[s][t]);
      }
      let l = [...nx].sort((x, y) => y[1].b + y[1].n - x[1].b - x[1].n); if (l.length > beam) l = l.slice(0, beam);
      let mx = 0; for (const [, v] of l) mx = Math.max(mx, v.b, v.n); for (const [, v] of l) { v.b /= mx || 1; v.n /= mx || 1; } scale += Math.log(mx || 1e-300); cur = new Map(l);
    }
    for (const [k, { b, n }] of cur) if (k.length === pos.length && b + n > 0) { const v = Math.log(b + n) + scale + pri[ti]; sum.set(k, sum.has(k) ? Math.max(sum.get(k), v) + Math.log1p(Math.exp(-Math.abs(sum.get(k) - v))) : v); }
  }
  const l = [...sum].sort((x, y) => y[1] - x[1]); if (!l.length) return [];
  const m = l[0][1], z = l.reduce((n, [, v]) => n + Math.exp(v - m), 0);
  return l.slice(0, top).map(([s, v]) => ({ s, p: Math.exp(v - m) / z, abs: (v - free) / Math.max(1, s.length) }));
}
// 一般文字：每個時間點取最高的。每個字帶把握程度和候選
export function greedy({ P, T, C }) {
  const out = []; let last = 0;
  for (let t = 0; t < T; t++) {
    let m = 0, b = P[t * C]; for (let c = 1; c < C; c++) if (P[t * C + c] > b) { b = P[t * C + c]; m = c; }
    if (m && m !== last) out.push({ c: IDX.chars[m - 1] ?? ' ', p: b, t });
    else if (m && m === last && b > out[out.length - 1].p) Object.assign(out[out.length - 1], { p: b, t });
    last = m;
  }
  for (const o of out) if (o.p < .9) { const l = []; for (let c = 1; c < C; c++) { const v = P[o.t * C + c]; if (v > .02) l.push([v, IDX.chars[c - 1]]); } o.alt = l.sort((x, y) => y[0] - x[0]).slice(0, 4).map(x => x[1]); }
  return out;
}
