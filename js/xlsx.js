// 最小的 Excel 檔（.xlsx）讀寫：文字、數字、圖片、欄寬、凍結標題。沒有公式，所以內容不會被改動或計算。
import { zipParts, openZip } from './zip.js';
const enc = new TextEncoder(), dec = new TextDecoder();
// XML 不允許的控制字元拿掉，換行和 Tab 留著
const whole = s => s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, m => (m.length === 2 ? m : '')); // 半個表情符號拿掉（不用 lookbehind，舊的 iPadOS 不支援）
const clean = v => { const s = whole(String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')).replace(/\r\n?/g, '\n'); return s.length > 32000 ? `${whole(s.slice(0, 31900))}\n（字數超過 Excel 一格的上限，後面 ${s.length - 31900} 個字沒有放進來，請看工具裡的紀錄）` : s; };
const x = v => clean(v).replace(/_x(?=[0-9A-Fa-f]{4}_)/g, '_x005F_x').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const colName = i => (i > 25 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'http://schemas.openxmlformats.org', OD = `${NS}/officeDocument/2006/relationships`;
const STYLE = { '': 1, head: 2, ok: 3, warn: 4, bold: 5 };
// 樣式：0 預設、1 一般格、2 標題、3 綠、4 紅、5 粗體
const styles = `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${['FFFCE4D0', 'FFDDF3E3', 'FFFBDAD7'].map(c => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/><bgColor indexed="64"/></patternFill></fill>`).join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map(s => `<${s} style="thin"><color rgb="FFBFBFBF"/></${s}>`).join('')}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${[[0, 0], [1, 2, 'center'], [0, 3], [0, 4], [1, 0]].map(([f, l, h]) => `<xf numFmtId="0" fontId="${f}" fillId="${l}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${h ? `horizontal="${h}" ` : ''}vertical="center" wrapText="1"/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const width = s => [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0);

// sheets: [{ name, cols: [{ title, w }], rows: [[值 或 { v, s, img: { data, w, h } }]], imgH }]
export function makeXlsx(sheets) {
  const sst = new Map(), files = [], media = [], kinds = [], cell = c => (c && typeof c === 'object' ? c : { v: c }); let refs = 0;
  const si = v => { const s = clean(v); refs++; if (!sst.has(s)) sst.set(s, sst.size); return sst.get(s); };
  const one = (c, r, i, st) => { const { v, s } = cell(c), at = `${colName(i)}${r}`, sty = st ?? STYLE[s || '']; return v === undefined || v === null || v === '' ? `<c r="${at}" s="${sty}"/>` : typeof v === 'number' && Number.isFinite(v) ? `<c r="${at}" s="${sty}"><v>${v}</v></c>` : `<c r="${at}" s="${sty}" t="s"><v>${si(v)}</v></c>`; };
  sheets.forEach((sh, n) => {
    const pics = [], id = n + 1, body = sh.rows.map((row, k) => {
      const r = k + 2, lines = Math.max(1, ...row.map((c, i) => { const v = cell(c).v; return v === undefined || v === null ? 1 : String(v).split('\n').reduce((a, l) => a + Math.max(1, Math.ceil(width(l) / Math.max(4, sh.cols[i].w - 1))), 0); }));
      row.forEach((c, i) => { const p = cell(c).img; if (p) pics.push({ ...p, r: r - 1, c: i }); });
      const h = Math.min(400, Math.max(lines * 15.5 + 5, row.some(c => cell(c).img) ? (sh.imgH || 90) : 0));
      return `<row r="${r}" ht="${h}" customHeight="1">${row.map((c, i) => one(c, r, i)).join('')}</row>`;
    }).join('');
    const last = `${colName(sh.cols.length - 1)}${sh.rows.length + 1}`;
    files.push({ name: `xl/worksheets/sheet${id}.xml`, data: enc.encode(`${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${OD}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"${n ? '' : ' tabSelected="1"'}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${sh.cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.w}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1" ht="24" customHeight="1">${sh.cols.map((c, i) => one(c.title, 1, i, STYLE.head)).join('')}</row>${body}</sheetData>${sh.rows.length ? `<autoFilter ref="A1:${last}"/>` : ''}<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup orientation="landscape" paperSize="9" fitToHeight="0"/>${pics.length ? '<drawing r:id="rId1"/>' : ''}</worksheet>`) });
    if (!pics.length) return;
    kinds.push(id);
    const rel = [], EMU = 9525, H = (sh.imgH || 90) * 4 / 3 - 8;
    const an = pics.map((p, i) => {
      let m = media.indexOf(p.data); if (m < 0) { media.push(p.data); m = media.length - 1; files.push({ name: `xl/media/image${m + 1}.jpeg`, data: p.data }); }
      rel.push(`<Relationship Id="rId${i + 1}" Type="${OD}/image" Target="../media/image${m + 1}.jpeg"/>`);
      const box = sh.cols[p.c].w * 7 - 6, k = Math.min(box / p.w, H / p.h), w = Math.max(1, Math.round(p.w * k)), h = Math.max(1, Math.round(p.h * k));
      return `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.c}</xdr:col><xdr:colOff>${4 * EMU}</xdr:colOff><xdr:row>${p.r}</xdr:row><xdr:rowOff>${4 * EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${w * EMU}" cy="${h * EMU}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="圖 ${i + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
    }).join('');
    files.push({ name: `xl/drawings/drawing${id}.xml`, data: enc.encode(`${HEAD}<xdr:wsDr xmlns:xdr="${NS}/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${OD}">${an}</xdr:wsDr>`) });
    files.push({ name: `xl/drawings/_rels/drawing${id}.xml.rels`, data: enc.encode(`${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${rel.join('')}</Relationships>`) });
    files.push({ name: `xl/worksheets/_rels/sheet${id}.xml.rels`, data: enc.encode(`${HEAD}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${OD}/drawing" Target="../drawings/drawing${id}.xml"/></Relationships>`) });
  });
  const MAIN = 'application/vnd.openxmlformats-officedocument.spreadsheetml', N = sheets.length;
  files.unshift(
    { name: '[Content_Types].xml', data: enc.encode(`${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="${MAIN}.sheet.main+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${MAIN}.worksheet+xml"/>`).join('')}${kinds.map(i => `<Override PartName="/xl/drawings/drawing${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${MAIN}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${MAIN}.sharedStrings+xml"/></Types>`) },
    { name: '_rels/.rels', data: enc.encode(`${HEAD}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: 'xl/workbook.xml', data: enc.encode(`${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${OD}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${x(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${sheets.map((s, i) => (s.rows.length ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${x(s.name)}'!$A$1:$${colName(s.cols.length - 1)}$${s.rows.length + 1}</definedName>` : '')).join('')}</definedNames></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(`${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${OD}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${N + 1}" Type="${OD}/styles" Target="styles.xml"/><Relationship Id="rId${N + 2}" Type="${OD}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`) },
    { name: 'xl/styles.xml', data: enc.encode(styles) },
    { name: 'xl/sharedStrings.xml', data: enc.encode(`${HEAD}<sst xmlns="${NS}/spreadsheetml/2006/main" count="${refs}" uniqueCount="${sst.size}">${[...sst.keys()].map(s => `<si><t xml:space="preserve">${x(s)}</t></si>`).join('')}</sst>`) },
  );
  return new Blob(zipParts(files), { type: `${MAIN}.sheet` });
}

// 把剛做好的檔案重新讀回來，拿來和紀錄逐格比對
const un = s => s.replace(/&(lt|gt|quot|amp|apos);/g, (m, k) => ({ lt: '<', gt: '>', quot: '"', amp: '&', apos: "'" }[k])).replace(/_x005F_x/g, '_x');
export async function readXlsx(blob) {
  const z = await openZip(blob), get = async n => dec.decode(await z.get(n));
  const sst = [...(await get('xl/sharedStrings.xml')).matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map(m => un(m[1])), names = [...(await get('xl/workbook.xml')).matchAll(/<sheet name="([^"]*)"/g)].map(m => un(m[1])), out = {};
  for (const [i, n] of names.entries()) out[n] = [...(await get(`xl/worksheets/sheet${i + 1}.xml`)).matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)].map(r => [...r[1].matchAll(/<c r="[A-Z]+\d+" s="\d+"(?: t="(s)")?(?:\/>|><v>([^<]*)<\/v><\/c>)/g)].map(c => (c[2] === undefined ? '' : c[1] ? sst[Number(c[2])] : Number(c[2]))));
  return out;
}
// 回傳比對了幾格；有一格不同就丟錯
export async function checkXlsx(blob, sheets) {
  const got = await readXlsx(blob); let n = 0;
  for (const s of sheets) {
    const g = got[s.name]; if (!g || g.length !== s.rows.length + 1) throw new Error(`「${s.name}」的筆數不對`);
    s.rows.forEach((row, i) => row.forEach((c, k) => { const v = c && typeof c === 'object' ? c.v : c, w = v === undefined || v === null ? '' : typeof v === 'number' ? v : clean(v); if (g[i + 1][k] !== w) throw new Error(`「${s.name}」第 ${i + 2} 列「${s.cols[k].title}」和紀錄不同`); n++; }));
  }
  return n;
}
