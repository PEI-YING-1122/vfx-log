// 照片縮圖和畫記。
import { makeStamp, turnStamp, handles, onStamp, rubStamp, midStamp, edgeStamp, drawStamp, drawView, isBar } from './stamps.js';
import { shapeOf, level } from './shape.js';
const MAX = 2048, THUMB = 480;
const toBuf = (cv, q) => new Promise((ok, no) => cv.toBlob(b => (b ? b.arrayBuffer().then(ok, no) : no(new Error('圖片轉檔失敗'))), 'image/jpeg', q));
export const loadImg = url => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('這張圖打不開')); i.src = url; });
function scaled(src, w, h, max) {
  const k = Math.min(1, max / Math.max(w, h)), cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
  const c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
  c.drawImage(src, 0, 0, cv.width, cv.height);
  return cv;
}
export async function fromCanvas(cv, id) {
  const buf = await toBuf(cv, 0.86), t = scaled(cv, cv.width, cv.height, THUMB);
  return { id, type: 'image/jpeg', w: cv.width, h: cv.height, buf, thumb: await toBuf(t, 0.75) };
}
export async function fromFile(file, id) {
  const url = URL.createObjectURL(file);
  try { const i = await loadImg(url); return await fromCanvas(scaled(i, i.naturalWidth, i.naturalHeight, MAX), id); } finally { URL.revokeObjectURL(url); }
}
export async function makeThumb(rec) {
  const url = URL.createObjectURL(new Blob([rec.buf], { type: rec.type }));
  try { const i = await loadImg(url); return await toBuf(scaled(i, i.naturalWidth, i.naturalHeight, THUMB), 0.75); } finally { URL.revokeObjectURL(url); }
}

