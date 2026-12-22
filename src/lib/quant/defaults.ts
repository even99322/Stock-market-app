// 內建模型的預設參數。條件與規則只用 2010–2021 年的資料決定（研究期），規則定案後才用 2022 年以後的資料驗證一次。
import type { QMarket, QuantConfig } from './types';

export const DEFAULTS: Record<QMarket, QuantConfig> = {
  TW: {
    market: 'TW', topN: 50, hold: 10, freq: 'M', anchor: 10,
    weights: { high: 1, week: 1 },
    weighting: 'fixed', learnWindow: 36, buffer: 0.5, sizing: 'equal', band: 0.3,
    filterMa: 0, filterExposure: 0.5, stop: 0, capital: 1_000_000,
    costs: { fee: 0.001425 * 0.6, minFee: 20, tax: 0.003, slip: 0.001, limit: 0.1 },
  },
  US: {
    market: 'US', topN: 50, hold: 10, freq: 'M', anchor: 1,
    weights: { mom6: 1 },
    weighting: 'fixed', learnWindow: 36, buffer: 0.5, sizing: 'equal', band: 0.3,
    filterMa: 0, filterExposure: 0.5, stop: 0, capital: 30_000,
    costs: { fee: 0, minFee: 0, tax: 0, slip: 0.0005, limit: 0 },
  },
};
/** 股票池大小選項 */
export const POOLS: Record<QMarket, number[]> = { TW: [20, 30, 40, 50], US: [20, 30, 40, 50] };
/** 回測起始日選項 */
export const FROMS: Record<QMarket, string[]> = { TW: ['2013-01-01', '2017-01-01', '2020-01-01'], US: ['2013-01-01', '2017-01-01', '2020-01-01'] };
export const defaultFrom = (_m: QMarket) => '2017-01-01';

/** 內建規則是怎麼選出來的（可信度檢驗頁顯示） */
export const ORIGIN: Record<QMarket, string[]> = {
  TW: [
    '只看 2010～2021 年的資料，比較 14 種條件：動能、接近新高、低波動、近一週漲幅、量能、營收年增、營收加速、本益比、淨值比、殖利率、外資與投信買超等，另外試過 29 種投組組合。',
    '事先訂好門檻：預測力 t 值 1.5 以上、前半段和後半段方向一致、最高分那組在兩段都贏過平均。通過的有四個：接近一年新高、近一週強勢、投信買超、低本益比。',
    '投信和本益比加進投組後，研究期績效沒有變好，又要多抓很多資料，所以沒有採用。',
    '營收年增率沒有預測力（t 值 0.2）。可能的原因是成交最熱的股票，好營收多半早就反映在股價裡；營收公布那一週（每月 10 日前）的股價反應反而比較有用。',
    '停損、大盤跌破均線就減碼、自動學習權重都試過，沒有比較好，所以內建不用。',
  ],
  US: [
    '只看 2010～2021 年的資料，比較 7 種股價條件，沒有任何一個通過事先訂好的門檻；6 個月動能的 t 值只有 0.9。',
    '這裡放 6 個月動能，是因為它是學術研究最常用的選股條件，適合拿來練習，不代表已經證明有效。',
    '2022 年以後（截至 2026 年 12 月）成績很好，但有很大一部分來自 2026 年的記憶體與 AI 股，例如美光、超微，不能當成可靠的證據。',
  ],
};
/** 挑選規則時就沒有通過門檻的內建模型 */
export const UNPROVEN: Partial<Record<QMarket, string>> = {
  US: '挑規則時（2010～2021 年）沒有任何條件通過門檻，這裡放的是最常見的 6 個月動能，當作練習用。',
};
