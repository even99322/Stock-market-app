// 量化模型的型別定義

/** 模型支援的股票池 */
export type QMarket = 'TW' | 'US';

/** 一檔股票的原始日線（Yahoo）：day 為自 1970-01-01 起的天數（交易所當地日期） */
export interface RawSeries {
  symbol: string;
  name: string;
  day: Int32Array;
  o: Float32Array;
  c: Float32Array;
  /** 還原收盤價（含息、含分割） */
  a: Float32Array;
  v: Float32Array;
}

/** 對齊到同一組交易日的價格面板。索引順序：[股票][交易日] */
export interface Panel {
  market: QMarket;
  dates: string[];
  day: Int32Array;
  syms: string[];
  names: string[];
  /** 還原開盤價；當天沒有成交為 NaN */
  open: Float64Array[];
  /** 還原收盤價；停牌沿用前一日，上市前與下市後為 NaN */
  close: Float64Array[];
  /** 當天是否有成交 */
  has: Uint8Array[];
  /** 成交金額（當地貨幣） */
  value: Float64Array[];
  /** 未還原收盤價（顯示用） */
  raw: Float64Array[];
  /** 首尾有成交的索引；沒有資料為 -1 */
  first: Int32Array;
  last: Int32Array;
  /** 可投資的大盤對照（0050／SPY，含息） */
  bench: { symbol: string; name: string; open: Float64Array; close: Float64Array };
  /** 是否可列入股票池（例如當時是否為 S&P 500 成分股）；未提供代表都可以 */
  eligible?: (i: number, t: number) => boolean;
  /** 月營收（台股）：months 為 YYYY-MM，val[股票][月] */
  revenue?: { months: string[]; val: Float64Array[] };
}

export type FactorId = 'mom' | 'mom6' | 'high' | 'trend' | 'lowvol' | 'week' | 'volume' | 'revenue' | 'revaccel';

export type Freq = 'M' | '2W' | 'W';

export interface QuantConfig {
  market: QMarket;
  /** 股票池：過去半年平均成交金額前 N 名 */
  topN: number;
  /** 持有檔數 */
  hold: number;
  freq: Freq;
  /** 月頻率的訊號日：每月第一個 ≥ anchor 日的交易日 */
  anchor: number;
  /** 因子權重（固定權重模式） */
  weights: Partial<Record<FactorId, number>>;
  /** fixed：使用上面的權重；learn：用過去資料滾動學習權重 */
  weighting: 'fixed' | 'learn';
  /** 滾動學習的訓練期（換股次數） */
  learnWindow: number;
  /** 續抱緩衝：原持股名次在 hold × (1 + buffer) 以內就續抱 */
  buffer: number;
  sizing: 'equal' | 'invvol';
  /** 續抱部位偏離目標超過這個比例才調整；99 = 不調整 */
  band: number;
  /** 大盤濾網：大盤低於 N 日均線時降低持股；0 = 不使用 */
  filterMa: number;
  /** 濾網觸發時的持股比例 */
  filterExposure: number;
  /** 個股停損（收盤跌破成本的比例），0 = 不使用 */
  stop: number;
  capital: number;
  costs: Costs;
}

export interface Costs {
  /** 手續費率（單邊） */
  fee: number;
  /** 每筆最低手續費 */
  minFee: number;
  /** 賣出交易稅率 */
  tax: number;
  /** 滑價（單邊） */
  slip: number;
  /** 每日漲跌幅限制（台股 0.1）：開盤漲停買不到、跌停賣不掉；0 = 沒有限制 */
  limit: number;
}

export interface Pick { i: number; rank: number; score: number; w: number }
export interface Rebalance {
  /** 訊號日索引（用到當天收盤為止的資料） */
  t: number;
  /** 執行日索引（隔一個交易日開盤）；尚未發生為 -1 */
  exec: number;
  /** 股票池（依成交金額排序） */
  members: number[];
  /** 與 members 對應的總分；隨機或等權重對照沒有分數 */
  scores?: number[];
  picks: Pick[];
  exposure: number;
  /** 本次使用的因子權重 */
  weights: Partial<Record<FactorId, number>>;
}

export interface QTrade {
  i: number;
  /** 進出場日索引；仍持有時 exit = -1 */
  entry: number;
  exit: number;
  entryPx: number;
  exitPx: number;
  /** 扣除成本後的報酬 */
  ret: number;
  /** 損益金額 */
  pnl: number;
  reason: 'rank' | 'pool' | 'stop' | 'filter' | 'delist' | 'open';
}

export interface Holding { i: number; units: number; value: number; w: number; entry: number; cost: number }

export interface BtResult {
  cfg: QuantConfig;
  /** 回測起迄（面板索引） */
  start: number;
  end: number;
  /** 每日資產（含起始日），長度 end − start + 1 */
  equity: Float64Array;
  /** 每日持股比例 */
  invested: Float64Array;
  rebs: Rebalance[];
  trades: QTrade[];
  holdings: Holding[];
  cash: number;
  /** 累計成本（手續費＋稅＋滑價） */
  costPaid: number;
  /** 累計買進金額（計算換手率） */
  bought: number;
}
