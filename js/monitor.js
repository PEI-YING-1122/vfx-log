// 從監看螢幕的照片讀出攝影機設定。這裡只負責「哪一段字是哪個欄位」，認字在 ocr-worker.js。
// 寧可少讀：一定要有單位或標題（120FPS、4000EI、3600K、50mm、T2.8）才算，光有一個數字不猜。
// sure 是「看得清楚，而且是常見的寫法和數值」。不 sure 的會列出來，但不先打勾，讓人對照原圖。
// lines：[{ t: '120FPS(24.00) 180.0', p: [每個字的把握], zero: [這個字的候選有沒有 0], x1, y1, x2, y2 }]
const D = '[0-9OoQ]', N = `${D}{1,6}(?:\\.${D}{1,3})?`, fix = s => s.replace(/[OoQ]/g, '0'), SURE = .8;
const FPS = { 23.97: '23.976', 23.98: '23.976' };
const num = s => String(Number(fix(s)));
const within = l => { const s = new Set(l); return n => s.has(n); };
const isFps = n => (Number.isInteger(n) && n >= 12 && n <= 240) || [23.97, 23.976, 23.98, 29.97, 47.95, 47.952, 59.94, 119.88].includes(n);
const isIso = within([100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1280, 1600, 2000, 2500, 2560, 3200, 4000, 5000, 5120, 6400, 8000, 10000, 12800, 16000, 20000, 25600]);
const isAngle = within([11.2, 22.5, 45, 90, 120, 144, 150, 172.8, 180, 200, 216, 270, 346, 358, 360]);
const isStop = n => !Number.isInteger(n) && n >= 1 && n <= 22;
const isWb = n => n >= 2500 && n <= 10000 && n % 50 === 0;
const isFocal = n => Number.isInteger(n) && n >= 8 && n <= 400;
// 這些字後面或同一行的數字是別的東西
const NO = { shutter: /TEMP|PAN|TILT|ROLL|FOV|HUMID|DUTCH|HUE|PHASE|HEAD/, iso: /(BASE|DUAL|NATIVE)\s*(?:E[I1L]|ISO)?\s*:?\s*$/, focal: /SUPER|FOCUS|DIST|SENSOR|CIRCLE|FULL|Ø|FILTER/, wb: /REMAIN|MONITOR|DISPLAY|FREE|SPACE|MEDIA|LUT/ };
const RATIO = /(?<![0-9:.])(17:9|16:9|3:2|6:5|4:3|1:1|OPEN ?GATE)(?![0-9:.])/; // 2.39:1、1.85:1 是畫面框線，不是錄影格式

