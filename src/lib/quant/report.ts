// 把回測結果整理成畫面要用的數字：分段績效、年度報酬、最新排行、可信度檢驗
import { activeFactors, buyHold, decide, factorMatrix, runBacktest, runEqualWeight, signalDays, simulate } from './engine';
import { avg, bootstrapCI, excess, perf, randomTest, testFactors, turnoverStats, yearly, type FactorTest, type Perf } from './metrics';
import type { BtResult, FactorId, Panel, QMarket, QuantConfig, Rebalance } from './types';

/** 挑選內建因子時只看過這一天之前的資料，之後是「樣本外」 */
export const OOS_FROM = '2022-01-01';

export type Excess = ReturnType<typeof excess>;
export interface Seg { id: 'all' | 'in' | 'out'; label: string; from: string; to: string; model: Perf; ew: Perf; bench: Perf; vsEw: Excess; vsBench: Excess; ci: [number, number] }
export interface Report {
  market: QMarket;
  cfg: QuantConfig;
  start: number;
  end: number;
  dates: string[];
  bt: BtResult;
  ew: BtResult;
  bench: Float64Array;
  segs: Seg[];
  /** 樣本外起點在 dates 的索引；−1 = 整段都在同一側 */
  split: number;
  years: { y: string; model: number; ew: number; bench: number }[];
  turn: { turnover: number; costPct: number };
  trades: { n: number; win: number; avgWin: number; avgLoss: number; days: number };
}

/** 回測起點：第一個訊號日的隔天，第一天就把資金投入，三條曲線從同一天開始 */
export function btStart(p: Panel, cfg: QuantConfig, from: string): number {
  const s0 = Math.max(0, p.dates.findIndex((d) => d >= from));
  const sig = signalDays(p, cfg, s0, p.dates.length - 1);
  return Math.min(p.dates.length - 1, (sig[0] ?? s0) + 1);
}

function seg(id: Seg['id'], label: string, dates: string[], a: Float64Array, b: Float64Array, c: Float64Array, i0: number, i1: number): Seg {
  const d = dates.slice(i0, i1 + 1), x = a.slice(i0, i1 + 1), y = b.slice(i0, i1 + 1), z = c.slice(i0, i1 + 1);
  const vsEw = excess(d, x, y);
  // 樣本外從前一天的收盤起算報酬，顯示時用第一個有報酬的日子
  return { id, label, from: d[id === 'out' && i0 > 0 ? 1 : 0], to: d[d.length - 1], model: perf(x), ew: perf(y), bench: perf(z), vsEw, vsBench: excess(d, x, z), ci: bootstrapCI(vsEw.series) };
}

export function buildReport(p: Panel, cfg: QuantConfig, from: string): Report {
  const start = btStart(p, cfg, from), end = p.dates.length - 1;
  const bt = runBacktest(p, cfg, start, end);
  const ew = runEqualWeight(p, { ...cfg, freq: 'M' }, start, end, ewDays(p, cfg, start, end));
  const bench = buyHold(p, cfg, start, end);
  const dates = p.dates.slice(start, end + 1);
  const n = dates.length - 1;
  const k = dates.findIndex((d) => d >= OOS_FROM);
  const split = k > 60 && n - k > 20 ? k : -1;
  const segs = [seg('all', '全部期間', dates, bt.equity, ew.equity, bench, 0, n)];
  if (split > 0) segs.push(seg('in', '研究期', dates, bt.equity, ew.equity, bench, 0, split - 1), seg('out', '樣本外', dates, bt.equity, ew.equity, bench, split - 1, n));
  else if (k === 0) segs.push({ ...segs[0], id: 'out', label: '樣本外' });
  const ym = yearly(dates, bt.equity), ye = yearly(dates, ew.equity), yb = yearly(dates, bench);
  const closed = bt.trades.filter((t) => t.exit >= 0), W = closed.filter((t) => t.ret > 0), L = closed.filter((t) => t.ret <= 0);
  return {
    market: p.market, cfg, start, end, dates, bt, ew, bench, segs, split,
    years: ym.map((y, i) => ({ y: y.y, model: y.r, ew: ye[i].r, bench: yb[i].r })),
    turn: turnoverStats(bt),
    trades: { n: closed.length, win: closed.length ? W.length / closed.length : 0, avgWin: avg(W.map((t) => t.ret)), avgLoss: avg(L.map((t) => t.ret)), days: avg(closed.map((t) => t.exit - t.entry)) },
  };
}
/** 對照組固定每月調整一次；第一天和模型同一天進場 */
const ewDays = (p: Panel, cfg: QuantConfig, start: number, end: number) => [start - 1, ...signalDays(p, { freq: 'M', anchor: cfg.anchor }, start, end)];

