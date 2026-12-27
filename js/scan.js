// 手寫場記表：把讀出來的一頁變成「要人看的一格一格」，確認後變成 App 的場記表和 Take。純函式，不碰畫面。
// 規則：有把握的（ok）直接用；沒把握的沒有人確認（done）就留空白，文字裡看不清的字用 □，不拿猜的去填。
import * as M from './model.js';
import { shotField, CAM_NAMES } from './fields.js';

export const SCENE_RE = /^(?:EP(\d+)-)?S(\d+[A-Za-z]?)(?:-(.+))?$/i;
const MACH = ['iso', 'shutter', 'wb', 'fps'], NAME = { focal: '焦段', iso: 'ISO', shutter: '開角度', wb: '色溫', fps: 'FPS' };
const isSide = v => /^有?側?錄(mo&?(現場)?|現場)$/i.test(plain(v)), isBall = v => /^有?((光球|灰球)色?[板版卡]?|色[板版卡])$/.test(plain(v)), isStill = v => plain(v) === '定鏡';
const plain = s => String(s || '').replace(/[\s,，.。、*＊★☆]/g, '');
const uniq = l => [...new Set(l)];
// 一段字。把握不夠的字先換成 □，候選字（含模型第一個猜的）放在 subs 讓人點
function text(id, label, t, to, on = true) {
  const fix = t.side || t.ball, sure = fix ? plain(fix).toLowerCase() === plain(t.v).toLowerCase() : t.ok, ch = [...(t.v || '')];
  if (fix) return { id, label, kind: 'text', to, on, v: fix, ok: sure, alt: sure ? [] : [fix], subs: [], box: t.box, side: !!t.side, ball: !!t.ball };
  const subs = (t.bad || []).map(i => ({ i, c: uniq([ch[i], ...(t.alts?.[i] || [])]).filter(c => c && c.trim()).slice(0, 5) }));
  return { id, label, kind: 'text', to, on, v: ch.map((c, i) => (subs.some(s => s.i === i) ? '□' : c)).join('').trim(), ok: !!ch.length && !subs.length, subs, box: t.box };
}
const val = (id, label, x, more = {}) => ({ id, label, kind: 'val', v: x.ok ? x.v : '', ok: !!x.ok, alt: uniq([x.v, ...(x.alt || [])]).filter(Boolean).slice(0, 5), box: x.box, hid: !!x.hid, ...more });

