// 把各股票的原始日線整理成對齊的價格面板，並修正明顯的資料錯誤
import type { Panel, QMarket, RawSeries } from './types';

export const dayToStr = (d: number) => new Date(d * 86400_000).toISOString().slice(0, 10);
export const strToDay = (s: string) => Math.round(Date.parse(s + 'T00:00:00Z') / 86400_000);

export interface Clean { day: Int32Array; o: Float64Array; c: Float64Array; raw: Float64Array; val: Float64Array; fixes: number }

/**
 * 清理一檔股票：
 * - 去掉重複日期、價格不正常的列；台股停牌日 Yahoo 會補一根量 0、價格不變的 K 線，視為沒有成交
 * - 單日暴衝又立刻回到原價：視為錯誤報價，刪除該日
 * - 台股單日漲跌幅上限 10%：開盤和收盤都比前收差超過 10.5%，表示減資、分割等事件沒有被還原，
 *   把隔夜跳空視為還原誤差，將更早的價格依比例調整（上市前 5 日沒有漲跌幅限制，不處理）
 */
export function cleanSeries(s: RawSeries, market: QMarket): Clean {
  const lim = market === 'TW' ? 0.105 : 1.5;
  const day: number[] = [], o: number[] = [], c: number[] = [], raw: number[] = [], val: number[] = [];
  let fixes = 0, prevRaw = 0;
  for (let j = 0; j < s.day.length; j++) {
    const cl = s.c[j], ad = s.a[j] > 0 ? s.a[j] : cl, op = s.o[j] > 0 ? s.o[j] : cl;
    if (!(cl > 0)) continue;
    const idle = market === 'TW' && !(s.v[j] > 0) && Math.abs(cl / prevRaw - 1) < 1e-4;
    prevRaw = cl;
    if (idle) continue;
    const k = day.length;
    if (k && s.day[j] <= day[k - 1]) { if (s.day[j] < day[k - 1]) continue; day.pop(); o.pop(); c.pop(); raw.pop(); val.pop(); }
    day.push(s.day[j]); o.push((op * ad) / cl); c.push(ad); raw.push(cl); val.push(cl * (s.v[j] > 0 ? s.v[j] : 0));
  }
  const jump = (a: number, b: number) => Math.abs(b / a - 1) > lim || (market === 'US' && b / a < 1 / (1 + lim));
  for (let j = 1; j + 1 < c.length; j++) {
    if (jump(c[j - 1], c[j]) && jump(c[j], c[j + 1]) && !jump(c[j - 1], c[j + 1])) {
      for (const a of [day, o, c, raw, val]) a.splice(j, 1);
      fixes++; j--;
    }
  }
  if (market === 'TW') {
    let f = 1;
    const k = new Float64Array(c.length).fill(1);
    for (let j = c.length - 1; j >= 1; j--) {
      k[j] = f;
      if (j >= 5 && jump(c[j - 1], o[j]) && jump(c[j - 1], c[j])) { f *= o[j] / c[j - 1]; fixes++; }
    }
    if (c.length) k[0] = f;
    for (let j = 0; j < c.length; j++) { o[j] *= k[j]; c[j] *= k[j]; }
  }
  return { day: Int32Array.from(day), o: Float64Array.from(o), c: Float64Array.from(c), raw: Float64Array.from(raw), val: Float64Array.from(val), fixes };
}

/** 對齊成面板。交易日＝當天至少 30% 的在市股票有成交（避免個別股票的錯誤日期） */
export function buildPanel(market: QMarket, series: RawSeries[], bench: RawSeries, opt: { eligible?: Panel['eligible']; upto?: number; /** 資料還沒更新到最新一天的代號：沿用最後價格到最後一天 */ pending?: Set<string> } = {}): Panel & { fixes: number } {
  const cl = series.map((s) => cleanSeries(s, market));
  const b = cleanSeries(bench, market);
  const cnt = new Map<number, number>();
  for (const x of [...cl, b]) for (const d of x.day) cnt.set(d, (cnt.get(d) ?? 0) + 1);
  const spans = cl.filter((x) => x.day.length).map((x) => [x.day[0], x.day[x.day.length - 1]]);
  const day = Int32Array.from([...cnt.keys()].sort((a, z) => a - z).filter((d) => {
    if (opt.upto != null && d > opt.upto) return false;
    let alive = 0;
    for (const [f, l] of spans) if (f <= d && d <= l) alive++;
    return cnt.get(d)! >= Math.max(1, alive * 0.3);
  }));
  const n = day.length;
  const at = new Map<number, number>();
  day.forEach((d, i) => at.set(d, i));
  const p: Panel & { fixes: number } = {
    market, day, dates: [...day].map(dayToStr), syms: series.map((s) => s.symbol), names: series.map((s) => s.name),
    open: [], close: [], has: [], value: [], raw: [], first: new Int32Array(series.length).fill(-1), last: new Int32Array(series.length).fill(-1),
    bench: { symbol: bench.symbol, name: bench.name, open: new Float64Array(n), close: new Float64Array(n) },
    eligible: opt.eligible, fixes: cl.reduce((a, x) => a + x.fixes, 0),
  };
  const put = (x: Clean) => {
    const open = new Float64Array(n).fill(NaN), close = new Float64Array(n).fill(NaN), raw = new Float64Array(n).fill(NaN), value = new Float64Array(n), has = new Uint8Array(n);
    let first = -1, last = -1;
    for (let j = 0; j < x.day.length; j++) {
      const i = at.get(x.day[j]);
      if (i == null) continue;
      if (first < 0) first = i;
      last = i;
      open[i] = x.o[j]; close[i] = x.c[j]; raw[i] = x.raw[j]; value[i] = x.val[j]; has[i] = 1;
    }
    // 停牌沿用前一個收盤價
    if (first >= 0) for (let i = first + 1; i <= last; i++) if (!has[i]) { close[i] = close[i - 1]; raw[i] = raw[i - 1]; }
    return { open, close, raw, value, has, first, last };
  };
  cl.forEach((x, i) => {
    const r = put(x);
    p.open.push(r.open); p.close.push(r.close); p.raw.push(r.raw); p.value.push(r.value); p.has.push(r.has);
    p.first[i] = r.first; p.last[i] = r.last;
    // 最近 20 天內還有成交、只是缺最後幾天（停牌或來源還沒更新），也先沿用最後價格
    if (r.last >= 0 && r.last < n - 1 && (day[n - 1] - day[r.last] <= 20 || opt.pending?.has(series[i].symbol))) {
      for (let t = r.last + 1; t < n; t++) { r.close[t] = r.close[t - 1]; r.raw[t] = r.raw[t - 1]; }
      p.last[i] = n - 1;
    }
  });
  const bb = put(b);
  for (let i = 0; i < n; i++) { p.bench.close[i] = bb.close[i]; p.bench.open[i] = bb.open[i] > 0 ? bb.open[i] : bb.close[i]; }
  // 大盤 ETF 前後缺值補齊
  for (let i = 1; i < n; i++) if (!(p.bench.close[i] > 0)) { p.bench.close[i] = p.bench.close[i - 1]; p.bench.open[i] = p.bench.close[i]; }
  return p;
}
