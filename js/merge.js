// 多人合併：找重複、缺漏、衝突。純函式，只列出來和照人選的組合，不自己決定。
import { CAM_FIELDS, INFO_FIELDS, PHOTO_KINDS, TAKE_KINDS, PRESET, camField } from './fields.js';
import { clone, filled, fileName, clipName, cardName, normEp, normStory, showVal, liveTakes, uid, missing, duplicateFiles } from './model.js';

const canon = v => JSON.stringify(Array.isArray(v) ? [...v].sort() : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort()) : String(v ?? ''));
export const eq = (a, b) => canon(a) === canon(b);
// 全形、大小寫、空白、前面的 0 不同，仍算同一個號碼
// 「A 機 ISO」「A 機備註」：英文前面空一格
const at = (n, f) => { const l = f.short || f.label; return `${n} 機${/^[A-Za-z]/.test(l) ? ' ' : ''}${l}`; };
const no = v => String(v ?? '').normalize('NFKC').trim().toLowerCase().replace(/^0+(?=\d)/, '');
export const sameName = (a, b) => String(a).normalize('NFKC').replace(/\s+/g, '').toLowerCase() === String(b).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
export const shotKey = s => [no(s.scene), no(s.shotNo)].join('|');
const sameEp = (a, b) => !normEp(a.ep) || !normEp(b.ep) || normEp(a.ep) === normEp(b.ep); // 有一張沒寫集，也列出來由人判斷
// 同一筆 Take 不管抄過幾次，來源都一樣；再收一次才不會變兩份
export const origin = t => t.copyOf || t.id;
// 兩筆合成一筆之後，另一筆的來源記在 alias
const kin = t => [origin(t), ...(t.alias || [])], akin = (a, b) => { const k = kin(a); return kin(b).some(i => k.includes(i)); };
export const pairKey = (a, b) => [a.id, b.id].sort().join('|');

// 同一個集、場、鏡有兩張以上。apart：人已經說不是同一顆的。日期不同也列出來（可能是補拍），由人判斷。
export function dupShots(shots, apart = []) {
  const by = new Map(), no2 = new Set(apart), out = [];
  for (const s of shots) if (!s.deletedAt && filled(s.scene) && filled(s.shotNo)) { const k = shotKey(s); by.set(k, [...(by.get(k) || []), s]); }
  for (const l of by.values()) {
    l.sort((a, b) => !!a.importOf - !!b.importOf || a.createdAt - b.createdAt || (a.importOf && b.importOf ? a.updatedAt - b.updatedAt : 0) || (a.id < b.id ? -1 : 1));
    for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) if (sameEp(l[i], l[j]) && !no2.has(pairKey(l[i], l[j]))) out.push([l[i], l[j]]);
  }
  // 同一張收到兩份不同的內容、或從合好的裡面放回來的：場次、鏡號改過也找得到
  for (const s of shots) if ((s.importOf || s.freedFrom) && !s.deletedAt) {
    const t = shots.find(x => !x.deletedAt && x !== s && (x.id === s.freedFrom || (s.importOf && (x.id === s.importOf || x.mergedFrom?.includes(s.importOf)))));
    if (t && !no2.has(pairKey(t, s)) && !out.some(p => p.includes(t) && p.includes(s))) out.push([t, s]);
  }
  return out;
}
// 同一張卡中間跳過的檔號。跳號不一定是漏記，也可能那幾個檔沒有特效。
export function clipGaps(takes) {
  const by = new Map(), out = [];
  for (const t of takes) for (const [n, c] of Object.entries(t.cams)) if (filled(c.card) && filled(c.clip)) { const k = `${n}|${c.card}`; by.set(k, (by.get(k) || new Set()).add(Number(c.clip))); }
  for (const [k, set] of by) {
    const [cam, card] = k.split('|'), l = [...set].sort((a, b) => a - b);
    for (let i = 1; i < l.length; i++) if (l[i] > l[i - 1] + 1) out.push({ cam, card, from: l[i - 1] + 1, to: l[i] - 1, n: l[i] - l[i - 1] - 1, text: `${cardName(cam, card)} 的 ${clipName(l[i - 1] + 1)}${l[i] - l[i - 1] > 2 ? `～${clipName(l[i] - 1)}` : ''}` });
  }
  return out.sort((a, b) => (a.text < b.text ? -1 : 1));
}
export function audit(shots, takes, apart = []) {
  const live = shots.filter(s => !s.deletedAt), ids = new Set(live.map(s => s.id)), ts = takes.filter(t => !t.deletedAt && ids.has(t.shotId));
  const pairs = dupShots(live, apart), inPair = new Set(pairs.map(([a, b]) => pairKey(a, b)));
  return {
    pairs, files: duplicateFiles(live, ts).filter(d => !inPair.has(pairKey(d.a.shot, d.b.shot))),
    miss: live.map(s => ({ shot: s, list: missing(s, ts) })).filter(x => x.list.length), gaps: clipGaps(ts), shots: live, takes: ts,
  };
}

