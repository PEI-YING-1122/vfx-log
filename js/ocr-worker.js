// 背景執行緒：載入辨識模型、讀一張圖。全部在這台 iPad 上算，不連網。
import * as ort from '../ocr/ort.wasm.min.mjs';
import { setChars } from './ctc.js';
import { findPages, readsLabels, readPage, W, H, S } from './form.js';
const BASE = new URL('../ocr/', import.meta.url).href; ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
let det, rec;
const load = async () => { if (rec) return; const [d, r, c] = await Promise.all(['det.onnx', 'rec.onnx', 'chars.txt'].map(f => fetch(BASE + f).then(x => { if (!x.ok) throw Error('辨識檔沒有下載完'); return f.endsWith('txt') ? x.text() : x.arrayBuffer(); }))); setChars([...c.split('\n'), ' ']); det = await ort.InferenceSession.create(d); rec = await ort.InferenceSession.create(r); };
const canvas = (w, h) => { const c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.imageSmoothingQuality = 'high'; return [c, x]; };
const put = im => { const [c, x] = canvas(im.width, im.height); x.putImageData(new ImageData(im.data, im.width, im.height), 0, 0); return c; };
const tensor = (x, w, h, tw = w) => { const d = x.getImageData(0, 0, w, h).data, o = new Float32Array(3 * h * tw), n = h * tw; for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) { const s = (y * w + i) * 4, t = y * tw + i; o[t] = d[s + 2] / 127.5 - 1; o[n + t] = d[s + 1] / 127.5 - 1; o[2 * n + t] = d[s] / 127.5 - 1; } return new ort.Tensor('float32', o, [1, 3, h, tw]); };
let src = null, srcC = null; const from = im => (src === im ? srcC : (src = im, srcC = put(im)));
export const engine = {
  scale: 1, min: 160,
  ms: { det: 0, rec: 0, n: 0 },
  async det(im) {
    const k = this.scale, w = Math.round(im.width * k / 32) * 32, h = Math.round(im.height * k / 32) * 32, [, x] = canvas(w, h); x.drawImage(from(im), 0, 0, w, h);
    const t0 = performance.now(), r = await det.run({ [det.inputNames[0]]: tensor(x, w, h) }), p = (this.ms.det += performance.now() - t0, r[det.outputNames[0]].data), on = new Uint8Array(w * h), lab = new Uint8Array(w * h), out = [], q = new Int32Array(w * h);
    for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) if (p[y * w + i] > .3) { const s = y * w + i; on[s] = 1; if (i + 1 < w) on[s + 1] = 1; if (y + 1 < h) { on[s + w] = 1; if (i + 1 < w) on[s + w + 1] = 1; } }
    for (let s = 0; s < on.length; s++) if (on[s] && !lab[s]) { let n = 1, a = w, b = 0, t = h, e = 0, sum = 0; q[0] = s; lab[s] = 1; for (let j = 0; j < n; j++) { const v = q[j], X = v % w, Y = (v / w) | 0; sum += p[v]; if (X < a) a = X; if (X > b) b = X; if (Y < t) t = Y; if (Y > e) e = Y; for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) { const x2 = X + dx, y2 = Y + dy; if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) continue; const m = y2 * w + x2; if (on[m] && !lab[m]) { lab[m] = 1; q[n++] = m; } } } const bw = b - a + 1, bh = e - t + 1; if (bw < 4 || bh < 4 || sum / n < .45) continue; const g = (bw * bh * 1.6) / (2 * (bw + bh)); out.push({ x1: Math.max(0, (a - g) / w * im.width), y1: Math.max(0, (t - g) / h * im.height), x2: Math.min(im.width, (b + g) / w * im.width), y2: Math.min(im.height, (e + g) / h * im.height) }); }
    return out;
  },
  async rec(im, boxes) {
    const c = from(im), out = [];
    for (const b of boxes) { const bw = b.x2 - b.x1, bh = b.y2 - b.y1, w = Math.max(16, Math.min(2400, Math.round(bw / bh * 48 * (b.wide || 1)))), tw = Math.max(this.min, Math.ceil(w / 8) * 8), [, x] = canvas(w, 48); x.drawImage(c, b.x1, b.y1, bw, bh, 0, 0, w, 48); const t0 = performance.now(), r = (await rec.run({ [rec.inputNames[0]]: tensor(x, w, 48, tw) }))[rec.outputNames[0]]; this.ms.rec += performance.now() - t0; this.ms.n++; const T = Math.min(r.dims[1], Math.ceil(r.dims[1] * w / tw) + 1); out.push({ P: r.data.slice(0, T * r.dims[2]), T, C: r.dims[2] }); }
    return out;
  },
};
async function pages(bmp) { // 一張圖 → 每一頁對齊好的影像
  const k0 = Math.min(1, 2600 / Math.max(bmp.width, bmp.height)), [c, x] = canvas(Math.round(bmp.width * k0), Math.round(bmp.height * k0)); x.drawImage(bmp, 0, 0, c.width, c.height); src = srcC = null;
  const cut = p => { const [o, y] = canvas(Math.round(W * S), Math.round(H * S)), k = p.k / k0; y.drawImage(bmp, p.x / k0, p.y / k0, W * k, H * k, 0, 0, o.width, o.height); return { fit: p.s, at: [p.x / k0, p.y / k0, k], canvas: o, img: y.getImageData(0, 0, o.width, o.height) }; };
  const l = (await findPages(x.getImageData(0, 0, c.width, c.height), async p => { const q = cut(p); return readsLabels(q.img, engine); })).map(cut); src = srcC = null;
  return l.length ? l : [{ fit: 0, canvas: c }]; // 找不到表格：整張圖留著給人看
}
self.onmessage = async ({ data: { id, op, bmp, opt } }) => {
  try {
    await load(); if (op === 'load') return self.postMessage({ id, ok: true });
    const t0 = performance.now(), out = []; Object.assign(engine, opt?.set);
    for (const p of await pages(bmp)) { if (opt?.align) { out.push({ at: p.at || null }); continue; } const t = performance.now(), jpg = await p.canvas.convertToBlob({ type: 'image/jpeg', quality: .86 }), w = p.canvas.width, h = p.canvas.height; if (!p.img) { self.postMessage({ id, page: { jpg, w, h } }); continue; }
      const r = await readPage(p.img, engine); if (!opt?.keep) { self.postMessage({ id, page: { jpg, w, h, low: !!opt?.low || p.at[2] * (opt?.src || 1) < .9, F: r.F, rows: r.rows, files: r.files } }); continue; } out.push({ t: { ...engine.ms }, fit: p.fit, ms: performance.now() - t, F: r.F, rows: r.rows, files: r.files, boards: r.boards, L: r.L, dbg: { clean: opt?.dbg ? await (await put(r.im)).convertToBlob({ type: 'image/png' }) : null } }); }
    self.postMessage({ id, ok: true, pages: out, ms: performance.now() - t0 });
  } catch (e) { self.postMessage({ id, ok: false, err: e.message || String(e) }); }
};
