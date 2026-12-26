// 最小的 ZIP 讀寫（只存不壓縮：照片已是 JPEG，再壓沒有意義）。
// 用 ZIP 是為了備份檔在任何電腦上都能打開看照片，不會被這個工具綁住。
const T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
const enc = new TextEncoder(), dec = new TextDecoder();

// files: [{ name, data: Uint8Array }]，回傳可直接交給 Blob 的片段
export function zipParts(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], central = [];
  let off = 0, csize = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, n, 4], [22, n, 4], [26, name.length, 2], [28, 0, 2]].forEach(([o, v, s]) => (s === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true)));
    parts.push(new Uint8Array(h.buffer), name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, n, 4], [24, n, 4], [28, name.length, 2], [42, off, 4]].forEach(([o, v, s]) => (s === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true)));
    central.push(new Uint8Array(c.buffer), name);
    csize += 46 + name.length;
    off += 30 + name.length + n;
  }
  if (off > 0xFFFFFFF0 || files.length > 65000) throw new Error('備份超過 4 GB，請改成分天匯出。');
  const e = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, csize, 4], [16, off, 4]].forEach(([o, v, s]) => (s === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true)));
  return [...parts, ...central, new Uint8Array(e.buffer)];
}

// 讀 Blob／File，每個檔案用到才讀進記憶體。內容和 CRC 不符就丟錯。
export async function openZip(blob) {
  const bad = m => new Error(`檔案不完整或不是備份檔（${m}）`);
  const read = async (a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
  const size = blob.size;
  if (size < 22) throw bad('太小');
  const tail = await read(Math.max(0, size - 65557), size);
  let p = tail.length - 22;
  const tv = new DataView(tail.buffer);
  while (p >= 0 && tv.getUint32(p, true) !== 0x06054b50) p--;
  if (p < 0) throw bad('找不到檔尾，可能沒有傳完');
  const count = tv.getUint16(p + 10, true), csize = tv.getUint32(p + 12, true), coff = tv.getUint32(p + 16, true);
  if (coff + csize > size) throw bad('長度不符');
  const cd = await read(coff, coff + csize), cv = new DataView(cd.buffer);
  const map = new Map();
  for (let i = 0, o = 0; i < count; i++) {
    if (o + 46 > cd.length || cv.getUint32(o, true) !== 0x02014b50) throw bad('目錄損壞');
    const nl = cv.getUint16(o + 28, true), xl = cv.getUint16(o + 30, true), ml = cv.getUint16(o + 32, true);
    map.set(dec.decode(cd.subarray(o + 46, o + 46 + nl)), { method: cv.getUint16(o + 10, true), crc: cv.getUint32(o + 16, true), csize: cv.getUint32(o + 20, true), off: cv.getUint32(o + 42, true) });
    o += 46 + nl + xl + ml;
  }
  return {
    names: [...map.keys()],
    async get(name) {
      const e = map.get(name);
      if (!e) throw bad(`少了 ${name}`);
      const h = await read(e.off, e.off + 30);
      if (h.length < 30) throw bad(name);
      const hv = new DataView(h.buffer), s = e.off + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
      let d = await read(s, s + e.csize);
      // 在電腦上解開又重新壓縮過的備份也讀得進來
      if (e.method === 8 && globalThis.DecompressionStream) d = new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      else if (e.method !== 0) throw bad('壓縮格式不支援');
      if (crc32(d) !== e.crc) throw bad(`${name} 內容損壞`);
      return d;
    },
  };
}
