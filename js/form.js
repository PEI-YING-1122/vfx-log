// 讀紙本場記表：一頁影像 → 欄位。純函式，不碰畫面；辨識模型由外面傳進來（ocr-worker.js）。
// 座標一律用「標準頁」：寬 1091、高 1543，實際影像會先對齊再放大 S 倍。
import { decode, greedy } from './ctc.js';
import { toTrad } from './trad.js';
export const W = 1091, H = 1543, S = 1.6;
const HL = [[127, 3], [178, 2], [226, 2], [274, 2], [325, 2], [772, 2], [808, 1], [1426, 2], [1514, 4]], ROWS = [808, 885, 963, 1040, 1117, 1195, 1272, 1349, 1426], VL = [[47, 128, 1516, 3], [1067, 128, 1516, 3], [498, 325, 772, 1], [770, 325, 772, 1], [107, 772, 1426, 1], [227, 772, 1426, 1], [284, 772, 1426, 1], [348, 772, 1426, 1], [406, 772, 1426, 1]];
const LABELS = [[45, 36, 122, 62], [45, 88, 182, 114], [404, 80, 532, 110], [804, 84, 872, 114], [60, 142, 127, 170], [310, 143, 371, 168], [464, 142, 554, 170], [643, 142, 710, 170], [854, 142, 920, 170], [60, 192, 149, 220], [306, 192, 373, 220], [383, 196, 800, 220], [856, 194, 994, 220], [60, 240, 149, 267], [306, 240, 373, 267], [463, 240, 532, 267], [642, 240, 704, 267], [809, 240, 1042, 267], [60, 288, 170, 317], [306, 288, 415, 317], [511, 288, 600, 317], [612, 291, 812, 315], [556, 334, 712, 364], [866, 334, 990, 364], [511, 382, 606, 407], [511, 468, 626, 494], [511, 554, 569, 579], [511, 586, 588, 612], [511, 620, 569, 646], [788, 382, 1043, 432], [50, 776, 1066, 806], [58, 1434, 126, 1463]];
// 圈選的選項：[欄位, 值, x1, x2, y]
const OPT = [...[['超遠', 387, 421], ['遠', 448, 464], ['中', 489, 506], ['近', 531, 548], ['特', 573, 590], ['微', 615, 632], ['空', 657, 674], ['空拍', 699, 735], ['其他', 759, 794]].map(o => ['size', ...o, 207]), ['io', '內', 925, 942, 207], ['io', '外', 972, 990, 207], ['dn', '晨', 882, 899, 254], ['dn', '日', 930, 947, 254], ['dn', '昏', 975, 992, 254], ['dn', '夜', 1020, 1038, 254], ['cam', 'A', 615, 626, 302], ['cam', 'B', 651, 662, 302], ['cam', '空拍', 690, 725, 302], ['cam', '水底', 754, 790, 302], ['fxType', '修圖', 793, 829, 393], ['fxType', '修 Mark', 859, 925, 393], ['fxType', '鋼絲', 955, 991, 393], ['fxType', 'CG', 1020, 1039, 393], ['fxType', 'Key G', 792, 840, 420], ['fxType', 'Key B', 869, 917, 420], ['fxType', 'LED', 945, 984, 420], ['fxType', '其他', 1003, 1040, 420]];

const lum = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
const sat = (d, i) => Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);

/* ---------- 對齊：在一張圖裡找出每一頁表格的位置 ---------- */
// 回傳 [{ x, y, k }]：標準座標 (X,Y) 在圖上是 (x + X*k, y + Y*k)
export async function findPages({ data: d, width: w, height: h }, check = () => true) {
  const runs = [], min = w * .22;
  for (let y = 0; y < h; y++) { let s = -1, gap = 0; for (let x = 0; x <= w; x++) { const on = x < w && lum(d, (y * w + x) * 4) < 130; if (on) { if (s < 0) s = x; gap = 0; } else if (s >= 0 && (++gap > 3 || x === w)) { if (x - gap - s >= min) runs.push({ y, a: s, b: x - gap }); s = -1; } } }
  // 線的點：線上是黑的、兩旁是白的才算。兩旁都黑的是照片蓋住的地方，不算分也不扣分
  const L = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= w || y >= h ? 255 : lum(d, (y * w + x) * 4); };
  const pts = []; for (const [y] of HL) for (let x = 60; x < 1060; x += 25) pts.push([x, y, 0]); for (const [x, a, b] of VL) for (let y = a + 12; y < b - 8; y += 25) pts.push([x, y, 1]);
  const score = p => { let n = 0, m = 0; const g = Math.max(4, 6 * p.k); for (const [X, Y, v] of pts) { const x = p.x + X * p.k, y = p.y + Y * p.k, a = v ? L(x - g, y) : L(x, y - g), b = v ? L(x + g, y) : L(x, y + g); if (a < 190 && b < 190) continue; m++; if (Math.min(L(x, y), v ? L(x - 1, y) : L(x, y - 1), v ? L(x + 1, y) : L(x, y + 1)) < 150) n++; } p.m = m / pts.length; return m < pts.length * .3 ? 0 : n / m; };
  const cand = [];
  for (const r of runs) for (const Y of [127, 1514]) { const k = (r.b - r.a) / 1022; if (k * 1390 > h * 1.02) continue; const p = { x: r.a - 46 * k, y: r.y - Y * k, k }; if (p.y + 127 * k < -5 || p.y + 1514 * k > h + 5) continue; p.s = score(p); if (p.s > .25) cand.push(p); }
  const over = (a, b) => { const x = Math.min(a.x + 1067 * a.k, b.x + 1067 * b.k) - Math.max(a.x + 47 * a.k, b.x + 47 * b.k), y = Math.min(a.y + 1514 * a.k, b.y + 1514 * b.k) - Math.max(a.y + 127 * a.k, b.y + 127 * b.k); return x > 0 && y > 0 ? (x * y) / (1020 * 1387 * Math.min(a.k, b.k) ** 2) : 0; }; // 兩頁疊在一起的比例
  cand.sort((a, b) => b.s - a.s); const out = [], seen = [], near = (l, c, t) => l.some(p => Math.abs(p.x - c.x) < t * c.k && Math.abs(p.y - c.y) < t * c.k && Math.abs(p.k / c.k - 1) < .012);
  const fine = c => { let best = c; for (const st of [2, 1, .5]) for (let go = true; go;) { go = false; for (const [dx, dy, dk] of [[st, 0, 0], [-st, 0, 0], [0, st, 0], [0, -st, 0], [0, 0, st / 1000], [0, 0, -st / 1000]]) { const p = { x: best.x + dx, y: best.y + dy, k: best.k + dk }; p.s = score(p); if (p.s > best.s + 1e-6) { best = p; go = true; } } } return best; };
  for (const c of cand) if (seen.length < 40 && !near(seen, c, 8)) {
    seen.push(c); const best = fine(c);
    if (best.s > .55 && !near(out, best, 5)) out.push(best);
  }
  // 格線像不一定就是：貼上去的照片邊框也會像。一個一個看印刷的欄位名稱讀不讀得出來，讀得出來才算
  out.sort((a, b) => b.s - a.s); const good = [], tried = []; for (const p of out) { if (tried.length > 14) break; if (good.some(g => over(g, p) > .15)) continue; tried.push(p); if (await check(p)) good.push(p); }
  // 一張圖裡的幾頁大小都一樣：從找到的那一頁往左右、上下推，補找漏掉的
  for (let i = 0; i < good.length && i < 8; i++) for (const [sx, sy] of [[1066, 0], [-1066, 0], [0, 1543], [0, -1543]]) {
    const g = good[i]; let b = null; for (let e = -40; e <= 40; e += 4) for (let q = -12; q <= 12; q += 4) { const p = { x: g.x + (sx + (sx ? e : q)) * g.k, y: g.y + (sy + (sx ? q : e)) * g.k, k: g.k }; if (p.x < -60 * g.k || p.y < -130 * g.k || p.x + 1060 * g.k > w || p.y + 1500 * g.k > h) continue; p.s = score(p); if (!b || p.s > b.s) b = p; }
    if (b && b.s > .25 && !good.some(o => over(o, b) > .15)) { b = fine(b); if (b.s > .55 && !good.some(o => over(o, b) > .15) && await check(b)) good.push(b); }
  }
  return good.sort((a, b) => (Math.abs(a.y - b.y) > 300 * a.k ? a.y - b.y : a.x - b.x));
}

