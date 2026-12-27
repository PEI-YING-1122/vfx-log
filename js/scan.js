// 手寫場記表：把讀出來的一頁變成「要人看的一格一格」，確認後變成 App 的場記表和 Take。純函式，不碰畫面。
// 規則：有把握的（ok）直接用；沒把握的沒有人確認（done）就留空白，文字裡看不清的字用 □，不拿猜的去填。
import * as M from './model.js';
import { shotField, CAM_NAMES } from './fields.js';

export const SCENE_RE = /^(?:EP(\d+)-)?S(\d+[A-Za-z]?)(?:-(.+))?$/i;
const MACH = ['iso', 'shutter', 'wb', 'fps', 'res'], NAME = { focal: '焦段', iso: 'ISO', shutter: '開角度', wb: '色溫', fps: 'FPS', res: '解析度' };
const clips = f => { const a = Number(f.clip?.slice(1)), b = Number((f.to || f.clip)?.slice(1)); return Array.from({ length: b >= a && b - a < 40 ? b - a + 1 : 1 }, (_, i) => `C${String(a + i).padStart(3, '0')}`); }; // 連號 C001-3 是三條
export const clipName = f => (f.to ? `${f.clip}～${f.to}` : f.clip);
// 「mo&現場」＝有側錄 mo ＋ 有側錄現場（使用者 2026-12-27 確認）
export const isSide = v => /^(有?側?錄(mo&?(現場)?|現場)|mo&?現場)$/i.test(plain(v)); const isBall = v => /^有?((光球|灰球)色?[板版卡]?|色[板版卡])$/.test(plain(v)), isStill = v => plain(v) === '定鏡';
const plain = s => String(s || '').replace(/[\s,，.。、*＊★☆]/g, '');
const uniq = l => [...new Set(l)];
// 一段字。把握不夠的字先換成 □，候選字（含模型第一個猜的）放在 subs 讓人點
function text(id, label, t, to, on = true) {
  const fix = t.side || t.ball || t.voc, sure = fix ? plain(fix).toLowerCase() === plain(t.v).toLowerCase() : t.ok, ch = [...(t.v || '')];
  const mask = () => ch.map((c, i) => ((t.bad || []).includes(i) ? '□' : c)).join('').trim();
  if (fix) return { id, label, kind: 'text', to, on, v: fix, raw: sure ? undefined : mask() || '□', ok: sure, alt: sure ? [] : [fix], subs: [], box: t.box, side: !!t.side, ball: !!t.ball };
  const subs = (t.bad || []).map(i => ({ i, c: uniq([ch[i], ...(t.alts?.[i] || [])].map(c => (c === '（' ? '(' : c === '）' ? ')' : c))).filter(c => c && c.trim()).slice(0, 5) }));
  return { id, label, kind: 'text', to, on, v: ch.map((c, i) => (subs.some(s => s.i === i) ? '□' : c)).join('').trim(), ok: !!ch.length && !subs.length, subs, box: t.box };
}
const val = (id, label, x, more = {}) => ({ id, label, kind: 'val', v: x.ok ? x.v : '', ok: !!x.ok, alt: uniq([x.v, ...(x.alt || [])]).filter(Boolean).slice(0, 5), box: x.box, hid: !!x.hid, ...more });

