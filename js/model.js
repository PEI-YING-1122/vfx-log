// 資料規則：純函式，不碰畫面和儲存，方便測試。
import { CAM_FIELDS, SHOT_FIELDS, INFO_FIELDS, CARD, SCHEMA_VERSION, UNKNOWN, camField, TAKE_KINDS, PRESET } from './fields.js';

export const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID()
  : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
export const pad = (n, w) => String(n).padStart(w, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
export const clone = o => JSON.parse(JSON.stringify(o));
const filled = v => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
export { filled };

// ---- 檔號 ----
// 卡號 A049、檔號 C009。空拍、水底機沒有固定英文代號，用 D、W 只會造成誤會，所以直接用機名。
export const cardName = (cam, card) => (filled(card) ? `${cam}${pad(card, 3)}` : `${cam}???`);
export const clipName = clip => (filled(clip) ? `C${pad(clip, 3)}` : 'C???');
export const fileName = (cam, c) => `${cardName(cam, c.card)}_${clipName(c.clip)}`;

export const sceneLabel = s => `${filled(s.ep) ? `EP${pad(s.ep, 2)}_` : ''}S${filled(s.scene) ? s.scene : '?'}-${filled(s.shotNo) ? s.shotNo : '?'}`;
export const boardLabel = (s, cam) => `${filled(s.ep) ? `EP${pad(s.ep, 2)}_` : ''}S${filled(s.scene) ? s.scene : '?'}-${filled(cam?.base?.board) ? cam.base.board : (filled(s.shotNo) ? s.shotNo : '?')}`;

// ---- 建立 ----
export function newCam(name, from) {
  const base = {};
  if (from) for (const f of CAM_FIELDS) if (f.keep && filled(from.base[f.id])) base[f.id] = clone(from.base[f.id]);
  return { name, on: true, base, diff: {}, info: keepInfo(from), ...(from?.at ? { at: { ...from.at } } : {}) };
}
// 每台機自己的內容。內外、時段、劇中地、組別先帶一樣的，之後各改各的；CG、備註、景別留空，不連動。
const keepInfo = from => Object.fromEntries(INFO_FIELDS.filter(f => f.keep && filled(from?.info?.[f.id])).map(f => [f.id, clone(from.info[f.id])]));

// ---- 舊資料升級 ----
// 第 1、2 版：CG、備註等整張共用一份（shot.fields），資料夾用「集」。讀進來時每台機各給一份，劇中內容先用原本的集數。
// 只在記憶體裡換，原本存的不動，等那張真的有修改才寫回去；同一份資料換幾次結果都一樣。
export function upShot(s) {
  if (!s || s.schema >= 3) return s;
  const old = s.fields || {};
  for (const c of s.cams) c.info = { ...clone(old), ...(c.info || {}) };
  s.fields = {}; s.story ??= epLabel(s.ep); s.schema = 3;
  return s;
}
export function upDoc(d) { if (d && d.story === undefined) { d.story = epLabel(d.ep); delete d.ep; } return d; }
export function upSnap(x) {
  if (x.shot) upShot(x.shot);
  if (x.doc) upDoc(x.doc);
  return x;
}

// 專案基本設定 cfg：{ cams: [{ name, model, res, at: { model, res } }] }。
// 每個值都記得是什麼時候填的（cam.at），現場改的和專案設定，後填的那個算數。
// 早期版本把 at 存成一個數字。那時的鏡頭沒有記現場改的時間，比不出先後，所以設定的時間當 0：現場的值留著，空的才補
export function fixCfg(cfg) {
  if (!cfg || !Array.isArray(cfg.cams)) return { cams: [] };
  const old = Math.max(0, ...cfg.cams.map(c => (typeof c.at === 'number' ? c.at : 0)));
  for (const c of cfg.cams) if (c.at && typeof c.at !== 'object') c.at = {};
  if (!cfg.updatedAt && cfg.cams.some(c => PRESET.some(k => filled(c[k])))) cfg.updatedAt = Math.max(1, old, ...cfg.cams.flatMap(c => Object.values(c.at || {})));
  return cfg;
}
export function applyPreset(cam, cfg) {
  const p = cfg?.cams.find(c => c.name === cam.name);
  if (p) for (const k of PRESET) if (filled(p[k]) && (!filled(cam.base[k]) || (p.at?.[k] || 0) > (cam.at?.[k] || 0))) { cam.base[k] = p[k]; (cam.at ||= {})[k] = p.at?.[k] || 0; }
  return cam;
}
// 同一顆加一台機：只抄同步的設定，機型和鏡頭每台不同，不抄。有這台的專案設定就用專案的；
// 但兩台專案設定本來一樣、A 機現場又改過，就跟著 A 機，因為拍的是同一場。
export function addedCam(name, from, cfg) {
  const eff = effective(from), base = {}, of = n => cfg?.cams.find(c => c.name === n) || {}, mine = of(name), his = of(from.name);
  for (const f of CAM_FIELDS) if (f.sync && filled(eff[f.id])) base[f.id] = clone(eff[f.id]);
  const n = { ...newCam(name), base, info: keepInfo(from) };
  for (const k of PRESET) if (filled(mine[k])) {
    const follow = filled(base[k]) && his[k] === mine[k] && (from.at?.[k] || 0) > Math.max(his.at?.[k] || 0, mine.at?.[k] || 0);
    if (!follow) base[k] = mine[k];
    (n.at ||= {})[k] = follow ? from.at[k] : mine.at?.[k] || 0;
  }
  return n;
}

// 開新鏡頭。prev：上一顆。samePos：機位和鏡頭都沒動，全部沿用。
export function newShot({ project, story = '', ep = '', scene = '', shotNo = '', date = localDate(), recorder = '', device = '', prev = null, samePos = false, cfg = null }) {
  const now = Date.now();
  const s = { id: uid(), schema: SCHEMA_VERSION, project, story, date, ep, scene, shotNo, recorder, device, fields: {}, cams: [], photos: [], createdAt: now, updatedAt: now, deletedAt: null };
  if (prev?.cams.length) {
    // 上一顆已經停用的機器不帶過來，要用再加
    s.cams = (prev.cams.some(c => c.on) ? prev.cams.filter(c => c.on) : prev.cams).map(c => {
      const eff = { ...c, base: { ...c.base, ...c.diff } };
      const n = newCam(c.name, eff);
      if (samePos) for (const f of CAM_FIELDS) if (f.id !== 'board' && filled(eff.base[f.id])) n.base[f.id] = clone(eff.base[f.id]);
      return applyPreset(n, cfg);
    });
  } else s.cams = [applyPreset(newCam(cfg?.cams[0]?.name || 'A'), cfg)];
  return s;
}

// ---- Take ----
export const liveTakes = (takes, shotId) => takes.filter(t => t.shotId === shotId && !t.deletedAt).sort((a, b) => a.seq - b.seq);
// 板上的號碼和自動編號不同時，人可以指定下一條的號碼（shot.nextNo）
export const upcomingNo = (shot, live) => shot.nextNo || nextTakeNo(live);
export const nextTakeNo = takes => takes.reduce((m, t) => (t.kind === 'take' ? Math.max(m, t.no) : m), 0) + 1;

// roll：每台機「下一個檔號」，整個專案共用一份，例如 { A: { card: 49, clip: 13 } }。
// 不放在鏡頭裡，這樣回頭補拍上一顆時，檔號仍然接著往下走。
// 記一條：回傳 take，並把有錄的機器往下推一號。
export function logTake(shot, takes, roll, { kind = 'take', result = 'OK', by = '', device = '', hdriFile = '' } = {}) {
  const live = liveTakes(takes, shot.id);
  const now = Date.now();
  const t = { id: uid(), schema: SCHEMA_VERSION, shotId: shot.id, kind, no: kind === 'take' ? upcomingNo(shot, live) : null, seq: live.reduce((m, x) => Math.max(m, x.seq), 0) + 1, cams: {}, note: '', tags: [], by, device, at: now, updatedAt: now, deletedAt: null };
  if (kind === 'take') delete shot.nextNo;
  if (kind === 'hdri') { t.hdriFile = hdriFile; return t; } // HDRI 用另一台相機拍，不佔檔號
  for (const c of shot.cams) {
    if (!c.on) continue;
    if (c.once) { delete c.once; continue; } // 只有這一條沒錄
    const r = roll[c.name] || (roll[c.name] = { card: null, clip: null });
    t.cams[c.name] = { card: r.card, clip: r.clip, result, diff: clone(c.diff) };
    if (filled(r.clip)) r.clip = Number(r.clip) + 1;
    r.day = localDate(new Date(now));
    delete r.carried;
  }
  return t;
}
// 檔號還沒填，或是昨天留下來的，記錄前要先確認。
export const rollNeedsCheck = (r, today = localDate()) => !r || !filled(r.card) || !filled(r.clip) || (r.day && r.day !== today);

// 同一台機、同一張卡，檔號比這條大的，不管在哪一顆鏡頭。all：整個專案還在的 Take。
export const laterSameCard = (all, take, camName) => {
  const o = take.cams[camName];
  return filled(o.clip) ? all.filter(t => t.id !== take.id && t.cams[camName] && filled(t.cams[camName].clip) && t.cams[camName].card === o.card && Number(t.cams[camName].clip) > Number(o.clip)) : [];
};
// Take 從別的路進來（救回、補上一台機、換回舊版）之後：下一號一定要比這張卡已知的都大。
export function bumpRoll(roll, all) {
  for (const [n, r] of Object.entries(roll)) {
    if (!filled(r.card) || !filled(r.clip)) continue;
    const top = Math.max(0, ...all.map(t => t.cams[n]).filter(c => c && c.card === r.card && filled(c.clip)).map(c => Number(c.clip)));
    if (Number(r.clip) <= top) { r.clip = top + 1; r.carried = true; }
  }
}
// 這台機這條其實沒錄。close：後面的往前補一號，下一條也是。
export function dropTakeCam(all, roll, take, camName, close) {
  const later = laterSameCard(all, take, camName), o = take.cams[camName], r = roll[camName];
  delete take.cams[camName];
  if (!close || !filled(o.clip)) return;
  for (const t of later) t.cams[camName].clip = Number(t.cams[camName].clip) - 1;
  if (r && r.card === o.card && filled(r.clip) && Number(r.clip) > Number(o.clip)) r.clip = Number(r.clip) - 1;
}
// 改一條的檔號。原本空白：後面空白的依序補上。shift：後面的（含別顆鏡頭）一起改。回傳連帶改了幾條。
export function setTakeFile(all, roll, take, camName, card, clip, { shift = false } = {}) {
  const tc = take.cams[camName], old = { card: tc.card, clip: tc.clip }, later = laterSameCard(all, take, camName);
  const r = roll[camName] || (roll[camName] = { card: null, clip: null });
  tc.card = card; tc.clip = clip;
  let n = 0;
  if (!filled(clip)) return n;
  if (!filled(old.clip)) {
    let next = Number(clip) + 1;
    for (const t of all.filter(x => x.shotId === take.shotId && x.seq > take.seq && x.cams[camName]).sort((a, b) => a.seq - b.seq)) {
      const x = t.cams[camName];
      if (filled(x.clip)) break;
      x.card = card; x.clip = next++; n++;
    }
    if (!filled(r.clip)) { r.card = card; r.clip = next; r.day = localDate(new Date(take.at)); }
    bumpRoll({ [camName]: r }, all);
    return n;
  }
  const d = Number(clip) - Number(old.clip);
  if (shift) for (const t of later) { const x = t.cams[camName]; x.card = card; x.clip = Number(x.clip) + d; n++; }
  // 改的是最後一條，或後面一起改：下一條也跟著接
  if ((shift || !later.length) && r.card === old.card && filled(r.clip) && Number(r.clip) > Number(old.clip)) { r.card = card; r.clip = Number(r.clip) + d; }
  bumpRoll({ [camName]: r }, all);
  return n;
}

// ---- 只記有變動的內容 ----
export const effective = (cam, diff = cam.diff) => ({ ...cam.base, ...diff });
export const same = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

// scope: 'next' 從下一條開始改；'all' 目前這個值之前就填錯，記成這個值的全部改
export function setCamField(shot, camName, fieldId, value, scope, takes = []) {
  const c = shot.cams.find(x => x.name === camName);
  if (PRESET.includes(fieldId)) (c.at ||= {})[fieldId] = Date.now();
  if (scope !== 'all') {
    if (same(value, c.base[fieldId])) delete c.diff[fieldId]; else c.diff[fieldId] = value;
    return;
  }
  const mine = liveTakes(takes, shot.id).map(t => t.cams[camName]).filter(Boolean);
  if (fieldId in c.diff && mine.length) {
    const cur = c.diff[fieldId]; // 錯的是中途改過的那個值，鏡頭層原本的值沒有錯
    for (const o of [c, ...mine]) if (fieldId in o.diff && same(o.diff[fieldId], cur)) { if (same(value, c.base[fieldId])) delete o.diff[fieldId]; else o.diff[fieldId] = value; }
    return;
  }
  if (filled(value)) c.base[fieldId] = value; else delete c.base[fieldId];
  for (const o of [c, ...mine]) if (fieldId in o.diff && same(o.diff[fieldId], value)) delete o.diff[fieldId];
}
// 選 'all' 會改到哪幾條
export function wrongTakes(shot, takes, camName, fieldId) {
  const c = shot.cams.find(x => x.name === camName), cur = effective(c)[fieldId];
  return liveTakes(takes, shot.id).filter(t => t.cams[camName] && same(effective(c, t.cams[camName].diff)[fieldId], cur));
}
// 已經記了 Take、而且原本有值，才需要問「從下一條」還是「整顆」。
export function needScope(shot, takes, camName, fieldId, value) {
  const c = shot.cams.find(x => x.name === camName);
  const cur = effective(c)[fieldId];
  if (!filled(cur) || same(cur, value) || fieldId === 'board') return false;
  return liveTakes(takes, shot.id).some(t => t.cams[camName]);
}

export function setTakeField(shot, take, camName, fieldId, value) {
  const c = shot.cams.find(x => x.name === camName), tc = take.cams[camName];
  if (same(value, c?.base[fieldId])) delete tc.diff[fieldId];
  else tc.diff[fieldId] = value;
}

// ---- 多機同步 ----
// 現在的值一樣（或還沒填）的其他機器，預設跟著一起改；已經分開設定的不動。停用中的也跟，再啟用時才不會用舊設定記下去。
export function syncMates(shot, camName, fieldId) {
  if (!camField[fieldId].sync) return [];
  const cur = effective(shot.cams.find(c => c.name === camName))[fieldId];
  return shot.cams.filter(c => c.name !== camName).filter(c => { const v = effective(c)[fieldId]; return !filled(v) || same(v, cur); }).map(c => c.name);
}
export function setCamFields(shot, camNames, fieldId, value, scope, takes) {
  const live = liveTakes(takes, shot.id);
  for (const n of camNames) setCamField(shot, n, fieldId, value, scope === 'next' && live.some(t => t.cams[n]) ? 'next' : 'all', takes);
}

// ---- 整理：專案 > 劇中內容／日期 > 場記表和備註文件 ----
export const normEp = v => { const x = String(v ?? '').trim(); return /^\d+$/.test(x) ? String(Number(x)) : x; };
export const normStory = v => String(v ?? '').trim().replace(/\s+/g, ' ');
export const dirKey = x => `${normStory(x.story)}|${x.date || ''}`;
export const epLabel = ep => (filled(normEp(ep)) ? `EP${pad(normEp(ep), 2)}` : '');
export const dirLabel = x => [normStory(x.story), x.date || '沒有日期'].filter(Boolean).join('　');
// 劇中內容裡如果寫了 EP04、第 4 集，新鏡頭的「集」先幫忙帶
export const epFrom = v => normEp((/ep\s*0*(\d+)|第\s*0*(\d+)\s*集/i.exec(v || '') || []).slice(1).find(Boolean));
// 資料夾由場記表的劇中內容和日期自動歸類，不另外記「在哪個資料夾」，所以不會放錯或不見。rows：備註文件和空資料夾。
export function folders(shots, rows) {
  const m = new Map();
  const at = x => { const k = dirKey(x); if (!m.has(k)) m.set(k, { key: k, story: normStory(x.story), date: x.date || '', shots: [], docs: [] }); return m.get(k); };
  shots.forEach(s => at(s).shots.push(s));
  rows.forEach(r => { const d = at(r); if (r.type === 'doc') d.docs.push(r); });
  return [...m.values()];
}
const cmpNo = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'zh-Hant', { numeric: true });
export function sortFolders(list, how = 'new') {
  const day = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return [...list].sort(how === 'story' || how === 'ep' ? (a, b) => cmpNo(a.story, b.story) || day(a, b) : how === 'old' ? (a, b) => day(a, b) || cmpNo(a.story, b.story) : (a, b) => day(b, a) || cmpNo(a.story, b.story));
}
// 建立的先後，最新的在下面。「上一顆、下一顆」也照這個順序
export const byMade = (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
export function sortShots(list, how = 'new', statusOf = () => '') {
  const no = (a, b) => cmpNo(a.scene, b.scene) || cmpNo(a.shotNo, b.shotNo) || a.createdAt - b.createdAt, rank = { miss: 0, none: 1, done: 2 };
  return [...list].sort(how === 'scene' ? no : how === 'status' ? (a, b) => rank[statusOf(a)] - rank[statusOf(b)] || no(a, b) : byMade);
}
export function shotStatus(shot, takes) {
  if (!takes.some(t => t.shotId === shot.id && !t.deletedAt && t.kind === 'take')) return 'none';
  return missing(shot, takes).length ? 'miss' : 'done';
}
const words = q => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
export function shotMatches(shot, takes, q) {
  const text = [sceneLabel(shot), shot.story, epLabel(shot.ep), shot.date, shot.recorder, ...shot.cams.flatMap(c => [c.base.model, c.base.lens, ...Object.values(c.info).flat()]),
    ...takes.filter(t => t.shotId === shot.id && !t.deletedAt).flatMap(t => [t.note, ...t.tags, ...Object.entries(t.cams).map(([n, c]) => fileName(n, c))])].filter(filled).join('\n').toLowerCase();
  return words(q).every(w => text.includes(w));
}
export const docMatches = (d, q) => { const text = [d.title, d.text, d.story, d.date].join('\n').toLowerCase(); return words(q).every(w => text.includes(w)); };

// ---- 缺漏 ----
// 推、拉、橫移才問軌道長；手持、穩定器、搖臂不用軌道。
export const usesTrack = v => { const a = [].concat(v || []); return ['推', '拉', '橫移'].some(x => a.includes(x)) && !['手持', '穩定器', '搖臂', '空拍'].some(x => a.includes(x)); };
// 要做攝影機追蹤的鏡頭：要合成或加 CG，而且鏡頭會動。這時機高、到主體、角度才必填；定鏡、只修圖的不強制。
export const needsMatch = c => { const m = [].concat(c.base.move || []).filter(filled), t = [].concat(c.info.fxType || []); return m.some(x => x !== '定鏡') && ['CG', 'Key G', 'Key B'].some(x => t.includes(x)); };
export const mustCam = (f, c, move = c.base.move) => f.need === 'must' || (f.need === 'track' && usesTrack(move)) || (f.need === 'match' && needsMatch(c));
export function missing(shot, takes) {
  const out = [], live = liveTakes(takes, shot.id);
  for (const f of SHOT_FIELDS) {
    if (f.need !== 'must' || !CARD.includes(f.id)) continue;
    if (!filled(shot[f.id])) out.push({ where: 'shot', id: f.id, label: f.short || f.label });
  }
  if (!shot.photos.some(p => p.kind === 'frame' && !p.deletedAt)) out.push({ where: 'photo', id: 'frame', label: '畫面照片' });
  for (const c of shot.cams) {
    const used = live.some(t => t.cams[c.name]);
    if (!c.on && !used) continue;
    for (const f of CAM_FIELDS) {
      if (mustCam(f, c) && !filled(c.base[f.id])) out.push({ where: 'cam', cam: c.name, id: f.id, label: `${c.name} 機${f.short || f.label}` });
    }
    for (const f of INFO_FIELDS) if (f.need === 'must' && !filled(c.info[f.id]) && !(f.id === 'fxType' && filled(c.info.fxWhat))) out.push({ where: 'info', cam: c.name, id: f.id, label: `${c.name} 機${f.short || f.label}` }); // CG 內容：選類型或寫要做什麼，有一個就算
  }
  if (!live.some(t => t.kind === 'take')) out.push({ where: 'take', id: 'none', label: '還沒有 Take' });
  const nos = live.filter(t => t.kind === 'take').map(t => t.no);
  for (const n of new Set(nos.filter((x, i) => nos.indexOf(x) !== i))) out.push({ where: 'take', id: 'dup', label: `Take ${n} 有兩條` });
  for (const t of live) for (const [n, tc] of Object.entries(t.cams)) {
    const k = t.kind === 'take' ? `Take ${t.no}` : TAKE_KINDS[t.kind];
    if (!filled(tc.card) || !filled(tc.clip)) out.push({ where: 'takeFile', take: t.id, cam: n, id: 'file', label: `${k} ${n} 機檔號` });
  }
  return out;
}

// 同一台機、同一張卡、同一個檔號出現兩次，一定有一筆記錯。
export function duplicateFiles(shots, takes) {
  const seen = new Map(), dup = [];
  const by = new Map(shots.filter(s => !s.deletedAt).map(s => [s.id, s]));
  for (const t of takes) {
    const s = by.get(t.shotId);
    if (t.deletedAt || !s) continue;
    for (const [n, tc] of Object.entries(t.cams)) {
      if (!filled(tc.card) || !filled(tc.clip)) continue;
      const k = `${s.project}|${fileName(n, tc)}`;
      if (seen.has(k)) dup.push({ file: fileName(n, tc), a: seen.get(k), b: { shot: s, take: t } });
      else seen.set(k, { shot: s, take: t });
    }
  }
  return dup;
}

// 還原之後，下一個檔號要接在所有已知的檔案後面。all：這個專案還在的 Take；added：剛還原進來的 id。
export function rollAfterRestore(roll, all, added) {
  const last = {};
  for (const t of [...all].sort((a, b) => a.at - b.at)) for (const [n, c] of Object.entries(t.cams)) if (filled(c.card) && filled(c.clip)) last[n] = { t, c };
  for (const [n, { t, c }] of Object.entries(last)) {
    const r = roll[n];
    if (!r || !filled(r.clip) || added.has(t.id)) roll[n] = { card: c.card, clip: Number(c.clip) + 1, day: localDate(new Date(t.at)), carried: true };
  }
  bumpRoll(roll, all);
}

export const showVal = (f, v) => {
  if (!filled(v)) return '';
  if (v === UNKNOWN) return UNKNOWN;
  if (Array.isArray(v)) return v.join('、');
  if (typeof v === 'object') {
    const one = x => (filled(x) ? x : '?');
    return v.to === undefined ? `${f.prefix || ''}${one(v.from)}${f.unit ? ` ${f.unit}` : ''}` : `${f.prefix || ''}${one(v.from)} → ${one(v.to)}${f.unit ? ` ${f.unit}` : ''}`;
  }
  return `${f.prefix || ''}${v}${f.unit ? ` ${f.unit}` : ''}`;
};
export const diffText = diff => Object.entries(diff).map(([k, v]) => `${camField[k]?.short || camField[k]?.label || k} ${showVal(camField[k] || {}, v) || '清空'}`).join('、');
