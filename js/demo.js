// 示範版（網址加 ?demo）：給還沒用過的人看。內容和圖全部是編的，資料庫和正式版分開，不會碰到正式資料。
import * as M from './model.js';
import * as DB from './db.js';
import { fromCanvas, inkCanvas, picUrl } from './images.js';
import { stampList, makeStamp } from './stamps.js';

export const NAME = 'vfx-log-demo', PROJECT = '示範專案';

/* ---------- 圖：用畫的，不放任何真的照片 ---------- */
const rnd = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function sheet(w, h, bg) { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const c = cv.getContext('2d'); c.fillStyle = bg; c.fillRect(0, 0, w, h); c.lineCap = c.lineJoin = 'round'; return [cv, c]; }
const grad = (c, y0, y1, stops) => { const g = c.createLinearGradient(0, y0, 0, y1); stops.forEach(([p, v]) => g.addColorStop(p, v)); return g; };
function person(c, x, y, h, lean = 0) { // y 是腳底
  c.save(); c.translate(x, y); c.rotate(lean); const u = h / 8; c.beginPath(); c.arc(0, -7.3 * u, .62 * u, 0, 7); c.fill();
  c.lineWidth = 1.7 * u; c.beginPath(); c.moveTo(0, -5.8 * u); c.lineTo(0, -3.8 * u); c.stroke();
  c.lineWidth = .75 * u; c.beginPath(); c.moveTo(0, -3.6 * u); c.lineTo(-1.1 * u, -1.9 * u); c.lineTo(-1.9 * u, -.3 * u); c.moveTo(0, -3.6 * u); c.lineTo(1.2 * u, -2 * u); c.lineTo(.9 * u, -.3 * u); c.moveTo(-.4 * u, -5.9 * u); c.lineTo(-1.6 * u, -4.6 * u); c.lineTo(-.8 * u, -3.7 * u); c.moveTo(.4 * u, -5.9 * u); c.lineTo(1.5 * u, -4.9 * u); c.lineTo(2.3 * u, -5.7 * u); c.stroke(); c.restore();
}
function river(t, blue) { // 河堤：黃昏或夜，可以有藍幕
  const w = 1280, h = 720, [cv, c] = sheet(w, h, '#000'), r = rnd(7 + t);
  c.fillStyle = grad(c, 0, 430, t ? [[0, '#0d1626'], [1, '#33506b']] : [[0, '#24304d'], [.6, '#a8604f'], [1, '#eeb277']]); c.fillRect(0, 0, w, 430);
  c.fillStyle = t ? '#0b121c' : '#2b2a3c'; for (let x = 0; x < w; x += 46 + r() * 50) c.fillRect(x, 430 - 40 - r() * 120, 44 + r() * 40, 170);
  c.fillStyle = t ? '#e9cf86' : '#ffd9a0'; for (let i = 0; i < 60; i++) c.fillRect(r() * w, 340 + r() * 80, 4, 6);
  c.fillStyle = grad(c, 430, 560, t ? [[0, '#27425a'], [1, '#101c29']] : [[0, '#c98a63'], [1, '#3b3a52']]); c.fillRect(0, 430, w, 130);
  c.strokeStyle = 'rgba(255,255,255,.16)'; c.lineWidth = 2; for (let i = 0; i < 40; i++) { const x = r() * w, y = 440 + r() * 110; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 30 + r() * 70, y); c.stroke(); }
  c.fillStyle = t ? '#141a1c' : '#35312f'; c.beginPath(); c.moveTo(0, 590); c.lineTo(w, 520); c.lineTo(w, h); c.lineTo(0, h); c.fill();
  if (blue) { c.fillStyle = '#1f55c8'; c.fillRect(730, 170, 470, 400); c.strokeStyle = '#c9d6f5'; c.lineWidth = 4; for (let y = 220; y < 560; y += 105) for (let x = 790; x < 1190; x += 115) { c.beginPath(); c.moveTo(x - 11, y); c.lineTo(x + 11, y); c.moveTo(x, y - 11); c.lineTo(x, y + 11); c.stroke(); } c.fillStyle = '#20242a'; c.fillRect(722, 160, 8, 440); c.fillRect(1200, 160, 8, 430); }
  c.fillStyle = c.strokeStyle = '#0a0c0e'; person(c, 470, 660, 330, .1); person(c, blue ? 950 : 860, 610, 250, .08); return cv;
}
function hall(lit) { // 倉庫
  const w = 1280, h = 720, [cv, c] = sheet(w, h, '#1b1d1c'), r = rnd(3);
  c.fillStyle = '#2a2d2b'; c.fillRect(300, 150, 680, 330); c.strokeStyle = '#3c413e'; c.lineWidth = 8; for (const [a, b] of [[0, 300], [w, 980]]) { c.beginPath(); c.moveTo(a, 0); c.lineTo(b, 150); c.moveTo(a, h); c.lineTo(b, 480); c.stroke(); }
  c.fillStyle = lit ? '#f3d9a4' : '#8aa3ad'; for (let i = 0; i < 5; i++) c.fillRect(350 + i * 120, 190, 84, 90);
  c.fillStyle = '#4a3b2a'; for (const [x, y, s] of [[180, 470, 170], [330, 520, 120], [930, 480, 150]]) { c.fillRect(x, y, s, s); c.strokeStyle = '#6a5539'; c.lineWidth = 5; c.strokeRect(x, y, s, s); c.beginPath(); c.moveTo(x, y); c.lineTo(x + s, y + s); c.stroke(); }
  for (let i = 0; i < 46; i++) { const x = 420 + r() * 620, y = 330 + r() * 260, q = 60 + r() * 110, g = c.createRadialGradient(x, y, 0, x, y, q); g.addColorStop(0, 'rgba(205,208,204,.17)'); g.addColorStop(1, 'rgba(205,208,204,0)'); c.fillStyle = g; c.fillRect(x - q, y - q, q * 2, q * 2); }
  c.fillStyle = c.strokeStyle = '#090a0a'; person(c, 690, 650, 330); return cv;
}
function board(txt) { // 分鏡：鉛筆線
  const [cv, c] = sheet(1000, 640, '#f4f1e8'); c.strokeStyle = c.fillStyle = '#33312d'; c.lineWidth = 5; c.strokeRect(50, 50, 900, 480); c.beginPath(); c.moveTo(50, 400); c.lineTo(950, 330); c.moveTo(560, 365); c.lineTo(620, 170); c.lineTo(840, 150); c.lineTo(880, 338); c.stroke();
  person(c, 330, 490, 250, .1); c.strokeStyle = '#c0392b'; c.lineWidth = 7; c.beginPath(); c.moveTo(430, 300); c.lineTo(540, 285); c.moveTo(510, 262); c.lineTo(542, 285); c.lineTo(514, 312); c.stroke(); c.fillStyle = '#33312d'; c.font = '34px sans-serif'; c.fillText(txt, 54, 592); return cv;
}
function plan(bare = false) { // 平面圖：用圖章擺的，點進去可以直接改
  const W = 2048, H = 1536, [a, b, blue] = [0, 1, 5].map(i => stampList(['A', 'B'])[i]), actor = stampList([])[0], light = stampList([])[1], line = (...pts) => ({ color: '#2c3e50', w: 9, pts: pts.flatMap((p, k) => (k ? Array.from({ length: 12 }, (_, n) => [pts[k - 1][0] + (p[0] - pts[k - 1][0]) * (n + 1) / 12, pts[k - 1][1] + (p[1] - pts[k - 1][1]) * (n + 1) / 12]) : [p])) });
  const l = [line([120, 330], [1930, 330]), line([120, 410], [1930, 410]), ...[[[150, 150], [172, 172]], [[138, 195], [160, 217]], [[142, 285], [172, 240]], [[192, 165], [292, 165]], [[268, 165], [268, 278], [246, 270]], [[206, 196], [206, 242], [240, 242], [240, 196], [206, 196]]].map(p => line(...p))], put = (d, p, q) => l.push(makeStamp(d, W, l, p, q));
  put(blue, [1060, 520], [1640, 520]); put(actor, [1000, 800], [1300, 760]); put(actor, [1210, 720], [1500, 690]); put(a, [640, 1230], [1000, 800]); put(b, [1560, 1180], [1210, 720]); put(light, [430, 700], [1000, 800]);
  const ink = { w: W, h: H, strokes: bare ? l.filter(s => !['cam', 'actor'].includes(s.stamp)) : l }; return Object.assign(inkCanvas(ink), { strokes: ink.strokes });
}

