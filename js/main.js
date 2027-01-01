import { CAM_FIELDS, INFO_FIELDS, CG_FIELDS, PHOTO_KINDS, TAKE_KINDS, RESULTS, CAM_NAMES, QUICK, UNKNOWN, PRESET, STATUS, camField, shotField } from './fields.js';
import * as M from './model.js';
import * as DB from './db.js';
import { makeBackup, readBackup, compareBackup, absorbed, asCopy, backupName } from './backup.js';
import { fromFile, fromCanvas, makeThumb, loadImg, loadPics, annotator, inkCanvas, fingerTaps, MAXH } from './images.js';
import { isBar } from './stamps.js';
import { makeKit } from './kit.js';
import { audit, dupShots, planMerge, applyMerge, openItems, undecided, pairKey, sameName, strokeKey } from './merge.js';
import { buildReport } from './report.js';
import { makeXlsx, checkXlsx } from './xlsx.js';
import { scanUi } from './scanui.js';
import { parse } from './monitor.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const { filled, clone } = M;

const S = {
  set: { k: 'settings', project: '', projects: [], recorder: '', recorders: [], device: '', theme: 'dark', zoom: 1, sortDir: 'new', sortShot: 'new', viewShot: 'grid', recents: {}, lastActive: 0 },
  rolls: { k: 'rolls', v: {} }, backed: { k: 'backed', v: {}, at: 0 }, projs: { k: 'projs', v: {} }, apart: { k: 'apart', v: [] },
  shots: [], takes: [], snaps: [], docs: [], view: 'home', shotId: null, dir: null, docId: null, flt: { q: '', st: '' }, cam: 'A', open: {}, sheet: null, chain: null, over: null, undo: [],
  drafts: [], saving: 0, saveErr: '', askWho: false, offline: '', update: null, trial: false, demo: null, installed: true, backup: null, restore: null, xls: null, pair: null, ink: { tool: 'pen', color: '#111111' },
};
const shotOf = id => S.shots.find(s => s.id === id);
const shot = () => S.shots.find(s => s.id === S.shotId);
const roll = () => (S.rolls.v[S.set.project] ||= {});
const mineShots = () => S.shots.filter(s => s.project === S.set.project && !s.deletedAt).sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : (a.date < b.date ? 1 : -1)));
const projTakes = (project = S.set.project) => { const ids = new Set(S.shots.filter(s => s.project === project && !s.deletedAt).map(s => s.id)); return S.takes.filter(t => !t.deletedAt && ids.has(t.shotId)); };
const live = id => M.liveTakes(S.takes, id);
// S.docs：備註文件（type doc）和還沒有場記表的空資料夾（type dir），都存在 kv。
const docRows = () => S.docs.filter(d => d.project === S.set.project && !d.deletedAt);
const doc = () => S.docs.find(d => d.id === S.docId);
const dirOf = x => ({ story: M.normStory(x.story), date: x.date || '' });
const camOf = (s, n) => s.cams.find(c => c.name === n) || s.cams[0];
const dirName = x => esc(M.normStory(x.story) || (x.date || '').slice(5).replace('-', '/') || '返回');
const cfgOf = () => S.projs.v[S.set.project] || null;

/* ---------- 存檔 ---------- */
let queue = Promise.resolve();
let dead = false; // 另一個視窗接手後，這裡不可以再寫
function persist(put, del) {
  if (dead) return Promise.resolve();
  const data = Object.fromEntries(Object.entries(put).map(([k, rows]) => [k, rows.map(r => (k === 'photos' ? r : k === 'shots' ? cloneShot(r) : clone(r)))]));
  S.saving++; status();
  const p = queue.then(() => DB.write(data, del));
  queue = p.catch(() => {});
  return p.then(() => { S.saving--; status(); }, e => { S.saving--; S.saveErr = e?.name === 'QuotaExceededError' ? (S.demo ? '空間不足' : 'iPad 空間不足') : (e?.message || '寫入失敗'); bars(); throw e; });
}
const save = (put, del) => persist(put, del).catch(() => {});
async function retrySave() {
  try { await persist({ shots: S.shots, takes: S.takes, snapshots: S.snaps, kv: [S.set, S.rolls, S.backed, S.projs, S.apart, ...S.docs, ...kit.rows(), ...scan.rows()] }); S.saveErr = ''; bars(); toast('都存好了'); } catch { toast('還是存不進去。先匯出備份，再清出空間。'); }
}
const saveSet = () => save({ kv: [S.set] });

// 所有改動都走這裡：改之前留底，可以復原；只寫有變的資料。
// 手寫的筆畫只會整份換掉，不會改裡面，所以留底時共用同一份；字多了也不會變慢
const noInk = s => s && { ...s, cams: s.cams.map(({ ink, ...c }) => c) };
const cloneShot = s => { if (!s) return null; const r = clone(noInk(s)); r.cams.forEach((c, i) => { if (s.cams[i].ink) c.ink = s.cams[i].ink; }); return r; };
const sameShot = (a, b) => JSON.stringify(noInk(a)) === JSON.stringify(noInk(b)) && a.cams.every((c, i) => c.ink === b.cams[i].ink || JSON.stringify(c.ink) === JSON.stringify(b.cams[i].ink));
function snap(id) { const ids = [].concat(id); return { ids, shots: ids.map(i => cloneShot(S.shots.find(s => s.id === i))), takes: clone(S.takes.filter(t => ids.includes(t.shotId))), rolls: clone(S.rolls), docs: clone(S.docs), projs: clone(S.projs), dir: S.dir }; }
function diffSave(before) {
  const now = Date.now(), put = {};
  const sh = before.ids.map((id, i) => [S.shots.find(s => s.id === id), before.shots[i]]).filter(([n, o]) => n && !(o && sameShot(n, o))).map(([n]) => n);
  if (sh.length) { sh.forEach(s => { s.updatedAt = now; }); put.shots = sh; }
  const old = new Map(before.takes.map(t => [t.id, JSON.stringify(t)]));
  const ts = S.takes.filter(t => before.ids.includes(t.shotId) && old.get(t.id) !== JSON.stringify(t));
  if (ts.length) { ts.forEach(t => { t.updatedAt = now; }); put.takes = ts; }
  const od = new Map(before.docs.map(d => [d.id, JSON.stringify(d)])), ds = S.docs.filter(d => od.get(d.id) !== JSON.stringify(d));
  ds.forEach(d => { d.updatedAt = now; });
  if (JSON.stringify(S.rolls) !== JSON.stringify(before.rolls)) ds.push(S.rolls);
  if (JSON.stringify(S.projs) !== JSON.stringify(before.projs)) ds.push(S.projs);
  if (ds.length) put.kv = ds;
  return Object.keys(put).length ? save(put) : null;
}
// 背景做完的事（例如照片轉好）要重畫時，先等人寫完字、放開手指、關掉面板，不然游標會不見、按到一半的鍵會漏掉
let touching = 0, paintT;
for (const [ev, on] of [['pointerdown', 1], ['pointerup', 0], ['pointercancel', 0]]) document.addEventListener(ev, () => { touching = on ? Date.now() : Date.now() - 4600; }, true); // 放開後再等 0.4 秒，點擊才算完成
const busy = () => { const a = document.activeElement; return (touching && Date.now() - touching < 5000) || (S.sheet && S.sheet.type !== 'take') || inkPad?.busy() || Date.now() - inkAt < 1500 || a?.tagName === 'TEXTAREA' || (a?.tagName === 'INPUT' && a.type !== 'file'); };
function paintLater() { clearTimeout(paintT); if (!S.stale) return; if (busy()) paintT = setTimeout(paintLater, 250); else render(); }
function commit(label, id, fn, { quiet = false, soft = false } = {}) {
  const before = snap(id);
  const r = fn();
  if (!diffSave(before)) return r;
  pushUndo({ label, before, cam: S.view === 'shot' && before.ids.includes(S.shotId) ? S.cam : null });
  if (soft) { S.stale = true; paintLater(); } else render();
  if (quiet) $('#toast').innerHTML = ''; else toast(label);
  return r;
}
const pushUndo = u => { S.undo.push(u); const ink = S.undo.filter(x => x.ink); if (ink.length > 40) S.undo.splice(S.undo.indexOf(ink[1]), 1); /* 手寫筆數多，不要把別的復原擠掉；最早那筆留著，才退得回去 */ if (S.undo.length > 80) S.undo.shift(); document.querySelectorAll('[data-act=undo]').forEach(b => { b.disabled = false; }); };
// 回收區裡的一筆：doc 備註文件、txt 場記表裡的文字、cfg 攝影機設定、shot 整張舊版
const toBin = x => { const r = { id: M.uid(), at: Date.now(), ...x }; S.snaps.push(r); save({ snapshots: [r] }); };
// 那段字原本寫在哪裡：Take 的筆記，或某一台機的欄位
const txtHost = t => { const s = shotOf(t.shotId), k = t.takeId && S.takes.find(x => x.id === t.takeId); return !s || s.deletedAt || (t.takeId && !k) ? null : k ? [k, 'note'] : [camOf(s, t.cam).info, t.f]; };
const txtNow = t => { const h = txtHost(t); return h && (h[0][h[1]] || ''); };
const inkKeys = (s, n) => { const i = s.cams.find(c => c.name === n)?.ink; return i && new Set(i.strokes.map(strokeKey)); };
// 已經拿回來的就不用再列
const inBin = x => (x.txt ? txtNow(x.txt) !== null && !txtNow(x.txt).includes(x.txt.text) : x.inkb ? !!shotOf(x.inkb.shotId) && !shotOf(x.inkb.shotId).deletedAt && !(l => l && x.inkb.ink.strokes.every(k => l.has(strokeKey(k))))(inkKeys(shotOf(x.inkb.shotId), x.inkb.cam)) : x.cfg ? S.set.projects.includes(x.cfg.project) && PRESET.some(k => filled(x.cfg.cam[k]) && !filled(S.projs.v[x.cfg.project]?.cams.find(c => c.name === x.cfg.cam.name)?.[k])) : true);
function undo() {
  inkPad?.finish(); // 筆還壓著：先存完這一筆，再退
  const u = S.undo.pop(); if (!u) return;
  const b = u.before, cur = snap(b.ids), now = Date.now(), at = S.view === 'shot' ? S.shotId : null;
  if (u.label === '文字') b.ids.forEach((shotId, i) => {
    const lost = (t, a, z) => { if (a && !(z || '').includes(a) && !S.snaps.some(x => x.txt?.shotId === shotId && x.txt.f === t.f && x.txt.cam === t.cam && x.txt.takeId === t.takeId && x.txt.text.includes(a))) toBin({ txt: { shotId, ...t, text: a } }); };
    const s = cur.shots[i], o = b.shots[i]; if (!s || !o) return;
    for (const c of s.cams) for (const f of INFO_FIELDS) if (f.type === 'note') lost({ f: f.id, cam: c.name }, c.info[f.id], o.cams.find(x => x.name === c.name)?.info[f.id]);
    for (const t of cur.takes) if (t.shotId === shotId) lost({ takeId: t.id }, t.note, b.takes.find(x => x.id === t.id)?.note);
  });
  b.ids.forEach((id, i) => {
    const k = S.shots.findIndex(s => s.id === id), was = b.shots[i], cs = S.shots[k];
    if (!was) { cs.deletedAt = now; if (cs.paper) cs.undone = true; return; }
    // 復原掉的照片和手寫也留在回收區
    // （合成一張帶進來的不用留，原本那張場記表就有）
    for (const p of cs.photos) if (!was.photos.some(x => x.id === p.id) && !b.shots.some(o => o && o !== was && o.photos.some(x => x.id === p.id))) was.photos.push({ ...p, deletedAt: p.deletedAt || now });
    S.shots[k] = was;
  });
  const old = new Map(b.takes.map(t => [t.id, t]));
  S.takes = S.takes.map(t => (!b.ids.includes(t.shotId) ? t : old.get(t.id) || (t.deletedAt ? t : { ...t, deletedAt: now, undone: true })));
  S.rolls = b.rolls;
  S.projs = b.projs;
  for (const [p, c] of Object.entries(S.projs.v)) if (JSON.stringify(c) !== JSON.stringify(cur.projs.v[p])) c.updatedAt = now; // 退回去也是一次修改，要重新備份
  const was = new Map(b.docs.map(d => [d.id, d]));
  // 復原會讓備註少掉的字，先留一份到回收區
  for (const d of S.docs) { const o = was.get(d.id); if (!o || !d.text || o.text.includes(d.text) || S.snaps.some(x => x.why === 'undo' && x.doc.id === d.id && x.doc.text.includes(d.text))) continue; toBin({ why: 'undo', doc: clone(d) }); }
  S.docs = S.docs.map(d => was.get(d.id) || { ...d, deletedAt: d.deletedAt || now });
  diffSave(cur);
  if ((S.view === 'shot' && !(shot() && !shot().deletedAt)) || (S.view === 'doc' && doc()?.deletedAt)) S.view = S.dir ? 'day' : 'home';
  if (S.view === 'day' && b.dir && !M.folders(mineShots(), docRows()).some(d => d.key === M.dirKey(S.dir))) S.dir = b.dir; // 資料夾改名被復原，跟著回去
  // 復原的是另一顆或另一台機：帶過去看，不要在看不到的地方改
  const seen = b.ids.find(i => shotOf(i) && !shotOf(i).deletedAt), away = at && b.ids.length && !b.ids.includes(at);
  if (away && seen && S.view === 'shot') { S.shotId = seen; S.dir = dirOf(shot()); S.cam = shot().cams[0].name; }
  if (S.view === 'shot' && b.ids.includes(S.shotId) && u.cam && shot().cams.some(c => c.name === u.cam)) S.cam = u.cam;
  S.sheet = null; S.chain = null; render(); const s = b.ids.length && shotOf(seen || b.ids[0]);
  toast(`已復原：${u.label}${s && (away || S.view !== 'shot') && !u.label.includes(M.sceneLabel(s)) ? `（${M.sceneLabel(s)}）` : ''}`);
}

// 提示只給看，不能按，也不擋按鈕。復原固定在右上角。
let toastT;
function toast(msg) {
  const el = $('#toast');
  el.innerHTML = `<div class="tin">${esc(msg)}</div>`;
  clearTimeout(toastT); toastT = setTimeout(() => { el.innerHTML = ''; }, 3500);
}

/* ---------- 頂端提示 ---------- */
function status() { const el = $('#st'); if (el) el.textContent = S.saveErr ? '沒存進去' : S.saving || noteT ? '存檔中…' : S.demo ? '已存好' : '已存在這台 iPad'; }
function bars() {
  const b = [];
  if (S.saveErr) b.push(`<div class="bar bad"><span><b>剛才的紀錄沒有存進去。</b>${esc(S.saveErr)}。不要關閉工具。</span><button data-act="retry">再存一次</button><button data-act="go" data-v="backup">先匯出備份</button></div>`);
  if (S.trial) b.push('<div class="bar"><span>試用版：可以操作和計時，但不能離線，資料不保證保留。不要記正式資料。</span></div>');
  if (S.demo && S.view !== 'demo') b.push('<div class="bar demo"><span>示範版，內容是編的，可以隨便改。</span><button data-act="go" data-v="demo">回說明</button></div>');
  if (S.askWho && !S.demo) b.push(`<div class="bar"><span>現在還是 <b>${esc(S.set.recorder || '未填')}</b> 在記嗎？</span><button data-act="whoYes">是</button><button data-act="who">換人</button></div>`);
  if (S.drafts.length && !S.over) b.push(`<div class="bar"><span>有 ${S.drafts.length} 張手寫還沒存完。</span><button data-act="draftOpen">打開</button></div>`);
  if (S.update) b.push('<div class="bar"><span>有新版本，手上的紀錄不受影響。</span><button data-act="update">更新</button></div>');
  $('#bars').innerHTML = b.join('');
  status();
}

/* ---------- 畫面 ---------- */
const photoOf = (s, k) => s.photos.filter(p => !p.deletedAt && (!k || p.kind === k));
const thumb = (p, cls = '') => `<img class="${cls}" data-ph="${p.id}" alt="${esc(PHOTO_KINDS.find(k => k.id === p.kind)?.label || '照片')}">`;
const resCls = r => ({ OK: 'ok', Keep: 'keep', NG: 'ng' }[r] || '');
const unBacked = day => S.shots.filter(s => s.project === S.set.project && (!day || s.date === day) && !(S.backed.v[s.id] >= Math.max(s.updatedAt, ...S.takes.filter(t => t.shotId === s.id).map(t => t.updatedAt)))).length + docRows().filter(d => d.type === 'doc' && (!day || d.date === day) && !(S.backed.v[d.id] >= d.updatedAt)).length + (!day && cfgOf()?.updatedAt > (S.backed.v[`proj:${S.set.project}`] || 0) ? 1 : 0) + (day ? 0 : kit.unBacked(S.backed.v));

function render() {
  S.stale = false; applyZoom();
  inkPad?.finish(); // 筆還沒放開也先存
  const spot = `${S.view}/${S.shotId}/${S.scan.id || ''}`, stay = S.spot === spot; S.spot = spot; // 換到另一顆就從最上面開始
  const keep = {}; document.querySelectorAll('[data-scroll]').forEach(e => { keep[e.dataset.scroll] = [e.scrollTop, e.scrollLeft]; });
  document.documentElement.dataset.theme = S.set.theme;
  $('#view').innerHTML = S.demo && S.view === 'demo' ? S.demo.vDemo() : !S.set.project && S.view !== 'backup' ? vSetup() : S.view === 'shot' && shot() ? vShot() : S.view === 'backup' ? vBackup() : S.view === 'more' ? vMore() : S.view === 'merge' ? vMerge() : S.view === 'pair' ? vPair() : S.view === 'projects' ? vProjects() : S.view === 'cams' ? vCams() : S.view === 'scanp' && scan.cur() ? scan.vPage() : ['scan', 'scanp'].includes(S.view) ? scan.vScan() : S.view === 'day' && S.dir ? vDay() : S.view === 'doc' && doc() ? vDoc() : vHome();
  if (!stay) $('#view').scrollTop = 0; // 手機橫拿時是整頁一起捲
  document.querySelectorAll('[data-scroll]').forEach(e => { [e.scrollTop, e.scrollLeft] = (stay || !['L', 'C', 'strip', 'spl', 'spr'].includes(e.dataset.scroll) ? keep[e.dataset.scroll] : null) || [0, 0]; });
  mountInk(); bars(); renderSheet(); fillImgs(); scan.fill(); status();
}

// 示範版可能在電腦或別家手機上開
const shareTxt = () => (S.demo ? '下載檔案' : 'AirDrop 或存到「檔案」');
function vSetup() {
  if (!S.installed) return `<section class="setup"><h1>先把特效場記加到主畫面</h1><p>加到主畫面後才能離線使用，資料也才會留住。</p>
<ol><li>按 Safari 上方的「分享」按鈕（方框加向上箭頭）。</li><li>選「加入主畫面」，再按「加入」。</li><li>關掉這一頁，從主畫面的圖示打開。</li></ol>
<p class="mute">從 Safari 記的資料不會跟到主畫面那一份，所以不要在這裡開始記。</p><button class="btn ghost" data-act="tryHere">只是試用，先在這裡看</button></section>`;
  return `<section class="setup"><h1>特效場記</h1><p>填這兩格就可以開始，之後不用再打。可以用 Apple Pencil 直接寫在格子裡。</p>
<label>專案名稱<input id="s-proj" autocomplete="off" enterkeyhint="next"></label><label>你的名字<input id="s-who" autocomplete="off" enterkeyhint="done"></label>
<button class="btn pri" data-act="setup">開始</button><button class="btn ghost" data-act="go" data-v="backup" data-setup="1">我有備份檔，要還原</button></section>`;
}

function top(left, mid, right) { return `<header class="top"><div class="l">${left}</div><div class="m">${mid}</div><div class="r">${right}</div></header>`; }
const zoomBtn = '<button class="btn ghost ic" data-act="zoom" aria-label="頁面縮放">縮放</button>';
const undoBtn = () => `<button class="btn ic" data-act="undo" ${S.undo.length ? '' : 'disabled'} aria-label="復原上一步">↶<span class="w"> 復原</span></button>`;