const REG = { iso: [366, 128, 464, 176], shutter: [555, 128, 644, 176], focal: [706, 128, 854, 176], wb: [364, 228, 464, 272], fps: [698, 228, 806, 272], res: [536, 228, 642, 272] };
// 畫的圖不轉文字：平面圖（灰底板子）、分鏡圖上面和旁邊的字都算圖。照片旁邊的零星符號也一起收起來
const R0 = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 }), grow = (b, x, y, d = y) => ({ x1: Math.max(0, b.x1 - x), y1: Math.max(0, b.y1 - y), x2: Math.min(1091, b.x2 + x), y2: Math.min(1543, b.y2 + d) }), hits = (r, b) => { const x = (b.x1 + b.x2) / 2, y = (b.y1 + b.y2) / 2; return x > r.x1 && x < r.x2 && y > r.y1 && y < r.y2; };
export function itemsOf({ F: F0, files, rows: rows0, low, art = {} }) {
  const plan = (art.panels || []).filter(b => b.x2 - b.x1 > 250 && b.y2 - b.y1 > 90).map(b => ({ box: grow(b, 40, 34, 14), name: '平面圖' })), hard = [...plan, ...(art.boards || []).map(b => ({ box: grow(b, 12, 20, 40), name: '分鏡圖' }))], soft = (art.photos || []).map(b => ({ box: grow(b, 34, 44), name: '照片上的標記' }));
  const keepT = l => (l || []).filter(t => { const r = t.box && !t.side && !t.ball && hard.find(q => hits(q.box, t.box) && !(q.name === '分鏡圖' && t.ok && [...plain(t.v)].length > 2)); if (r) { r.n = (r.n || 0) + 1; if (t.ok && [...plain(t.v)].length > 1) (r.w ||= []).push(t.v); } return !r; });
  const F = { ...F0 }, rows = rows0.map(r => (r.notes ? { ...r, notes: keepT(r.notes) } : r)); for (const k of ['cg', 'info', 'caption', 'other', 'rest', 'miss']) if (F0[k]) F[k] = keepT(F0[k]);
  // 手畫的小圖：一筆比字大很多。旁邊沒讀到的筆畫算同一張圖。大小在中間的說不準，要人看
  const draw = (F.miss || []).filter(m => m.big > 52).map(m => ({ box: grow(m.box, 6, 6), name: '手畫的圖', n: 1, ask: m.big <= 72 })), close = (a, b) => a.x1 < b.x2 + 50 && b.x1 < a.x2 + 50 && a.y1 < b.y2 + 50 && b.y1 < a.y2 + 50, join = (a, b) => ({ x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) });
  if (draw.length) { F.miss = F.miss.filter(m => { if (m.big > 52) return false; const d = draw.find(q => close(q.box, m.box)); if (d) { d.box = join(d.box, m.box); d.n++; } return !d; }); for (let i = draw.length - 1; i > 0; i--) { const d = draw.slice(0, i).find(q => close(q.box, draw[i].box)); if (d) { d.box = join(d.box, draw[i].box); d.n += draw[i].n; d.ask &&= draw[i].ask; draw.splice(i, 1); } } }
  if (F.rest) F.rest = F.rest.filter(t => !(t.box && [...(t.v || '')].length < 3 && hits(R0(300, 180, 1066, 330), t.box))); // 圈的線被當成字：圈選已經另外讀了
  const out = [], letters = uniq([...files.map(f => f.card?.[0]), ...['focal', ...MACH].flatMap(k => (F[k] || []).map(x => x.cam))].filter(c => c && CAM_NAMES.includes(c))).sort(), circled = F.cam.v.filter(c => CAM_NAMES.includes(c)), cams = uniq([...circled, ...letters]).sort((a, b) => CAM_NAMES.indexOf(a) - CAM_NAMES.indexOf(b));
  const R = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
  (F.scene.length ? F.scene : [{ v: '', ok: false, box: R(60, 110, 310, 178) }]).slice(0, 3).map(x => ({ ...x, ok: x.ok && !!sceneOf(x.v), alt: [x.v, ...(x.alt || [])].filter(sceneOf), v: sceneOf(x.v) ? x.v : '' })).forEach((x, i) => out.push(val(i ? `scene${i + 1}` : 'scene', i ? '另一場' : '場次、鏡號', x, { how: 'scene' })));
  out.push(val('date', '日期', F.date[0] || { v: '', ok: false, box: R(800, 60, 1085, 122) }, { how: 'date' }));
  const camSure = F.cam.ok && circled.length > 0 && letters.every(c => circled.includes(c)) && files.every(f => f.card || !f.clip);
  out.push({ id: 'cam', label: '攝影機', kind: 'set', opts: CAM_NAMES.filter(c => 'ABCD'.includes(c) || c.length > 1), v: cams, ok: camSure, guess: !circled.length && cams.length > 0, box: R(505, 278, 812, 326), hid: F.cam.hid.length > 0 });
  for (const k of ['focal', ...MACH]) {
    const l = F[k] || [], two = l.some(x => x.cam);
    if (!l.length) { out.push({ id: k, label: NAME[k], kind: 'val', v: '', ok: true, blank: true, alt: [], box: R(...REG[k]), how: 'num' }); continue; }
    if (two || (k === 'focal' && cams.length > 1)) { // 分機寫的
      const free = l.filter(x => !x.cam); for (const c of uniq([...cams, ...l.map(x => x.cam)].filter(Boolean))) { const x = l.find(q => q.cam === c), same = l.filter(q => q.cam === c).length > 1; if (x) out.push(val(`${k}:${c}`, `${c} 機${NAME[k]}`, same ? { ...x, ok: false } : x, { how: 'num' })); else if (free.length) out.push(val(`${k}:${c}`, `${c} 機${NAME[k]}`, { v: '', ok: false, alt: uniq(free.flatMap(q => [q.v, ...(q.alt || [])])), box: free[0].box }, { how: 'num' })); else out.push(val(`${k}:${c}`, `${c} 機${NAME[k]}`, { v: '', ok: false, alt: [], box: R(...REG[k]) }, { how: 'num' })); } // 別台機有寫、這台沒讀到
    } else out.push(val(k, NAME[k], l.length > 1 ? { ...l[0], ok: false, alt: uniq(l.flatMap(x => [x.v, ...(x.alt || [])])) } : l[0], { how: 'num' }));
  }
  const area = { size: R(300, 180, 812, 226), io: R(850, 180, 1066, 226), dn: R(805, 228, 1066, 274), fxType: R(775, 368, 1066, 434) };
  for (const k of ['size', 'io', 'dn', 'fxType']) {
    const f = shotField[k], x = F[k];
    // 兩台機、圈了兩種景別：旁邊通常另外寫了 A、B，要人看一下哪台是哪個
    if (k === 'size' && cams.length > 1 && x.v.length === cams.length) { for (const c of cams) out.push({ id: `size:${c}`, label: `${c} 機景別`, kind: 'set', opts: x.v, v: [], ok: false, alt: x.v, box: area.size, hid: x.hid.length > 0 }); continue; }
    out.push({ id: k, label: f.short || f.label, kind: 'set', opts: f.opts, v: x.v, ok: x.ok && (f.multi || x.v.length < 2), box: area[k], hid: x.hid.length > 0, blank: !x.v.length && !x.hid.length && x.ok });
  }
  F.place.forEach((t, i) => out.push(text(`place${i || ''}`, '劇中地', t, 'place')));
  F.cg.forEach((t, i) => out.push(text(`cg${i}`, 'CG 內容', t, t.side || /側錄/.test(t.v) ? 'remark' : 'fxWhat')));
  F.info.forEach((t, i) => {
    // 機高：機位的字母常常漏讀，數字也可能是別的尺寸，所以一律只當候選，要人點過才算
    const m = /^(all|[A-D])?機?高?約?(\d(?:\.\d+)?)m$/i.exec(plain2(t.v)); if (m && (m[1] || /高|約/.test(t.v))) for (const c of m[1]?.length === 1 ? [m[1].toUpperCase()] : cams) { const h = String(Number(m[2])), was = out.find(x => x.id === `height:${c}`); if (!was) out.push(val(`height:${c}`, `${c} 機機高`, { v: h, ok: false, alt: [], box: t.box }, { how: 'num' })); else if (!was.alt.includes(h)) { was.alt.push(h); was.box = { x1: Math.min(was.box.x1, t.box.x1), y1: Math.min(was.box.y1, t.box.y1), x2: Math.max(was.box.x2, t.box.x2), y2: Math.max(was.box.y2, t.box.y2) }; } }
    else out.push(text(`info${i}`, '攝影機資訊', t, isStill(t.v) && t.ok ? 'move' : 'remark'));
  });
  F.caption.forEach((t, i) => out.push(text(`cap${i}`, '畫面內容', t, 'remark')));
  const thin = t => t.box && t.box.y2 - t.box.y1 < 24 && t.bad?.length === [...(t.v || '')].length; // 很扁又一個字都認不出來：多半是線或照片邊
  (F.top || []).forEach((t, i) => out.push(text(`top${i}`, '欄位外面寫的', t, 'remark')));
  for (const [k, n] of [['cg', 'cg'], ['info', 'info'], ['cap', 'caption']]) (F[n] || []).forEach((t, i) => { const x = thin(t) && out.find(q => q.id === `${k}${i}` && q.kind === 'text'); if (x) x.on = false; });
  for (const x of out) if (x.kind === 'text' && /^(cg|info|cap|top)/.test(x.id) && [...x.v].length < 2 && !/[\u3400-\u9fff]/.test(x.v)) x.on = false; // 單獨一個符號或字母，多半是圈號或線條
  (F.miss || []).forEach((m, i) => out.push({ id: `miss${i}`, label: { cg: 'CG 內容', info: '攝影機資訊', caption: '畫面內容', notes: '說明', top: '欄位外面' }[m.at], kind: 'text', to: m.at === 'cg' ? 'fxWhat' : 'remark', on: true, v: '', ok: false, miss: true, alt: [], subs: [], box: m.box }));
  // 檔案。說明欄的字跟著同一列；那一列沒有檔號，就先不放（可能是分鏡圖上的字）
  files.forEach((f, i) => { const rw = rows.find(r => r.i === f.row), ball = rw?.ball, bt = (rw?.notes || []).find(t => t.ball), ballT = bt && { ok: plain(bt.ball).toLowerCase() === plain(bt.v).toLowerCase() }; out.push({ id: `file${i}`, label: '檔案', kind: 'file', row: f.row, card: f.card || '', clip: f.clip || '', to: f.to || '', ok: !!f.ok, rok: !!f.rok && (!ball || !!ballT?.ok), guess: !!ball && !ballT?.ok, result: f.result || '', take: ball ? 'ball' : 'take', alt: f.alt || [], struck: !!f.bad, box: f.box || R(107, 0, 406, 0), rowY: rows.find(r => r.i === f.row) }); });
  const cards = uniq(files.map(f => f.card).filter(c => c?.length === 4)); for (const x of out) if (x.kind === 'file') { x.cards = uniq([x.card, ...cards, ...(letters.length ? cards.flatMap(c => letters.map(l => l + c.slice(1))) : [])]).filter(c => c?.length === 4).slice(0, 5); const y = x.rowY; x.box = { x1: 100, y1: Math.min(y?.y1 ?? x.box.y1, x.box.y1 || 9999), x2: 410, y2: Math.max(y?.y2 ?? x.box.y2, x.box.y2) }; delete x.rowY; }
  // 文字的原圖給整欄寬：字框可能少框到頭尾，人要看得到沒讀到的字
  const wide = (re, x1, x2) => { for (const x of out) if (x.kind === 'text' && re.test(x.id)) x.box = { ...x.box, x1: Math.min(x1, x.box.x1), x2: Math.max(x2, x.box.x2) }; };
  for (const r of rows) (r.notes || []).forEach((t, i) => { const own = files.some(f => f.row === r.i); out.push(text(`note${r.i}_${i}`, own ? '說明' : '說明欄其他的字', t, own ? `row${r.i}` : 'remark', own && (/[\u3400-\u9fff]/.test(t.v) || plain(t.v).length > 2))); });
  // 照片旁邊沒有要放的零星符號：收進圖裡，不一條一條列
  for (let i = out.length - 1; i >= 0; i--) { const x = out[i]; if (x.kind !== 'text' || x.on) continue; const r = [...hard, ...soft].find(q => hits(q.box, x.box)); if (r) { r.n = (r.n || 0) + 1; out.splice(i, 1); } }
  wide(/^cg/, 775, 1085); wide(/^info/, 510, 775); wide(/^place/, 130, 320); wide(/^note/, 412, 900); wide(/^cap/, 60, 505);
  [...(F.other || []), ...F.rest].forEach((t, i) => out.push(text(`rest${i}`, '其他地方的字', t, 'remark', false)));
  [...hard, ...draw, ...soft].filter(r => r.n || r.name === '平面圖').forEach((r, i) => out.push({ id: `art${i}`, label: r.name, kind: 'art', ok: !r.ask, v: '', n: r.n || 0, w: r.w, alt: [], subs: [], box: r.box }));
  if (low) for (const x of out) if (x.kind !== 'art') { x.ok = false; if (x.kind === 'val') x.v = ''; if (x.kind === 'text') x.weak = true; } // 圖太小或壓縮太多：全部要人看過
  return out;
}
const plain2 = s => String(s || '').replace(/[\s:：]/g, '');