/* ---------- 內容 ---------- */
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return M.localDate(d); };
const night = { iso: '800', shutter: '180', wb: '4300', fps: '24', res: '4.6K Open Gate', model: 'ALEXA 35' };
export async function fill() {
  const now = Date.now(), day = M.localDate(), old = yesterday(), out = { shots: [], takes: [], photos: [] }, roll = { A: { card: 21, clip: 1, day }, B: { card: 14, clip: 1, day } }; let at = now - 5 * 3600000;
  const cfg = { cams: [{ name: 'A', model: 'ALEXA 35', res: '4.6K Open Gate' }, { name: 'B', model: 'Sony VENICE 2', res: '6K' }], updatedAt: now };
  const add = async (o, cams, pics = [], by = '小安') => {
    const s = M.newShot({ project: PROJECT, ep: '7', recorder: by, device: 'demo', ...o }); s.createdAt = s.updatedAt = at += 60000;
    s.cams = cams.map(([n, base, info]) => { const c = M.newCam(n); c.base = { ...base }; c.info = { ...info }; return c; });
    for (const [kind, cv] of pics) { const p = { ...await fromCanvas(cv, M.uid()), ...(cv.strokes ? { strokes: cv.strokes, base: null } : {}) }; out.photos.push(p); s.photos.push({ id: p.id, kind, takeId: null, at, by, deletedAt: null }); }
    out.shots.push(s); return s;
  };
  const log = (s, list, r = roll) => { for (const [result, kind = 'take', more = {}] of list) { const t = M.logTake(s, out.takes, r, { kind, result, by: s.recorder, device: 'demo', hdriFile: more.hdri || '' }); t.at = t.updatedAt = at += 120000; if (more.note) t.note = more.note; if (more.diff) Object.values(t.cams)[0].diff = more.diff; out.takes.push(t); } };
  const chase = { story: '河堤追逐', date: day, scene: '12' }, store = { story: '倉庫煙霧', date: old, scene: '20' };
  // 昨天：兩顆記齊的
  const r0 = { A: { card: 20, clip: 5, day: old } }, hallCam = { ...night, focal: '27', aperture: '2.8', height: '1.4', dist: '4', angle: '0', move: ['定鏡'] };
  log(await add({ ...store, shotNo: '1' }, [['A', hallCam, { fxType: ['CG'], fxWhat: '煙霧加濃，蓋住後面的窗', fxAdd: '煙霧', io: '內', dn: '夜', size: ['遠'] }]], [['frame', hall(true)]]), [['NG'], ['OK'], ['OK', 'plate']], r0);
  log(await add({ ...store, shotNo: '2' }, [['A', { ...hallCam, focal: '50', dist: '2.5', move: ['推'], track: '3' }, { fxType: ['修圖'], fxWhat: '修掉畫面右邊的燈架', io: '內', dn: '夜', size: ['中'] }]], [['frame', hall(false)]]), [['Keep'], ['OK']], r0);
  for (const t of out.takes) t.at = t.updatedAt = t.at - 86400000; // 昨天拍的，時間也要是昨天
  // 今天：一顆記齊的、一顆兩個人都記到的、一顆還沒拍的
  log(await add({ ...chase, shotNo: '3' }, [
    ['A', { ...night, focal: '35', aperture: '2.8', height: '1.6', dist: '3', angle: '-5', move: ['穩定器'], filter: ['ND 0.6'] }, { fxType: ['Key B', 'CG'], fxWhat: '藍幕換成對岸的城市夜景', fxKeep: '演員、前景欄杆', fxSwap: '藍幕後面的背景', fxAdd: '河面反光、遠處車燈', fxHard: '中', marker: '0.5', screen: '3', io: '外', dn: '昏', size: ['中'], remark: '風大，Take 2 藍幕有晃' }],
    ['B', { ...night, model: 'Sony VENICE 2', res: '6K', focal: '75', aperture: '2.8', height: '1.7', dist: '5', angle: '0', move: ['手持'] }, { fxType: ['修圖'], fxWhat: '修掉右邊露出來的藍幕架', io: '外', dn: '昏', size: ['近'] }],
  ], [['frame', river(0, true)], ['site', river(1, true)], ['board', board('S12-3　兩人沿河堤跑')], ['plan', plan()]]), [['NG'], ['NG', 'take', { note: '藍幕晃動' }], ['Keep', 'take', { diff: { focal: '40' } }], ['OK'], ['OK', 'plate'], ['OK', 'ball'], ['OK', 'hdri', { hdri: 'HDRI_0031–0037' }]]);
  const wide = { ...night, focal: '24', height: '0.5', dist: '6', angle: '10', move: ['橫移'], track: '5' }, r2 = M.clone(roll);
  log(await add({ ...chase, shotNo: '4' }, [['A', { ...wide, aperture: '4' }, { fxType: ['CG'], fxWhat: '加河面水花', io: '外', dn: '昏' }]], [['frame', river(0, false)]]), [['NG'], ['OK']]);
  log(await add({ ...chase, shotNo: '4' }, [['A', { ...wide, aperture: '2.8' }, { fxType: ['CG'], fxWhat: '加河面水花', remark: '第二條最順' }]], [], '阿哲'), [['NG'], ['OK']], r2);
  await add({ ...chase, shotNo: '5' }, [['A', { ...night }, { fxType: ['鋼絲'], fxWhat: '跳下河堤，修掉鋼絲', io: '外', dn: '夜' }]], [['board', board('S12-5　跳下河堤')]]);
  const id = M.uid(), doc = { k: `doc:${id}`, id, type: 'doc', project: PROJECT, story: chase.story, date: day, title: '開拍前討論', text: '背景用對岸實拍的素材來換。\n每次換鏡位都補一條空景和灰球。', by: '小安', createdAt: now, updatedAt: now, deletedAt: null };
  const sid = M.uid(), pl = plan(true), kit = { k: `kit:${sid}`, id: sid, type: 'scene', project: PROJECT, by: '小安', at: now, updatedAt: now, deletedAt: null, ep: '7', scene: '12', story: chase.story, name: '河堤', w: pl.width, h: pl.height, strokes: pl.strokes, thumb: picUrl(pl, pl.width, pl.height, 420) };
  const set = { k: 'settings', project: PROJECT, projects: [PROJECT], recorder: '小安', recorders: ['小安', '阿哲'], device: M.uid(), theme: 'dark', zoom: 1, sortDir: 'new', sortShot: 'new', viewShot: 'grid', recents: {}, lastActive: now };
  // 示範時不要一直提醒備份
  await DB.write({ ...out, kv: [set, { k: 'rolls', v: { [PROJECT]: roll } }, { k: 'projs', v: { [PROJECT]: cfg } }, doc, kit, { k: 'backed', at: now, v: Object.fromEntries([...out.shots.map(s => [s.id, now + 1]), [id, now + 1], [sid, now + 1], [`proj:${PROJECT}`, now + 1]]) }] });
}
export async function reset() { const del = {}; for (const s of ['shots', 'takes', 'photos', 'snapshots', 'kv']) del[s] = await DB.keys(s); await DB.write({}, del); await fill(); }

