// 欄位定義：唯一來源。介面、缺漏檢查、備份、之後的 Excel 和手寫辨識都讀這一份。
// need: 'must' 必填（紙本紅色）／'opt' 選填（紙本綠色，或只在資料庫有的欄位）
// src:  '紙本' 紙本場記表有、'資料庫' 〈特效場記表要記什麼〉有
export const SCHEMA_VERSION = 3;

// later:true 位置收在下面、依序填時最後才問（使用者 2027-01-01 指定）。
// need:'match' 只有要做攝影機追蹤的鏡頭才必填，規則在 model.js 的 needsMatch（使用者 2027-01-01 同意）。
// 每台攝影機各一份。keep:true 表示開新鏡頭時沿用上一顆；sync:true 表示同場多機預設一起改。
export const CAM_FIELDS = [
  { id: 'focal', label: '焦段', unit: 'mm', type: 'num', need: 'must', group: 'lens', src: '紙本＋資料庫', opts: ['12', '14', '18', '21', '25', '27', '32', '35', '40', '50', '65', '75', '85', '100', '135'], zoom: true },
  { id: 'aperture', label: '光圈', type: 'num', prefix: 'T', need: 'must', group: 'lens', src: '資料庫', opts: ['1.4', '2', '2.8', '4', '5.6', '8', '11', '16'] },
  { id: 'iso', label: 'ISO', type: 'num', need: 'must', group: 'cam', keep: true, sync: true, src: '紙本＋資料庫', opts: ['200', '400', '500', '640', '800', '1000', '1280', '1600', '3200'] },
  { id: 'shutter', label: '開角度', unit: '度', type: 'num', need: 'must', group: 'cam', keep: true, sync: true, src: '紙本＋資料庫', opts: ['45', '90', '144', '172.8', '180', '216', '270', '356'] },
  { id: 'wb', label: '色溫', unit: 'K', type: 'num', need: 'must', group: 'cam', keep: true, sync: true, src: '紙本＋資料庫', opts: ['2800', '3200', '3800', '4300', '4800', '5600', '6000', '6500'] },
  { id: 'fps', label: '格率 FPS', short: 'FPS', type: 'num', need: 'must', group: 'cam', keep: true, sync: true, src: '紙本＋資料庫', opts: ['23.976', '24', '25', '29.97', '30', '48', '50', '60', '96', '120'] },
  { id: 'res', label: '解析度 Res.', short: '解析度', type: 'text', need: 'must', group: 'cam', keep: true, sync: true, src: '紙本＋資料庫', opts: ['4.6K Open Gate', '4.5K Open Gate', 'UHD 3.8K 16:9', '4K 16:9', '4K 17:9', '6K', '8K'] },
  { id: 'height', later: true, label: '機高（離地距離）', short: '機高', unit: 'm', type: 'num', need: 'match', group: 'pos', move: true, unk: true, src: '紙本＋資料庫', opts: ['0.3', '0.5', '0.8', '1', '1.2', '1.4', '1.5', '1.6', '1.65', '1.7', '1.8', '2', '2.5', '3'] },
  { id: 'dist', later: true, label: '到主體距離（被攝物距離）', short: '到主體', unit: 'm', type: 'num', need: 'match', group: 'pos', move: true, unk: true, src: '紙本＋資料庫', opts: ['0.5', '0.8', '1', '1.5', '2', '2.5', '3', '4', '5', '6', '8', '10'] },
  { id: 'angle', later: true, label: '角度（仰＋／俯－）', short: '角度', unit: '度', type: 'num', signed: true, need: 'match', group: 'pos', move: true, unk: true, src: '紙本', opts: ['-45', '-30', '-15', '-10', '-5', '0', '5', '10', '15', '30', '45'] },
  { id: 'move', label: '運鏡', type: 'text', need: 'must', group: 'pos', src: '紙本＋資料庫', opts: ['定鏡', '搖 Pan', '俯仰 Tilt', '推', '拉', '橫移', '升降', '手持', '穩定器', '搖臂', '變焦 Zoom', '空拍'], multi: true },
  { id: 'track', label: '軌道長', unit: 'm', type: 'num', need: 'track', group: 'pos', unk: true, src: '紙本', opts: ['1', '2', '3', '4', '5', '6', '8', '10'] },
  { id: 'lens', label: '鏡頭型號', type: 'text', need: 'opt', group: 'lens', keep: true, src: '資料庫', opts: ['5i', '紫色鏡頭', '租借的鏡頭'] },
  { id: 'focus', label: '對焦距離', unit: 'm', type: 'num', need: 'opt', group: 'lens', src: '資料庫', opts: ['0.5', '1', '1.5', '2', '3', '5', '10'] },
  { id: 'filter', label: '濾鏡', type: 'text', need: 'opt', group: 'lens', src: '資料庫', opts: ['無', 'ND 0.3', 'ND 0.6', 'ND 0.9', 'ND 1.2', 'ND 1.8', 'CPL', '柔焦'], multi: true },
  { id: 'model', label: '機型', type: 'text', need: 'opt', group: 'cam', keep: true, src: '資料庫', opts: ['ALEXA 35', 'ALEXA Mini LF', 'ALEXA Mini', 'Sony VENICE 2', 'Sony BURANO', 'Sony FX9', 'Sony FX6', 'Sony FX3', 'RED V-RAPTOR', 'RED KOMODO', 'Blackmagic', 'Canon', 'DJI'] },
  { id: 'board', label: '分鏡鏡號（這台機）', short: '分鏡', type: 'shotno', need: 'opt', group: 'id', src: '紙本', hint: '這台機拍的是別的分鏡時才填，例如 A 機拍 9、B 機拍 6。' },
];

