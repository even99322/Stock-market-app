// 因子：只用「訊號日收盤為止」已知的資料計算，數值越大代表模型越看好
import type { FactorId, Panel, QMarket } from './types';

export interface FactorDef {
  id: FactorId;
  name: string;
  /** 一句話說明 */
  short: string;
  formula: string;
  markets: QMarket[];
  /** 原始值的顯示文字 */
  show: (v: number) => string;
}

const pc = (v: number, d = 0) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(d)}%`;

export const FACTORS: FactorDef[] = [
  { id: 'mom', name: '12 個月動能', short: '過去一年漲得多的股票（跳過最近一個月）', formula: '21 日前收盤 ÷ 252 日前收盤 − 1', markets: ['TW', 'US'], show: (v) => pc(v) },
  { id: 'mom6', name: '6 個月動能', short: '過去半年漲得多的股票', formula: '今日收盤 ÷ 126 日前收盤 − 1', markets: ['TW', 'US'], show: (v) => pc(v) },
  { id: 'high', name: '接近一年新高', short: '股價離 52 週高點越近越好', formula: '今日收盤 ÷ 252 日最高收盤', markets: ['TW', 'US'], show: (v) => (v >= 0.9995 ? '就在一年新高' : `離一年高點 ${pc(v - 1, 1)}`) },
  { id: 'trend', name: '趨勢穩定度', short: '漲勢平穩的股票優於暴漲暴跌', formula: '126 日報酬 ÷（日波動 × √126）', markets: ['TW', 'US'], show: (v) => v.toFixed(2) },
  { id: 'lowvol', name: '低波動', short: '股價波動小的股票', formula: '−（60 日報酬標準差）', markets: ['TW', 'US'], show: (v) => `年化波動 ${(-v * Math.sqrt(252) * 100).toFixed(0)}%` },
  { id: 'week', name: '近一週強勢', short: '最近五個交易日漲較多的股票。台股在每月 10 日換股時，等於看市場對上月營收的反應', formula: '今日收盤 ÷ 5 日前收盤 − 1', markets: ['TW', 'US'], show: (v) => `近 5 日 ${pc(v, 1)}` },
  { id: 'volume', name: '量能放大', short: '近一個月成交金額比過去半年明顯增加', formula: '20 日均成交金額 ÷ 120 日均成交金額', markets: ['TW', 'US'], show: (v) => `平常的 ${v.toFixed(1)} 倍` },
  { id: 'revenue', name: '營收成長', short: '近三個月營收年增率高的公司', formula: '近 3 個月營收合計 ÷ 去年同期 − 1', markets: ['TW'], show: (v) => `年增 ${pc(v)}` },
  { id: 'revaccel', name: '營收加速', short: '營收年增率正在變快的公司', formula: '近 3 個月年增率 − 近 12 個月年增率', markets: ['TW'], show: (v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(0)} 個百分點` },
];
export const factorDef = (id: FactorId) => FACTORS.find((f) => f.id === id)!;

const YM = (d: string) => (+d.slice(0, 4)) * 12 + (+d.slice(5, 7)) - 1;

/**
 * 訊號日當晚已公布的最新營收月份（以 year*12+month 表示）。
 * 上市公司必須在每月 10 日前公布上個月營收，所以 10 日（含）以後才使用上個月的數字。
 */
export function knownRevenueMonth(date: string): number {
  return YM(date) - (+date.slice(8, 10) >= 10 ? 1 : 2);
}

/** 是否用到月營收：用不到就不必上網更新 */
export const usesRevenue = (w: Partial<Record<FactorId, number>>) => !!(w.revenue || w.revaccel);

/** 單一因子在訊號日 t 的原始值；資料不足回傳 NaN */
export function factorValue(p: Panel, id: FactorId, i: number, t: number): number {
  const c = p.close[i];
  const back = (k: number) => (t - k >= 0 ? c[t - k] : NaN);
  switch (id) {
    case 'mom': return back(21) / back(252) - 1;
    case 'mom6': return c[t] / back(126) - 1;
    case 'high': {
      let m = 0;
      for (let k = Math.max(0, t - 251); k <= t; k++) if (c[k] > m) m = c[k];
      return m > 0 ? c[t] / m : NaN;
    }
    case 'trend': {
      const v = dailyVol(c, t, 126);
      return v > 0 ? (c[t] / back(126) - 1) / (v * Math.sqrt(126)) : NaN;
    }
    case 'lowvol': return -dailyVol(c, t, 60);
    case 'week': return c[t] / back(5) - 1;
    case 'volume': return mean(p.value[i], t, 20) / mean(p.value[i], t, 120);
    case 'revenue': return revYoY(p, i, t, 3);
    case 'revaccel': return revYoY(p, i, t, 3) - revYoY(p, i, t, 12);
  }
}

/** 近 n 個月營收合計的年增率；去年同期不足或為 0 時回傳 NaN */
export function revYoY(p: Panel, i: number, t: number, n: number): number {
  const r = p.revenue;
  if (!r) return NaN;
  const m0 = YM(r.months[0] + '-01');
  let e = knownRevenueMonth(p.dates[t]) - m0;
  // 最新一個月還沒公布（或還沒抓到）：先用前一個月，而不是當成沒有資料
  if (!Number.isFinite(r.val[i][e])) e--;
  let a = 0, b = 0;
  for (let k = 0; k < n; k++) {
    const x = r.val[i][e - k], y = r.val[i][e - k - 12];
    // 金控等公司的單月營收可能是負的，仍是有效資料
    if (!Number.isFinite(x) || !Number.isFinite(y)) return NaN;
    a += x; b += y;
  }
  // 極端值（併購、基期極低）截在 ±300%，避免單一公司主導
  return b > 0 ? Math.min(3, Math.max(-1, a / b - 1)) : NaN;
}

/** 最近 n 日的日報酬標準差 */
export function dailyVol(c: Float64Array, t: number, n: number): number {
  let s = 0, s2 = 0, k = 0;
  for (let j = Math.max(1, t - n + 1); j <= t; j++) {
    const r = c[j] / c[j - 1] - 1;
    if (!Number.isFinite(r)) continue;
    s += r; s2 += r * r; k++;
  }
  return k >= n * 0.6 ? Math.sqrt(Math.max(0, (s2 - (s * s) / k) / (k - 1))) : NaN;
}

function mean(a: Float64Array, t: number, n: number): number {
  let s = 0, k = 0;
  for (let j = Math.max(0, t - n + 1); j <= t; j++) if (Number.isFinite(a[j])) { s += a[j]; k++; }
  return k ? s / k : NaN;
}

/**
 * 橫斷面排名：把一組數值換成 −1（最差）～ +1（最好），同分取平均名次，缺值為 0（中性）。
 * 用排名而不用原始值，可以避免極端值左右結果，也讓不同單位的因子能相加。
 */
export function rankScore(v: number[]): number[] {
  const idx = v.map((x, i) => i).filter((i) => Number.isFinite(v[i])).sort((a, b) => v[a] - v[b]);
  const out = new Array(v.length).fill(0);
  const n = idx.length;
  if (n < 2) return out;
  for (let a = 0; a < n;) {
    let b = a;
    while (b + 1 < n && v[idx[b + 1]] === v[idx[a]]) b++;
    const r = ((a + b) / 2 / (n - 1)) * 2 - 1;
    for (let k = a; k <= b; k++) out[idx[k]] = r;
    a = b + 1;
  }
  return out;
}
