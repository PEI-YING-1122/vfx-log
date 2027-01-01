// 專案共用庫：場景平面圖（scene）和自己加的圖章（stamp）。每一份一列，存在 kv（k 是 kit:開頭）。
// 內容不會改：換掉場景圖是存一份新的、舊的標成刪除，所以救得回來，合併別人的檔案時也不會互相蓋掉。
import { stampList, drawStamp, isBar } from './stamps.js';
import { loadPics, fileUrl, picUrl, annotator } from './images.js';
const SHAPES = [['cloth', '布'], ['cam', '攝影機'], ['light', '燈'], ['actor', '人'], ['thing', '其他物件']];
const TINTS = [['#8a8f94', '灰'], ['#1d2b36', '黑'], ['#f2f2ee', '白'], ['#c0392b', '紅'], ['#d98200', '橙'], ['#1fa94c', '綠'], ['#1f55c8', '藍'], ['#7d3cb5', '紫'], ['#8d6e4f', '棕']];
const FIRST = { cloth: '#8a8f94', cam: '#1f55c8', light: '#d98200', actor: '#1d2b36', thing: '#8d6e4f' }; // 還沒選顏色時，照樣子給一個清楚的
const READY = [['灰布', 'cloth', '#8a8f94'], ['黑布', 'cloth', '#1d2b36'], ['白布', 'cloth', '#f2f2ee'], ['車', 'thing', '#5d4037'], ['桌子', 'thing', '#8d6e4f']];

