// 畫完停住：把手畫的線變整齊。直線、弧線、圓、有轉角的線（牆、方框）；都不像就只是變平順。
const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const off = (p, a, b) => { const l = D(a, b); return l ? Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l : D(p, a); };
function rdp(p, eps) {
  let m = 0, k = 0; const z = p.length - 1; for (let i = 1; i < z; i++) { const d = off(p[i], p[0], p[z]); if (d > m) { m = d; k = i; } }
  return m > eps ? [...rdp(p.slice(0, k + 1), eps).slice(0, -1), ...rdp(p.slice(k), eps)] : [p[0], p[z]];
}
const turn = (a, b, c) => { const t = Math.abs(Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])) * 180 / Math.PI; return t > 180 ? 360 - t : t; };
// 差一點就水平或垂直：直接拉正
export const level = (a, b) => { const x = Math.abs(b[0] - a[0]), y = Math.abs(b[1] - a[1]), t = Math.tan(4 * Math.PI / 180); return y < x * t ? [b[0], a[1]] : x < y * t ? [a[0], b[1]] : b; };
// 轉角重複一次，畫出來才是尖的（一般筆畫是用曲線接起來的）
const sharp = v => v.flatMap((p, i) => (i && i < v.length - 1 ? [p, p] : [p]));
const bez = (c, t) => { const u = 1 - t; return [0, 1].map(k => u * u * u * c[0][k] + 3 * u * u * t * c[1][k] + 3 * u * t * t * c[2][k] + t * t * t * c[3][k]); };
function curve(p) { // 一條三次曲線，頭尾不動
  let T = [0]; for (let i = 1; i < p.length; i++) T[i] = T[i - 1] + D(p[i], p[i - 1]); T = T.map(t => t / T[p.length - 1]);
  const a = p[0], b = p[p.length - 1]; let c, e;
  for (let it = 0; it < 6; it++) {
    let aa = 0, ab = 0, bb = 0; const x = [0, 0], y = [0, 0];
    T.forEach((t, i) => { const u = 1 - t, A = 3 * u * u * t, B = 3 * u * t * t; aa += A * A; ab += A * B; bb += B * B; for (const k of [0, 1]) { const r = p[i][k] - u * u * u * a[k] - t * t * t * b[k]; x[k] += A * r; y[k] += B * r; } });
    const d = aa * bb - ab * ab; if (Math.abs(d) < 1e-9) return null;
    c = [a, [0, 1].map(k => (x[k] * bb - y[k] * ab) / d), [0, 1].map(k => (y[k] * aa - x[k] * ab) / d), b];
    const s = Array.from({ length: 201 }, (_, i) => bez(c, i / 200)); let j = 0; e = 0;
    T = p.map(q => { let m = Infinity; for (let i = j; i <= Math.min(200, j + 60); i++) { const l = D(q, s[i]); if (l < m) { m = l; j = i; } } e = Math.max(e, m); return j / 200; });
  }
  return { pts: Array.from({ length: 41 }, (_, i) => bez(c, i / 40)), e };
}
// k：螢幕一點等於畫布幾點。太小的（寫字）不處理，回傳 null
export function shapeOf(raw, k = 1) {
  const p = raw.filter((q, i) => !i || D(q, raw[i - 1]) > .01); if (p.length < 3) return null;
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), size = Math.max(x1 - x0, y1 - y0); if (size < 40 * k) return null;
  const a = p[0], b = p[p.length - 1], gap = D(a, b), L = p.reduce((n, q, i) => (i ? n + D(q, p[i - 1]) : 0), 0);
  if (gap > L * .85 && Math.max(...p.map(q => off(q, a, b))) < Math.max(gap * .06, 3 * k)) return { kind: 'line', pts: [a, level(a, b)] };
  const closed = gap < L * .15;
  if (closed) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    if (Math.min(rx, ry) > size * .1) {
      const e = Math.sqrt(p.reduce((n, q) => n + (Math.hypot((q[0] - cx) / rx, (q[1] - cy) / ry) - 1) ** 2, 0) / p.length);
      if (e < .11) { const r = Math.abs(rx - ry) < Math.max(rx, ry) * .12 ? [(rx + ry) / 2, (rx + ry) / 2] : [rx, ry]; return { kind: 'round', pts: Array.from({ length: 65 }, (_, i) => [cx + r[0] * Math.cos(i * Math.PI / 32), cy + r[1] * Math.sin(i * Math.PI / 32)]) }; }
      // 從離中心最遠的點（一定是轉角）開始找轉角
      let f = 0; p.forEach((q, i) => { if (D(q, [cx, cy]) > D(p[f], [cx, cy])) f = i; }); const ring = [...p.slice(f), ...p.slice(0, f + 1)]; let v = rdp(ring, size * .06).slice(0, -1);
      for (let i = 0; i < v.length && v.length > 3;) { if (turn(v[(i + v.length - 1) % v.length], v[i], v[(i + 1) % v.length]) < 28 || D(v[i], v[(i + 1) % v.length]) < size * .1) v.splice(i, 1); else i++; }
      if (v.length >= 3 && v.length <= 8 && v.every((q, i) => turn(v[(i + v.length - 1) % v.length], q, v[(i + 1) % v.length]) > 40)) {
        const flat = v.length === 4 && v.every((q, i) => { const n = v[(i + 1) % 4], t = Math.abs(Math.atan2(n[1] - q[1], n[0] - q[0])) * 180 / Math.PI % 90; return Math.min(t, 90 - t) < 12; });
        if (flat) v = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; return { kind: 'box', pts: sharp([...v, v[0]]) };
      }
    }
    return { kind: 'smooth' };
  }
  let v = rdp(p, size * .035); v = v.filter((q, i) => !i || i === v.length - 1 || (D(q, v[i - 1]) > size * .07 && D(q, v[v.length - 1]) > size * .07));
  if (v.length >= 3 && v.length <= 7 && v.every((q, i) => !i || i === v.length - 1 || turn(v[i - 1], q, v[i + 1]) > 50)) { for (let i = 1; i < v.length; i++) v[i] = level(v[i - 1], v[i]); return { kind: 'bend', pts: sharp(v) }; }
  const c = curve(p); return c && c.e < size * .07 ? { kind: 'curve', pts: c.pts } : { kind: 'smooth' };
}