// 同一筆手寫，位置移過也認得
export const strokeKey = s => { const [x, y] = s.pts[0], r = n => Math.round(n * 10); return `${s.color}:${r(x)}:${s.pts.map(p => `${r(p[0] - x)},${r(p[1] - y)}`).join(' ')}`; };
// ---- 把兩張同一顆的場記表合成一張 ----
const file = (n, c) => (filled(c.card) || filled(c.clip) ? fileName(n, c) : '');
export const takeLabel = t => (t.kind === 'take' ? `Take ${t.no}` : TAKE_KINDS[t.kind]);
// 哪一條對哪一條：先看是不是同一筆，再看檔號，再看 Take 號碼
export function matchTakes(ta, tb, apart = () => false) {
  const pairs = [], ua = new Set(ta), ub = new Set(tb), link = (a, b) => { pairs.push([a, b]); ua.delete(a); ub.delete(b); };
  const share = (a, b) => Object.entries(a.cams).some(([n, c]) => b.cams[n] && filled(c.clip) && filled(c.card) && Number(c.clip) === Number(b.cams[n].clip) && Number(c.card) === Number(b.cams[n].card));
  for (const a of ta) { const b = [...ub].find(x => akin(x, a)); if (b) link(a, b); }
  for (const a of [...ua]) { const b = [...ub].find(x => share(a, x)); if (b) link(a, b); }
  for (const a of [...ua]) { const b = [...ub].find(x => x.kind === a.kind && a.kind === 'take' && x.no === a.no && !apart(a, x)); if (b) link(a, b); }
  for (const k of ['plate', 'ball', 'hdri']) { // 沒有檔號可對，而且兩邊各只有一條，才當作同一條
    const x = [...ua].filter(t => t.kind === k), y = [...ub].filter(t => t.kind === k), bare = t => Object.entries(t.cams).every(([n, c]) => !file(n, c));
    if (x.length === 1 && y.length === 1 && (bare(x[0]) || bare(y[0]))) link(x[0], y[0]);
  }
  return { pairs, onlyA: [...ua], onlyB: [...ub] };
}
// ---- 每一台交過的那一版 ----
// 收檔時記在 shot.recv，跟著檔案走；合成時另外記下剛合好的樣子（shot.base0）。
// 有這兩樣，才分得出「對方拿掉了」和「對方還沒看過」；換一台 iPad 也一樣。
export const rootOf = s => s.importOf || s.id;
const short = k => { let h = 5381, g = 52711; for (let i = 0; i < k.length; i++) { const c = k.charCodeAt(i); h = (h * 33) ^ c; g = (g * 31 + c) | 0; } return `${(h >>> 0).toString(36)}${(g >>> 0).toString(36)}`; };
const editedAt = (s, ts) => Math.max(s.updatedAt === s.freedAt ? s.edited || 0 : s.updatedAt || 0, ...ts.map(t => t.updatedAt || 0));
const keyOf = (s, dev = '') => s.from || `${rootOf(s)}/${dev}${s.base0 ? '/m' : ''}`; // 哪一張／哪一台；/m：合成過的
const mark = (k, v) => `${k}@${v.at}`;
// 收到一張：記下是哪一台交的、交的時候長什麼樣子
export function stamp(s, ts, dev = '', from = `${s.id}/${dev}${s.base0 ? '/m' : ''}`) { return { ...s, from, recv: { ...s.recv, [from]: { ...slim(s, ts), saw: Object.entries(s.recv || {}).map(([k, v]) => mark(k, v)).concat(s.base0 ? [mark('0', s.base0)] : []) } } }; }
// 比對內容是不是一樣時，不看這兩個記號
export const unstamp = ({ recv, from, ...s }) => s;
function slim(s, ts) { // 只留比對要用的，手寫只留代號
  return {
    at: editedAt(s, ts), by: s.recorder || '', scene: s.scene, shotNo: s.shotNo, story: normStory(s.story), ep: normEp(s.ep), date: s.date,
    cams: s.cams.map(c => ({ name: c.name, on: c.on, base: clone(c.base), info: clone(c.info), ...(c.ink?.strokes.length ? { ink: c.ink.strokes.map(k => short(strokeKey(k))) } : {}) })),
    takes: ts.filter(t => !t.deletedAt).map(t => ({ ids: kin(t), cams: Object.fromEntries(Object.entries(t.cams).map(([n, c]) => [n, file(n, c)])), note: t.note, hdriFile: t.hdriFile, tags: [...t.tags] })),
  };
}
// b 那邊以前看過、寫過的東西。whole：同一張，但不知道對方看過什麼，沒填的都要問
function knownTo(a, b, tsB, dev) {
  const ra = a.recv || {}, rb = b.recv || {}, kb = keyOf(b, dev), root = k => k.slice(0, k.indexOf('/')), roots = s => new Set([rootOf(s), ...(s.mergedFrom || []), ...Object.keys(s.recv || {}).map(root)]), A = roots(a);
  if (![...roots(b)].some(r => A.has(r))) return { kid: false, whole: false, seen: [] };
  const late = ra[kb]?.at > (rb[kb]?.at ?? editedAt(b, tsB)), // 之前已經合過他更新的一版（看交來的時間，不看在這台又改過的時間）
    last = late ? null : ra[kb], old = new Set(last?.saw || []), info = last ? [last] : [];
  for (const [k, v] of Object.entries(rb)) if (k !== kb && !old.has(mark(k, v))) info.push(v); // 對方收過的
  for (const [k, v] of Object.entries(ra)) if (rb[k] && k !== kb && v.at < rb[k].at) info.push(v); // 對方手上有更新的版本：中間拿掉的
  if (b.base0 && !old.has(mark('0', b.base0))) info.push(b.base0);
  return { kid: true, whole: !late && !info.length && rootOf(a) === rootOf(b), seen: rb[kb] ? [...info, rb[kb]] : info };
}
// 列出差異。items：兩邊都有填但不一樣，一定要人選；fill：只有一邊有填，直接補上。
export function planMerge(a, takesA, b, takesB, dev = '') {
  const items = [], fill = [], notes = [], pins = [], ta = liveTakes(takesA, a.id), tb = liveTakes(takesB, b.id), allA = takesA.filter(t => t.shotId === a.id), allB = takesB.filter(t => t.shotId === b.id);
  const { kid, whole, seen } = knownTo(a, b, allB, dev), had0 = knownTo(b, a, allA, dev).seen, camIn = (v, n) => v.cams.find(c => c.name === n), takeIn = (v, t) => v.takes.find(x => x.ids.some(i => kin(t).includes(i)));
  const mates = Object.entries(a.recv || {}).filter(([k]) => !k.endsWith('/m') && (b.base0 || !k.startsWith(`${rootOf(b)}/`))).map(([, v]) => v); // 別人自己記的那幾張
  const lines = v => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n').filter(l => l.trim()) : filled(v) ? [v] : []), inL = (l, v) => l.some(x => eq(x, v));
  // 這台有、對方那份沒有的字，哪些是對方拿掉的（他沒看過的不算）。was(版本) 是那一版的值
  const cutBy = (va, vb, was) => { const now = lines(vb), old = seen.flatMap(v => lines(was(v))); return lines(va).filter(x => !inL(now, x) && (whole || inL(old, x))); };
  // 反過來：這台看過、自己拿掉的，對方那份還有。也要問，不可以默默加回來
  const undid = (va, vb, was) => { const now = lines(va), old = had0.flatMap(v => lines(was(v))); return lines(vb).filter(x => !inL(now, x) && inL(old, x)); };
  const cmp = (label, va, vb, show, set, o = {}) => {
    if (eq(va, vb) || (!filled(va) && !filled(vb))) return;
    const pair = o.x?.pair, off = kid && o.was ? cutBy(va, vb, o.was) : [], mineOff = kid && o.was ? undid(va, vb, o.was) : [], many = !!o.join;
    // 選對方的：只換掉對方自己寫的，別人補的留著
    const to = kid && many ? (l => (Array.isArray(va) || Array.isArray(vb) ? l : l.join('\n')))([...lines(va).filter(x => !inL(off, x)), ...lines(vb).filter(x => !inL(lines(va), x))]) : vb;
    if (!filled(vb) || (many && typeof va === 'string' && has(va, vb))) {
      if (off.length) items.push({ key: `${items.length}:${label}`, label, ta: show(va), tb: filled(to) ? show(to) : '（空白）', set: (out, p) => { if (p === 'b') set(out, to ?? '', p); }, ...o.x });
      return;
    }
    if (!filled(va) || (many && typeof vb === 'string' && has(vb, va))) {
      if (mineOff.length) { items.push({ key: `${items.length}:${label}`, label, ta: filled(va) ? show(va) : '（空白）', tb: show(vb), set: (out, p) => { if (p === 'b') set(out, vb, p); }, ...o.x }); return; }
      fill.push({ label, text: show(vb), pair, set: out => set(out, vb) }); return; }
    // 同一個人只是多寫了幾行，沒拿掉什麼：直接補上。上次選過不要的字又出現，還是要問
    if (kid && many && o.was && !off.length && !mineOff.length) { const more = lines(vb).filter(x => !inL(lines(va), x)); if (!more.some(x => seen.some(v => v !== b.recv?.[keyOf(b)] && inL(lines(o.was(v)), x)))) { fill.push({ label, text: show(Array.isArray(vb) ? more : more.join('\n')), pair, set: out => set(out, to) }); return; } }
    items.push({ key: `${items.length}:${label}`, label, ta: show(va), tb: show(to), set: (out, p) => set(out, p === 'b' ? to : p === 'ab' ? o.join(va, vb) : va, p), both: many && !eq(to, o.join(va, vb)) ? '兩個都留' : '', ...o.x });
  };
  const text = v => String(v), join = (x, y) => (Array.isArray(x) ? [...new Set([...x, ...y])] : [...x.split('\n'), ...y.split('\n').filter(l => !x.split('\n').includes(l))].join('\n'));
  // 打字的內容：一邊已經包含另一邊的每一行，就留多的那份，不用問
  const has = (x, y) => typeof x === 'string' && y.split('\n').every(l => !l.trim() || x.split('\n').includes(l));
  for (const [k, l] of [['scene', '場次'], ['shotNo', '鏡號']]) if (no(a[k]) !== no(b[k])) cmp(l, a[k], b[k], text, (o, v) => { o.shot[k] = v; }, { was: v => v[k] });
  cmp('劇中內容', normStory(a.story), normStory(b.story), text, (o, v) => { o.shot.story = v; }, { was: v => v.story });
  cmp('集', normEp(a.ep), normEp(b.ep), text, (o, v) => { o.shot.ep = v; }, { was: v => v.ep });
  cmp('日期', a.date, b.date, text, (o, v) => { o.shot.date = v; }, { was: v => v.date });
  for (const c of a.cams) if (kid && !b.cams.some(x => x.name === c.name) && (whole || seen.some(v => camIn(v, c.name)))) notes.push(`${c.name} 機：另一份沒有這台，這台 iPad 的會留著`);
  const partsB = c => [{ from: rootOf(b), dy: 0 }, ...(c.ink.parts || []).filter(p => p.from !== rootOf(b))]; // 手寫各從哪一張來、往下排了多少
  for (const cb of b.cams) {
    const ca = a.cams.find(c => c.name === cb.name), n = cb.name, of = o => o.shot.cams.find(c => c.name === n);
    if (ca && ca.on && !cb.on && (b.base0 || !mates.some(v => camIn(v, n)?.on)) && (whole || seen.some(v => camIn(v, n)?.on))) items.push({ key: `${items.length}:${n}停用`, label: `${n} 機：另一份停用了`, ta: '有在錄', tb: '停用', set: (o, p) => { if (p === 'b') of(o).on = false; } });
    if (ca && !ca.on && cb.on && kid && had0.some(v => camIn(v, n)?.on)) items.push({ key: `${items.length}:${n}啟用`, label: `${n} 機：這台停用了`, ta: '停用', tb: '有在錄', set: (o, p) => { if (p === 'b') of(o).on = true; } });
    else if (ca && !ca.on && cb.on) fill.push({ label: `${n} 機`, text: '改成有在錄', set: o => { of(o).on = true; } });
    if (ca) { // 還沒記到 Take 的「從下一條開始」
      const next = CAM_FIELDS.filter(f => f.id in cb.diff && !eq(cb.diff[f.id], ca.diff[f.id] ?? ca.base[f.id]));
      if (next.length) notes.push(`${n} 機下一條的設定，沿用這台的。另一份的「${next.map(f => `${f.short || f.label} ${showVal(f, cb.diff[f.id]) || '空白'}`).join('、')}」不會帶過來`);
    }
    if (!ca) { fill.push({ label: `${n} 機`, text: '整台的設定和內容', set: o => { const c = clone(cb); if (c.ink) c.ink.parts = partsB(cb); o.shot.cams.push(c); } }); continue; }
    for (const f of CAM_FIELDS) cmp(at(n, f), ca.base[f.id], cb.base[f.id], v => showVal(f, v), (o, v, p) => { const c = of(o); c.base[f.id] = clone(v); if (PRESET.includes(f.id) && p !== 'a') (c.at ||= {})[f.id] = cb.at?.[f.id] || 0; }, { was: v => camIn(v, n)?.base[f.id] });
    for (const f of INFO_FIELDS) cmp(at(n, f), ca.info[f.id], cb.info[f.id], v => showVal(f, v), (o, v) => { of(o).info[f.id] = clone(v); }, { ...(f.type === 'note' || f.multi ? { join } : {}), was: v => camIn(v, n)?.info[f.id] });
    if (kid && ca.ink?.strokes.length) {
      const now = new Set((cb.ink?.strokes || []).map(s => short(strokeKey(s)))), had = l => new Set(l.flatMap(v => camIn(v, n)?.ink || [])), his = had(seen), rub = ca.ink.strokes.map(s => short(strokeKey(s))).filter(k => !now.has(k) && (whole || his.has(k))).length;
      if (rub) notes.push(`${n} 機手寫備註：另一份少了 ${rub} 筆畫（可能是擦掉或移動了），這台的會留著`);
    }
    if (cb.ink?.strokes.length) {
      // 兩個人的手寫都留，上下排在一起，不用選
      if (!ca.ink?.strokes.length) fill.push({ label: `${n} 機手寫備註`, text: '有手寫', set: o => { of(o).ink = { ...clone(cb.ink), parts: partsB(cb) }; } });
      else {
        // 之前合過的筆畫不再加一次：parts 記著那一份當時往下排了多少
        const id = (s, dy = 0) => `${strokeKey(s)}@${Math.round((s.pts[0][1] + dy) * 10)}`, mine = new Set(ca.ink.strokes.map(s => id(s))), pa = [{ from: rootOf(a), dy: 0 }, ...(ca.ink.parts || [])], pb = [{ from: rootOf(b), dy: 0 }, ...(cb.ink.parts || [])], dys = [...new Set(pb.flatMap(q => pa.filter(p => p.from === q.from).map(p => p.dy - q.dy)))];
        const more = cb.ink.strokes.filter(s => !dys.some(dy => mine.has(id(s, dy))));
        if (more.length) fill.push({ label: `${n} 機手寫備註`, text: '兩邊的手寫排在一起', set: o => { const k = ca.ink.w / cb.ink.w, i = of(o).ink; i.strokes.push(...more.map(s => ({ ...s, w: s.w * k, pts: s.pts.map(([x, y]) => [x * k, y * k + ca.ink.h].map(n => Math.round(n * 10) / 10)) }))); i.h = Math.ceil(ca.ink.h + cb.ink.h * k); i.parts = [...(i.parts || []), ...pb.map(q => ({ from: q.from, dy: q.dy * k + ca.ink.h }))].filter((q, n, l) => l.findIndex(z => z.from === q.from && z.dy === q.dy) === n); } });
      }
    }
  }
  // 只有另一份記到、而且那時沒填的設定，會跟著整顆的值：先講清楚
  const lacks = (who, n, sb, sa) => { const l = CAM_FIELDS.filter(f => !filled(sb?.base[f.id]) && filled(sa?.base[f.id])); if (l.length) notes.push(`另一份的 ${who} ${n} 機沒填${l.map(f => f.short || f.label).join('、')}，會跟著整顆的值`); };
  const kindText = t => `${takeLabel(t)}（${Object.entries(t.cams).map(([n, c]) => `${n} ${c.result || '沒有結果'}`).join('、') || '沒有檔案'}）`;
  const deadA = allA.filter(t => t.deletedAt && !(t.undone && t.copyOf)) /* 合併被復原的，不算有人刪掉 */, deadB = allB.filter(t => t.deletedAt && !(t.undone && t.copyOf));
  // 同一條可能分幾次刪（先刪自己的，後來又刪合好的）：合起來看刪了哪幾台
  const tomb = (l, t) => { const x = l.filter(d => akin(d, t)); return x.length ? { cams: Object.assign({}, ...x.map(d => d.cams)) } : null; };
  // 刪掉一條、又用同一個 Take 號碼重記的，是兩條，不可以配在一起
  const m = matchTakes(ta, tb, (x, y) => (kid && (deadB.some(d => akin(d, x)) || seen.some(v => takeIn(v, x)))) || deadA.some(d => akin(d, y))), alsoBy = (l, by = '') => { const n = (l.length ? [...new Set(l.map(v => v.by || '別人'))] : by.split('、').filter(Boolean)).filter(x => !String(b.recorder || '').split('、').includes(x) || (l.length && x !== b.recorder)); return n.length ? `，${n.join('、')}記的也會一起拿掉` : ''; };
  for (const t of m.onlyB) for (const n of Object.keys(t.cams)) lacks(takeLabel(t), n, b.cams.find(c => c.name === n), a.cams.find(c => c.name === n));
  m.pairs.forEach(([x, y], i) => {
    const name = takeLabel(x), get = o => o.takes.find(t => t.id === x.id), x1 = { x: { pair: i } };
    if (x.kind !== y.kind) items.push({ key: `${items.length}:${name}種類`, label: `${name}：種類`, ta: kindText(x), tb: kindText(y), pair: i, set: (o, p) => { if (p !== 'b') return; const t = get(o); Object.assign(t, { kind: y.kind, no: y.no }); for (const [n, c] of Object.entries(y.cams)) if (t.cams[n]) t.cams[n].result = c.result; } });
    else cmp(`${name}：Take 號碼`, x.no, y.no, text, (o, v) => { get(o).no = v; }, x1);
    for (const n of Object.keys(x.cams)) if (!y.cams[n]) {
      pins.push([x.id, n, 'a']);
      const his = mates.filter(v => takeIn(v, x)?.cams[n] === file(n, x.cams[n])); // 對方說這條這台沒錄
      if (kid && (whole || seen.some(v => n in (takeIn(v, x)?.cams || {})))) items.push({ key: `${items.length}:${name}${n}沒錄`, label: `${name}：另一份的 ${n} 機沒錄這條`, ta: `留著 ${file(n, x.cams[n]) || '檔號未填'}`, tb: `拿掉${alsoBy(his)}`, pair: i, set: (o, p) => { if (p === 'b') delete get(o).cams[n]; } });
    }
    for (const [n, cy] of Object.entries(y.cams)) {
      const cx = x.cams[n], sa = a.cams.find(c => c.name === n), sb = b.cams.find(c => c.name === n);
      if (!cx && kid && (had0.some(v => [x, y].some(t => n in (takeIn(v, t)?.cams || {}))) || deadA.some(d => akin(d, y) && n in d.cams))) { pins.push([x.id, n, 'b']); items.push({ key: `${items.length}:${name}${n}加回`, label: `${name}：這台的 ${n} 機沒錄這條`, ta: '沒錄', tb: `加回 ${file(n, cy) || '檔號未填'}`, pair: i, set: (o, p) => { if (p === 'b') get(o).cams[n] = clone(cy); } }); continue; }
      if (!cx) { pins.push([x.id, n, 'b']); lacks(takeLabel(y), n, sb, sa); fill.push({ label: `${name} ${n} 機`, text: file(n, cy) || '檔號未填', pair: i, set: o => { get(o).cams[n] = clone(cy); } }); continue; }
      const fx = file(n, cx), fy = file(n, cy);
      if (fx && fy && fx !== fy) items.push({ key: `${items.length}:${name}${n}檔號`, label: `${name}：${n} 機檔號`, ta: fx, tb: fy, both: '其實是兩條，都留', split: true, pair: i, set: (o, p) => { if (p === 'b') Object.assign(get(o).cams[n], { card: cy.card, clip: cy.clip }); } });
      else if (!fx && fy) fill.push({ label: `${name} ${n} 機檔號`, text: fy, pair: i, set: o => { Object.assign(get(o).cams[n], { card: cy.card, clip: cy.clip }); } });
      else if (fx && !fy && kid && (whole || seen.some(v => takeIn(v, x)?.cams[n]))) notes.push(`${name} ${n} 機檔號：另一份是空白，這台的 ${fx} 會留著`);
      if (x.kind === 'take' && y.kind === 'take') cmp(`${name}：${n} 機結果`, cx.result, cy.result, text, (o, v) => { get(o).cams[n].result = v; }, x1);
      for (const k of new Set([...Object.keys(cx.diff), ...Object.keys(cy.diff)])) {
        const inA = k in cx.diff, inB = k in cy.diff, va = inA ? cx.diff[k] : sa?.base[k], vb = inB ? cy.diff[k] : sb?.base[k], f = camField[k], put = (o, v) => { get(o).cams[n].diff[k] = clone(v); }; // 選了哪個值就寫明那個值，不看整顆後來選了誰
        if (filled(va) && !filled(vb) && inB && kid) notes.push(`${name} ${at(n, f)}：另一份是空白，這台的 ${showVal(f, va)} 會留著`);
        if (eq(va, vb) || !filled(vb)) { if (!inA && filled(va)) fill.push({ quiet: true, pair: i, set: o => put(o, va) }); continue; }
        if (!filled(va)) { fill.push({ label: `${name} ${at(n, f)}`, text: showVal(f, vb), pair: i, set: o => put(o, vb) }); continue; }
        const say = (yes, v) => `${showVal(f, v) || '空白'}${yes ? '' : '（和整顆一樣）'}`;
        items.push({ key: `${items.length}:${name}${n}${k}`, label: `${name}：${at(n, f)}`, ta: say(inA, va), tb: say(inB, vb), pair: i, set: (o, p) => put(o, p === 'b' ? vb : va) });
      }
    }
    cmp(`${name}：筆記`, x.note, y.note, text, (o, v) => { get(o).note = v; }, { join, was: v => takeIn(v, x)?.note, ...x1 });
    cmp(`${name}：HDRI 檔號`, x.hdriFile, y.hdriFile, text, (o, v) => { get(o).hdriFile = v; }, { was: v => takeIn(v, x)?.hdriFile, ...x1 });
    const lost = kid ? cutBy(x.tags, y.tags, v => takeIn(v, x)?.tags) : []; if (lost.length) notes.push(`${name}：另一份拿掉了「${lost.join('、')}」，這台的會留著`);
    if (y.by && x.by !== y.by) fill.push({ quiet: true, pair: i, set: o => { const t = get(o); t.by = [...new Set(`${t.by || ''}、${y.by}`.split('、').filter(Boolean))].join('、'); } });
    if (y.tags.some(t => !x.tags.includes(t))) fill.push({ label: `${name} 筆記`, text: y.tags.filter(t => !x.tags.includes(t)).join('、'), pair: i, set: o => { const t = get(o); t.tags = [...new Set([...t.tags, ...y.tags])]; } });
  });
  // 一邊刪掉、另一邊還在的 Take：由人決定
  const label = t => [takeLabel(t), ...Object.entries(t.cams).map(([n, c]) => file(n, c)).filter(Boolean)].join(' '), ask = new Set();
  for (const t of m.onlyA) {
    if (!kid) continue;
    const had = seen.map(v => takeIn(v, t)).filter(Boolean), dead = tomb(deadB, t);
    if (!had.length && !(whole && dead)) continue; // 對方沒看過這條，不算刪掉；上次問過的也不再問
    // 只拿掉對方記的那幾個檔；同一條裡別人記的機器留著。別人也記了同一個檔，要先說清楚
    const gone = dead ? Object.keys(dead.cams) : had.flatMap(v => Object.keys(v.cams)), mine = Object.keys(t.cams).filter(n => gone.includes(n)), rest = Object.keys(t.cams).filter(n => !gone.includes(n)); if (!mine.length && rest.length) continue;
    const his = mates.filter(v => { const k = takeIn(v, t); return k && (!mine.length || mine.some(n => k.cams[n] === file(n, t.cams[n]))); });
    ask.add(t.id); items.push({ key: `${items.length}:刪${t.id}`, label: `${label({ ...t, cams: Object.fromEntries(mine.map(n => [n, t.cams[n]])) })}：${dead ? '另一份已經刪掉' : '另一份沒有這條'}`, ta: '留著', tb: `刪掉${rest.length ? `（${rest.join('、')} 機留著）` : ''}${alsoBy(his, rest.length ? '' : t.by)}`, set: (o, p) => { if (p !== 'b') return; const x = o.takes.find(k => k.id === t.id); if (rest.length) mine.forEach(n => { delete x.cams[n]; }); else x.deletedAt = Date.now(); } });
  }
  for (const t of m.onlyB) {
    const was = kid ? had0.map(v => takeIn(v, t)).filter(Boolean) : [], dead = tomb(deadA, t); if (!dead && !was.length) continue;
    const x = dead || { cams: Object.assign({}, ...was.map(v => v.cams)) }; // 沒有刪除紀錄，但這台看過、現在沒有：合併前就在對方那張上刪掉的
    // 只問這台刪掉的那幾個檔；同一條裡別人記的機器照樣加進來
    const mine = Object.keys(t.cams).filter(n => n in x.cams), rest = Object.keys(t.cams).filter(n => !(n in x.cams)); if (!mine.length && rest.length) continue;
    ask.add(t.id); items.push({ key: `${items.length}:加${t.id}`, label: `${label({ ...t, cams: Object.fromEntries(mine.map(n => [n, t.cams[n]])) })}：這台已經刪掉`, ta: `不要${rest.length ? `（${rest.join('、')} 機照樣加進來）` : ''}`, tb: '加回來', skip: t.id, trim: rest.length ? mine : null, set: () => {} });
  }
  // 同一張照片，分類、哪台機、有沒有刪
  a.photos.forEach((p, i) => {
    const q = b.photos.find(x => x.id === p.id), k = PHOTO_KINDS.find(x => x.id === p.kind)?.label || '照片', get = o => o.shot.photos.find(x => x.id === p.id); if (!q || (p.old && q.old)) return;
    if (!p.deletedAt && q.deletedAt) items.push({ key: `${items.length}:照片${p.id}`, label: `第 ${i + 1} 張照片（${k}）：另一份已經刪掉`, ta: '留著', tb: '刪掉', set: (o, c) => { if (c === 'b') get(o).deletedAt = q.deletedAt; } });
    else if (p.deletedAt && !q.deletedAt) items.push({ key: `${items.length}:照片${p.id}`, label: `第 ${i + 1} 張照片（${k}）：這台已經刪掉`, ta: '不要', tb: '加回來', set: (o, c) => { if (c === 'b') get(o).deletedAt = null; } });
    else if (!p.deletedAt) { cmp(`第 ${i + 1} 張照片分類`, p.kind, q.kind, v => PHOTO_KINDS.find(x => x.id === v)?.label || v, (o, v) => { get(o).kind = v; }); cmp(`第 ${i + 1} 張照片是哪台機`, p.cam || '共用', q.cam || '共用', text, (o, v) => { get(o).cam = v === '共用' ? '' : v; }); }
  });
  return { a, b, ta, tb, allA, allB, items, fill, notes, pins, ask, ...m };
}
// 選了「其實是兩條」之後，那一條其他的差異就不用選了
const splitOf = (plan, picks) => new Set(plan.items.filter(i => i.split && picks[i.key] === 'ab').map(i => i.pair));
export function openItems(plan, picks) { const cut = splitOf(plan, picks); return plan.items.filter(i => i.split || i.pair === undefined || !cut.has(i.pair)); }
export const undecided = (plan, picks) => openItems(plan, picks).filter(i => !picks[i.key]);

