// 走勢比較：不同市場的日 K 依日期對齊，計算區間漲跌、相關係數與 Beta
import type { Bar, ChartData } from './types';

export interface DayClose { date: string; close: number }

/** K 線時間 → 當地日期 YYYY-MM-DD */
export const dateKey = (t: number, gmtoffset: number) => new Date((t + gmtoffset) * 1000).toISOString().slice(0, 10);
export const closesOf = (bars: Bar[], gmtoffset: number): DayClose[] =>
  bars.filter((b) => b.close > 0).map((b) => ({ date: dateKey(b.time, gmtoffset), close: b.close }));

/**
 * 把 other 對齊到 base 的每個交易日：取 other 在該日（lag＝true 時為「該日之前」）最後一筆收盤價。
 * 台股收盤時美股還沒開盤，所以台股第 d 天要對應美股第 d−1 天（lag）。
 */
export function align(base: DayClose[], other: DayClose[], lag = false): (number | null)[] {
  const out: (number | null)[] = [];
  let j = -1;
  for (const b of base) {
    while (j + 1 < other.length && (lag ? other[j + 1].date < b.date : other[j + 1].date <= b.date)) j++;
    out.push(j >= 0 ? other[j].close : null);
  }
  return out;
}

/** 區間漲跌（以第一個有值的點為 0%） */
export function normalize(v: (number | null)[]): (number | null)[] {
  const first = v.find((x) => x != null && x > 0);
  return v.map((x) => (x == null || !first ? null : x / first - 1));
}

const rets = (v: (number | null)[]) => v.map((x, i) => (i && x != null && v[i - 1] != null && v[i - 1]! > 0 ? x / v[i - 1]! - 1 : null));

/** 日報酬的相關係數與 Beta（y 對 x 的敏感度：x 漲 1% 時 y 平均漲幾 %） */
export function corrBeta(y: (number | null)[], x: (number | null)[]): { corr: number; beta: number; n: number } | null {
  const ry = rets(y), rx = rets(x);
  const p: [number, number][] = [];
  for (let i = 0; i < ry.length; i++) if (ry[i] != null && rx[i] != null) p.push([ry[i]!, rx[i]!]);
  if (p.length < 15) return null;
  const my = p.reduce((s, q) => s + q[0], 0) / p.length, mx = p.reduce((s, q) => s + q[1], 0) / p.length;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [a, b] of p) { sxy += (a - my) * (b - mx); sxx += (b - mx) ** 2; syy += (a - my) ** 2; }
  if (!sxx || !syy) return null;
  return { corr: sxy / Math.sqrt(sxx * syy), beta: sxy / sxx, n: p.length };
}

/** 台股標的對照「美股時段」的標的時要錯開一天（匯率、台股本身不用） */
export function needsLag(base: ChartData, other: ChartData): boolean {
  return base.market === 'TW' && other.market !== 'TW' && other.kind !== 'fx';
}

export function corrText(c: number): string {
  const a = Math.abs(c);
  const s = a >= 0.7 ? '高度' : a >= 0.4 ? '中度' : a >= 0.2 ? '低度' : '幾乎沒有';
  return a < 0.2 ? '幾乎沒有連動' : `${s}${c > 0 ? '同向' : '反向'}連動`;
}
