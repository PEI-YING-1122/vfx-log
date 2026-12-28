// IndexedDB。每次寫入都等交易真正完成才算存好；寫入失敗一定往外丟，不可吞掉。
const NAME = 'vfx-log', VER = 1;
const STORES = ['shots', 'takes', 'photos', 'snapshots', 'kv'];
let db, mem = null;
// 只給線上試用版和示範版：瀏覽器不給存檔時放在記憶體，關掉就沒有。正式版不會走到這裡。
export function useMemory() { mem = Object.fromEntries(STORES.map(s => [s, new Map()])); }
const keyOf = s => (s === 'kv' ? 'k' : 'id');

export function open(name = NAME) {
  return new Promise((ok, no) => {
    const r = indexedDB.open(name, VER);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: keyOf(s) }); };
    r.onsuccess = () => { db = r.result; db.onversionchange = () => db.close(); ok(db); };
    r.onerror = () => no(r.error);
    r.onblocked = () => no(new Error('另一個視窗正在使用資料庫'));
  });
}
function tx(stores, mode) {
  try { return db.transaction(stores, mode, { durability: 'strict' }); } catch (e) { if (e.name === 'TypeError') return db.transaction(stores, mode); throw e; }
}
// put: { shots: [...], takes: [...] }；del: { takes: [id] }。全部成功或全部不寫。
export function write(put, del = {}) {
  const names = [...new Set([...Object.keys(put), ...Object.keys(del)])];
  if (!names.length) return Promise.resolve();
  if (mem) { for (const [s, rows] of Object.entries(put)) for (const r of rows) mem[s].set(r[keyOf(s)], structuredClone(r)); for (const [s, ids] of Object.entries(del)) ids.forEach(i => mem[s].delete(i)); return Promise.resolve(); }
  return new Promise((ok, no) => {
    let t;
    try {
      t = tx(names, 'readwrite');
      t.oncomplete = () => ok();
      t.onerror = () => no(t.error || new Error('寫入失敗'));
      t.onabort = () => no(t.error || new Error('寫入中斷'));
      for (const [s, rows] of Object.entries(put)) for (const r of rows) t.objectStore(s).put(r);
      for (const [s, ids] of Object.entries(del)) for (const id of ids) t.objectStore(s).delete(id);
    } catch (e) { try { t?.abort(); } catch { /* 已中止 */ } no(e); }
  });
}
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export const all = async store => (mem ? [...mem[store].values()].map(x => structuredClone(x)) : req(tx([store], 'readonly').objectStore(store).getAll()));
export const get = async (store, id) => (mem ? structuredClone(mem[store].get(id)) : req(tx([store], 'readonly').objectStore(store).get(id)));
export const keys = async store => (mem ? [...mem[store].keys()] : req(tx([store], 'readonly').objectStore(store).getAllKeys()));
