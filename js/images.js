// 照片縮圖和畫記。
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

// 畫記：Apple Pencil 一碰到，就不再理會手指和手掌。
// 工具：pen 筆、erase 橡皮擦（擦到哪裡斷到哪裡）、select 圈選（移動、刪除、換顏色）。
const segDist = (p, a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0; return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y); };
const dense = (pts, step) => pts.flatMap((p, i) => { if (!i) return [p]; const a = pts[i - 1], n = Math.ceil(Math.hypot(p[0] - a[0], p[1] - a[1]) / step) || 1; return Array.from({ length: n }, (_, k) => [a[0] + (p[0] - a[0]) * (k + 1) / n, a[1] + (p[1] - a[1]) * (k + 1) / n]); });
const box = list => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const s of list) for (const [x, y] of s.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
const inside = ([x, y], poly) => { let r = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = poly[i], [c, d] = poly[j]; if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) r = !r; } return r; };
// 從 a 擦到 b，半徑 r：碰到的地方拿掉，剩下的留成幾段。
export function rub(strokes, a, b, r) {
  let hit = false;
  const out = strokes.flatMap(s => {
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
  if (Math.max(x1 - x0, y1 - y0) < near) { for (let i = strokes.length - 1; i >= 0; i--) if (strokes[i].pts.some((p, k, l) => segDist(loop[0], l[Math.max(0, k - 1)], p) <= near)) return [i]; return []; }
  return strokes.map((s, i) => (s.pts.filter(p => inside(p, loop)).length * 2 >= s.pts.length ? i : -1)).filter(i => i >= 0);
}
export function annotator(canvas, img, onChange, saved = [], size0 = null, onSelect = () => {}) {
  const W = img ? img.naturalWidth : size0?.w || 2048, H = img ? img.naturalHeight : size0?.h || 1536, U = Math.max(W, H);
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d'), hist = [];
  let strokes = [...saved], cur = null, pen = false, color = img ? '#ff3b30' : '#111111', size = 1, tool = 'pen', sel = [];
  const draw = s => {
    c.strokeStyle = c.fillStyle = s.color; c.lineCap = c.lineJoin = 'round'; c.lineWidth = s.w;
    const p = s.pts;
    if (p.length === 1) { c.beginPath(); c.arc(p[0][0], p[0][1], s.w / 2, 0, 7); c.fill(); return; }
    c.beginPath(); c.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length - 1; i++) c.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
    c.lineTo(p[p.length - 1][0], p[p.length - 1][1]); c.stroke();
  };
  const selBox = () => { const [a, b, d, e] = box(sel.map(i => strokes[i])), m = U * 0.012; return [a - m, b - m, d + m, e + m]; };
  const dash = path => { for (const [k, off] of [['#fff', 0], ['#0a6cff', U * 0.006]]) { c.strokeStyle = k; c.lineWidth = U * 0.0016; c.setLineDash([U * 0.006, U * 0.006]); c.lineDashOffset = off; c.beginPath(); path(); c.stroke(); } c.setLineDash([]); };
  const all = (marks = true) => {
    if (img) c.drawImage(img, 0, 0, W, H); else { c.fillStyle = '#fff'; c.fillRect(0, 0, W, H); }
    strokes.forEach(draw);
    if (cur?.mode === 'pen') draw(cur);
    if (!marks) return;
    if (cur?.mode === 'loop') dash(() => cur.pts.forEach((p, i) => (i ? c.lineTo(...p) : c.moveTo(...p))));
    if (cur?.mode === 'erase') dash(() => c.arc(cur.last[0], cur.last[1], eraser, 0, 7));
    if (sel.length) dash(() => { const [a, b, d, e] = selBox(); c.rect(a, b, d - a, e - b); });
  };
  const eraser = U * 0.014;
  const pick = l => { sel = l; onSelect(l.length); };
  const done = before => { if (before) hist.push(before); if (hist.length > 60) hist.shift(); onChange(strokes.length); };
  const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
  const start = (e, p) => {
    const g = { id: e.pointerId, before: strokes };
    if (tool === 'erase') { pick([]); strokes = rub(strokes, p, p, eraser); return { ...g, mode: 'erase', last: p }; }
    if (tool === 'select') {
      if (sel.length) { const [a, b, d, f] = selBox(); if (p[0] >= a && p[0] <= d && p[1] >= b && p[1] <= f) return { ...g, mode: 'move', from: p }; }
      pick([]); return { ...g, mode: 'loop', pts: [p] };
    }
    return { ...g, mode: 'pen', color, w: U * 0.0035 * size, pts: [p] };
  };
  const step = p => {
    if (cur.mode === 'erase') { strokes = rub(strokes, cur.last, p, eraser); cur.last = p; }
    else if (cur.mode === 'move') { const x = p[0] - cur.from[0], y = p[1] - cur.from[1]; strokes = cur.before.map((s, i) => (sel.includes(i) ? { ...s, pts: s.pts.map(q => [q[0] + x, q[1] + y]) } : s)); }
    else cur.pts.push(p);
  };
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'pen' && !pen) { pen = true; if (cur) { strokes = cur.before; cur = null; } }
    if (cur || (pen && e.pointerType === 'touch')) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 筆已離開 */ }
    cur = start(e, at(e)); all();
  });
  canvas.addEventListener('pointermove', e => {
    if (!cur || e.pointerId !== cur.id) return;
    const list = cur.mode === 'move' ? [] : e.getCoalescedEvents?.() || [];
    for (const x of list.length ? list : [e]) step(at(x));
    all();
  });
  const end = e => {
    if (!cur || e.pointerId !== cur.id) return;
    const g = cur; cur = null;
    if (g.mode === 'pen') strokes = [...strokes, { color: g.color, w: g.w, pts: g.pts }];
    if (g.mode === 'loop') pick(lasso(strokes, g.pts, U * 0.012));
    all(); if (strokes !== g.before) done(g.before);
  };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  all();
  return {
    // 有圈選時換顏色，改的是圈起來的字
    color(v) { if (sel.length) { const b = strokes; strokes = b.map((s, i) => (sel.includes(i) ? { ...s, color: v } : s)); all(); done(b); return true; } color = v; return false; },
    size: v => { size = v; }, tool(v) { tool = v; pick([]); all(); },
    removeSel() { const b = strokes; strokes = b.filter((s, i) => !sel.includes(i)); pick([]); all(); done(b); },
    undo() { pick([]); strokes = hist.pop() || strokes.slice(0, -1); all(); onChange(strokes.length); },
    flat() { pick([]); all(false); }, count: () => strokes.length,
    strokes: () => strokes.map(({ color: k, w, pts }) => ({ color: k, w, pts: pts.map(p => p.map(n => Math.round(n * 10) / 10)) })),
  };
}