// 同一顆有兩張、還沒決定要不要合的，檔號一定會重複：只提醒去比對，不一條一條列
const pend = () => dupShots(mineShots(), S.apart.v);
const dups = (ps = pend()) => { const k = new Set(ps.map(([a, b]) => pairKey(a, b))); return M.duplicateFiles(S.shots.filter(s => s.project === S.set.project), S.takes).filter(d => !k.has(pairKey(d.a.shot, d.b.shot))); };
// 三個人記同一顆會兩兩配成三對：連在一起的算同一顆
const pendGroups = l => l.reduce((g, p) => { const hit = g.filter(x => p.some(s => x.has(s))); return [...g.filter(x => !hit.includes(x)), new Set([...hit.flatMap(x => [...x]), ...p])]; }, []);
const pendBox = (l, g = pendGroups(l)) => (g.length ? `<div class="warn"><b>${g.length} 顆鏡頭有${g.every(x => x.size === 2) ? '兩張' : '兩張以上的'}場記表</b>（${esc(g.slice(0, 3).map(x => `${M.sceneLabel([...x][0])}${x.size > 2 ? ` ${x.size} 張` : ''}`).join('、'))}${g.length > 3 ? '…' : ''}），還沒決定要不要合。 <button class="lnk" data-act="go" data-v="merge">去比對</button></div>` : '');
// 場記表裡：這一顆還有別張、檔號也撞到的，用一條說完
function twin(s) {
  const l = pend().filter(p => p.includes(s)); if (!l.length) return '';
  const o = new Set(l.flat()), f = [...new Set(M.duplicateFiles([...o], S.takes).filter(d => d.a.shot === s || d.b.shot === s).map(d => d.file))];
  return `<div class="warn"><b>這一顆有 ${o.size} 張場記表</b>，還沒決定要不要合。${f.length ? `兩邊都有的檔號：${esc(f.slice(0, 4).join('、'))}${f.length > 4 ? `…共 ${f.length} 個` : ''}。` : ''} <button class="lnk" data-act="go" data-v="merge">去比對</button></div>`;
}
const dupBox = list => list.map(d => `<div class="warn"><b>檔號重複：${esc(d.file)}</b> 出現在 <button class="lnk" data-act="openTake" data-id="${d.a.take.id}">${esc(M.sceneLabel(d.a.shot))} ${esc(takeName(d.a.take))}</button> 和 <button class="lnk" data-act="openTake" data-id="${d.b.take.id}">${esc(M.sceneLabel(d.b.shot))} ${esc(takeName(d.b.take))}</button></div>`).join('');
const SORT_DIR = { new: '日期新的在上', old: '日期舊的在上', story: '照劇中內容' }, SORT_SHOT = { new: '最新建立的在下', scene: '照場次、鏡號', status: '待補的在上' };
const statusCache = () => { const by = Map.groupBy ? Map.groupBy(S.takes, t => t.shotId) : S.takes.reduce((m, t) => m.set(t.shotId, [...(m.get(t.shotId) || []), t]), new Map()), m = new Map(); return s => { if (!m.has(s.id)) m.set(s.id, M.shotStatus(s, by.get(s.id) || [])); return m.get(s.id); }; };
const dayName = d => `${d.date === M.localDate() ? '今天' : d.date ? `週${'日一二三四五六'[new Date(`${d.date}T12:00`).getDay()]}` : ''}`;
const docCard = d => `<button class="doc" data-act="openDoc" data-id="${d.id}"><b>${esc(d.title || '備註')}</b><span>${esc((d.text || '還沒有內容').slice(0, 90))}</span><small>${esc(hm(d.updatedAt))}</small></button>`;
// 找東西的那一列。打字時只重畫下面的結果，輸入框不會跳掉。
function finder(shots, st) {
  const n = k => shots.filter(s => st(s) === k).length;
  return `<div class="find"><input id="q" type="search" autocomplete="off" placeholder="找場次、檔號、備註…" aria-label="搜尋" value="${esc(S.flt.q)}"><div class="chips">${[['', '全部'], ...STATUS].map(([k, l]) => `<button class="chip ${S.flt.st === k ? 'on' : ''}" aria-pressed="${S.flt.st === k}" data-act="flt" data-v="${k}">${l} ${k ? n(k) : shots.length}</button>`).join('')}<button class="chip sort" data-act="sort">排列：${S.view === 'day' ? SORT_SHOT[S.set.sortShot] : SORT_DIR[S.set.sortDir] || SORT_DIR.story}</button></div>${S.view === 'day' ? `<div class="seg vw" role="group" aria-label="顯示方式">${[['grid', '塊狀'], ['list', '條列']].map(([k, l]) => `<button class="${S.set.viewShot === k ? 'on' : ''}" aria-pressed="${S.set.viewShot === k}" data-act="viewShot" data-v="${k}">${l}</button>`).join('')}</div>` : ''}</div>`;
}
function results() {
  const day = S.view === 'day', st = statusCache(), { q, st: want } = S.flt, k = day && M.dirKey(S.dir);
  const all = mineShots().filter(s => !day || M.dirKey(s) === k), rows = docRows().filter(d => !day || M.dirKey(d) === k);
  const hit = all.filter(s => (!want || st(s) === want) && (!q.trim() || M.shotMatches(s, S.takes, q))), dh = want ? [] : rows.filter(d => (d.type === 'doc' ? !q.trim() || M.docMatches(d, q) : !day && q.trim() && M.dirLabel(d).toLowerCase().includes(q.trim().toLowerCase())));
  const cards = l => (l.length ? `<div class="cards ${S.set.viewShot === 'list' ? 'rows' : 'grid'}">${M.sortShots(l, S.set.sortShot, st).map(card).join('')}</div>` : ''), docs = l => (l.length ? `<div class="docs">${l.map(docCard).join('')}</div>` : '');
  const none = '<p class="empty sm">沒有符合的。</p>';
  if (day) {
    if (!all.length && !rows.some(d => d.type === 'doc')) return '<div class="empty"><h1>還沒有場記表</h1><p>每顆特效鏡頭開一張。按下面的「新鏡頭」，填場次和鏡號就能開始記 Take。</p></div>';
    return `${dh.length ? `<h2>備註文件</h2>${docs(dh)}` : ''}${hit.length ? `<h2>場記表</h2>${cards(hit)}` : ''}${hit.length + dh.length ? '' : none}`;
  }
  const list = M.sortFolders(M.folders(want || q.trim() ? hit : all, want || q.trim() ? dh : rows), S.set.sortDir);
  if (!list.length) return want || q.trim() ? none : '<div class="empty"><h1>先開一個劇中內容／日期</h1><p>按下面的按鈕，寫這場在拍什麼，日期會自動帶今天。同一天的場記表和備註都放在裡面。</p></div>';
  if (want || q.trim()) return list.map(d => `<h2>${esc(M.dirLabel(d))}</h2>${docs(d.docs)}${cards(d.shots)}${d.docs.length + d.shots.length ? '' : `<p class="mute">裡面還沒有場記表。</p><button class="btn" data-act="openDir" data-story="${esc(d.story)}" data-date="${esc(d.date)}">打開</button>`}`).join('');
  return `<div class="dirs">${list.map(d => { const bad = d.shots.filter(s => st(s) !== 'done').length; return `<button class="dir" data-act="openDir" data-story="${esc(d.story)}" data-date="${esc(d.date)}"><b>${esc(d.story || '沒寫劇中內容')}</b><span class="dt">${esc(d.date || '沒有日期')}　${dayName(d)}</span><span>${d.shots.length} 張場記表${d.docs.length ? `，${d.docs.length} 份備註` : ''}</span>${bad ? `<i class="need">${bad} 張未齊</i>` : d.shots.length ? '<i class="alln">已齊</i>' : ''}</button>`; }).join('')}</div>`;
}
const bkBtn = () => { const n = unBacked(); return `<button class="btn" data-act="go" data-v="backup">備份${n ? `<i class="dot">${n}</i>` : ''}</button>`; };
const whoBtn = () => `<button class="chip" data-act="who">記錄者：<b>${esc(S.set.recorder || '未填')}</b></button>`;
function vHome() {
  return top(`<button class="btn" data-act="go" data-v="projects">‹ 專案</button>${zoomBtn}`, `<b class="ttl">${esc(S.set.project)}</b><small id="st"></small>`, `${undoBtn()}${bkBtn()}`)
  + `<div class="home" data-scroll="home">${pendBox(pend())}${dupBox(dups())}<div class="chips tools">${whoBtn()}<button class="chip" data-act="go" data-v="cams">攝影機設定${camSummary()}</button><button class="chip" data-act="go" data-v="merge">合併、匯出 Excel${mergeDot()}</button><button class="chip" data-act="go" data-v="scan">讀手寫場記表</button><button class="chip" data-act="go" data-v="more">設定、回收區</button></div>
${finder(mineShots(), statusCache())}<div id="results">${results()}</div></div>
<footer class="dock"><button class="btn pri big" data-act="newDir">＋ 新劇中內容／日期</button></footer>`;
}
function vDay() {
  const k = M.dirKey(S.dir), list = mineShots().filter(s => M.dirKey(s) === k);
  return top(`<button class="btn" data-act="go" data-v="home">‹ <b>${esc(S.set.project)}</b></button>${zoomBtn}`, `<button class="btn ghost ttl" data-act="editDir"><b>${esc(M.dirLabel(S.dir))}</b></button><small id="st"></small>`, `${undoBtn()}${bkBtn()}`)
  + `<div class="home" data-scroll="day:${esc(k)}">${pendBox(pend().filter(p => p.some(s => list.includes(s))))}${dupBox(dups().filter(d => list.includes(d.a.shot) || list.includes(d.b.shot)))}<div class="chips tools">${whoBtn()}</div>${finder(list, statusCache())}<div id="results">${results()}</div></div>
<footer class="dock duo"><button class="btn big" data-act="newDoc">＋ 備註文件</button><button class="btn pri big" data-act="newShot">＋ 新鏡頭</button></footer>`;
}
function vDoc() {
  const d = doc();
  return top(`<button class="btn" data-act="go" data-v="day">‹ <b>${dirName(d)}</b></button>${zoomBtn}`, `<b class="ttl">備註文件</b><small id="st"></small>`, undoBtn())
  + `<div class="docp"><div class="row"><input data-doc="title" aria-label="標題" autocomplete="off" placeholder="標題" value="${esc(d.title)}"><button class="btn" data-act="stamp">＋ 加一則</button><button class="btn ghost" data-act="delDoc">刪除</button></div><textarea data-doc="text" data-scroll="doc" aria-label="內容" placeholder="討論內容。可以打字，也可以用 Apple Pencil 直接寫。「加一則」會先寫上時間和名字。">${esc(d.text)}</textarea></div>`;
}
function vProjects() {
  const by = p => S.shots.filter(s => s.project === p && !s.deletedAt);
  return top(S.set.project ? '<button class="btn" data-act="go" data-v="more">設定</button>' + zoomBtn : '', '<b class="ttl">專案</b><small id="st"></small>', '')
  + `<div class="home" data-scroll="projects"><div class="dirs">${S.set.projects.map(p => { const l = by(p), n = M.folders(l, S.docs.filter(d => d.project === p && !d.deletedAt)).length, last = l.map(s => s.date).sort().pop(); return `<button class="dir ${p === S.set.project ? 'on' : ''}" data-act="proj" data-v="${esc(p)}"><b>${esc(p)}</b><span>${n} 個劇中內容／日期，${l.length} 張場記表</span><span>${last ? `最近 ${esc(last)}` : '還沒開始'}</span></button>`; }).join('')}</div></div>
<footer class="dock"><button class="btn pri big" data-act="newProj">＋ 新專案</button></footer>`;
}
/* 專案基本設定：每台機的機型和解析度 */
const camSummary = () => { const l = (cfgOf()?.cams || []).filter(c => PRESET.some(k => filled(c[k]))); return l.length ? `：${esc(l.map(c => `${c.name} ${c.model || c.res}`).join('、'))}` : '<i class="dot">未填</i>'; };
function vCams() {
  const c = cfgOf()?.cams || [], left = c.some(x => PRESET.some(k => !filled(x[k]))) || !c.length;
  return top('<button class="btn" data-act="go" data-v="home">‹ <b>完成</b></button>', '<b class="ttl">攝影機設定</b><small id="st"></small>', undoBtn())
  + `<div class="home pg" data-scroll="cams"><p>「${esc(S.set.project)}」開拍前先設定一次。記錄時選到哪台機，就自動帶入機型和解析度，現場還是可以改。</p>
${c.map(x => `<div class="pcam"><h3>${esc(x.name)} 機</h3><div class="tiles">${PRESET.map(k => tile(camField[k], x[k], `data-act="preset" data-cam="${esc(x.name)}" data-f="${k}"`, '', true)).join('')}</div>${c.length > 1 ? `<button class="btn ghost" data-act="rmPreset" data-cam="${esc(x.name)}">移除</button>` : ''}</div>`).join('')}
<div class="row wrap"><button class="btn" data-act="addPreset">＋ 加一台</button></div><p class="mute">之後才改這裡，已經記好的場記表不會變，只影響新開的。</p></div>
<footer class="dock"><button class="btn ${left ? '' : 'pri'} big" data-act="go" data-v="home">${left ? '先跳過，之後再填' : '完成'}</button></footer>`;
}
function card(s) {
  const t = live(s.id), miss = M.missing(s, S.takes).length, f = photoOf(s, 'frame')[0] || photoOf(s)[0], tk = t.filter(x => x.kind === 'take');
  const oks = tk.flatMap(x => Object.entries(x.cams).filter(([, c]) => c.result === 'OK').map(([n, c]) => M.fileName(n, c)));
  return `<button class="card" data-act="open" data-id="${s.id}"><span class="pic">${f ? thumb(f) : '<em>沒有畫面</em>'}</span><span class="tx"><b>${esc(M.sceneLabel(s))}</b><span>${tk.length} 個 Take${t.length > tk.length ? `，${[...new Set(t.filter(x => x.kind !== 'take').map(x => TAKE_KINDS[x.kind]))].join('、')}` : ''}</span><span class="okf">${oks.length ? `OK ${esc(oks.slice(-2).join('、'))}` : '還沒有 OK'}</span></span>${miss ? `<span class="need">缺 ${miss} 項</span>` : '<span class="alln">齊了</span>'}</button>`;
}
const words = v => (v || '').split(/[、\n]/).map(x => x.trim()).filter(Boolean);
const takeName = t => (t.kind === 'take' ? `Take ${t.no}` : TAKE_KINDS[t.kind]);

function tile(f, v, act, extra = '', isMust) {
  const has = filled(v);
  return `<button class="tile ${has ? '' : isMust ? 'must' : 'opt'}" ${!has && isMust ? `aria-label="${esc(f.short || f.label)}，必填，還沒填"` : ''} ${act}><small>${esc(f.short || f.label)}</small><b>${has ? esc(M.showVal(f, v)) : isMust ? '　' : '—'}</b>${extra}</button>`;
}
// 以下的內容每台機各一份，畫面上是哪台機就改哪台
const chips = (c, id) => { const f = shotField[id], v = [].concat(c.info[id] || []); return `<div class="chips" role="group" aria-label="${esc(f.label)}">${[...f.opts, ...v.filter(x => !f.opts.includes(x))].map(o => `<button class="chip ${v.includes(o) ? 'on' : ''}" aria-pressed="${v.includes(o)}" data-act="chip" data-f="${id}" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`; };
const note = (c, id, ph = '') => `<textarea data-note="${id}" data-cam="${esc(c.name)}" rows="2" aria-label="${esc(`${c.name} 機${shotField[id].label}`)}" placeholder="${esc(ph)}">${esc(c.info[id])}</textarea>`;
const COLORS = [['#111111', '黑'], ['#ff3b30', '紅'], ['#ff9500', '橙'], ['#ffd60a', '黃'], ['#0f8a3c', '綠'], ['#0a6cff', '藍'], ['#a13ad6', '紫'], ['#ffffff', '白']];
const TOOLS = [['pen', '筆'], ['erase', '橡皮擦'], ['select', '圈選']];
// 照片列：有照片的排前面；還沒有「畫面、現場」就先放空格，有了以後再加的格子排到最後。
// 兩台機以上：每台機各有一格「A 機畫面」，放進去就記得是哪台機的。沒標是哪台機的（共用）排最前面
function strip(s) {
  const two = s.cams.length > 1, order = PHOTO_KINDS.map(k => k.id), ps = photoOf(s).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)), has = k => ps.some(p => p.kind === k), known = p => s.cams.some(c => c.name === p.cam);
  const add = (k, l, cam) => `<label class="ph add ${k === 'frame' && !has(k) ? 'must' : ''}"><b>＋</b><small>${esc(l)}</small><input type="file" accept="image/*" multiple data-photo="${k}" ${cam ? `data-cam="${esc(cam)}"` : ''}></label>`, pen = (k, l) => `<button class="ph add" data-act="sketch" data-k="${k}"><b>✎</b><small>${l}</small></button>`;
  const pic = p => { const l = PHOTO_KINDS.find(k => k.id === p.kind)?.label || ''; return `<button class="ph" data-act="photo" data-id="${p.id}">${thumb(p)}<small>${esc(two && p.cam ? `${p.cam} 機${l}` : l)}</small></button>`; }, pics = f => ps.filter(f).map(pic).join('');
  const cams = two ? s.cams.filter(c => c.on || ps.some(p => p.kind === 'frame' && p.cam === c.name)) : [], own = c => ps.some(p => p.kind === 'frame' && p.cam === c.name);
  const front = two ? pics(p => p.kind === 'frame' && !known(p)) + cams.map(c => (own(c) ? pics(p => p.kind === 'frame' && p.cam === c.name) : add('frame', `${c.name} 機畫面`, c.name))).join('') : has('frame') ? pics(p => p.kind === 'frame') : add('frame', '畫面');
  const more = (two ? cams.filter(own).map(c => add('frame', `再加 ${c.name} 機畫面`, c.name)).join('') : has('frame') ? add('frame', '再加畫面') : '') + (has('site') ? add('site', '再加現場') : '');
  return `<div class="photos line" data-scroll="strip">${front}${has('site') ? pics(p => p.kind === 'site') : add('site', '現場')}${pics(p => !['frame', 'site'].includes(p.kind))}${add('board', '分鏡')}${pen('note', '手寫')}${pen('plan', '畫平面圖')}${add('aiRef', '新場景參考')}${navigator.clipboard?.read ? '<button class="ph add" data-act="paste"><b>⎘</b><small>貼上圖片</small></button>' : ''}${more}</div>`;
}

// 同一個資料夾裡的順序：清單照場次排就照場次，其他照建立的先後
const siblings = s => M.sortShots(mineShots().filter(x => M.dirKey(x) === M.dirKey(s)), S.set.sortShot === 'scene' ? 'scene' : 'new');
// 讀照片裡的數值：這幾項監看螢幕上通常都有
// 開發中，先不顯示（使用者 2027-01-01）。測試時網址加 ?dev=photo 才會出現
const PHOTO_READ = new URLSearchParams(location.search).get('dev') === 'photo';
const READ = ['focal', 'aperture', 'iso', 'shutter', 'wb', 'fps', 'res'];
const monOf = (s, c) => (!PHOTO_READ || S.trial || typeof OffscreenCanvas === 'undefined' ? null : photoOf(s, 'frame').filter(p => !p.cam || p.cam === c.name).pop());
const LATER = CAM_FIELDS.filter(f => f.later), laterLeft = c => LATER.filter(f => M.mustCam(f, c) && !filled(M.effective(c)[f.id]));
function vShot() {
  const s = shot(), t = live(s.id), miss = M.missing(s, S.takes), c = s.cams.find(x => x.name === S.cam) || s.cams[0];
  S.cam = c.name;
  const eff = M.effective(c), isMust = f => M.mustCam(f, c, eff.move);
  const camTile = f => tile(f, eff[f.id], `data-act="field" data-l="cam" data-f="${f.id}"`, f.id in c.diff ? '<i>有變動</i>' : '', isMust(f));
  const shotTile = id => tile(shotField[id], s[id], `data-act="field" data-l="shot" data-f="${id}"`, '', shotField[id].need === 'must'), infoTile = id => tile(shotField[id], c.info[id], `data-act="field" data-l="info" data-f="${id}"`, '', shotField[id].need === 'must');
  const left = miss.filter(m => ['cam', 'shot', 'info'].includes(m.where)).length, r = roll();
  const nextNo = M.upcomingNo(s, t), two = s.cams.length > 1, inMain = f => (f.need === 'must' && !f.later) || (f.need === 'track' && (isMust(f) || filled(eff.track))) || (f.id === 'board' && two), who = two ? ` <small>${esc(c.name)} 機</small>` : '';
  const det = (id, title, body, cnt) => `<details class="sec" data-open="${id}" ${S.open[id] ? 'open' : ''}><summary>${title}${who}${cnt ? `<small>已填 ${cnt}</small>` : ''}</summary>${body}</details>`;
  const cnt = ids => ids.filter(i => filled(c.info[i])).length, sibs = siblings(s), at = sibs.indexOf(s), prev = sibs[at - 1], next = sibs[at + 1];
  const cgFrom = !CG_FIELDS.some(k => filled(c.info[k])) && s.cams.find(x => x !== c && CG_FIELDS.some(k => filled(x.info[k])));
  return top(`<button class="btn" data-act="go" data-v="day" aria-label="回到清單">‹ <b>${dirName(s)}</b></button>${zoomBtn}`, `<button class="btn ghost ttl" data-act="editShot"><b>${esc(M.sceneLabel(s))}</b></button><small id="st"></small>`, `${undoBtn()}<button class="btn" data-act="goShot" data-id="${prev?.id || ''}" ${prev ? '' : 'disabled'} aria-label="上一顆">‹<span class="w"> 上一顆</span></button>${next ? `<button class="btn" data-act="goShot" data-id="${next.id}">下一顆 ›</button>` : '<button class="btn" data-act="newShot">＋ 下一顆</button>'}`)
  + `<div class="fix">${strip(s)}<div class="tabs">${s.cams.map(x => `<button class="tab ${x === c ? 'on' : ''}" data-act="cam" data-v="${esc(x.name)}">${esc(x.name)} 機${filled(x.base.model) ? `<small>${esc(x.base.model)}</small>` : ''}</button>`).join('')}<button class="tab plus" data-act="addCam">＋ 加一台</button>${left ? `<button class="btn pri" data-act="chain">依序填</button>` : ''}</div></div>
<div class="cols" data-scroll="C"><section class="col" data-scroll="L">
${twin(s)}${dupBox(dups().filter(d => d.a.shot === s || d.b.shot === s))}<div class="sec">${monOf(s, c) && READ.some(k => !filled(eff[k])) ? `<button class="chip mon" data-act="mon" data-id="${monOf(s, c).id}">從「畫面」照片讀數值</button>` : ''}<div class="tiles">${CAM_FIELDS.filter(inMain).map(camTile).join('')}</div>
${laterLeft(c).length ? `<div class="later"><button data-act="laterOpen">${laterLeft(c).map(f => esc(f.short)).join('、')}還沒填（要做攝影機追蹤）</button><button class="chip" data-act="unkAll">${laterLeft(c).length > 1 ? '這幾項都沒量' : '沒量'}</button></div>` : ''}
<details class="in" data-open="cam" ${S.open.cam ? 'open' : ''}><summary>機高、到主體、角度、機型、鏡頭型號、對焦距離、濾鏡${two ? '' : '、分鏡'}</summary><div class="tiles">${CAM_FIELDS.filter(f => !inMain(f)).map(camTile).join('')}</div>${two ? `<button class="btn ghost" data-act="rmCam">移除 ${esc(c.name)} 機</button>` : ''}</details></div>
<div class="sec"><div class="${filled(c.info.fxType) || c.info.fxWhat ? '' : 'mbox'}" id="cg"><h3>CG 內容${who}</h3>${cgFrom ? `<button class="chip copy" data-act="copyCg" data-v="${esc(cgFrom.name)}">照抄 ${esc(cgFrom.name)} 機的 CG 內容</button>` : ''}${chips(c, 'fxType')}${note(c, 'fxWhat', '要做什麼（可以用筆寫）')}</div>
<details class="in" data-open="fx" ${S.open.fx ? 'open' : ''}><summary>留、換、加、難度</summary><label>留${note(c, 'fxKeep')}</label><label>換${note(c, 'fxSwap')}</label><label>加${note(c, 'fxAdd')}</label><label>難度</label>${chips(c, 'fxHard')}</details></div>
<div class="sec"><h3>備註${who}</h3><div class="chips">${QUICK.remark.map(q => `<button class="chip ${words(c.info.remark).includes(q) ? 'on' : ''}" data-act="quick" data-v="${esc(q)}">${esc(q)}</button>`).join('')}</div>${note(c, 'remark', '打字')}
<div class="ink"><div class="itl"><b>手寫備註</b><div class="seg">${TOOLS.map(([k, l]) => `<button class="${S.ink.tool === k ? 'on' : ''}" data-act="inkTool" data-v="${k}">${l}</button>`).join('')}</div><div class="pens">${COLORS.slice(0, 7).map(([v, n]) => `<button class="pen ${S.ink.color === v ? 'on' : ''}" data-act="inkPen" data-v="${v}" aria-label="${n}"><i style="background:${v}"></i></button>`).join('')}</div><button class="chip" data-act="inkRm" id="inkRm" hidden>刪除圈選</button><button class="chip" data-act="inkBig">放大寫</button></div><canvas id="ink" aria-label="${esc(c.name)} 機手寫備註"></canvas><p class="mute">用 Apple Pencil 直接寫，手指是捲動。沒有筆就按「放大寫」。</p></div></div>
${det('scene', '景別、內外、時段、劇中地', `${chips(c, 'size')}${chips(c, 'io')}${chips(c, 'dn')}<div class="tiles">${['place', 'unit'].map(infoTile).join('')}${['date', 'recorder'].map(shotTile).join('')}</div>`, cnt(['size', 'io', 'dn', 'place', 'unit']))}
${det('ref', '量測和參考', `<div class="tiles">${['marker', 'screen', 'gridNo'].map(infoTile).join('')}</div><label>替代物尺寸${note(c, 'proxy')}</label><label>接手點${note(c, 'handoff')}</label><label>參考照檔號${note(c, 'refFile')}</label>`, cnt(['marker', 'screen', 'gridNo', 'proxy', 'handoff', 'refFile']))}
</section>
<section class="col" data-scroll="R"><h2 class="th">Take <small>${t.length ? '點一下可以改' : ''}</small></h2>${t.length ? `<ol class="takes">${t.map(x => takeRow(s, x)).join('')}</ol>` : '<div class="empty sm"><p>喊卡之後，按下面的 <b>OK</b>、<b>Keep</b> 或 <b>NG</b>，這一條就記好了。</p><p>檔號會自動跳到下一號。</p></div>'}</section></div>
<footer class="dock rec"><div class="now"><button class="nno" data-act="nextNo">Take ${nextNo}</button><div class="files">${s.cams.map(x => { const q = r[x.name], rec = x.on && !x.once, chk = M.rollNeedsCheck(q), warn = rec && (chk || q.carried); return `<button class="file ${!rec ? 'off' : warn ? 'chk' : ''}" data-act="file" data-cam="${esc(x.name)}"><b>${esc(!x.on ? `${x.name} 機停用中` : x.once ? `${x.name} 機這條沒錄` : q && filled(q.clip) ? M.fileName(x.name, q) : `${x.name} 機檔號未填`)}</b>${warn ? `<small${q && filled(q.clip) ? ' class="ask"' : ''}>${!q || !filled(q.clip) ? '點這裡填檔號' : chk ? '前一天的，請確認' : '接上一顆，對嗎？'}</small>` : ''}</button>`; }).join('')}</div>
<div class="extra">${['plate', 'ball', 'hdri'].map(k => `<button class="btn" data-act="log" data-k="${k}" data-r="OK">${TAKE_KINDS[k]}</button>`).join('')}</div></div>
<div class="go"><button class="rb ng" data-act="log" data-r="NG">NG</button><button class="rb keep" data-act="log" data-r="Keep">Keep</button><button class="rb ok" data-act="log" data-r="OK">OK</button></div></footer>`;
}
function takeRow(s, t) {
  const cs = Object.entries(t.cams), rs = [...new Set(cs.map(([, c]) => c.result))], one = rs.length === 1;
  const ph = photoOf(s).filter(p => p.takeId === t.id).length;
  return `<li><button class="take ${t.kind !== 'take' ? 'sp' : one ? resCls(rs[0]) : ''}" data-act="take" data-id="${t.id}"><b class="no">${esc(takeName(t))}</b><span class="fs">${t.kind === 'hdri' ? `<span>${esc(t.hdriFile || '已拍')}</span>` : cs.map(([n, c]) => `<span class="${filled(c.clip) ? '' : 'nof'}">${esc(filled(c.clip) ? M.fileName(n, c) : `${n} 機檔號未填`)}${one ? '' : ` <i class="${resCls(c.result)}">${c.result}</i>`}</span>`).join('')}</span>${t.kind === 'take' ? `<span class="rs">${one ? rs[0] : ''}</span>` : ''}
${cs.filter(([, c]) => Object.keys(c.diff).length).map(([n, c]) => `<span class="df">${esc(cs.length > 1 ? `${n} 機 ` : '')}${esc(M.diffText(c.diff))}</span>`).join('')}${t.tags.length || t.note || ph ? `<span class="nt">${esc([...t.tags, t.note].filter(Boolean).join('、'))}${ph ? ` 照片 ${ph}` : ''}</span>` : ''}</button></li>`;
}

/* ---------- 備份 ---------- */
// 收到的和這台的同一張不一樣：列出差在哪裡，三種處理方式由人選
function differRow(d, pick) {
  const mt = d.mineTakes.filter(t => !t.deletedAt), bt = d.takes.filter(t => !t.deletedAt), inside = absorbed(d.mine, S.shots), both = !d.mine.deletedAt && !d.shot.deletedAt;
  const say = [], cut = l => `${l.slice(0, 6).join('；')}${l.length > 6 ? `…共 ${l.length} 處` : ''}`;
  if (both) {
    const p = planMerge(d.mine, d.mineTakes, d.shot, d.takes, S.set.device), q = planMerge(d.shot, d.takes, d.mine, d.mineTakes, S.set.device), one = t => `${takeName(t)}${Object.entries(t.cams).map(([n, c]) => ` ${M.fileName(n, c)}`).join('、')}`, fills = x => x.fill.filter(f => !f.quiet).map(f => `${f.label} ${f.text}`);
    if (p.items.length) say.push(`不一樣：${cut(p.items.map(i => `${i.label} ${i.ta} → ${i.tb}`))}`);
    const more = [...p.onlyB.filter(t => !p.ask.has(t.id)).map(one), ...fills(p)], less = [...p.onlyA.filter(t => !p.ask.has(t.id)).map(one), ...fills({ fill: q.fill.filter(f => !p.items.some(i => i.label === f.label)) })];
    if (more.length) say.push(`只有收到的有：${cut(more)}`); if (less.length) say.push(`只有這台有：${cut(less)}`);
    if (!say.length) say.push('只差在照片、手寫、順序或時間');
  }
  const extra = (d.shot.mergedFrom || []).filter(i => !(d.mine.mergedFrom || []).includes(i)).length, free = freed(d.mine, d.shot).length;
  if (inside) say.push('這張在這台已經合進別張了。選「再合一次」，會放回清單和合好的那張比對。');
  else if (d.mine.mergedInto) say.push('這張在這台的回收區，內容不在清單裡。');
  if (extra) say.push(`收到的這張是合成好的，裡面有別人的紀錄。選「留這台的」，別人的紀錄不會出現在這台。`);
  if (d.shot.deletedAt && !d.mine.deletedAt) say.push(d.shot.mergedInto ? `收到的這張已經合進別張了${S.restore.doc.shots.some(s => s.id === d.shot.mergedInto && !s.deletedAt) ? '' : '，但合好的那張不在這份檔案裡'}。選「換成收到的」，這張會離開清單，放進回收區。` : '對方把這張刪掉了。選「換成收到的」，這張會離開清單，放進回收區。');
  if (free && !inside) say.push(`這台的是合成後的。選「換成收到的」，會退回合成前，合進來的 ${free} 張也會放回清單，要再合一次。`);
  const n = l => `${l.length} 筆`, opt = (v, t) => `<button class="chip ${pick === v ? 'on' : ''}" data-act="pick" data-id="${d.shot.id}" data-v="${v}">${t}</button>`;
  return `<div class="diffr"><b>${esc(M.sceneLabel(d.mine))}</b>${say.map(x => `<p class="mute">${esc(x)}</p>`).join('')}<div class="row wrap">${opt('', `留這台的：${inside ? '已合成' : d.mine.deletedAt ? '已刪除' : `${n(mt)}，${esc(hm(lastEdit(d.mine, d.mineTakes)))}`}`)}${opt('1', `${inside ? '再合一次' : '換成收到的'}：${d.shot.deletedAt ? '已刪除' : `${n(bt)}，${esc(hm(lastEdit(d.shot, d.takes)))}`}`)}${both ? opt('m', '兩份都要，逐項比對再合') : ''}</div></div>`;
}
// 換回合成前那一份時，當初合進來的那幾張要跟著放回清單，紀錄才不會不見
const plan2 = (a, b) => planMerge(a, S.takes, b, S.takes, S.set.device);
const freed = (now, to) => S.shots.filter(s => s.mergedInto === now.id && !(to.mergedFrom || []).includes(s.id)).map(s => { const { mergedInto, ...r } = s; const t = Date.now(); return { ...r, freedFrom: now.id, freedAt: t, edited: s.updatedAt, deletedAt: null, updatedAt: t }; });
function vBackup() {
  const b = S.backup, r = S.restore, setup = !S.set.project, n = unBacked();
  const days = [...new Set([...mineShots(), ...docRows().filter(d => d.type === 'doc')].map(s => s.date))].sort().reverse(), pics = S.shots.reduce((a, s) => a + s.photos.length, 0);
  return top(`<button class="btn" data-act="go" data-v="home">‹ ${setup ? '返回' : '清單'}</button>`, '<b class="ttl">備份與還原</b><small id="st"></small>', '')
  + `<div class="home pg" data-scroll="bk">${setup ? '' : `<h2>匯出</h2><p>${n ? `有 <b>${n}</b> 份還沒備份（場記表、備註、攝影機設定、場景圖）。` : '目前的紀錄都匯出過了。'}${S.backed.at ? `上次匯出：${esc(new Date(S.backed.at).toLocaleString('zh-TW', { hour12: false }))}` : '還沒匯出過。'}</p>
${!b ? `<div class="row"><button class="btn pri" data-act="mkBackup" data-v="all">備份全部</button></div>${pics > 400 ? `<p class="warn">照片有 ${pics} 張，一次全部匯出可能會失敗。建議用下面的，一天一天匯出。</p>` : ''}${scan.waiting() ? `<p class="mute">還有 ${scan.waiting()} 頁手寫在等你核對，放進場記表之後才會進備份。</p>` : ''}${days.length ? `<p>只匯出其中一天，${S.demo ? '交給合併的人用這個' : 'AirDrop 交檔用這個'}：</p><div class="chips lg">${days.map(d => `<button class="chip" data-act="mkBackup" data-v="${d}">${d === M.localDate() ? '今天' : esc(d.slice(5).replace('-', '/'))}　${mineShots().filter(s => s.date === d).length} 顆${unBacked(d) ? '' : '　已匯出'}</button>`).join('')}</div>` : ''}`
    : b.busy ? `<p class="busy">整理照片 ${b.i} / ${b.n}</p>` : b.err ? `<div class="warn">${esc(b.err)}</div><div class="row"><button class="btn" data-act="bkReset">返回</button>${b.lost ? `<button class="btn pri" data-act="mkBackup" data-v="${esc(b.scope)}" data-lost="${b.lost}">照樣匯出，註明少了 ${b.lost} 張</button>` : ''}</div>`
      : `<div class="ready"><b>${esc(b.name)}</b><span>${b.shots} 顆鏡頭、${b.takes} 筆 Take、${b.photos} 張照片${b.docs ? `、${b.docs} 份備註` : ''}${b.cfgs ? `、${b.cfgs} 個專案的攝影機設定` : ''}${b.kit ? `、${b.kit}` : ''}${b.lostN ? `（另外 ${b.lostN} 張讀不到）` : ''}，${(b.file.size / 1048576).toFixed(1)} MB</span><div class="row"><button class="btn pri" data-act="share">${shareTxt()}</button><button class="btn ghost" data-act="bkReset">不要了</button></div>${b.done ? '<p class="alldone">已送出。建議用下面的「選備份檔」打開它檢查一次。</p>' : ''}</div>`}
<p class="mute">${S.demo ? '示範版的備份檔只是範例，不要放進正式版。' : '刪除圖示會連資料一起刪掉。收工前一定要匯出一份到別的地方。'}</p>`}
<h2>${r?.total > 1 ? `第 ${r.no} 份，共 ${r.total} 份` : '收別人的檔案、還原或檢查備份'}</h2>${!r ? '<p>可以一次選好幾份。每一份都先比對，按下「還原」前不會改任何東西。</p><label class="btn">選備份檔<input type="file" accept=".zip,application/zip" id="restoreFile" multiple></label>'
    : r.busy ? `<p class="busy">讀取照片 ${r.i} / ${r.n}</p>` : r.err ? `<div class="warn"><b>沒有還原，原本的資料沒有動。</b><br>${esc(r.err)}</div><button class="btn" data-act="rsReset">${r.rest?.length ? '下一份' : '返回'}</button>`
      : `<div class="ready"><b>${esc(r.doc.project || '')}</b><span>${esc(r.doc.recorder || '')}　${esc(new Date(r.doc.exportedAt).toLocaleString('zh-TW', { hour12: false }))} 匯出，${r.doc.shots.length} 顆鏡頭、${r.doc.takes.length} 筆 Take、${r.doc.photos.length} 張照片${r.nd ? `、${r.nd} 份備註` : ''}，${r.doc.lost?.length ? `<b>匯出時就少了 ${r.doc.lost.length} 張照片</b>` : '內容完整'}。</span>
${r.ask.map(p => `<div class="diffr"><b>這份的專案叫「${esc(p)}」</b>${r.into[p] ? '' : '<p class="mute">和這台的專案名稱不一樣。是同一個專案就併進來，兩個人的紀錄才會放在一起比對。</p>'}<div class="row wrap">${[...new Set([r.into[p], S.set.project, p].filter(Boolean))].map(q => `<button class="chip ${r.into[p] === q ? 'on' : ''}" data-act="into" data-p="${esc(p)}" data-v="${esc(q)}">${q === p ? '另外放一個專案' : `併進「${esc(q)}」`}</button>`).join('')}</div></div>`).join('')}
<ul class="cmp"><li><b>${r.cmp.fresh.length}</b> 顆這台沒有，會加進來</li>${r.cmp.gone.length ? `<li><b>${r.cmp.gone.length}</b> 顆對方已經刪除或合進別張，只放進回收區</li>` : ''}<li><b>${r.cmp.same.length}</b> 顆完全一樣，不用動</li><li><b>${r.cmp.differ.length}</b> 顆內容不同，由你決定</li>${r.nd ? `<li>備註文件：<b>${r.cmp.docs.fresh.filter(d => d.doc.type === 'doc').length}</b> 份會加進來，<b>${r.cmp.docs.differ.length}</b> 份內容不同，由你決定</li>` : ''}${r.cfg.add.length ? `<li>攝影機設定會補上：${esc(r.cfg.add.join('、'))}</li>` : ''}${kit.say(r.kit) ? `<li>平面圖共用的會加進來：${kit.say(r.kit)}</li>` : ''}${r.cfg.keep.length ? `<li>攝影機設定不同，保留這台的：${esc(r.cfg.keep.join('、'))}</li>` : ''}${r.fix ? `<li><b>${r.fix}</b> 張這台讀不到的照片，會補回來</li>` : ''}${Object.entries(r.cmp.renamed).map(([a, b]) => `<li>備份裡的「${esc(a)}」就是這台的「${esc(b)}」，會放在一起</li>`).join('')}</ul>
${r.cmp.differ.length + r.cmp.docs.differ.length > 1 ? '<div class="row"><button class="btn" data-act="pickNew">全部選比較新的</button></div>' : ''}${r.cmp.differ.map(d => differRow(d, r.pick[d.shot.id] || '')).join('')}${r.cmp.docs.differ.map(d => `<div class="diffr"><b>備註「${esc(d.mine.title || '備註')}」</b><div class="row"><button class="chip ${r.pick[d.doc.id] ? '' : 'on'}" data-act="pick" data-id="${d.doc.id}" data-v="">留這台的：${d.mine.deletedAt ? '已刪除' : `${(d.mine.text || '').length} 字，${esc(hm(d.mine.updatedAt))}`}</button><button class="chip ${r.pick[d.doc.id] ? 'on' : ''}" data-act="pick" data-id="${d.doc.id}" data-v="1">換成備份的：${d.doc.deletedAt ? '已刪除' : `${(d.doc.text || '').length} 字，${esc(hm(d.doc.updatedAt))}`}</button></div></div>`).join('')}
<div class="row"><button class="btn pri" data-act="doRestore" ${r.ask.some(p => !r.into[p]) ? 'disabled' : ''}>${r.ask.some(p => !r.into[p]) ? '先選要放哪個專案' : r.fix || r.cfg.add.length || r.kit.length || r.cmp.fresh.length + r.cmp.gone.length || r.cmp.docs.fresh.length || Object.values(r.pick).some(Boolean) ? '還原' : '知道了'}</button><button class="btn ghost" data-act="rsReset">${r.rest?.length ? '略過這份' : '取消'}</button></div></div>`}</div>`;
}
const lastEdit = (s, ts) => Math.max(s.updatedAt, ...ts.map(t => t.updatedAt));
const hm = ms => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${M.pad(d.getHours(), 2)}:${M.pad(d.getMinutes(), 2)} 改過`; };