// ---------------- 最新排行 ----------------
export interface RankRow {
  i: number; rank: number; score: number;
  /** 各因子的排名分數（−1～+1），順序同 ids */
  parts: number[];
  held: boolean; pick: boolean; w: number;
}
export interface RankView { t: number; ids: FactorId[]; weights: Rebalance['weights']; rows: RankRow[]; exposure: number }

/** 用最新收盤重新打分數：如果今天就要換股，會選哪些 */
export function latestRank(p: Panel, cfg: QuantConfig, held: number[]): RankView {
  const t = p.dates.length - 1;
  const [r] = decide(p, cfg, { start: t, end: t, days: [t], prev: held });
  const ids = activeFactors(cfg), X = factorMatrix(p, ids, r.members, t);
  const h = new Set(held), pk = new Map(r.picks.map((x) => [x.i, x.w]));
  const order = r.members.map((_, m) => m).sort((a, b) => r.scores![b] - r.scores![a] || a - b);
  return {
    t, ids, weights: r.weights, exposure: r.exposure,
    rows: order.map((m, k) => ({ i: r.members[m], rank: k + 1, score: r.scores![m], parts: X.map((f) => f[m]), held: h.has(r.members[m]), pick: pk.has(r.members[m]), w: pk.get(r.members[m]) ?? 0 })),
  };
}

// ---------------- 可信度檢驗 ----------------
export type Grade = 'good' | 'warn' | 'bad';
export interface Sensitivity { holds: number[]; pools: number[]; cagr: number[][]; ew: number[] }
export interface Checks {
  /** 檢驗用的期間：有樣本外就只用樣本外，因為挑規則時看過的年份一定偏好看 */
  from: string;
  to: string;
  outOnly: boolean;
  factor: { perYear: number; tests: FactorTest[] };
  random: NonNullable<ReturnType<typeof randomTest>> | null;
  cost2: { model: number; ew: number };
  anchors: { label: string; cagr: number; ew: number }[];
  sens: Sensitivity;
}

/** 分段執行，每一步之間把主執行緒讓出來，畫面不會卡住 */
export async function buildChecks(p: Panel, r: Report, yieldTo: () => Promise<void>, poolSizes: number[]): Promise<Checks> {
  const { cfg, end } = r, outOnly = r.split > 0;
  const start = outOnly ? btStart(p, cfg, OOS_FROM) : r.start;
  const cagrOf = (c: QuantConfig) => perf(runBacktest(p, c, start, end).equity).cagr;
  const ewOf = (c: QuantConfig) => perf(runEqualWeight(p, { ...c, freq: 'M' }, start, end, ewDays(p, cfg, start, end)).equity).cagr;
  await yieldTo();
  const rebs = runBacktest(p, cfg, start, end).rebs;
  const factor = testFactors(p, cfg, rebs);
  await yieldTo();
  const random = randomTest(p, cfg, rebs, 500);
  await yieldTo();
  const dbl: QuantConfig = { ...cfg, costs: { ...cfg.costs, fee: cfg.costs.fee * 2, tax: cfg.costs.tax * 2, slip: cfg.costs.slip * 2 } };
  const cost2 = { model: cagrOf(dbl), ew: ewOf(dbl) };
  await yieldTo();
  // 換股日運氣：同一套規則，只把整個換股時間表往後移幾個交易日
  const anchors: Checks['anchors'] = [];
  const base = signalDays(p, cfg, start - 1, end);
  const shifts = cfg.freq === 'M' ? [0, 2, 4, 6, 8, 10, 13, 16] : cfg.freq === '2W' ? [0, 1, 2, 3, 4, 5, 7, 9] : [0, 1, 2, 3, 4];
  for (const k of shifts) {
    const days = base.map((t) => t + k).filter((t) => t <= end);
    const s = Math.min(end, days[0] + 1);
    const bt = simulate(p, cfg, decide(p, cfg, { start: s - 1, end, days }), s, end), ew = runEqualWeight(p, { ...cfg, freq: 'M' }, s, end, days);
    anchors.push({ label: k ? `晚 ${k} 天` : '原本', cagr: perf(bt.equity).cagr, ew: perf(ew.equity).cagr });
    await yieldTo();
  }
  const holds = [5, 8, 10, 15, 20], pools = poolSizes;
  const cagr: number[][] = [], ew: number[] = [];
  for (const topN of pools) {
    const row: number[] = [];
    for (const hold of holds) { row.push(cagrOf({ ...cfg, topN, hold })); await yieldTo(); }
    cagr.push(row);
    ew.push(ewOf({ ...cfg, topN }));
    await yieldTo();
  }
  return { from: p.dates[start], to: p.dates[end], outOnly, factor, random, cost2, anchors, sens: { holds, pools, cagr, ew } };
}
