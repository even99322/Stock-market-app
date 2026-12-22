// 股票池候選名單與歷史月營收（解析 universe.data.ts 的精簡格式）
import * as D from './universe.data';
import type { QMarket } from './types';

export interface Candidate {
  symbol: string;
  name: string;
  /** 從 year 年起，半年平均成交金額曾經到過的最佳名次（以 5 名為一級，取該級最後一名） */
  best: (year: number) => number;
  /** 屬於指數成分股的期間（YYYY-MM，含頭尾）；台股沒有這個限制 */
  spans?: [string, string][];
}

const parse = (text: string): Candidate[] => text.split('\n').filter(Boolean).map((l) => {
  const [symbol, name, r, sp] = l.split('|');
  return {
    symbol, name,
    best: (y: number) => {
      let b = 999;
      for (let k = Math.max(0, y - D.Y0); k < r.length; k++) if (r[k] !== '-') b = Math.min(b, (r.charCodeAt(k) - 64) * 5);
      return b;
    },
    spans: sp ? sp.split(',').map((x) => { const [a, z] = x.split('~'); return [a, z || '9999-12'] as [string, string]; }) : undefined,
  };
});
export const UNIVERSE: Record<QMarket, Candidate[]> = { TW: parse(D.TW), US: parse(D.US) };

const ymAt = (first: string, k: number) => { const x = +first.slice(0, 4) * 12 + +first.slice(5, 7) - 1 + k; return `${Math.floor(x / 12)}-${String((x % 12) + 1).padStart(2, '0')}`; };
/** 台股月營收，單位百萬元 */
export const REVENUE: { months: string[]; val: Record<string, (number | null)[]> } = {
  months: Array.from({ length: Math.max(1, D.REV.n) }, (_, k) => ymAt(D.REV.first, k)),
  val: Object.fromEntries(D.REV.rows.split('\n').filter(Boolean).map((l) => {
    const [c, v] = l.split(':');
    return [c, v.split(',').map((x) => (x === '' ? null : +x))];
  })),
};
