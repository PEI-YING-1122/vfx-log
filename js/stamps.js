// 平面圖圖章：存在筆畫的同一份清單裡，所以復原、草稿、備份、圈選都一起有。
// 一個圖章是 { stamp: 種類, t: 標籤, color, w: 本體半徑, pts }。
// 攝影機、燈、演員：pts = [中心, 朝向的圓點]；綠幕、藍幕：pts = [一端, 另一端]。沒有圖章功能的舊版會把它畫成一條線，不會壞。
import { CAM_NAMES } from './fields.js';
const CAM_COLORS = ['#c0392b', '#7d3cb5', '#00796b', '#a04000', '#34495e', '#ad1457', '#5d4037', '#37474f'];
const KINDS = { cam: { color: '#c0392b' }, actor: { color: '#1d2b36', label: '演員' }, light: { color: '#d98200', label: '燈' }, green: { color: '#1fa94c', label: '綠幕', bar: true }, blue: { color: '#1f55c8', label: '藍幕', bar: true }, cloth: { bar: true }, thing: {} }; // cloth 其他的布、thing 其他物件：自己加的圖章用
const camLabel = n => (n.length === 1 ? `${n} 機` : n);
// 這顆鏡頭可以用的圖章：每台機各一個
export const stampList = (cams, own = []) => [...cams.map(n => ({ kind: 'cam', cam: n, label: camLabel(n), color: CAM_COLORS[Math.max(0, CAM_NAMES.indexOf(n))] })), ...['actor', 'light', 'green', 'blue'].map(kind => ({ kind, label: KINDS[kind].label, color: KINDS[kind].color })), ...own.map(x => ({ kind: x.kind, label: x.label, color: x.color }))];
export const isBar = s => !!KINDS[s.stamp]?.bar;
// 很淺的顏色（白布）改用深色描邊和深色字，不然看不到
const pale = h => { const n = parseInt(h.slice(1), 16); return (n >> 16) * .3 + (n >> 8 & 255) * .59 + (n & 255) * .11 > 200; };
const ARM = 3.6; // 圓點離中心多遠（本體半徑的倍數）
const toward = (a, p, d) => { const x = p[0] - a[0], y = p[1] - a[1], l = Math.hypot(x, y) || 1; return [a[0] + x / l * d, a[1] + y / l * d]; };
const near = (p, a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0; return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y); };
// 放一個：點在 p，拖到 q（沒拖就用預設方向：朝上；幕是橫的，點的地方在中間）
export function makeStamp(def, U, strokes, p, q = p) {
  const w = Math.round(U * .024), far = Math.hypot(q[0] - p[0], q[1] - p[1]) > w * .8, s = { stamp: def.kind, color: def.color, w, t: def.label };
  if (def.kind === 'actor' && def.label === KINDS.actor.label) s.t = `${def.label} ${strokes.reduce((m, x) => (x.stamp === 'actor' ? Math.max(m, Number(/\d+$/.exec(x.t)?.[0] || 0)) : m), 0) + 1}`;
  s.pts = isBar(s) ? (far ? [p, q] : [[p[0] - w * 5, p[1]], [p[0] + w * 5, p[1]]]) : [p, far ? toward(p, q, w * ARM) : [p[0], p[1] - w * ARM]];
  return s;
}
export const handles = s => (isBar(s) ? [0, 1] : [1]);
export function turnStamp(s, i, p) {
  if (!isBar(s)) return { ...s, pts: [s.pts[0], toward(s.pts[0], p, s.w * ARM)] };
  const o = s.pts[1 - i], q = Math.hypot(p[0] - o[0], p[1] - o[1]) < s.w * 2 ? toward(o, p, s.w * 2) : p; return { ...s, pts: i ? [o, q] : [q, o] };
}
// 點 p 有沒有碰到本體；m 是手指的寬容
export const onStamp = (s, p, m = 0) => (isBar(s) ? near(p, s.pts[0], s.pts[1]) <= s.w * .6 + m : Math.hypot(p[0] - s.pts[0][0], p[1] - s.pts[0][1]) <= s.w * 1.15 + m);
// 橡皮擦從 a 擦到 b，有沒有碰到（碰到就整個拿掉）
export const rubStamp = (s, a, b, r) => { if (!isBar(s)) return near(s.pts[0], a, b) <= r + s.w; const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.max(1, r))); for (let i = 0; i <= n; i++) if (onStamp(s, [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n], r)) return true; return false; };
export const midStamp = s => (isBar(s) ? [(s.pts[0][0] + s.pts[1][0]) / 2, (s.pts[0][1] + s.pts[1][1]) / 2] : s.pts[0]);
// 本體的外框，圈選框用
export const edgeStamp = s => (isBar(s) ? s.pts : [s.pts[0]]).flatMap(([x, y]) => [[x - s.w, y - s.w], [x + s.w, y + s.w]]);