const NAMES = [[4, '場次'], [5, 'ISO'], [6, '開角度'], [7, '焦段'], [9, '劇中地'], [10, '畫面'], [13, '拍攝地'], [14, '色溫'], [16, 'FPS'], [20, '攝影機'], [22, '攝影機資訊'], [23, 'CG內容']];
// 對齊之後，印刷的欄位名稱要真的在那個位置。被照片蓋住的不算
export async function readsLabels(im, engine) {
  const bs = NAMES.map(([i, t]) => ({ b: LABELS[i], t })).filter(({ b }) => { let n = 0, m = 0; for (let y = b[1] * S; y < b[3] * S; y += 4) for (let x = b[0] * S; x < b[2] * S; x += 4) { m++; if (lum(im.data, (Math.round(y) * im.width + Math.round(x)) * 4) > 190) n++; } return n > m * .5; });
  if (bs.length < 4) return { ok: false, hit: 0, n: bs.length }; const r = await engine.rec(im, bs.map(({ b }) => ({ x1: (b[0] - 3) * S, y1: (b[1] - 1) * S, x2: (b[2] + 3) * S, y2: (b[3] + 1) * S })));
  const hit = r.filter((g, i) => { const s = greedy(g).map(o => toTrad(o.c)).join('').toUpperCase(), c = [...bs[i].t]; return c.filter(q => s.includes(q)).length >= c.length * .6; }).length;
  return { ok: hit >= 4 && hit >= bs.length * .55, hit, n: bs.length };
}

/* ---------- 清掉印刷的部分，只留手寫 ---------- */
export function clean({ data, width: w, height: h }) { // 標準頁放大 S 倍的影像
  const d = new Uint8ClampedArray(data), B = 8, bw = Math.ceil(w / B), bh = Math.ceil(h / B), dense = new Uint8Array(bw * bh);
  // 每條印刷線實際的位置：在預定位置上下（左右）找最黑、而且兩旁是白的那一條
  const at = (x, y) => lum(d, (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4), R = Math.round(5 * S);
  const seek = (pos, a, b, v, t) => { const c = Math.round(pos * S), g = Math.ceil(t * S / 2) + 5; let best = 0, bs = -1; const hit = new Float32Array(2 * R + 1); for (let o = -R; o <= R; o++) { let n = 0; for (let q = Math.round(a * S); q < b * S; q += 4) { const p = c + o; if ((v ? at(p - g, q) : at(q, p - g)) > 200 || (v ? at(p + g, q) : at(q, p + g)) > 200) n += 255 - (v ? at(p, q) : at(q, p)); } hit[o + R] = n; } for (let o = 1; o < 2 * R; o++) { const n = hit[o - 1] + hit[o] * 1.5 + hit[o + 1] - Math.abs(o - R) * 20; if (n > bs) { bs = n; best = o - R; } } return bs > (b - a) * S / 4 * 35 ? c + best : c; };
  const HP = [...HL, ...ROWS.slice(1, 8).map(y => [y, 1])].map(([y, t]) => [seek(y, 60, 1055, 0, t), t]), VP = VL.map(([x, a, b, t]) => [seek(x, a + 6, b - 6, 1, t), a, b, t]);
  const near = (v, a) => Math.abs(v - a) < 6, fr = { l: VP[0][0], r: VP[1][0], t: HP[0][0], b: HP[HL.length - 1][0] }, frame = (x, y) => near(x, fr.l) || near(x, fr.r) || near(y, fr.t) || near(y, fr.b); // 粗框線不算照片
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) { let n = 0, m = 0, f = 0; for (let y = by * B; y < Math.min(h, by * B + B); y += 2) for (let x = bx * B; x < Math.min(w, bx * B + B); x += 2) { const i = (y * w + x) * 4; m++; if (lum(d, i) < 215 || sat(d, i) > 60) { if (frame(x, y)) f++; else n++; } } dense[by * bw + bx] = n > m * .8 || (n && n + f > m * .9) ? 1 : 0; }
  // 照片：一大塊都不是白的
  const lab = new Int32Array(bw * bh), photos = []; let id = 0;
  for (let s = 0; s < dense.length; s++) if (dense[s] && !lab[s]) { id++; const q = [s]; lab[s] = id; let a = bw, b = 0, t = bh, e = 0; for (let j = 0; j < q.length; j++) { const p = q[j], x = p % bw, y = (p / bw) | 0; a = Math.min(a, x); b = Math.max(b, x); t = Math.min(t, y); e = Math.max(e, y); for (let dy = -2; dy < 3; dy++) for (let dx = -2; dx < 3; dx++) { if (x + dx < 0 || x + dx >= bw || y + dy < 0 || y + dy >= bh) continue; const n = p + dy * bw + dx; if (dense[n] && !lab[n]) { lab[n] = id; q.push(n); } } } if (b - a >= 7 && e - t >= 7 && q.length > 90) photos.push({ id, x1: a * B, y1: t * B, x2: (b + 1) * B, y2: (e + 1) * B, n: q.length }); }
  // 平面圖：貼上去的灰底板子（比浮水印深一點、顏色很平），中間常有白框。上面的圈、箭頭、代號都是圖
  const flat = new Uint8Array(bw * bh), seen = new Uint8Array(bw * bh), panels = [];
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) { let n = 0, m = 0; for (let y = by * B; y < Math.min(h, by * B + B); y += 2) for (let x = bx * B; x < Math.min(w, bx * B + B); x += 2) { const i = (y * w + x) * 4, l = lum(d, i); m++; if (l > 205 && l < 236 && sat(d, i) < 22) n++; } flat[by * bw + bx] = n > m * .85 ? 1 : 0; }
  for (let s = 0; s < flat.length; s++) if (flat[s] && !seen[s]) { const q = [s]; seen[s] = 1; let a = bw, b = 0, t = bh, e = 0; for (let j = 0; j < q.length; j++) { const p = q[j], x = p % bw, y = (p / bw) | 0; a = Math.min(a, x); b = Math.max(b, x); t = Math.min(t, y); e = Math.max(e, y); for (let dy = -2; dy < 3; dy++) for (let dx = -2; dx < 3; dx++) { if (x + dx < 0 || x + dx >= bw || y + dy < 0 || y + dy >= bh) continue; const n = p + dy * bw + dx; if (flat[n] && !seen[n]) { seen[n] = 1; q.push(n); } } } if (b - a >= 30 && e - t >= 10 && q.length > (b - a + e - t) * 1.6) panels.push({ x1: a * B / S, y1: t * B / S, x2: (b + 1) * B / S, y2: (e + 1) * B / S }); }
  const isP = new Set(photos.map(p => p.id)), mask = new Uint8Array(bw * bh);
  // 補滿照片裡的白色部分：同一塊的每一列、每一行從頭到尾
  // 照片裡白色的部分：左右（或上下）不遠的地方都是同一張照片，就補起來
  const fill = (n, m, at, set) => { for (let i = 0; i < n; i++) { let last = -99, id0 = 0; for (let j = 0; j < m; j++) { const v = lab[at(i, j)]; if (!isP.has(v)) continue; if (v === id0 && j - last > 1 && j - last <= 26) for (let k = last + 1; k < j; k++) set(at(i, k)); last = j; id0 = v; } } };
  const rowF = new Uint8Array(mask), colF = new Uint8Array(mask); fill(bh, bw, (y, x) => y * bw + x, i => { rowF[i] = 1; }); fill(bw, bh, (x, y) => y * bw + x, i => { colF[i] = 1; });
  for (let i = 0; i < mask.length; i++) mask[i] = isP.has(lab[i]) || (rowF[i] && colF[i]) ? 1 : 0;
  const big = new Uint8Array(mask); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (mask[y * bw + x]) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) if (bw > x + a && x + a >= 0 && y + b >= 0 && y + b < bh) big[(y + b) * bw + x + a] = 1;
  const white = i => { d[i] = d[i + 1] = d[i + 2] = 255; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; d[i + 3] = 255; if (big[((y / B) | 0) * bw + ((x / B) | 0)] || (lum(d, i) > 200 && sat(d, i) < 40)) white(i); }
  const ink = (x, y) => { if (x < 0 || y < 0 || x >= w || y >= h) return false; const i = (y * w + x) * 4; return lum(d, i) < 170 || sat(d, i) > 70; }, black = i => sat(d, i) < 60;
  // 擦掉印刷線。有筆畫穿過的地方，照線兩邊筆畫的位置（可以是斜的）接起來留著
  const erase = [], wipe = (c, t, from, to, v) => {
    const r = Math.ceil(t * S / 2) + 2, on = (q, o) => (v ? ink(c + o, q) : ink(q, c + o)), a = Math.round(from * S), b = Math.round(to * S), runs = o => { const l = []; let s = -1; for (let q = a; q <= b; q++) { const k = q < b && on(q, o); if (k && s < 0) s = q; if (!k && s >= 0) { if (q - s < 26) l.push([s, q - 1]); s = -1; } } return l; };
    const A = runs(-r - 1), B = runs(r + 1), keep = []; for (const p of A) for (const q of B) if (Math.abs(p[0] + p[1] - q[0] - q[1]) / 2 <= 9) keep.push([p, q]);
    for (let o = -r; o <= r; o++) { const f = (o + r + 1) / (2 * r + 2), seg = keep.map(([p, q]) => [p[0] + (q[0] - p[0]) * f - .5, p[1] + (q[1] - p[1]) * f + .5]); for (let q = a; q < b; q++) { if (seg.some(g => q >= g[0] && q <= g[1])) continue; const x = v ? c + o : q, y = v ? q : c + o, i = (y * w + x) * 4; if (x >= 0 && y >= 0 && x < w && y < h && black(i)) erase.push(i); } }
  };
  for (const [c, t] of HP) wipe(c, t, 44, 1070, 0);
  wipe(Math.round(368 * S), 1, 498, 1066, 0);
  for (const [c, a, b, t] of VP) wipe(c, t, a, b, 1);
  for (const i of erase) white(i);
  const noLab = new Uint8ClampedArray(d);
  for (const [a, b, c, e] of LABELS) for (let y = Math.round(b * S); y < e * S; y++) for (let x = Math.round(a * S); x < c * S; x++) { const i = (y * w + x) * 4; if (black(i)) { d[i] = d[i + 1] = d[i + 2] = 255; } }
  return { panels, img: { data: d, width: w, height: h }, withLabels: { data: noLab, width: w, height: h }, photos: photos.map(p => ({ x1: p.x1 / S, y1: p.y1 / S, x2: p.x2 / S, y2: p.y2 / S })), covered: (x, y) => !!big[((y * S / B) | 0) * bw + ((x * S / B) | 0)] };
}
const inkAt = (im, x, y) => { x = Math.round(x * S); y = Math.round(y * S); if (x < 0 || y < 0 || x >= im.width || y >= im.height) return false; const i = (y * im.width + x) * 4; return lum(im.data, i) < 170 || sat(im.data, i) > 70; };
const count = (im, x1, y1, x2, y2) => { let n = 0; for (let y = Math.round(y1 * S); y < y2 * S; y++) for (let x = Math.round(x1 * S); x < x2 * S; x++) { const i = (y * im.width + x) * 4; if (lum(im.data, i) < 170 || sat(im.data, i) > 70) n++; } return n / S / S; };