export function parse(lines) {
  const got = [], L = lines.map(l => ({ ...l, T: l.t.toUpperCase().replace(/[：]/g, ':').replace(/[，]/g, ',') }));
  const conf = (l, a, b) => { let m = 1; for (let i = a; i < b; i++) { if (l.t[i] === ' ') continue; m = Math.min(m, /[OoQ]/.test(l.t[i]) && l.zero?.[i] ? Math.max(l.p[i], SURE) : l.p[i] ?? 0); } return m; };
  const add = (f, v, l, a, b, ok = true) => got.push({ f, v, p: conf(l, a, b), ok, box: { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 } });
  // re 的第 1 組是數字。數字前後如果還連著 - / , . : ~ × 或別的數字，代表只讀到一半（24-70、120/24、23,98、10:23:45）：不收。
  // 中間隔一個空白又是數字（23 976）：可能是漏了小數點，列出來但不算有把握
  const find = (f, l, re, lo, hi, fine, { make = num, no = null, sign = false, alone = false } = {}) => {
    for (const m of l.T.matchAll(re)) {
      const raw = m[1], n = Number(fix(raw)), a = m.index + m[0].indexOf(raw), b = a + raw.length, pre = l.T.slice(0, a), post = l.T.slice(b);
      if (!(n >= lo && n <= hi) || /(?:[-–~/,.×]\s*|\d:\s*|\dX\s*|\d)$/.test(sign ? pre.slice(0, -1) : pre) || /^\d|^\s*[-–~/×]\s*\d|^[,.:]\s*\d/.test(post) || (no && no.test(pre))) continue;
      add(f, make(raw), l, a, b, fine(n) && !(alone && /\d\s*$/.test(l.T.slice(0, m.index))) && !/\d\s+$/.test(pre) && !/^\s+\d/.test(post.replace(/^\s*(F[PR]S|E[I1L]|ISO|K|MM|[°º])/, '')));
    }
  };
  for (const l of L) {
    const b = { ...l, T: l.T.replace(/\([^)]*\)?/g, s => '|'.repeat(s.length)) }; // 括號裡是專案格率，不是拍攝格率
    const fps = s => FPS[num(s)] || num(s);
    find('fps', b, new RegExp(`(${N})\\s*F[PR]S`, 'g'), 1, 1000, isFps, { make: fps });
    find('fps', b, new RegExp(`(?<!${D}\\s?)F[PR]S\\s*:?\\s*(${N})`, 'g'), 1, 1000, isFps, { make: fps });
    find('shutter', b, new RegExp(`SHUTTER\\s*:?\\s*(${N})`, 'g'), 5, 360, isAngle);
    find('shutter', b, new RegExp(`(${N})\\s*[°º](?!\\s*[CF])`, 'g'), 11, 360, isAngle, { no: NO.shutter });
    find('shutter', b, new RegExp(`(?<!${D})4([1-3]\\d\\d\\.\\d)(?![0-9.])`, 'g'), 100, 360, () => false, { no: NO.shutter, sign: true }); // 前面的角度符號 ∠ 常被認成 4
    // 沒有標題也沒有單位：只有常見的角度才列出來，而且一定要人看過
    find('shutter', b, new RegExp(`(${D}{2,3}\\.${D})(?=\\s*$|\\s+[^A-Z%°\\s])`, 'g'), 45, 360, () => false, { no: NO.shutter, make: s => (isAngle(Number(fix(s))) ? num(s) : '') });
    find('iso', b, new RegExp(`(${N})\\s*E[I1L](?![A-Z])`, 'g'), 50, 204800, isIso);
    find('iso', b, new RegExp(`(?<![A-Z])(?:E[I1L]|ISO|ASA)\\s*:?\\s*(${N})`, 'g'), 50, 204800, isIso, { no: NO.iso, alone: true });
    find('wb', b, new RegExp(`(${N})\\s*K(?![A-Z0-9])`, 'g'), 1800, 15000, isWb, { no: NO.wb });
    find('focal', b, new RegExp(`(${N})\\s*MM(?![A-Z0-9])`, 'g'), 4, 1200, isFocal, { no: NO.focal });
    find('aperture', b, new RegExp(`(?:^|\\s)[TF]\\s?/?\\s?(${N})(?![A-Z])`, 'g'), .7, 22, isStop); // 整數（T 5）可能是 Take 號，不算有把握
    const fl = /(?:^|[^A-Z0-9])([A-H])[_ ]?([0-9OQ]{3})[_ ]?C([0-9OQ]{3})(?![0-9])/.exec(l.T); if (fl) { const a = fl.index + fl[0].indexOf(fl[1]); add('file', { cam: fl[1], card: Number(fix(fl[2])), clip: Number(fix(fl[3])) }, l, a, fl.index + fl[0].length); }
  }
  // 「50」和「mm」分成上下或左右兩塊
  for (const l of L) if (/^MM$/.test(l.T.trim())) { const h = l.y2 - l.y1, c = (l.x1 + l.x2) / 2, n = L.filter(o => new RegExp(`^${D}{1,3}(\\.${D})?$`).test(o.T.trim()) && ((Math.abs((o.x1 + o.x2) / 2 - c) < h * 1.6 && l.y1 - o.y2 < h && l.y1 - o.y1 > 0) || (Math.abs(o.y1 + o.y2 - l.y1 - l.y2) < h && l.x1 - o.x2 < h && l.x1 > o.x1))).sort((a, b) => (l.y1 - a.y1) + (l.x1 - a.x1) - (l.y1 - b.y1) - (l.x1 - b.x1))[0]; if (n && Number(fix(n.T)) >= 4) { add('focal', num(n.T.trim()), n, 0, n.t.length, isFocal(Number(fix(n.T)))); Object.assign(got[got.length - 1].box, { x1: Math.min(n.x1, l.x1), y2: Math.max(n.y2, l.y2), x2: Math.max(n.x2, l.x2) }); } }
  // 解析度：5K 和 17:9 常常是兩塊，要靠在一起才湊成一個
  const ks = [], rs = []; for (const l of L) { const k = /(?<![0-9.,/-])(\d(?:\.\d)?)\s*K(?![A-Z0-9])/.exec(l.T), r = RATIO.exec(l.T); if (k && !/^0/.test(k[1])) ks.push([k[1], l, k.index, k.index + k[1].length]); if (r) rs.push([r[1].replace(/OPEN ?GATE/, 'Open Gate'), l, r.index, r.index + r[1].length]); }
  if (ks.length === 1) { const [k, l, a, b] = ks[0], h = (l.y2 - l.y1) * 2.5, near = rs.filter(([, o]) => o === l || (o.x1 < l.x2 + h && o.x2 > l.x1 - h && o.y1 < l.y2 + h && o.y2 > l.y1 - h)), r = new Set(near.map(x => x[0])).size === 1 && near[0]; got.push({ f: 'res', v: `${k}K${r ? ` ${r[0]}` : ''}`, p: Math.min(conf(l, a, b), r ? conf(r[1], r[2], r[3]) : 1), ok: !!r, box: r && r[1] !== l ? { x1: Math.min(l.x1, r[1].x1), y1: Math.min(l.y1, r[1].y1), x2: Math.max(l.x2, r[1].x2), y2: Math.max(l.y2, r[1].y2) } : { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 } }); }
  // 每個欄位留最有把握的。同一張照片讀到兩個不同的值（例如拍到兩台機的螢幕）就不算有把握，兩個都列給人選
  const out = [], key = v => JSON.stringify(v);
  for (const f of ['file', 'focal', 'aperture', 'iso', 'shutter', 'wb', 'fps', 'res']) {
    const l = got.filter(g => g.f === f && g.v !== '').sort((a, b) => b.ok - a.ok || b.p - a.p); if (!l.length) continue;
    const best = l[0], alt = [...new Map(l.map(g => [key(g.v), g.v])).values()].slice(0, 3);
    out.push({ f, v: best.v, alt: alt.length > 1 ? alt : [], sure: best.ok && best.p >= SURE && alt.length === 1, box: best.box });
  }
  return out;
}