// 攝影機看得到的範圍、燈照的方向：示意，不是照焦段算的。先畫完全部的範圍再畫本體，才不會蓋到演員和字
export function drawView(s, c) {
  if (s.stamp !== 'cam' && s.stamp !== 'light') return; const w = s.w, [a, b] = s.pts, cam = s.stamp === 'cam', h = cam ? .32 : .42;
  c.save(); c.setLineDash([]); c.lineJoin = 'round'; c.fillStyle = c.strokeStyle = s.color; c.translate(...a); c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
  c.globalAlpha = .15; c.beginPath(); c.moveTo(w * .6, 0); c.arc(w * .6, 0, w * (cam ? 11 : 7), -h, h); c.closePath(); c.fill(); c.globalAlpha = .55; c.lineWidth = w * .07; c.stroke(); c.restore();
}
export function drawStamp(s, c, plain = false) {
  const w = s.w, [a, b] = s.pts, ang = Math.atan2(b[1] - a[1], b[0] - a[0]); c.save(); c.lineCap = c.lineJoin = 'round'; c.setLineDash([]); const light = pale(s.color), edge = light ? '#3a4046' : '#fff', text = light ? '#3a4046' : s.color; c.fillStyle = c.strokeStyle = s.color;
  if (isBar(s)) { c.lineCap = 'butt'; c.strokeStyle = edge; c.lineWidth = w * .95; c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke(); c.strokeStyle = s.color; c.lineWidth = w * .7; c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke(); }
  else {
    c.translate(...a); c.rotate(ang);
    c.lineWidth = w * .12; c.strokeStyle = edge;
    if (s.stamp === 'cam') { c.beginPath(); c.moveTo(w * .3, -w * .28); c.lineTo(w, -w * .58); c.lineTo(w, w * .58); c.lineTo(w * .3, w * .28); c.closePath(); c.fill(); c.stroke(); c.beginPath(); c.rect(-w, -w * .58, w * 1.45, w * 1.16); c.fill(); c.stroke(); }
    else if (s.stamp === 'light') { c.beginPath(); c.moveTo(-w * .8, -w * .42); c.lineTo(w * .2, -w * .42); c.lineTo(w * .75, -w * .85); c.lineTo(w * .75, w * .85); c.lineTo(w * .2, w * .42); c.lineTo(-w * .8, w * .42); c.closePath(); c.fill(); c.stroke(); }
    else if (s.stamp === 'thing') { c.beginPath(); c.rect(-w * .85, -w * .7, w * 1.7, w * 1.4); c.fill(); c.stroke(); }
    else { c.beginPath(); c.moveTo(w * .55, -w * .62); c.lineTo(w * 1.45, 0); c.lineTo(w * .55, w * .62); c.closePath(); c.fill(); c.beginPath(); c.arc(0, 0, w * .85, 0, 7); c.fill(); c.stroke(); }
    c.rotate(-ang); c.translate(-a[0], -a[1]);
  }
  if (!plain && s.t) { // 字永遠是正的，放在本體的後面，才不會蓋到前方
    const m = midStamp(s), n = /^演員 (\d+)$/.exec(s.t)?.[1]; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    if (n) { c.fillStyle = '#fff'; c.font = `700 ${w}px sans-serif`; c.fillText(n, m[0], m[1] + w * .05); } c.fillStyle = text;
    const up = isBar(s) ? [-Math.sin(ang), Math.cos(ang)] : [-Math.cos(ang), -Math.sin(ang)], k = isBar(s) && up[1] < 0 ? -1 : 1, far = Math.abs(up[0] * up[1]) * 1.6, x = m[0] + up[0] * k * w * (isBar(s) ? 1.9 + far : 2.5), y = m[1] + up[1] * k * w * (isBar(s) ? 1.5 + far : 2.1);
    c.font = `600 ${w * 1.15}px sans-serif`; c.strokeStyle = '#fff'; c.lineWidth = w * .3; c.strokeText(n ? '演員' : s.t, x, y); c.fillText(n ? '演員' : s.t, x, y);
  }
  c.restore();
}