/* ---------- 圈選 ---------- */
// 在選項周圍找一個橢圓：沿著它走一圈，大部分地方都有筆畫，就是有圈。印刷字和格線蓋到的點不算
const GLYPH = OPT.map(o => [o[2] - 1, o[4] - 11, o[3] + 1, o[4] + 11]), SLASH = OPT.flatMap((o, i) => (OPT[i + 1]?.[4] === o[4] && OPT[i + 1][0] === o[0] ? [[(o[3] + OPT[i + 1][2]) / 2 - 7, o[4] - 11, (o[3] + OPT[i + 1][2]) / 2 + 7, o[4] + 11]] : []));
const COS = Array.from({ length: 40 }, (_, i) => [Math.cos(i * Math.PI / 20), Math.sin(i * Math.PI / 20)]);
function ellipse(im, x1, x2, y, big) {
  const X0 = Math.round(x1 - 34), Y0 = Math.round(y - 38), w = Math.round(x2 - x1) + 68, h = 76, on = new Uint8Array(w * h); // 0 沒有、1 有筆畫、2 不算
  const ink = (x, y) => im.ink[Math.round(y * S) * im.width + Math.round(x * S)];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const X = X0 + i, Y = Y0 + j; if ([...GLYPH, ...SLASH].some(g => X >= g[0] && X <= g[2] && Y >= g[1] && Y <= g[3]) || HL.some(l => Math.abs(l[0] - Y) < 3)) on[j * w + i] = 2; else for (let a = -2; a < 3 && !on[j * w + i]; a++) for (let b = -2; b < 3; b++) if (a * a + b * b < 6 && ink(X + a, Y + b)) { on[j * w + i] = 1; break; } }
  const cx0 = (x1 + x2) / 2, hw = (x2 - x1) / 2; let best = { s: 0, v: 0 };
  for (let cy = y - 8; cy <= y + 8; cy += 2) for (let cx = cx0 - 10; cx <= cx0 + 10; cx += 2) for (let rx = Math.max(10, hw + (big ? -4 : 1)); rx <= hw + 20; rx += 2) for (let ry = 12; ry <= 30; ry += 2) { let n = 0, k = 0, up = 0, dn = 0; for (const [c, q] of COS) { const i = Math.round(cx + c * rx - X0), j = Math.round(cy + q * ry - Y0); if (i < 0 || j < 0 || i >= w || j >= h) { n++; continue; } const v = on[j * w + i]; if (v === 2) continue; n++; if (v) { k++; if (q < -.3) up++; if (q > .3) dn++; } } if (n >= 18 && up >= 3 && dn >= 3 && k / n > best.s) best = { s: k / n, v: n, cx, cy, rx, ry }; }
  return best;
}
function circles(im0, covered) {
  // 只留下大小像圈的筆畫：長線、大框、大字不算
  const im = { data: new Uint8ClampedArray(im0.data), width: im0.width, height: im0.height, ink: new Uint8Array(im0.width * im0.height) };
  for (const [a, b, c, e] of [...GLYPH, ...SLASH]) for (let y = Math.round(b * S); y <= e * S; y++) for (let x = Math.round(a * S); x <= c * S; x++) { const i = (y * im.width + x) * 4; if (sat(im.data, i) < 60) im.data[i] = im.data[i + 1] = im.data[i + 2] = 255; }
  for (const s of strokes(im, 360, 150, 1088, 470)) if (s.x2 - s.x1 <= 100 && s.y2 - s.y1 <= 62) for (const p of s.px) im.ink[p] = 1;
  const out = OPT.map(([f, v, x1, x2, y]) => { const cx = (x1 + x2) / 2; if (covered(cx, y) || covered(x1, y - 8) || covered(x2, y + 8)) return { f, v, hid: true }; const e = ellipse(im, x1, x2, y); return { f, v, s: e.s, on: e.s >= .8 ? 2 : e.s >= .62 ? 1 : 0 }; });
  const a = out.find(o => o.f === 'cam' && o.v === 'A'), b = out.find(o => o.f === 'cam' && o.v === 'B'); // A／B 一起圈
  if (!a.hid && !b.hid) { const e = ellipse(im, 615, 662, 302, true), on = e.s >= .8 ? 2 : e.s >= .62 ? 1 : 0; if (on && e.s > Math.max(a.s, b.s) - .05) { a.on = b.on = Math.max(on, a.on && b.on ? 2 : 0); a.s2 = e.s; } }
  // 隔壁兩個都像：只有最像的那個算數，除非各自都很清楚
  return out;
}