// 場記表。id 在 CARD 裡的一張填一次；其他的（CG、備註、景別、量測…）每台機各一份，互不連動（使用者 2026-12-26 指定）。
export const CARD = ['story', 'ep', 'scene', 'shotNo', 'date', 'recorder'];
export const SHOT_FIELDS = [
  { id: 'story', label: '劇中內容', type: 'text', need: 'opt', group: 'id', src: '使用者指定' },
  { id: 'ep', label: '集', type: 'shotno', need: 'opt', group: 'id', src: '紙本' },
  { id: 'scene', label: '場次', type: 'shotno', need: 'must', group: 'id', src: '紙本＋資料庫' },
  { id: 'shotNo', label: '鏡號', type: 'shotno', need: 'must', group: 'id', src: '紙本＋資料庫' },
  { id: 'date', label: '日期', type: 'date', need: 'must', group: 'id', src: '紙本＋資料庫' },
  { id: 'recorder', label: '記錄者（填表人）', short: '記錄者', type: 'text', need: 'opt', group: 'id', src: '紙本＋資料庫' },
  { id: 'unit', label: '拍攝組別', type: 'text', need: 'opt', group: 'id', keep: true, src: '資料庫', opts: ['主組', 'B 組', '特效組', '空拍組'] },
  { id: 'place', label: '劇中地', type: 'text', need: 'opt', group: 'scene', keep: true, src: '紙本', opts: [] },
  { id: 'size', label: '畫面（景別）', short: '景別', type: 'text', need: 'opt', group: 'scene', multi: true, src: '紙本', opts: ['超遠', '遠', '中', '近', '特', '微', '空', '空拍', '其他'] },
  { id: 'io', label: 'I/O 內外', short: '內／外', type: 'text', need: 'opt', group: 'scene', keep: true, src: '紙本', opts: ['內', '外'] },
  { id: 'dn', label: 'D/N 時段', short: '時段', type: 'text', need: 'opt', group: 'scene', keep: true, src: '紙本', opts: ['晨', '日', '昏', '夜'] },
  { id: 'fxType', label: 'CG 內容（類型）', short: '特效類型', type: 'text', need: 'must', group: 'fx', multi: true, src: '紙本', opts: ['修圖', '修 Mark', '鋼絲', 'CG', 'Key G', 'Key B', 'LED', 'AI', '其他'] },
  { id: 'fxWhat', label: '要做什麼', type: 'note', need: 'opt', group: 'fx', src: '紙本＋資料庫' },
  { id: 'fxKeep', label: '留', type: 'note', need: 'opt', group: 'fx', src: '資料庫' },
  { id: 'fxSwap', label: '換', type: 'note', need: 'opt', group: 'fx', src: '資料庫' },
  { id: 'fxAdd', label: '加', type: 'note', need: 'opt', group: 'fx', src: '資料庫' },
  { id: 'fxHard', label: '難度', type: 'text', need: 'opt', group: 'fx', src: '資料庫', opts: ['低', '中', '高'] },
  { id: 'marker', label: '追蹤點間距', unit: 'm', type: 'num', need: 'opt', group: 'ref', src: '資料庫', opts: ['0.2', '0.3', '0.5', '0.6', '1', '1.5', '2'] },
  { id: 'screen', label: '藍綠幕距離', unit: 'm', type: 'num', need: 'opt', group: 'ref', src: '資料庫', opts: ['0.5', '1', '1.5', '2', '3', '5'] },
  { id: 'gridNo', label: '鏡頭格線編號', type: 'shotno', need: 'opt', group: 'ref', src: '資料庫' },
  { id: 'proxy', label: '替代物尺寸', type: 'note', need: 'opt', group: 'ref', src: '資料庫' },
  { id: 'handoff', label: '接手點', type: 'note', need: 'opt', group: 'ref', src: '資料庫' },
  { id: 'refFile', label: '參考照檔號', type: 'note', need: 'opt', group: 'ref', src: '資料庫' },
  { id: 'remark', label: '備註', type: 'note', need: 'opt', group: 'ref', src: '紙本' },
];

