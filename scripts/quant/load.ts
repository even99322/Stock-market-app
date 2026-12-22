import { readFileSync } from 'node:fs';
import { buildPanel } from '../../src/lib/quant/panel';
import type { Panel, QMarket, RawSeries } from '../../src/lib/quant/types';
/** 資料夾：預設 ./quant-work，可用環境變數 QUANT_WORK 指定 */
export const WORK = process.env.QUANT_WORK || 'quant-work';
const D = WORK + '/data/';
export const DUP: Record<string, string> = { GOOG: 'GOOGL', FOX: 'FOXA', DISCK: 'DISCA', UA: 'UAA', NWS: 'NWSA', 'BRK.A': 'BRK-B' };
export function loadRaw(mk: 'tw' | 'us') {
  const h = JSON.parse(readFileSync(D + mk + '.json', 'utf8')), buf = readFileSync(D + mk + '.bin');
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), n = h.n, S = h.syms.length;
  const day = new Int32Array(ab, 0, n);
  const F = (k: number) => new Float32Array(ab, 4 * n + k * 4 * n * S, n * S);
  const [o, c, a, v] = [0, 1, 2, 3].map(F);
  const out: Record<string, RawSeries> = {};
  h.syms.forEach((s: string, i: number) => {
    const keep: number[] = [];
    for (let t = 0; t < n; t++) if (c[i * n + t] > 0) keep.push(t);
    const g = (x: Float32Array) => Float32Array.from(keep, (t) => x[i * n + t]);
    out[s] = { symbol: s, name: h.names[i], day: Int32Array.from(keep, (t) => day[t]), o: g(o), c: g(c), a: g(a), v: g(v) };
  });
  // 同一家公司的不同股份只留一種，避免重複持有
  const uni: Record<string, string[]> = {};
  for (const m in h.uni) uni[m] = mk === 'us' ? [...new Set((h.uni[m] as string[]).map((x) => DUP[x] ?? x))] : h.uni[m];
  if (mk === 'us') for (const k in DUP) if (out[DUP[k]]) delete out[k];
  return { series: out, uni, names: h.names };
}
export function loadPanel(mk: 'tw' | 'us', topUnion = 80): Panel & { fixes: number } {
  const { series, uni } = loadRaw(mk);
  const keep = new Set(Object.values(uni).flatMap((x) => x.slice(0, topUnion)));
  const list = Object.values(series).filter((s) => keep.has(mk === 'tw' ? s.symbol.slice(0, 4) : s.symbol) && !s.symbol.startsWith('00') && !s.symbol.startsWith('^'));
  const b = series[mk === 'tw' ? '0050.TW' : 'SPY'];
  // 美股：只有「當時是 S&P 500 成分股」（出現在當月前 120 名清單）才能入池；清單在月底產生，用上一個月底的清單
  const months = Object.keys(uni).sort();
  const at = new Map(months.map((m, k) => [m, k]));
  const inM = new Map<string, Uint8Array>();
  for (const s of list) inM.set(s.symbol, Uint8Array.from(months, (m) => (uni[m].includes(s.symbol) ? 1 : 0)));
  // 排名偶爾掉出 120 名：前後 6 個月內都還在就視為仍是成分股
  for (const v of inM.values()) for (let k = 0, last = -99; k < v.length; k++) if (v[k]) { if (k - last > 1 && k - last <= 7) for (let q = last + 1; q < k; q++) v[q] = 1; last = k; }
  const syms = list.map((s) => s.symbol);
  const p: Panel & { fixes: number } = buildPanel(mk === 'tw' ? 'TW' : 'US', list, b, mk === 'us' ? { eligible: (i, t) => { const k = at.get(p.dates[t].slice(0, 7)); return k != null && k > 0 ? inM.get(syms[i])![k - 1] === 1 : false; } } : {});
  return p;
}