/* ---------- 讀 ---------- */
// 卡號寫 A049、A0049 或 A0111；檔號可以寫連號 C001-3、C009-10
const CARD_T = ['*0##', '*0###', ['*1##', -1]], ONE_T = ['C0##', 'C1##', 'C2##'], CLIP_T = [...ONE_T, 'C0##-#', 'C0##-##', 'C1##-##', ['C##-##', -2]], BOTH_T = ['*0##', '*0###'].flatMap(a => ONE_T.map(b => a + b));
export const clipOf = s => { const m = /^C(\d+)(?:-C?(\d+))?$/.exec(s); if (!m) return s; const a = m[1].padStart(3, '0').slice(-3), b = m[2] && a.slice(0, 3 - Math.min(3, m[2].length)) + m[2].slice(-3); return b ? `C${a}-C${b}` : `C${a}`; }; // C001-3 → C001-C003
const clipOk = v => { const m = /^C(\d+)(?:-C(\d+))?$/.exec(v); return !m || !m[2] || (+m[2] > +m[1] && m[2] - m[1] < 20); };
const SCENE_T = ['EP##-S##', ['EP##-##', -3], ['EP##-S#', -2], 'EP##-S##-#', 'EP##-S##-##', 'EP##-S##-#~', 'EP##-S##-##~', 'EP##-S##-##~~', 'EP##-S##-#&#', 'EP##-S##-ins', ['EP##-S##-ns', -1], 'EP##-S##-', ['S##', -3], ['S##-#', -3], ['S##-##', -3]];
const cam = t => { const m = t.match(/^([A-D])[:.-]/); return m ? m[1] : ''; };
const NUM = { iso: { t: ['+00', '+000', '+0000', '+#0', '+#00'], ok: s => ['100', '160', '200', '250', '320', '400', '500', '640', '800', '1000', '1250', '1280', '1600', '2000', '2500', '3200', '4000', '5000', '6400', '12800'].includes(s) }, shutter: { t: ['##', '+##', '+##.#'], ok: s => +s >= 11 && +s <= 360 }, focal: { t: ['+#', '+##', '+#mm', '+##mm', '+#m', '+##m', '+#-##', '+#-+##', '+#-##mm', '+#-+##mm'], ok: s => { const [a, b] = s.split('-').map(Number); return a >= 8 && a <= 400 && (b === undefined || (b > a && b <= 400)); } }, wb: { t: ['+###K', '+###', '1####K', '1####'], ok: s => +s >= 2000 && +s <= 15000 && s.endsWith('0') && (+s < 10000 || s.endsWith('00')) }, res: { t: ['#.#K', '#.#', '#K'], ok: s => ['2', '2.8', '3.2', '3.4', '3.8', '4', '4.3', '4.5', '4.6', '5.7', '6', '8', '8.6'].includes(s) }, fps: { t: ['##', '+##'], ok: s => +s >= 6 && +s <= 240 } };


