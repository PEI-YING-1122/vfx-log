// 備份檔：一個 ZIP，裡面是 data.json 和 photos/。
import { zipParts, openZip, crc32 } from './zip.js';
import { SCHEMA_VERSION, PHOTO_KINDS } from './fields.js';
import { origin, stamp, unstamp } from './merge.js';
import { sceneLabel, pad, fixCfg, upShot, upDoc } from './model.js';

const FORMAT = 'vfx-log-backup';
const enc = new TextEncoder(), dec = new TextDecoder();
const safe = s => String(s).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60);
// 欄位順序不同不算不同
export const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(i => [i, x[i]])) : x));

export function backupName(project, who, scope, d = new Date()) {
  return `場記_${safe(project || '未命名')}_${safe(who || '未填')}_${scope}_${d.getFullYear()}${pad(d.getMonth() + 1, 2)}${pad(d.getDate(), 2)}-${pad(d.getHours(), 2)}${pad(d.getMinutes(), 2)}${pad(d.getSeconds(), 2)}.zip`;
}

// loadPhoto(id) → { id, type, buf }。少了照片先停下來告訴人；人說照樣匯出，才把缺的寫進 lost。
export async function makeBackup({ shots, takes, docs = [], projects = {}, kit = [], meta, loadPhoto, allowLost = false, onProgress = () => {} }) {
  const kind = Object.fromEntries(PHOTO_KINDS.map(k => [k.id, k.label]));
  const files = [], photos = [], lost = [], lostIds = [];
  const refs = shots.flatMap(s => s.photos.map(p => ({ s, p })));
  let i = 0;
  for (const { s, p } of refs) {
    const rec = await loadPhoto(p.id);
    onProgress(++i, refs.length);
    if (!rec) { lostIds.push(p.id); lost.push(`${sceneLabel(s)} 的${kind[p.kind] || '照片'}`); continue; }
    const data = new Uint8Array(rec.buf);
    const name = `photos/${safe(sceneLabel(s))}_${safe(kind[p.kind] || p.kind)}_${p.id.slice(0, 8)}_${i}.${rec.type === 'image/png' ? 'png' : 'jpg'}`;
    files.push({ name, data });
    photos.push({ id: p.id, file: name, type: rec.type, w: rec.w, h: rec.h, bytes: data.length, crc: crc32(data), ...(rec.strokes ? { strokes: rec.strokes, base: rec.base || null } : {}) }); // 筆畫一起帶走，還原後還能擦、能圈選
  }
  if (lost.length && !allowLost) throw Object.assign(new Error(`有 ${lost.length} 張照片讀不到：${lost.slice(0, 3).join('、')}。備份還沒有產生。`), { lost: lost.length });
  const doc = { format: FORMAT, schema: SCHEMA_VERSION, exportedAt: new Date().toISOString(), ...meta, counts: { shots: shots.length, takes: takes.length, photos: photos.length, docs: docs.length, kit: kit.length }, lost: lostIds, projects, shots, takes, docs, kit, photos };
  files.unshift({ name: 'data.json', data: enc.encode(JSON.stringify(doc, null, 1)) });
  return new Blob(zipParts(files), { type: 'application/zip' });
}

export async function readBackup(blob, onProgress = () => {}) {
  const z = await openZip(blob);
  // 重新壓縮時外面可能多一層資料夾
  const main = z.names.find(n => n === 'data.json' || (/^[^/]+\/data\.json$/.test(n) && !n.startsWith('__MACOSX')));
  if (!main) throw new Error('這不是場記備份檔（找不到 data.json）。');
  const root = main.slice(0, -'data.json'.length);
  let doc;
  try { doc = JSON.parse(dec.decode(await z.get(main))); } catch (e) { throw new Error(/不完整/.test(e.message) ? e.message : '備份內容讀不懂，檔案可能損壞。'); }
  if (doc.format !== FORMAT) throw new Error('這不是場記備份檔。');
  if (doc.schema > SCHEMA_VERSION) throw new Error('這份備份是新版工具做的，請先更新這台 iPad 上的工具。');
  const c = doc.counts;
  doc.kit ||= []; doc.docs ||= []; doc.projects ||= {}; // 第 1 版備份沒有這兩項
  doc.shots?.forEach(upShot); doc.docs.forEach(upDoc);
  for (const k of Object.keys(doc.projects)) doc.projects[k] = fixCfg(doc.projects[k]);
  if (!c || (c.kit || 0) !== doc.kit.length || (c.docs || 0) !== doc.docs.length || c.shots !== doc.shots.length || c.takes !== doc.takes.length || c.photos !== doc.photos.length) throw new Error('筆數對不起來，備份不完整。');
  const photos = [];
  for (const p of doc.photos) {
    const d = await z.get(root + p.file);
    if (d.length !== p.bytes || crc32(d) !== p.crc) throw new Error(`照片損壞：${p.file}`);
    photos.push({ id: p.id, type: p.type, w: p.w, h: p.h, ...(p.strokes ? { strokes: p.strokes, base: p.base || null } : {}), buf: d.buffer.byteLength === d.byteLength ? d.buffer : d.slice().buffer });
    onProgress(photos.length, doc.photos.length);
  }
  const have = new Set([...photos.map(p => p.id), ...(doc.lost || [])]), ids = new Set(doc.shots.map(s => s.id));
  if (doc.shots.some(s => s.photos.some(p => !have.has(p.id)))) throw new Error('備份裡少了照片。');
  if (doc.takes.some(t => !ids.has(t.shotId))) throw new Error('備份裡有 Take 找不到鏡頭。');
  return { ...doc, photos };
}

