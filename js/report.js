// 把紀錄排成 Excel 的五張表。只搬資料，不改內容；沒有填的就空白，不猜。
import { CAM_FIELDS, INFO_FIELDS, UNKNOWN, TAKE_KINDS, PHOTO_KINDS } from './fields.js';
import { filled, fileName, clipName, sceneLabel, boardLabel, effective, liveTakes, showVal, shotStatus, missing } from './model.js';
import { audit } from './merge.js';

const time = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
// 純數字的存成數字，Excel 才能排序、篩選；範圍、沒量到存文字
const val = (f, v) => (!filled(v) ? '' : f.type === 'num' && typeof v !== 'object' && /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : showVal({ ...f, unit: '', prefix: '' }, v));
const title = f => `${f.short || f.label}${f.unit ? `（${f.unit}）` : ''}`;
const cardOf = (n, c) => (filled(c.card) || filled(c.clip) ? fileName(n, c) : '');
const list = a => a.filter(Boolean).join('\n');
const DONE = { none: '未拍', miss: '待補', done: '已齊' };

// 「可用檔案」照使用者自己的總表：欄位順序、光球、鏡頭_5i 這些寫法都一樣，可以直接貼過去
// 一顆鏡頭、一台機的「畫面」：先用標了這台機的，沒有才用共用的
export function frameOf(shot, cam) { const l = shot.photos.filter(p => !p.deletedAt && p.kind === 'frame'); return l.find(p => p.cam === cam) || l.find(p => !p.cam) || null; }