// 這一格還要不要人看
export const kindOf = f => (f.take === 'ball' && !f.rok && !f.done ? 'take' : f.take); // 「光球」兩個字沒把握，就不能當成灰球
export const open = x => (x.kind === 'text' ? x.on && !x.ok && !x.done : x.kind === 'file' ? !x.drop && !(x.done || (x.ok && x.rok)) : !x.ok && !x.done);
export const left = items => items.filter(open).length;
const filledV = v => (Array.isArray(v) ? v.length > 0 : !!v);
// 變焦寫成 24-70
export const focalOf = v => { const m = /^(\d+(?:\.\d+)?)\s*[-–~～]\s*(\d+(?:\.\d+)?)$/.exec(v); return m ? { from: m[1], to: m[2] } : v; };
export const camKnown = items => !!(use(items.find(x => x.id === 'cam')) || []).length || items.some(x => (x.kind === 'file' && !x.drop && (x.ok || x.done) && x.card) || (x.id.includes(':') && filledV(use(x))));
const use = x => (x && (x.ok || x.done || x.touched) ? x.v : '');
export const sceneOf = v => { const m = SCENE_RE.exec(String(v || '').trim()); return m ? { ep: m[1] ? M.normEp(m[1]) : '', scene: m[2], shotNo: m[3] || '' } : null; };
export const pageName = items => { const s = use(items.find(x => x.id === 'scene')); return s || '場次還沒確認'; };