// 畫記：Apple Pencil 一碰到，就不再理會手指和手掌；這次打開 App 用過筆，之後每張畫布一開始就不理手指。
let penSeen = false;
// 工具：pen 筆、erase 橡皮擦（擦到哪裡斷到哪裡）、select 圈選（移動、刪除、換顏色）。
const segDist = (p, a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0; return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y); };
const dense = (pts, step) => pts.flatMap((p, i) => { if (!i) return [p]; const a = pts[i - 1], n = Math.ceil(Math.hypot(p[0] - a[0], p[1] - a[1]) / step) || 1; return Array.from({ length: n }, (_, k) => [a[0] + (p[0] - a[0]) * (k + 1) / n, a[1] + (p[1] - a[1]) * (k + 1) / n]); });
const box = list => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const s of list) for (const [x, y] of s.stamp ? edgeStamp(s) : s.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
const inside = ([x, y], poly) => { let r = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = poly[i], [c, d] = poly[j]; if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) r = !r; } return r; };
// 貼在畫布上的圖：{ im: 圖片網址（data:）, pts: [左上, 右下] }，和筆畫存在同一份清單，永遠畫在最底下。用之前先 loadPics
const pics = new Map();
export async function loadPics(list, fresh = false) { if (fresh) pics.clear(); await Promise.all(list.filter(s => s.im && !pics.has(s.im)).map(async s => { try { pics.set(s.im, await loadImg(s.im)); } catch { /* 畫成灰框 */ } })); }
export function picUrl(src, w, h, max = 1400) { const cv = scaled(src, w, h, max), u = cv.toDataURL('image/jpeg', .82); cv.width = cv.height = 0; return u; }
export async function fileUrl(file) { const url = URL.createObjectURL(file); try { const i = await loadImg(url); return picUrl(i, i.naturalWidth, i.naturalHeight); } finally { URL.revokeObjectURL(url); } }
const inPic = (s, p) => p[0] >= s.pts[0][0] && p[0] <= s.pts[1][0] && p[1] >= s.pts[0][1] && p[1] <= s.pts[1][1];
const mid = s => (s.im ? [(s.pts[0][0] + s.pts[1][0]) / 2, (s.pts[0][1] + s.pts[1][1]) / 2] : midStamp(s));
// 從 a 擦到 b，半徑 r：碰到的地方拿掉，剩下的留成幾段。
export function rub(strokes, a, b, r) {
  let hit = false;
  const out = strokes.flatMap(s => {
    if (s.im) return [s]; // 貼上的圖擦不掉，要選起來刪
    if (s.stamp) { if (!rubStamp(s, a, b, r)) return [s]; hit = true; return []; }
    const R = r + s.w / 2, near = s.pts.some((p, i) => segDist(p, a, b) <= R || (i && (segDist(a, s.pts[i - 1], p) <= R || segDist(b, s.pts[i - 1], p) <= R || cross(s.pts[i - 1], p, a, b))));
    if (!near) return [s];
    hit = true;
    const runs = [[]];
    for (const p of dense(s.pts, r / 3)) if (segDist(p, a, b) > R) runs[runs.length - 1].push(p); else if (runs[runs.length - 1].length) runs.push([]);
    return runs.filter(x => x.length > 1).map(pts => ({ ...s, pts }));
  });
  return hit ? out : strokes;
}
const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const cross = (a, b, c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
// 圈起來的筆畫：一半以上在圈裡才算；只點一下就選最上面那一筆。
export function lasso(strokes, loop, near) {
  const [x0, y0, x1, y1] = box([{ pts: loop }]);
  if (Math.max(x1 - x0, y1 - y0) < near) { for (let i = strokes.length - 1; i >= 0; i--) if (!strokes[i].im) if (strokes[i].stamp ? onStamp(strokes[i], loop[0], near) : strokes[i].pts.some((p, k, l) => segDist(loop[0], l[Math.max(0, k - 1)], p) <= near)) return [i]; for (let i = strokes.length - 1; i >= 0; i--) if (strokes[i].im && inPic(strokes[i], loop[0])) return [i]; return []; }
  return strokes.map((s, i) => (s.stamp || s.im ? (inside(mid(s), loop) ? i : -1) : s.pts.filter(p => inside(p, loop)).length * 2 >= s.pts.length ? i : -1)).filter(i => i >= 0);
}
// 把筆畫畫成圖（備份、Excel 用）
export function inkCanvas(ink) { const cv = document.createElement('canvas'); annotator(cv, null, () => {}, ink.strokes, ink); return cv; }
// 筆畫存檔前去掉太密的點，檔案才不會一直變大
const thin = pts => { const out = []; for (const p of pts) { const l = out[out.length - 1]; if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) >= 1.2) out.push(p); } const z = pts[pts.length - 1]; if (out[out.length - 1] !== z) out.push(z); return out.map(p => p.map(n => Math.round(n * 10) / 10)); };
export const MAXH = 6000;
// 平滑：沿著筆畫的長度取高斯平均，頭尾不動。s 是平均的範圍（畫布點數）。
// 舊一點的 Safari 給網頁的筆尖座標只有整數，直接畫會變成一格一格的階梯，看起來就是手在抖。
export function smooth(pts, s) {
  const n = pts.length; if (n < 3 || !(s > 0)) return pts;
  const L = [0]; for (let i = 1; i < n; i++) L[i] = L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let a = 0; return pts.map((p, i) => {
    const r = Math.min(s * 2.5, L[i], L[n - 1] - L[i]); if (r < 1e-6) return p;
    while (L[i] - L[a] > s * 2.5) a++;
    let x = 0, y = 0, w = 0; for (let j = a; j < n && L[j] - L[i] <= r; j++) { const d = L[j] - L[i]; if (d < -r) continue; const g = Math.exp(-d * d / (2 * s * s)); x += g * pts[j][0]; y += g * pts[j][1]; w += g; }
    return [x / w, y / w];
  });
}
// 幾根手指同時點兩下（和 Goodnotes 一樣：兩指是退一步，三指是重做）。手掌、筆、有移動都不算
export function fingerTaps(el, on, busy = () => false) {
  let n = 0, t0 = 0, ok = true, from = new Map(), last = null;
  el.addEventListener('touchstart', e => { if (!from.size) { n = 0; t0 = Date.now(); ok = true; } for (const t of e.changedTouches) { from.set(t.identifier, [t.clientX, t.clientY]); if (t.touchType === 'stylus' || t.radiusX > 45) ok = false; } n = Math.max(n, e.targetTouches.length); if (busy()) ok = false; }, { passive: true });
  el.addEventListener('touchmove', e => { for (const t of e.changedTouches) { const p = from.get(t.identifier); if (p && Math.hypot(t.clientX - p[0], t.clientY - p[1]) > 14) ok = false; } }, { passive: true });
  const end = e => { for (const t of e.changedTouches) from.delete(t.identifier); if (e.type === 'touchcancel') ok = false; if (from.size) return; const now = Date.now(); if (!ok || n < 2 || n > 3 || now - t0 > 300) { last = null; return; } if (last?.n === n && now - last.t < 450) { last = null; on(n); } else last = { n, t: now }; };
  el.addEventListener('touchend', end, { passive: true }); el.addEventListener('touchcancel', end, { passive: true });
}
// opt.inline：場記表裡的手寫區。只有筆（和滑鼠）能寫，手指留給捲動；寫到底會自己變長。
export function annotator(canvas, img, onChange, saved = [], size0 = null, onSelect = () => {}, opt = {}) {
  const W = img ? img.naturalWidth : size0?.w || 2048; let H = img ? img.naturalHeight : size0?.h || 1536; const U = opt.inline || opt.byW ? W : Math.max(W, H);
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d'), hist = [], redo = [];
  let strokes = [...saved], cur = null, under = null, underOf = null, told = false, pen = penSeen, color = opt.color || (img ? '#ff3b30' : '#111111'), size = 1, tool = opt.tool || 'pen', sel = [], armed = null, still = null; // armed：選好、還沒放下去的圖章
  const draw = (s, c = canvas.getContext('2d')) => {
    if (s.stamp) return drawStamp(s, c);
    if (s.im) { const i = pics.get(s.im), [[x, y], [X, Y]] = s.pts; if (i) c.drawImage(i, x, y, X - x, Y - y); else { c.fillStyle = '#ddd'; c.fillRect(x, y, X - x, Y - y); } return; }
    c.strokeStyle = c.fillStyle = s.color; c.lineCap = c.lineJoin = 'round'; c.lineWidth = s.w;
    const p = s.pts;
    if (p.length === 1) { c.beginPath(); c.arc(p[0][0], p[0][1], s.w / 2, 0, 7); c.fill(); return; }
    c.beginPath(); c.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length - 1; i++) c.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
    c.lineTo(p[p.length - 1][0], p[p.length - 1][1]); c.stroke();
  };
  const list = (l, x = c) => { l.forEach(s => s.im && draw(s, x)); l.forEach(s => drawView(s, x)); l.forEach(s => s.im || draw(s, x)); };
  const selBox = () => { const [a, b, d, e] = box(sel.map(i => strokes[i])), m = U * 0.012; return [a - m, b - m, d + m, e + m]; };
  const dash = path => { for (const [k, off] of [['#fff', 0], ['#0a6cff', U * 0.006]]) { c.strokeStyle = k; c.lineWidth = U * 0.0016; c.setLineDash([U * 0.006, U * 0.006]); c.lineDashOffset = off; c.beginPath(); path(); c.stroke(); } c.setLineDash([]); };
  const paper = x => { if (img) x.drawImage(img, 0, 0, W, H); else { x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); } };
  // 寫字時底下的筆畫不變：先畫成一張放著，每次移動只疊上正在寫的這一筆，字多了也不會變慢
  const rest = () => {
    const moving = cur?.mode === 'move' || cur?.mode === 'turn', key = moving ? cur.before : strokes;
    if (moving && sel.some(i => strokes[i].im)) { paper(c); return list(strokes); } // 圖在最底下，移動時要整張重畫
    if (!under) under = document.createElement('canvas');
    if (underOf?.key !== key || underOf.moving !== moving || under.height !== H || under.width !== W) { under.width = W; under.height = H; const x = under.getContext('2d'); paper(x); list(moving ? key.filter((s, i) => !sel.includes(i)) : key, x); underOf = { key, moving }; }
    c.drawImage(under, 0, 0); if (moving) list(sel.map(i => strokes[i]));
  };
  const all = (marks = true) => {
    if (cur && cur.mode !== 'erase') rest(); else { paper(c); list(strokes); }
    if (cur?.mode === 'pen') draw(cur); else if (cur?.mode === 'stamp') list([cur.s]);
    if (!marks) return;
    if (cur?.mode === 'loop') dash(() => cur.pts.forEach((p, i) => (i ? c.lineTo(...p) : c.moveTo(...p))));
    if (cur?.mode === 'erase') dash(() => c.arc(cur.last[0], cur.last[1], eraser, 0, 7));
    const one = lone(); if (one) { // 選到一個圖章：本體外面一圈，加上可以拖的圓點
      dash(() => { if (one.im) c.rect(...one.pts[0], one.pts[1][0] - one.pts[0][0], one.pts[1][1] - one.pts[0][1]); else if (isBar(one)) { c.moveTo(...one.pts[0]); c.lineTo(...one.pts[1]); } else c.arc(...one.pts[0], one.w * 1.6, 0, 7); });
      for (const i of grips(one)) { c.beginPath(); c.arc(...one.pts[i], U * .011, 0, 7); c.fillStyle = '#0a6cff'; c.fill(); c.strokeStyle = '#fff'; c.lineWidth = U * .003; c.stroke(); }
    } else if (sel.length) dash(() => { const [a, b, d, e] = selBox(); c.rect(a, b, d - a, e - b); });
  };
  const eraser = U * 0.014;
  const pick = l => { sel = l; onSelect(l.length, lone()); };
  const lone = () => { const s = sel.length === 1 && strokes[sel[0]]; return s && (s.stamp || s.im) ? s : null; }, grips = s => (s.im ? [1] : handles(s)), hit = (s, p, m) => (s.im ? inPic(s, p) : onStamp(s, p, m));
  const finger = () => U * .01 + 12 * W / (canvas.getBoundingClientRect().width || W); // 手指的寬容：圖多大都差不多
  const top = p => { for (let i = strokes.length - 1; i >= 0; i--) if (strokes[i].stamp && onStamp(strokes[i], p, 0)) return i; return -1; };
  // 選著的圖章，點到哪裡：圓點是轉方向，本體是移動
  const grip = p => { const s = lone(); if (!s) return null; const h = grips(s).find(i => Math.hypot(p[0] - s.pts[i][0], p[1] - s.pts[i][1]) <= U * .011 + finger()); return h !== undefined && !(s.im || isBar(s) ? false : onStamp(s, p)) ? { mode: 'turn', h } : hit(s, p, finger() / 2) ? { mode: 'move', from: p } : null; };
  const done = before => { redo.length = 0; if (before) hist.push(before); if (hist.length > 60) hist.shift(); onChange(strokes.length); };
  const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
  const fingers = new Set(); // 現在碰著這張畫布的手指
  const whole = e => Number.isInteger(e.clientX) && Number.isInteger(e.clientY);
  const start = (e, p) => {
    const g = { id: e.pointerId, before: strokes };
    if (armed) { pick([]); return { ...g, mode: 'stamp', from: p, s: makeStamp(armed, U, strokes, p) }; }
    const hold = tool === 'erase' ? null : grip(p); if (hold) return { ...g, ...hold };
    if (tool === 'erase') { pick([]); strokes = rub(strokes, p, p, eraser); return { ...g, mode: 'erase', last: p }; }
    if (tool === 'select') {
      const i = top(p); if (i >= 0 && !sel.includes(i)) { pick([i]); return { ...g, mode: 'move', from: p }; }
      if (sel.length) { const [a, b, d, f] = selBox(); if (p[0] >= a && p[0] <= d && p[1] >= b && p[1] <= f) return { ...g, mode: 'move', from: p }; }
      pick([]); return { ...g, mode: 'loop', pts: [p] };
    }
    if (lone()) pick([]);
    return { ...g, mode: 'pen', color, w: U * 0.0035 * size, pts: [p], raw: [p], k: W / (canvas.getBoundingClientRect().width || W), whole: whole(e), t: e.timeStamp };
  };
  // 筆畫存成小數一位；沒變的筆畫一直用同一份，不重複佔記憶體
  const norm = new WeakMap(), tidy = s => { let r = norm.get(s); if (!r) { r = { ...(s.stamp ? { stamp: s.stamp, t: s.t } : {}), ...(s.im ? { im: s.im } : {}), ...(s.sc ? { sc: s.sc } : {}), color: s.color, w: s.w, pts: s.pts.map(p => p.map(n => Math.round(n * 10) / 10)) }; norm.set(s, r); norm.set(r, r); } return r; };
  const grow = low => { if (!(opt.inline || opt.grow) || low <= H - 110) return; const h = Math.min(MAXH, Math.ceil(low + 300)); if (h > H) { H = h; canvas.height = H; } else if (H >= MAXH && !told) { told = true; opt.onFull?.(); } };
  // 停住變整齊的：先記手畫的那一筆，再換成整齊的，所以退一步會先回到手畫的樣子
  const put = g => { const b = strokes, one = { color: g.color, w: g.w, pts: thin(g.pts) }; strokes = [...b, one]; if (g.shape) { hist.push(b); g.before = strokes; strokes = [...b, { ...one, pts: g.shape }]; } };
  // 筆停著不動 0.6 秒。手會有一點點抖，螢幕上 5 點以內都算沒動。計時器晚到表示剛才太忙，筆的訊號可能還在排隊，不能當成停住
  const rest0 = () => { clearTimeout(still); still = null; }, hold = (g, p) => {
    if (g.mode !== 'pen' || g.kind) return; if (still && g.stop && Math.hypot(p[0] - g.stop[0], p[1] - g.stop[1]) < 5 * g.k) return; g.stop = p; rest0(); const due = performance.now() + 600;
    still = setTimeout(() => { still = null; if (cur !== g) return; if (performance.now() - due > 120) return hold(g, p); const r = shapeOf(g.raw, g.k); if (!r) return; g.kind = r.kind; const [a, b, d, e] = box([g]); g.hand = g.pts; g.shape = g.pts = r.pts || thin(smooth(g.raw, Math.max(d - a, e - b) * .05)); all(); }, 600);
  };
  const set = g => { strokes = [...strokes, g.s]; armed = null; pick([strokes.length - 1]); opt.onStamp?.(); };
  const tap = g => { const [a, b, d, e] = box([g]); return Math.max(d - a, e - b) < U * .006 && top(g.pts[0]) >= 0; };
  const size1 = (s, p) => { const [a, b] = s.pts, x = b[0] - a[0], y = b[1] - a[1], k = Math.max(U * .05 / Math.max(x, y), ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y)); return { ...s, pts: [a, [a[0] + x * k, a[1] + y * k]] }; }; // 圖片：拖右下角放大縮小，比例不變
  const step = p => {
    if (cur.mode === 'erase') { strokes = rub(strokes, cur.last, p, eraser); cur.last = p; }
    else if (cur.mode === 'stamp') cur.s = makeStamp(armed, U, strokes, cur.from, p);
    else if (cur.mode === 'turn') strokes = cur.before.map((s, i) => (i === sel[0] ? (s.im ? size1(s, p) : turnStamp(s, cur.h, p)) : s));
    else if (cur.mode === 'move') { let x = p[0] - cur.from[0], y = p[1] - cur.from[1]; if (lone()) { const m = mid(cur.before[sel[0]]); x = Math.max(-m[0], Math.min(W - m[0], x)); y = Math.max(-m[1], Math.min(H - m[1], y)); } // 圖章不會拖到圖外面不見
      strokes = cur.before.map((s, i) => (sel.includes(i) ? { ...s, pts: s.pts.map(q => [q[0] + x, q[1] + y]) } : s)); }
    else if (cur.mode === 'pen') { if (cur.kind) { if (cur.kind === 'line') cur.shape = cur.pts = [cur.pts[0], level(cur.pts[0], p)]; return; } const l = cur.raw[cur.raw.length - 1]; if (l[0] !== p[0] || l[1] !== p[1]) cur.raw.push(p); }
    else cur.pts.push(p);
  };
  const even = g => { if (g.mode === 'pen' && !g.kind) g.pts = smooth(g.raw, g.k * (g.whole ? 1.6 : .8)); };
  canvas.addEventListener('pointerdown', e => {
    if (opt.inline && e.pointerType === 'touch') return;
    if (e.pointerType === 'pen') { if (cur && (!pen || cur.touch)) { strokes = cur.before; cur = null; } pen = penSeen = true; } // 手掌先碰到的不算
    // 第二根手指下來就不是在寫字：剛才那一點不算
    const second = e.pointerType === 'touch' && fingers.size > 0; if (e.pointerType === 'touch') fingers.add(e.pointerId);
    if (cur?.touch && e.pointerType === 'touch') { strokes = cur.before; cur = null; all(); return; }
    // 用過筆就不理手指，只有放圖章、拖選著的圖章例外；面積太大的是手掌
    if (cur || (e.pointerType === 'touch' && (second || (pen && (Math.max(e.width, e.height) > 60 || !(armed || (tool !== 'erase' && grip(at(e))))))))) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 筆已離開 */ }
    cur = start(e, at(e)); cur.touch = e.pointerType === 'touch'; hold(cur, at(e)); all();
  });
  canvas.addEventListener('pointermove', e => {
    if (!cur || e.pointerId !== cur.id) return;
    const list = cur.mode === 'move' ? [] : e.getCoalescedEvents?.() || [];
    // 有些 Safari 會把舊的點再送一次，順序亂掉線就會來回抖：時間比較早的不要
    const t0 = cur.t, old = x => x.timeStamp > 0 && x.timeStamp < cur.t, use = list.some(x => !(x.timeStamp > 0 && x.timeStamp < t0)) ? list : [e];
    for (const x of use) { if (x !== e && old(x)) continue; cur.t = Math.max(cur.t, x.timeStamp); if (cur.whole && !whole(x)) cur.whole = false; step(at(x)); }
    even(cur); hold(cur, at(e)); all();
  });
  const end = e => {
    if (!cur || e.pointerId !== cur.id) return;
    const g = cur; cur = null; rest0(); if (g.shape) g.pts = g.hand;
    if (g.mode === 'stamp') set(g); else if (g.mode === 'pen' && tap(g)) pick([top(g.pts[0])]); // 筆點一下圖章就是選它
    else if (g.mode === 'pen') { put(g); grow(box([g])[3]); } else if (g.mode === 'move') grow(box(strokes)[3]);
    if (g.mode === 'loop') pick(lasso(strokes, g.pts, U * 0.012));
    all(); if (strokes !== g.before) done(g.before);
  };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  for (const ev of ['pointerup', 'pointercancel', 'pointerout']) canvas.addEventListener(ev, e => fingers.delete(e.pointerId));
  all();
  return {
    // 有圈選時換顏色，改的是圈起來的字
    // 圖章的顏色是固定的（哪台機、什麼幕），換顏色是要換筆
    color(v) { if (sel.some(i => !strokes[i].stamp && !strokes[i].im)) { const b = strokes; strokes = b.map((s, i) => (sel.includes(i) && !s.stamp && !s.im ? { ...s, color: v } : s)); all(); done(b); return true; } if (sel.length) { pick([]); all(); } color = v; return false; },
    stamp(def) { armed = def; pick([]); all(); },
    // 貼一張圖：空白的畫布放到幾乎滿版（當底圖），已經有東西就放中間，旁邊留空
    addPic(im, w, h) { const b = strokes, k = Math.min(W / w, H / h) * (b.length || img ? .5 : .94), x = (W - w * k) / 2, y = (H - h * k) / 2; strokes = [...b, { im, color: '#888888', w: 1, pts: [[x, y], [x + w * k, y + h * k]] }]; armed = null; pick([strokes.length - 1]); all(); done(b); },
    dup() { if (!sel.length) return; const b = strokes, d = U * .04, n = sel.length; for (const i of [...sel]) { const s = b[i], c = { ...s, pts: s.pts.map(([x, y]) => [x + d, y + d]) }; delete c.sc; if (/^演員 \d+$/.test(s.t || '')) c.t = makeStamp({ kind: 'actor', label: '演員', color: s.color }, U, strokes, [0, 0]).t; strokes = [...strokes, c]; } pick(strokes.slice(-n).map((s, i) => strokes.length - n + i)); all(); done(b); },
    rename(t) { const s = lone(); if (!s?.stamp) return; const b = strokes; strokes = b.map(x => (x === s ? { ...x, t } : x)); pick(sel); all(); done(b); },
    one: lone, drop() { pick([]); all(); },
    // 換場景圖：只換掉上一張場景圖帶來的，自己加的都留著
    scene(p, id) { const b = strokes, k = Math.min(W / p.w, H / p.h), x = (W - p.w * k) / 2, y = (H - p.h * k) / 2, r = n => Math.round(n * 10) / 10; strokes = [...p.strokes.map(s => ({ ...s, sc: id, w: s.w * k, pts: s.pts.map(q => [r(q[0] * k + x), r(q[1] * k + y)]) })), ...b.filter(s => !s.sc)]; armed = null; pick([]); all(); done(b); },
    size: v => { size = v; }, tool(v) { tool = v; armed = null; pick([]); all(); },
    removeSel() { const b = strokes; strokes = b.filter((s, i) => !sel.includes(i)); pick([]); all(); done(b); },
    undo() { if (cur || !hist.length) return false; pick([]); redo.push(strokes); strokes = hist.pop(); all(); onChange(strokes.length); return true; },
    redo() { if (cur || !redo.length) return false; pick([]); hist.push(strokes); strokes = redo.pop(); all(); onChange(strokes.length); return true; },
    flat() { pick([]); all(false); }, count: () => strokes.length, busy: () => !!cur, writing: () => !!cur && !cur.touch, height: () => H,
    // 筆還沒放開就換頁：這一筆照樣存起來
    finish() { rest0(); if (!cur) return; const g = cur; cur = null; if (g.shape) g.pts = g.hand; if (g.mode === 'pen') put(g); else if (g.mode === 'stamp') set(g); if (strokes !== g.before) done(g.before); },
    free() { if (under) under.width = under.height = 0; under = underOf = null; },
    strokes: () => strokes.map(tidy),
  };
}