const zoomRow = () => `<div class="chips lg"><button class="chip" data-act="zoomBy" data-v="-0.1" aria-label="縮小">−</button><button class="chip" data-act="zoomBy" data-v="0">${Math.round((S.set.zoom || 1) * 100)}%</button><button class="chip" data-act="zoomBy" data-v="0.1" aria-label="放大">＋</button></div><p class="mute">也可以在任何一頁用兩指開合。按中間的數字回到 100%。</p>`;
function vMore() {
  const bin = S.snaps.filter(inBin);
  const dd = S.docs.filter(d => d.deletedAt && d.type === 'doc');
  const del = S.shots.filter(s => s.deletedAt && !scan.back(s)), dt = S.takes.filter(t => t.deletedAt && !S.shots.find(s => s.id === t.shotId)?.deletedAt && !(t.copyOf && S.takes.some(x => x !== t && !x.deletedAt && ((x.id === t.copyOf && !shotOf(x.shotId)?.mergedInto) || (x.shotId === t.shotId && x.copyOf === t.copyOf))))), dp = S.shots.filter(s => !s.deletedAt).flatMap(s => s.photos.filter(p => p.deletedAt).map(p => ({ s, p }))), pli = ({ s, p }) => `<li><span class="tp">${thumb(p)}${esc(M.sceneLabel(s))} ${p.old ? '改之前的手寫' : '的照片'}</span><button class="btn" data-act="restorePhoto" data-s="${s.id}" data-id="${p.id}">救回</button></li>`, dold = dp.filter(x => x.p.old);
  return top(`<button class="btn" data-act="go" data-v="home">‹ <b>${esc(S.set.project)}</b></button>`, '<b class="ttl">設定</b><small id="st"></small>', '')
  + `<div class="home pg" data-scroll="more"><h2>專案</h2><div class="chips"><button class="chip" data-act="go" data-v="projects">換專案或開新專案</button><button class="chip" data-act="go" data-v="cams">攝影機設定</button><button class="chip" data-act="renProj">改「${esc(S.set.project)}」的名字</button></div>
<h2>頁面大小</h2>${zoomRow()}
<h2>亮度</h2><div class="chips"><button class="chip ${S.set.theme === 'dark' ? 'on' : ''}" data-act="theme" data-v="dark">暗（棚內、夜戲）</button><button class="chip ${S.set.theme === 'light' ? 'on' : ''}" data-act="theme" data-v="light">亮（大太陽下）</button></div>
<h2>離線</h2><p>${esc(S.offline)}</p>
<h2>回收區</h2>${del.length + dt.length + dp.length + dd.length + bin.length ? '' : '<p class="mute">沒有刪除的東西。刪掉的都會留在這裡，可以救回來。</p>'}
<ul class="trash">${del.map(s => `<li><span>${esc(M.sceneLabel(s))}，${S.takes.filter(t => t.shotId === s.id && !t.deletedAt).length} 筆 Take${s.mergedInto ? `，${esc(s.recorder || '未填')} 記的，已經合成一張` : ''}</span><button class="btn" data-act="restoreShot" data-id="${s.id}">${s.mergedInto ? '救回這張' : '救回'}</button></li>`).join('')}${dd.map(d => `<li><span>${esc(M.dirLabel(d))}　備註「${esc(d.title || '備註')}」</span><button class="btn" data-act="restoreDoc" data-id="${d.id}">救回</button></li>`).join('')}${dt.map(t => { const s = S.shots.find(x => x.id === t.shotId); return s ? `<li><span>${esc(M.sceneLabel(s))} ${esc(takeName(t))} ${esc(Object.entries(t.cams).map(([n, c]) => M.fileName(n, c)).join('、'))}</span><button class="btn" data-act="restoreTake" data-id="${t.id}">救回</button></li>` : ''; }).join('')}${dp.filter(x => !x.p.old).map(pli).join('')}${bin.map(x => (x.txt || x.cfg || x.inkb ? `<li><span>${x.inkb ? `${esc(M.sceneLabel(shotOf(x.inkb.shotId)))} ${esc(x.inkb.cam)} 機擦掉的手寫備註，${x.inkb.ink.strokes.length} 筆畫` : x.txt ? `${esc(M.sceneLabel(S.shots.find(s => s.id === x.txt.shotId)))} 被復原掉的字「${esc(x.txt.text.slice(0, 40))}」` : `${esc(x.cfg.project)} ${esc(x.cfg.cam.name)} 機的設定：${esc(PRESET.map(k => x.cfg.cam[k]).filter(filled).join('、'))}`}</span><button class="btn" data-act="unbin" data-id="${x.id}">救回</button></li>` : x.doc ? `<li><span>備註「${esc(x.doc.title || '備註')}」，${x.why === 'undo' ? '按復原之前' : '被備份換掉'}的版本</span><button class="btn" data-act="restoreSnap" data-id="${x.id}">換回來</button></li>` : `<li><span>${esc(M.sceneLabel(x.shot))}，${{ merge: '合成一張之前', cam: '移除一台機之前' }[x.why] || '被備份換掉'}的版本，${x.takes.filter(t => !t.deletedAt).length} 筆 Take</span><button class="btn" data-act="restoreSnap" data-id="${x.id}">換回來</button></li>`)).join('')}</ul>${dold.length ? `<details class="in" data-open="old" ${S.open.old ? 'open' : ''}><summary>舊版手寫（${dold.length}）</summary><ul class="trash">${dold.map(pli).join('')}</ul></details>` : ''}</div>`;
}

/* ---------- 照片網址 ---------- */
const urls = new Map();
async function thumbUrl(id) {
  if (urls.has(id)) return urls.get(id);
  const r = await DB.get('photos', id); if (!r) return '';
  if (!r.thumb) { r.thumb = await makeThumb(r); save({ photos: [r] }); }
  const u = URL.createObjectURL(new Blob([r.thumb], { type: 'image/jpeg' })); urls.set(id, u); return u;
}
function fillImgs() { document.querySelectorAll('img[data-ph]:not([src])').forEach(async i => { try { const u = await thumbUrl(i.dataset.ph); if (u) i.src = u; } catch { i.alt = '照片讀不到'; } }); }

/* ---------- 彈出面板 ---------- */
const keypad = extra => `<div class="keys">${['7', '8', '9', '4', '5', '6', '1', '2', '3'].map(k => `<button data-act="key" data-v="${k}">${k}</button>`).join('')}${extra === 'next' ? '<button data-act="nextSlot" class="nx">下一格</button>' : `<button data-act="key" data-v="${extra ? '.' : ''}" ${extra ? '' : 'disabled'} aria-label="小數點">${extra ? '.' : ''}</button>`}<button data-act="key" data-v="0">0</button><button data-act="key" data-v="⌫" aria-label="刪一格">⌫</button>${extra === 'sign' ? '<button class="wide" data-act="key" data-v="±">＋／－</button>' : ''}</div>`;
const letters = `<div class="keys let">${['a', 'b', 'c', 'd', 'e', '&', '-', '⌫'].map(k => `<button data-act="key" data-v="${k}">${k}</button>`).join('')}</div>`;
function renderSheet() {
  const h = S.sheet, el = $('#sheet');
  if (!h) { el.innerHTML = ''; return; }
  const old = el.querySelector('.panel')?.scrollTop || 0;
  el.innerHTML = `<div class="back" data-act="close"></div><div class="panel p-${h.type}" role="dialog" aria-modal="true">${sheets[h.type](h)}</div>`;
  const p = el.querySelector('.panel'); p.scrollTop = old; fillImgs(); scan.fill();
}
const head = (t, sub = '', x = '取消') => `<div class="ph0"><h2>${t}</h2>${sub ? `<small>${sub}</small>` : ''}<button class="btn ghost" data-act="cancel">${x}</button></div>`;
// 在「完成」「放進去」連點兩下時，面板已經換成「從下一條／一起改」，第二下會剛好按到、改掉記過的 Take。所以同一個位置的第二下不算
let taps = []; const twice = () => taps.length > 1 && taps[1].t - taps[0].t < 700 && Math.hypot(taps[1].x - taps[0].x, taps[1].y - taps[0].y) < 40;
document.addEventListener('click', e => { taps = [taps[taps.length - 1], { t: e.timeStamp, x: e.clientX, y: e.clientY }].filter(Boolean); }, true);
const camList = l => shot().cams.map(c => c.name).filter(n => l.includes(n)).join('、');
const recent = f => (S.set.recents[f.id] || []).filter(v => !(f.opts || []).includes(v));

