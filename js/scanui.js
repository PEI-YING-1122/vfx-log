// 讀手寫場記表：下載辨識檔、讀圖或 PDF、核對畫面。全部在這台 iPad 上做，圖不會傳出去。
import * as M from './model.js';
import * as DB from './db.js';
import { shotField, RESULTS } from './fields.js';
import { isSide, itemsOf, build, open as need, left, pageName, sceneOf, camKnown, clipName } from './scan.js';

const CACHE = 'vfx-ocr-1', PK = ['ocr/pdf.min.mjs', 'ocr/pdf.worker.min.mjs'];
// 檔名和大小：下載完核對，少一點都不算
export const PACK = [['ocr/ort.wasm.min.mjs', 53684], ['ocr/ort-wasm-simd-threaded.mjs', 24738], ['ocr/ort-wasm-simd-threaded.wasm', 14848852], ['ocr/det.onnx', 9929594], ['ocr/rec.onnx', 21234383], ['ocr/chars.txt', 74946], [PK[0], 537769], [PK[1], 1327591], ['ocr/openjpeg.wasm', 220817], ['ocr/jbig2.wasm', 103671], ['ocr/qcms_bg.wasm', 96589]];
const PW = 1091, PH = 1543;

export function scanUi({ S, $, esc, toast, render, renderSheet, persist, save, commit, top, go, act, sheets, head, keypad, projTakes, roll, cfgOf, paintLater, undoBtn }) {
  const Z = S.scan = { ready: null, dl: null, busy: null, pages: [], id: null, sel: '' }; // pages 每頁一筆，存在 kv（scan:照片編號），關掉重開還在
  const cur = () => Z.pages.find(p => p.k === Z.id), item = id => cur().items.find(x => x.id === id), mine = () => Z.pages.filter(p => p.project === S.set.project), keep = p => save({ kv: [p] });
  const soft = () => { S.stale = true; paintLater(); }; // 背景做完的事不能打斷人打字
  const total = PACK.reduce((n, [, b]) => n + b, 0), mb = n => (n / 1048576).toFixed(0);
  let worker = null, seq = 0; const wait = new Map();

  /* ---------- 辨識檔 ---------- */
  const hasPack = async () => { try { const c = await caches.open(CACHE); return (await Promise.all(PACK.map(([f, n]) => c.match(f).then(r => r && Number(r.headers.get('x-size')) === n)))).every(Boolean); } catch { return false; } };
  async function check() { const r = await hasPack(); if (r !== Z.ready) { Z.ready = r; if (S.view === 'scan') soft(); } }
  async function download(force) {
    if (Z.dl) return; Z.dl = { n: 0 }; render();
    try {
      const c = await caches.open(CACHE);
      for (const [f, size] of PACK) {
        const had = await c.match(f); if (force !== true && had && Number(had.headers.get('x-size')) === size) { Z.dl.n += size; prog(); continue; }
        const r = await fetch(`${f}?fresh`, { cache: 'no-store' }); if (!r.ok) throw Error('連不到');
        const parts = [], rd = r.body.getReader(), from = Z.dl.n; let n = 0;
        for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; Z.dl.n = from + Math.min(n, size); prog(); }
        if (n !== size) throw Error('檔案沒有下載完整');
        await c.put(f, new Response(new Blob(parts), { headers: { 'content-type': f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('js') ? 'text/javascript' : f.endsWith('.txt') ? 'text/plain;charset=utf-8' : 'application/octet-stream', 'x-size': String(size) } }));
      }
      Z.dl = null; Z.ready = await hasPack(); soft(); toast(Z.ready ? `辨識檔準備好了${S.demo ? '' : '，之後斷網也能讀'}` : '沒有存進去，請再試一次');
    } catch (e) { Z.dl = null; Z.dlErr = e?.name === 'QuotaExceededError' ? 'iPad 空間不夠，先清出 100 MB 再試。' : '下載中斷。已經下載的部分會留著，連上網路再按一次就會接著下載。'; if (force === true) { Z.broken = true; Z.err = '沒有下載成功，原本的辨識檔還留著。請連上網路再試。'; } soft(); }
  }
  const prog = () => { const el = $('#scanprog'); if (el) el.textContent = Z.dl ? `下載中 ${mb(Z.dl.n)} / ${mb(total)} MB` : Z.busy ? step() : ''; };
  const step = () => (!Z.busy.i ? '準備中' : `讀第 ${Z.busy.i} 張，共 ${Z.busy.n} 張${Z.busy.pages ? `。已經讀好 ${Z.busy.pages} 頁` : ''}`);

  /* ---------- 讀圖 ---------- */
  const NOMEM = '記憶體不夠';
  function call(m, move = []) {
    if (!worker) { worker = new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' }); worker.onmessage = ({ data: d }) => { const w = wait.get(d.id); if (!w) return; if (d.page) return w.on(d.page); wait.delete(d.id); d.ok ? w.ok(d) : w.no(Error(d.err)); }; worker.onerror = e => { for (const w of wait.values()) w.no(Error(e.message || '辨識程式開不起來')); wait.clear(); worker = null; }; }
    return { run: on => new Promise((ok, no) => { const id = ++seq; wait.set(id, { ok, no, on }); worker.postMessage({ id, ...m }, move); }) };
  }
  const stopWorker = () => { worker?.terminate(); worker = null; for (const w of wait.values()) w.no(Error('已停止')); wait.clear(); };
  // JPEG 壓縮太多，數字會糊掉而讀錯：看檔案裡的壓縮表（數字越大壓得越多）
  function coarse(b, at = 0) { for (let i = at + 2; i + 4 < b.length && b[i] === 0xff && b[i + 1] !== 0xda;) { const n = b[i + 2] * 256 + b[i + 3]; if (b[i + 1] === 0xdb && !(b[i + 4] & 15)) { const w = b[i + 4] >> 4; let s = 0; for (let k = 0; k < 64; k++) s += w ? b[i + 5 + k * 2] * 256 + b[i + 6 + k * 2] : b[i + 5 + k]; return s > 1900; } i += 2 + n; } return false; }
  async function rough(f) { const b = new Uint8Array(await f.slice(0, 262144).arrayBuffer()); return b[0] === 0xff && b[1] === 0xd8 && coarse(b); }
  // PDF 裡的一頁如果只是一張圖（不是 Goodnotes 直接匯出的筆畫），清不清楚要看那張圖，不是看放大後的大小
  const anyCoarse = b => { for (let i = b.indexOf(0xff); i >= 0; i = b.indexOf(0xff, i + 1)) if (b[i + 1] === 0xd8 && b[i + 2] === 0xff && coarse(b, i)) return true; return false; };
  async function picOnly(p, pdf, px) { const { fnArray: f, argsArray: a } = await p.getOperatorList(), O = pdf.OPS; let big = 0, ink = 0; f.forEach((x, i) => { if (x === O.paintImageXObject) big = Math.max(big, a[i][1] * a[i][2]); else if (x === O.paintInlineImageXObject) big = Math.max(big, a[i][0].width * a[i][0].height); else if (x === O.constructPath || x === O.showText) ink++; }); return big && ink < 30 ? Math.min(1, Math.sqrt(big / px)) : 0; }
  // 每個檔案變成一張一張的圖。PDF 一頁一頁畫，不會全部放進記憶體
  async function* sheetsOf(files) {
    for (const f of files) {
      if (!/pdf/i.test(f.type) && !/\.pdf$/i.test(f.name)) { yield { n: 1, name: f.name, low: await rough(f), bmp: () => createImageBitmap(f) }; continue; }
      let task, doc, bad = false, pdf; try {
      pdf = await import('../ocr/pdf.min.mjs'); pdf.GlobalWorkerOptions.workerSrc = new URL('../ocr/pdf.worker.min.mjs', import.meta.url).href;
      const data = await f.arrayBuffer(); bad = anyCoarse(new Uint8Array(data)); task = pdf.getDocument({ data, isEvalSupported: false, verbosity: 0, wasmUrl: new URL('../ocr/', import.meta.url).href, cMapUrl: new URL('../ocr/cmaps/', import.meta.url).href, canvasMaxAreaInBytes: 24e6 }); doc = await task.promise;
      } catch (e) { yield { n: 1, name: `${f.name}${e?.name === 'PasswordException' ? '（有密碼，請匯出沒有密碼的）' : ''}`, bmp() { throw e; } }; continue; }
      try { for (let i = 1; i <= doc.numPages; i++) yield { n: doc.numPages, name: `${f.name} 第 ${i} 頁`, async bmp() { const p = await doc.getPage(i), v0 = p.getViewport({ scale: 1 }), v = p.getViewport({ scale: 3400 / Math.max(v0.width, v0.height) }), c = document.createElement('canvas'); c.width = v.width; c.height = v.height;
        try { const x = c.getContext('2d'); if (!x) throw Error(NOMEM); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); await p.render({ canvas: c, canvasContext: x, viewport: v }).promise; this.src = await picOnly(p, pdf, c.width * c.height); this.low = !!this.src && bad; if (x.getImageData(0, 0, 1, 1).data[3] !== 255) throw Error(NOMEM); return await createImageBitmap(c); } finally { p.cleanup(); c.width = c.height = 0; } } }; } finally { task.destroy(); }
    }
  }
  async function read(files) {
    if (Z.busy || !files.length) return; if (typeof OffscreenCanvas === 'undefined') return toast('這台 iPad 要更新到 iPadOS 16.4 以上才能讀手寫');
    const B = Z.busy = { i: 0, n: files.length, pages: 0, stop: false }, project = S.set.project, bad = [], had = new Set(mine().map(p => p.name)); let lock = null, at = ''; Z.err = ''; Z.broken = false; save({ kv: [{ k: 'scanbusy', names: files.map(f => f.name), project }] }); render();
    navigator.wakeLock?.request('screen').then(l => { if (Z.busy) lock = l; else l.release(); }).catch(() => {});
    const add = async (page, name, blob) => {
      const id = M.uid(), at = Z.at = Math.max(Date.now(), (Z.at || 0) + 1), buf = await blob.arrayBuffer(), rec = { id, type: 'image/jpeg', w: page.w, h: page.h, buf }, row = { k: `scan:${id}`, id, project, name, at, again: had.has(name), low: !!page.low, none: !page.F, why: page.why, items: page.F ? itemsOf(page) : [], shotId: '' };
      await persist({ photos: [rec], kv: [row] }); Z.pages.push(row); B.pages++; if (S.view === 'scan') soft();
    };
    try {
      await call({ op: 'load' }).run().catch(e => { Z.broken = !B.stop; throw e; });
      for await (const s of sheetsOf(files)) {
        if (B.stop) break; B.i++; B.n = Math.max(B.n, files.length - 1 + s.n, B.i); at = s.name; prog();
        if (B.i % 4 === 0) stopWorker(); // 每隔幾張換一個新的背景程式，把累積的記憶體還給 iPad
        let have = 0; const jobs = [], once = async () => { const bmp = await (async () => s.bmp())().catch(e => { throw Object.assign(e, { skip: e.message !== NOMEM }); }); if (B.stop) return bmp.close(); let n = 0; try { await call({ op: 'read', bmp, opt: { low: s.low, src: s.src || 1 } }, [bmp]).run(p => { if (n++ >= have) { have++; jobs.push(add(p, s.name, p.jpg)); } }); } finally { await Promise.all(jobs); } };
        try { await once(); } catch (e) { if (B.stop) break; if (e.skip) { bad.push(s.name); continue; } if (e.message !== NOMEM) throw e; stopWorker(); await new Promise(r => setTimeout(r, 1500)); await once(); } // 記憶體不夠：放掉、等一下，再讀一次
        prog();
      }
    } catch (e) { console.warn('scan', e); if (!B.stop) Z.err = Z.broken ? '辨識檔打不開，可能壞了。請連上網路，重新下載一次。' : `讀到「${at}」時停下來了${e.message === NOMEM ? '，因為 iPad 記憶體不夠。請先關掉其他 App' : /空白/.test(e.message) ? `（${e.message}）` : ''}。前面讀好的都留著，請從這一張開始再選一次。`; stopWorker(); }
    if (bad.length) Z.err = `${Z.err ? `${Z.err}\n` : ''}有 ${bad.length} 個打不開，已經跳過：${bad.join('、')}`;
    lock?.release?.(); Z.busy = null; stopWorker(); save({}, { kv: ['scanbusy'] }); soft(); // 辨識程式很佔記憶體，讀完就關掉
    if (B.stop) toast('已停止，讀好的都留著'); else if (B.pages) toast(project === S.set.project ? `讀好 ${B.pages} 頁，點開核對` : `讀好 ${B.pages} 頁，放在專案「${project}」裡`);
  }

  /* ---------- 畫面 ---------- */
  const urls = new Map();
  // 整頁的大圖只留正在看的這一張；同一頁的每一格共用同一份
  const free = u => u.then(x => x && URL.revokeObjectURL(x)).catch(() => {});
  function pageUrl(id) { for (const [k, u] of urls) if (k !== cur()?.id) { free(u); urls.delete(k); } if (!urls.has(id)) { const u = DB.get('photos', id).then(r => (r ? URL.createObjectURL(new Blob([r.buf], { type: r.type })) : '')); urls.set(id, u); u.catch(() => urls.delete(id)); } return urls.get(id); }
  const grow = e => { if (!CSS.supports('field-sizing', 'content')) { e.style.height = 'auto'; e.style.height = `${e.scrollHeight + 4}px`; } };
  function fill() { document.querySelectorAll('textarea[data-scan]').forEach(grow); document.querySelectorAll('[data-pg]').forEach(async el => { try { const u = await pageUrl(el.dataset.pg); if (!u) return; if (el.tagName === 'IMG') { if (!el.src) el.src = u; } else el.style.backgroundImage = `url(${u})`; } catch { /* 圖讀不到就空著 */ } }); }
  const put = p => p.shotId && S.shots.find(s => s.id === p.shotId && !s.deletedAt); // 放進去又復原的，回到還沒放
  function tile(p) {
    const n = left(p.items), done = put(p);
    return `<div class="spg"><button data-act="scanOpen" data-v="${p.k}"><img data-ph="${p.id}" alt="手寫原圖"><b>${p.none ? '沒有找到表格' : esc(pageName(p.items))}</b><span class="${done ? 'alln' : n || p.none ? 'mustt' : 'alln'}">${done ? '已放進場記表' : p.none ? '點開看原圖' : n ? `要確認 ${n} 格` : '都確認過了'}</span><small>${p.again ? '這個檔讀過了　' : ''}${esc(p.name)}</small></button>${p.gone ? `<button class="btn" data-act="scanDel" data-v="${p.k}">放回來</button>` : `<button class="btn ghost" data-act="scanDel" data-v="${p.k}" aria-label="從這裡拿掉">✕</button>`}</div>`;
  }
  function vScan() {
    if (Z.ready === null) check();
    const l = mine().filter(p => !p.gone), wait = l.filter(p => !put(p)), fin = l.filter(put), gone = mine().filter(p => p.gone), old = typeof OffscreenCanvas === 'undefined';
    return top('<button class="btn" data-act="go" data-v="home">‹ 清單</button>', '<b class="ttl">讀手寫場記表</b><small id="st"></small>', undoBtn())
    + `<div class="home pg" data-scroll="scan">${Z.err ? `<div class="warn">${esc(Z.err).replace(/\n/g, '<br>')}<br>${Z.broken ? '<button class="btn pri" data-act="scanAgain">重新下載</button>' : ''}<button class="btn" data-act="scanErr">知道了</button></div>` : ''}
${S.demo ? '<p class="warn">讀手寫場記表還在開發，示範版沒有開放。</p><p>做法是把紙本或 Goodnotes 的場記表讀進來，有把握的和沒把握的分開列，沒把握的附上原圖，由人確認後才放進場記表。</p>' : S.trial ? '<p class="warn">試用網頁不能讀手寫，請用主畫面上的正式版。</p>' : old ? '<p class="warn">這台 iPad 要更新到 iPadOS 16.4 以上才能讀手寫。其他功能不受影響。</p>' : !Z.ready || Z.dl ? `<h2>${Z.ready ? '重新' : '先'}下載辨識檔</h2><p>約 ${mb(total)} MB，只要下載一次。之後斷網也能讀，場記表的圖不會離開這台 iPad。</p>${Z.dlErr ? `<p class="warn">${esc(Z.dlErr)}</p>` : ''}<div class="row">${Z.dl ? `<p class="busy" id="scanprog">下載中 ${mb(Z.dl.n)} / ${mb(total)} MB</p>` : `<button class="btn pri" data-act="scanGet" ${Z.ready === null ? 'disabled' : ''}>下載</button>`}</div>`
    : Z.busy ? `<div class="row"><p class="busy" id="scanprog">${step()}</p><button class="btn" data-act="scanStop">停止</button></div><p class="mute">一頁大約要十幾秒到半分鐘。讀的時候畫面請開著，讀好的可以先點開核對。</p>`
      : `<p>選 Goodnotes 匯出的 PDF，或場記表的圖片，可以一次選很多個。讀完先核對，按「放進場記表」之前不會動到原本的紀錄。</p><label class="btn pri">選 PDF 或圖片<input type="file" id="scanFile" accept="application/pdf,.pdf,image/*" multiple></label>`}
${wait.length ? `<h2>等你核對（${wait.length} 頁）</h2>${wait.filter(p => p.none).length > 1 ? `<div class="row gapb"><button class="btn" data-act="scanNone">把「沒有找到表格」的 ${wait.filter(p => p.none).length} 頁都拿掉</button></div>` : ''}<div class="spgs">${wait.map(tile).join('')}</div>` : ''}${fin.length ? `<h2>已經放進場記表（${fin.length} 頁）</h2><div class="spgs">${fin.map(tile).join('')}</div>` : ''}${gone.length ? `<h2>拿掉的（${gone.length} 頁）</h2><div class="spgs">${gone.map(tile).join('')}</div>` : ''}</div>`;
  }
  // 從整頁裡切出這一格的原圖
  const crop = (p, b, w = 330, h = 120) => { const m = 8, x1 = Math.max(0, b.x1 - m), y1 = Math.max(0, b.y1 - m), bw = Math.min(PW, b.x2 + m) - x1, bh = Math.min(PH, b.y2 + m) - y1, z = Math.min(w / bw, h / bh, 2); return `<div class="crop" data-pg="${p.id}" role="img" aria-label="原圖" style="width:${(bw * z).toFixed(1)}px;height:${(bh * z).toFixed(1)}px;background-size:${(PW * z).toFixed(1)}px ${(PH * z).toFixed(1)}px;background-position:${(-x1 * z).toFixed(1)}px ${(-y1 * z).toFixed(1)}px"></div>`; };
  const maybe = x => (x.kind === 'set' || x.kind === 'file') && need(x) && !x.touched; // 還沒確認的猜測：虛線框，不打勾
  const cs = (x, l, on, a = 'scanPick') => l.map(v => `<button class="chip ${on(v) ? (maybe(x) ? 'may' : 'on') : ''}" data-act="${a}" data-id="${x.id}" data-v="${esc(v)}">${esc(v)}</button>`).join('');
  // 同一個景會連拍很多張：別頁確認過的劇中地，點一下就能沿用
  const places = () => [...new Set(mine().filter(p => p.k !== Z.id).reverse().flatMap(p => p.items.filter(x => x.to === 'place' && x.done && x.on && x.v && !x.v.includes('□')).map(x => x.v)))].slice(0, 4);
  // 一列只有一種版型：左邊原圖、上面欄位名稱和狀態、右上圖示按鈕、下面內容
  const ICON = { ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', edit: '<path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19 4 20z"/>', drop: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>', back: '<path d="M9 6L4.5 10.5 9 15M5 10.5h9a5 5 0 010 10h-3"/>', art: '<path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01"/>', word: '<path d="M5 6h14M12 6v13M9 19h6"/>' };
  const ib = (k, a, id, t, c = '') => `<button class="ib ${c}" data-act="${a}" data-id="${id}" aria-label="${t}" title="${t}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg></button>`;
  const gone = x => (x.kind === 'file' ? x.drop : x.kind === 'text' && !x.on), has = v => (Array.isArray(v) ? v.length > 0 : !!v);
  // 這一格放在哪一區。人動過的先留在原地，換區或換頁才搬走，不會按了就不見
  const natural = x => (need(x) ? 'todo' : x.kind === 'art' || gone(x) || (x.blank && !has(x.v)) ? 'etc' : 'sure'), tabOf = x => Z.held?.get(x.id) || natural(x);
  function why(x) { // 為什麼要人看，一句話
    if (x.kind === 'val') return `${x.hid ? '被照片蓋住' : '看不清楚'}，${x.alt.length ? '選一個' : '請自己填'}`;
    if (x.kind === 'set') { const a = x.guess ? '沒看到圈，從焦段、檔號推的' : x.hid ? '有一部分被照片蓋住' : x.alt ? '兩台機各是哪一個？' : '不確定圈的是哪個'; return maybe(x) && x.v.length ? `${a}，虛線是猜的` : a; }
    if (x.kind === 'art') return '像是畫的圖，對嗎？';
    if (x.kind === 'text') return x.miss ? '有字，但沒讀出來' : x.alt?.length ? `是「${x.v}」嗎？` : x.v.includes('□') ? '□ 是看不清楚的字' : '請對照原圖';
    return x.struck ? '看不清楚，也可能是劃掉的' : x.guess ? '像是灰球或色卡' : x.ok || x.seen ? (x.result ? '不確定勾的是哪個' : '沒看到打勾，選結果') : '檔號請對照原圖';
  }
  const fileName = x => `${x.card ? M.cardName(x.card[0], Number(x.card.slice(1))) : '？？？？'}_${clipName(x) || '？？？？'}`;
  function icons(x) {
    const q = need(x); if (gone(x)) return ib('back', x.kind === 'file' ? 'scanDrop' : 'scanOn', x.id, '放回來');
    if (x.kind === 'val') return ib('edit', 'scanEdit', x.id, '自己填');
    if (x.kind === 'set') return q ? ib('ok', 'scanOk', x.id, x.v.length ? '對' : '沒有圈，留空白', 'yes') : '';
    if (x.kind === 'art') return (q ? ib('ok', 'scanOk', x.id, '對，是圖', 'yes') : '') + ib('word', 'scanWord', x.id, '裡面有要記的字');
    if (x.kind === 'text') return (q && !(x.miss && !x.v) ? ib('ok', 'scanOk', x.id, x.v.includes('□') ? '就這樣，保留 □' : '對', 'yes') : '') + (x.was ? ib('art', 'scanArt', x.id, '改回圖，不記字') : ib('drop', 'scanOn', x.id, '不要放進去'));
    return (q && x.card && x.clip && (x.result || x.take === 'ball' || !(x.ok || x.seen)) ? ib('ok', 'scanOk', x.id, '對', 'yes') : '') + ib('edit', 'scanFileEdit', x.id, '改檔號') + ib('drop', 'scanDrop', x.id, '不要放進去');
  }
  function body(x) {
    const ok = !need(x);
    if (gone(x)) return `<p class="sv off">${esc(x.kind === 'file' ? fileName(x) : x.v || '（沒讀出來的字）')}</p>`;
    if (x.kind === 'art') return `<p class="mute">${x.n ? `上面有 ${x.n} 處字或符號，` : ''}不轉成文字，看原圖就好${x.w?.length ? `。收起來的字：${esc(x.w.join('、'))}` : ''}</p>`;
    if (x.kind === 'val') return ok ? `<p class="sv">${esc(x.v || '空白')}</p>` : `<div class="chips">${cs(x, x.alt, () => false)}<button class="chip" data-act="scanSkip" data-id="${x.id}">留空白</button></div>`;
    if (x.kind === 'set') return `<div class="chips">${cs(x, x.opts, v => x.v.includes(v), 'scanSet')}</div>`;
    if (x.kind === 'text') {
      const ch = [...x.v]; let k = -1; const subs = ok ? [] : x.subs.map(s => ({ ...s, at: ch.findIndex((c, i) => c === '□' && i > k && ((k = i), true)) })).filter(s => s.at >= 0);
      return `<textarea data-scan="${x.id}" rows="1" aria-label="${esc(x.label)}">${esc(x.v)}</textarea>${subs.length ? `<div class="subs">${subs.map((s, i) => `<div class="chips"><span>第 ${i + 1} 個 □</span>${s.c.map(c => `<button class="chip" data-act="scanSub" data-id="${x.id}" data-n="${s.at}" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>`).join('')}</div>` : ''}${x.to === 'place' && !ok && places().length ? `<div class="chips"><span>和別頁一樣</span>${cs(x, places(), () => false, 'scanUse')}</div>` : ''}${/^cg/.test(x.id) && !ok && /^m/i.test(x.v) && !isSide(x.v) ? `<div class="chips"><span>常寫的</span>${cs(x, ['mo&現場'], () => false, 'scanUse')}</div>` : ''}`;
    }
    return `<p class="sv">${esc(fileName(x))}</p>${x.to ? '<p class="mute">連號，會分成一條一條的 Take</p>' : ''}${ok || x.ok || x.seen ? '' : `<div class="chips"><span>卡號</span>${cs(x, cards(), v => v === x.card, 'scanCard')}</div><div class="chips"><span>檔號</span>${cs(x, x.alt.filter(Boolean).map(v => v.replace('-', '～')), v => v === clipName(x), 'scanClip')}</div>`}
<div class="seg res">${RESULTS.map(r => `<button class="${x.take === 'take' && x.result === r ? (maybe(x) ? 'may' : `on ${r.toLowerCase()}`) : ''}" data-act="scanRes" data-id="${x.id}" data-v="${r}">${r}</button>`).join('')}<button class="${x.take === 'ball' ? (maybe(x) ? 'may' : 'on ball') : ''}" data-act="scanRes" data-id="${x.id}" data-v="">灰球／色卡</button></div>${!ok && !x.result && x.take !== 'ball' && (x.ok || x.seen) ? `<div class="chips"><button class="chip" data-act="scanRes" data-id="${x.id}" data-v="none">表上沒寫結果</button></div>` : ''}`;
  }
  const cards = () => { const l = cur().items.filter(x => x.kind === 'file' && x.card?.length === 4), n = [...new Set([...l.filter(x => x.done), ...l].map(x => x.card))], c = [...new Set(l.map(x => x.card[0]))]; return [...new Set(n.flatMap(k => [k, ...c.map(a => a + k.slice(1))]))].slice(0, 6); }; // 這一頁出現過的卡號，人確認過的排前面
  // 縮圖一樣大、都填滿：範圍不夠寬就左右多給一點，太寬就上下多給一點
  const fit = b => { let w = Math.max(b.x2 - b.x1 + 16, 130), h = b.y2 - b.y1 + 16; const R = 232 / 84, cx = (b.x1 + b.x2) / 2, cy = (b.y1 + b.y2) / 2; if (w < h * R) w = h * R; else h = w / R; w = Math.min(w, PW); h = Math.min(h, PH); const x = Math.min(Math.max(0, cx - w / 2), PW - w), y = Math.min(Math.max(0, cy - h / 2), PH - h); return { x1: x + 8, y1: y + 8, x2: x + w - 8, y2: y + h - 8 }; };
  const row = (p, x, ro) => { const q = need(x), off = gone(x), st = off ? '不放進去' : q ? why(x) : x.done ? `✓ 已確認${x.kind === 'file' && x.take !== 'ball' && !x.result ? '，沒寫結果' : ''}` : ''; return `<div class="si ${off ? 'off' : q ? 'q' : x.done ? 'fin' : ''} ${Z.sel === x.id ? 'sel' : ''}" data-it="${x.id}"><button class="sc" data-act="scanSee" data-id="${x.id}" aria-label="在原圖上看${esc(x.label)}">${crop(p, fit(x.box), 232, 84)}</button><fieldset class="sb k-${x.kind}" ${ro ? 'disabled' : ''}><div class="sh"><h3>${esc(x.label)}</h3><small>${esc(st)}</small>${ro ? '' : `<span class="ibs">${icons(x)}</span>`}</div>${body(x)}</fieldset></div>`; };
  function vPage() {
    const p = cur(), n = left(p.items), done = put(p), l = mine().filter(q => !put(q) && !q.gone && q !== p && !q.none), sel = Z.sel && item(Z.sel);
    Z.held ||= new Map(); Z.tab ||= n ? 'todo' : 'sure'; if (Z.tab === 'todo') for (const x of p.items) if (need(x)) Z.held.set(x.id, 'todo');
    const in_ = t => p.items.filter(x => tabOf(x) === t), T = [['todo', '要修正', n], ['sure', '已讀好', in_('sure').length], ['etc', '其他', in_('etc').length]], show = in_(Z.tab);
    const tip = { todo: n ? '' : `<p class="alldone">沒把握的都看完了</p><div class="row"><button class="btn" data-act="scanTab" data-v="sure">看一下已讀好的</button></div>`, sure: '<p class="mute">這些讀得比較有把握，看過沒錯就不用動。要改直接點。手寫的中文還是可能讀錯，請對一下原圖。</p>', etc: '<p class="mute">畫的圖、空白的格子、不放進去的字。圖上其實有寫的話，點一下就能改。</p>' }[Z.tab];
    return top('<button class="btn" data-act="scanBack">‹ 全部</button>', `<b class="ttl">${esc(p.none ? '沒有找到表格' : pageName(p.items))}</b><small id="st"></small>`, l.length ? `<button class="btn" data-act="scanNext">下一頁（還有 ${l.length}）</button>` : '')
    + `<div class="sp"><div class="spl" data-scroll="spl"><div class="spi"><img data-pg="${p.id}" alt="手寫原圖">${sel ? `<i style="left:${sel.box.x1 / PW * 100}%;top:${sel.box.y1 / PH * 100}%;width:${(sel.box.x2 - sel.box.x1) / PW * 100}%;height:${(sel.box.y2 - sel.box.y1) / PH * 100}%"></i>` : ''}</div></div>
<div class="spr" data-scroll="spr">${p.none ? '<p>這一頁對不到場記表的格線，所以沒有讀。可能是別種表格、拍歪了，或照片蓋住太多。</p>' + (p.why ? `<p class="mute">代碼：格線 ${Math.round(p.why[0] * 100)}，欄位名稱 ${p.why[1]}／${p.why[2]}</p>` : '') : `${done ? '<p class="warn">這一頁已經放進場記表，這裡只能看。要改的話，到場記表裡改。</p>' : p.low ? '<p class="warn">這張圖太小或壓縮太多，容易讀錯，所以每一格都要你確認，也可能有寫的字沒有列出來。改用 Goodnotes 匯出的 PDF 會準很多。</p>' : ''}<div class="seg stab" role="tablist">${T.map(([k, t, c]) => `<button role="tab" aria-selected="${Z.tab === k}" class="${Z.tab === k ? 'on' : ''} ${k === 'todo' && c ? 'hot' : ''}" data-act="scanTab" data-v="${k}">${t}<b>${c}</b></button>`).join('')}</div>${Z.tab === 'todo' && !n ? '' : tip}${show.map(x => row(p, x, done)).join('')}${Z.tab === 'todo' && !n ? tip : ''}<p class="mute">沒讀到的字不會列在這裡，請對一下左邊的原圖。要補的字，放進場記表之後可以再加。</p>`}</div></div>
${p.none ? '' : `<footer class="dock">${done ? `<button class="btn big" data-act="open" data-id="${p.shotId}">已放進場記表，打開 ${esc(M.sceneLabel(done))}</button>` : `<button class="btn pri big" data-act="scanPut">${n ? `放進場記表（${n} 格沒確認）` : '放進場記表'}</button>`}</footer>`}`;
  }

  /* ---------- 面板 ---------- */
  const wide = () => Math.min(520, innerWidth / (S.set.zoom || 1) - 80);
  sheets.scanv = h => { const x = item(h.id), p = cur(); return `${head(x.label)}${crop(p, x.box, wide(), 170)}<input id="other" autocomplete="off" ${x.how === 'date' ? 'type="date"' : x.how === 'num' ? 'inputmode="decimal"' : 'autocapitalize="characters"'} value="${esc(x.v || x.alt[0] || '')}" ${x.how === 'scene' ? 'placeholder="EP04-S20-18"' : ''}>${x.how === 'scene' ? '<p class="mute">寫法：EP04-S20-18。沒有集數寫 S20-18，沒有鏡號寫 EP04-S20。</p>' : ''}<div class="row end"><button class="btn pri" data-act="scanSave">完成</button></div>`; };
  const slot = (h, k, t, v) => `<button class="val ${h.i === k ? 'on' : ''}" data-act="slot" data-v="${k}"><small>${t}</small>${esc(v)}</button>`;
  sheets.scanf = h => { const x = item(h.id), p = cur(); return `${head('檔號')}${crop(p, x.box, wide(), 170)}<div class="chips lg">${['A', 'B', 'C', 'D'].map(c => `<button class="chip ${h.cam === c ? 'on' : ''}" data-act="scanCam" data-v="${c}">${c} 機</button>`).join('')}</div><div class="row">${slot(h, 'card', '卡號', `${h.cam || '？'}${h.card || '___'}`)}${slot(h, 'clip', '檔號', `C${h.clip || '___'}`)}${slot(h, 'to', '連號到（沒有就空著）', h.to ? `C${h.to}` : '—')}</div>${keypad('next')}<div class="row end"><button class="btn pri" data-act="scanFileOk" ${h.cam && Number(h.card) && Number(h.clip) ? '' : 'disabled'}>完成</button></div>`; };

  /* ---------- 按鈕 ---------- */
  const seen = t => { Z.sure = ''; Z.tab = t; Z.held = null; Z.sel = ''; };
  const change = (id, fn) => { const x = item(id); (Z.held ||= new Map()).set(id, tabOf(x)); fn(x); Z.sel = id; keep(cur()); render(); };
  const setV = (id, v) => change(id, x => { x.v = v; x.done = true; });
  Object.assign(act, {
    scanGet: () => { Z.dlErr = ''; download(); }, scanErr() { Z.err = ''; if (!Z.busy) save({}, { kv: ['scanbusy'] }); render(); }, scanStop() { if (Z.busy) { Z.busy.stop = true; stopWorker(); } },
    scanOpen(d) { Z.id = d.v; seen(''); go('scanp'); }, scanBack() { Z.id = null; go('scan'); }, scanTab(d) { seen(d.v); render(); const e = document.querySelector('.spr'); if (e) e.scrollTop = 0; }, scanArt(d) { change(d.id, x => { Object.assign(x, x.was, { on: undefined, miss: undefined, to: undefined, done: true }); x.was = undefined; }); }, scanWord(d) { change(d.id, x => Object.assign(x, { was: { kind: 'art', label: x.label, ok: x.ok, v: '' }, kind: 'text', label: '圖裡的字', to: 'remark', on: true, v: '', ok: false, done: false, miss: true })); document.querySelector(`[data-it="${d.id}"] textarea`)?.focus(); },
    scanAgain() { Z.err = ''; Z.broken = false; download(true); }, // 新的下載完整才換掉舊的
    scanNext() { const l = mine().filter(q => !q.none && !q.gone && (!put(q) || q.k === Z.id)), n = l[(l.findIndex(q => q.k === Z.id) + 1) % l.length]; act.scanOpen({ v: n.k }); },
scanDel(d) { const p = Z.pages.find(q => q.k === d.v); p.gone = !p.gone; keep(p); render(); toast(p.gone ? '拿掉了，在這一頁最下面可以放回來' : '放回來了'); }, // 不真的刪除
    scanNone() { const l = mine().filter(p => p.none && !p.gone && !put(p)); for (const p of l) p.gone = true; save({ kv: l }); render(); toast(`拿掉 ${l.length} 頁，在這一頁最下面可以放回來`); },
    scanSee(d) { Z.sel = d.id; render(); const i = document.querySelector('.spi i'); i?.scrollIntoView({ block: 'center' }); },
    scanPick(d) { setV(d.id, d.v); }, scanSkip(d) { setV(d.id, ''); }, scanOk(d) { change(d.id, x => { if (x.kind === 'file' && x.take !== 'ball' && !x.result) x.seen = true; else x.done = true; }); if (need(item(d.id))) toast('檔號記好了。再點結果：OK、Keep 或 NG'); },
    scanSet(d) { change(d.id, x => { const f = shotField[x.id.split(':')[0]]; if (maybe(x)) x.v = []; /* 猜的不算選過：點哪個就是選哪個 */ x.touched = true; x.v = x.v.includes(d.v) ? x.v.filter(v => v !== d.v) : f && !f.multi ? [d.v] : x.opts.filter(v => v === d.v || x.v.includes(v)); x.done = x.v.length > 0; }); },
    scanOn(d) { change(d.id, x => { x.on = !x.on; }); }, scanDrop(d) { change(d.id, x => { x.drop = !x.drop; }); },
    scanUse(d) { change(d.id, x => Object.assign(x, { v: d.v, done: true, on: true, subs: [], alt: [] })); },
    scanSub(d) { if (!item(d.id).subs.length) return; change(d.id, x => { const c = [...x.v], n = c.slice(0, Number(d.n)).filter(v => v === '□').length; c[Number(d.n)] = d.v; x.v = c.join(''); x.subs.splice(n, 1); if (!x.v.includes('□')) x.done = true; }); },
    scanCard(d) { change(d.id, x => { const was = x.card; for (const y of cur().items) if (y.kind === 'file' && !y.ok && !y.done && y.card === was && y.row >= x.row) y.card = d.v; }); }, // 下面沿用同一個卡號的一起改
    scanClip(d) { change(d.id, x => { [x.clip, x.to = ''] = d.v.split('～'); }); }, scanRes(d) { change(d.id, x => { x.take = d.v ? 'take' : 'ball'; x.result = d.v === 'none' ? '' : d.v; if (x.ok || x.seen) x.done = true; }); },
    scanEdit(d) { S.sheet = { type: 'scanv', id: d.id }; renderSheet(); if (item(d.id).how !== 'date') $('#other').focus(); },
    scanSave() { const h = S.sheet, x = item(h.id); let v = $('#other').value.trim(); if (x.how === 'scene') { v = v.toUpperCase().replace(/[\s_]+/g, '-').replace(/^(EP\d+)-(\d)/, '$1-S$2'); const s = sceneOf(v); if (v && !s) return toast('寫法要像 EP04-S20-18'); if (s?.shotNo) v = v.replace(/-[^-]*$/, m => m.toLowerCase()); } if (x.how === 'num') { v = v.replace(/\s|mm$|k$/gi, ''); const foc = x.id.startsWith('focal'); if (v && !(foc ? /^\d+(\.\d+)?([-~～–]\d+(\.\d+)?)?$/ : /^\d+(\.\d+)?$/).test(v)) return toast(foc ? '只能填數字。變焦寫成 24-70' : '只能填數字，例如 180'); } S.sheet = null; setV(h.id, v); },
    scanFileEdit(d) { const x = item(d.id); S.sheet = { type: 'scanf', id: d.id, cam: x.card?.[0] || '', card: x.card?.slice(1) || '', clip: x.clip?.slice(1) || '', to: x.to?.slice(1) || '', i: x.card && x.card.length === 4 ? 'clip' : 'card', fresh: true }; renderSheet(); }, scanCam(d) { S.sheet.cam = d.v; renderSheet(); },
    scanFileOk() { const h = S.sheet, p3 = v => String(Number(v)).padStart(3, '0'), to = Number(h.to) || 0; if (to && (to <= Number(h.clip) || to - h.clip > 30)) return toast('「連號到」要比檔號大，最多 30 條。只有一條就把它刪掉'); S.sheet = null; let more = 0; change(h.id, x => { const was = x.card, now = h.cam + p3(h.card); if (was !== now) for (const y of cur().items) if (y.kind === 'file' && y.row > x.row && !y.ok && !y.done && y.card === was) { y.card = now; more++; } x.card = now; x.clip = `C${p3(h.clip)}`; x.to = to ? `C${p3(to)}` : ''; x.ok = false; x.struck = false; x.seen = true; x.done = x.take === 'ball' || !!x.result; }); const say = [more && `下面 ${more} 條同卡號的也一起改了`, need(item(h.id)) && '再點一下結果：OK、Keep 或 NG'].filter(Boolean); if (say.length) toast(say.join('。')); },
    scanPut() {
      const p = cur(), n = left(p.items);
      if (!camKnown(p.items)) { if (tabOf(item('cam')) !== Z.tab) seen(natural(item('cam'))); Z.sel = 'cam'; render(); document.querySelector('[data-it=cam]')?.scrollIntoView({ block: 'center' }); return toast('先選是哪一台攝影機'); }
      if (n && Z.sure !== `put${p.k}${n}`) { Z.sure = `put${p.k}${n}`; const f = p.items.filter(x => x.kind === 'file' && !x.drop && !x.ok && !x.done).length; return toast(`還有 ${n} 格沒確認。再按一次就放進去，沒確認的會留空白${f ? `，${f} 條檔號不建 Take、寫在備註` : ''}`); }
      const r = build(p.items, { project: S.set.project, recorder: S.set.recorder, device: S.set.device, cfg: cfgOf(), photoId: p.id }); p.shotId = r.shot.id; p.gone = false; Z.sure = ''; keep(p); Z.id = null; S.view = 'scan'; // 先記這一頁：中間斷電也不會放兩次
      commit(`${M.sceneLabel(r.shot)} 放進場記表`, r.shot.id, () => { S.shots.push(r.shot); S.takes.push(...r.takes); r.shot.updatedAt++; M.bumpRoll(roll(), projTakes()); });
      if (r.lost) toast(`放進去了。有 ${r.lost} 條檔號看不清，寫在備註裡`); else if (r.split) toast('放進去了。A、B 機的條數不一樣，所以分開記');
    },
  });
  // 打字時馬上存，但不重畫：重畫會讓正要按的按鈕不見
  document.addEventListener('input', e => { const id = e.target.dataset?.scan; if (!id || !cur()) return; grow(e.target); const x = item(id); Object.assign(x, { v: e.target.value.trim(), ok: false, subs: [], alt: [], on: true }); e.target.closest('.si').querySelector('.subs')?.remove(); // 打過字，候選字的位置就不準了
     x.done = !x.v.includes('□'); clearTimeout(Z.t); Z.t = setTimeout(keep, 250, cur()); });
  document.addEventListener('change', e => { if (e.target.id === 'scanFile') { const f = [...e.target.files]; e.target.value = ''; read(f); } if (e.target.dataset?.scan && cur()) { clearTimeout(Z.t); keep(cur()); S.stale = true; setTimeout(paintLater, 60); } }); // 等游標到了下一格再決定要不要重畫
  // 讀一張照片上的字（監看螢幕）。讀完就把辨識程式關掉，記憶體還給 iPad
  const words = async blob => { if (Z.busy?.photo) { stopWorker(); Z.busy = null; } if (Z.busy) throw Error('正在讀手寫場記表，讀完再試'); const me = Z.busy = { i: 0, n: 1, pages: 0, photo: true }; try { const bmp = await createImageBitmap(blob); return (await call({ op: 'text', bmp }, [bmp]).run()).lines; } finally { if (Z.busy === me) { Z.busy = null; stopWorker(); } } };
  const ready = async () => (Z.ready = await hasPack());
  return { words, ready, get: async () => { Z.dlErr = ''; while (Z.dl) await new Promise(r => setTimeout(r, 200)); /* 關掉面板時還在下載的，等它 */ if (!(await hasPack())) await download(); Z.ready = await hasPack(); return Z.ready ? '' : Z.dlErr || '沒有下載成功，請再試一次'; }, size: mb(total), stop: () => { if (Z.busy?.photo) { Z.busy = null; stopWorker(); } }, vScan, vPage, fill, rename(a, b) { const l = Z.pages.filter(p => p.project === a); l.forEach(p => { p.project = b; }); return l; }, rows: () => Z.pages, back: s => s.undone && s.photos.length < 2 && !s.cams.some(c => c.ink) && S.takes.every(t => t.shotId !== s.id || t.undone) && !S.snaps.some(x => x.txt?.shotId === s.id || x.inkb?.shotId === s.id || x.shot?.id === s.id) && Z.pages.some(p => s.photos.some(x => x.id === p.id)), /* 放進去後什麼都沒加、又復原掉的匯入：那一頁已經回到等你核對，不用再列在回收區 */ waiting: () => mine().filter(p => !p.gone && !put(p)).length, load(kv) { const b = kv.find(x => x.k === 'scanbusy'); if (b && !Z.busy) { Z.err = `上次還沒讀完就關掉了：${b.names.join('、')}。讀好的都在下面，少的那幾頁再選一次。`; } Z.pages = kv.filter(x => x.k.startsWith('scan:')).sort((a, b) => a.at - b.at); }, cur };
}