// 已經合成別張的，只比內容，不比刪除記號
const bare = ({ deletedAt, mergedInto, updatedAt, ...r }) => unstamp(r);
const live1 = (map, m) => { let t = m, n = 0; while (t?.mergedInto && n++ < 20) { const u = map.get(t.mergedInto); if (!u || !(u.mergedFrom || []).includes(t.id)) return null; t = u; } return t && !t.deletedAt ? t : null; };
// 這張說自己合進別張了：確定那一張還在，而且裡面真的有它
export const absorbed = (m, shots) => !!m.mergedInto && !!live1(new Map(shots.map(s => [s.id, s])), m);
// 收到的內容的指紋，用來認出「這一份收過了」。專案可能改過名，不算在內
const sig = (s, ts) => { const t = canon({ ...unstamp(s), project: '' }) + canon(ts); let h = 5381, k = 52711; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); h = (h * 33) ^ c; k = (k * 31 + c) | 0; } return `${t.length}.${h >>> 0}.${k >>> 0}`; };
// 同一張、兩份內容不同：把收到的那份另存一張，再拿來比對
export function asCopy(d, uid) {
  const id = uid(), of = new Map(d.takes.map(t => [t.id, uid()]));
  return { shot: { ...d.shot, id, importOf: d.shot.id, importSig: sig(d.shot, d.takes), mergedInto: undefined, deletedAt: null, photos: d.shot.photos.map(p => ({ ...p, takeId: p.takeId ? of.get(p.takeId) || null : null })) }, takes: d.takes.map(t => ({ ...t, id: of.get(t.id), shotId: id, copyOf: origin(t) })) };
}
// 和 iPad 上的資料比對，只分類，不動任何資料。
// into：備份裡的專案要併進這台的哪個專案，由人選。snaps：合成一張之前的版本，用來認出「這份已經合進來了」。
export function compareBackup(doc, shots, takes, docs = [], into = {}, snaps = []) {
  const mine = new Map(shots.map(s => [s.id, s]));
  const of = (list, id) => list.filter(t => t.shotId === id).sort((a, b) => (a.id < b.id ? -1 : 1));
  const out = { fresh: [], gone: [], same: [], differ: [], renamed: {}, docs: { fresh: [], same: [], differ: [] } }, myDocs = new Map(docs.map(d => [d.id, d]));
  // 備份之後專案改過名：同一顆鏡頭（id 相同）現在在哪個專案，備份裡的就併進去
  for (const s of doc.shots) { const m = mine.get(s.id); if (m && m.project !== s.project) out.renamed[s.project] ||= m.project; }
  for (const d of doc.docs || []) { const m = myDocs.get(d.id); if (m && m.project !== d.project) out.renamed[d.project] ||= m.project; }
  for (const [a, b] of Object.entries(into)) if (a !== b) out.renamed[a] ||= b;
  for (const raw of doc.docs || []) {
    const m = myDocs.get(raw.id), d = { ...raw, project: m?.project || out.renamed[raw.project] || raw.project };
    if (!m) out.docs.fresh.push({ doc: d });
    else if (raw.type === 'dir' || canon(m) === canon(d)) out.docs.same.push({ doc: d }); // 空資料夾沒有內容，不用問
    else out.docs.differ.push({ doc: d, mine: m });
  }
  for (const raw of doc.shots) {
    const bt = of(doc.takes, raw.id), s = stamp({ ...raw, project: mine.get(raw.id)?.project || out.renamed[raw.project] || raw.project }, bt, doc.device), m = mine.get(s.id);
    if (!m) { (s.deletedAt ? out.gone : out.fresh).push({ shot: s, takes: bt }); continue; }
    if (shots.some(v => v.importOf === s.id && v.importSig === sig(s, bt) && (v.mergedInto ? live1(mine, v) : !v.deletedAt))) { out.same.push({ shot: s, takes: bt }); continue; }
    const mt = of(takes, s.id);
    const inside = m.mergedInto && live1(mine, m);
    if (canon(inside ? bare(m) : unstamp(m)) === canon(inside ? bare(s) : unstamp(s)) && canon(mt) === canon(bt)) out.same.push({ shot: s, takes: bt });
    else if (m.mergedFrom && (inside || !m.deletedAt) && snaps.some(x => x.why === 'merge' && x.shot.id === s.id && canon({ ...unstamp(x.shot), project: '' }) === canon({ ...unstamp(s), project: '' }) && canon(of(x.takes, s.id)) === canon(bt))) out.same.push({ shot: s, takes: bt });
    else out.differ.push({ shot: s, takes: bt, mine: m, mineTakes: mt });
  }
  return out;
}