const dirHint = h => (M.folders(mineShots(), docRows()).some(d => d.key === M.dirKey(h) && h.edit !== d.key) ? `已經有「${esc(M.dirLabel(h))}」，${h.edit ? '裡面的東西會放在一起' : '會直接打開它'}。` : '');
const sheets = {
  field(h) {
    const f = h.f, who = h.t.l === 'cam' ? `${camList([h.t.cam, ...(h.sync || [])])} 機` : h.t.l === 'take' ? `${h.t.cam} 機，只改這一條` : h.t.l === 'info' && shot().cams.length > 1 ? `只改 ${h.t.cam} 機` : '';
    const chain = S.chain ? `<button class="btn ghost" data-act="skip">跳過</button>` : '';
    const hd = `<div class="ph0"><h2>${esc(f.label)}</h2><small>${esc(who)}${S.chain ? `　還有 ${S.chain.left} 項` : ''}</small>${chain}<button class="btn ghost" data-act="cancel">${S.chain ? '先停' : '取消'}</button></div>${f.hint ? `<p class="mute">${esc(f.hint)}</p>` : ''}${h.t.l === 'cam' && f.sync && h.mates.length ? `<button class="syncb ${h.sync.length ? 'on' : ''}" data-act="sync" aria-pressed="${!!h.sync.length}"><b>${h.sync.length ? '☑' : '☐'} 同步</b><span>${h.sync.length ? `${esc(h.sync.join('、'))} 機一起改` : `只改 ${esc(h.t.cam)} 機`}</span></button>` : ''}`;
    if (f.type === 'date') return `${hd}<input type="date" id="dateIn" value="${esc(h.a)}"><div class="row end"><button class="btn pri" data-act="ok">完成</button></div>`;
    if (f.type === 'text') {
      const cur = [].concat(h.sel || []), opts = [...new Set([...(f.opts || []), ...(S.set.recents[f.id] || []), ...cur])];
      return `${hd}<div class="chips lg">${opts.map(o => `<button class="chip ${cur.includes(o) ? 'on' : ''}" data-act="opt" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div><div class="row"><input id="other" autocomplete="off" placeholder="${f.id === 'fxType' ? '其他類型。要做什麼請寫在頁面上' : '其他（可以用筆寫）'}" value="${esc(h.other || '')}"><button class="btn ${f.multi || h.other ? 'pri' : ''}" data-act="ok">完成</button>${cur.length ? '<button class="btn ghost" data-act="clear">清空</button>' : ''}</div>`;
    }
    const range = f.move || f.zoom, sho = f.type === 'shotno', one = (v, i) => `<button class="val ${h.i === i ? 'on' : ''}" data-act="slot" data-v="${i}">${h.range ? `<small>${i ? '終點' : '起點'}</small>` : ''}<b>${esc(filled(v) ? v : '　')}</b><span>${esc(f.unit || '')}</span></button>`;
    return `${hd}${range ? `<div class="seg"><button class="${h.range ? '' : 'on'}" data-act="range" data-v="">固定</button><button class="${h.range ? 'on' : ''}" data-act="range" data-v="1">${f.zoom ? '有變焦' : '有移動'}（起點 → 終點）</button></div>` : ''}
<div class="two"><div><div class="vals">${one(h.a, 0)}${h.range ? one(h.b, 1) : ''}</div>${keypad(sho ? '' : f.signed ? 'sign' : 'dec')}${sho ? letters : ''}</div>
<div>${recent(f).length ? `<h4>最近用過</h4><div class="chips lg">${recent(f).slice(0, 6).map(o => `<button class="chip" data-act="num" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div><h4>常用</h4>` : ''}<div class="chips lg">${(f.opts || []).map(o => `<button class="chip ${o === (h.i ? h.b : h.a) ? 'on' : ''}" data-act="num" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>${f.unk ? `<div class="chips lg"><button class="chip" data-act="unk">沒量到</button>${f.later && h.t.l === 'cam' && laterLeft(shot().cams.find(x => x.name === h.t.cam)).length > 1 ? '<button class="chip" data-act="unkAll">機高、到主體、角度都沒量</button>' : ''}</div>` : ''}</div></div>
<div class="row end">${filled(h.a) ? '<button class="btn ghost" data-act="clear">清空</button>' : ''}<button class="btn pri" data-act="ok">完成</button></div>`;
  },
  scope(h) {
    const cams = [h.t.cam, ...h.sync], ts = live(S.shotId).filter(t => cams.some(n => t.cams[n])), hit = new Set(cams.flatMap(n => M.wrongTakes(shot(), S.takes, n, h.f.id).map(t => t.id))), wrong = ts.filter(t => hit.has(t.id));
    const cur = [...new Set(cams.map(n => M.showVal(h.f, getVal({ ...h.t, cam: n }))).filter(Boolean))].join('、'), v = M.showVal(h.f, h.value) || '空白';
    const per = cams.map(n => [n, M.wrongTakes(shot(), S.takes, n, h.f.id).map(takeName).join('、')]), which = new Set(per.map(x => x[1])).size === 1 ? wrong.map(takeName).join('、') : per.filter(x => x[1]).map(([n, l]) => `${n} 機的 ${l}`).join('，');
    return `${head(`${esc(h.f.short || h.f.label)} 改成 ${esc(v)}`, `${esc(camList(cams))} 機已經記了 ${ts.length} 條`)}
<button class="choice" data-act="scope" data-v="next"><b>從下一條開始改</b><span>現場真的換了設定。之前記的不動。</span></button>
<button class="choice" data-act="scope" data-v="all"><b>${esc(cur)} 是填錯的，一起改</b><span>${wrong.length ? `${esc(which)} 也改成 ${esc(v)}。${wrong.length < ts.length || which !== wrong.map(takeName).join('、') ? '其他的原本就不是這個值，不動。' : ''}` : '之前記的都不是這個值，只改接下來的。'}</span></button>`;
  },
  file(h) {
    const c = shot().cams.find(x => x.name === h.cam), t = h.take && S.takes.find(x => x.id === h.take);
    const slot = (k, v, l) => `<button class="val ${h.i === k ? 'on' : ''}" data-act="slot" data-v="${k}"><small>${l}</small><b>${esc(filled(v) ? v : '　')}</b></button>`;
    const nm = M.fileName(h.cam, { card: h.card, clip: h.clip });
    if (h.ask) return `${head(`${esc(takeName(t))} 改成 ${esc(nm)}`)}<button class="choice" data-act="fileDo" data-v="shift"><b>後面 ${h.ask} 條一起改</b><span>例如漏記了一個檔，後面全部差一號。${h.askShots > 1 ? `包含其他 ${h.askShots - 1} 顆鏡頭。` : ''}</span></button><button class="choice" data-act="fileDo" data-v="one"><b>只改這一條</b><span>後面的檔號不動。</span></button>`;
    return `${head(`${esc(h.cam)} 機${t ? esc(takeName(t)) : '下一條'}的檔號`, h.pend ? '確認檔號就會記下這一條' : '')}<div class="two"><div><div class="vals">${slot('card', h.card, `卡號 ${esc(h.cam)}`)}${slot('clip', h.clip, '檔號 C')}</div>${keypad('next')}</div>
<div><p class="fn">${esc(nm)}</p><div class="chips lg"><button class="chip" data-act="clip" data-v="-1">檔號 −1</button><button class="chip" data-act="clip" data-v="1">檔號 ＋1</button><button class="chip" data-act="card">換下一張卡，從 C001 開始</button>${t ? '' : `${c.on && !c.once ? '<button class="chip" data-act="camOn" data-v="once">只有這一條沒錄</button><button class="chip" data-act="camOn" data-v="off">從這條起都不用這台</button>' : '<button class="chip on" data-act="camOn" data-v="on">這台有錄</button>'}`}</div><p class="mute">卡號是攝影機檔名的前半，檔號是後半。例：A049_C009 是 A 機第 49 張卡的第 9 個檔。</p></div></div>
<div class="row end">${h.pend ? '<button class="btn ghost" data-act="logNoFile">先記，檔號等等補</button>' : ''}${t?.cams[h.cam] && Object.keys(t.cams).length > 1 ? `<button class="btn ghost" data-act="dropCam">${esc(h.cam)} 機這條其實沒錄</button>` : ''}<button class="btn pri" data-act="fileOk">${h.pend ? '對，記下來' : '完成'}</button></div>`;
  },
  drop(h) {
    const t = S.takes.find(x => x.id === h.take), o = t.cams[h.cam], n = M.laterSameCard(projTakes(), t, h.cam).length;
    return `${head(`${esc(takeName(t))} 拿掉 ${esc(h.cam)} 機`, `原本記 ${esc(M.fileName(h.cam, o))}`)}<button class="choice" data-act="dropDo" data-v="1"><b>後面的往前補一號</b><span>攝影機沒有產生這個檔。${n ? `後面 ${n} 條和` : ''}下一條都減一號。</span></button><button class="choice" data-act="dropDo" data-v=""><b>後面的檔號不動</b><span>後面的檔號本來就對。</span></button>`;
  },
  shot(h) {
    const slot = (k, l) => `<button class="val ${h.i === k ? 'on' : ''}" data-act="slot" data-v="${k}"><small>${l}</small><b>${esc(h[k] || '　')}</b></button>`;
    const same = mineShots().find(s => s.id !== h.edit && s.scene === h.scene && s.shotNo === h.shotNo && M.normEp(s.ep) === M.normEp(h.ep) && filled(h.shotNo));
    return `${head(h.edit ? '改場次和鏡號' : '新鏡頭', h.edit ? '' : `放在 ${esc(M.dirLabel(h.dirs[h.d]))}`)}<div class="two"><div><div class="vals">${slot('ep', '集（可空）')}${slot('scene', '場')}${slot('shotNo', '鏡')}</div>${keypad('next')}${letters}</div><div>
${!h.edit && h.dirs.length > 1 ? `<h4>現在的日期和這個資料夾不同，要放哪一天？</h4><div class="chips lg">${h.dirs.map((d, i) => `<button class="chip ${i === h.d ? 'on' : ''}" data-act="pickDir" data-v="${i}">${i ? '今天　' : ''}${esc(M.dirLabel(d))}</button>`).join('')}</div><p></p>` : ''}
${!h.edit && h.prev ? `<button class="choice ${h.samePos ? 'on' : ''}" data-act="samePos" aria-pressed="${h.samePos}"><b>${h.samePos ? '☑' : '☐'} 機位和鏡頭都沒動</b><span>焦段、光圈、機高、距離、角度也一起沿用。</span></button><p class="mute">ISO、開角度、色溫、格率、解析度一定會沿用上一顆。</p>` : ''}
${same ? `<div class="warn">${esc(M.sceneLabel(same))} 已經有了，${live(same.id).length} 筆 Take。<button class="btn" data-act="open" data-id="${same.id}">打開它繼續記</button></div>` : ''}
${h.edit ? `<button class="btn ghost" data-act="delShot">刪除這顆鏡頭</button>` : ''}</div></div><div class="row end"><button class="btn pri" data-act="shotOk" ${filled(h.scene) && filled(h.shotNo) ? '' : 'disabled'}>${h.edit ? '完成' : same ? '照樣新開一張' : '建立'}</button></div>`;
  },
  dir(h) {
    const n = h.edit ? mineShots().filter(s => M.dirKey(s) === h.edit).length : 0, free = h.edit && !n && !docRows().some(d => d.type === 'doc' && M.dirKey(d) === h.edit);
    const used = [...new Set([...mineShots(), ...docRows()].sort((a, b) => b.createdAt - a.createdAt).map(x => M.normStory(x.story)).filter(Boolean))].slice(0, 10);
    return `${head(h.edit ? '改劇中內容／日期' : '新劇中內容／日期')}<div class="two"><div><h4>劇中內容（自己填，可以用筆寫）</h4><input id="dirStory" autocomplete="off" enterkeyhint="done" value="${esc(h.story)}">${used.length ? `<h4>用過的</h4><div class="chips">${used.map(v => `<button class="chip ${v === M.normStory(h.story) ? 'on' : ''}" data-act="dirPick" data-v="${esc(v)}">${esc(v)}</button>`).join('')}</div>` : ''}</div><div><h4>日期</h4><input type="date" id="dirDate" value="${esc(h.date)}">
<p class="mute" id="dirHint">${dirHint(h)}</p>${n ? `<p class="mute">裡面 ${n} 張場記表的劇中內容和日期會一起改。</p>` : ''}${free ? '<button class="btn ghost" data-act="delDir">刪除這個空的資料夾</button>' : ''}</div></div><div class="row end"><button class="btn pri" data-act="dirOk">${h.edit ? '完成' : '打開'}</button></div>`;
  },
  sort() { const day = S.view === 'day', m = day ? SORT_SHOT : SORT_DIR, cur = day ? S.set.sortShot : S.set.sortDir; return `${head('排列')}${Object.entries(m).map(([k, l]) => `<button class="choice ${k === cur ? 'on' : ''}" data-act="sortDo" data-v="${k}"><b>${l}</b></button>`).join('')}`; },
  zoom() { return `${head('頁面大小', '', '關閉')}${zoomRow()}`; },
  preset(h) {
    const f = camField[h.f], cur = cfgOf().cams.find(c => c.name === h.cam)[h.f], opts = [...new Set([...f.opts, ...(S.set.recents[f.id] || []), ...(cur ? [cur] : [])])];
    return `${head(`${esc(h.cam)} 機的${esc(f.short || f.label)}`)}<div class="chips lg">${opts.map(o => `<button class="chip ${cur === o ? 'on' : ''}" data-act="presetDo" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div><div class="row"><input id="other" autocomplete="off" placeholder="其他（可以用筆寫）"><button class="btn pri" data-act="presetDo">完成</button></div>`;
  },
  addPreset() { return `${head('加一台攝影機')}<div class="chips lg">${CAM_NAMES.filter(n => !cfgOf()?.cams.some(c => c.name === n)).map(n => `<button class="chip" data-act="addPresetDo" data-v="${n}">${n} 機</button>`).join('')}</div>`; },
  take(h) {
    const s = shot(), t = S.takes.find(x => x.id === h.id), cs = Object.entries(t.cams);
    const add = t.kind === 'hdri' ? [] : s.cams.filter(c => !t.cams[c.name]);
    return `${head(esc(takeName(t)), `${esc(t.by || '')}　${esc(new Date(t.at).setHours(0, 0, 0, 0) > t.at - 1000 ? '手寫匯入' : new Date(t.at).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' }))}`, '關閉')}
${t.kind === 'hdri' ? `<label>HDRI 檔號（可不填）<input id="hdriFile" autocomplete="off" value="${esc(t.hdriFile)}"></label>` : ''}
${cs.map(([n, c]) => `<div class="tc"><div class="row"><b>${esc(n)} 機</b><button class="btn" data-act="takeFile" data-cam="${esc(n)}">${esc(filled(c.clip) ? M.fileName(n, c) : '填檔號')}</button>${t.kind === 'take' ? `<div class="seg res">${RESULTS.map(r => `<button class="${c.result === r ? `on ${resCls(r)}` : ''}" data-act="res" data-cam="${esc(n)}" data-v="${r}">${r}</button>`).join('')}</div>` : ''}</div>
<div class="row wrap">${Object.keys(c.diff).map(k => `<button class="chip on" data-act="field" data-l="take" data-cam="${esc(n)}" data-f="${k}">${esc(M.diffText({ [k]: c.diff[k] }))}</button>`).join('')}<button class="chip" data-act="pickDiff" data-cam="${esc(n)}">${h.pd === n ? '選要改的設定：' : '這條的設定不一樣'}</button>${h.pd === n ? CAM_FIELDS.filter(f => f.id !== 'board').map(f => `<button class="chip" data-act="field" data-l="take" data-cam="${esc(n)}" data-f="${f.id}">${esc(f.short || f.label)}</button>`).join('') : ''}</div></div>`).join('')}
${t.kind === 'take' || add.length ? `<div class="chips">${t.kind === 'take' ? '<button class="chip" data-act="takeNo">改 Take 號碼</button>' : ''}${add.map(c => `<button class="chip" data-act="addTakeCam" data-cam="${esc(c.name)}">補上 ${esc(c.name)} 機</button>`).join('')}</div>` : ''}
<h4>筆記</h4><div class="chips lg">${QUICK.take.map(q => `<button class="chip ${t.tags.includes(q) ? 'on' : ''}" data-act="tag" data-v="${esc(q)}">${esc(q)}</button>`).join('')}</div><textarea id="takeNote" rows="2" placeholder="其他（可以用筆寫）" aria-label="Take 筆記">${esc(t.note)}</textarea>
<div class="photos">${photoOf(s).filter(p => p.takeId === t.id).map(p => `<button class="ph" data-act="photo" data-id="${p.id}">${thumb(p)}</button>`).join('')}<label class="ph add"><b>＋</b><small>這條的照片</small><input type="file" accept="image/*" multiple data-photo="frame" data-take="${t.id}"></label></div>
<div class="row end"><button class="btn ghost" data-act="delTake">刪除這一條</button><button class="btn pri" data-act="cancel">完成</button></div>`;
  },
  who(h) {
    return `${head('現在是誰在記？')}<div class="chips lg">${S.set.recorders.map(r => `<button class="chip ${r === S.set.recorder ? 'on' : ''}" data-act="setWho" data-v="${esc(r)}">${esc(r)}</button>`).join('')}</div><div class="row"><input id="other" autocomplete="off" placeholder="新的名字"><button class="btn" data-act="setWho">加入</button></div>`;
  },
  proj() { return `${head('新專案')}<div class="row"><input id="other" autocomplete="off" placeholder="專案名稱"><button class="btn pri" data-act="addProj">建立</button></div>`; },
  no(h) { return `${head(h.take ? '改 Take 號碼' : '下一條是 Take 幾？', '和場記板一致')}<div class="two"><div><div class="vals"><button class="val on"><b>${esc(h.a || '　')}</b></button></div>${keypad('')}</div><div></div></div><div class="row end"><button class="btn pri" data-act="noOk">完成</button></div>`; },
  renProj(h) { return `${head('改專案名稱')}<div class="row"><input id="other" autocomplete="off" value="${esc(h.v || S.set.project)}"><button class="btn pri" data-act="renProjOk">${h.join ? '併在一起' : '完成'}</button></div>${h.join ? `<p class="warn">已經有「${esc(h.join)}」。要把「${esc(S.set.project)}」的 ${mineShots().length} 張場記表全部併進去嗎？併了不能分開，建議先備份。兩邊攝影機設定不同的，保留「${esc(h.join)}」的。</p>` : ''}`; },
  mon(h) {
    const c = shot().cams.find(x => x.name === h.cam), eff = M.effective(c), q = roll()[h.cam], next = q && filled(q.clip) ? M.fileName(h.cam, q) : '';
    const hd = head('照片裡的數值', h.st === 'done' && h.rows.length ? `放進 ${esc(h.cam)} 機` : '', h.st === 'done' ? '不要了' : '取消');
    if (h.st === 'need') return `${hd}<p>第一次用要先下載辨識檔，約 ${scan.size} MB，只要下載一次。照片不會離開這台裝置。</p>${h.err ? `<p class="warn">${esc(h.err)}</p>` : ''}<div class="row end"><button class="btn pri" data-act="monGet">下載</button></div>`;
    if (h.st === 'busy') return `${hd}<p class="busy" id="scanprog">${h.dl ? '下載中…' : '讀照片中，大約十秒內'}</p>`;
    if (h.st === 'err') return `${hd}<p class="warn">${esc(h.err)}</p>`;
    if (!h.rows.length) return `${hd}<p>這張照片沒有讀到攝影機的數值。</p><p class="mute">要拍到監看螢幕上的字，例如 24FPS、800EI、5600K。照片太斜、反光、太遠會讀不到。這張照片不受影響，數值請用點的填。</p>`;
    if (h.ask) return `${head('這幾項和已經記的不一樣', `${esc(h.cam)} 機已經記了 ${live(S.shotId).filter(t => t.cams[h.cam]).length} 條`)}<p>${h.ask.map(f => `${esc(camField[f].short || camField[f].label)}：${esc(M.showVal(camField[f], eff[f]))} → ${esc(h.rows.find(r => r.f === f).v)}`).join('<br>')}</p><button class="choice" data-act="monPut" data-v="next"><b>從下一條開始改</b><span>現場真的換了設定。之前記的不動。</span></button><button class="choice" data-act="monPut" data-v="all"><b>之前填錯了，一起改</b><span>已經記的也跟著改。</span></button>`;
    const row = (r, i) => { const file = r.f === 'file', f = camField[r.f], v = file ? M.fileName(r.v.cam, r.v) : M.showVal(f, r.v), no = monNo(h, r), mates = monSync(h, r), was = no ? esc(no) : file ? (next ? (next === v ? '和下一條檔號一樣' : `下一條現在是 ${esc(next)}`) : '會放到下一條檔號') : filled(eff[r.f]) ? (M.same(eff[r.f], r.v) ? '和現在一樣' : `現在是 ${esc(M.showVal(f, eff[r.f]))}`) : '', also = mates.length && r.on && !M.same(eff[r.f], r.v) ? `${esc(camList(mates))} 機也一起改` : ''; return `<li class="mr"><button class="mon1 ${r.on ? 'on' : ''}" data-act="monOn" data-v="${i}" aria-pressed="${r.on}" ${no ? 'disabled' : ''}><i>${r.on ? '☑' : no ? '–' : '☐'}</i><img src="${r.pic}" alt=""><span><small>${file ? '檔號' : esc(f.short || f.label)}</small><b>${esc(v)}</b>${r.sure ? '' : '<em>看不太清楚，請對照左邊的圖</em>'}${was ? `<small>${was}</small>` : ''}${also ? `<small>${also}</small>` : ''}</span></button>${r.alt.length ? `<div class="chips">${r.alt.map((a, k) => `<button class="chip ${M.same(a, r.v) ? 'on' : ''}" data-act="monAlt" data-v="${i}" data-k="${k}">${esc(file ? M.fileName(a.cam, a) : M.showVal(f, a))}</button>`).join('')}</div>` : ''}</li>`; };
    const n = h.rows.filter(r => r.on).length;
    return `${hd}${shot().cams.length > 1 ? `<div class="seg" role="group" aria-label="放進哪台機">${shot().cams.map(x => `<button class="${x.name === h.cam ? 'on' : ''}" data-act="monCam" data-v="${esc(x.name)}">${esc(x.name)} 機</button>`).join('')}</div>` : ''}${monOther(h).length ? `<p class="warn">照片裡有 ${esc(monOther(h).join('、'))} 機的檔號，不確定是不是 ${esc(h.cam)} 機的設定，所以都沒有先打勾。</p>` : ''}<p class="mute">打勾的才會放進去。請和左邊的圖對一下。</p><ul class="mrs">${h.rows.map(row).join('')}</ul><div class="row end"><button class="btn pri" data-act="monPut" ${n ? '' : 'disabled'}>${n ? `放進去（${n} 項）` : '沒有勾選'}</button></div>`;
  },
  pics(h) { return `${head('這張圖要放在哪裡？', `${h.files.length} 張`)}<div class="chips lg">${PHOTO_KINDS.flatMap(k => (k.id === 'frame' && shot().cams.length > 1 ? [...shot().cams.map(c => ['frame', `${c.name} 機畫面`, c.name]), ['frame', '畫面（共用）']] : [[k.id, k.label]])).map(([k, l, c]) => `<button class="chip" data-act="picsOk" data-v="${k}" ${c ? `data-cam="${esc(c)}"` : ''}>${esc(l)}</button>`).join('')}</div>`; },
  miss() { return `${head('還缺這些', '', '關閉')}<ul class="miss">${M.missing(shot(), S.takes).map(m => `<li>${esc(m.label)}</li>`).join('')}</ul>`; },
  addCam() {
    const m = Object.fromEntries((cfgOf()?.cams || []).map(c => [c.name, c])), l = CAM_NAMES.filter(n => !shot().cams.some(c => c.name === n)).sort((a, b) => !!m[b] - !!m[a]);
    return `${head('加一台攝影機')}<div class="chips lg">${l.map(n => `<button class="chip" data-act="addCamDo" data-v="${n}">${n} 機${m[n]?.model ? `　${esc(m[n].model)}` : ''}</button>`).join('')}</div><p class="mute">ISO、開角度、色溫、FPS、解析度先跟 ${esc(S.cam)} 機一樣；專案有設定這台的機型和解析度，就用專案的。</p>`;
  },
};

/* ---------- 欄位 ---------- */
const getVal = t => (t.l === 'shot' ? shot()[t.f] : t.l === 'info' ? camOf(shot(), t.cam).info[t.f] : t.l === 'cam' ? M.effective(shot().cams.find(c => c.name === t.cam))[t.f] : M.effective(shot().cams.find(c => c.name === t.cam) || { base: {} }, S.takes.find(x => x.id === t.take).cams[t.cam].diff)[t.f]);
function openField(t, back = null) {
  const f = t.l === 'shot' || t.l === 'info' ? shotField[t.f] : camField[t.f], v = getVal(t);
  const s = shot(), mates = t.l === 'cam' && f.sync ? s.cams.filter(c => c.name !== t.cam).map(c => c.name) : [];
  const h = { type: 'field', t, f, back, mates, sync: mates.length ? M.syncMates(s, t.cam, t.f) : [], i: 0, range: false, a: '', b: '', fresh: true };
  if (f.type === 'text') h.sel = v;
  else if (v && typeof v === 'object') Object.assign(h, { a: v.from, b: v.to ?? '', range: true });
  else h.a = v === UNKNOWN ? '' : v ?? '';
  S.sheet = h; renderSheet();
}
function setField(t, f, v, label, sync = []) {
  const remember = x => { if (!filled(x) || x === UNKNOWN || f.type === 'date' || f.type === 'shotno') return; const l = S.set.recents[f.id] || []; S.set.recents[f.id] = [x, ...l.filter(y => y !== x)].slice(0, 12); };
  if (v && typeof v === 'object' && !Array.isArray(v)) { remember(v.from); remember(v.to); } else [].concat(v || []).forEach(remember);
  saveSet();
  const text = `${f.short || f.label} ${M.showVal(f, v) || '清空'}`;
  if (t.l === 'shot') commit(text, S.shotId, () => { shot()[t.f] = v ?? ''; }, { quiet: !!S.chain });
  else if (t.l === 'info') commit(text, S.shotId, () => { const i = camOf(shot(), t.cam).info; if (filled(v)) i[t.f] = v; else delete i[t.f]; }, { quiet: !!S.chain });
  else if (t.l === 'take') commit(text, S.shotId, () => M.setTakeField(shot(), S.takes.find(x => x.id === t.take), t.cam, t.f, v ?? ''));
  else commit(`${sync.length ? `${camList([t.cam, ...sync])} 機 ` : ''}${text}`, S.shotId, () => M.setCamFields(shot(), [t.cam, ...sync], t.f, v ?? '', label || 'all', S.takes), { quiet: !!S.chain });
}
function finishField(v) {
  const h = S.sheet;
  // 沒有改就關掉，什麼都不寫
  const cams = [h.t.cam, ...(h.sync || [])];
  if (M.same(v, getVal(h.t)) && !(h.touched && cams.some(n => !M.same(v, getVal({ ...h.t, cam: n }))))) { S.sheet = h.back; if (S.chain) S.chain.skip.add(`${h.t.cam || ''}/${h.t.f}`); return S.chain ? nextChain() : render(); }
  if (h.t.l === 'cam' && cams.some(n => M.needScope(shot(), S.takes, n, h.t.f, v))) { S.sheet = { type: 'scope', t: h.t, f: h.f, value: v, sync: h.sync || [] }; return renderSheet(); }
  S.sheet = h.back; setField(h.t, h.f, v, undefined, h.sync || []); after();
}
function after() { if (S.chain && !S.sheet) nextChain(); else renderSheet(); }
function nextChain() {
  const ord = m => shot().cams.findIndex(c => c.name === m.cam), list = M.missing(shot(), S.takes).filter(m => ['cam', 'info', 'shot'].includes(m.where) && !S.chain.skip.has(`${m.cam || ''}/${m.id}`)).sort((a, b) => (a.where === 'shot') - (b.where === 'shot') || ord(a) - ord(b) || !!camField[a.id]?.later - !!camField[b.id]?.later); // 一台機填完再換下一台
  if (!list.length) { S.chain = null; S.sheet = null; render(); const n = M.missing(shot(), S.takes).length; return toast(n ? `還有 ${n} 項沒填，之後再補` : '都齊了'); }
  S.chain.left = list.length;
  const m = list[0]; if (m.cam) S.cam = m.cam;
  openField(m.cam ? { l: m.where, cam: m.cam, f: m.id } : { l: 'shot', f: m.id });
}
const num = v => { let x = String(v ?? '').replace(/\.$/, ''); if (x === '-' || x === '') return ''; return /^-?\d*\.?\d+$/.test(x) ? String(Number(x)) : x; };
function fieldValue() {
  const h = S.sheet, f = h.f;
  if (f.type === 'date') return $('#dateIn').value || h.a;
  if (f.type === 'text') { const o = ($('#other')?.value || '').trim(); if (f.multi) { const l = [...new Set([...[].concat(h.sel || []), ...(o ? [o] : [])])]; return l.length ? l : ''; } return o || h.sel || ''; }
  if (f.type === 'shotno') return h.a;
  if (h.range) return filled(num(h.a)) || filled(num(h.b)) ? { from: num(h.a), to: num(h.b) } : '';
  return num(h.a);
}
function press(k) {
  const h = S.sheet, slot = h.type === 'field' ? (h.i ? 'b' : 'a') : h.type === 'no' ? 'a' : h.i;
  let v = String(h[slot] ?? '');
  if (k === '⌫') v = h.fresh ? '' : v.slice(0, -1);
  else if (k === '±') v = v.startsWith('-') ? v.slice(1) : `-${v}`;
  else { if (h.fresh) v = ''; if (k === '.' && v.includes('.')) return; v += k; if (['file', 'no', 'scanf'].includes(h.type)) v = String(Number(v)).slice(0, 4); if (v.length > 8) return; }
  h[slot] = v; h.fresh = false;
  renderSheet();
}

/* ---------- 記 Take ---------- */
const warnDup = () => { const d = dups(); if (d.length) toast(`已救回，但檔號重複：${d[0].file}，請到清單檢查`); };
// Take 由上往下是 1、2、3，所以記完或打開時捲到最下面，看得到最新一條
const toLast = () => { const R = document.querySelector('[data-scroll="R"]'); if (R) R.scrollTop = R.scrollHeight; };
let lastLog = 0, lastKey = '';
// 新專案先填攝影機設定，再開始記
function startProj() { if (!cfgOf()) { S.projs.v[S.set.project] = { cams: [{ name: 'A' }] }; save({ kv: [S.projs] }); } S.dir = null; go(mineShots().length || cfgOf().cams.some(c => PRESET.some(k => filled(c[k]))) ? 'home' : 'cams'); }
const editPreset = (label, fn) => commit(label, [], () => { const c = S.projs.v[S.set.project] ||= { cams: [] }; fn(c); c.updatedAt = Date.now(); });
function log(kind, result, blank) {
  const s = shot(), r = roll();
  if (!blank && lastKey === kind + result && Date.now() - lastLog < 700) return; // 同一顆按鈕連點只算一次
  if (kind !== 'hdri') {
    if (!s.cams.some(c => c.on && !c.once)) return toast('每台機都設成沒錄，先點檔號改回來。');
    if (!blank) {
      const c = s.cams.find(x => x.on && !x.once && M.rollNeedsCheck(r[x.name]) && r[x.name]?.skip !== s.id);
      if (c) return openFile(c.name, null, { kind, result });
    }
  }
  lastLog = Date.now(); lastKey = kind + result;
  const nm = kind === 'take' ? `Take ${M.upcomingNo(s, live(s.id))} ${result}` : TAKE_KINDS[kind];
  commit(`已記 ${nm}`, s.id, () => {
    // 「等等補」就真的留白，不拿昨天的號碼來猜
    if (blank) for (const c of s.cams) if (M.rollNeedsCheck(r[c.name])) r[c.name] = { card: null, clip: null, skip: s.id };
    S.takes.push(M.logTake(s, S.takes, r, { kind, result, by: S.set.recorder, device: S.set.device })); });
  toLast();
}
function openFile(cam, take = null, pend = null, back = null) {
  const src = take ? S.takes.find(t => t.id === take).cams[cam] : roll()[cam] || {};
  S.sheet = { type: 'file', cam, take, pend, back, card: src.card ?? '', clip: src.clip ?? '', i: filled(src.card) ? 'clip' : 'card', fresh: true };
  renderSheet();
}
function fileOk(mode) {
  const h = S.sheet, n = v => (filled(v) ? Number(v) : null), card = n(h.card), clip = n(h.clip);
  if (h.take) {
    const t = S.takes.find(x => x.id === h.take), old = t.cams[h.cam], all = projTakes(), later = M.laterSameCard(all, t, h.cam);
    if (old.clip === clip && old.card === card) { S.sheet = h.back; return renderSheet(); }
    if (!mode && later.length && filled(clip)) { h.ask = later.length; h.askShots = new Set([t.shotId, ...later.map(x => x.shotId)]).size; return renderSheet(); }
    let more = 0; S.sheet = h.back;
    commit(`${takeName(t)} 檔號 ${M.fileName(h.cam, { card, clip })}`, [...new Set([t.shotId, ...(mode === 'shift' ? later.map(x => x.shotId) : [])])], () => { more = M.setTakeFile(all, roll(), t, h.cam, card, clip, { shift: mode === 'shift' }); });
    if (more) toast(mode === 'shift' ? `後面 ${more} 條也一起改了` : `後面 ${more} 條空白的檔號也補好了`);
    return renderSheet();
  }
  if (h.pend && (!filled(card) || !filled(clip))) { h.i = filled(card) ? 'clip' : 'card'; h.fresh = true; renderSheet(); return toast(filled(card) ? '再填檔號' : '先填卡號，或按「先記，檔號等等補」'); }
  S.sheet = null;
  commit(`${h.cam} 機下一條 ${M.fileName(h.cam, { card, clip })}`, S.shotId, () => { roll()[h.cam] = { card, clip, day: M.localDate() }; }, { quiet: !!h.pend });
  renderSheet();
  if (h.pend) log(h.pend.kind, h.pend.result);
}

/* ---------- 照片 ---------- */
// 從別的 App（Goodnotes、照片、檔案）把圖拖到場記表上。放在空格上就直接進那一類，放在其他地方就問一次
const askPics = files => { S.sheet = { type: 'pics', files }; renderSheet(); };
const dropOn = e => S.view === 'shot' && (S.over ? S.over.plan && S.over.pad && !kit.open() : !S.sheet) && [...(e.dataTransfer?.types || [])].includes('Files');
let dropT; const dropMark = on => { clearTimeout(dropT); document.documentElement.classList.toggle('dropping', on); if (on) dropT = setTimeout(dropMark, 600, false); };
document.addEventListener('dragover', e => { if (e.dataTransfer?.types && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); /* 不擋的話，瀏覽器會把整頁換成那張圖 */ if (dropOn(e)) { e.dataTransfer.dropEffect = 'copy'; dropMark(true); } });
document.addEventListener('drop', e => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return; e.preventDefault(); dropMark(false); if (!dropOn(e)) return toast(S.view === 'shot' ? '先關掉現在的面板，再拖一次' : '先打開一張場記表，再把圖拖進來');
  const f = [...e.dataTransfer.files].filter(x => /^image\//.test(x.type)), k = e.target.closest?.('.ph')?.querySelector('[data-photo]')?.dataset.photo || { note: 'note', plan: 'plan' }[e.target.closest?.('.ph')?.dataset.k];
  if (!f.length) return toast(e.dataTransfer.files.length ? '只能放圖片。PDF 請先存成圖片，或用「讀手寫場記表」' : '那個 App 沒有把圖給過來。請改用拷貝、貼上，或先存到照片'); if (S.over) return kit.addFile(f[0]); if (k) addPhotos(f, k, null, e.target.closest('.ph').querySelector('[data-photo]')?.dataset.cam); else askPics(f);
});
// 還在打字時整頁先不重畫，但是照片列要馬上看得到，不然會以為沒放進去又放一次
function paintStrip(id) {
  const el = document.querySelector('.photos.line'); if (!S.stale || !el || S.view !== 'shot' || S.shotId !== id || (touching && Date.now() - touching < 4600)) return;
  const x = el.scrollLeft; el.outerHTML = strip(shot()); document.querySelector('.photos.line').scrollLeft = x; fillImgs();
}
async function addPhotos(files, kind, takeId, cam) {
  const id = S.shotId; let n = 0;
  for (const f of files) {
    toast(`處理照片 ${++n} / ${files.length}`);
    try {
      const rec = await fromFile(f, M.uid());
      await persist({ photos: [rec] }); // 照片先存好，才掛到鏡頭上
      splitText();
      commit('已加照片', id, () => S.shots.find(s => s.id === id).photos.push({ id: rec.id, kind, takeId: takeId || null, at: Date.now(), by: S.set.recorder, deletedAt: null, ...(cam ? { cam } : {}) }), { soft: true });
      splitText(); paintStrip(id);
    } catch (e) { toast(`有一張沒加進來：${e.message || '讀不到'}`); }
  }
}
/* 讀照片裡的數值 */
// 一定是沒填過的才先勾好；和現在不一樣的、看不太清楚的，都要人自己勾
const fileUsed = f => projTakes().some(t => { const c = t.cams[f.cam]; return c && filled(c.clip) && Number(c.card) === f.card && Number(c.clip) === f.clip; });
// 照片裡的檔號是別台機的，或同時拍到兩台：設定是哪一台的說不準
const monOther = h => { const f = h.rows.find(r => r.f === 'file'); return f ? [...new Set([f.v, ...f.alt].map(v => v.cam))].filter(c => c !== h.cam) : []; };
// 檔號能不能放：別台機的、已經記過的都不行
const monNo = (h, r) => (r.f !== 'file' ? '' : r.v.cam !== h.cam ? `照片是 ${r.v.cam} 機的，這裡是 ${h.cam} 機，不能放` : fileUsed(r.v) ? '這個檔號已經記過了，不能放' : '');
// 照專案的規則：ISO 這類多台機一起改。值一樣或還沒填的才跟
const monSync = (h, r) => (camField[r.f]?.sync ? M.syncMates(shot(), h.cam, r.f) : []);
function monMark(h) { const c = shot().cams.find(x => x.name === h.cam), eff = M.effective(c), other = monOther(h).length; for (const r of h.rows) { if (monNo(h, r)) r.on = false; else if (!r.touched) r.on = !other && r.sure && r.f !== 'file' && !filled(eff[r.f]); } } // 人動過的勾不改。檔號一律不先勾：拍照當下螢幕上的可能是上一條
async function openMon(id) {
  const s = shot(), p = s.photos.find(x => x.id === id), h = S.sheet = { type: 'mon', id, sid: s.id, cam: s.cams.some(c => c.name === p.cam) ? p.cam : S.cam, st: 'busy', rows: [] }, on = () => S.sheet === h && S.shotId === h.sid; renderSheet();
  try {
    if (!(await scan.ready())) { h.st = 'need'; return on() && renderSheet(); }
    const r = await DB.get('photos', id); if (!r) throw Error('照片讀不到');
    const blob = new Blob([r.buf], { type: r.type }), rows = parse(await scan.words(blob)); if (!on()) return;
    const url = URL.createObjectURL(blob); try {
      const im = rows.length && await loadImg(url), cv = document.createElement('canvas');
      for (const x of rows) { const m = (x.box.y2 - x.box.y1) * .25, a = Math.max(0, x.box.x1 - m), b = Math.max(0, x.box.y1 - m), w = Math.min(im.naturalWidth, x.box.x2 + m) - a, t = Math.min(im.naturalHeight, x.box.y2 + m) - b, k = Math.min(3, 96 / t, 420 / w); cv.width = Math.max(1, w * k); cv.height = Math.max(1, t * k); cv.getContext('2d').drawImage(im, a, b, w, t, 0, 0, cv.width, cv.height); x.pic = cv.toDataURL('image/jpeg', .85); }
      cv.width = cv.height = 0;
    } finally { URL.revokeObjectURL(url); }
    const f = rows.find(x => x.f === 'file' && x.sure); if (h.cam !== p.cam && f && s.cams.some(c => c.name === f.v.cam)) h.cam = f.v.cam; // 檔名開頭就是哪台機
    Object.assign(h, { st: 'done', rows }); monMark(h); renderSheet();
  } catch (e) { if (on()) { Object.assign(h, { st: 'err', err: e.message === '記憶體不夠' ? '記憶體不夠，請先關掉其他 App 再試。' : e.message === '已停止' ? '已停止' : `讀不出來：${e.message || ''}` }); renderSheet(); } }
}
async function openPhoto(id) {
  const r = await DB.get('photos', id); if (!r) return toast('照片讀不到');
  const url = URL.createObjectURL(new Blob([r.buf], { type: r.type })); S.over = { id, url, sid: S.shotId, ink: !!r.strokes }; showPhoto();
}
function showPhoto() {
  const { id, url } = S.over, p = shot().photos.find(x => x.id === id); if (!p) return closeOver();
  $('#over').innerHTML = `<div class="viewer"><div class="obar"><button class="btn" data-act="closeOver">‹ 關閉</button><div class="chips">${PHOTO_KINDS.map(k => `<button class="chip ${k.id === p.kind ? 'on' : ''}" data-act="phKind" data-v="${k.id}">${k.label}</button>`).join('')}</div>${shot().cams.length > 1 ? `<div class="seg" role="group" aria-label="哪台機的">${['', ...shot().cams.map(c => c.name)].map(n => `<button class="${(p.cam || '') === n ? 'on' : ''}" data-act="phCam" data-v="${esc(n)}">${n ? `${esc(n)} 機` : '共用'}</button>`).join('')}</div>` : ''}<button class="btn pri" data-act="draw">${S.over.ink ? '修改手寫' : '在照片上寫'}</button>${PHOTO_READ && p.kind === 'frame' && !S.trial && typeof OffscreenCanvas !== 'undefined' ? `<button class="btn" data-act="mon" data-id="${p.id}">讀照片裡的數值</button>` : ''}<button class="btn ghost" data-act="delPhoto">刪除</button></div><div class="stage"><img src="${url}" alt="照片"></div></div>`;
}
// 打開畫布。存過的手寫會把筆畫和底圖分開載入，所以之前寫的都還能擦、能圈選。
// draft：沒存完的草稿，或場記表裡的手寫備註（kind 是 ink，cam 是哪台機）。
// 平面圖的圖章、場景圖、貼圖都在 kit.js
const kit = makeKit({ S, $, esc, toast, save, shotOf, uid: M.uid, hm });
const ST_HINT = '選一個圖章，再到圖上點一下；按住拖可以決定方向。畫完線停住不放，會變成整齊的直線或曲線';
function stampUI(i = -1) { const s = S.over; if (!s) return; s.armed = i; document.querySelectorAll('.stamps .chip.st').forEach((b, k) => b.classList.toggle('on', k === i)); document.querySelectorAll('.tl button').forEach(x => x.classList.toggle('on', i < 0 && x.dataset.v === (s.tool || 'pen'))); }
const armStamp = i => { S.over.tool = 'pen'; S.over.pad.tool('pen'); if (i >= 0) S.over.pad.stamp(kit.defs()[i]); stampUI(i); };
kit.ui = () => stampUI(); kit.pick = d => armStamp(kit.defs().findIndex(x => x.label === d.label && x.kind === d.kind && x.color === d.color));
// 選到東西時，提示那一排換成可以做的事。那排高度固定，畫布才不會跳
const RM_SEL = '<button class="chip" data-act="rmSel" id="rmSel" hidden>刪除圈選</button>';
function selUI(n, one) {
  const b = $('#rmSel'); b.hidden = !n; b.textContent = one?.im ? '刪除圖片' : one ? '刪除圖章' : '刪除圈選'; if (!S.over.plan) return;
  $('#dupSel').hidden = !n || !!one?.im; $('#nmSel').hidden = !one?.stamp; $('#okSel').hidden = !one?.im;
  $('#stHint').textContent = one?.im ? '拖圖片移位置，拖右下角的藍點放大縮小，弄好按「放好了」' : one ? (isBar(one) ? '拖布移位置，拖兩端的藍點改長度和方向' : '拖圖章移位置，拖藍點轉方向') : ST_HINT;
}
async function openDraw(photoId, kind, draft = null) {
  // 這張有沒存完的草稿：接著寫，不要另外開一份
  if (photoId && !draft) { const d = S.drafts.findLast?.(x => x.photoId === photoId) || S.drafts.find(x => x.photoId === photoId); if (d) { draft = d; toast('接著上次沒存完的寫'); } }
  let img = null, url = null, base = null, plan = kind === 'plan' || shot().photos.find(p => p.id === photoId)?.kind === 'plan', had = draft?.had || 0, size = draft, strokes = draft?.strokes;
  if (photoId) {
    let r = await DB.get('photos', photoId); if (!r) return toast('照片讀不到');
    if (r.strokes) {
      const under = r.base ? await DB.get('photos', r.base) : null;
      if (r.base && !under) base = photoId; // 底圖不見了，只能接著往上寫
      else { base = r.base || null; had = r.strokes.length; strokes ||= r.strokes; size ||= { w: r.w, h: r.h }; r = under; }
    } else base = photoId;
    if (r) { url = URL.createObjectURL(new Blob([r.buf], { type: r.type })); img = await loadImg(url); }
  }
  if (plan || strokes) await loadPics(strokes || [], true);
  if (S.over?.url) URL.revokeObjectURL(S.over.url);
  S.over = { url, img, plan, sid: S.shotId, draw: true, kind, photoId, base, had, cam: draft?.cam, seen: draft?.seen, dk: draft?.k, dirty: false, busy: false };
  const first = img ? '#ff3b30' : '#111111';
  document.activeElement?.blur(); $('#view').inert = $('#sheet').inert = true; // 底下的文字框不搶筆
  $('#over').innerHTML = `<div class="viewer drawing"><div class="obar"><button class="btn" data-act="noDraw">不存</button><div class="seg tl">${TOOLS.map(([k, l], i) => `<button class="${i ? '' : 'on'}" data-act="tool" data-v="${k}">${l}</button>`).join('')}</div><div class="pens">${COLORS.map(([c, n]) => `<button class="pen ${c === first ? 'on' : ''}" data-act="pen" data-v="${c}" aria-label="${n}"><i style="background:${c}"></i></button>`).join('')}</div><button class="chip" data-act="thick">粗筆</button><button class="chip" data-act="penUndo">退一步</button><button class="chip" data-act="penRedo">重做</button>${kind === 'ink' ? '<button class="chip" data-act="inkMove" data-v="-1">往上 ↑</button><button class="chip" data-act="inkMove" data-v="1">往下 ↓</button>' : ''}${plan ? '' : RM_SEL}<button class="btn pri" data-act="saveDraw">存起來</button></div>${plan ? kit.bar(RM_SEL) : ''}<div class="stage ${kind === 'ink' ? 'tall' : ''}"><canvas id="cv"></canvas></div></div>`;
  // iPad 長按、雙擊會跳出選取和放大鏡，寫字時全部擋掉
  const stage = $('#over .stage'); for (const ev of ['touchstart', 'touchmove', 'touchend', 'dblclick', 'contextmenu', 'selectstart']) stage.addEventListener(ev, e => e.preventDefault(), { passive: false });
  S.over.pad = annotator($('#cv'), img, () => { S.over.dirty = true; saveDraft(); }, strokes, size, selUI, { byW: kind === 'ink', grow: kind === 'ink', onFull: inkFull, onStamp: () => stampUI() });
  if (plan) { kit.fillBar(); selUI(0); if (!photoId && !draft && kit.scenes().length) kit.show(true); } // 新的一張：有存過的場景圖就先讓人選
  fingerTaps(stage, n => { const p = S.over?.pad; if (p && (n === 2 ? p.undo() : p.redo())) toast(n === 2 ? '退一步' : '重做'); }, () => S.over?.pad?.writing());
  bars();
}
// 每畫一筆就存草稿，切走、沒電都還在。每張手寫各一份，不會互相蓋掉。
function saveDraft() {
  const o = S.over; if (!o?.pad) return;
  if (!o.pad.count() && !o.had) return dropDraft();
  o.dk ||= `draft:${M.uid()}`;
  const cv = $('#cv'), d = { k: o.dk, shotId: o.sid, photoId: o.photoId || null, kind: o.kind || 'note', cam: o.cam, had: o.had, seen: o.seen, w: cv.width, h: cv.height, strokes: o.pad.strokes() };
  S.drafts = [...S.drafts.filter(x => x.k !== d.k), d]; save({ kv: [d] });
}
function dropDraft() { const k = S.over?.dk; if (!k) return; S.over.dk = null; S.drafts = S.drafts.filter(x => x.k !== k); save({}, { kv: [k] }); }
async function openDraft() {
  const d = S.drafts[S.drafts.length - 1], s = S.shots.find(x => x.id === d.shotId);
  if (!s || s.deletedAt) { S.drafts = [d, ...S.drafts.slice(0, -1)]; return toast(s ? `${M.sceneLabel(s)} 已經刪除，先到回收區救回` : '找不到那顆鏡頭'); }
  if (s.project !== S.set.project) { S.set.project = s.project; S.undo = []; saveSet(); } // 檔號跟著專案走
  const c = d.cam && s.cams.find(x => x.name === d.cam);
  S.shotId = s.id; S.cam = (c || s.cams[0]).name; go('shot');
  if (d.kind === 'ink') {
    // 那台機已經移除：不可以寫到別台去，改存成一張手寫圖
    if (!c) { toast(`${d.cam} 機已經移除，這份手寫會存成一張手寫圖`); return openDraw(null, 'note', { ...d, kind: 'note', cam: undefined, had: 0 }); }
    return openInk(c, d);
  }
  openDraw(d.photoId, d.kind, d);
}
// 放大寫手寫備註。有草稿就接著寫；草稿之後才寫的筆畫也放進來，兩邊都不會不見。
function openInk(c, d = S.drafts.findLast?.(x => x.kind === 'ink' && x.shotId === S.shotId && x.cam === c.name)) {
  const now = c.ink?.strokes || [], had = new Set(d ? d.seen || d.strokes.map(inkId) : []), late = d ? now.filter(s => !had.has(inkId(s))) : [];
  if (d) toast(late.length ? '接著上次沒存完的寫，後來寫的也放進來了' : '接著上次沒存完的寫');
  const h = Math.max(c.ink?.h || 0, d?.h || 0, Math.ceil(INK_W * (innerHeight - 90) / innerWidth), 900);
  return openDraw(null, 'ink', { ...(d || {}), cam: c.name, strokes: d ? [...d.strokes, ...late] : now, had: now.length, seen: now.map(inkId), w: INK_W, h: Math.min(MAXH, h) });
}
// 一筆手寫的短代號
const inkId = s => { const t = strokeKey(s) + s.pts[0][1]; let h = 5381; for (let i = 0; i < t.length; i++) h = (h * 33) ^ t.charCodeAt(i); return `${t.length}.${h >>> 0}`; };
const lowest = l => l.reduce((m, s) => s.pts.reduce((a, p) => Math.max(a, p[1]), m), 0);
async function saveDraw() {
  const o = S.over; if (o.busy) return;
  const n = o.pad.count(), id = o.sid;
  if (!o.dirty && !o.dk) return closeOver();
  if (!n && !o.had) { dropDraft(); return closeOver(); }
  if (o.kind === 'ink') {
    commit('已存手寫備註', id, () => { const c = shotOf(id).cams.find(x => x.name === o.cam), st = o.pad.strokes(); if (!n && c.ink) toBin({ inkb: { shotId: id, cam: o.cam, ink: c.ink } }); if (n) c.ink = { ...c.ink, w: INK_W, h: Math.max(INK_H, Math.ceil(lowest(st) + 140)), strokes: st }; else delete c.ink; });
    dropDraft(); return closeOver();
  }
  o.busy = true; const btn = $('#over [data-act=saveDraw]'); btn.textContent = '存檔中…';
  try {
    if (!n) { // 之前寫的全部擦掉了：照片換回原圖，純手寫的就進回收區
      commit(o.base ? '已清掉手寫，換回原圖' : '已刪除手寫', id, () => {
        const s = shotOf(id), src = s.photos.find(p => p.id === o.photoId), under = s.photos.find(p => p.id === o.base);
        if (under) Object.assign(under, { deletedAt: null, kind: src.kind, takeId: src.takeId, cam: src.cam }); src.deletedAt ||= Date.now(); if (under) src.old = true;
      });
      dropDraft(); return closeOver();
    }
    o.pad.flat();
    const rec = { ...await fromCanvas($('#cv'), M.uid()), strokes: o.pad.strokes(), base: o.base }; await persist({ photos: [rec] });
    commit('已存手寫', id, () => {
      const s = shotOf(id), src = s.photos.find(p => p.id === o.photoId);
      // 原圖和改之前的手寫都留著，畫錯了救得回來
      if (src) { const { old, ...keep } = src; s.photos.splice(s.photos.indexOf(src) + 1, 0, { ...keep, id: rec.id, from: src.id, at: Date.now(), deletedAt: null }); src.deletedAt ||= Date.now(); if (o.had) src.old = true; } else s.photos.push({ id: rec.id, kind: o.kind || 'note', takeId: null, at: Date.now(), by: S.set.recorder, deletedAt: null });
    });
    dropDraft(); closeOver();
  } catch (e) { o.busy = false; btn.textContent = '存起來'; toast(`沒存成功：${e.message || ''}。畫面先不要關。`); }
}
/* 場記表裡的手寫備註：直接寫在頁面上，每一筆馬上存 */
const INK_W = 1200, INK_H = 640;
let inkPad = null, inkAt = 0, inkTop = null, inkTopOf = '';
const inkFull = () => toast('手寫備註寫滿了，接下來請用上面的「手寫」另外開一張');
function mountInk() {
  const cv = $('#ink'); inkPad?.free(); inkPad = null; if (!cv) return;
  const sid = S.shotId, c = camOf(shot(), S.cam), cam = c.name; if (inkTopOf !== `${sid}/${cam}`) { inkTopOf = `${sid}/${cam}`; inkTop = null; }
  inkPad = annotator(cv, null, () => inkSave(sid, cam), c.ink?.strokes, { w: INK_W, h: c.ink?.h || INK_H }, n => { const b = $('#inkRm'); if (b) b.hidden = !n; }, { inline: true, onFull: inkFull, ...S.ink });
  // 筆：不捲動、不跳出選取和「隨手寫」；手指：照常捲動頁面
  for (const ev of ['touchstart', 'touchmove']) cv.addEventListener(ev, e => { if ([...e.changedTouches].some(t => t.touchType === 'stylus')) e.preventDefault(); }, { passive: false });
  for (const ev of ['dblclick', 'contextmenu', 'selectstart']) cv.addEventListener(ev, e => e.preventDefault());
  fingerTaps(cv, n => { if (n === 2 && S.undo[S.undo.length - 1]?.ink === `${sid}/${cam}`) undo(); }, () => inkPad?.writing());
}
// 橡皮擦的快速用法：一手按住「橡皮擦」，筆就是橡皮擦，放開回到原本的工具（筆身雙點的訊號 Safari 不給網頁，所以用這個代替）
let hold = null;
document.addEventListener('pointerdown', e => {
  const b = e.target.closest?.('[data-act=tool][data-v=erase],[data-act=inkTool][data-v=erase]');
  if (b) { const k = b.dataset.act, was = k === 'tool' ? S.over?.tool || 'pen' : S.ink.tool; if (was !== 'erase') { hold = { id: e.pointerId, k, was, used: false }; act[k]({ v: 'erase', hold: true }); } } else if (hold && e.target.matches?.('canvas')) hold.used = true;
}, true);
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, e => { if (hold?.id !== e.pointerId) return; const h = hold; hold = null; if (h.used || ev === 'pointercancel') { if (h.used) noClick = Date.now(); if (h.k !== 'tool' || S.over?.pad) act[h.k]({ v: h.was }); } else { noClick = Date.now(); } }, true);
let noClick = 0; // 按下去時已經換好工具，放開後的那一次點擊不要再換回來
document.addEventListener('click', e => { if (Date.now() - noClick < 400 && e.target.closest?.('[data-v=erase]')) { noClick = 0; e.stopPropagation(); } }, true);
const inkLen = k => (k?.strokes || []).reduce((n, s) => s.pts.reduce((m, p, i) => (i ? m + Math.hypot(p[0] - s.pts[i - 1][0], p[1] - s.pts[i - 1][1]) : m + 1), n), 0);
function inkSave(sid, cam) {
  if (!shotOf(sid)?.cams.some(c => c.name === cam)) return; // 這台機已經移除，不可以寫到別台
  const pad = inkPad, ae = document.activeElement; if (ae?._b) ae.blur(); // 先收好正在打的字，復原才不會混在一起
  const before = snap(sid), c = camOf(shotOf(sid), cam), now = Date.now();
  if (c.ink && inkLen(c.ink) >= inkLen(inkTop)) inkTop = c.ink; // 橡皮擦會把一筆切成好幾段，所以比總長度，不比筆數
  if (pad.count()) c.ink = { ...c.ink, w: INK_W, h: pad.height(), strokes: pad.strokes() }; else { delete c.ink; if (inkTop) { toBin({ inkb: { shotId: sid, cam, ink: inkTop } }); inkTop = null; } } // 全部擦掉：最完整的那份留在回收區
  if (!diffSave(before)) return;
  const key = `${sid}/${cam}`;
  pushUndo({ label: '手寫備註', before, ink: key, cam }); // 和 Goodnotes 一樣，一筆一筆退
  inkAt = now;
}
function closeOver() { S.over?.pad?.free(); if (S.over?.url) URL.revokeObjectURL(S.over.url); S.over = null; $('#over').innerHTML = ''; $('#view').inert = $('#sheet').inert = false; bars(); }

/* ---------- 備份動作 ---------- */
async function mkBackup(scope, lostN) {
  const list = S.shots.filter(s => (scope === 'all' || (s.project === S.set.project && s.date === scope))), ids = new Set(list.map(s => s.id)), takes = S.takes.filter(t => ids.has(t.shotId));
  const docs = S.docs.filter(d => scope === 'all' || (d.project === S.set.project && d.date === scope)), names = [...new Set([...[...list, ...docs].map(s => s.project), ...(scope === 'all' ? Object.keys(S.projs.v).filter(p => S.projs.v[p].updatedAt) : []), ...(scope === 'all' ? kit.rows().map(r => r.project) : [])])], shared = kit.forBackup(names, scope === 'all');
  if (!names.length) return toast('還沒有東西可以備份');
  S.backup = { busy: true, i: 0, n: list.reduce((a, s) => a + s.photos.length, 0) }; render();
  try {
    await flush();
    const mark = Object.fromEntries([...list.map(s => [s.id, lastEdit(s, takes.filter(t => t.shotId === s.id))]), ...docs.map(d => [d.id, d.updatedAt]), ...shared.map(r => [r.id, r.updatedAt]), ...names.map(p => [`proj:${p}`, S.projs.v[p]?.updatedAt || 0])]);
    const blob = await makeBackup({ shots: clone(list), takes: clone(takes), docs: clone(docs), kit: shared, projects: Object.fromEntries(names.filter(p => S.projs.v[p]).map(p => [p, clone(S.projs.v[p])])), meta: { project: scope !== 'all' ? S.set.project : names.join('、'), recorder: S.set.recorder, device: S.set.device, scope }, loadPhoto: id => DB.get('photos', id), allowLost: lostN > 0, onProgress: (i, n) => { S.backup.i = i; S.backup.n = n; if (i % 5 === 0) render(); } });
    const name = backupName(S.set.project, S.set.recorder, scope === 'all' ? '全部' : `只有${scope.replace(/-/g, '')}`);
    S.backup = { name, file: new File([blob], name, { type: 'application/zip' }), shots: list.length, takes: takes.length, docs: docs.filter(d => d.type === 'doc').length, cfgs: names.filter(p => S.projs.v[p]?.updatedAt).length, kit: kit.say(shared), photos: list.reduce((a, s) => a + s.photos.length, 0) - lostN, lostN, mark };
  } catch (e) { S.backup = { err: e.message || '備份失敗', lost: e.lost, scope }; }
  render();
}
async function share(d) {
  const b = d?.v === 'xls' ? S.xls : S.backup;
  try {
    if (S.trial) { const d = await window.claude.use('downloads'); if (!d) return toast('試用版在這裡不能存檔'); await d.save({ filename: b.name, data: b.file }); }
    else if (navigator.canShare?.({ files: [b.file] })) await navigator.share({ files: [b.file] });
    else { const u = URL.createObjectURL(b.file), a = document.createElement('a'); a.href = u; a.download = b.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
    if (b.mark) { Object.assign(S.backed.v, b.mark); S.backed.at = Date.now(); save({ kv: [S.backed] }); } b.done = true; render();
  } catch (e) { toast(e?.name === 'AbortError' ? '還沒送出，可以再按一次' : `送不出去：${e?.message || ''}`); }
}
async function pickRestore(files, no = 1, total = files.length) {
  const [file, ...rest] = files, tag = { rest, no, total }; S.restore = { busy: true, i: 0, n: 0, ...tag }; render();
  try {
    const doc = await readBackup(file, (i, n) => { S.restore.i = i; S.restore.n = n; if (i % 5 === 0) render(); });
    const have = new Set(await DB.keys('photos')), used = new Set(S.shots.flatMap(s => s.photos.map(p => p.id)));
    // 專案名稱這台沒有的，問要不要併進來；只差空白、大小寫的，先幫忙選好同一個
    const known = compareBackup(doc, S.shots, S.takes, S.docs).renamed, names = [...new Set([...doc.shots, ...doc.docs].map(x => x.project).concat(Object.keys(doc.projects), doc.kit.map(x => x.project)))];
    const ask = S.set.project ? names.filter(p => !S.set.projects.includes(p) && !known[p]) : [], into = {}; for (const p of ask) { const q = S.set.projects.find(x => sameName(x, p)); if (q) into[p] = q; }
    // 這台已經刪掉、備份裡還在的，先幫忙選「換成備份的」
    S.restore = { ...tag, doc, ask, into, nd: doc.docs.filter(d => d.type === 'doc').length, fix: doc.photos.filter(p => used.has(p.id) && !have.has(p.id)).length }; compareNow();
  } catch (e) { S.restore = { ...tag, err: e.message || '檔案讀不到' }; }
  render();
}
function compareNow() {
  const r = S.restore; r.cmp = compareBackup(r.doc, S.shots, S.takes, S.docs, r.into, S.snaps); r.cfg = cfgDiff(r.doc, r.cmp); r.kit = kit.fresh(r.doc, r.cmp.renamed);
  r.pick = Object.fromEntries([...r.cmp.differ, ...r.cmp.docs.differ].filter(d => d.mine.deletedAt && !d.mine.mergedInto && !(d.shot || d.doc).deletedAt).map(d => [(d.shot || d.doc).id, '1']));
}
// 一份處理完：還有下一份就接著；都收完了，有重複的就帶去看
function nextFile(changed) {
  const r = S.restore, rest = r?.rest || []; S.restore = null;
  if (rest.length) return pickRestore(rest, r.no + 1, r.total);
  if (changed || r?.got) go(audit(mineShots(), S.takes, S.apart.v).pairs.length ? 'merge' : 'home'); else render();
}
// 專案的攝影機設定：這台沒有的補上，不同的留這台的，但要講清楚
function cfgDiff(doc, cmp) {
  const add = [], keep = [];
  for (const [name, c] of Object.entries(doc.projects)) { const p = cmp.renamed[name] || name, m = S.projs.v[p]; for (const x of c.cams) for (const k of PRESET) { if (!filled(x[k])) continue; const y = m?.cams.find(z => z.name === x.name)?.[k]; if (!filled(y)) add.push(`${p} ${x.name} 機 ${x[k]}`); else if (y !== x[k]) keep.push(`${p} ${x.name} 機${camField[k].short || camField[k].label} ${y}（備份是 ${x[k]}）`); } }
  return { add, keep };
}
// 攝影機設定只補還沒填的
function fillCfg(m, c) { let n = false; for (const x of c.cams) { const y = m.cams.find(z => z.name === x.name); if (!y) { m.cams.push(clone(x)); n = true; } else for (const k of PRESET) if (!filled(y[k]) && filled(x[k])) { y[k] = x[k]; (y.at ||= {})[k] = x.at?.[k] || 0; n = true; } } if (n) m.updatedAt = Date.now(); return n; }
async function doRestore() {
  const r = S.restore; if (r.running) return; r.running = true;
  const cmp = compareBackup(r.doc, S.shots, S.takes, S.docs, r.into, S.snaps); // 按下去的當下再比一次
  const dswap = cmp.docs.differ.filter(d => r.pick[d.doc.id]), docs = [...cmp.docs.fresh, ...dswap].map(d => d.doc);
  if (r.ask.some(p => !r.into[p])) { r.running = false; return; }
  const both = cmp.differ.filter(d => r.pick[d.shot.id] === 'm').map(d => asCopy(d, M.uid)), swap = cmp.differ.filter(d => r.pick[d.shot.id] === '1'), took = new Set([...cmp.fresh, ...swap].map(d => d.shot.id));
  const freeS = swap.flatMap(d => freed(d.mine, d.shot)).filter(s => !took.has(s.id)), free = freeS.map(shot => ({ shot, takes: S.takes.filter(t => t.shotId === shot.id) })), show = [...cmp.fresh, ...swap, ...both, ...free], take = [...show, ...cmp.gone];
  const snaps = swap.map(d => ({ id: M.uid(), at: Date.now(), shot: clone(d.mine), takes: clone(d.mineTakes) }));
  snaps.push(...dswap.map(d => ({ id: M.uid(), at: Date.now(), doc: clone(d.mine) })));
  // 照片只補這台沒有的，已經有的不動
  const have = new Set(await DB.keys('photos')), need = new Set([...take.map(d => d.shot), ...S.shots].flatMap(s => s.photos.map(p => p.id))), pics = r.doc.photos.filter(p => need.has(p.id) && !have.has(p.id));
  // 專案基本設定只補這台沒有的，已經填的不動
  const projs2 = clone(S.projs); let cfgNew = false;
  for (const [name, c] of Object.entries(r.doc.projects)) { const p = cmp.renamed[name] || name, m = projs2.v[p] ||= { cams: [] }; for (const x of c.cams) { const y = m.cams.find(z => z.name === x.name); if (!y) { m.cams.push(x); cfgNew = true; } else for (const k of PRESET) if (!filled(y[k]) && filled(x[k])) { y[k] = x[k]; (y.at ||= {})[k] = x.at?.[k] || 0; cfgNew = true; } } if (cfgNew) m.updatedAt ||= c.updatedAt || Date.now(); }
  const shared = kit.fresh(r.doc, cmp.renamed);
  if (!take.length && !pics.length && !docs.length && !cfgNew && !shared.length) return nextFile(false);
  const gone = swap.flatMap(d => d.mineTakes.filter(t => !d.takes.some(x => x.id === t.id)).map(t => t.id));
  const set = clone(S.set), rolls = clone(S.rolls);
  for (const d of take) {
    const s = d.shot;
    if (!set.projects.includes(s.project)) set.projects.push(s.project);
    if (!set.project) { set.project = s.project; set.recorder = r.doc.recorder || ''; }
    if (s.recorder && !set.recorders.includes(s.recorder)) set.recorders.push(s.recorder);
  }
  for (const p of [...docs.map(d => d.project), ...shared.map(x => x.project), ...Object.keys(projs2.v)]) { if (!set.projects.includes(p)) set.projects.push(p); if (!set.project) { set.project = p; set.recorder = r.doc.recorder || ''; } }
  const added = new Set(show.flatMap(d => d.takes.map(t => t.id))), cut = new Set(gone), shots = new Map(S.shots.map(s => [s.id, s])); take.forEach(d => shots.set(d.shot.id, d.shot));
  const allT = [...S.takes.filter(t => !added.has(t.id) && !cut.has(t.id)), ...take.flatMap(d => d.takes)].filter(t => !t.deletedAt);
  const projs = [...new Set(show.map(d => d.shot.project))];
  for (const p of projs) M.rollAfterRestore(rolls.v[p] ||= {}, allT.filter(t => { const s = shots.get(t.shotId); return s && !s.deletedAt && s.project === p; }), added);
  const moved = projs.length && !projs.includes(set.project); if (moved) set.project = projs[0];
  try {
    await queue;
    await DB.write({ shots: take.map(d => d.shot), takes: take.flatMap(d => d.takes), photos: pics, snapshots: snaps, kv: [set, rolls, projs2, ...docs, ...shared] }, { takes: gone });
  } catch (e) { S.restore = { rest: r.rest, no: r.no, total: r.total, err: `寫入失敗（${e?.name === 'QuotaExceededError' ? (S.demo ? '空間不足' : 'iPad 空間不足') : e?.message || ''}）` }; return render(); }
  S.undo = [];
  await loadAll(); nextFile(true); const nd = docs.filter(d => d.type === 'doc').length; toast(`${both.length && !(cmp.fresh.length + swap.length) ? `${both.length} 顆等你比對` : `已還原 ${cmp.fresh.length + swap.length} 顆鏡頭${both.length ? `，${both.length} 顆等你比對` : ''}`}${free.length ? `，另外 ${free.length} 張放回清單，要再合一次` : ''}${pics.length ? `、${pics.length} 張照片` : ''}${nd ? `、${nd} 份備註` : ''}${kit.say(shared) ? `、${kit.say(shared)}` : ''}${moved ? `，切到「${set.project}」` : ''}`);
}

/* ---------- 合併檢查、匯出 Excel ---------- */
const auditNow = () => audit(mineShots(), S.takes, S.apart.v);
const mergeDot = () => { const n = auditNow().pairs.length; return n ? `<i class="dot">${n}</i>` : ''; };
// 同一個人記了好幾張，用先後分；三張以上也分得出是第幾張
const whoOf = (s, other, gs = pendGroups(pend())) => {
  const pp = x => (x.paper ? '手寫匯入' : ''), n = s.recorder || '沒寫名字', same = [...(gs.find(g => g.has(s)) || [s, other])].filter(x => x && (x.recorder || '沒寫名字') === n && !x.importOf === !s.importOf && pp(x) === pp(s)).sort((x, y) => x.createdAt - y.createdAt || (x.importOf && y.importOf ? x.updatedAt - y.updatedAt : 0) || (x.id < y.id ? -1 : 1)), no = same.length > 1 ? `第${'一二三四五六七八九'[same.indexOf(s)] || ` ${same.indexOf(s) + 1} `}張` : '';
  const l = [pp(s), s.importOf && '後來收到的', no].filter(Boolean); return l.length ? `${n}（${l.join('，')}）` : n;
};
function vMerge() {
  const a = auditNow(), gs = pendGroups(a.pairs), x = S.xls, days = [...new Set(a.shots.map(s => s.date))].sort().reverse(), by = new Map(); a.shots.forEach(s => { const n = s.recorder || '沒寫名字'; by.set(n, (by.get(n) || 0) + 1); });
  const more = (l, n, f) => (l.length > n ? `<details class="in" data-open="m${f.name || n}" ${S.open[`m${f.name || n}`] ? 'open' : ''}><summary>其他 ${l.length - n} 筆</summary><ul class="miss">${l.slice(n).map(f).join('')}</ul></details>` : '');
  const missLi = m => `<li><button class="lnk" data-act="open" data-id="${m.shot.id}">${esc(M.sceneLabel(m.shot))}</button>　<span class="mute">${esc(m.list.slice(0, 6).map(i => i.label).join('、'))}${m.list.length > 6 ? `…共 ${m.list.length} 項` : ''}</span></li>`, gapLi = g => `<li>${esc(g.text)}</li>`;
  return top(`<button class="btn" data-act="go" data-v="home">‹ <b>${esc(S.set.project)}</b></button>`, '<b class="ttl">合併、匯出 Excel</b><small id="st"></small>', undoBtn())
  + `<div class="home pg" data-scroll="merge"><h2>收檔</h2><p>${a.shots.length ? `現在有 ${a.shots.length} 張場記表：${[...by].map(([n, c]) => `${esc(n)} ${c} 張`).join('、')}。` : '還沒有場記表。'}</p><div class="row"><button class="btn ${a.shots.length ? '' : 'pri'}" data-act="go" data-v="backup">收別人的檔案</button></div>
<h2>重複：同一顆有兩張以上（${gs.length}）</h2>${a.pairs.length ? '<p class="mute">場次、鏡號一樣。要合成一張，還是本來就是兩顆，由你決定。三張以上就兩張兩張合。</p>' : '<p class="mute">沒有重複的場記表。</p>'}
${a.pairs.map(([p, q]) => { const n = plan2(p, q).items.length; return `<div class="diffr"><b>${esc(M.sceneLabel(p))}</b>　<span class="mute">${esc(whoOf(p, q, gs))} ${live(p.id).length} 筆 Take，${esc(whoOf(q, p, gs))} ${live(q.id).length} 筆 Take${p.date !== q.date ? `，<b>日期不同（${esc(p.date)}、${esc(q.date)}），可能是補拍</b>` : ''}。${n ? `有 ${n} 處不一樣` : '內容沒有衝突'}</span><div class="row"><button class="btn pri" data-act="pair" data-a="${p.id}" data-b="${q.id}">比對，合成一張</button><button class="btn ghost" data-act="apart" data-a="${p.id}" data-b="${q.id}">是兩顆，都留</button></div></div>`; }).join('')}
${a.files.length ? `<h2>檔號重複（${a.files.length}）</h2>${dupBox(a.files)}` : ''}
<h2>缺漏：還沒填齊的場記表（${a.miss.length}）</h2>${a.miss.length ? `<ul class="miss">${a.miss.slice(0, 8).map(missLi).join('')}</ul>${more(a.miss, 8, missLi)}` : '<p class="mute">都齊了。</p>'}
<h2>中間跳過的檔號（${a.gaps.length}）</h2>${a.gaps.length ? `<p class="mute">不一定是漏記，也可能那幾個檔沒有特效。</p><ul class="miss">${a.gaps.slice(0, 8).map(gapLi).join('')}</ul>${more(a.gaps, 8, gapLi)}` : '<p class="mute">沒有跳號。</p>'}
<h2>匯出 Excel</h2>${!x ? `${a.pairs.length ? `<p class="warn">還有 ${a.pairs.length} 組重複沒決定。現在匯出的話，兩張都會列出來。</p>` : ''}${a.shots.length ? `<div class="row"><button class="btn pri" data-act="mkXls" data-v="all">匯出整個專案</button></div>${days.length > 1 ? `<p>只匯出一天（跨不同天的重複不會列在裡面）：</p><div class="chips lg">${days.map(d => `<button class="chip" data-act="mkXls" data-v="${esc(d)}">${esc(d.slice(5).replace('-', '/') || '沒有日期')}</button>`).join('')}</div>` : ''}` : ''}`
    : x.busy ? `<p class="busy">整理照片 ${x.i} / ${x.n}</p>` : x.err ? `<div class="warn">${esc(x.err)}</div><button class="btn" data-act="xlsReset">返回</button>`
      : `<div class="ready"><b>${esc(x.name)}</b><span>${x.c.shots} 張場記表、${x.c.takes} 筆 Take、${x.c.files} 個檔案，其中可用檔案 ${x.c.usable} 個${x.keeps ? `（同一顆同一台機已經有 OK，所以 ${x.keeps} 個 Keep 只列在「全部檔案」）` : ''}。${(x.file.size / 1048576).toFixed(1)} MB</span><span class="alldone">已經重新讀回來比對 ${x.cells} 格，和紀錄一致。</span>${x.lost ? `<span><b>${x.lost} 張照片讀不到，那幾格沒有圖。</b></span>` : ''}<div class="row"><button class="btn pri" data-act="share" data-v="xls">${shareTxt()}</button><button class="btn ghost" data-act="xlsReset">返回</button></div>${x.done ? '<p class="alldone">已送出。</p>' : ''}</div>`}</div>`;
}
const pairPlan = () => { const [a, b] = [S.pair.a, S.pair.b].map(shotOf); return a && b && !a.deletedAt && !b.deletedAt ? plan2(a, b) : null; };
function vPair() {
  const p = pairPlan(); if (!p) { S.view = 'merge'; return vMerge(); }
  const k = S.pair.picks, list = openItems(p, k), left = undecided(p, k).length, A = whoOf(p.a, p.b), B = whoOf(p.b, p.a), fill = p.fill.filter(f => !f.quiet);
  const pic = s => { const l = photoOf(s); return l.length ? `<div class="photos line">${l.slice(0, 6).map(x => `<span class="ph">${thumb(x)}</span>`).join('')}</div>` : '<p class="mute">沒有照片</p>'; };
  return top('<button class="btn" data-act="go" data-v="merge">‹ <b>先不合</b></button>', `<b class="ttl">${esc(M.sceneLabel(p.a))}</b><small id="st"></small>`, undoBtn())
  + `<div class="home pg" data-scroll="pair"><div class="duo2"><div><h3>${esc(A)}</h3><p class="mute">${p.ta.length} 筆 Take　${esc(p.a.date)}</p>${pic(p.a)}</div><div><h3>${esc(B)}</h3><p class="mute">${p.tb.length} 筆 Take　${esc(p.b.date)}</p>${pic(p.b)}</div></div>
<h2>不一樣的地方（${list.length}）</h2>${list.length ? `<p class="mute">每一項選一個，全部選完才能合。</p>${left > 1 ? `<div class="row wrap"><button class="btn" data-act="pairRest" data-v="a">剩下的都用 ${esc(A)} 的</button><button class="btn" data-act="pairRest" data-v="b">剩下的都用 ${esc(B)} 的</button></div>` : ''}` : '<p class="mute">沒有衝突。</p>'}
${list.map(i => `<div class="pick ${k[i.key] ? '' : 'todo'}"><b>${esc(i.label)}</b><div class="two2">${[['a', A, i.ta], ['b', B, i.tb]].map(([v, n, t]) => `<button class="choice ${k[i.key] === v ? 'on' : ''}" aria-pressed="${k[i.key] === v}" data-act="pairPick" data-k="${esc(i.key)}" data-v="${v}"><span>${esc(n)}</span><b>${esc(t)}</b></button>`).join('')}</div>${i.both ? `<button class="chip ${k[i.key] === 'ab' ? 'on' : ''}" data-act="pairPick" data-k="${esc(i.key)}" data-v="ab">${esc(i.both)}</button>` : ''}</div>`).join('')}
<h2>合起來之後</h2><ul class="miss"><li>照片兩邊都留。</li>${p.onlyA.length + p.onlyB.length + p.pins.length && p.items.length ? '<li>只有一個人記到的 Take 或機器，保留那個人當時的設定。</li>' : ''}${p.onlyA.some(t => !p.ask.has(t.id)) ? `<li>只有 ${esc(A)} 記的 Take，留著：${esc(p.onlyA.filter(t => !p.ask.has(t.id)).map(takeName).join('、'))}</li>` : ''}${p.onlyB.some(t => !p.ask.has(t.id)) ? `<li>只有 ${esc(B)} 記的 Take，加進來：${esc(p.onlyB.filter(t => !p.ask.has(t.id)).map(t => `${takeName(t)} ${Object.entries(t.cams).map(([n, c]) => M.fileName(n, c)).join('、')}`).join('；'))}</li>` : ''}${fill.length ? `<li>${esc(A)} 沒填、${esc(B)} 有填的，補上：<ul>${fill.map(f => `<li>${esc(f.label)}：${esc(f.text)}</li>`).join('')}</ul></li>` : ''}${p.notes.length ? `<li><b>這幾點請留意</b><ul>${p.notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul></li>` : ''}<li class="mute">兩張原本的都會留在回收區，合錯了救得回來。</li></ul></div>
<footer class="dock"><button class="btn pri big" data-act="pairDo" ${left ? 'disabled' : ''}>${left ? `還有 ${left} 項沒選` : '合成一張'}</button></footer>`;
}
// 有 OK 的鏡頭，Keep 不列進「可用檔案」：要講清楚有幾個
const keepsLeft = (shots, takes) => shots.reduce((n, s) => { const l = takes.filter(t => t.shotId === s.id && !t.deletedAt && t.kind === 'take').flatMap(t => Object.entries(t.cams)), ok = new Set(l.filter(([, c]) => c.result === 'OK').map(([k]) => k)); return n + l.filter(([k, c]) => c.result === 'Keep' && ok.has(k)).length; }, 0);
async function mkXls(scope) {
  const shots = mineShots().filter(s => scope === 'all' || s.date === scope), ids = new Set(shots.map(s => s.id)), takes = S.takes.filter(t => ids.has(t.shotId));
  S.xls = { busy: true, i: 0, n: 0 }; render();
  try {
    await flush();
    const pics = new Map(), inks = new Map(), jobs = [...shots.flatMap(s => photoOf(s, 'frame').map(p => () => p.id)), ...shots.flatMap(s => s.cams.filter(c => c.ink?.strokes.length).map(c => () => [s.id, c]))]; let lost = 0; S.xls.n = jobs.length;
    for (const j of jobs) {
      const x = j();
      if (typeof x === 'string') { const r = await DB.get('photos', x); if (!r) lost++; else { const th = r.thumb || await makeThumb(r); pics.set(x, { data: new Uint8Array(th), w: r.w, h: r.h }); } }
      else { const [sid, c] = x, r = await fromCanvas(inkCanvas(c.ink), 'x'); inks.set(`${sid}/${c.name}`, { data: new Uint8Array(r.thumb), w: r.w, h: r.h }); }
      if (++S.xls.i % 5 === 0) render();
    }
    const rep = buildReport({ shots, takes, docs: docRows().filter(d => d.type === 'doc' && (scope === 'all' || d.date === scope)), apart: S.apart.v, pic: id => pics.get(id) || null, ink: (s, c) => inks.get(`${s}/${c}`) || null }), blob = makeXlsx(rep.sheets), cells = await checkXlsx(blob, rep.sheets);
    const name = backupName(S.set.project, S.set.recorder, scope === 'all' ? '全部' : `只有${scope.replace(/-/g, '')}`).replace(/\.zip$/, '.xlsx');
    S.xls = { name, file: new File([blob], name, { type: blob.type }), c: rep.counts, cells, lost, keeps: keepsLeft(shots, takes) };
  } catch (e) { S.xls = { err: `Excel 沒有產生：${e.message || ''}` }; }
  render();
}

/* ---------- 文字輸入：邊寫邊存 ---------- */
let noteT, noteBefore = null;
function flush() { clearTimeout(noteT); noteT = null; if (noteBefore) { const b = noteBefore; noteBefore = snap(b.ids); const p = diffSave(b); return p || queue; } return queue; }
const textScope = () => (S.view === 'doc' ? [] : S.shotId);
const textChanged = b => JSON.stringify(b.shots[0]) !== JSON.stringify(S.shots.find(s => s.id === b.ids[0])) || JSON.stringify(b.takes) !== JSON.stringify(S.takes.filter(t => b.ids.includes(t.shotId))) || JSON.stringify(b.docs) !== JSON.stringify(S.docs);
// 寫到一半先切一段：之前寫的自成一步，復原一次只退最近一段
function splitText() { const ae = document.activeElement, b = ae?._b; if (!b) return; flush(); if (textChanged(b)) pushUndo({ label: '文字', before: b }); ae._b = noteBefore = snap(textScope()); }
let lastType = 0;
document.addEventListener('focusin', e => { if (e.target.dataset?.note || e.target.dataset?.doc || e.target.id === 'takeNote' || e.target.id === 'hdriFile') { noteBefore = snap(textScope()); e.target._b = noteBefore; } });
document.addEventListener('focusout', e => { const b = e.target._b; if (!b) return; flush(); noteBefore = null; e.target._b = null; if (textChanged(b)) pushUndo({ label: '文字', before: b }); });
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'other' && S.sheet?.type === 'field') { S.sheet.other = t.value; return; }
  if (t.id === 'q') { S.flt.q = t.value; $('#results').innerHTML = results(); return fillImgs(); }
  if (t.id === 'dirDate' || t.id === 'dirStory') { if (t.id === 'dirDate') S.sheet.date = t.value || M.localDate(); else S.sheet.story = t.value; $('#dirHint').textContent = ''; $('#dirHint').innerHTML = dirHint(S.sheet); return; }
  if (!(t.dataset?.note || t.dataset?.doc || t.id === 'takeNote' || t.id === 'hdriFile')) return;
  if (Date.now() - lastType > 1500 && !e.isComposing) splitText();
  lastType = Date.now();
  if (!noteBefore) noteBefore = snap(textScope());
  document.querySelectorAll('[data-act=undo]').forEach(b => { b.disabled = false; });
  if (t.dataset.doc) doc()[t.dataset.doc] = t.value;
  else if (t.dataset.note) { const f = camOf(shot(), t.dataset.cam).info; if (t.value) f[t.dataset.note] = t.value; else delete f[t.dataset.note]; } else { const k = S.takes.find(x => x.id === S.sheet.id); k[t.id === 'takeNote' ? 'note' : 'hdriFile'] = t.value; }
  if (!noteT) { noteT = setTimeout(flush, 200); status(); } // 一直寫也會每 0.2 秒存一次
});
document.addEventListener('change', e => {
  const t = e.target, fs = t.files ? [...t.files] : [];
  if (t.dataset?.photo && fs.length) { addPhotos(fs, t.dataset.photo, t.dataset.take, t.dataset.cam); t.value = ''; }
  if (t.id === 'kitFile' && fs[0]) { kit.addFile(fs[0]); t.value = ''; }
  if (t.id === 'restoreFile' && fs[0]) pickRestore(fs);
});
document.addEventListener('toggle', e => { if (e.target.dataset?.open) S.open[e.target.dataset.open] = e.target.open; }, true);
document.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return; // 注音選字的 Enter 不算送出
  if (e.key === 'Escape' && S.sheet) return act.cancel();
  // 實體鍵盤：面板上有的數字鍵可以直接打，Enter 等於按完成
  if (S.sheet && !S.over && !e.metaKey && !e.ctrlKey && !e.altKey && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) {
    const want = e.key === 'Backspace' ? '⌫' : e.key.toLowerCase(), k = [...document.querySelectorAll('#sheet [data-act=key]:not(:disabled)')].find(b => b.dataset.v === want);
    if (k) { e.preventDefault(); return k.click(); }
    if (e.key === 'Enter' && !e.target.closest('#sheet button') && $('#sheet [data-act=key]')) { e.preventDefault(); return $('#sheet .row.end .pri:not(:disabled)')?.click(); }
  }
  if (e.key === 'Enter' && e.target.id === 'other') { e.preventDefault(); $('#sheet .row .btn')?.click(); }
  if (e.key === 'Enter' && (e.target.dataset?.doc === 'title' || e.target.id === 'dirStory')) e.target.blur();
  if (e.key === 'Enter' && e.target.id === 's-who') act.setup();
});

/* ---------- 按鈕 ---------- */
const place = () => ({ k: 'place', id: S.view === 'shot' ? S.shotId : '', dir: S.dir, view: S.view, project: S.set.project, t: Date.now() });
// 超過這麼久沒動，就當作已經是下一個拍攝日
const NIGHT = 6 * 3600000;
const go = v => { flush(); if (S.view === 'shot' && shot()) S.dir = dirOf(shot()); if (S.view === 'doc' && doc()) S.dir = dirOf(doc()); if (v !== S.view && ['home', 'day', 'projects'].includes(v) && !(S.view === 'shot' || S.view === 'doc')) S.flt = { q: '', st: '' }; S.view = v; S.sheet = null; S.chain = null; if (v !== 'backup') { S.backup = null; S.restore = null; } if (v !== 'merge') S.xls = null; save({ kv: [place()] }); render(); if (v === 'day') toCard(); };
// 回到清單時捲到剛才那一張；第一次打開就捲到最下面，因為最新的在下面
const toCard = () => { const c = document.querySelector(`.card[data-id="${S.shotId}"]`); if (c) c.scrollIntoView({ block: 'nearest' }); else if (S.set.sortShot === 'new') { const h = document.querySelector('.home'); if (h) h.scrollTop = h.scrollHeight; } };
const act = {
  undo, retry: retrySave, go: d => go(d.v),
  async setup() { const p = $('#s-proj').value.trim(), w = $('#s-who').value.trim(); if (!p) { $('#s-proj').focus(); return toast('先填專案名稱'); } Object.assign(S.set, { project: p, projects: [...new Set([...S.set.projects, p])], recorder: w, recorders: w ? [...new Set([...S.set.recorders, w])] : S.set.recorders }); saveSet(); navigator.storage?.persist?.().catch(() => {}); startProj(); },
  demoShot() { act.open({ id: mineShots().find(s => s.photos.length > 3)?.id || mineShots()[0]?.id }); },
  demoDay() { const s = mineShots()[0]; if (s) act.openDir({ story: s.story, date: s.date }); else go('home'); },
  async demoReset(d, el) { if (!el.dataset.sure) { el.dataset.sure = '1'; el.textContent = '再按一次：你改過的都會清掉'; return; } flush(); await queue; dead = true; await S.demo.reset(); location.reload(); },
  mon(d) { if (S.over) closeOver(); openMon(d.id); },
  async monGet() { const h = S.sheet; h.st = 'busy'; h.dl = true; renderSheet(); const err = await scan.get(); if (S.sheet !== h) return; h.dl = false; if (err) { h.st = 'need'; h.err = err; return renderSheet(); } openMon(h.id); },
  monOn(d) { const r = S.sheet.rows[d.v]; r.on = !r.on; r.touched = true; renderSheet(); }, monAlt(d) { const r = S.sheet.rows[d.v]; r.v = r.alt[d.k]; r.on = r.touched = true; monMark(S.sheet); renderSheet(); }, monCam(d) { S.sheet.cam = d.v; monMark(S.sheet); renderSheet(); },
  monPut(d) {
    const h = S.sheet, s = shot(), l = h.rows.filter(r => r.on), cams = l.filter(r => r.f !== 'file' && !M.same(getVal({ l: 'cam', cam: h.cam, f: r.f }), r.v)), file = l.find(r => r.f === 'file');
    if (!d.v) { const ask = cams.filter(r => [h.cam, ...monSync(h, r)].some(n => M.needScope(s, S.takes, n, r.f, r.v))).map(r => r.f); if (ask.length) { h.ask = ask; return renderSheet(); } } else if (twice()) return;
    S.sheet = null; S.cam = h.cam;
    commit(`照片的 ${l.length} 項放進 ${h.cam} 機`, s.id, () => { for (const r of cams) M.setCamFields(s, [h.cam, ...monSync(h, r)], r.f, r.v, h.ask?.includes(r.f) ? d.v : 'all', S.takes); if (file) roll()[h.cam] = { card: file.v.card, clip: file.v.clip, day: M.localDate() }; }); renderSheet();
  },
  // 貼上：在 Goodnotes 圈選後拷貝，這裡直接貼
  async paste() {
    const sid = S.shotId; try { const out = []; for (const it of await navigator.clipboard.read()) { const t = it.types.find(x => /^image\//.test(x)); if (t) out.push(new File([await it.getType(t)], '貼上', { type: t })); } if (S.view !== 'shot' || S.shotId !== sid) return toast('已經換頁了，沒有貼上'); if (!out.length) return toast('剪貼簿裡沒有圖片。先在 Goodnotes 圈選、拷貝成圖片'); askPics(out); } catch (e) { toast(e?.name === 'NotAllowedError' ? '沒有貼上。再按一次，跳出「貼上」時點它' : '這台裝置不能直接貼圖，請用「＋」加照片'); }
  },
  picsOk(d) { const f = S.sheet.files; S.sheet = null; renderSheet(); addPhotos(f, d.v, null, d.cam); },
  laterOpen() { S.open.cam = true; render(); document.querySelector('details[data-open=cam]')?.scrollIntoView({ block: 'nearest' }); },
  unkAll() {
    const inSheet = !!S.sheet, cam = S.sheet?.t?.cam || S.cam, s = shot(), ids = laterLeft(s.cams.find(c => c.name === cam)).map(f => f.id); if (!ids.length) return;
    S.sheet = null; commit('機高、到主體、角度都沒量', s.id, () => { for (const id of ids) M.setCamFields(shot(), [cam], id, UNKNOWN, 'all', S.takes); }, { quiet: !!S.chain }); if (inSheet) after();
  },
  tryHere() { S.installed = true; render(); },
  open(d) { S.shotId = d.id; S.dir = dirOf(shot()); S.dirAt = Date.now(); S.cam = shot().cams[0].name; S.view = 'day'; go('shot'); toLast(); },
  openDir(d) { S.dir = { story: d.story, date: d.date }; S.dirAt = Date.now(); go('day'); },
  newDir() { S.sheet = { type: 'dir', story: '', date: M.localDate() }; renderSheet(); }, dirPick(d) { S.sheet.story = d.v; renderSheet(); },
  editDir() { S.sheet = { type: 'dir', ...S.dir, edit: M.dirKey(S.dir) }; renderSheet(); },
  dirOk() {
    const h = S.sheet, to = { story: M.normStory($('#dirStory').value), date: $('#dirDate').value || h.date }, k = M.dirKey(to); S.sheet = null;
    const row = () => S.docs.push({ k: `dir:${h.id ||= M.uid()}`, id: h.id, type: 'dir', project: S.set.project, ...to, createdAt: Date.now(), updatedAt: Date.now(), deletedAt: null });
    if (!h.edit) { if (!M.folders(mineShots(), docRows()).some(d => d.key === k)) commit(`新增 ${M.dirLabel(to)}`, [], row, { quiet: true }); return act.openDir(to); }
    if (h.edit === k) return render();
    const list = mineShots().filter(s => M.dirKey(s) === h.edit);
    commit(`改成 ${M.dirLabel(to)}`, list.map(s => s.id), () => { S.dir = to; list.forEach(s => Object.assign(s, to)); docRows().filter(d => M.dirKey(d) === h.edit).forEach(d => Object.assign(d, to)); });
  },
  delDir() { const k = S.sheet.edit; S.sheet = null; S.view = 'home'; commit('已刪除空的資料夾', [], () => docRows().filter(d => M.dirKey(d) === k).forEach(d => { d.deletedAt = Date.now(); })); },
  pickDir(d) { S.sheet.d = Number(d.v); renderSheet(); },
  flt(d) { S.flt.st = S.flt.st === d.v ? '' : d.v; render(); }, sort() { S.sheet = { type: 'sort' }; renderSheet(); },
  viewShot(d) { S.set.viewShot = d.v; saveSet(); render(); },
  goShot(d) { if (!d.id) return; const cam = S.cam; act.open(d); if (shot().cams.some(c => c.name === cam)) { S.cam = cam; render(); toLast(); } },
  copyCg(d) { commit(`照抄 ${d.v} 機的 CG 內容`, S.shotId, () => { const from = camOf(shot(), d.v).info, to = camOf(shot(), S.cam).info; for (const k of CG_FIELDS) if (filled(from[k])) to[k] = clone(from[k]); }); },
  inkTool(d) { if (d.v === 'erase' && S.ink.tool === 'erase' && !d.hold) d = { v: 'pen' }; S.ink.tool = d.v; inkPad?.tool(d.v); document.querySelectorAll('[data-act=inkTool]').forEach(x => x.classList.toggle('on', x.dataset.v === d.v)); },
  inkPen(d) { if (inkPad?.color(d.v)) return; S.ink.color = d.v; act.inkTool({ v: 'pen' }); document.querySelectorAll('[data-act=inkPen]').forEach(x => x.classList.toggle('on', x.dataset.v === d.v)); },
  inkRm() { inkPad?.removeSel(); }, inkBig() { openInk(camOf(shot(), S.cam)); }, inkMove(d) { const e = $('#over .stage'); e.scrollBy({ top: d.v * e.clientHeight * 0.7 }); },
  sortDo(d) { S.set[S.view === 'day' ? 'sortShot' : 'sortDir'] = d.v; S.sheet = null; saveSet(); render(); },
  newDoc() { flush(); const id = M.uid(); commit('新增備註文件', [], () => S.docs.push({ k: `doc:${id}`, id, type: 'doc', project: S.set.project, ...S.dir, title: '', text: '', by: S.set.recorder, createdAt: Date.now(), updatedAt: Date.now(), deletedAt: null }), { quiet: true }); act.openDoc({ id }); $('[data-doc="title"]').focus(); },
  openDoc(d) { S.docId = d.id; S.dir = dirOf(doc()); S.view = 'day'; go('doc'); },
  stamp() { const t = new Date(); commit('加一則', [], () => { const d = doc(); d.text = `${d.text ? `${d.text.replace(/\s+$/, '')}\n\n` : ''}${t.getMonth() + 1}/${t.getDate()} ${M.pad(t.getHours(), 2)}:${M.pad(t.getMinutes(), 2)} ${S.set.recorder || ''}：`; }, { quiet: true }); const el = $('textarea[data-doc]'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); el.scrollTop = el.scrollHeight; },
  delDoc() { flush(); const d = doc(); S.view = 'day'; commit(`已刪除備註「${d.title || '備註'}」`, [], () => { doc().deletedAt = Date.now(); }); },
  restoreDoc(d) { commit('已救回備註', [], () => { S.docs.find(x => x.id === d.id).deletedAt = null; }); },
  preset(d) { S.sheet = { type: 'preset', cam: d.cam, f: d.f }; renderSheet(); },
  presetDo(d) { const h = S.sheet, v = d.v || $('#other').value.trim(); if (!v) return act.cancel(); S.sheet = null; if (!camField[h.f].opts.includes(v)) { S.set.recents[h.f] = [...new Set([v, ...(S.set.recents[h.f] || [])])].slice(0, 12); saveSet(); } editPreset(`${h.cam} 機 ${v}`, c => { const x = c.cams.find(y => y.name === h.cam); if (x[h.f] !== v) { x[h.f] = v; (x.at ||= {})[h.f] = Date.now(); } }); },
  addPreset() { S.sheet = { type: 'addPreset' }; renderSheet(); }, addPresetDo(d) { S.sheet = null; editPreset(`加 ${d.v} 機`, c => { c.cams.push({ name: d.v }); c.cams.sort((a, b) => CAM_NAMES.indexOf(a.name) - CAM_NAMES.indexOf(b.name)); }); },
  rmPreset(d) { const cam = cfgOf().cams.find(x => x.name === d.cam); if (PRESET.some(k => filled(cam[k]))) toBin({ cfg: { project: S.set.project, cam: clone(cam) } }); editPreset(`已移除 ${d.cam} 機的設定，回收區可以救回`, c => { c.cams = c.cams.filter(x => x.name !== d.cam); }); },
  zoom() { S.sheet = { type: 'zoom' }; renderSheet(); }, zoomBy(d) { setZoom(Number(d.v) ? (S.set.zoom || 1) + Number(d.v) : 1); saveSet(); render(); },
  openTake(d) { const t = S.takes.find(x => x.id === d.id); act.open({ id: t.shotId }); S.sheet = { type: 'take', id: t.id }; renderSheet(); },
  newShot() {
    flush();
    const prev = (S.view === 'shot' && shot()) || [...mineShots()].sort((a, b) => b.createdAt - a.createdAt)[0] || null, here = S.view === 'shot' ? dirOf(shot()) : S.dir, today = M.localDate();
    // 集和場先帶這個資料夾裡最近的那一顆
    const near = S.view === 'shot' ? shot() : mineShots().filter(s => M.dirKey(s) === M.dirKey(here)).sort(M.byMade).pop() || (prev && here.story && M.normStory(prev.story) === here.story ? prev : null);
    // 跨夜拍攝、特地打開舊日期補記，都放原本那天；從昨天一直開著沒動，才預設今天。兩個都列出來讓人選
    const old = here.date < today, k = M.dirKey(here), last = Math.max(S.dirAt || 0, ...mineShots().filter(s => M.dirKey(s) === k).map(s => lastEdit(s, live(s.id))));
    S.sheet = { type: 'shot', dirs: old ? [here, { ...here, date: today }] : [here], d: old && Date.now() - last > NIGHT ? 1 : 0, ep: near ? near.ep : M.epFrom(here.story), scene: near?.scene || '', shotNo: '', prev, samePos: false, fresh: true };
    S.sheet.i = filled(S.sheet.scene) ? 'shotNo' : 'scene'; renderSheet();
  },
  editShot() { const s = shot(); S.sheet = { type: 'shot', edit: s.id, ep: s.ep, scene: s.scene, shotNo: s.shotNo, i: 'shotNo', fresh: true }; renderSheet(); },
  samePos() { S.sheet.samePos = !S.sheet.samePos; renderSheet(); },
  shotOk() {
    const h = S.sheet; S.sheet = null;
    if (h.edit) return commit('改場次和鏡號', h.edit, () => Object.assign(shot(), { ep: h.ep, scene: h.scene, shotNo: h.shotNo }));
    const to = h.dirs[h.d], s = M.newShot({ project: S.set.project, ...to, ep: h.ep, cfg: cfgOf(), scene: h.scene, shotNo: h.shotNo, recorder: S.set.recorder, device: S.set.device, prev: h.prev, samePos: h.samePos });
    commit(`新鏡頭 ${M.sceneLabel(s)}`, s.id, () => { S.shots.push(s); s.updatedAt++; for (const c of s.cams) if (roll()[c.name] && filled(roll()[c.name].clip)) roll()[c.name].carried = true; S.shotId = s.id; S.dir = to; S.cam = s.cams[0].name; S.view = 'shot'; });
    save({ kv: [place()] });
  },
  delShot() { const id = S.sheet.edit; S.sheet = null; const l = siblings(shot()), i = l.indexOf(shot()), near = l[i + 1] || l[i - 1], name = M.sceneLabel(shot()); S.dir = dirOf(shot()); S.view = 'day'; commit(`已刪除 ${name}`, id, () => { S.shots.find(s => s.id === id).deletedAt = Date.now(); }); if (near) { S.shotId = near.id; toCard(); } },
  cam(d) { S.cam = d.v; render(); }, addCam() { S.sheet = { type: 'addCam' }; renderSheet(); },
  addCamDo(d) { S.sheet = null; const from = shot().cams.find(c => c.name === S.cam); S.cam = d.v; commit(`加 ${d.v} 機`, S.shotId, () => shot().cams.push(M.addedCam(d.v, from, cfgOf()))); },
  rmCam() { const n = S.cam; if (live(S.shotId).some(t => t.cams[n])) return toast(`${n} 機已經有 Take，不能移除。這條沒錄的話，點下面的檔號設成沒錄。`); const old = camOf(shot(), n); if (old.ink || Object.keys(old.info).length || Object.keys(old.base).length) toBin({ why: 'cam', shot: clone(shot()), takes: clone(S.takes.filter(t => t.shotId === S.shotId)) }); commit(`移除 ${n} 機`, S.shotId, () => { const s = shot(); s.cams = s.cams.filter(c => c.name !== n); if (!s.cams.some(c => c.on)) s.cams[0].on = true; }); },
  field(d) { S.chain = null; if (d.l === 'take') return openField({ l: 'take', take: S.sheet.id, cam: d.cam, f: d.f }, { ...S.sheet, pd: null }); openField(d.l === 'shot' ? { l: 'shot', f: d.f } : { l: d.l, cam: S.cam, f: d.f }); },
  chain() { S.chain = { skip: new Set(), left: 0 }; nextChain(); },
  skip() { const t = S.sheet.t; for (const n of [t.cam || '', ...(S.sheet.sync || [])]) S.chain.skip.add(`${n}/${t.f}`); S.sheet = null; nextChain(); },
  missList() { S.sheet = { type: 'miss' }; renderSheet(); },
  ok() { finishField(fieldValue()); }, clear() { finishField(''); }, unk() { finishField(UNKNOWN); },
  opt(d) { const h = S.sheet; h.other = $('#other')?.value || ''; if (!h.f.multi) return finishField(d.v); const c = [].concat(h.sel || []); h.sel = c.includes(d.v) ? c.filter(x => x !== d.v) : [...c, d.v]; renderSheet(); },
  num(d) { const h = S.sheet; if (!h.range) return finishField(d.v); if (h.i) { h.b = d.v; return finishField(fieldValue()); } h.a = d.v; h.i = 1; h.fresh = true; renderSheet(); },
  range(d) { const h = S.sheet; h.range = !!d.v; h.i = h.range && filled(h.a) ? 1 : 0; h.fresh = true; renderSheet(); },
  slot(d) { const h = S.sheet; h.i = h.type === 'field' ? Number(d.v) : d.v; h.fresh = true; renderSheet(); }, key(d) { if (d.v) press(d.v); },
  scope(d) { if (twice()) return; const h = S.sheet; S.sheet = null; setField(h.t, h.f, h.value, d.v, h.sync); after(); },
  sync() { const h = S.sheet; h.other = $('#other')?.value ?? h.other; h.sync = h.sync.length ? [] : h.mates; h.touched = true; renderSheet(); },
  chip(d) { const f = shotField[d.f]; commit(`${f.short || f.label} ${d.v}`, S.shotId, () => { const F = camOf(shot(), S.cam).info; if (f.multi) { const c = F[d.f] || []; F[d.f] = c.includes(d.v) ? c.filter(x => x !== d.v) : [...c, d.v]; if (!F[d.f].length) delete F[d.f]; } else if (F[d.f] === d.v) delete F[d.f]; else F[d.f] = d.v; }, { quiet: true }); },
  quick(d) { commit(d.v, S.shotId, () => { const F = camOf(shot(), S.cam).info, c = words(F.remark); F.remark = (c.includes(d.v) ? c.filter(x => x !== d.v) : [...c, d.v]).join('、'); if (!F.remark) delete F.remark; }, { quiet: true }); },
  log(d) { flush(); log(d.k || 'take', d.r); },
  file(d) { openFile(d.cam); }, takeFile(d) { openFile(d.cam, S.sheet.id, null, S.sheet); },
  clip(d) { const h = S.sheet; h.clip = Math.max(1, Number(h.clip || 0) + Number(d.v)); h.i = 'clip'; h.fresh = true; renderSheet(); }, card() { const h = S.sheet; h.card = Number(h.card || 0) + 1; h.clip = 1; h.i = 'clip'; h.fresh = true; renderSheet(); },
  camOn(d) { const h = S.sheet, p = h.pend; S.sheet = null; commit(`${h.cam} 機`, S.shotId, () => { const c = shot().cams.find(x => x.name === h.cam); c.on = d.v !== 'off'; if (d.v === 'once') c.once = true; else delete c.once; }, { quiet: true }); renderSheet(); if (p && shot().cams.some(c => c.on && !c.once)) log(p.kind, p.result); },
  fileOk() { fileOk(); }, fileDo(d) { fileOk(d.v); },
  logNoFile() { const h = S.sheet; S.sheet = null; log(h.pend.kind, h.pend.result, true); },
  nextSlot() { const h = S.sheet, l = h.type === 'scanf' ? ['card', 'clip', 'to'] : h.type === 'file' ? ['card', 'clip'] : ['ep', 'scene', 'shotNo']; h.i = l[(l.indexOf(h.i) + 1) % l.length]; h.fresh = true; renderSheet(); },
  nextNo() { S.sheet = { type: 'no', a: M.upcomingNo(shot(), live(S.shotId)), fresh: true }; renderSheet(); },
  takeNo() { const t = S.takes.find(x => x.id === S.sheet.id); S.sheet = { type: 'no', take: t.id, a: t.no, fresh: true, back: S.sheet }; renderSheet(); },
  noOk() { const h = S.sheet, n = Number(h.a); if (!n) return toast('先填號碼'); S.sheet = h.back || null; commit(`Take 號碼 ${n}`, S.shotId, () => { if (h.take) S.takes.find(x => x.id === h.take).no = n; else if (n === M.nextTakeNo(live(S.shotId))) delete shot().nextNo; else shot().nextNo = n; }); renderSheet(); },
  addTakeCam(d) { const t = S.takes.find(x => x.id === S.sheet.id), near = live(t.shotId).filter(x => x.seq < t.seq && x.cams[d.cam]).pop(); commit(`補上 ${d.cam} 機`, S.shotId, () => { t.cams[d.cam] = { card: null, clip: null, result: Object.values(t.cams)[0]?.result || 'OK', diff: clone(near?.cams[d.cam].diff || {}) }; }); openFile(d.cam, t.id, null, S.sheet); },
  dropCam() { const h = S.sheet; if (!filled(S.takes.find(x => x.id === h.take).cams[h.cam].clip)) return act.dropDo({ v: '' }); S.sheet = { type: 'drop', take: h.take, cam: h.cam, back: h.back }; renderSheet(); },
  dropDo(d) { const h = S.sheet, t = S.takes.find(x => x.id === h.take), all = projTakes(), later = M.laterSameCard(all, t, h.cam); S.sheet = h.back; commit(`${takeName(t)} 拿掉 ${h.cam} 機`, [...new Set([t.shotId, ...(d.v ? later.map(x => x.shotId) : [])])], () => M.dropTakeCam(all, roll(), t, h.cam, !!d.v)); renderSheet(); },
  noDraw(d, el) { const o = S.over; if ((o.dirty || o.dk) && (o.pad.count() || o.had) && !o.sure) { S.over.sure = true; el.textContent = '確定不存？'; setTimeout(() => { if (S.over) { S.over.sure = false; el.textContent = '不存'; } }, 3000); return; } dropDraft(); closeOver(); },
  draftOpen: openDraft,
  renProj() { S.sheet = { type: 'renProj' }; renderSheet(); },
  async renProjOk() {
    const a = S.set.project, n = $('#other').value.trim(); if (!n || n === a) return act.cancel(); const join = S.set.projects.includes(n) || S.shots.some(s => s.project === n) || S.docs.some(d => d.project === n);
    if (join && S.sheet.join !== n) { S.sheet = { type: 'renProj', join: n, v: n }; return renderSheet(); }
    const list = S.shots.filter(s => s.project === a); list.forEach(s => { s.project = n; });
    S.set.project = n; S.set.projects = [...new Set(S.set.projects.map(p => (p === a ? n : p)))]; if (join) { M.bumpRoll(S.rolls.v[n] ||= {}, projTakes(n)); delete S.rolls.v[a]; } else if (S.rolls.v[a]) { S.rolls.v[n] = S.rolls.v[a]; delete S.rolls.v[a]; }
    const ds = S.docs.filter(d => d.project === a); ds.forEach(d => { d.project = n; }); if (S.projs.v[a]) { if (join) fillCfg(S.projs.v[n] ||= { cams: [] }, S.projs.v[a]); else S.projs.v[n] = S.projs.v[a]; delete S.projs.v[a]; }
    const bs = S.snaps.filter(x => x.cfg?.project === a); bs.forEach(x => { x.cfg.project = n; });
    S.undo = []; S.sheet = null; save({ shots: list, snapshots: bs, kv: [S.set, S.rolls, S.projs, ...ds, ...kit.rename(a, n), ...scan.rename(a, n)] }); render(); toast(join ? `已經併進「${n}」` : '改好了');
  },
  take(d) { S.sheet = { type: 'take', id: d.id }; renderSheet(); },
  res(d) { const t = S.takes.find(x => x.id === S.sheet.id); commit(`${takeName(t)} 改成 ${d.v}`, S.shotId, () => { t.cams[d.cam].result = d.v; }); },
  pickDiff(d) { S.sheet.pd = S.sheet.pd === d.cam ? null : d.cam; renderSheet(); },
  tag(d) { const t = S.takes.find(x => x.id === S.sheet.id); commit(d.v, S.shotId, () => { t.tags = t.tags.includes(d.v) ? t.tags.filter(x => x !== d.v) : [...t.tags, d.v]; }, { quiet: true }); },
  delTake() { const t = S.takes.find(x => x.id === S.sheet.id); S.sheet = null; commit(`已刪除 ${takeName(t)}，檔號照常往下走`, S.shotId, () => { t.deletedAt = Date.now(); }); },
  who() { S.sheet = { type: 'who' }; renderSheet(); }, whoYes() { S.askWho = false; bars(); },
  setWho(d) { const n = d.v || $('#other').value.trim(); if (!n) return; S.set.recorder = n; S.set.recorders = [...new Set([...S.set.recorders, n])]; S.askWho = false; S.sheet = null; saveSet(); render(); },
  newProj() { S.sheet = { type: 'proj' }; renderSheet(); }, addProj() { const n = $('#other').value.trim(); if (n) act.proj({ v: n }); },
  proj(d) { S.set.project = d.v; S.set.projects = [...new Set([...S.set.projects, d.v])]; S.undo = []; S.sheet = null; saveSet(); startProj(); }, theme(d) { S.set.theme = d.v; saveSet(); render(); },
  photo(d) { openPhoto(d.id); }, closeOver, phKind(d) { const id = S.over.id; commit('照片分類', S.shotId, () => { shot().photos.find(p => p.id === id).kind = d.v; }, { quiet: true }); showPhoto(); },
  phCam(d) { const id = S.over.id; commit(d.v ? `${d.v} 機的照片` : '共用的照片', S.shotId, () => { const p = shot().photos.find(x => x.id === id); if (d.v) p.cam = d.v; else delete p.cam; }, { quiet: true }); showPhoto(); },
  delPhoto() { const id = S.over.id; closeOver(); commit('已刪除照片', S.shotId, () => { shot().photos.find(p => p.id === id).deletedAt = Date.now(); }); },
  draw() { openDraw(S.over.id); }, sketch(d) { openDraw(null, d.k || 'note'); }, saveDraw,
  // 再點一次同一個就是不放了
  stampPick(d) { const i = Number(d.i); armStamp(S.over.armed === i ? -1 : i); }, dupSel() { S.over.pad.dup(); }, okSel() { S.over.pad.drop(); }, ...kit.acts,
  tool(d) { if (d.v === 'erase' && S.over.tool === 'erase' && !d.hold) d = { v: 'pen' }; S.over.tool = d.v; S.over.pad.tool(d.v); stampUI(); },
  rmSel() { S.over.pad.removeSel(); },
  pen(d, el) { if (S.over.pad.color(d.v)) return; act.tool({ v: 'pen' }); document.querySelectorAll('.pen').forEach(x => x.classList.toggle('on', x === el)); }, thick(d, el) { S.over.pad.size(el.classList.toggle('on') ? 2.6 : 1); }, penUndo() { S.over.pad.undo(); }, penRedo() { S.over.pad.redo(); },
  mkBackup(d) { mkBackup(d.v, Number(d.lost || 0)); }, share, bkReset() { S.backup = null; render(); }, rsReset() { nextFile(false); }, into(d) { S.restore.into[d.p] = d.v; compareNow(); render(); },
  pickNew() { const r = S.restore; for (const d of r.cmp.differ) { const newer = lastEdit(d.shot, d.takes) > lastEdit(d.mine, d.mineTakes) && !(d.shot.deletedAt && !d.mine.deletedAt); r.pick[d.shot.id] = !newer ? '' : absorbed(d.mine, S.shots) ? '1' : freed(d.mine, d.shot).length ? 'm' : '1'; } /* 會把合好的拆開的，改成逐項比對 */ for (const d of r.cmp.docs.differ) r.pick[d.doc.id] = d.doc.updatedAt > d.mine.updatedAt ? '1' : ''; render(); }, pick(d) { S.restore.pick[d.id] = d.v; render(); }, doRestore,
  restoreShot(d) { commit('已救回鏡頭', d.id, () => { const s = shotOf(d.id); s.deletedAt = null; delete s.mergedInto; M.bumpRoll(roll(), projTakes()); }); warnDup(); },
  restoreTake(d) { const t = S.takes.find(x => x.id === d.id); commit('已救回 Take', t.shotId, () => {
    delete t.undone; t.deletedAt = null; const s = shotOf(t.shotId), p = s.project;
    // 那台機後來移除了：連同當時的設定一起加回來，檔案才不會漏
    for (const n of Object.keys(t.cams)) if (!s.cams.some(c => c.name === n)) s.cams.push(clone(S.snaps.filter(x => x.why === 'cam' && x.shot.id === s.id).map(x => x.shot.cams.find(c => c.name === n)).filter(Boolean).pop() || M.newCam(n)));
    M.bumpRoll(S.rolls.v[p] ||= {}, projTakes(p)); }); warnDup(); },
  restorePhoto(d) { commit('已救回照片', d.s, () => { S.shots.find(s => s.id === d.s).photos.find(p => p.id === d.id).deletedAt = null; }); },
  unbin(d) {
    const x = S.snaps.find(s => s.id === d.id), t = x.txt;
    if (t) return commit('文字', t.shotId, () => { const [o, k] = txtHost(t), now = o[k] || ''; o[k] = !now || t.text.includes(now) ? t.text : `${now}\n${t.text}`; });
    if (x.inkb) {
      const { shotId, cam, ink } = x.inkb, c = shotOf(shotId).cams.find(k => k.name === cam); if (!c) return toast(`${cam} 機已經移除，先加回來再救`);
      return commit('已救回手寫備註', shotId, () => { const o = c.ink; c.ink = o ? { ...o, h: Math.min(MAXH, o.h + ink.h), strokes: [...o.strokes, ...ink.strokes.map(s => ({ ...s, pts: s.pts.map(([a, b]) => [a, Math.round((b + o.h) * 10) / 10]) }))] } : ink; });
    }
    commit('已救回攝影機設定', [], () => { const c = S.projs.v[x.cfg.project] ||= { cams: [] }, y = c.cams.find(z => z.name === x.cfg.cam.name); if (!y) c.cams.push(clone(x.cfg.cam)); else for (const k of PRESET) if (!filled(y[k])) y[k] = x.cfg.cam[k]; c.cams.sort((a, b) => CAM_NAMES.indexOf(a.name) - CAM_NAMES.indexOf(b.name)); c.updatedAt = Date.now(); });
  },
  async restoreSnap(d) {
    const x = S.snaps.find(s => s.id === d.id);
    if (x.doc) try { await queue; const m = S.docs.find(y => y.id === x.doc.id); await DB.write({ kv: [{ ...x.doc, project: m.project }], snapshots: [{ id: M.uid(), at: Date.now(), doc: clone(m) }] }, { snapshots: [x.id] }); S.undo = []; await loadAll(); render(); return toast('換回來了'); } catch { return toast('沒有成功，資料沒有動'); }
    const cur = S.takes.filter(t => t.shotId === x.shot.id), n = { id: M.uid(), at: Date.now(), shot: clone(S.shots.find(s => s.id === x.shot.id)), takes: clone(cur) }; try { await queue; const p = n.shot.project, rolls = clone(S.rolls); x.shot = { ...x.shot, project: p }; const free = freed(n.shot, x.shot); M.bumpRoll(rolls.v[p] ||= {}, [...projTakes(p).filter(t => t.shotId !== x.shot.id), ...x.takes.filter(t => !t.deletedAt), ...S.takes.filter(t => !t.deletedAt && free.some(s => s.id === t.shotId))]); await DB.write({ shots: [x.shot, ...free], takes: x.takes, snapshots: [n], kv: [rolls] }, { snapshots: [x.id], takes: cur.filter(t => !x.takes.some(y => y.id === t.id)).map(t => t.id) }); S.undo = []; await loadAll(); render(); toast(free.length ? `換回來了，合進去的 ${free.length} 張也放回清單` : '換回來了'); } catch { toast('沒有成功，資料沒有動'); } },
  cancel() { const h = S.sheet; if (h?.type === 'mon' && h.st === 'busy' && !h.dl) scan.stop(); if (h?.pend) setTimeout(() => toast('這一條還沒有記'), 0); if (h?.type === 'take') flush(); if (S.chain) S.chain = null; S.sheet = h?.ask ? { ...h, ask: 0 } : h?.back || null; render(); },
  // 點旁邊的空白：已經打的不會不見
  close() { const h = S.sheet; if (h.type === 'field') { const v = fieldValue(), c = getVal(h.t); if (JSON.stringify(v || '') !== JSON.stringify(c || '') && filled(v)) { S.chain = null; return finishField(v); } } if (h.type === 'file' && !h.pend && !h.ask && !h.fresh && filled(h.clip) && filled(h.card)) return fileOk(); act.cancel(); },
  mkXls(d) { mkXls(d.v); }, xlsReset() { S.xls = null; render(); },
  pair(d) { S.pair = { a: d.a, b: d.b, picks: {} }; go('pair'); }, pairPick(d) { S.pair.picks[d.k] = d.v; render(); },
  pairRest(d) { const p = pairPlan(); while (undecided(p, S.pair.picks).length) for (const i of undecided(p, S.pair.picks)) S.pair.picks[i.key] = d.v; render(); },
  apart(d) { S.apart.v = [...new Set([...S.apart.v, pairKey({ id: d.a }, { id: d.b })])]; save({ kv: [S.apart] }); render(); toast('兩張都留著'); },
  pairDo() {
    const p = pairPlan(); if (!p || undecided(p, S.pair.picks).length) return;
    const out = applyMerge(p, S.pair.picks, Date.now(), S.set.device), { a, b } = p, by = new Map(out.takes.map(t => [t.id, t]));
    toBin({ why: 'merge', shot: clone(a), takes: clone(S.takes.filter(t => t.shotId === a.id)) }); S.view = 'merge';
    commit(`${M.sceneLabel(a)} 合成一張`, [a.id, b.id], () => {
      S.shots[S.shots.indexOf(a)] = out.shot; const had = new Set(S.takes.map(t => t.id));
      S.takes = [...S.takes.map(t => by.get(t.id) || t), ...out.takes.filter(t => !had.has(t.id))];
      Object.assign(shotOf(b.id), { deletedAt: Date.now(), mergedInto: a.id }); M.bumpRoll(roll(), projTakes());
    });
  },
  update() { S.update.postMessage('go'); },
};
const scan = scanUi({ S, $, esc, toast, render, renderSheet, persist, save, commit, top, go, act, sheets, head, keypad, projTakes, roll, cfgOf, paintLater, undoBtn });
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  // iPad 點按鈕時文字框不會自己結束；先收好文字，復原才不會把別的動作一起帶走
  const ae = document.activeElement; if (ae?._b && ae !== el) ae.blur();
  S.set.lastActive = Date.now(); if (el.dataset.act !== 'log') lastLog = 0; // 中間做過別的事就不算連點
  act[el.dataset.act]?.(el.dataset, el);
});

/* ---------- 頁面縮放 ---------- */
// 放大後版面會重排，不會跑出畫面外。寬度用縮放後的來算，所以斷點用 class，不用 media query。
// iPadOS 26 分割畫面或縮成視窗時，系統的三個點會蓋在網頁左上角，也沒有告訴網頁位置。所以判斷沒有佔滿螢幕，就把第一列往右讓
function inWindow() {
  if (!(S.demo || navigator.standalone) || !/iPad/.test(navigator.userAgent) && !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return false;
  const a = Math.min(screen.width, screen.height), b = Math.max(screen.width, screen.height), w = innerWidth, h = innerHeight;
  return !((Math.abs(w - a) < 3 && h > b * .85) || (Math.abs(w - b) < 3 && h > a * .8));
}
function applyZoom() {
  const z = S.set.zoom || 1, el = document.documentElement, w = innerWidth / z;
  el.style.setProperty('--z', z);
  el.classList.toggle('win', inWindow());
  for (const [c, on] of [['w900', w <= 900], ['w680', w <= 680], ['w700', w <= 700], ['h760', innerHeight / z <= 760], ['h560', innerHeight / z <= 560], ['h460', innerHeight / z <= 460]]) el.classList.toggle(c, on);
}
function setZoom(v) { const z = Math.min(1.6, Math.max(0.5, Math.round(v * 20) / 20)); if (z === (S.set.zoom || 1)) return; S.set.zoom = z; applyZoom(); toast(`${Math.round(z * 100)}%`); }
let pinch = null;
const gap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
document.addEventListener('touchstart', e => { pinch = null; if (e.touches.length === 2 && !S.over && !inkPad?.busy() && ![...e.touches].some(t => t.touchType === 'stylus')) pinch = { d: gap(e.touches), z: S.set.zoom || 1 }; }, { passive: true });
document.addEventListener('touchmove', e => { if (!pinch || e.touches.length !== 2) return; e.preventDefault(); setZoom(pinch.z * gap(e.touches) / pinch.d); }, { passive: false });
for (const ev of ['touchend', 'touchcancel']) document.addEventListener(ev, e => { if (pinch && e.touches.length < 2) { pinch = null; saveSet(); } });
document.addEventListener('gesturestart', e => e.preventDefault()); // 不用 Safari 自己的放大
addEventListener('resize', applyZoom);

/* ---------- 啟動 ---------- */
async function loadAll() {
  const [shots, takes, snaps, kv] = await Promise.all([DB.all('shots'), DB.all('takes'), DB.all('snapshots'), DB.all('kv')]);
  shots.forEach(M.upShot); snaps.forEach(M.upSnap); kv.filter(x => /^(dir|doc):/.test(x.k)).forEach(M.upDoc);
  Object.assign(S, { shots, takes, snaps });
  S.drafts = kv.filter(x => x.k.startsWith('draft:'));
  scan.load(kv); kit.load(kv);
  S.docs = kv.filter(x => x.k.startsWith('dir:') || x.k.startsWith('doc:'));
  for (const x of kv) { if (x.k === 'projs') { S.projs = x; for (const p of Object.keys(x.v)) x.v[p] = M.fixCfg(x.v[p]); } if (x.k === 'settings') S.set = { ...S.set, ...x }; if (x.k === 'apart') S.apart = x; if (x.k === 'rolls') S.rolls = x; if (x.k === 'backed') S.backed = x; }
  // 有鏡頭的專案一定要在清單上，不然會找不到
  S.set.projects = [...new Set([...S.set.projects, ...shots.filter(s => !s.deletedAt).map(s => s.project), ...S.docs.filter(d => !d.deletedAt).map(d => d.project)])];
  const was = kv.find(x => x.k === 'place'), at = was?.id; if (was?.dir) M.upDoc(was.dir); const on = d => d === M.localDate() || Date.now() - (was?.t || 0) < NIGHT; // 過午夜重開，還是回到原本那裡
  S.dirAt ||= was?.t || 0;
  if (!S.shotId && shots.some(s => s.id === at && !s.deletedAt && on(s.date) && s.project === S.set.project)) { S.shotId = at; S.view = 'shot'; S.dir = dirOf(shot()); }
  else if (!S.dir && was?.dir && was.project === S.set.project && on(was.dir.date) && ['shot', 'day', 'doc'].includes(was.view)) { S.dir = was.dir; S.view = 'day'; }
}
function pause() { flush(); S.set.lastActive ||= Date.now(); save({ kv: [S.set, place()] }); }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') return pause();
  if (S.set.project && (Date.now() - S.set.lastActive > 30 * 60000)) S.askWho = true;
  S.set.lastActive = Date.now(); bars();
});
addEventListener('pagehide', pause);

// 同時開兩個視窗會互相蓋掉，所以只讓一個視窗能記。
function oneWindow() {
  if (!navigator.locks) return Promise.resolve();
  const lost = () => { dead = true; document.body.innerHTML = '<section class="setup"><h1>特效場記已經在另一個視窗開著</h1><p>為了不讓兩邊的紀錄互相蓋掉，一次只能用一個視窗。</p><button class="btn pri" id="here">改在這裡用</button></section>'; $('#here').onclick = () => { sessionStorage.setItem('steal', '1'); location.reload(); }; };
  const steal = sessionStorage.getItem('steal'); sessionStorage.removeItem('steal');
  return new Promise(ok => {
    navigator.locks.request('vfx-log', steal ? { steal: true } : { ifAvailable: true }, l => { if (!l) { lost(); return; } ok(); return new Promise(() => {}); }).catch(lost);
  });
}
async function setupOffline() {
  if (S.trial || S.demo || !('serviceWorker' in navigator)) { S.offline = S.demo ? '示範版不能離線使用。' : '試用版不能離線使用。'; return; }
  S.offline = '正在準備離線檔案，完成前不要斷網。';
  try {
    const reg = await navigator.serviceWorker.register('sw.js');
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && S.update) location.reload(); });
    const watch = w => w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller && had) { S.update = w; bars(); } });
    if (reg.waiting && had) { S.update = reg.waiting; bars(); }
    reg.addEventListener('updatefound', () => watch(reg.installing));
    await navigator.serviceWorker.ready;
    const persisted = await navigator.storage?.persisted?.().catch(() => false);
    S.offline = `可以離線使用。${persisted ? '系統已同意長期保留資料。' : ''}`;
    if (!had && !$('#toast').innerHTML) toast('離線檔案準備好了，斷網也能開');
  } catch { S.offline = navigator.onLine ? '離線檔案沒有準備好，請連網後重開一次。' : '目前離線中。'; }
  if (S.view === 'more') render();
}
(async () => {
  S.trial = !!window.claude?.use;
  const ios = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (new URLSearchParams(location.search).has('demo')) { S.demo = await import('./demo.js'); document.title = '特效場記（示範版）'; $('link[rel=manifest]')?.remove(); $('meta[name=apple-mobile-web-app-title]').content = '場記示範'; }
  S.installed = S.trial || S.demo || !ios || navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (!S.trial && !S.demo) try { await oneWindow(); } catch { /* 不支援就照常 */ }
  if (S.trial || S.demo) try { await DB.open(S.demo?.NAME); } catch { DB.useMemory(); }
  if (S.demo) try { if (!(await DB.get('kv', 'settings'))) await S.demo.fill(); } catch { DB.useMemory(); await S.demo.fill(); } // 瀏覽器不給存，就放在記憶體
  try { if (!S.trial && !S.demo) await DB.open(); await loadAll(); if (S.demo) S.view = 'demo'; } catch (e) { $('#view').innerHTML = `<section class="setup"><h1>打不開資料</h1><p>${esc(e?.message || e)}</p><p>不要刪除圖示，資料可能還在。先重開一次 iPad，再打開這個工具。</p></section>`; return; }
  if (!S.set.device) { S.set.device = M.uid(); saveSet(); }
  if (S.set.project && S.set.lastActive && Date.now() - S.set.lastActive > 30 * 60000) S.askWho = true;
  S.set.lastActive = Date.now();
  render(); toLast(); if (S.view === 'day') toCard(); setupOffline();
})();