// 照人選的組成一張。a 留下來當合成後的那張，b 原封不動（之後標成刪除，進回收區）。
export function applyMerge(plan, picks, now = Date.now(), dev = '') {
  if (undecided(plan, picks).length) throw new Error('還有沒選的');
  const { a, b, ta } = plan, cut = splitOf(plan, picks), out = { shot: clone(a), takes: clone(ta) };
  const copy = t => ({ ...clone(t), id: uid(), shotId: a.id, copyOf: origin(t) });
  for (const f of plan.fill) if (f.pair === undefined || !cut.has(f.pair)) f.set(out);
  for (const i of openItems(plan, picks)) if (picks[i.key] !== 'ab' || !i.split) i.set(out, picks[i.key]);
  const no3 = new Set(plan.items.filter(i => i.skip && !i.trim && picks[i.key] === 'a').map(i => i.skip)), src = [...plan.onlyB.filter(t => !no3.has(t.id)), ...plan.pairs.filter((p, i) => cut.has(i)).map(p => p[1])], added = src.map(copy); for (const i of plan.items) if (i.trim && picks[i.key] === 'a') { const t = added[src.findIndex(x => x.id === i.skip)]; i.trim.forEach(n => { delete t.cams[n]; }); }
  out.takes = [...out.takes, ...added].sort((x, y) => x.at - y.at || x.seq - y.seq);
  out.takes.forEach((t, i) => { t.seq = i + 1; });
  // 只有一個人記到的 Take，保留那個人當時的設定；整顆選了另一個人的值也不能把它蓋掉
  const fresh = new Set(added.map(t => t.id)), mine = new Set([...plan.onlyA, ...plan.pairs.filter((p, i) => cut.has(i)).map(p => p[0])].map(t => t.id)), pin = new Map(plan.pins.map(([id, n, w]) => [`${id}/${n}`, w === 'a' ? a : b]));
  for (const t of out.takes) {
    for (const [n, c] of Object.entries(t.cams)) { const from = mine.has(t.id) ? a : fresh.has(t.id) ? b : pin.get(`${t.id}/${n}`); if (!from) continue; const old = from.cams.find(x => x.name === n)?.base || {}; for (const f of CAM_FIELDS) if (filled(old[f.id]) && !(f.id in c.diff)) c.diff[f.id] = clone(old[f.id]); }
  }
  // 整顆的值定了之後，和整顆一樣的就不用再記成「有變動」
  for (const t of out.takes) for (const [n, c] of Object.entries(t.cams)) { const base = out.shot.cams.find(x => x.name === n)?.base || {}; for (const k of Object.keys(c.diff)) if (eq(c.diff[k], base[k])) delete c.diff[k]; }
  plan.pairs.forEach(([x, y], i) => { if (!cut.has(i)) { const t = out.takes.find(k => k.id === x.id), l = [...new Set([...kin(x), ...kin(y)])].filter(k => k !== origin(x)); if (l.length) t.alias = l; } });
  const back = new Map(added.map((t, i) => [src[i].id, t.id])); plan.pairs.forEach(([x, y], i) => { if (!cut.has(i)) back.set(y.id, x.id); });
  const have = new Set(a.photos.map(p => p.id)); out.shot.photos.push(...b.photos.filter(p => !have.has(p.id)).map(p => ({ ...clone(p), takeId: p.takeId ? back.get(p.takeId) || null : null })));
  out.shot.recorder = [...new Set([a.recorder, b.recorder].flatMap(x => String(x || '').split('、')).filter(Boolean))].join('、');
  out.shot.mergedFrom = [...new Set([...(a.mergedFrom || []), b.id, ...(b.mergedFrom || [])])]; out.shot.updatedAt = now;
  // 每一台交過的都帶著；自己記的那張也算一份
  const own = (s, ts) => (s.base0 || Object.keys(s.recv || {}).some(k => k.startsWith(`${rootOf(s)}/`)) ? s : stamp(s, ts, dev, keyOf(s, dev))).recv || {}, recv = { ...own(a, plan.allA) };
  for (const [k, v] of Object.entries(own(b, plan.allB))) if (!recv[k] || v.at >= recv[k].at) recv[k] = v;
  delete out.shot.base0; delete out.shot.from; out.shot.recv = clone(recv); out.shot.base0 = slim(out.shot, out.takes);
  return out;
}