export const INFO_FIELDS = SHOT_FIELDS.filter(f => !CARD.includes(f.id));
// CG 內容這一組，可以整組照抄另一台機。
export const CG_FIELDS = ['fxType', 'fxWhat', 'fxKeep', 'fxSwap', 'fxAdd', 'fxHard'];

// 圖片分類，掛在鏡頭層。照片可以另外標是哪台機的（p.cam），沒標就是共用。
export const PHOTO_KINDS = [
  { id: 'frame', label: '畫面' },
  { id: 'site', label: '現場' },
  { id: 'board', label: '分鏡' },
  { id: 'plan', label: '平面圖' },
  { id: 'aiRef', label: '新場景參考' },
  { id: 'note', label: '手寫' },
];

export const TAKE_KINDS = {
  take: 'Take', plate: '空景', ball: '灰球／色卡', hdri: 'HDRI',
};
export const RESULTS = ['OK', 'Keep', 'NG'];
export const CAM_NAMES = ['A', 'B', 'C', 'D', 'E', 'F', '空拍', '水底'];
// 專案基本設定：每台機開拍前先填這兩項，選到那台機就帶入。
export const PRESET = ['model', 'res'];
// 場記表狀態，由內容自動判斷，不用人選。
export const STATUS = [['none', '未拍'], ['miss', '待補'], ['done', '已齊']];
// 快選詞：寫進既有的文字欄位，不是新欄位。
export const QUICK = { remark: ['有側錄 mo', '有側錄現場'], take: ['後期用這條', '表演好', '走位錯', '焦點軟', '穿幫', '機器問題'] };
export const UNKNOWN = '沒量';

export const camField = Object.fromEntries(CAM_FIELDS.map(f => [f.id, f]));
export const shotField = Object.fromEntries(SHOT_FIELDS.map(f => [f.id, f]));