const REG = { iso: [366, 128, 464, 176], shutter: [555, 128, 644, 176], focal: [706, 128, 854, 176], wb: [364, 228, 464, 272], fps: [698, 228, 806, 272] };
export function itemsOf({ F, files, rows, low }) {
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
  (F.res || []).concat(F.top || []).forEach((t, i) => out.push(text(`top${i}`, '欄位外面寫的', t, 'remark')));
  for (const x of out) if (x.kind === 'text' && /^(cg|info|cap|top)/.test(x.id) && [...x.v].length < 2 && !/[\u3400-\u9fff]/.test(x.v)) x.on = false; // 單獨一個符號或字母，多半是圈號或線條
  (F.miss || []).forEach((m, i) => out.push({ id: `miss${i}`, label: { cg: 'CG 內容', info: '攝影機資訊', caption: '畫面內容', notes: '說明', top: '欄位外面' }[m.at], kind: 'text', to: m.at === 'cg' ? 'fxWhat' : 'remark', on: true, v: '', ok: false, miss: true, alt: [], subs: [], box: m.box }));
  // 檔案。說明欄的字跟著同一列；那一列沒有檔號，就先不放（可能是分鏡圖上的字）
  files.forEach((f, i) => { const rw = rows.find(r => r.i === f.row), ball = rw?.ball, bt = (rw?.notes || []).find(t => t.ball), ballT = bt && { ok: plain(bt.ball).toLowerCase() === plain(bt.v).toLowerCase() }; out.push({ id: `file${i}`, label: '檔案', kind: 'file', row: f.row, card: f.card || '', clip: f.clip || '', ok: !!f.ok, rok: !!f.rok && (!ball || !!ballT?.ok), guess: !!ball && !ballT?.ok, result: f.result || '', take: ball ? 'ball' : 'take', alt: f.alt || [], struck: !!f.bad, box: f.box || R(107, 0, 406, 0), rowY: rows.find(r => r.i === f.row) }); });
  const cards = uniq(files.map(f => f.card).filter(c => c?.length === 4)); for (const x of out) if (x.kind === 'file') { x.cards = uniq([x.card, ...cards, ...(letters.length ? cards.flatMap(c => letters.map(l => l + c.slice(1))) : [])]).filter(c => c?.length === 4).slice(0, 5); const y = x.rowY; x.box = { x1: 100, y1: Math.min(y?.y1 ?? x.box.y1, x.box.y1 || 9999), x2: 410, y2: Math.max(y?.y2 ?? x.box.y2, x.box.y2) }; delete x.rowY; }
  // 文字的原圖給整欄寬：字框可能少框到頭尾，人要看得到沒讀到的字
  const wide = (re, x1, x2) => { for (const x of out) if (x.kind === 'text' && re.test(x.id)) x.box = { ...x.box, x1: Math.min(x1, x.box.x1), x2: Math.max(x2, x.box.x2) }; };
  for (const r of rows) (r.notes || []).forEach((t, i) => { const own = files.some(f => f.row === r.i); out.push(text(`note${r.i}_${i}`, own ? '說明' : '說明欄其他的字', t, own ? `row${r.i}` : 'remark', own && (/[\u3400-\u9fff]/.test(t.v) || plain(t.v).length > 2))); });
  wide(/^cg/, 775, 1085); wide(/^info/, 510, 775); wide(/^place/, 130, 320); wide(/^note/, 412, 900); wide(/^cap/, 60, 505);
  [...(F.other || []), ...F.rest].forEach((t, i) => out.push(text(`rest${i}`, '其他地方的字', t, 'remark', false)));
  if (low) for (const x of out) { x.ok = false; if (x.kind === 'val') x.v = ''; if (x.kind === 'text') x.weak = true; } // 圖太小或壓縮太多：全部要人看過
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
export function build(items, { project, recorder = '', device = '', cfg = null, photoId, now = Date.now() }) {
  const get = id => items.find(x => x.id === id), sc = sceneOf(use(get('scene'))) || { ep: '', scene: '', shotNo: '' }, date = use(get('date')), known = use(get('cam')) || [], files = items.filter(x => x.kind === 'file' && !x.drop);
  const sure = f => f.ok || f.done, per = items.filter(x => x.id.includes(':') && filledV(use(x))).map(x => x.id.split(':')[1]), names = uniq([...known, ...(known.length ? [] : per), ...files.filter(sure).map(f => f.card[0])].filter(c => CAM_NAMES.includes(c))).sort(); const noCam = !names.length; if (noCam) names.push('A');
  const s = M.newShot({ project, story: sc.ep ? M.epLabel(sc.ep) : '', date: date || M.localDate(), recorder, device, cfg: null, ...sc }); s.createdAt = s.updatedAt = now;
  const lost = [], say = [], where = x => (x.to === 'move' && !isStill(x.v) ? 'remark' : x.to), txt = to => items.filter(x => x.kind === 'text' && x.on && where(x) === to && x.v && !(x.weak && !x.done)).flatMap(x => (to === 'remark' && isSide(x.v) ? [/mo/i.test(x.v) && '有側錄 mo', /現場/.test(x.v) && '有側錄現場'].filter(Boolean) : [x.v])); // 寫法和 App 裡的快選一樣
  // 人選的攝影機和紙上其他地方寫的不一樣：照人選的，但要留一句話，不能悄悄不見或冒出來
  if (!known.length && !noCam) say.push(`攝影機沒有選，${names.join('、')} 機是從焦段、檔號來的`); else if (!noCam) for (const n of names) if (!known.includes(n)) say.push(`${n} 機沒有選，因為有它的檔號所以留著`);
  const base = {}, info = {}; for (const x of items) if (x.kind === 'val' && use(x) && !/^(scene|date)/.test(x.id)) { const [k, c] = x.id.split(':'); if (c && !names.includes(c)) say.push(`${x.label} ${use(x)} 沒有放進去`); for (const n of c ? [c].filter(n => names.includes(n)) : names) (base[n] ||= {})[k] = k === 'focal' ? focalOf(use(x)) : use(x); }
  for (const k of ['size', 'io', 'dn', 'fxType']) { const v = use(get(k)); if (v?.length) info[k] = shotField[k].multi ? [...v] : v[0]; }
  for (const x of items) if (/^scene\d/.test(x.id) && use(x)) say.push(`同 ${use(x).replace(/-S/, '_S')}`);
  if (txt('place').length) info.place = txt('place').join('、'); if (txt('fxWhat').length) info.fxWhat = txt('fxWhat').join('\n');
  const day = date ? new Date(`${date}T00:00`).getTime() : now; // 手寫沒有每條的時間，排在當天最前面
  // Take：每台機的條數一樣、種類也一樣，才把第幾條對第幾條放在一起；不一樣就各記各的
  const good = files.filter(f => sure(f) && f.card && f.clip), by = names.map(n => good.filter(f => f.card[0] === n)).filter(l => l.length), pair = by.length > 1 && by.every(l => l.length === by[0].length && l.every((f, i) => kindOf(f) === kindOf(by[0][i]))) && files.every(f => good.includes(f));
  for (const f of files) if (!good.includes(f)) lost.push(`第 ${f.row + 1} 列`);
  const sets = pair ? by[0].map((_, i) => by.map(l => l[i])) : good.map(f => [f]); let no = 0;
  const takes = sets.map((l, i) => ({ id: M.uid(), schema: s.schema, shotId: s.id, kind: kindOf(l[0]), no: kindOf(l[0]) === 'take' ? ++no : null, seq: i + 1, cams: Object.fromEntries(l.map(f => [f.card[0], { card: Number(f.card.slice(1)), clip: Number(f.clip.slice(1)), result: kindOf(f) === 'take' ? (f.rok || f.done ? f.result : '') : 'OK', diff: {} }])), note: uniq(l.flatMap(f => items.filter(x => x.kind === 'text' && x.on && x.to === `row${f.row}` && x.v && !(x.weak && !x.done) && !(isBall(x.v) && kindOf(f) === 'ball')).map(x => (l.length > 1 && by.length > 1 ? `${f.card[0]} 機：${x.v}` : x.v)))).join('；'), tags: [], by: recorder, device, at: day + i, updatedAt: now, deletedAt: null }));
  // 那一條沒有建 Take，寫在旁邊的說明改放備註，不能跟著不見
  const unread = items.filter(x => x.kind === 'text' && x.on && !x.done && (x.miss || x.weak)).length; if (unread) say.push(`有 ${unread} 處字沒讀出來，見手寫原圖`);
  const orphan = items.filter(x => x.kind === 'text' && x.on && x.v && !(x.weak && !x.done) && /^row/.test(x.to) && !good.some(f => `row${f.row}` === x.to)).map(x => `第 ${Number(x.to.slice(3)) + 1} 列：${x.v}`);
  if (noCam) say.push('攝影機沒有確認，先放在 A 機'); else if (get('cam') && !get('cam').ok && !get('cam').done && !get('cam').touched) say.push('攝影機沒有確認，見手寫原圖'); if (!date) say.push('日期看不清'); if (lost.length) say.push(`${lost.join('、')}的檔號看不清，見手寫原圖`);
  const remark = uniq([...say, ...txt('remark'), ...orphan]).join('\n'), move = txt('move').length ? ['定鏡'] : null;
  s.cams = names.map(n => { const c = M.applyPreset(M.newCam(n), cfg); Object.assign(c.base, base[n], move ? { move } : {}); c.info = M.clone({ ...info, ...(use(get(`size:${n}`))?.length ? { size: use(get(`size:${n}`)) } : {}), ...(remark ? { remark } : {}) }); return c; });
  s.paper = true; // 手寫匯入的，比對時看得出來是哪一張
  if (photoId) s.photos.push({ id: photoId, kind: 'note', takeId: null, at: now, by: recorder, deletedAt: null });
  return { shot: s, takes, paired: pair, split: by.length > 1 && !pair, lost: lost.length };
}