// 門檻：p 是第一名在合法寫法裡佔多少，abs 是和「看到的樣子」差多少。兩個都過才直接填，否則只當候選
const SURE = { p: .9, abs: -.55 };
const N0 = ['', '①', '②', '③', '④'], VOC = { mo: ['mo&現場'], cg: ['CG環境', '威亞'].flatMap(w => N0.map(n => n + w)), cam: ['手持', '搖臂', '搖臂+推軌', '腳架', '腳架P/T', '威亞'].flatMap(w => ['Acam', 'Bcam'].flatMap(c => [`${c}:${w}`, `${c}${w}`])), side: ['有側錄mo', '有側錄現場', '有側錄mo&現場', '側錄mo', '側錄現場', '側錄mo&現場', '有錄mo'], ball: ['光球色板', '光球色版', '光球色卡', '有光球,色板', '有光球色板', '光球', '色板'] };
const box = l => ({ x1: Math.min(...l.map(b => b.x1)), y1: Math.min(...l.map(b => b.y1)), x2: Math.max(...l.map(b => b.x2)), y2: Math.max(...l.map(b => b.y2)) });
// 同一行的幾塊合成一塊：上下重疊一半以上、左右靠得近
function rowsOf(l, gap = 70) {
  const out = []; for (const b of [...l].sort((a, c) => a.cy - c.cy)) { const r = out.find(r => { const o = box(r), ov = Math.min(o.y2, b.y2) - Math.max(o.y1, b.y1); return ov > .5 * Math.min(o.y2 - o.y1, b.y2 - b.y1) && b.x1 - o.x2 < gap && o.x1 - b.x2 < gap; }); if (r) r.push(b); else out.push([b]); }
  return out.map(r => r.sort((a, b) => a.x1 - b.x1));
}
// 筆的顏色：黑、紅、橘黃、其他。不同色的筆畫碰在一起也算兩筆
function tint(d, i) { const r = d[i], g = d[i + 1], b = d[i + 2], M = Math.max(r, g, b), c = M - Math.min(r, g, b); if (c < 50) return 0; const h = M === r ? (g - b) / c * 60 : M === g ? 120 + (b - r) / c * 60 : 240 + (r - g) / c * 60; return h < 17 && h > -30 ? 1 : h > 0 && h < 75 ? 2 : 3; }
// 上下兩行的字黏在一起：從筆畫最少的地方切開
function cutTall(im, s) {
  const h = s.y2 - s.y1; if (h <= 44) return [s]; const y0 = Math.round(s.y1 * S), n = new Uint32Array(Math.round(h * S) + 2); for (const p of s.px) n[((p / im.width) | 0) - y0]++;
  let k = 0, m = 1e9; for (let i = Math.round(n.length * .32); i < n.length * .72; i++) if (n[i] < m) { m = n[i]; k = i; }
  return [s.px.filter(p => ((p / im.width) | 0) - y0 <= k), s.px.filter(p => ((p / im.width) | 0) - y0 > k)].filter(q => q.length > 8).map(q => { const x = q.map(p => p % im.width), y = q.map(p => (p / im.width) | 0); return { x1: Math.min(...x) / S, y1: Math.min(...y) / S, x2: (Math.max(...x) + 1) / S, y2: (Math.max(...y) + 1) / S, n: q.length / S / S, px: q }; });
}
// 一塊一塊相連的筆畫（標準座標）
function strokes(im, x1, y1, x2, y2) {
  const X = Math.round(x1 * S), Y = Math.round(y1 * S), w = Math.round((x2 - x1) * S), h = Math.round((y2 - y1) * S), on = new Uint8Array(w * h), hue = new Uint8Array(w * h), out = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = ((y + Y) * im.width + x + X) * 4; if (lum(im.data, i) < 180 || sat(im.data, i) > 60) { on[y * w + x] = 1; hue[y * w + x] = tint(im.data, i); } }
  for (let s = 0; s < on.length; s++) if (on[s] === 1) { on[s] = 2; const q = [s]; let a = w, b = 0, t = h, e = 0, tip = 0; for (let j = 0; j < q.length; j++) { const p = q[j], x = p % w, y = (p / w) | 0; if (x < a) a = x; if (x > b) b = x; if (y < t) t = y; if (y > e) { e = y; tip = x; } for (let dy = -2; dy < 3; dy++) for (let dx = -2; dx < 3; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < w && ny < h && on[ny * w + nx] === 1 && hue[ny * w + nx] === hue[p]) { on[ny * w + nx] = 2; q.push(ny * w + nx); } } } out.push({ x1: (a + X) / S, y1: (t + Y) / S, x2: (b + X + 1) / S, y2: (e + Y + 1) / S, tip: (tip + X) / S, n: q.length / S / S, px: q.map(p => ((p / w) | 0) * im.width + Y * im.width + (p % w) + X) }); }
  return out;
}
const mid = l => { const v = [...l].sort((a, b) => a - b); return v[v.length >> 1]; };
// 一格裡的筆畫分成一行一行。寫歪、寫高的字也算同一行，只要和行裡最近的那一筆高度差不多
function lines(st) {
  st = st.filter(s => s.n > 3); if (!st.length) return [];
  const h0 = mid(st.filter(s => s.y2 - s.y1 > 9).map(s => s.y2 - s.y1)) || 12, tall = st.filter(s => s.y2 - s.y1 >= h0 * .55).sort((a, b) => a.x1 - b.x1), out = [];
  for (const s of tall) { let best = null, bd = 1e9; for (const l of out) { const e = l[l.length - 1], ov = Math.min(s.y2, e.y2) - Math.max(s.y1, e.y1), d = Math.abs((s.y1 + s.y2) - (e.y1 + e.y2)) / 2; if (ov > .35 * Math.min(s.y2 - s.y1, e.y2 - e.y1) && d < bd) { bd = d; best = l; } } if (best) best.push(s); else out.push([s]); }
  for (const s of st) if (!tall.includes(s)) { const y = (s.y1 + s.y2) / 2, x = (s.x1 + s.x2) / 2; let best = null, bd = h0 * 1.1; for (const l of out) { const e = l.reduce((m, q) => (Math.abs((q.x1 + q.x2) / 2 - x) < Math.abs((m.x1 + m.x2) / 2 - x) ? q : m)), d = Math.max(0, e.y1 - y, y - e.y2) + Math.max(0, e.x1 - x - 30, x - e.x2 - 30); if (d < bd) { bd = d; best = l; } } if (best) best.push(s); }
  return out.map(l => l.sort((a, b) => a.x1 - b.x1)).sort((a, b) => box(a).y1 + box(a).y2 - box(b).y1 - box(b).y2);
}
// 把一行的筆畫單獨畫到白紙上：旁邊的格線、圈、別行的字都不會混進來；寫歪的拉平
function compose(im, st, flat) {
  const b = box(st), h0 = mid(st.map(s => s.y2 - s.y1)) || 1; let ref = null; const dy = st.map(s => { if (!flat) return 0; const c = (s.y1 + s.y2) / 2, big = s.y2 - s.y1 >= h0 * .6; if (big || ref == null) { if (big) ref = c; return -c; } return -ref; });
  const y0 = Math.min(...st.map((s, i) => s.y1 + dy[i])), y1 = Math.max(...st.map((s, i) => s.y2 + dy[i])), pad = 4, w = Math.ceil((b.x2 - b.x1 + pad * 2) * S) + 2, h = Math.ceil((y1 - y0 + pad * 2) * S) + 2, d = new Uint8ClampedArray(w * h * 4).fill(255), W0 = im.width;
  st.forEach((s, i) => { const oy = Math.round((dy[i] - y0 + pad) * S), ox = Math.round((pad - b.x1) * S); for (const p of s.px) for (let a = -1; a < 2; a++) for (let c = -1; c < 2; c++) { const X = (p % W0) + a, Y = ((p / W0) | 0) + c; if (X < 0 || X >= W0) continue; const k = (Y * W0 + X) * 4, t = ((Y + oy) * w + X + ox) * 4; if (X + ox < 0 || X + ox >= w || t < 0 || t >= d.length) continue; if (lum(im.data, k) < (d[t] * 77 + d[t + 1] * 150 + d[t + 2] * 29) >> 8) { d[t] = im.data[k]; d[t + 1] = im.data[k + 1]; d[t + 2] = im.data[k + 2]; } } });
  return { data: d, width: w, height: h };
}
const inside = (a, b) => { const x = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), y = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1); return x > 0 && y > 0 ? x * y / ((a.x2 - a.x1) * (a.y2 - a.y1)) : 0; };

