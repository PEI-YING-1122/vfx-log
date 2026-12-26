import { CAM_FIELDS, SHOT_FIELDS, PHOTO_KINDS, TAKE_KINDS, RESULTS, CAM_NAMES, QUICK, UNKNOWN, PRESET, STATUS, camField, shotField } from './fields.js';
import * as M from './model.js';
import * as DB from './db.js';
import { makeBackup, readBackup, compareBackup, backupName } from './backup.js';
import { fromFile, fromCanvas, makeThumb, loadImg, annotator } from './images.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const { filled, clone } = M;

const S = {
  set: { k: 'settings', project: '', projects: [], recorder: '', recorders: [], device: '', theme: 'dark', zoom: 1, sortDir: 'new', sortShot: 'new', recents: {}, lastActive: 0 },
  rolls: { k: 'rolls', v: {} }, backed: { k: 'backed', v: {}, at: 0 }, projs: { k: 'projs', v: {} },
  shots: [], takes: [], snaps: [], docs: [], view: 'home', shotId: null, dir: null, docId: null, flt: { q: '', st: '' }, cam: 'A', open: {}, sheet: null, chain: null, over: null, undo: [],
  drafts: [], saving: 0, saveErr: '', askWho: false, offline: '', update: null, trial: false, installed: true, backup: null, restore: null,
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
const dirOf = x => ({ ep: M.normEp(x.ep), date: x.date || '' });
const cfgOf = () => S.projs.v[S.set.project] || null;

/* ---------- 存檔 ---------- */
let queue = Promise.resolve();
let dead = false; // 另一個視窗接手後，這裡不可以再寫
function persist(put, del) {
  if (dead) return Promise.resolve();
  const data = Object.fromEntries(Object.entries(put).map(([k, rows]) => [k, rows.map(r => (k === 'photos' ? r : clone(r)))]));
  S.saving++; status();
  const p = queue.then(() => DB.write(data, del));
  queue = p.catch(() => {});
  return p.then(() => { S.saving--; status(); }, e => { S.saving--; S.saveErr = e?.name === 'QuotaExceededError' ? 'iPad 空間不足' : (e?.message || '寫入失敗'); bars(); throw e; });
}
const save = (put, del) => persist(put, del).catch(() => {});
async function retrySave() {
  try { await persist({ shots: S.shots, takes: S.takes, snapshots: S.snaps, kv: [S.set, S.rolls, S.backed, S.projs, ...S.docs] }); S.saveErr = ''; bars(); toast('都存好了'); } catch { toast('還是存不進去。先匯出備份，再清出空間。'); }
}
const saveSet = () => save({ kv: [S.set] });

// 所有改動都走這裡：改之前留底，可以復原；只寫有變的資料。
function snap(id) { const ids = [].concat(id); return { ids, shots: ids.map(i => clone(S.shots.find(s => s.id === i) || null)), takes: clone(S.takes.filter(t => ids.includes(t.shotId))), rolls: clone(S.rolls), docs: clone(S.docs), projs: clone(S.projs), dir: S.dir }; }
function diffSave(before) {
  const now = Date.now(), put = {};
  const sh = before.ids.map((id, i) => [S.shots.find(s => s.id === id), before.shots[i]]).filter(([n, o]) => n && JSON.stringify(n) !== JSON.stringify(o)).map(([n]) => n);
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
const busy = () => { const a = document.activeElement; return (touching && Date.now() - touching < 5000) || (S.sheet && S.sheet.type !== 'take') || a?.tagName === 'TEXTAREA' || (a?.tagName === 'INPUT' && a.type !== 'file'); };
function paintLater() { clearTimeout(paintT); if (!S.stale) return; if (busy()) paintT = setTimeout(paintLater, 250); else render(); }
function commit(label, id, fn, { quiet = false, soft = false } = {}) {
  const before = snap(id);
  const r = fn();
  if (!diffSave(before)) return r;
  pushUndo({ label, before });
  if (soft) { S.stale = true; paintLater(); } else render();
  if (quiet) $('#toast').innerHTML = ''; else toast(label);
  return r;
}
const pushUndo = u => { S.undo.push(u); if (S.undo.length > 60) S.undo.shift(); document.querySelectorAll('[data-act=undo]').forEach(b => { b.disabled = false; }); };
// 回收區裡的一筆：doc 備註文件、txt 場記表裡的文字、cfg 攝影機設定、shot 整張舊版
const toBin = x => { const r = { id: M.uid(), at: Date.now(), ...x }; S.snaps.push(r); save({ snapshots: [r] }); };
const txtNow = t => { const s = S.shots.find(x => x.id === t.shotId); return !s || s.deletedAt || (t.takeId && !S.takes.some(x => x.id === t.takeId)) ? null : (t.takeId ? S.takes.find(x => x.id === t.takeId)?.note : s.fields[t.f]) || ''; };
// 已經拿回來的就不用再列
const inBin = x => (x.txt ? txtNow(x.txt) !== null && !txtNow(x.txt).includes(x.txt.text) : x.cfg ? S.set.projects.includes(x.cfg.project) && PRESET.some(k => filled(x.cfg.cam[k]) && !filled(S.projs.v[x.cfg.project]?.cams.find(c => c.name === x.cfg.cam.name)?.[k])) : true);
function undo() {
  const u = S.undo.pop(); if (!u) return;
  const b = u.before, cur = snap(b.ids), now = Date.now();
  if (u.label === '文字') b.ids.forEach((shotId, i) => {
    const lost = (t, a, z) => { if (a && !(z || '').includes(a) && !S.snaps.some(x => x.txt?.shotId === shotId && x.txt.f === t.f && x.txt.takeId === t.takeId && x.txt.text.includes(a))) toBin({ txt: { shotId, ...t, text: a } }); };
    const s = cur.shots[i], o = b.shots[i]; if (!s || !o) return;
    for (const f of SHOT_FIELDS) if (f.type === 'note') lost({ f: f.id }, s.fields[f.id], o.fields[f.id]);
    for (const t of cur.takes) if (t.shotId === shotId) lost({ takeId: t.id }, t.note, b.takes.find(x => x.id === t.id)?.note);
  });
  b.ids.forEach((id, i) => {
    const k = S.shots.findIndex(s => s.id === id), was = b.shots[i], cs = S.shots[k];
    if (!was) { cs.deletedAt = now; return; }
    // 復原掉的照片和手寫也留在回收區
    for (const p of cs.photos) if (!was.photos.some(x => x.id === p.id)) was.photos.push({ ...p, deletedAt: p.deletedAt || now });
    S.shots[k] = was;
  });
  const old = new Map(b.takes.map(t => [t.id, t]));
  S.takes = S.takes.map(t => (!b.ids.includes(t.shotId) ? t : old.get(t.id) || { ...t, deletedAt: t.deletedAt || now }));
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
  S.sheet = null; S.chain = null; render(); toast(`已復原：${u.label}`);
}

// 提示只給看，不能按，也不擋按鈕。復原固定在右上角。
let toastT;
function toast(msg) {
  const el = $('#toast');
  el.innerHTML = `<div class="tin">${esc(msg)}</div>`;
  clearTimeout(toastT); toastT = setTimeout(() => { el.innerHTML = ''; }, 3500);
}

/* ---------- 頂端提示 ---------- */
function status() { const el = $('#st'); if (el) el.textContent = S.saveErr ? '沒存進去' : S.saving || noteT ? '存檔中…' : '已存在這台 iPad'; }
function bars() {
  const b = [];
  if (S.saveErr) b.push(`<div class="bar bad"><span><b>剛才的紀錄沒有存進去。</b>${esc(S.saveErr)}。不要關閉工具。</span><button data-act="retry">再存一次</button><button data-act="go" data-v="backup">先匯出備份</button></div>`);
  if (S.trial) b.push('<div class="bar"><span>試用版：可以操作和計時，但不能離線，資料不保證保留。不要記正式資料。</span></div>');
  if (S.askWho) b.push(`<div class="bar"><span>現在還是 <b>${esc(S.set.recorder || '未填')}</b> 在記嗎？</span><button data-act="whoYes">是</button><button data-act="who">換人</button></div>`);
  if (S.drafts.length && !S.over) b.push(`<div class="bar"><span>有 ${S.drafts.length} 張手寫還沒存完。</span><button data-act="draftOpen">打開</button></div>`);
  if (S.update) b.push('<div class="bar"><span>有新版本，手上的紀錄不受影響。</span><button data-act="update">更新</button></div>');
  $('#bars').innerHTML = b.join('');
  status();
}

/* ---------- 畫面 ---------- */
const photoOf = (s, k) => s.photos.filter(p => !p.deletedAt && (!k || p.kind === k));
const thumb = (p, cls = '') => `<img class="${cls}" data-ph="${p.id}" alt="${esc(PHOTO_KINDS.find(k => k.id === p.kind)?.label || '照片')}">`;
const resCls = r => ({ OK: 'ok', Keep: 'keep', NG: 'ng' }[r] || '');
const unBacked = day => S.shots.filter(s => s.project === S.set.project && (!day || s.date === day) && !(S.backed.v[s.id] >= Math.max(s.updatedAt, ...S.takes.filter(t => t.shotId === s.id).map(t => t.updatedAt)))).length + docRows().filter(d => d.type === 'doc' && (!day || d.date === day) && !(S.backed.v[d.id] >= d.updatedAt)).length + (!day && cfgOf()?.updatedAt > (S.backed.v[`proj:${S.set.project}`] || 0) ? 1 : 0);

function render() {
  S.stale = false; applyZoom();
  const keep = {}; document.querySelectorAll('[data-scroll]').forEach(e => { keep[e.dataset.scroll] = e.scrollTop; });
  document.documentElement.dataset.theme = S.set.theme;
  $('#view').innerHTML = !S.set.project && S.view !== 'backup' ? vSetup() : S.view === 'shot' && shot() ? vShot() : S.view === 'backup' ? vBackup() : S.view === 'more' ? vMore() : S.view === 'projects' ? vProjects() : S.view === 'cams' ? vCams() : S.view === 'day' && S.dir ? vDay() : S.view === 'doc' && doc() ? vDoc() : vHome();
  document.querySelectorAll('[data-scroll]').forEach(e => { e.scrollTop = keep[e.dataset.scroll] || 0; });
  bars(); renderSheet(); fillImgs(); status();
}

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
const undoBtn = () => `<button class="btn ic" data-act="undo" ${S.undo.length ? '' : 'disabled'} aria-label="復原上一步">↶ 復原</button>`;

const dups = () => M.duplicateFiles(S.shots.filter(s => s.project === S.set.project), S.takes);
const dupBox = list => list.map(d => `<div class="warn"><b>檔號重複：${esc(d.file)}</b> 出現在 <button class="lnk" data-act="openTake" data-id="${d.a.take.id}">${esc(M.sceneLabel(d.a.shot))} ${esc(takeName(d.a.take))}</button> 和 <button class="lnk" data-act="openTake" data-id="${d.b.take.id}">${esc(M.sceneLabel(d.b.shot))} ${esc(takeName(d.b.take))}</button></div>`).join('');
const SORT_DIR = { new: '日期新的在上', old: '日期舊的在上', ep: '照集數' }, SORT_SHOT = { new: '最新建立的在上', scene: '照場次、鏡號', status: '待補的在上' };
const statusCache = () => { const by = Map.groupBy ? Map.groupBy(S.takes, t => t.shotId) : S.takes.reduce((m, t) => m.set(t.shotId, [...(m.get(t.shotId) || []), t]), new Map()), m = new Map(); return s => { if (!m.has(s.id)) m.set(s.id, M.shotStatus(s, by.get(s.id) || [])); return m.get(s.id); }; };
const dayName = d => `${d.date === M.localDate() ? '今天' : d.date ? `週${'日一二三四五六'[new Date(`${d.date}T12:00`).getDay()]}` : ''}`;
const docCard = d => `<button class="doc" data-act="openDoc" data-id="${d.id}"><b>${esc(d.title || '備註')}</b><span>${esc((d.text || '還沒有內容').slice(0, 90))}</span><small>${esc(hm(d.updatedAt))}</small></button>`;
// 找東西的那一列。打字時只重畫下面的結果，輸入框不會跳掉。
function finder(shots, st) {
  const n = k => shots.filter(s => st(s) === k).length;
  return `<div class="find"><input id="q" type="search" autocomplete="off" placeholder="找場次、檔號、備註…" aria-label="搜尋" value="${esc(S.flt.q)}"><div class="chips">${[['', '全部'], ...STATUS].map(([k, l]) => `<button class="chip ${S.flt.st === k ? 'on' : ''}" aria-pressed="${S.flt.st === k}" data-act="flt" data-v="${k}">${l} ${k ? n(k) : shots.length}</button>`).join('')}<button class="chip sort" data-act="sort">排列：${S.view === 'day' ? SORT_SHOT[S.set.sortShot] : SORT_DIR[S.set.sortDir]}</button></div></div>`;
}
function results() {
  const day = S.view === 'day', st = statusCache(), { q, st: want } = S.flt, k = day && M.dirKey(S.dir);
  const all = mineShots().filter(s => !day || M.dirKey(s) === k), rows = docRows().filter(d => !day || M.dirKey(d) === k);
  const hit = all.filter(s => (!want || st(s) === want) && (!q.trim() || M.shotMatches(s, S.takes, q))), dh = want ? [] : rows.filter(d => d.type === 'doc' && (!q.trim() || M.docMatches(d, q)));
  const cards = l => (l.length ? `<div class="cards">${M.sortShots(l, S.set.sortShot, st).map(card).join('')}</div>` : ''), docs = l => (l.length ? `<div class="docs">${l.map(docCard).join('')}</div>` : '');
  const none = '<p class="empty sm">沒有符合的。</p>';
  if (day) {
    if (!all.length && !rows.some(d => d.type === 'doc')) return '<div class="empty"><h1>還沒有場記表</h1><p>每顆特效鏡頭開一張。按下面的「新鏡頭」，填場次和鏡號就能開始記 Take。</p></div>';
    return `${dh.length ? `<h2>備註文件</h2>${docs(dh)}` : ''}${hit.length ? `<h2>場記表</h2>${cards(hit)}` : ''}${hit.length + dh.length ? '' : none}`;
  }
  const list = M.sortFolders(M.folders(want || q.trim() ? hit : all, want || q.trim() ? dh : rows), S.set.sortDir);
  if (!list.length) return want || q.trim() ? none : '<div class="empty"><h1>先開一個集數／日期</h1><p>按下面的按鈕，填集數，日期會自動帶今天。同一天的場記表和備註都放在裡面。</p></div>';
  if (want || q.trim()) return list.map(d => `<h2>${esc(M.dirLabel(d))}</h2>${docs(d.docs)}${cards(d.shots)}`).join('');
  return `<div class="dirs">${list.map(d => { const bad = d.shots.filter(s => st(s) !== 'done').length; return `<button class="dir" data-act="openDir" data-ep="${esc(d.ep)}" data-date="${esc(d.date)}"><b>${esc(M.epLabel(d.ep) || '沒有集數')}</b><span class="dt">${esc(d.date || '沒有日期')}　${dayName(d)}</span><span>${d.shots.length} 張場記表${d.docs.length ? `，${d.docs.length} 份備註` : ''}</span>${bad ? `<i class="need">${bad} 張未齊</i>` : d.shots.length ? '<i class="alln">已齊</i>' : ''}</button>`; }).join('')}</div>`;
}
const bkBtn = () => { const n = unBacked(); return `<button class="btn" data-act="go" data-v="backup">備份${n ? `<i class="dot">${n}</i>` : ''}</button>`; };
const whoBtn = () => `<button class="chip" data-act="who">記錄者：<b>${esc(S.set.recorder || '未填')}</b></button>`;
function vHome() {
  return top(`<button class="btn" data-act="go" data-v="projects">‹ 專案</button>${zoomBtn}`, `<b class="ttl">${esc(S.set.project)}</b><small id="st"></small>`, `${undoBtn()}${bkBtn()}`)
  + `<div class="home" data-scroll="home">${dupBox(dups())}<div class="chips tools">${whoBtn()}<button class="chip" data-act="go" data-v="cams">攝影機設定${camSummary()}</button><button class="chip" data-act="go" data-v="more">設定、回收區</button></div>
${finder(mineShots(), statusCache())}<div id="results">${results()}</div></div>
<footer class="dock"><button class="btn pri big" data-act="newDir">＋ 新集數／日期</button></footer>`;
}
function vDay() {
  const k = M.dirKey(S.dir), list = mineShots().filter(s => M.dirKey(s) === k);
  return top(`<button class="btn" data-act="go" data-v="home">‹ <b>${esc(S.set.project)}</b></button>${zoomBtn}`, `<button class="btn ghost ttl" data-act="editDir"><b>${esc(M.dirLabel(S.dir))}</b></button><small id="st"></small>`, `${undoBtn()}${bkBtn()}`)
  + `<div class="home" data-scroll="day:${esc(k)}">${dupBox(dups().filter(d => list.includes(d.a.shot) || list.includes(d.b.shot)))}<div class="chips tools">${whoBtn()}</div>${finder(list, statusCache())}<div id="results">${results()}</div></div>
<footer class="dock duo"><button class="btn big" data-act="newDoc">＋ 備註文件</button><button class="btn pri big" data-act="newShot">＋ 新鏡頭</button></footer>`;
}
function vDoc() {
  const d = doc();
  return top(`<button class="btn" data-act="go" data-v="day">‹ <b>${esc(M.epLabel(d.ep) || d.date.slice(5).replace('-', '/'))}</b></button>${zoomBtn}`, `<b class="ttl">備註文件</b><small id="st"></small>`, undoBtn())
  + `<div class="docp"><div class="row"><input data-doc="title" aria-label="標題" autocomplete="off" placeholder="標題" value="${esc(d.title)}"><button class="btn" data-act="stamp">＋ 加一則</button><button class="btn ghost" data-act="delDoc">刪除</button></div><textarea data-doc="text" data-scroll="doc" aria-label="內容" placeholder="討論內容。可以打字，也可以用 Apple Pencil 直接寫。「加一則」會先寫上時間和名字。">${esc(d.text)}</textarea></div>`;
}
function vProjects() {
  const by = p => S.shots.filter(s => s.project === p && !s.deletedAt);
  return top(S.set.project ? '<button class="btn" data-act="go" data-v="more">設定</button>' + zoomBtn : '', '<b class="ttl">專案</b><small id="st"></small>', '')
  + `<div class="home" data-scroll="projects"><div class="dirs">${S.set.projects.map(p => { const l = by(p), n = M.folders(l, S.docs.filter(d => d.project === p && !d.deletedAt)).length, last = l.map(s => s.date).sort().pop(); return `<button class="dir ${p === S.set.project ? 'on' : ''}" data-act="proj" data-v="${esc(p)}"><b>${esc(p)}</b><span>${n} 個集數／日期，${l.length} 張場記表</span><span>${last ? `最近 ${esc(last)}` : '還沒開始'}</span></button>`; }).join('')}</div></div>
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
const chips = (s, id) => { const f = shotField[id], v = [].concat(s.fields[id] || []); return `<div class="chips" role="group" aria-label="${esc(f.label)}">${f.opts.map(o => `<button class="chip ${v.includes(o) ? 'on' : ''}" aria-pressed="${v.includes(o)}" data-act="chip" data-f="${id}" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`; };
const note = (s, id, ph = '') => `<textarea data-note="${id}" rows="2" aria-label="${esc(shotField[id].label)}" placeholder="${esc(ph)}">${esc(s.fields[id])}</textarea>`;

function vShot() {
  const s = shot(), t = live(s.id), miss = M.missing(s, S.takes), c = s.cams.find(x => x.name === S.cam) || s.cams[0];
  S.cam = c.name;
  const eff = M.effective(c), isMust = f => f.need === 'must' || (f.need === 'track' && M.usesTrack(eff.move));
  const camTile = f => tile(f, eff[f.id], `data-act="field" data-l="cam" data-f="${f.id}"`, f.id in c.diff ? '<i>有變動</i>' : '', isMust(f));
  const shotTile = id => tile(shotField[id], id in s ? s[id] : s.fields[id], `data-act="field" data-l="shot" data-f="${id}"`, '', shotField[id].need === 'must');
  const fieldsLeft = miss.filter(m => m.where === 'cam' || m.where === 'shot').length, r = roll();
  const nextNo = M.upcomingNo(s, t), two = s.cams.length > 1, inMain = f => f.need === 'must' || (f.need === 'track' && (isMust(f) || filled(eff.track))) || (f.id === 'board' && two);
  const det = (id, title, body, cnt) => `<details class="sec" data-open="${id}" ${S.open[id] ? 'open' : ''}><summary>${title}${cnt ? `<small>已填 ${cnt}</small>` : ''}</summary>${body}</details>`;
  const cnt = ids => ids.filter(i => filled(s.fields[i])).length;
  return top(`<button class="btn" data-act="go" data-v="day">‹ <b>${esc(M.epLabel(s.ep) || s.date.slice(5).replace('-', '/'))}</b></button>${zoomBtn}`, `<button class="btn ghost ttl" data-act="editShot"><b>${esc(M.sceneLabel(s))}</b></button><small id="st"></small>`, `${undoBtn()}<button class="btn" data-act="newShot">下一顆 ›</button>`)
  + `<div class="cols"><section class="col" data-scroll="L">
${dupBox(dups().filter(d => d.a.shot === s || d.b.shot === s))}<div class="sec">${miss.length ? `<button class="chainb" data-act="${fieldsLeft ? 'chain' : 'missList'}"><b>還缺 ${miss.length} 項</b><span>${esc(miss.slice(0, 4).map(m => m.label).join('、'))}${miss.length > 4 ? '…' : ''}</span>${fieldsLeft ? '<em>依序填</em>' : ''}</button>` : '<p class="alldone">都齊了</p>'}</div>
<div class="sec"><div class="photos">${photoOf(s).map(p => `<button class="ph" data-act="photo" data-id="${p.id}">${thumb(p)}<small>${esc(PHOTO_KINDS.find(k => k.id === p.kind)?.label)}</small></button>`).join('')}
${[['frame', '畫面'], ['site', '現場'], ['board', '分鏡']].map(([k, l]) => `<label class="ph add ${k === 'frame' && !photoOf(s, 'frame').length ? 'must' : ''}"><b>＋</b><small>${l}</small><input type="file" accept="image/*" multiple data-photo="${k}"></label>`).join('')}<button class="ph add" data-act="sketch"><b>✎</b><small>手寫</small></button></div></div>
<div class="sec"><div class="tabs">${s.cams.map(x => `<button class="tab ${x === c ? 'on' : ''}" data-act="cam" data-v="${esc(x.name)}">${esc(x.name)} 機${filled(x.base.model) ? `<small>${esc(x.base.model)}</small>` : ''}</button>`).join('')}<button class="tab plus" data-act="addCam">＋ 加一台</button></div>
<div class="tiles">${CAM_FIELDS.filter(inMain).map(camTile).join('')}</div>
<details class="in" data-open="cam" ${S.open.cam ? 'open' : ''}><summary>機型、鏡頭型號、對焦距離、濾鏡${two ? '' : '、分鏡'}</summary><div class="tiles">${CAM_FIELDS.filter(f => !inMain(f)).map(camTile).join('')}</div>${s.cams.length > 1 ? `<button class="btn ghost" data-act="rmCam">移除 ${esc(c.name)} 機</button>` : ''}</details></div>
<div class="sec"><div class="${s.fields.fxType || s.fields.fxWhat ? '' : 'mbox'}" id="cg"><h3>CG 內容</h3>${chips(s, 'fxType')}${note(s, 'fxWhat', '要做什麼（可以用筆寫）')}</div>
<details class="in" data-open="fx" ${S.open.fx ? 'open' : ''}><summary>留、換、加、難度</summary><label>留${note(s, 'fxKeep')}</label><label>換${note(s, 'fxSwap')}</label><label>加${note(s, 'fxAdd')}</label><label>難度</label>${chips(s, 'fxHard')}</details></div>
<div class="sec"><h3>備註</h3><div class="chips">${QUICK.remark.map(q => `<button class="chip ${words(s.fields.remark).includes(q) ? 'on' : ''}" data-act="quick" data-v="${esc(q)}">${esc(q)}</button>`).join('')}</div>${note(s, 'remark')}</div>
${det('scene', '景別、內外、時段、劇中地', `${chips(s, 'size')}${chips(s, 'io')}${chips(s, 'dn')}<div class="tiles">${['place', 'unit', 'date', 'recorder'].map(shotTile).join('')}</div>`, cnt(['size', 'io', 'dn', 'place', 'unit']))}
${det('ref', '量測和參考', `<div class="tiles">${['marker', 'screen', 'gridNo'].map(shotTile).join('')}</div><label>替代物尺寸${note(s, 'proxy')}</label><label>接手點${note(s, 'handoff')}</label><label>參考照檔號${note(s, 'refFile')}</label><div class="photos"><button class="ph add" data-act="sketch" data-k="plan"><b>✎</b><small>畫平面圖</small></button><label class="ph add"><b>＋</b><small>新場景參考</small><input type="file" accept="image/*" multiple data-photo="aiRef"></label></div>`, cnt(['marker', 'screen', 'gridNo', 'proxy', 'handoff', 'refFile']))}
</section>
<section class="col" data-scroll="R"><h2 class="th">Take <small>${t.length ? '點一下可以改' : ''}</small></h2>${t.length ? `<ol class="takes">${t.map(x => takeRow(s, x)).join('')}</ol>` : '<div class="empty sm"><p>喊卡之後，按下面的 <b>OK</b>、<b>Keep</b> 或 <b>NG</b>，這一條就記好了。</p><p>檔號會自動跳到下一號。</p></div>'}</section></div>
<footer class="dock rec"><div class="now"><button class="nno" data-act="nextNo">Take ${nextNo}</button><div class="files">${s.cams.map(x => { const q = r[x.name], rec = x.on && !x.once, chk = M.rollNeedsCheck(q), warn = rec && (chk || q.carried); return `<button class="file ${!rec ? 'off' : warn ? 'chk' : ''}" data-act="file" data-cam="${esc(x.name)}"><b>${esc(!x.on ? `${x.name} 機停用中` : x.once ? `${x.name} 機這條沒錄` : q && filled(q.clip) ? M.fileName(x.name, q) : `${x.name} 機檔號未填`)}</b>${warn ? `<small>${!q || !filled(q.clip) ? '點這裡填檔號' : chk ? '前一天的，請確認' : '接上一顆，對嗎？'}</small>` : ''}</button>`; }).join('')}</div>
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
function vBackup() {
  const b = S.backup, r = S.restore, setup = !S.set.project, n = unBacked();
  const days = [...new Set([...mineShots(), ...docRows().filter(d => d.type === 'doc')].map(s => s.date))].sort().reverse(), pics = S.shots.reduce((a, s) => a + s.photos.length, 0);
  return top(`<button class="btn" data-act="go" data-v="home">‹ ${setup ? '返回' : '清單'}</button>`, '<b class="ttl">備份與還原</b><small id="st"></small>', '')
  + `<div class="home pg" data-scroll="bk">${setup ? '' : `<h2>匯出</h2><p>${n ? `有 <b>${n}</b> 份還沒備份（場記表、備註、攝影機設定）。` : '目前的紀錄都匯出過了。'}${S.backed.at ? `上次匯出：${esc(new Date(S.backed.at).toLocaleString('zh-TW', { hour12: false }))}` : '還沒匯出過。'}</p>
${!b ? `<div class="row"><button class="btn pri" data-act="mkBackup" data-v="all">備份全部</button></div>${pics > 400 ? `<p class="warn">照片有 ${pics} 張，一次全部匯出可能會失敗。建議用下面的，一天一天匯出。</p>` : ''}${days.length ? `<p>只匯出其中一天，AirDrop 交檔用這個：</p><div class="chips lg">${days.map(d => `<button class="chip" data-act="mkBackup" data-v="${d}">${d === M.localDate() ? '今天' : esc(d.slice(5).replace('-', '/'))}　${mineShots().filter(s => s.date === d).length} 顆${unBacked(d) ? '' : '　已匯出'}</button>`).join('')}</div>` : ''}`
    : b.busy ? `<p class="busy">整理照片 ${b.i} / ${b.n}</p>` : b.err ? `<div class="warn">${esc(b.err)}</div><div class="row"><button class="btn" data-act="bkReset">返回</button>${b.lost ? `<button class="btn pri" data-act="mkBackup" data-v="${esc(b.scope)}" data-lost="${b.lost}">照樣匯出，註明少了 ${b.lost} 張</button>` : ''}</div>`
      : `<div class="ready"><b>${esc(b.name)}</b><span>${b.shots} 顆鏡頭、${b.takes} 筆 Take、${b.photos} 張照片${b.docs ? `、${b.docs} 份備註` : ''}${b.cfgs ? `、${b.cfgs} 個專案的攝影機設定` : ''}${b.lostN ? `（另外 ${b.lostN} 張讀不到）` : ''}，${(b.file.size / 1048576).toFixed(1)} MB</span><div class="row"><button class="btn pri" data-act="share">AirDrop 或存到「檔案」</button><button class="btn ghost" data-act="bkReset">不要了</button></div>${b.done ? '<p class="alldone">已送出。建議用下面的「選備份檔」打開它檢查一次。</p>' : ''}</div>`}
<p class="mute">刪除圖示會連資料一起刪掉。收工前一定要匯出一份到別的地方。</p>`}
<h2>還原或檢查備份檔</h2>${!r ? '<p>選檔之後先比對，按下還原前不會改任何東西。</p><label class="btn">選備份檔<input type="file" accept=".zip,application/zip" id="restoreFile"></label>'
    : r.busy ? `<p class="busy">讀取照片 ${r.i} / ${r.n}</p>` : r.err ? `<div class="warn"><b>沒有還原，原本的資料沒有動。</b><br>${esc(r.err)}</div><button class="btn" data-act="rsReset">返回</button>`
      : `<div class="ready"><b>${esc(r.doc.project || '')}</b><span>${esc(r.doc.recorder || '')}　${esc(new Date(r.doc.exportedAt).toLocaleString('zh-TW', { hour12: false }))} 匯出，${r.doc.shots.length} 顆鏡頭、${r.doc.takes.length} 筆 Take、${r.doc.photos.length} 張照片${r.nd ? `、${r.nd} 份備註` : ''}，${r.doc.lost?.length ? `<b>匯出時就少了 ${r.doc.lost.length} 張照片</b>` : '內容完整'}。</span>
<ul class="cmp"><li><b>${r.cmp.fresh.length}</b> 顆這台沒有，會加進來</li><li><b>${r.cmp.same.length}</b> 顆完全一樣，不用動</li><li><b>${r.cmp.differ.length}</b> 顆內容不同，由你決定</li>${r.nd ? `<li>備註文件：<b>${r.cmp.docs.fresh.filter(d => d.doc.type === 'doc').length}</b> 份會加進來，<b>${r.cmp.docs.differ.length}</b> 份內容不同，由你決定</li>` : ''}${r.cfg.add.length ? `<li>攝影機設定會補上：${esc(r.cfg.add.join('、'))}</li>` : ''}${r.cfg.keep.length ? `<li>攝影機設定不同，保留這台的：${esc(r.cfg.keep.join('、'))}</li>` : ''}${r.fix ? `<li><b>${r.fix}</b> 張這台讀不到的照片，會補回來</li>` : ''}${Object.entries(r.cmp.renamed).map(([a, b]) => `<li>備份裡的「${esc(a)}」就是這台的「${esc(b)}」，會放在一起</li>`).join('')}</ul>
${r.cmp.differ.map(d => `<div class="diffr"><b>${esc(M.sceneLabel(d.mine))}</b><div class="row"><button class="chip ${r.pick[d.shot.id] ? '' : 'on'}" data-act="pick" data-id="${d.shot.id}" data-v="">留這台的：${d.mine.deletedAt ? '已刪除' : `${d.mineTakes.filter(t => !t.deletedAt).length} 筆，${esc(hm(lastEdit(d.mine, d.mineTakes)))}`}</button><button class="chip ${r.pick[d.shot.id] ? 'on' : ''}" data-act="pick" data-id="${d.shot.id}" data-v="1">換成備份的：${d.shot.deletedAt ? '已刪除' : `${d.takes.filter(t => !t.deletedAt).length} 筆，${esc(hm(lastEdit(d.shot, d.takes)))}`}</button></div></div>`).join('')}${r.cmp.docs.differ.map(d => `<div class="diffr"><b>備註「${esc(d.mine.title || '備註')}」</b><div class="row"><button class="chip ${r.pick[d.doc.id] ? '' : 'on'}" data-act="pick" data-id="${d.doc.id}" data-v="">留這台的：${d.mine.deletedAt ? '已刪除' : `${(d.mine.text || '').length} 字，${esc(hm(d.mine.updatedAt))}`}</button><button class="chip ${r.pick[d.doc.id] ? 'on' : ''}" data-act="pick" data-id="${d.doc.id}" data-v="1">換成備份的：${d.doc.deletedAt ? '已刪除' : `${(d.doc.text || '').length} 字，${esc(hm(d.doc.updatedAt))}`}</button></div></div>`).join('')}
<div class="row"><button class="btn pri" data-act="doRestore">${r.fix || r.cfg.add.length || r.cmp.fresh.length || r.cmp.docs.fresh.length || Object.values(r.pick).some(Boolean) ? '還原' : '知道了'}</button><button class="btn ghost" data-act="rsReset">取消</button></div></div>`}</div>`;
}
const lastEdit = (s, ts) => Math.max(s.updatedAt, ...ts.map(t => t.updatedAt));
const hm = ms => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${M.pad(d.getHours(), 2)}:${M.pad(d.getMinutes(), 2)} 改過`; };

const zoomRow = () => `<div class="chips lg"><button class="chip" data-act="zoomBy" data-v="-0.1" aria-label="縮小">−</button><button class="chip" data-act="zoomBy" data-v="0">${Math.round((S.set.zoom || 1) * 100)}%</button><button class="chip" data-act="zoomBy" data-v="0.1" aria-label="放大">＋</button></div><p class="mute">也可以在任何一頁用兩指開合。按中間的數字回到 100%。</p>`;
function vMore() {
  const bin = S.snaps.filter(inBin);
  const dd = S.docs.filter(d => d.deletedAt && d.type === 'doc');
  const del = S.shots.filter(s => s.deletedAt), dt = S.takes.filter(t => t.deletedAt && !S.shots.find(s => s.id === t.shotId)?.deletedAt), dp = S.shots.filter(s => !s.deletedAt).flatMap(s => s.photos.filter(p => p.deletedAt).map(p => ({ s, p })));
  return top(`<button class="btn" data-act="go" data-v="home">‹ <b>${esc(S.set.project)}</b></button>`, '<b class="ttl">設定</b><small id="st"></small>', '')
  + `<div class="home pg" data-scroll="more"><h2>專案</h2><div class="chips"><button class="chip" data-act="go" data-v="projects">換專案或開新專案</button><button class="chip" data-act="go" data-v="cams">攝影機設定</button><button class="chip" data-act="renProj">改「${esc(S.set.project)}」的名字</button></div>
<h2>頁面大小</h2>${zoomRow()}
<h2>亮度</h2><div class="chips"><button class="chip ${S.set.theme === 'dark' ? 'on' : ''}" data-act="theme" data-v="dark">暗（棚內、夜戲）</button><button class="chip ${S.set.theme === 'light' ? 'on' : ''}" data-act="theme" data-v="light">亮（大太陽下）</button></div>
<h2>離線</h2><p>${esc(S.offline)}</p>
<h2>回收區</h2>${del.length + dt.length + dp.length + dd.length + bin.length ? '' : '<p class="mute">沒有刪除的東西。刪掉的都會留在這裡，可以救回來。</p>'}
<ul class="trash">${del.map(s => `<li><span>${esc(M.sceneLabel(s))}，${S.takes.filter(t => t.shotId === s.id && !t.deletedAt).length} 筆 Take</span><button class="btn" data-act="restoreShot" data-id="${s.id}">救回</button></li>`).join('')}${dd.map(d => `<li><span>${esc(M.dirLabel(d))}　備註「${esc(d.title || '備註')}」</span><button class="btn" data-act="restoreDoc" data-id="${d.id}">救回</button></li>`).join('')}${dt.map(t => { const s = S.shots.find(x => x.id === t.shotId); return s ? `<li><span>${esc(M.sceneLabel(s))} ${esc(takeName(t))} ${esc(Object.entries(t.cams).map(([n, c]) => M.fileName(n, c)).join('、'))}</span><button class="btn" data-act="restoreTake" data-id="${t.id}">救回</button></li>` : ''; }).join('')}${dp.map(({ s, p }) => `<li><span class="tp">${thumb(p)}${esc(M.sceneLabel(s))} 的照片</span><button class="btn" data-act="restorePhoto" data-s="${s.id}" data-id="${p.id}">救回</button></li>`).join('')}${bin.map(x => (x.txt || x.cfg ? `<li><span>${x.txt ? `${esc(M.sceneLabel(S.shots.find(s => s.id === x.txt.shotId)))} 被復原掉的字「${esc(x.txt.text.slice(0, 40))}」` : `${esc(x.cfg.project)} ${esc(x.cfg.cam.name)} 機的設定：${esc(PRESET.map(k => x.cfg.cam[k]).filter(filled).join('、'))}`}</span><button class="btn" data-act="unbin" data-id="${x.id}">救回</button></li>` : x.doc ? `<li><span>備註「${esc(x.doc.title || '備註')}」，${x.why === 'undo' ? '按復原之前' : '被備份換掉'}的版本</span><button class="btn" data-act="restoreSnap" data-id="${x.id}">換回來</button></li>` : `<li><span>${esc(M.sceneLabel(x.shot))}，被備份換掉的版本，${x.takes.filter(t => !t.deletedAt).length} 筆 Take</span><button class="btn" data-act="restoreSnap" data-id="${x.id}">換回來</button></li>`)).join('')}</ul></div>`;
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
  const p = el.querySelector('.panel'); p.scrollTop = old; fillImgs();
}
const head = (t, sub = '', x = '取消') => `<div class="ph0"><h2>${t}</h2>${sub ? `<small>${sub}</small>` : ''}<button class="btn ghost" data-act="cancel">${x}</button></div>`;
const camList = l => shot().cams.map(c => c.name).filter(n => l.includes(n)).join('、');
const recent = f => (S.set.recents[f.id] || []).filter(v => !(f.opts || []).includes(v));

const sheets = {
  field(h) {
    const f = h.f, who = h.t.l === 'cam' ? `${camList([h.t.cam, ...(h.sync || [])])} 機` : h.t.l === 'take' ? `${h.t.cam} 機，只改這一條` : '';
    const chain = S.chain ? `<button class="btn ghost" data-act="skip">跳過</button>` : '';
    const hd = `<div class="ph0"><h2>${esc(f.label)}</h2><small>${esc(who)}${S.chain ? `　還有 ${S.chain.left} 項` : ''}</small>${chain}<button class="btn ghost" data-act="cancel">${S.chain ? '先停' : '取消'}</button></div>${f.hint ? `<p class="mute">${esc(f.hint)}</p>` : ''}${h.t.l === 'cam' && f.sync && h.mates.length ? `<button class="syncb ${h.sync.length ? 'on' : ''}" data-act="sync" aria-pressed="${!!h.sync.length}"><b>${h.sync.length ? '☑' : '☐'} 同步</b><span>${h.sync.length ? `${esc(h.sync.join('、'))} 機一起改` : `只改 ${esc(h.t.cam)} 機`}</span></button>` : ''}`;
    if (f.type === 'date') return `${hd}<input type="date" id="dateIn" value="${esc(h.a)}"><div class="row end"><button class="btn pri" data-act="ok">完成</button></div>`;
    if (f.type === 'text') {
      const cur = [].concat(h.sel || []), opts = [...new Set([...(f.opts || []), ...(S.set.recents[f.id] || []), ...cur])];
      return `${hd}<div class="chips lg">${opts.map(o => `<button class="chip ${cur.includes(o) ? 'on' : ''}" data-act="opt" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div><div class="row"><input id="other" autocomplete="off" placeholder="其他（可以用筆寫）" value="${esc(h.other || '')}"><button class="btn ${f.multi || h.other ? 'pri' : ''}" data-act="ok">完成</button>${cur.length ? '<button class="btn ghost" data-act="clear">清空</button>' : ''}</div>`;
    }
    const range = f.move || f.zoom, sho = f.type === 'shotno', one = (v, i) => `<button class="val ${h.i === i ? 'on' : ''}" data-act="slot" data-v="${i}">${h.range ? `<small>${i ? '終點' : '起點'}</small>` : ''}<b>${esc(filled(v) ? v : '　')}</b><span>${esc(f.unit || '')}</span></button>`;
    return `${hd}${range ? `<div class="seg"><button class="${h.range ? '' : 'on'}" data-act="range" data-v="">固定</button><button class="${h.range ? 'on' : ''}" data-act="range" data-v="1">${f.zoom ? '有變焦' : '有移動'}（起點 → 終點）</button></div>` : ''}
<div class="two"><div><div class="vals">${one(h.a, 0)}${h.range ? one(h.b, 1) : ''}</div>${keypad(sho ? '' : f.signed ? 'sign' : 'dec')}${sho ? letters : ''}</div>
<div>${recent(f).length ? `<h4>最近用過</h4><div class="chips lg">${recent(f).slice(0, 6).map(o => `<button class="chip" data-act="num" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div><h4>常用</h4>` : ''}<div class="chips lg">${(f.opts || []).map(o => `<button class="chip ${o === (h.i ? h.b : h.a) ? 'on' : ''}" data-act="num" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>${f.unk ? `<div class="chips lg"><button class="chip" data-act="unk">沒量到</button></div>` : ''}</div></div>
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
    return `${head(h.edit ? '改場次和鏡號' : '新鏡頭', h.edit ? '' : `放在 ${esc(M.dirLabel(h.dirs[h.d]))}`)}<div class="two"><div><div class="vals">${h.edit ? slot('ep', '集（沒有就空著）') : ''}${slot('scene', '場')}${slot('shotNo', '鏡')}</div>${keypad('next')}${letters}</div><div>
${!h.edit && h.dirs.length > 1 ? `<h4>現在的日期和這個資料夾不同，要放哪一天？</h4><div class="chips lg">${h.dirs.map((d, i) => `<button class="chip ${i === h.d ? 'on' : ''}" data-act="pickDir" data-v="${i}">${i ? '今天　' : ''}${esc(M.dirLabel(d))}</button>`).join('')}</div><p></p>` : ''}
${!h.edit && h.prev ? `<button class="choice ${h.samePos ? 'on' : ''}" data-act="samePos" aria-pressed="${h.samePos}"><b>${h.samePos ? '☑' : '☐'} 機位和鏡頭都沒動</b><span>焦段、光圈、機高、距離、角度也一起沿用。</span></button><p class="mute">ISO、開角度、色溫、格率、解析度一定會沿用上一顆。</p>` : ''}
${same ? `<div class="warn">${esc(M.sceneLabel(same))} 已經有了，${live(same.id).length} 筆 Take。<button class="btn" data-act="open" data-id="${same.id}">打開它繼續記</button></div>` : ''}
${h.edit ? `<button class="btn ghost" data-act="delShot">刪除這顆鏡頭</button>` : ''}</div></div><div class="row end"><button class="btn pri" data-act="shotOk" ${filled(h.scene) && filled(h.shotNo) ? '' : 'disabled'}>${h.edit ? '完成' : same ? '照樣新開一張' : '建立'}</button></div>`;
  },
  dir(h) {
    const k = M.dirKey(h), hit = M.folders(mineShots(), docRows()).find(d => d.key === k && !(h.edit && h.edit === k)), n = h.edit ? mineShots().filter(s => M.dirKey(s) === h.edit).length : 0, free = h.edit && !n && !docRows().some(d => d.type === 'doc' && M.dirKey(d) === h.edit);
    return `${head(h.edit ? '改集數／日期' : '新集數／日期')}<div class="two"><div><div class="vals"><button class="val on"><small>集（沒有就空著）</small><b>${esc(h.ep || '　')}</b></button></div>${keypad('')}</div><div><h4>日期</h4><input type="date" id="dirDate" value="${esc(h.date)}">
${hit ? `<p class="mute">${h.edit ? `已經有 ${esc(M.dirLabel(h))}，裡面的東西會放在一起。` : `已經有 ${esc(M.dirLabel(h))}，會直接打開它。`}</p>` : ''}${n ? `<p class="mute">裡面 ${n} 張場記表的集數和日期會一起改。</p>` : ''}${free ? '<button class="btn ghost" data-act="delDir">刪除這個空的資料夾</button>' : ''}</div></div><div class="row end"><button class="btn pri" data-act="dirOk">${h.edit ? '完成' : '打開'}</button></div>`;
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
    return `${head(esc(takeName(t)), `${esc(t.by || '')}　${esc(new Date(t.at).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' }))}`, '關閉')}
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
  renProj() { return `${head('改專案名稱')}<div class="row"><input id="other" autocomplete="off" value="${esc(S.set.project)}"><button class="btn pri" data-act="renProjOk">完成</button></div>`; },
  miss() { return `${head('還缺這些', '', '關閉')}<ul class="miss">${M.missing(shot(), S.takes).map(m => `<li>${esc(m.label)}</li>`).join('')}</ul>`; },
  addCam() {
    const m = Object.fromEntries((cfgOf()?.cams || []).map(c => [c.name, c])), l = CAM_NAMES.filter(n => !shot().cams.some(c => c.name === n)).sort((a, b) => !!m[b] - !!m[a]);
    return `${head('加一台攝影機')}<div class="chips lg">${l.map(n => `<button class="chip" data-act="addCamDo" data-v="${n}">${n} 機${m[n]?.model ? `　${esc(m[n].model)}` : ''}</button>`).join('')}</div><p class="mute">ISO、開角度、色溫、FPS、解析度先跟 ${esc(S.cam)} 機一樣；專案有設定這台的機型和解析度，就用專案的。</p>`;
  },
};

/* ---------- 欄位 ---------- */
const getVal = t => (t.l === 'shot' ? (t.f in shot() ? shot()[t.f] : shot().fields[t.f]) : t.l === 'cam' ? M.effective(shot().cams.find(c => c.name === t.cam))[t.f] : M.effective(shot().cams.find(c => c.name === t.cam) || { base: {} }, S.takes.find(x => x.id === t.take).cams[t.cam].diff)[t.f]);
function openField(t, back = null) {
  const f = t.l === 'shot' ? shotField[t.f] : camField[t.f], v = getVal(t);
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
  if (t.l === 'shot') commit(text, S.shotId, () => { const s = shot(); if (t.f in s) s[t.f] = v ?? ''; else if (filled(v)) s.fields[t.f] = v; else delete s.fields[t.f]; }, { quiet: !!S.chain });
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
  const list = M.missing(shot(), S.takes).filter(m => (m.where === 'cam' || m.where === 'shot') && !S.chain.skip.has(`${m.cam || ''}/${m.id}`)).sort((a, b) => (a.where === 'cam' ? 0 : 1) - (b.where === 'cam' ? 0 : 1)); // 先攝影機，再特效
  if (!list.length) { S.chain = null; S.sheet = null; render(); const n = M.missing(shot(), S.takes).length; return toast(n ? `還有 ${n} 項沒填，之後再補` : '都齊了'); }
  S.chain.left = list.length;
  const m = list[0]; if (m.cam) S.cam = m.cam;
  openField(m.where === 'cam' ? { l: 'cam', cam: m.cam, f: m.id } : { l: 'shot', f: m.id });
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
  else { if (h.fresh) v = ''; if (k === '.' && v.includes('.')) return; v += k; if (h.type === 'file' || h.type === 'no') v = String(Number(v)).slice(0, 4); if (v.length > 8) return; }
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
async function addPhotos(files, kind, takeId) {
  const id = S.shotId; let n = 0;
  for (const f of files) {
    toast(`處理照片 ${++n} / ${files.length}`);
    try {
      const rec = await fromFile(f, M.uid());
      await persist({ photos: [rec] }); // 照片先存好，才掛到鏡頭上
      splitText();
      commit('已加照片', id, () => S.shots.find(s => s.id === id).photos.push({ id: rec.id, kind, takeId: takeId || null, at: Date.now(), by: S.set.recorder, deletedAt: null }), { soft: true });
      splitText();
    } catch (e) { toast(`有一張沒加進來：${e.message || '讀不到'}`); }
  }
}
async function openPhoto(id) {
  const r = await DB.get('photos', id); if (!r) return toast('照片讀不到');
  const url = URL.createObjectURL(new Blob([r.buf], { type: r.type })); S.over = { id, url, sid: S.shotId }; showPhoto();
}
function showPhoto() {
  const { id, url } = S.over, p = shot().photos.find(x => x.id === id); if (!p) return closeOver();
  $('#over').innerHTML = `<div class="viewer"><div class="obar"><button class="btn" data-act="closeOver">‹ 關閉</button><div class="chips">${PHOTO_KINDS.map(k => `<button class="chip ${k.id === p.kind ? 'on' : ''}" data-act="phKind" data-v="${k.id}">${k.label}</button>`).join('')}</div><button class="btn pri" data-act="draw">在照片上寫</button><button class="btn ghost" data-act="delPhoto">刪除</button></div><div class="stage"><img src="${url}" alt="照片"></div></div>`;
}
async function openDraw(photoId, kind, draft = null) {
  let img = null, url = S.over?.url;
  if (photoId && !url) { const r = await DB.get('photos', photoId); if (r) url = URL.createObjectURL(new Blob([r.buf], { type: r.type })); }
  if (photoId && url) img = await loadImg(url);
  S.over = { url, sid: S.shotId, draw: true, kind, photoId, dk: draft?.k, busy: false };
  const colors = [['#111111', '黑'], ['#ff3b30', '紅'], ['#ff9500', '橙'], ['#ffd60a', '黃'], ['#0f8a3c', '綠'], ['#0a6cff', '藍'], ['#a13ad6', '紫'], ['#ffffff', '白']], first = img ? '#ff3b30' : '#111111';
  document.activeElement?.blur(); $('#view').inert = $('#sheet').inert = true; // 底下的文字框不搶筆
  $('#over').innerHTML = `<div class="viewer drawing"><div class="obar"><button class="btn" data-act="noDraw">不存</button><div class="seg tl">${[['pen', '筆'], ['erase', '橡皮擦'], ['select', '圈選']].map(([k, l], i) => `<button class="${i ? '' : 'on'}" data-act="tool" data-v="${k}">${l}</button>`).join('')}</div><div class="pens">${colors.map(([c, n]) => `<button class="pen ${c === first ? 'on' : ''}" data-act="pen" data-v="${c}" aria-label="${n}"><i style="background:${c}"></i></button>`).join('')}</div><button class="chip" data-act="thick">粗筆</button><button class="chip" data-act="penUndo">退一步</button><button class="chip" data-act="rmSel" id="rmSel" hidden>刪除圈選</button><button class="btn pri" data-act="saveDraw">存起來</button></div><div class="stage"><canvas id="cv"></canvas></div></div>`;
  // iPad 長按、雙擊會跳出選取和放大鏡，寫字時全部擋掉
  const stage = $('#over .stage'); for (const ev of ['touchstart', 'touchmove', 'touchend', 'dblclick', 'contextmenu', 'selectstart']) stage.addEventListener(ev, e => e.preventDefault(), { passive: false });
  S.over.pad = annotator($('#cv'), img, () => saveDraft(), draft?.strokes, draft, n => { $('#rmSel').hidden = !n; });
  bars();
}
// 每畫一筆就存草稿，切走、沒電都還在。每張手寫各一份，不會互相蓋掉。
function saveDraft() {
  const o = S.over; if (!o?.pad) return;
  if (!o.pad.count()) return dropDraft();
  o.dk ||= `draft:${M.uid()}`;
  const cv = $('#cv'), d = { k: o.dk, shotId: o.sid, photoId: o.photoId || null, kind: o.kind || 'note', w: cv.width, h: cv.height, strokes: o.pad.strokes() };
  S.drafts = [...S.drafts.filter(x => x.k !== d.k), d]; save({ kv: [d] });
}
function dropDraft() { const k = S.over?.dk; if (!k) return; S.drafts = S.drafts.filter(x => x.k !== k); save({}, { kv: [k] }); }
async function openDraft() {
  const d = S.drafts[S.drafts.length - 1], s = S.shots.find(x => x.id === d.shotId);
  if (!s || s.deletedAt) { S.drafts = [d, ...S.drafts.slice(0, -1)]; return toast(s ? `${M.sceneLabel(s)} 已經刪除，先到回收區救回` : '找不到那顆鏡頭'); }
  if (s.project !== S.set.project) { S.set.project = s.project; S.undo = []; saveSet(); } // 檔號跟著專案走
  S.shotId = s.id; S.cam = s.cams[0].name; go('shot');
  openDraw(d.photoId, d.kind, d);
}
async function saveDraw() {
  const o = S.over; if (o.busy) return;
  if (!o.pad.count()) { dropDraft(); return closeOver(); }
  o.busy = true; const btn = $('#over [data-act=saveDraw]'); btn.textContent = '存檔中…';
  try {
    o.pad.flat();
    const rec = await fromCanvas($('#cv'), M.uid()); await persist({ photos: [rec] });
    const id = o.sid;
    commit('已存手寫', id, () => {
      const s = S.shots.find(x => x.id === id), src = s.photos.find(p => p.id === o.photoId);
      // 原圖留在回收區，畫錯了救得回來
      if (src) { s.photos.splice(s.photos.indexOf(src) + 1, 0, { ...src, id: rec.id, from: src.id, at: Date.now(), deletedAt: null }); src.deletedAt ||= Date.now(); } else s.photos.push({ id: rec.id, kind: o.kind || 'note', takeId: null, at: Date.now(), by: S.set.recorder, deletedAt: null });
    });
    dropDraft(); closeOver();
  } catch (e) { o.busy = false; btn.textContent = '存起來'; toast(`沒存成功：${e.message || ''}。畫面先不要關。`); }
}
function closeOver() { if (S.over?.url) URL.revokeObjectURL(S.over.url); S.over = null; $('#over').innerHTML = ''; $('#view').inert = $('#sheet').inert = false; bars(); }

/* ---------- 備份動作 ---------- */
async function mkBackup(scope, lostN) {
  const list = S.shots.filter(s => (scope === 'all' || (s.project === S.set.project && s.date === scope))), ids = new Set(list.map(s => s.id)), takes = S.takes.filter(t => ids.has(t.shotId));
  const docs = S.docs.filter(d => scope === 'all' || (d.project === S.set.project && d.date === scope)), names = [...new Set([...[...list, ...docs].map(s => s.project), ...(scope === 'all' ? Object.keys(S.projs.v).filter(p => S.projs.v[p].updatedAt) : [])])];
  if (!names.length) return toast('還沒有東西可以備份');
  S.backup = { busy: true, i: 0, n: list.reduce((a, s) => a + s.photos.length, 0) }; render();
  try {
    await flush();
    const mark = Object.fromEntries([...list.map(s => [s.id, lastEdit(s, takes.filter(t => t.shotId === s.id))]), ...docs.map(d => [d.id, d.updatedAt]), ...names.map(p => [`proj:${p}`, S.projs.v[p]?.updatedAt || 0])]);
    const blob = await makeBackup({ shots: clone(list), takes: clone(takes), docs: clone(docs), projects: Object.fromEntries(names.filter(p => S.projs.v[p]).map(p => [p, clone(S.projs.v[p])])), meta: { project: scope !== 'all' ? S.set.project : names.join('、'), recorder: S.set.recorder, device: S.set.device, scope }, loadPhoto: id => DB.get('photos', id), allowLost: lostN > 0, onProgress: (i, n) => { S.backup.i = i; S.backup.n = n; if (i % 5 === 0) render(); } });
    const name = backupName(S.set.project, S.set.recorder, scope === 'all' ? '全部' : `只有${scope.replace(/-/g, '')}`);
    S.backup = { name, file: new File([blob], name, { type: 'application/zip' }), shots: list.length, takes: takes.length, docs: docs.filter(d => d.type === 'doc').length, cfgs: names.filter(p => S.projs.v[p]?.updatedAt).length, photos: list.reduce((a, s) => a + s.photos.length, 0) - lostN, lostN, mark };
  } catch (e) { S.backup = { err: e.message || '備份失敗', lost: e.lost, scope }; }
  render();
}
async function share() {
  const b = S.backup;
  try {
    if (S.trial) { const d = await window.claude.use('downloads'); if (!d) return toast('試用版在這裡不能存檔'); await d.save({ filename: b.name, data: b.file }); }
    else if (navigator.canShare?.({ files: [b.file] })) await navigator.share({ files: [b.file] });
    else { const u = URL.createObjectURL(b.file), a = document.createElement('a'); a.href = u; a.download = b.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
    Object.assign(S.backed.v, b.mark); S.backed.at = Date.now(); save({ kv: [S.backed] }); b.done = true; render();
  } catch (e) { toast(e?.name === 'AbortError' ? '還沒送出，可以再按一次' : `送不出去：${e?.message || ''}`); }
}
async function pickRestore(file) {
  S.restore = { busy: true, i: 0, n: 0 }; render();
  try {
    const doc = await readBackup(file, (i, n) => { S.restore.i = i; S.restore.n = n; if (i % 5 === 0) render(); });
    const cmp = compareBackup(doc, S.shots, S.takes, S.docs), have = new Set(await DB.keys('photos')), used = new Set(S.shots.flatMap(s => s.photos.map(p => p.id)));
    // 這台已經刪掉、備份裡還在的，先幫忙選「換成備份的」
    S.restore = { doc, cmp, cfg: cfgDiff(doc, cmp), nd: doc.docs.filter(d => d.type === 'doc').length, fix: doc.photos.filter(p => used.has(p.id) && !have.has(p.id)).length, pick: Object.fromEntries([...cmp.differ, ...cmp.docs.differ].filter(d => d.mine.deletedAt && !(d.shot || d.doc).deletedAt).map(d => [(d.shot || d.doc).id, true])) };
  } catch (e) { S.restore = { err: e.message || '檔案讀不到' }; }
  render();
}
// 專案的攝影機設定：這台沒有的補上，不同的留這台的，但要講清楚
function cfgDiff(doc, cmp) {
  const add = [], keep = [];
  for (const [name, c] of Object.entries(doc.projects)) { const p = cmp.renamed[name] || name, m = S.projs.v[p]; for (const x of c.cams) for (const k of PRESET) { if (!filled(x[k])) continue; const y = m?.cams.find(z => z.name === x.name)?.[k]; if (!filled(y)) add.push(`${p} ${x.name} 機 ${x[k]}`); else if (y !== x[k]) keep.push(`${p} ${x.name} 機${camField[k].short || camField[k].label} ${y}（備份是 ${x[k]}）`); } }
  return { add, keep };
}
async function doRestore() {
  const r = S.restore; if (r.running) return; r.running = true;
  const cmp = compareBackup(r.doc, S.shots, S.takes, S.docs); // 按下去的當下再比一次
  const dswap = cmp.docs.differ.filter(d => r.pick[d.doc.id]), docs = [...cmp.docs.fresh, ...dswap].map(d => d.doc);
  const swap = cmp.differ.filter(d => r.pick[d.shot.id]), take = [...cmp.fresh, ...swap];
  const snaps = swap.map(d => ({ id: M.uid(), at: Date.now(), shot: clone(d.mine), takes: clone(d.mineTakes) }));
  snaps.push(...dswap.map(d => ({ id: M.uid(), at: Date.now(), doc: clone(d.mine) })));
  // 照片只補這台沒有的，已經有的不動
  const have = new Set(await DB.keys('photos')), need = new Set([...take.map(d => d.shot), ...S.shots].flatMap(s => s.photos.map(p => p.id))), pics = r.doc.photos.filter(p => need.has(p.id) && !have.has(p.id));
  // 專案基本設定只補這台沒有的，已經填的不動
  const projs2 = clone(S.projs); let cfgNew = false;
  for (const [name, c] of Object.entries(r.doc.projects)) { const p = cmp.renamed[name] || name, m = projs2.v[p] ||= { cams: [] }; for (const x of c.cams) { const y = m.cams.find(z => z.name === x.name); if (!y) { m.cams.push(x); cfgNew = true; } else for (const k of PRESET) if (!filled(y[k]) && filled(x[k])) { y[k] = x[k]; (y.at ||= {})[k] = x.at?.[k] || 0; cfgNew = true; } } if (cfgNew) m.updatedAt ||= c.updatedAt || Date.now(); }
  if (!take.length && !pics.length && !docs.length && !cfgNew) { S.restore = null; return render(); }
  const gone = swap.flatMap(d => d.mineTakes.filter(t => !d.takes.some(x => x.id === t.id)).map(t => t.id));
  const set = clone(S.set), rolls = clone(S.rolls);
  for (const d of take) {
    const s = d.shot;
    if (!set.projects.includes(s.project)) set.projects.push(s.project);
    if (!set.project) { set.project = s.project; set.recorder = r.doc.recorder || ''; }
    if (s.recorder && !set.recorders.includes(s.recorder)) set.recorders.push(s.recorder);
  }
  for (const p of [...docs.map(d => d.project), ...Object.keys(projs2.v)]) { if (!set.projects.includes(p)) set.projects.push(p); if (!set.project) { set.project = p; set.recorder = r.doc.recorder || ''; } }
  const added = new Set(take.flatMap(d => d.takes.map(t => t.id))), cut = new Set(gone), shots = new Map(S.shots.map(s => [s.id, s])); take.forEach(d => shots.set(d.shot.id, d.shot));
  const allT = [...S.takes.filter(t => !added.has(t.id) && !cut.has(t.id)), ...take.flatMap(d => d.takes)].filter(t => !t.deletedAt);
  const projs = [...new Set(take.map(d => d.shot.project))];
  for (const p of projs) M.rollAfterRestore(rolls.v[p] ||= {}, allT.filter(t => { const s = shots.get(t.shotId); return s && !s.deletedAt && s.project === p; }), added);
  const moved = projs.length && !projs.includes(set.project); if (moved) set.project = projs[0];
  try {
    await queue;
    await DB.write({ shots: take.map(d => d.shot), takes: take.flatMap(d => d.takes), photos: pics, snapshots: snaps, kv: [set, rolls, projs2, ...docs] }, { takes: gone });
  } catch (e) { S.restore = { err: `寫入失敗（${e?.name === 'QuotaExceededError' ? 'iPad 空間不足' : e?.message || ''}）` }; return render(); }
  S.undo = []; S.restore = null; S.view = 'home';
  await loadAll(); render(); const nd = docs.filter(d => d.type === 'doc').length; toast(`已還原 ${take.length} 顆鏡頭${pics.length ? `、${pics.length} 張照片` : ''}${nd ? `、${nd} 份備註` : ''}${moved ? `，切到「${set.project}」` : ''}`);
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
  if (t.id === 'dirDate') { S.sheet.date = t.value || M.localDate(); return; }
  if (!(t.dataset?.note || t.dataset?.doc || t.id === 'takeNote' || t.id === 'hdriFile')) return;
  if (Date.now() - lastType > 1500 && !e.isComposing) splitText();
  lastType = Date.now();
  if (!noteBefore) noteBefore = snap(textScope());
  document.querySelectorAll('[data-act=undo]').forEach(b => { b.disabled = false; });
  if (t.dataset.doc) doc()[t.dataset.doc] = t.value;
  else if (t.dataset.note) { const f = shot().fields; if (t.value) f[t.dataset.note] = t.value; else delete f[t.dataset.note]; } else { const k = S.takes.find(x => x.id === S.sheet.id); k[t.id === 'takeNote' ? 'note' : 'hdriFile'] = t.value; }
  if (!noteT) { noteT = setTimeout(flush, 200); status(); } // 一直寫也會每 0.2 秒存一次
});
document.addEventListener('change', e => {
  const t = e.target, fs = t.files ? [...t.files] : [];
  if (t.dataset?.photo && fs.length) { addPhotos(fs, t.dataset.photo, t.dataset.take); t.value = ''; }
  if (t.id === 'dirDate') renderSheet();
  if (t.id === 'restoreFile' && fs[0]) pickRestore(fs[0]);
});
document.addEventListener('toggle', e => { if (e.target.dataset?.open) S.open[e.target.dataset.open] = e.target.open; }, true);
document.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return; // 注音選字的 Enter 不算送出
  if (e.key === 'Escape' && S.sheet) return act.cancel();
  if (e.key === 'Enter' && e.target.id === 'other') { e.preventDefault(); $('#sheet .row .btn')?.click(); }
  if (e.key === 'Enter' && e.target.dataset?.doc === 'title') e.target.blur();
  if (e.key === 'Enter' && e.target.id === 's-who') act.setup();
});

/* ---------- 按鈕 ---------- */
const place = () => ({ k: 'place', id: S.view === 'shot' ? S.shotId : '', dir: S.dir, view: S.view, project: S.set.project, t: Date.now() });
// 超過這麼久沒動，就當作已經是下一個拍攝日
const NIGHT = 6 * 3600000;
const go = v => { flush(); if (S.view === 'shot' && shot()) S.dir = dirOf(shot()); if (S.view === 'doc' && doc()) S.dir = dirOf(doc()); if (v !== S.view && ['home', 'day', 'projects'].includes(v) && !(S.view === 'shot' || S.view === 'doc')) S.flt = { q: '', st: '' }; S.view = v; S.sheet = null; S.chain = null; if (v !== 'backup') { S.backup = null; S.restore = null; } save({ kv: [place()] }); render(); };
const act = {
  undo, retry: retrySave, go: d => go(d.v),
  async setup() { const p = $('#s-proj').value.trim(), w = $('#s-who').value.trim(); if (!p) { $('#s-proj').focus(); return toast('先填專案名稱'); } Object.assign(S.set, { project: p, projects: [...new Set([...S.set.projects, p])], recorder: w, recorders: w ? [...new Set([...S.set.recorders, w])] : S.set.recorders }); saveSet(); navigator.storage?.persist?.().catch(() => {}); startProj(); },
  tryHere() { S.installed = true; render(); },
  open(d) { S.shotId = d.id; S.dir = dirOf(shot()); S.dirAt = Date.now(); S.cam = shot().cams[0].name; S.view = 'day'; go('shot'); toLast(); },
  openDir(d) { S.dir = { ep: d.ep, date: d.date }; S.dirAt = Date.now(); go('day'); },
  newDir() { S.sheet = { type: 'dir', i: 'ep', ep: M.sortFolders(M.folders(mineShots(), docRows()))[0]?.ep || '', date: M.localDate(), fresh: true }; renderSheet(); },
  editDir() { S.sheet = { type: 'dir', i: 'ep', ...S.dir, edit: M.dirKey(S.dir), fresh: true }; renderSheet(); },
  dirOk() {
    const h = S.sheet, to = { ep: M.normEp(h.ep), date: $('#dirDate').value || h.date }, k = M.dirKey(to); S.sheet = null;
    const row = () => S.docs.push({ k: `dir:${h.id ||= M.uid()}`, id: h.id, type: 'dir', project: S.set.project, ...to, createdAt: Date.now(), updatedAt: Date.now(), deletedAt: null });
    if (!h.edit) { if (!M.folders(mineShots(), docRows()).some(d => d.key === k)) commit(`新增 ${M.dirLabel(to)}`, [], row, { quiet: true }); return act.openDir(to); }
    if (h.edit === k) return render();
    const list = mineShots().filter(s => M.dirKey(s) === h.edit);
    commit(`改成 ${M.dirLabel(to)}`, list.map(s => s.id), () => { S.dir = to; list.forEach(s => Object.assign(s, to)); docRows().filter(d => M.dirKey(d) === h.edit).forEach(d => Object.assign(d, to)); });
  },
  delDir() { const k = S.sheet.edit; S.sheet = null; S.view = 'home'; commit('已刪除空的資料夾', [], () => docRows().filter(d => M.dirKey(d) === k).forEach(d => { d.deletedAt = Date.now(); })); },
  pickDir(d) { S.sheet.d = Number(d.v); renderSheet(); },
  flt(d) { S.flt.st = S.flt.st === d.v ? '' : d.v; render(); }, sort() { S.sheet = { type: 'sort' }; renderSheet(); },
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
    // 跨夜拍攝、特地打開舊日期補記，都放原本那天；從昨天一直開著沒動，才預設今天。兩個都列出來讓人選
    const old = here.date < today, k = M.dirKey(here), last = Math.max(S.dirAt || 0, ...mineShots().filter(s => M.dirKey(s) === k).map(s => lastEdit(s, live(s.id))));
    S.sheet = { type: 'shot', dirs: old ? [here, { ...here, date: today }] : [here], d: old && Date.now() - last > NIGHT ? 1 : 0, ep: here.ep, scene: prev && M.normEp(prev.ep) === here.ep ? prev.scene : '', shotNo: '', prev, samePos: false, fresh: true };
    S.sheet.i = filled(S.sheet.scene) ? 'shotNo' : 'scene'; renderSheet();
  },
  editShot() { const s = shot(); S.sheet = { type: 'shot', edit: s.id, ep: s.ep, scene: s.scene, shotNo: s.shotNo, i: 'shotNo', fresh: true }; renderSheet(); },
  samePos() { S.sheet.samePos = !S.sheet.samePos; renderSheet(); },
  shotOk() {
    const h = S.sheet; S.sheet = null;
    if (h.edit) return commit('改場次和鏡號', h.edit, () => Object.assign(shot(), { ep: h.ep, scene: h.scene, shotNo: h.shotNo }));
    const to = h.dirs[h.d], s = M.newShot({ project: S.set.project, ...to, cfg: cfgOf(), scene: h.scene, shotNo: h.shotNo, recorder: S.set.recorder, device: S.set.device, prev: h.prev, samePos: h.samePos });
    commit(`新鏡頭 ${M.sceneLabel(s)}`, s.id, () => { S.shots.push(s); s.updatedAt++; for (const c of s.cams) if (roll()[c.name] && filled(roll()[c.name].clip)) roll()[c.name].carried = true; S.shotId = s.id; S.dir = to; S.cam = s.cams[0].name; S.view = 'shot'; });
    save({ kv: [place()] });
  },
  delShot() { const id = S.sheet.edit; S.sheet = null; S.dir = dirOf(shot()); S.view = 'day'; commit(`已刪除 ${M.sceneLabel(shot())}`, id, () => { S.shots.find(s => s.id === id).deletedAt = Date.now(); }); },
  cam(d) { S.cam = d.v; render(); }, addCam() { S.sheet = { type: 'addCam' }; renderSheet(); },
  addCamDo(d) { S.sheet = null; const from = shot().cams.find(c => c.name === S.cam); S.cam = d.v; commit(`加 ${d.v} 機`, S.shotId, () => shot().cams.push(M.addedCam(d.v, from, cfgOf()))); },
  rmCam() { const n = S.cam; if (live(S.shotId).some(t => t.cams[n])) return toast(`${n} 機已經有 Take，不能移除。這條沒錄的話，點下面的檔號設成沒錄。`); commit(`移除 ${n} 機`, S.shotId, () => { const s = shot(); s.cams = s.cams.filter(c => c.name !== n); if (!s.cams.some(c => c.on)) s.cams[0].on = true; }); },
  field(d) { S.chain = null; if (d.l === 'take') return openField({ l: 'take', take: S.sheet.id, cam: d.cam, f: d.f }, { ...S.sheet, pd: null }); openField(d.l === 'cam' ? { l: 'cam', cam: S.cam, f: d.f } : { l: 'shot', f: d.f }); },
  chain() { S.chain = { skip: new Set(), left: 0 }; nextChain(); },
  skip() { const t = S.sheet.t; S.chain.skip.add(`${t.cam || ''}/${t.f}`); S.sheet = null; nextChain(); },
  missList() { S.sheet = { type: 'miss' }; renderSheet(); },
  ok() { finishField(fieldValue()); }, clear() { finishField(''); }, unk() { finishField(UNKNOWN); },
  opt(d) { const h = S.sheet; h.other = $('#other')?.value || ''; if (!h.f.multi) return finishField(d.v); const c = [].concat(h.sel || []); h.sel = c.includes(d.v) ? c.filter(x => x !== d.v) : [...c, d.v]; renderSheet(); },
  num(d) { const h = S.sheet; if (!h.range) return finishField(d.v); if (h.i) { h.b = d.v; return finishField(fieldValue()); } h.a = d.v; h.i = 1; h.fresh = true; renderSheet(); },
  range(d) { const h = S.sheet; h.range = !!d.v; h.i = h.range && filled(h.a) ? 1 : 0; h.fresh = true; renderSheet(); },
  slot(d) { const h = S.sheet; h.i = h.type === 'field' ? Number(d.v) : d.v; h.fresh = true; renderSheet(); }, key(d) { if (d.v) press(d.v); },
  scope(d) { const h = S.sheet; S.sheet = null; setField(h.t, h.f, h.value, d.v, h.sync); after(); },
  sync() { const h = S.sheet; h.other = $('#other')?.value ?? h.other; h.sync = h.sync.length ? [] : h.mates; h.touched = true; renderSheet(); },
  chip(d) { const f = shotField[d.f]; commit(`${f.short || f.label} ${d.v}`, S.shotId, () => { const F = shot().fields; if (f.multi) { const c = F[d.f] || []; F[d.f] = c.includes(d.v) ? c.filter(x => x !== d.v) : [...c, d.v]; if (!F[d.f].length) delete F[d.f]; } else if (F[d.f] === d.v) delete F[d.f]; else F[d.f] = d.v; }, { quiet: true }); },
  quick(d) { commit(d.v, S.shotId, () => { const F = shot().fields, c = words(F.remark); F.remark = (c.includes(d.v) ? c.filter(x => x !== d.v) : [...c, d.v]).join('、'); if (!F.remark) delete F.remark; }, { quiet: true }); },
  log(d) { flush(); log(d.k || 'take', d.r); },
  file(d) { openFile(d.cam); }, takeFile(d) { openFile(d.cam, S.sheet.id, null, S.sheet); },
  clip(d) { const h = S.sheet; h.clip = Math.max(1, Number(h.clip || 0) + Number(d.v)); h.i = 'clip'; h.fresh = true; renderSheet(); }, card() { const h = S.sheet; h.card = Number(h.card || 0) + 1; h.clip = 1; h.i = 'clip'; h.fresh = true; renderSheet(); },
  camOn(d) { const h = S.sheet, p = h.pend; S.sheet = null; commit(`${h.cam} 機`, S.shotId, () => { const c = shot().cams.find(x => x.name === h.cam); c.on = d.v !== 'off'; if (d.v === 'once') c.once = true; else delete c.once; }, { quiet: true }); renderSheet(); if (p && shot().cams.some(c => c.on && !c.once)) log(p.kind, p.result); },
  fileOk() { fileOk(); }, fileDo(d) { fileOk(d.v); },
  logNoFile() { const h = S.sheet; S.sheet = null; log(h.pend.kind, h.pend.result, true); },
  nextSlot() { const h = S.sheet, l = h.type === 'file' ? ['card', 'clip'] : h.edit ? ['ep', 'scene', 'shotNo'] : ['scene', 'shotNo']; h.i = l[(l.indexOf(h.i) + 1) % l.length]; h.fresh = true; renderSheet(); },
  nextNo() { S.sheet = { type: 'no', a: M.upcomingNo(shot(), live(S.shotId)), fresh: true }; renderSheet(); },
  takeNo() { const t = S.takes.find(x => x.id === S.sheet.id); S.sheet = { type: 'no', take: t.id, a: t.no, fresh: true, back: S.sheet }; renderSheet(); },
  noOk() { const h = S.sheet, n = Number(h.a); if (!n) return toast('先填號碼'); S.sheet = h.back || null; commit(`Take 號碼 ${n}`, S.shotId, () => { if (h.take) S.takes.find(x => x.id === h.take).no = n; else if (n === M.nextTakeNo(live(S.shotId))) delete shot().nextNo; else shot().nextNo = n; }); renderSheet(); },
  addTakeCam(d) { const t = S.takes.find(x => x.id === S.sheet.id), near = live(t.shotId).filter(x => x.seq < t.seq && x.cams[d.cam]).pop(); commit(`補上 ${d.cam} 機`, S.shotId, () => { t.cams[d.cam] = { card: null, clip: null, result: Object.values(t.cams)[0]?.result || 'OK', diff: clone(near?.cams[d.cam].diff || {}) }; }); openFile(d.cam, t.id, null, S.sheet); },
  dropCam() { const h = S.sheet; if (!filled(S.takes.find(x => x.id === h.take).cams[h.cam].clip)) return act.dropDo({ v: '' }); S.sheet = { type: 'drop', take: h.take, cam: h.cam, back: h.back }; renderSheet(); },
  dropDo(d) { const h = S.sheet, t = S.takes.find(x => x.id === h.take), all = projTakes(), later = M.laterSameCard(all, t, h.cam); S.sheet = h.back; commit(`${takeName(t)} 拿掉 ${h.cam} 機`, [...new Set([t.shotId, ...(d.v ? later.map(x => x.shotId) : [])])], () => M.dropTakeCam(all, roll(), t, h.cam, !!d.v)); renderSheet(); },
  noDraw(d, el) { if (S.over.pad.count() && !S.over.sure) { S.over.sure = true; el.textContent = '確定不存？'; setTimeout(() => { if (S.over) { S.over.sure = false; el.textContent = '不存'; } }, 3000); return; } dropDraft(); closeOver(); },
  draftOpen: openDraft,
  renProj() { S.sheet = { type: 'renProj' }; renderSheet(); },
  async renProjOk() {
    const a = S.set.project, n = $('#other').value.trim(); if (!n || n === a) return act.cancel(); if (S.set.projects.includes(n) || S.shots.some(s => s.project === n) || S.docs.some(d => d.project === n)) return toast('已經有這個專案名稱');
    const list = S.shots.filter(s => s.project === a); list.forEach(s => { s.project = n; });
    S.set.project = n; S.set.projects = S.set.projects.map(p => (p === a ? n : p)); if (S.rolls.v[a]) { S.rolls.v[n] = S.rolls.v[a]; delete S.rolls.v[a]; }
    const ds = S.docs.filter(d => d.project === a); ds.forEach(d => { d.project = n; }); if (S.projs.v[a]) { S.projs.v[n] = S.projs.v[a]; delete S.projs.v[a]; }
    const bs = S.snaps.filter(x => x.cfg?.project === a); bs.forEach(x => { x.cfg.project = n; });
    S.undo = []; S.sheet = null; save({ shots: list, snapshots: bs, kv: [S.set, S.rolls, S.projs, ...ds] }); render(); toast('改好了');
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
  delPhoto() { const id = S.over.id; closeOver(); commit('已刪除照片', S.shotId, () => { shot().photos.find(p => p.id === id).deletedAt = Date.now(); }); },
  draw() { openDraw(S.over.id); }, sketch(d) { openDraw(null, d.k || 'note'); }, saveDraw,
  tool(d) { S.over.pad.tool(d.v); document.querySelectorAll('.tl button').forEach(x => x.classList.toggle('on', x.dataset.v === d.v)); },
  rmSel() { S.over.pad.removeSel(); },
  pen(d, el) { if (S.over.pad.color(d.v)) return; act.tool({ v: 'pen' }); document.querySelectorAll('.pen').forEach(x => x.classList.toggle('on', x === el)); }, thick(d, el) { S.over.pad.size(el.classList.toggle('on') ? 2.6 : 1); }, penUndo() { S.over.pad.undo(); },
  mkBackup(d) { mkBackup(d.v, Number(d.lost || 0)); }, share, bkReset() { S.backup = null; render(); }, rsReset() { S.restore = null; render(); }, pick(d) { S.restore.pick[d.id] = !!d.v; render(); }, doRestore,
  restoreShot(d) { commit('已救回鏡頭', d.id, () => { S.shots.find(s => s.id === d.id).deletedAt = null; M.bumpRoll(roll(), projTakes()); }); warnDup(); },
  restoreTake(d) { const t = S.takes.find(x => x.id === d.id); commit('已救回 Take', t.shotId, () => { t.deletedAt = null; const p = S.shots.find(s => s.id === t.shotId).project; M.bumpRoll(S.rolls.v[p] ||= {}, projTakes(p)); }); warnDup(); },
  restorePhoto(d) { commit('已救回照片', d.s, () => { S.shots.find(s => s.id === d.s).photos.find(p => p.id === d.id).deletedAt = null; }); },
  unbin(d) {
    const x = S.snaps.find(s => s.id === d.id), t = x.txt;
    if (t) return commit('文字', t.shotId, () => { const o = t.takeId ? S.takes.find(y => y.id === t.takeId) : shotOf(t.shotId).fields, k = t.takeId ? 'note' : t.f, now = o[k] || ''; o[k] = !now || t.text.includes(now) ? t.text : `${now}\n${t.text}`; });
    commit('已救回攝影機設定', [], () => { const c = S.projs.v[x.cfg.project] ||= { cams: [] }, y = c.cams.find(z => z.name === x.cfg.cam.name); if (!y) c.cams.push(clone(x.cfg.cam)); else for (const k of PRESET) if (!filled(y[k])) y[k] = x.cfg.cam[k]; c.cams.sort((a, b) => CAM_NAMES.indexOf(a.name) - CAM_NAMES.indexOf(b.name)); c.updatedAt = Date.now(); });
  },
  async restoreSnap(d) {
    const x = S.snaps.find(s => s.id === d.id);
    if (x.doc) try { await queue; const m = S.docs.find(y => y.id === x.doc.id); await DB.write({ kv: [{ ...x.doc, project: m.project }], snapshots: [{ id: M.uid(), at: Date.now(), doc: clone(m) }] }, { snapshots: [x.id] }); S.undo = []; await loadAll(); render(); return toast('換回來了'); } catch { return toast('沒有成功，資料沒有動'); }
    const cur = S.takes.filter(t => t.shotId === x.shot.id), n = { id: M.uid(), at: Date.now(), shot: clone(S.shots.find(s => s.id === x.shot.id)), takes: clone(cur) }; try { await queue; const p = n.shot.project, rolls = clone(S.rolls); x.shot = { ...x.shot, project: p }; M.bumpRoll(rolls.v[p] ||= {}, [...projTakes(p).filter(t => t.shotId !== x.shot.id), ...x.takes.filter(t => !t.deletedAt)]); await DB.write({ shots: [x.shot], takes: x.takes, snapshots: [n], kv: [rolls] }, { snapshots: [x.id], takes: cur.filter(t => !x.takes.some(y => y.id === t.id)).map(t => t.id) }); S.undo = []; await loadAll(); render(); toast('換回來了'); } catch { toast('沒有成功，資料沒有動'); } },
  cancel() { const h = S.sheet; if (h?.pend) setTimeout(() => toast('這一條還沒有記'), 0); if (h?.type === 'take') flush(); if (S.chain) S.chain = null; S.sheet = h?.ask ? { ...h, ask: 0 } : h?.back || null; render(); },
  // 點旁邊的空白：已經打的不會不見
  close() { const h = S.sheet; if (h.type === 'field') { const v = fieldValue(), c = getVal(h.t); if (JSON.stringify(v || '') !== JSON.stringify(c || '') && filled(v)) { S.chain = null; return finishField(v); } } if (h.type === 'file' && !h.pend && !h.ask && !h.fresh && filled(h.clip) && filled(h.card)) return fileOk(); act.cancel(); },
  update() { S.update.postMessage('go'); },
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  // iPad 點按鈕時文字框不會自己結束；先收好文字，復原才不會把別的動作一起帶走
  const ae = document.activeElement; if (ae?._b && ae !== el) ae.blur();
  S.set.lastActive = Date.now(); if (el.dataset.act !== 'log') lastLog = 0; // 中間做過別的事就不算連點
  act[el.dataset.act]?.(el.dataset, el);
});

/* ---------- 頁面縮放 ---------- */
// 放大後版面會重排，不會跑出畫面外。寬度用縮放後的來算，所以斷點用 class，不用 media query。
function applyZoom() {
  const z = S.set.zoom || 1, el = document.documentElement, w = innerWidth / z;
  el.style.setProperty('--z', z);
  for (const [c, on] of [['w900', w <= 900], ['w680', w <= 680], ['h760', innerHeight / z <= 760]]) el.classList.toggle(c, on);
}
function setZoom(v) { const z = Math.min(1.6, Math.max(0.7, Math.round(v * 20) / 20)); if (z === (S.set.zoom || 1)) return; S.set.zoom = z; applyZoom(); toast(`${Math.round(z * 100)}%`); }
let pinch = null;
const gap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
document.addEventListener('touchstart', e => { if (e.touches.length === 2 && !S.over) pinch = { d: gap(e.touches), z: S.set.zoom || 1 }; }, { passive: true });
document.addEventListener('touchmove', e => { if (!pinch || e.touches.length !== 2) return; e.preventDefault(); setZoom(pinch.z * gap(e.touches) / pinch.d); }, { passive: false });
for (const ev of ['touchend', 'touchcancel']) document.addEventListener(ev, e => { if (pinch && e.touches.length < 2) { pinch = null; saveSet(); } });
document.addEventListener('gesturestart', e => e.preventDefault()); // 不用 Safari 自己的放大
addEventListener('resize', applyZoom);

/* ---------- 啟動 ---------- */
async function loadAll() {
  const [shots, takes, snaps, kv] = await Promise.all([DB.all('shots'), DB.all('takes'), DB.all('snapshots'), DB.all('kv')]);
  Object.assign(S, { shots, takes, snaps });
  S.drafts = kv.filter(x => x.k.startsWith('draft:'));
  S.docs = kv.filter(x => x.k.startsWith('dir:') || x.k.startsWith('doc:'));
  for (const x of kv) { if (x.k === 'projs') { S.projs = x; for (const p of Object.keys(x.v)) x.v[p] = M.fixCfg(x.v[p]); } if (x.k === 'settings') S.set = { ...S.set, ...x }; if (x.k === 'rolls') S.rolls = x; if (x.k === 'backed') S.backed = x; }
  // 有鏡頭的專案一定要在清單上，不然會找不到
  S.set.projects = [...new Set([...S.set.projects, ...shots.filter(s => !s.deletedAt).map(s => s.project), ...S.docs.filter(d => !d.deletedAt).map(d => d.project)])];
  const was = kv.find(x => x.k === 'place'), at = was?.id, on = d => d === M.localDate() || Date.now() - (was?.t || 0) < NIGHT; // 過午夜重開，還是回到原本那裡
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
  if (S.trial || !('serviceWorker' in navigator)) { S.offline = '試用版不能離線使用。'; return; }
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
  S.installed = S.trial || !ios || navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (!S.trial) try { await oneWindow(); } catch { /* 不支援就照常 */ }
  if (S.trial) try { await DB.open(); } catch { DB.useMemory(); }
  try { if (!S.trial) await DB.open(); await loadAll(); } catch (e) { $('#view').innerHTML = `<section class="setup"><h1>打不開資料</h1><p>${esc(e?.message || e)}</p><p>不要刪除圖示，資料可能還在。先重開一次 iPad，再打開這個工具。</p></section>`; return; }
  if (!S.set.device) { S.set.device = M.uid(); saveSet(); }
  if (S.set.project && S.set.lastActive && Date.now() - S.set.lastActive > 30 * 60000) S.askWho = true;
  S.set.lastActive = Date.now();
  render(); toLast(); setupOffline();
})();