export function buildReport({ shots, takes, docs = [], apart = [], pic = () => null, ink = () => null }) {
  const a = audit(shots, takes, apart), num = v => String(v ?? '');
  const all = [...a.shots].sort((x, y) => num(x.date).localeCompare(num(y.date)) || num(x.ep).localeCompare(num(y.ep), 'zh-Hant', { numeric: true }) || num(x.scene).localeCompare(num(y.scene), 'zh-Hant', { numeric: true }) || num(x.shotNo).localeCompare(num(y.shotNo), 'zh-Hant', { numeric: true }) || x.createdAt - y.createdAt);
  const usable = [], files = [], cards = [], issues = [], blank = n => ({ name: n, on: true, base: {}, diff: {}, info: {} });
  // 停用的、已經移除但還有 Take 的機器也要列，不然內容會少
  const camsOf = s => [...s.cams, ...[...new Set(liveTakes(a.takes, s.id).flatMap(t => Object.keys(t.cams)))].filter(n => !s.cams.some(c => c.name === n)).map(blank)];
  for (const s of all) {
    const ts = liveTakes(a.takes, s.id), kinds = k => ts.filter(t => t.kind === k), miss = missing(s, a.takes), photos = s.photos.filter(p => !p.deletedAt);
    for (const c of camsOf(s)) {
      const n = c.name, main = kinds('take').filter(t => t.cams[n]), ok = main.filter(t => t.cams[n].result === 'OK'), use = ok.length ? ok : main.filter(t => t.cams[n].result === 'Keep');
      const extra = [['ball', '光球'], ['plate', '空景']].flatMap(([k, l]) => kinds(k).filter(t => t.cams[n]).map(t => [l, t.cams[n]]));
      for (const t of use) {
        const e = effective(c, t.cams[n].diff), me = t.cams[n], rm = c.info.remark || '', f = frameOf(s, n), has = v => filled(v) && v !== UNKNOWN;
        const given = [extra.some(([l]) => l === '光球') && '光球 / 色卡', extra.some(([l]) => l === '空景') && '空景', kinds('hdri').length && 'HDRI', /有側錄 ?mo/i.test(rm) && '側錄mo', /有側錄現場/.test(rm) && '側錄現場', (has(e.height) || has(e.angle)) && '機高角度(場記表)', /scan|lidar/i.test(rm) && 'Scan / Lidar'];
        const fx = [showVal({}, c.info.fxType), c.info.fxWhat, c.info.fxKeep && `留：${c.info.fxKeep}`, c.info.fxSwap && `換：${c.info.fxSwap}`, c.info.fxAdd && `加：${c.info.fxAdd}`];
        usable.push([f ? { v: '', img: pic(f.id) } : '', boardLabel(s, c), c.info.place || '', list([cardOf(n, me) || '檔號未填', ...extra.map(([l, x]) => `${filled(x.clip) ? (x.card === me.card ? clipName(x.clip) : fileName(n, x)) : '檔號未填'}_${l}`)]), given.filter(Boolean).join(', '),
          list([`${n}cam${e.model ? `_${e.model}` : ''}`, e.res, e.lens && (/鏡頭/.test(e.lens) ? e.lens : `鏡頭_${e.lens}`)]), filled(e.focal) ? showVal(CAM_FIELDS[0], e.focal) : '', '', list(fx), list([rm, me.result === 'Keep' && '（只有 Keep，沒有 OK）', ...t.tags, t.note]), c.ink?.strokes.length ? { v: '', img: ink(s.id, n) } : '', s.date, s.story || '', `Take ${t.no}`, me.result, s.recorder || '']);
      }
      cards.push([sceneLabel(s), s.date, s.story || '', s.ep, s.scene, s.shotNo, n, `${DONE[shotStatus(s, a.takes)]}${c.on ? '' : '（這台停用）'}`, main.length, ok.length, ...CAM_FIELDS.map(f => val(f, c.base[f.id])), ...INFO_FIELDS.map(f => val(f, c.info[f.id])), c.ink?.strokes.length ? { v: '', img: ink(s.id, n) } : '', PHOTO_KINDS.map(k => [k.label, photos.filter(p => p.kind === k.id && (!p.cam || p.cam === n)).length]).filter(x => x[1]).map(x => x.join(' ')).join('、'), miss.filter(m => !m.cam || m.cam === n).map(m => m.label).join('、'), s.recorder || '', time(s.updatedAt), s.id]);
    }
    for (const t of ts) {
      const base = (n, me, c) => { const e = c ? effective(c, me.diff) : {}; return [sceneLabel(s), s.date, s.story || '', TAKE_KINDS[t.kind], t.no ?? '', n, me ? cardOf(n, me) : t.hdriFile || '', me && t.kind === 'take' ? { v: me.result, s: me.result === 'OK' ? 'ok' : me.result === 'NG' ? 'warn' : '' } : '', ...CAM_FIELDS.map(f => val(f, e[f.id])), me ? Object.keys(me.diff).map(k => title(CAM_FIELDS.find(f => f.id === k) || { label: k })).join('、') : '', t.tags.join('、'), t.note, t.by || '', time(t.at), t.id]; };
      const cs = Object.entries(t.cams);
      if (!cs.length) files.push(base('', null, null)); else for (const [n, me] of cs) files.push(base(n, me, s.cams.find(c => c.name === n) || blank(n)));
    }
    if (miss.length) issues.push(['缺漏', sceneLabel(s), s.date, miss.map(m => m.label).join('、'), s.recorder || '']);
  }
  for (const [x, y] of a.pairs) issues.push(['同一顆有兩張', sceneLabel(x), x.date, `${x.recorder || '未填'}（${x.date}）和 ${y.recorder || '未填'}（${y.date}）`, '']);
  for (const d of a.files) issues.push(['檔號重複', d.file, d.a.shot.date, `${sceneLabel(d.a.shot)} 和 ${sceneLabel(d.b.shot)}`, '']);
  for (const g of a.gaps) issues.push(['跳號（不一定是漏記）', g.text, '', `${g.n} 個檔號沒有紀錄`, '']);
  const by = new Map(); for (const t of a.takes) for (const w of (t.by || '未填').split('、')) by.set(w, (by.get(w) || 0) + 1);
  const nFile = a.takes.reduce((k, t) => k + Object.keys(t.cams).length, 0), nNone = a.takes.filter(t => !Object.keys(t.cams).length).length;
  const stats = [['場記表', all.length], ['Take 紀錄（含空景、灰球、HDRI）', a.takes.length], ['攝影機檔案（每台機各算一個）', nFile], ['沒有攝影機檔案的紀錄（HDRI）', nNone], ['「全部檔案」應有的列數', nFile + nNone], ['「可用檔案」列數', usable.length], ...[...by].map(([k, v]) => [`記錄者 ${k} 的 Take`, v]), ['備註文件', docs.length]];
  if (files.length !== nFile + nNone) throw new Error('Excel 的筆數和紀錄對不起來');
  const c = (t, w) => ({ title: t, w });
  return { counts: { shots: all.length, takes: a.takes.length, files: files.length, usable: usable.length, issues: issues.length }, sheets: [
    { name: '可用檔案', imgH: 92, cols: [c('畫面', 27), c('現場 Scene', 16), c('場景', 16), c('拍攝檔號', 18), c('提供的資訊', 24), c('鏡頭資訊', 20), c('焦段', 12), c('場記表頁碼', 14), c('後期內容', 36), c('備註', 30), c('手寫備註', 27), c('日期', 12), c('劇中內容', 16), c('Take', 9), c('結果', 8), c('記錄者', 10)], rows: usable },
    { name: '全部檔案', cols: [c('現場 Scene', 16), c('日期', 12), c('劇中內容', 16), c('種類', 11), c('Take', 7), c('攝影機', 8), c('檔號', 14), c('結果', 8), ...CAM_FIELDS.map(f => c(title(f), 14)), c('這條有變動的設定', 20), c('筆記快選', 18), c('筆記', 28), c('記錄者', 10), c('時間', 17), c('紀錄編號', 14)], rows: files },
    { name: '場記表', imgH: 92, cols: [c('現場 Scene', 16), c('日期', 12), c('劇中內容', 16), c('集', 6), c('場次', 8), c('鏡號', 8), c('攝影機', 8), c('狀態', 8), c('Take 數', 9), c('OK 數', 8), ...CAM_FIELDS.map(f => c(title(f), 14)), ...INFO_FIELDS.map(f => c(title(f), f.type === 'note' ? 26 : 14)), c('手寫備註', 27), c('照片', 20), c('還缺', 26), c('記錄者', 10), c('最後修改', 17), c('紀錄編號', 14)], rows: cards },
    { name: '缺漏和重複', cols: [c('種類', 20), c('哪裡', 22), c('日期', 12), c('說明', 60), c('記錄者', 12)], rows: issues },
    { name: '備註文件', cols: [c('日期', 12), c('劇中內容', 18), c('標題', 24), c('內容', 90), c('最後修改', 17)], rows: docs.map(d => [d.date, d.story || '', d.title || '', d.text || '', time(d.updatedAt)]) },
    { name: '筆數', cols: [c('項目', 38), c('數量', 12)], rows: stats },
  ] };
}