export async function readPage(raw, engine) {
  const c = clean(raw), im = c.img, px = b => ({ x1: Math.max(0, b.x1 * S), y1: Math.max(0, b.y1 * S), x2: Math.min(im.width, b.x2 * S), y2: Math.min(im.height, b.y2 * S) }), left = [];
  let L = (await engine.det(im)).map(b => ({ x1: b.x1 / S, y1: b.y1 / S, x2: b.x2 / S, y2: b.y2 / S })).filter(q => count(im, q.x1, q.y1, q.x2, q.y2) >= 12).map(q => ({ ...q, cx: (q.x1 + q.x2) / 2, cy: (q.y1 + q.y2) / 2, h: q.y2 - q.y1 }));
  const read = async bs => { const r = await engine.rec(im, bs.map(px)); return bs.map((b, i) => { const ch = greedy(r[i]).map(o => ({ ...o, c: toTrad(o.c) })); return { ...b, lg: r[i], ch, t: ch.map(x => x.c).join(''), p: ch.length ? ch.reduce((n, x) => n + x.p, 0) / ch.length : 0 }; }); };
  // 分鏡圖：上面印著 Aspect ratio 16:9。整張圖（和圖上的字）不當成場記內容
  const boards = (await read(L.filter(l => l.h < 34 && l.cx > 180 && l.y1 > 640 && l.x2 - l.x1 > 24))).filter(l => /asp|ratio|rat[io]|16.?9$/i.test(l.t)).map(l => { const w = /asp/i.test(l.t) && /rat|16/i.test(l.t) ? l.x2 - l.x1 : 62; return { x1: l.x2 - w * 6.9, y1: l.y1 - 32, x2: l.x2 + w * .4, y2: l.y1 + w * 4.4 }; });
  L = L.filter(l => !boards.some(b => inside(l, b) > .5));
  // 固定格式的欄位：直接拿格子裡的筆畫，不靠模型框的範圍。看兩次（原樣、拉寬一點），兩次平均
  const cell = async (x1, y1, x2, y2, { m = 24, flat, keep = () => true, split, tall, one: single } = {}) => {
    const all = strokes(im, x1 - m, y1 - m, x2 + m, y2 + m).flatMap(s => (tall ? cutTall(im, s) : [s])), hueOf = s => tint(im.data, s.px[s.px.length >> 1] * 4), st = all.filter(s => { const cx = (s.x1 + s.x2) / 2, cy = (s.y1 + s.y2) / 2; return cx > x1 && cx < x2 && cy > y1 && cy < y2 && s.y2 - s.y1 < 75 && !boards.some(b => inside(s, b) > .4) && keep(s); }), out = [];
    for (const l0 of single ? [st.filter(s => s.n > 3).sort((a, b) => a.x1 - b.x1)] : lines(st)) for (const l of split ? split(l0) : [l0]) { if (l.reduce((n, s) => n + s.n, 0) < 10) continue; const p = compose(im, l, flat), one = { x1: 0, y1: 0, x2: p.width, y2: p.height }, [r] = await engine.rec(p, [one]), [r2] = await engine.rec(p, [{ ...one, wide: 1.25 }]), b = box(l), ch = greedy(r), miss = all.some(s => s.n > 12 && !st.includes(s) && inside(s, b) > .4 && hueOf(s) === hueOf(l[0])); out.push({ ...b, miss, cx: (b.x1 + b.x2) / 2, cy: (b.y1 + b.y2) / 2, h: b.y2 - b.y1, st: l, lg: r, lg2: r2, ch, t: ch.map(x => x.c).join(''), t2: greedy(r2).map(x => x.c).join('') }); L.forEach(q => { if (inside(q, b) > .5 || inside(b, q) > .8) q.used = 1; }); }
    return out;
  };
  const use = (f, o) => { const l = L.filter(x => !x.used && f(x)); if (!o) l.forEach(x => { x.used = 1; }); return l; }, F = {}, join = async (l, gap) => { const m = rowsOf(l, gap).map(r => { const b = box(r); return { ...b, cx: (b.x1 + b.x2) / 2, cy: (b.y1 + b.y2) / 2, h: b.y2 - b.y1 }; }); return (await read(m)).sort((a, b) => a.cy - b.cy); };
  const pick = (l, tpl, ok = () => true, map = s => s) => { // 一塊字 → 有固定格式的值
    const sum = new Map(), gs = [l.lg, l.lg2].filter(x => x), base = { v: '', p: 0, abs: -99, alt: [], ok: false, box: box([l]), raw: l.t + (l.t2 ? '｜' + l.t2 : '') };
    for (const g of gs) { const good = decode(g, tpl, { top: 12 }).map(x => ({ ...x, v: map(x.s) })).filter(x => ok(x.v)), z = good.reduce((n, x) => n + x.p, 0); for (const x of good) { const o = sum.get(x.v) || { p: 0, abs: -99, s: x.s, top: 0 }; o.p += x.p / z / gs.length; o.abs = Math.max(o.abs, x.abs); sum.set(x.v, o); } if (good.length) sum.get(good[0].v).top++; }
    if (!sum.size) return base; const r = [...sum].sort((a, b) => b[1].p - a[1].p), many = l.st ? parts(l.st) : 0, len = t => [...t].filter(c2 => /[0-9A-Z/&]/i.test(c2)).length; let [v, q] = r[0], short = many > len(q.s);
    if (short) { const m = r.findIndex(x => len(x[1].s) === many); if (m > 0) { r.unshift(...r.splice(m, 1)); [v, q] = r[0]; } } // 筆畫分得出來的字比讀出來的多：連著的 1 常被讀少一個，換成字數對的那個，並請人確認
    const w = shape(l, q.s, v); if (w.v !== v) { v = w.v; r.unshift([v, q]); }
    return { ...base, v, s: q.s, p: q.p, abs: q.abs, ok: q.p >= SURE.p && q.top === gs.length && q.abs >= SURE.abs && !w.doubt && !short && !l.miss, shape: w.r, alt: [...new Set(r.map(x => x[0]))].slice(0, 4) };
  };
  /* 上面的欄位 */
  const at = (x1, y1, x2, y2) => l => l.cx > x1 && l.cx < x2 && l.cy > y1 && l.cy < y2;
  const num = async (id, reg, hi = 46) => { // 可能分兩行寫 A、B 機
    const n = NUM[id], strip = s => s.replace(/^[A-D]:/, '').replace(/(mm|m|K)$/, ''), T2 = n.t.map(t => `@:${t}`), out = [];
    for (const l of await cell(...reg, { m: 40, tall: 1, keep: s => s.x2 - s.x1 < 62 && s.y2 - s.y1 < hi })) { const a = pick(l, n.t, n.ok, strip), b = pick(l, T2, n.ok, strip), two = b.v && (!a.v || b.abs > a.abs - .05), r = two ? b : a; if (r.v && r.abs > -2.2) { const c1 = two ? ['A', 'B', 'C', 'D'].map(c2 => [c2, decode(l.lg, n.t.map(t => `${c2}:${t}`))[0]?.abs ?? -99]).sort((x, y) => y[1] - x[1])[0][0] : ''; out.push({ ...r, cam: c1 }); } else if (/[kK紫鏡]|\d:\d|cam|All|5i/.test(l.t)) (F.top ||= []).push(free([l])); else if (l.st.length > 2) out.push({ ...r, v: '', ok: false, cam: '' }); }
    if (!out.some(o => o.v)) { const n = strokes(im, ...reg).filter(s => s.x2 - s.x1 < 90 && s.y2 - s.y1 < 60).reduce((n, s) => n + s.n, 0), hid = c.covered((reg[0] + reg[2]) / 2, (reg[1] + reg[3]) / 2); if (!out.length && (n > 40 || hid)) out.push({ v: '', p: 0, abs: -99, alt: [], ok: false, cam: '', raw: '', hid, box: { x1: reg[0], y1: reg[1], x2: reg[2], y2: reg[3] } }); }
    if (out.some(o => o.cam)) for (const o of out) if (!o.cam || out.some(q => q !== o && q.cam === o.cam)) o.ok = false; // 有寫機位的欄位裡，看不出是哪台機的要確認
    if (out.length > 1 && !out.some(o => o.cam)) out.forEach(o => { o.ok = false; });
    F[id] = out;
  };
  const date = await cell(868, 40, 1080, 124, { flat: 1, one: 1 }); F.date = [];
  if (date.length) { const l = date.sort((a, b) => b.x2 - b.x1 - a.x2 + a.x1)[0], ok = v => { const m = v.match(/^(\d+)-(\d+)-(\d+)$/); return m && +m[1] >= 2020 && +m[1] <= new Date().getFullYear() + 1 && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= new Date(+m[1], +m[2], 0).getDate(); }, y = s => { const [a, b, c2] = s.split('/'); return `${a.length === 4 ? a : +a + 1911}-${b.padStart(2, '0')}-${c2.padStart(2, '0')}`; }; F.date.push(pick(l, ['1##/#/#', '1##/#/##', '1##/##/#', '1##/##/##', '20##/#/#', '20##/#/##', '20##/##/#', '20##/##/##'], ok, y)); }
  F.recorder = (await join(use(at(100, 0, 404, 64)), 60)).map(l => free([l])); use(at(520, 30, 660, 118)); // 專案名稱由 App 裡選
  await num('iso', [366, 96, 464, 172]); await num('shutter', [520, 100, 644, 172]); await num('focal', [706, 96, 854, 182]); await num('wb', [364, 226, 464, 272]); await num('fps', [698, 224, 806, 274], 66); await num('res', [536, 226, 642, 274]);
  const slash = l => { const h = mid(l.map(s => s.y2 - s.y1)), i = l.findIndex(s => s.y2 - s.y1 > h * 1.35 && s.x2 - s.x1 > h * .5 && s.n < 1.1 * Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * 3 && s.y2 - s.y1 > 24); if (i < 3 || i > l.length - 3) return [l]; const q = l[i], side = s => (s.x1 + s.x2) / 2 > q.x1 + (q.y2 - (s.y1 + s.y2) / 2) / (q.y2 - q.y1) * (q.x2 - q.x1), o = l.filter(s => s !== q); return [o.filter(s => !side(s)), o.filter(side)]; };
  F.scene = (await cell(108, 80, 340, 174, { flat: 1, one: 1, split: slash })).filter(l => l.st.length > 2).map(l => { const r = pick(l, SCENE_T, undefined, s => s.replace(/-$/, '').replace(/-ns$/, '-ins')); if (/^EP\d\d-\d\d$/.test(r.v)) { r.alt = [r.v.replace('-', '-S'), ...r.alt]; r.v = r.alt[0]; r.ok = false; } return r; }).sort((a, b) => a.box.x1 - b.box.x1);
  F.place = (await join(use(at(120, 170, 306, 227)), 60)).map(l => free([l])); use(at(120, 220, 306, 280)); // 拍攝地：不需要
  /* 圈選 */
  const opt = circles(c.withLabels, c.covered); for (const f of ['size', 'io', 'dn', 'cam', 'fxType']) F[f] = { v: opt.filter(o => o.f === f && o.on).map(o => o.v), ok: opt.filter(o => o.f === f && o.on).every(o => o.on === 2) && !opt.some(o => o.f === f && o.hid), hid: opt.filter(o => o.f === f && o.hid).map(o => o.v), dbg: opt.filter(o => o.f === f) };
  use(l => l.h < 60 && [[380, 172, 812, 232], [905, 172, 1055, 280], [600, 268, 812, 326], [775, 360, 1062, 434]].some(r => inside(l, { x1: r[0], y1: r[1], x2: r[2], y2: r[3] }) > .85)); // 圈的線被當成字
  /* 每一列 */
  const col = strokes(im, 200, 780, 412, 1436).filter(s => !boards.some(b => inside(s, b) > .4)), rows = [];
  for (let i = 0; i < 9; i++) {
    const y1 = i < 8 ? ROWS[i] : 1428, y2 = i < 8 ? ROWS[i + 1] : 1500, got = [], extra = [];
    for (const l of await cell(i < 8 ? 106 : 124, y1 - 3, 240, y2 - 3, { tall: 1, keep: s => (s.x1 + s.x2) / 2 < 230 || (s.x1 < 233 && s.y2 - s.y1 < 30) })) {
      const both = pick(l, BOTH_T), card = pick(l, CARD_T), clip = pick(l, CLIP_T, clipOk, clipOf), one = pick(l, ['*']), has = got.some(g => g.kind === 'card' || g.kind === 'both'), best = (has ? [['clip', clip]] : [['both', both], ['card', card], ['clip', clip], ['cam', one]]).filter(x => x[1].v).sort((a, b) => b[1].abs - a[1].abs)[0];
      if (best && best[1].abs > -1.6) got.push({ kind: best[0], ...best[1] }); else if (l.x2 - l.x1 > 12) got.push({ kind: 'bad', v: '', alt: best ? best[1].alt : [], ok: false, box: box([l]), raw: l.t });
    }
    { const cd = got.find(g => g.kind === 'card'); if (cd && !cd.ok && cd.v.length === 4 && !/^[ABD£8]/.test(cd.raw) && !got.some(g => g.kind === 'clip')) Object.assign(cd, { kind: 'bad', v: '', ok: false, alt: [] }); } // 塗掉的檔號看起來會像卡號
    // 旁邊那格也寫了檔號（一列兩個檔）
    let xc = '';
    for (const l of await cell(230, y1 - 3, 404, y2 - 3)) if (l.st.length > 2 || l.x2 - l.x1 > 36) { const p = pick(l, ONE_T); if (p.v && p.abs > -1) extra.push({ kind: 'clip', ...p, cam: xc }); } else { const p = pick(l, ['*']); if (p.v && p.abs > -1.2) xc = p.ok ? p.v : '?'; }
    rows.push({ i, y1, y2, got, extra, marks: [] });
  }
  for (const s of col) { // 打勾：看最低的那一點落在哪一格
    const w = s.x2 - s.x1, h = s.y2 - s.y1; if (s.n < 14 || Math.max(w, h) < 11 || Math.min(w, h) < 5 || w > 90 || h > 120 || s.tip < 228 || s.tip > 405) continue;
    const r = rows.find(r => s.y2 >= r.y1 + 4 && s.y2 < r.y2 + 4); if (!r) continue; if (r.extra.some(e => inside(s, e.box) > .4)) continue;
    
    r.marks.push({ v: s.tip < 284 ? 'OK' : s.tip < 348 ? 'Keep' : 'NG', box: box([s]), n: s.n });
  }
  // 寫不下、壓到下一列的檔號，歸回上一列
  for (let i = 0; i + 1 < rows.length; i++) { const a = rows[i], b = rows[i + 1], g = b.got[0]; if (a.got.length && a.got.every(x => x.kind === 'card' || x.kind === 'cam') && b.got.length === 1 && g.kind === 'clip' && !b.marks.length && !b.extra.length && g.box.y1 < b.y1) { a.got.push(g); b.got = []; } }
  use(at(228, 790, 404, 1436));
  /* 說明、CG、攝影機資訊 */
  // 好幾行字和小圖被框成一大塊時讀不出來：照筆畫重新分行再讀
  const resplit = async l => { const out = []; for (const b of l) { const r = b.h > 80 ? rowsOf(strokes(im, b.x1, b.y1, b.x2, b.y2).filter(s => s.n > 6 && s.y2 - s.y1 < 62 && s.x2 - s.x1 < 130).map(s => ({ ...s, cy: (s.y1 + s.y2) / 2 })), 60).filter(q => q.reduce((n, s) => n + s.n, 0) > 60).map(q => { const o = box(q); return { ...o, x1: o.x1 - 4, y1: o.y1 - 4, x2: o.x2 + 4, y2: o.y2 + 4, cx: (o.x1 + o.x2) / 2, cy: (o.y1 + o.y2) / 2, h: o.y2 - o.y1 + 8 }; }) : []; if (r.length > 1) out.push(...(await read(r)).sort((a, c2) => a.cy - c2.cy)); else out.push(b); } return out; };
  const text = async (reg, gap) => (await resplit(await join(use(at(...reg)), gap))).map(l => { const v = c2 => decode(l.lg, c2)[0], s = v(VOC.side), b = v(VOC.ball), w = ['mo', 'cg', 'cam'].map(k => v(VOC[k])).filter(o => o && o.abs > -.6).sort((a, c2) => c2.abs - a.abs)[0]; return { ...free([l]), voc: w ? w.s : '', side: s && s.abs > -.75 ? s.s : '', ball: b && b.abs > -.75 ? b.s : '' }; });
  const notes = await text([392, 780, 1091, 1520], 60); for (const n of notes) { const y = (n.box.y1 + n.box.y2) / 2, r = rows.find(r => y >= r.y1 && y < r.y2); (r ? r.notes ||= [] : F.other ||= []).push(n); }
  F.cg = await text([768, 300, 1091, 778], 60); F.info = await text([498, 326, 772, 778], 60); F.caption = await text([40, 300, 500, 778], 60);
  F.top = (F.top || []).concat(await text([600, 0, 1000, 126], 40)); F.rest = (await join(use(l => l.cy < 1520 && l.cy > 60 && l.x2 - l.x1 > 16), 60)).map(l => free([l]));
  for (const r of rows) r.ball = (r.notes || []).some(n => n.ball);
  // 有筆畫、但上面都沒讀到的地方：列出來給人看，不能默默漏掉
  F.miss = []; { const got = [...['cg', 'info', 'caption', 'top', 'other', 'rest', 'res', 'place', 'recorder', 'iso', 'shutter', 'focal', 'wb', 'fps', 'scene', 'date'].flatMap(k => F[k] || []), ...rows.flatMap(r => r.notes || [])].map(o => o.box).filter(Boolean).map(b => ({ x1: b.x1 - 8, y1: b.y1 - 6, x2: b.x2 + 8, y2: b.y2 + 6 }));
    for (const [id, ...reg] of [['top', 700, 6, 1000, 124], ['info', 502, 330, 768, 768], ['cg', 774, 438, 1062, 768], ['caption', 52, 330, 494, 768], ['notes', 410, 812, 1062, 1422]]) {
      const st = strokes(im, ...reg).filter(s => s.n > 10 && s.x2 - s.x1 < 200 && s.y2 - s.y1 < 90 && !got.some(b => inside(s, b) > .5) && !boards.some(b => inside(s, b) > .3) && !c.photos.some(p => s.x2 > p.x1 - 10 && s.x1 < p.x2 + 10 && s.y2 > p.y1 - 10 && s.y1 < p.y2 + 10));
      for (const r of rowsOf(st.map(s => ({ ...s, cy: (s.y1 + s.y2) / 2 })), 60)) { const b = box(r); if (r.length > 1 && r.reduce((n, s) => n + s.n, 0) > 70 && b.x2 - b.x1 > 30) F.miss.push({ at: id, big: Math.max(...r.map(s => Math.max(s.x2 - s.x1, s.y2 - s.y1))), box: b, n: Math.round(r.reduce((n, s) => n + s.n, 0)) }); }
    } }
  // 檔號：只寫 C 的，卡號沿用上面那一列；只寫機位的，沿用那台機上一個卡號
  const files = [], last = {}; let cur = null; const full = v => v[0] + v.slice(1).slice(-3);
  for (const r of rows) {
    const cd = r.got.find(g => g.kind === 'card' || g.kind === 'both'), one = r.got.find(g => g.kind === 'cam'), cl = r.got.filter(g => g.kind === 'clip' || g.kind === 'both').map(g => ({ ...g, v: g.kind === 'both' ? g.v.slice(-4) : g.v })); let cardOk = true, how = '';
    if (cd) { const v = cd.kind === 'both' ? cd.v.slice(0, -4) : cd.v; cur = { v: full(v), ok: cd.ok }; last[cur.v[0]] = cur; } else if (one && one.v) { how = '沿用'; cur = last[one.v] && one.ok ? last[one.v] : { v: last[one.v]?.v || one.v, ok: false }; } else how = '沿用';
    const bad = r.got.find(g => g.kind === 'bad'); if (bad && !cd && !one && !files.length) cur = null;
    const marks = [...new Set(r.marks.map(m => m.v))], res = marks.length === 1 ? marks[0] : '', list = [...cl, ...r.extra.map(e => ({ ...e, extra: 1 }))];
    list.forEach((g, i) => { if (g.extra && g.cam) cur = last[g.cam] || { v: g.cam === '?' ? '' : g.cam, ok: false }; const [c1, c2] = g.v.split('-'); files.push({ row: r.i, card: cur?.v || '', cardHow: how, clip: c1, to: c2 || '', p: g.p, ok: !!(g.ok && cur?.ok && list.length === 1), alt: g.alt, box: box([...(cd && !g.extra ? [cd.box] : []), ...(one && !g.extra ? [one.box] : []), g.box]), result: list.length === 1 ? res : '', rok: list.length === 1 && !r.extra.length && (marks.length || r.ball) && marks.length < 2 && !r.word, marks }); });
    if (bad) files.push({ row: r.i, card: cur?.v || '', clip: '', ok: false, bad: 1, alt: [], box: bad.box, result: '', rok: false, marks: [] });
    if (!list.length && !bad && (cd || one || r.marks.length)) files.push({ row: r.i, card: cur?.v || '', clip: '', ok: false, alt: [], box: r.got.length ? box(r.got.map(g => g.box)) : null, result: res, rok: false, marks });
  }
  // 同一張卡的檔號一定越來越大、而且差不多連號；對不上的，前後兩個都要人確認
  for (let i = 1; i < files.length; i++) { const a = files.slice(0, i).reverse().find(x => x.clip && x.card === files[i].card), b = files[i]; if (!a || !b.clip) continue; const d = b.clip.slice(1) - (a.to || a.clip).slice(1); if (d < 1 || d > 5) { b.ok = false; if (d < 1) a.ok = false; } }
  for (const x of files) if (x.p < .95) x.ok = false;
  return { files, L: L.map(({ lg, ch, ...l }) => l), F, rows: rows.filter(r => r.got.length || r.extra.length || r.marks.length || r.notes?.length), boards, photos: c.photos, art: { panels: c.panels, boards, photos: c.photos }, im };
}
// 左右分開、夠高的筆畫有幾組：至少就有幾個字
function parts(st) { const g = []; for (const q of [...st].sort((a, b) => a.x1 - b.x1)) { const o = g[g.length - 1]; if (o && q.x1 < o.x2 - 1) { o.x2 = Math.max(o.x2, q.x2); o.y1 = Math.min(o.y1, q.y1); o.y2 = Math.max(o.y2, q.y2); } else g.push({ x1: q.x1, x2: q.x2, y1: q.y1, y2: q.y2 }); } const top = mid(g.map(q => q.y2 - q.y1)); return g.filter(q => q.y2 - q.y1 > top * .6).length; }
// 1 和 7：模型常分不出來。1 是一條線，7 有寬度，直接量筆畫。最後一個字、第一個字、或筆畫數和字數一樣時才量得到
function shape(l, s, v) {
  if (!l.st || !/[17]/.test(v)) return { v };
  const g = []; for (const q of l.st) { const o = g[g.length - 1]; if (o && q.x1 < o.x2 - 1) { o.x2 = Math.max(o.x2, q.x2); o.y1 = Math.min(o.y1, q.y1); o.y2 = Math.max(o.y2, q.y2); } else g.push({ x1: q.x1, x2: q.x2, y1: q.y1, y2: q.y2 }); }
  const top = mid(g.map(q => q.y2 - q.y1)), big = g.filter(q => q.y2 - q.y1 > top * .6), ch = [...s].filter(c => /[0-9A-Z/]/i.test(c)), all = big.length === ch.length, out = [...v], r = []; let doubt = false;
  const di = ch.map((c, i) => (/\d/.test(c) ? i : -1)).filter(i => i >= 0), vi = out.map((c, i) => (/\d/.test(c) ? i : -1)).filter(i => i >= 0); // v 和 s 的數字：從後面對起
  for (let j = 1; j <= Math.min(di.length, vi.length); j++) { const i = vi[vi.length - j], n = di[di.length - j]; if (!/[17]/.test(out[i]) || out[i] !== ch[n]) continue; const q = all ? big[n] : n === ch.length - 1 ? big[big.length - 1] : n === 0 ? big[0] : null; if (!q) continue; const k = (q.x2 - q.x1) / (q.y2 - q.y1); r.push(out[i] + k.toFixed(2)); const last = j === 1; if (k > .37 && out[i] === '1') { if (last && k < .7) out[i] = '7'; doubt = true; } else if (k < .24 && out[i] === '7') { out[i] = '1'; doubt = true; } }
  return { v: out.join(''), doubt, r };
}
// 一般文字：不夠有把握的字標出來
function free([l]) { const bad = l.ch.map((x, i) => (x.p < .88 ? i : -1)).filter(i => i >= 0); return { v: l.t, ps: l.ch.map(x => +x.p.toFixed(2)), ok: !!l.ch.length && !bad.length, bad, alts: Object.fromEntries(bad.map(i => [i, (l.ch[i].alt || []).map(toTrad)])), p: l.p, box: box([l]) }; }
