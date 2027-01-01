// 背景執行緒：載入辨識模型、讀一張圖。全部在這台 iPad 上算，不連網。
import * as ort from '../ocr/ort.wasm.min.mjs';
import { setChars, greedy } from './ctc.js';
import { findPages, readsLabels, readPage, W, H, S } from './form.js';
const BASE = new URL('../ocr/', import.meta.url).href; ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
let det, rec;
// 下載過的直接從這台裝置拿：示範版沒有 service worker 幫忙攔，每次都重新下載會很花流量
const file = async f => (await caches.match(BASE + f).catch(() => null)) || fetch(BASE + f);
const load = async () => { if (rec) return; ort.env.wasm.wasmBinary = await file('ort-wasm-simd-threaded.wasm').then(x => { if (!x.ok) throw Error('辨識檔沒有下載完'); return x.arrayBuffer(); }); const [d, r, c] = await Promise.all(['det.onnx', 'rec.onnx', 'chars.txt'].map(f => file(f).then(x => { if (!x.ok) throw Error('辨識檔沒有下載完'); return f.endsWith('txt') ? x.text() : x.arrayBuffer(); }))); setChars([...c.split('\n'), ' ']); det = await ort.InferenceSession.create(d); rec = await ort.InferenceSession.create(r); };
// iPad 的畫布記憶體有限，而且不夠的時候不會報錯，只會給一張空的圖。所以用完馬上放掉（free），畫完檢查是不是空的（solid）
const NOMEM = '記憶體不夠', BLANK = '切出來的圖是空白的';
const free = c => { if (c) c.width = c.height = 0; };
const solid = im => { if (im.data[3] !== 255 || im.data[im.data.length - 1] !== 255) throw Error(NOMEM); return im; };
const canvas = (w, h) => { const c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true }); if (!x) throw Error(NOMEM); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.imageSmoothingQuality = 'high'; return [c, x]; };
// 從大圖切一塊。Safari 的 drawImage 只要切的範圍超出圖邊半點，就整塊不畫也不報錯，所以先把範圍限制在圖裡面，超出的留白
const blit = (x, src, sx, sy, sw, sh, w, h) => { const a = Math.max(0, sx), b = Math.max(0, sy), c = Math.min(src.width, sx + sw), d = Math.min(src.height, sy + sh), p = w / sw, q = h / sh; if (c > a && d > b) x.drawImage(src, a, b, c - a, d - b, (a - sx) * p, (b - sy) * q, (c - a) * p, (d - b) * q); };
// 切出來的一頁一定有格線。幾乎全白就是沒畫出來，不能當成空白的表格
const inked = im => { let n = 0, t = 0; for (let i = 0; i < im.data.length; i += 148) { t++; if (im.data[i] < 150) n++; } if (n < t * .004) throw Error(BLANK); return im; };
const put = im => { const [c, x] = canvas(im.width, im.height); x.putImageData(new ImageData(im.data, im.width, im.height), 0, 0); return c; };
const tensor = (x, w, h, tw = w, y0 = 0) => { const d = x.getImageData(0, y0, w, h).data, o = new Float32Array(3 * h * tw), n = h * tw; for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) { const s = (y * w + i) * 4, t = y * tw + i; o[t] = d[s + 2] / 127.5 - 1; o[n + t] = d[s + 1] / 127.5 - 1; o[2 * n + t] = d[s] / 127.5 - 1; } return new ort.Tensor('float32', o, [1, 3, h, tw]); };
let src = null, srcC = null; const from = im => (src === im ? srcC : (free(srcC), src = im, srcC = put(im))), forget = () => { free(srcC); src = srcC = null; };
let line = null; // 一行字的畫布，重複用同一張
export const engine = {
  scale: 1, min: 160, band: 832,
  ms: { det: 0, rec: 0, n: 0 },
  async det(im) {
    const k = this.scale, w = Math.round(im.width * k / 32) * 32, h = Math.round(im.height * k / 32) * 32, [dc, x] = canvas(w, h); x.drawImage(from(im), 0, 0, w, h);
    // 整頁一次讀要 800 MB，iPad 可能撐不住：分段讀，前後各多讀 128 點，只留中間
    const t0 = performance.now(), p = new Float32Array(w * h), E = 128, B = Math.min(h, this.band); for (let y = 0; y < h;) { const a = Math.max(0, Math.min(y - E, h - B)), end = a + B >= h ? h : a + B - E, r = await det.run({ [det.inputNames[0]]: tensor(x, w, B, w, a) }), o = r[det.outputNames[0]]; p.set(o.data.subarray((y - a) * w, (end - a) * w), y * w); y = end; }
    free(dc); this.ms.det += performance.now() - t0; const on = new Uint8Array(w * h), lab = new Uint8Array(w * h), out = [], q = new Int32Array(w * h);
    for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) if (p[y * w + i] > .3) { const s = y * w + i; on[s] = 1; if (i + 1 < w) on[s + 1] = 1; if (y + 1 < h) { on[s + w] = 1; if (i + 1 < w) on[s + w + 1] = 1; } }
    for (let s = 0; s < on.length; s++) if (on[s] && !lab[s]) { let n = 1, a = w, b = 0, t = h, e = 0, sum = 0; q[0] = s; lab[s] = 1; for (let j = 0; j < n; j++) { const v = q[j], X = v % w, Y = (v / w) | 0; sum += p[v]; if (X < a) a = X; if (X > b) b = X; if (Y < t) t = Y; if (Y > e) e = Y; for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) { const x2 = X + dx, y2 = Y + dy; if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) continue; const m = y2 * w + x2; if (on[m] && !lab[m]) { lab[m] = 1; q[n++] = m; } } } const bw = b - a + 1, bh = e - t + 1; if (bw < 4 || bh < 4 || sum / n < .45) continue; const g = (bw * bh * 1.6) / (2 * (bw + bh)); out.push({ x1: Math.max(0, (a - g) / w * im.width), y1: Math.max(0, (t - g) / h * im.height), x2: Math.min(im.width, (b + g) / w * im.width), y2: Math.min(im.height, (e + g) / h * im.height) }); }
    return out;
  },
  async rec(im, boxes) {
    const c = from(im), out = [];
    for (const b of boxes) { const bw = b.x2 - b.x1, bh = b.y2 - b.y1, w = Math.max(16, Math.min(2400, Math.round(bw / bh * 48 * (b.wide || 1)))), tw = Math.max(this.min, Math.ceil(w / 8) * 8), [, x] = (line ||= canvas(2400, 48)); x.fillRect(0, 0, 2400, 48); blit(x, c, b.x1, b.y1, bw, bh, w, 48); const t0 = performance.now(), r = (await rec.run({ [rec.inputNames[0]]: tensor(x, w, 48, tw) }))[rec.outputNames[0]]; this.ms.rec += performance.now() - t0; this.ms.n++; const T = Math.min(r.dims[1], Math.ceil(r.dims[1] * w / tw) + 1); out.push({ P: r.data.slice(0, T * r.dims[2]), T, C: r.dims[2] }); }
    return out;
  },
};
// 一般照片（監看螢幕）：找出每一行字。只用來讀攝影機設定，太大的先縮小，省記憶體
async function text(bmp) {
  const k = Math.min(1, 1720 / Math.max(bmp.width, bmp.height)), [c, x] = canvas(Math.round(bmp.width * k), Math.round(bmp.height * k)); x.drawImage(bmp, 0, 0, c.width, c.height);
  try { const im = solid(x.getImageData(0, 0, c.width, c.height)); free(c); const old = engine.scale; engine.scale = 1; try { const boxes = await engine.det(im), out = await engine.rec(im, boxes); return out.map((o, i) => { const g = greedy(o), b = boxes[i]; return { t: g.map(z => z.c).join(''), p: g.map(z => z.p), zero: g.map(z => !!z.alt?.includes('0')), x1: b.x1 / k, y1: b.y1 / k, x2: b.x2 / k, y2: b.y2 / k }; }); } finally { engine.scale = old; } } finally { free(c); forget(); }
}
async function* pages(bmp) { // 一張圖 → 一頁一頁對齊好的影像。一次只留一頁在記憶體裡
  const k0 = Math.min(1, 2600 / Math.max(bmp.width, bmp.height)), [c, x] = canvas(Math.round(bmp.width * k0), Math.round(bmp.height * k0)); x.drawImage(bmp, 0, 0, c.width, c.height); forget();
  const cut = p => { const [o, y] = canvas(Math.round(W * S), Math.round(H * S)), k = p.k / k0; blit(y, bmp, p.x / k0, p.y / k0, W * k, H * k, o.width, o.height); return { weak: p.weak, fit: p.s, at: [p.x / k0, p.y / k0, k], canvas: o, img: inked(solid(y.getImageData(0, 0, o.width, o.height))) }; };
  const why = []; try {
    const l = await findPages(solid(x.getImageData(0, 0, c.width, c.height)), async p => { const q = cut(p); free(q.canvas); const r = await readsLabels(q.img, engine), sure = p.s >= .88 && p.m >= .7; if (sure && !r.ok) { r.ok = true; p.weak = true; } /* 整張表的格線幾乎都對上了：欄位名稱讀不出來（例如字型缺了）也照讀，但每格都要人看。照片邊框對得上的格線不到四成 */ why.push([p.s, r.hit, r.n, p.m, p.k]); return r.ok; });
    if (!l.length) { yield { fit: 0, canvas: c, why: why.sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] || [0, 0, 0] }; return; } // 找不到表格：整張圖留著給人看，並記下差在哪裡
    free(c); for (const p of l) { const q = cut(p); try { q.all = why; yield q; } finally { free(q.canvas); forget(); } }
  } finally { free(c); forget(); }
}
self.onmessage = async ({ data: { id, op, bmp, opt } }) => {
  try {
    await load(); if (op === 'load') return self.postMessage({ id, ok: true });
    if (op === 'text') return self.postMessage({ id, ok: true, lines: await text(bmp) });
    const t0 = performance.now(), out = []; Object.assign(engine, opt?.set);
    for await (const p of pages(bmp)) { if (opt?.align) { out.push({ at: p.at || null, why: p.why, all: p.all }); continue; } const t = performance.now(), jpg = await p.canvas.convertToBlob({ type: 'image/jpeg', quality: .86 }), w = p.canvas.width, h = p.canvas.height; if (!p.img) { self.postMessage({ id, page: { jpg, w, h, why: p.why } }); continue; }
      const r = await readPage(p.img, engine); if (!opt?.keep) { self.postMessage({ id, page: { jpg, w, h, low: !!opt?.low || !!p.weak || p.at[2] * (opt?.src || 1) < .9, F: r.F, rows: r.rows, files: r.files, art: r.art } }); continue; } out.push({ t: { ...engine.ms }, fit: p.fit, ms: performance.now() - t, F: r.F, rows: r.rows, files: r.files, boards: r.boards, L: r.L, dbg: { clean: opt?.dbg ? await (await put(r.im)).convertToBlob({ type: 'image/png' }) : null } }); }
    self.postMessage({ id, ok: true, pages: out, ms: performance.now() - t0 });
  } catch (e) { self.postMessage({ id, ok: false, err: e.message || String(e) }); } finally { bmp?.close?.(); }
};
