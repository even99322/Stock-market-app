// 量化模型的本機資料庫（IndexedDB）：存日線與月營收，避免每次重新下載。無法使用時退回記憶體。
import type { RawSeries } from './types';

const DB = 'stocksim-quant', VER = 1;
export interface CachedSeries extends RawSeries {
  /** 最近一次向 Yahoo 查詢的時間（毫秒） */
  at: number;
  /** 查詢當時，市場的最後一個交易日（天數）：和這檔最後成交日相差很多，代表已經停止交易 */
  seen?: number;
  /** 找不到這檔股票（下市且 Yahoo 沒有資料） */
  missing?: boolean;
}

let dbp: Promise<IDBDatabase | null> | null = null;
const mem = new Map<string, any>();

const STORES = ['px', 'kv'];
/** 開啟資料庫；資料表不齊全（例如上次建立到一半中斷）時刪掉重建一次 */
function tryOpen(again: boolean): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      if (typeof indexedDB === 'undefined') return res(null);
      const r = indexedDB.open(DB, VER);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => {
        const d = r.result;
        if (STORES.every((s) => d.objectStoreNames.contains(s))) return res(d);
        d.close();
        if (!again) return res(null);
        const x = indexedDB.deleteDatabase(DB);
        x.onsuccess = () => tryOpen(false).then(res);
        x.onerror = x.onblocked = () => res(null);
      };
      r.onerror = r.onblocked = () => res(null);
    } catch { res(null); }
  });
}
const open = () => (dbp ??= tryOpen(true));

type StoreName = 'px' | 'kv';
export async function dbGetMany<T>(store: StoreName, keys: string[]): Promise<Map<string, T>> {
  const db = await open();
  const out = new Map<string, T>();
  if (!db) { for (const k of keys) { const v = mem.get(store + '|' + k); if (v) out.set(k, v); } return out; }
  return new Promise((res) => {
    try {
      const tx = db.transaction(store, 'readonly'), s = tx.objectStore(store);
      for (const k of keys) { const r = s.get(k); r.onsuccess = () => { if (r.result !== undefined) out.set(k, r.result as T); }; }
      tx.oncomplete = () => res(out);
      tx.onerror = tx.onabort = () => res(out);
    } catch { res(out); }
  });
}
export async function dbPut(store: StoreName, key: string, val: unknown): Promise<void> {
  const db = await open();
  if (!db) { mem.set(store + '|' + key, val); return; }
  return new Promise((res) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = () => res();
      // 空間不足等錯誤：改存記憶體，本次仍可使用
      tx.onerror = tx.onabort = () => { mem.set(store + '|' + key, val); res(); };
    } catch { mem.set(store + '|' + key, val); res(); }
  });
}
export async function dbClear(): Promise<void> {
  mem.clear();
  const db = await open();
  if (!db) return;
  return new Promise((res) => {
    const tx = db.transaction(['px', 'kv'], 'readwrite');
    tx.objectStore('px').clear(); tx.objectStore('kv').clear();
    tx.oncomplete = tx.onerror = tx.onabort = () => res();
  });
}