// 確認完的一頁 → 一張場記表和它的 Take。看不清的檔號不亂填：寫進備註，照片裡有原圖
// 沒確認的字放進場記表時，一定看得出來沒確認：有 □ 的照原樣，沒有的後面註明
const said = x => { if (x.ok || x.done) return x.v; const s = x.raw || x.v; return s.includes('□') ? s : `${s}（沒確認）`; };
export function build(items, { project, recorder = '', device = '', cfg = null, photoId, now = Date.now() }) {
  const get = id => items.find(x => x.id === id), sc = sceneOf(use(get('scene'))) || { ep: '', scene: '', shotNo: '' }, date = use(get('date')), known = use(get('cam')) || [], files = items.filter(x => x.kind === 'file' && !x.drop).flatMap(f => (f.to && (f.ok || f.done) ? clips(f).map(clip => ({ ...f, clip, to: '' })) : [f]));
  const sure = f => f.ok || f.done, per = items.filter(x => x.id.includes(':') && filledV(use(x))).map(x => x.id.split(':')[1]), names = uniq([...known, ...(known.length ? [] : per), ...files.filter(sure).map(f => f.card[0])].filter(c => CAM_NAMES.includes(c))).sort(); const noCam = !names.length; if (noCam) names.push('A');
  const s = M.newShot({ project, story: sc.ep ? M.epLabel(sc.ep) : '', date: date || M.localDate(), recorder, device, cfg: null, ...sc }); s.createdAt = s.updatedAt = now;
  const lost = [], say = [], where = x => ((x.to === 'move' && !isStill(x.v)) || (x.to === 'fxWhat' && isSide(x.v)) ? 'remark' : x.to), txt = to => items.filter(x => x.kind === 'text' && x.on && where(x) === to && x.v && !(x.weak && !x.done)).flatMap(x => (to === 'remark' && isSide(x.v) && (x.ok || x.done) ? [/mo/i.test(x.v) && '有側錄 mo', /現場/.test(x.v) && '有側錄現場'].filter(Boolean) : [said(x)])); // 寫法和 App 裡的快選一樣
  // 人選的攝影機和紙上其他地方寫的不一樣：照人選的，但要留一句話，不能悄悄不見或冒出來
  if (!known.length && !noCam) say.push(`攝影機沒有選，${names.join('、')} 機是從焦段、檔號來的`); else if (!noCam) for (const n of names) if (!known.includes(n)) say.push(`${n} 機沒有選，因為有它的檔號所以留著`);
  const base = {}, info = {}; for (const x of items) if (x.kind === 'val' && use(x) && !/^(scene|date)/.test(x.id)) { const [k, c] = x.id.split(':'); if (c && !names.includes(c)) say.push(`${x.label} ${use(x)} 沒有放進去`); for (const n of c ? [c].filter(n => names.includes(n)) : names) (base[n] ||= {})[k] = k === 'focal' ? focalOf(use(x)) : k === 'res' ? `${use(x)}K` : use(x); }
  for (const k of ['size', 'io', 'dn', 'fxType']) { const v = use(get(k)); if (v?.length) info[k] = shotField[k].multi ? [...v] : v[0]; }
  for (const x of items) if (/^scene\d/.test(x.id) && use(x)) say.push(`同 ${use(x).replace(/-S/, '_S')}`);
  if (txt('place').length) info.place = txt('place').join('、'); if (txt('fxWhat').length) info.fxWhat = txt('fxWhat').join('\n');
  const day = date ? new Date(`${date}T00:00`).getTime() : now; // 手寫沒有每條的時間，排在當天最前面
  // Take：每台機的條數一樣、種類也一樣，才把第幾條對第幾條放在一起；不一樣就各記各的
  const good = files.filter(f => sure(f) && f.card && f.clip), by = names.map(n => good.filter(f => f.card[0] === n)).filter(l => l.length), pair = by.length > 1 && by.every(l => l.length === by[0].length && l.every((f, i) => kindOf(f) === kindOf(by[0][i]))) && files.every(f => good.includes(f));
  for (const f of files) if (!good.includes(f)) lost.push(`第 ${f.row + 1} 列`); // 看不清的檔號
  const sets = pair ? by[0].map((_, i) => by.map(l => l[i])) : good.map(f => [f]); let no = 0;
  const takes = sets.map((l, i) => ({ id: M.uid(), schema: s.schema, shotId: s.id, kind: kindOf(l[0]), no: kindOf(l[0]) === 'take' ? ++no : null, seq: i + 1, cams: Object.fromEntries(l.map(f => [f.card[0], { card: Number(f.card.slice(1)), clip: Number(f.clip.slice(1)), result: kindOf(f) === 'take' ? (f.rok || f.done ? f.result : '') : 'OK', diff: {} }])), note: uniq(l.flatMap(f => items.filter(x => x.kind === 'text' && x.on && x.to === `row${f.row}` && x.v && !(x.weak && !x.done) && !(isBall(x.v) && kindOf(f) === 'ball')).map(x => (l.length > 1 && by.length > 1 ? `${f.card[0]} 機：${said(x)}` : said(x))))).join('；'), tags: [], by: recorder, device, at: day + i, updatedAt: now, deletedAt: null }));
  // 那一條沒有建 Take，寫在旁邊的說明改放備註，不能跟著不見
  const unread = items.filter(x => x.kind === 'text' && x.on && !x.done && (x.miss || x.weak)).length; if (unread) say.push(`有 ${unread} 處字沒讀出來，見手寫原圖`);
  const orphan = items.filter(x => x.kind === 'text' && x.on && x.v && !(x.weak && !x.done) && /^row/.test(x.to) && !good.some(f => `row${f.row}` === x.to)).map(x => `第 ${Number(x.to.slice(3)) + 1} 列：${said(x)}`);
  if (noCam) say.push('攝影機沒有確認，先放在 A 機'); else if (get('cam') && !get('cam').ok && !get('cam').done && !get('cam').touched) say.push('攝影機沒有確認，見手寫原圖'); if (!date) say.push('日期看不清'); if (lost.length) say.push(`${lost.join('、')}的檔號看不清，見手寫原圖`);
  const remark = uniq([...say, ...txt('remark'), ...orphan]).join('\n'), move = txt('move').length ? ['定鏡'] : null;
  // 「Acam: 搖臂」這種：字留在備註，運鏡欄也勾起來
  const rig = {}; for (const x of items) if (/^info/.test(x.id) && x.on && x.v && (x.ok || x.done)) { const m = /^(?:([A-D])\s*(?:cam|機)?\s*[:：.]?)?\s*(.+)$/i.exec(x.v), w = ['手持', '搖臂'].filter(k => m?.[2].includes(k)); if (w.length) for (const n of m[1] ? [m[1].toUpperCase()] : names) (rig[n] ||= []).push(...w); }
  s.cams = names.map(n => { const c = M.applyPreset(M.newCam(n), cfg); const { res, ...b } = base[n] || {}; Object.assign(c.base, b, res && !String(c.base.res || '').startsWith(res) ? { res } : {}, move || rig[n] ? { move: uniq([...(move || []), ...(rig[n] || [])]) } : {}); /* 專案已經設定 4.6K Open Gate，紙上寫 4.6K，就留著比較完整的 */ c.info = M.clone({ ...info, ...(use(get(`size:${n}`))?.length ? { size: use(get(`size:${n}`)) } : {}), ...(remark ? { remark } : {}) }); return c; });
  s.paper = true; // 手寫匯入的，比對時看得出來是哪一張
  if (photoId) s.photos.push({ id: photoId, kind: 'note', takeId: null, at: now, by: recorder, deletedAt: null });
  return { shot: s, takes, paired: pair, split: by.length > 1 && !pair, lost: lost.length };
}