// 別人交來的檔：格式不對的不收
export const okRow = r => /^[\w-]+$/.test(r.id) && r.k === `kit:${r.id}` && (r.type === 'stamp' ? SHAPES.some(x => x[0] === r.kind) && /^#[0-9a-f]{6}$/i.test(r.color) && typeof r.label === 'string' : r.type === 'scene' && /^data:image\/[a-z]+;base64,[\w+/=]+$/.test(r.thumb) && typeof r.name === 'string' && r.w > 0 && r.h > 0 && Array.isArray(r.strokes) && r.strokes.every(s => Array.isArray(s.pts) && s.pts.length && (!s.im || /^data:image\//.test(s.im))));

export function makeKit({ S, $, esc, toast, save, shotOf, uid, hm }) {
  let rows = [], panel = null;
  const mine = (type, gone = false) => rows.filter(r => r.type === type && r.project === S.set.project && !!r.deletedAt === gone);
  const same = (a, b) => a.label === b.label && a.kind === b.kind && a.color === b.color;
  const own = () => mine('stamp').filter((r, i, l) => l.findIndex(x => same(x, r)) === i).sort((a, b) => a.at - b.at);
  const defs = () => stampList((shotOf(S.over.sid)?.cams || []).filter(c => c.on).map(c => c.name), own());
  const put = r => { rows = [...rows.filter(x => x.id !== r.id), r]; return save({ kv: [r] }); };
  const add = o => { const id = uid(), now = Date.now(), r = { k: `kit:${id}`, id, project: S.set.project, by: S.set.recorder, at: now, updatedAt: now, deletedAt: null, ...o }; put(r); return r; };
  const mark = (id, deletedAt) => { const r = rows.find(x => x.id === id); if (r) put({ ...r, deletedAt, updatedAt: Date.now() }); return r; };
  // 同一場的排前面，再來是同一個劇中內容，最後照時間
  const scenes = () => { const s = shotOf(S.over?.sid) || {}, near = r => (r.scene && r.scene === s.scene && r.ep === s.ep ? 2 : 0) + (r.story && r.story === s.story ? 1 : 0); return mine('scene').sort((a, b) => near(b) - near(a) || b.at - a.at); };
  const icon = (cv, d) => { const c = cv.getContext('2d'), bar = isBar({ stamp: d.kind }); drawStamp({ stamp: d.kind, color: d.color, w: 22, pts: bar ? [[6, 32], [58, 32]] : [[30, 32], [60, 32]] }, c, true); };

  /* ---------- 圖章列 ---------- */
  const bar = rm => `<div class="stamps"><button class="chip kt" data-act="kitScenes">場景圖</button>${navigator.clipboard?.read ? '<button class="chip kt" data-act="kitPaste">貼上圖片</button>' : ''}<label class="chip kt">選照片<input type="file" accept="image/*" id="kitFile"></label><button class="chip kt" data-act="kitAdd">＋ 自己加圖章</button><span class="sts" id="sts"></span></div><div class="sth"><button class="chip on" data-act="okSel" id="okSel" hidden>放好了</button><button class="chip" data-act="kitName" id="nmSel" hidden>改名字</button><button class="chip" data-act="dupSel" id="dupSel" hidden>再複製一個</button>${rm}<p class="mute" id="stHint"></p></div>`;
  const fillBar = () => { const el = $('#sts'); if (!el) return; el.innerHTML = defs().map((d, i) => `<button class="chip st" data-act="stampPick" data-i="${i}"><canvas width="64" height="64"></canvas>${esc(d.label)}</button>`).join(''); el.querySelectorAll('canvas').forEach((cv, i) => icon(cv, defs()[i])); };

  /* ---------- 面板（蓋在畫布上） ---------- */
  const close = () => { panel = null; $('#dp')?.remove(); };
  const show = (p = panel) => {
    panel = p; $('#dp')?.remove(); const el = document.createElement('div'); el.id = 'dp'; el.className = 'dp'; el.innerHTML = `<div class="dpin" role="dialog" aria-modal="true"><div class="dph"><h2>${p.type === 'scene' ? '場景圖' : p.type === 'name' ? '圖章改名字' : '自己加圖章'}</h2><button class="btn" data-act="kitClose">${p.first ? '從空白開始' : '關閉'}</button></div>${({ scene: vScene, add: vAdd, name: vName })[p.type](p)}</div>`;
    $('#over .viewer').append(el); el.querySelectorAll('canvas[data-k]').forEach(cv => icon(cv, { kind: cv.dataset.k, color: cv.dataset.c })); el.addEventListener('pointerdown', e => { if (e.target === el) close(); });
  };
  const keep = () => { for (const i of document.querySelectorAll('#dp input[data-v]')) panel[i.dataset.v] = i.type === 'checkbox' ? i.checked : i.value; }; // 重畫面板前先記住打到一半的字
  const when = r => `${esc(r.by || '')} ${esc(hm(r.at))}`;
  const vScene = p => {
    const l = scenes(), gone = mine('scene', true).sort((a, b) => b.updatedAt - a.updatedAt), n = S.over.pad.count();
    return `${l.length ? `<p class="mute">點一張就放進來。${n ? '只會換掉原本的場景圖，你自己加的都留著。' : ''}</p><div class="kcs">${l.map(r => `<div class="kc"><button data-act="kitUse" data-id="${r.id}"><img src="${r.thumb}" alt=""><b>${esc(r.name)}</b><small>${when(r)}</small></button><div class="row">${n ? `<button class="chip" data-act="kitSwap" data-id="${r.id}">${p.sure === `s${r.id}` ? '確定換掉？' : '用現在這張換掉'}</button>` : ''}<button class="chip" data-act="kitDel" data-id="${r.id}">${p.sure === `d${r.id}` ? '確定刪除？' : '刪除'}</button></div></div>`).join('')}</div>` : '<p class="mute">還沒有場景圖。先把場地畫好（牆、門、布），存起來，之後這個專案的每顆鏡頭都可以直接拿來用。</p>'}
${n ? `<div class="dps"><h3>把現在這張存成場景圖</h3><div class="row"><input data-v="name" aria-label="場景圖名稱" autocomplete="off" maxlength="30" value="${esc(p.name ?? '')}" placeholder="例如：倉庫一樓"><button class="btn pri" data-act="kitSave">存成新的</button></div><label class="kck"><input type="checkbox" data-v="cast" ${p.cast ? 'checked' : ''}><i></i>攝影機和演員也一起存</label></div>` : ''}
${gone.length ? `<details ${p.open ? 'open' : ''}><summary>換掉或刪除的（${gone.length}）</summary><div class="kcs">${gone.map(r => `<div class="kc"><img src="${r.thumb}" alt=""><b>${esc(r.name)}</b><small>${when(r)}</small><div class="row"><button class="chip" data-act="kitBack" data-id="${r.id}">救回</button></div></div>`).join('')}</div></details>` : ''}`;
  };
  const vAdd = p => { const has = own(), left = READY.filter(([label, kind, color]) => !has.some(x => same(x, { label, kind, color }))); return `${left.length ? `<h3>常用的，點一下就加</h3><div class="chips">${left.map(([t, k, c]) => `<button class="chip st" data-act="kitReady" data-v="${t}"><canvas width="64" height="64" data-k="${k}" data-c="${c}"></canvas>${t}</button>`).join('')}</div>` : ''}
<h3>自己取名字</h3><input data-v="name" aria-label="圖章名稱" autocomplete="off" maxlength="12" value="${esc(p.name ?? '')}" placeholder="例如：FX3、灰布、軌道車"><div class="chips">${SHAPES.map(([k, l]) => `<button class="chip ${p.kind === k ? 'on' : ''}" data-act="kitKind" data-v="${k}">${l}</button>`).join('')}</div><div class="pens">${TINTS.map(([c, n]) => `<button class="pen ${p.color === c ? 'on' : ''}" data-act="kitTint" data-v="${c}" aria-label="${n}"><i style="background:${c}"></i></button>`).join('')}</div><div class="row"><button class="btn pri" data-act="kitMake">加進去</button></div>
${has.length ? `<h3>已經加的</h3><div class="chips">${has.map(r => `<span class="chip st"><canvas width="64" height="64" data-k="${r.kind}" data-c="${r.color}"></canvas>${esc(r.label)}<button data-act="kitStDel" data-id="${r.id}" aria-label="刪除 ${esc(r.label)}">✕</button></span>`).join('')}</div><p class="mute">這個專案的每顆鏡頭都用得到。刪掉圖章，已經畫在圖上的不受影響。</p>` : ''}`; };
  const vName = p => `<input data-v="name" aria-label="圖章名稱" autocomplete="off" maxlength="12" value="${esc(p.name ?? '')}"><p class="mute">只改這一個。</p><div class="row"><button class="btn pri" data-act="kitNameOk">改好了</button></div>`;

  // 場景圖的內容：底下那張照片也要一起帶走；攝影機和演員每顆鏡頭不同，預設不存
  const grab = async cast => {
    const o = S.over, cv = $('#cv'), w = cv.width, h = cv.height, l = o.pad.strokes().filter(s => cast || !['cam', 'actor'].includes(s.stamp)).map(({ sc, ...s }) => s);
    if (o.img) l.unshift({ im: picUrl(o.img, w, h), color: '#888888', w: 1, pts: [[0, 0], [w, h]] }); if (!l.length) return null;
    await loadPics(l); const t = document.createElement('canvas'), a = annotator(t, null, () => {}, l, { w, h }); a.free(); const thumb = picUrl(t, w, h, 420); t.width = t.height = 0; return { w, h, strokes: l, thumb };
  };
  const store = async (o, old) => { const g = await grab(panel.cast); if (!g) { toast('現在這張沒有場地，只有攝影機和演員'); return null; } const s = shotOf(S.over.sid) || {}, r = add({ type: 'scene', ep: s.ep || '', scene: s.scene || '', story: s.story || '', ...o, ...g }); if (old) mark(old, Date.now()); return r; };
  const sure = id => { if (panel.sure === id) { panel.sure = ''; return true; } keep(); panel.sure = id; show(); return false; };
  const addPic = async (url) => { const o = S.over, i = new Image(); i.src = url; await i.decode(); await loadPics([{ im: url }]); if (S.over !== o || !o.pad) return; S.over.tool = 'pen'; o.pad.tool('pen'); o.pad.addPic(url, i.naturalWidth, i.naturalHeight); api.ui(); };

  const acts = {
    kitScenes() { const s = shotOf(S.over.sid); show({ type: 'scene', name: s?.story || (s?.scene ? `第 ${s.scene} 場` : ''), cast: false }); },
    kitAdd() { show({ type: 'add', name: '', kind: 'cloth', color: TINTS[0][0] }); }, kitClose: close,
    kitKind(d) { keep(); panel.kind = d.v; if (!panel.tint) panel.color = FIRST[d.v]; show(); }, kitTint(d) { keep(); panel.color = d.v; panel.tint = true; show(); },
    kitReady(d) { const [label, kind, color] = READY.find(x => x[0] === d.v); add({ type: 'stamp', label, kind, color }); close(); fillBar(); api.pick({ kind, label, color }); },
    kitMake() { keep(); const label = (panel.name || '').trim(), { kind, color } = panel; if (!label) { $('#dp input').focus(); return toast('先取個名字'); } if (!own().some(x => same(x, { label, kind, color }))) add({ type: 'stamp', label, kind, color }); close(); fillBar(); api.pick({ kind, label, color }); },
    kitStDel(d) { keep(); const r = rows.find(x => x.id === d.id); for (const x of mine('stamp').filter(x => same(x, r))) mark(x.id, Date.now()); show(); fillBar(); api.ui(); },
    kitName() { const s = S.over.pad.one(); if (s?.stamp) { show({ type: 'name', name: s.t }); $('#dp input').select(); } }, kitNameOk() { keep(); const t = (panel.name || '').trim(); if (!t) return toast('名字不能空白'); S.over.pad.rename(t); close(); },
    async kitUse(d) { const r = rows.find(x => x.id === d.id), o = S.over; await loadPics(r.strokes); if (S.over !== o) return; o.pad.scene(r, r.id); close(); api.ui(); toast(`已放進「${r.name}」`); },
    async kitSave() { keep(); const name = (panel.name || '').trim(); if (!name) { $('#dp input').focus(); return toast('先取個名字'); } if (!await store({ name })) return; close(); toast(`已存成場景圖「${name}」`); },
    async kitSwap(d) { if (!sure(`s${d.id}`)) return; const r = rows.find(x => x.id === d.id); if (!await store({ name: r.name, ep: r.ep, scene: r.scene, story: r.story }, d.id)) return; keep(); panel.open = false; show(); toast(`「${r.name}」換好了，舊的在最下面可以救回`); },
    kitDel(d) { if (!sure(`d${d.id}`)) return; mark(d.id, Date.now()); keep(); show(); }, kitBack(d) { mark(d.id, null); keep(); panel.open = true; show(); toast('已救回'); },
    async kitPaste() { const o = S.over; try { for (const it of await navigator.clipboard.read()) { const t = it.types.find(x => /^image\//.test(x)); if (!t) continue; const u = await fileUrl(await it.getType(t)); if (S.over === o) await addPic(u); return; } toast('剪貼簿裡沒有圖片。先到別的 App 拷貝一張圖'); } catch (e) { toast(e?.name === 'NotAllowedError' ? '沒有貼上。再按一次，跳出「貼上」時點它' : '這台裝置不能直接貼圖，請用「選照片」'); } },
  };
  const api = {
    acts, bar, fillBar, defs, close, ui() {}, pick() {}, scenes, show: first => { acts.kitScenes(); panel.first = first; show(); }, open: () => !!panel,
    async addFile(f) { try { await addPic(await fileUrl(f)); } catch { toast('這張圖打不開'); } },
    load(kv) { rows = kv.filter(x => x.k.startsWith('kit:')); }, rows: () => rows,
    rename(a, n) { const l = rows.filter(r => r.project === a).map(r => ({ ...r, project: n })); rows = rows.map(r => l.find(x => x.id === r.id) || r); return l; },
    // 一天的交檔只帶還在用的；全部備份連刪掉的都帶，才能整個還原
    forBackup: (names, all) => rows.filter(r => names.includes(r.project) && (all || !r.deletedAt)),
    unBacked: v => rows.filter(r => r.project === S.set.project && !(v[r.id] >= r.updatedAt)).length,
    fresh: (doc, renamed) => (doc.kit || []).filter(r => r && okRow(r) && !rows.some(x => x.id === r.id)).map(r => ({ ...r, project: renamed[r.project] || r.project })),
    say: l => { const n = l.filter(r => r.type === 'scene' && !r.deletedAt).length, m = l.filter(r => r.type === 'stamp' && !r.deletedAt).length; return [n && `${n} 張場景圖`, m && `${m} 個圖章`].filter(Boolean).join('、'); },
  };
  return api;
}