export const vDemo = () => `<section class="setup demo"><h1>特效場記<small>示範版</small></h1>
<p>在現場用點的，記下每顆特效鏡頭的攝影機設定、每個 Take 的檔號和結果。收工後合併大家的紀錄，匯出 Excel。</p>
<p class="mute">內容都是編的，可以隨便點、隨便改。改的東西只留在你這台裝置，別人看不到。</p>
<button class="btn pri big" data-act="demoShot">看一張記好的場記表</button>
<button class="btn big" data-act="demoDay">自己記一顆鏡頭</button>
<button class="btn big" data-act="go" data-v="merge">合併兩個人的紀錄、匯出 Excel</button>
<h2>這次新增，想請你試試看</h2>
<ul><li><b>場景圖可以重複用</b>場地畫好存起來，下一顆鏡頭按「畫平面圖」直接拿來用。進「河堤追逐」的 S12-5 試試看</li><li><b>圖章可以自己加</b>灰布、機子代號都可以自己取名字、選顏色</li><li><b>平面圖可以貼圖</b>把場地圖貼進來當底圖，再放圖章</li><li><b>畫完停一下</b>筆不要放開，手畫的線會變成整齊的直線、曲線、圓或方框</li><li><b>兩台機各有一格畫面</b>加了 B 機，就會有「A 機畫面」「B 機畫面」</li><li><b>手寫比較平順</b>小字不會抖</li><li><b>和 Goodnotes 一樣的手勢</b>畫布上兩指點兩下是退一步，大畫布三指點兩下是重做</li><li><b>橡皮擦</b>一手按住「橡皮擦」，筆就是橡皮擦，放開回到筆</li><li><b>從別的 App 拿圖</b>分割畫面時把圖拖進來，或拷貝後按「貼上圖片」</li><li><b>頁面縮放</b>最小可以到 50%</li></ul>
<h2>目前做到哪裡</h2>
<ul><li><b>現場記錄</b>可以用了</li><li><b>合併、匯出 Excel</b>可以用了，還在收意見</li><li><b>讀手寫場記表</b>開發中，示範版沒有開放</li></ul>
<p class="mute">正式版是給 iPad 用的，可以不連網路。示範版要連網路。</p>
<button class="btn ghost" data-act="demoReset">把範例恢復成一開始的樣子</button></section>`;
