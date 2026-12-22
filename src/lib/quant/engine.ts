// 量化模型引擎：決策（decide）只看訊號日收盤為止的資料，成交（simulate）在隔一個交易日開盤。
// 兩者分開，回測、隨機對照、模擬上線都共用同一套成交與成本規則。
import { dailyVol, FACTORS, factorValue, rankScore } from './factors';
import type { BtResult, FactorId, Holding, Panel, Pick, QTrade, QuantConfig, Rebalance } from './types';

/** 列入股票池前至少要有的交易日數（12 個月動能需要 252 日） */
export const MIN_HISTORY = 252;
/** 股票池用過去半年（126 個交易日）的平均成交金額排名：太短會被短期熱門股洗進洗出，太長會跟不上變化 */
export const LIQ_DAYS = 126;

/** 股票池：過去半年平均成交金額前 topN 名（依金額由大到小） */
export function universeAt(p: Panel, t: number, topN: number): number[] {
  const list: [number, number][] = [];
  for (let i = 0; i < p.syms.length; i++) {
    if (p.first[i] < 0 || t - p.first[i] < MIN_HISTORY) continue;
    if (p.eligible && !p.eligible(i, t)) continue;
    let live = false;
    for (let k = 0; k < 5 && t - k >= 0; k++) if (p.has[i][t - k]) { live = true; break; }
    if (!live) continue;
    let s = 0;
    const v = p.value[i];
    for (let k = Math.max(0, t - LIQ_DAYS + 1); k <= t; k++) if (v[k] > 0) s += v[k];
    if (s > 0) list.push([i, s / LIQ_DAYS]);
  }
  return list.sort((a, b) => b[1] - a[1]).slice(0, topN).map((x) => x[0]);
}

const isoWeek = (day: number) => Math.floor((day + 3) / 7); // 1970-01-01 是星期四；以星期一為一週開始
const dow = (day: number) => (((day + 3) % 7) + 7) % 7; // 0 = 星期一

/** 訊號日清單（面板索引） */
export function signalDays(p: Panel, cfg: Pick2<QuantConfig, 'freq' | 'anchor'>, start: number, end: number): number[] {
  const out: number[] = [];
  const n = p.dates.length;
  for (let t = Math.max(0, start); t <= Math.min(end, n - 1); t++) {
    if (cfg.freq === 'M') {
      const ym = p.dates[t].slice(0, 7), d = +p.dates[t].slice(8, 10);
      const prevSame = t > 0 && p.dates[t - 1].slice(0, 7) === ym;
      if (d >= cfg.anchor && !(prevSame && +p.dates[t - 1].slice(8, 10) >= cfg.anchor)) out.push(t);
      // 當月沒有 ≥ anchor 的交易日：用當月最後一個交易日
      else if (d < cfg.anchor && t + 1 < n && p.dates[t + 1].slice(0, 7) !== ym) out.push(t);
    } else {
      const w = isoWeek(p.day[t]);
      const last = t + 1 < n ? isoWeek(p.day[t + 1]) !== w : dow(p.day[t]) >= 4;
      if (last && (cfg.freq === 'W' || w % 2 === 0)) out.push(t);
    }
  }
  return out;
}
type Pick2<T, K extends keyof T> = { [P in K]: T[P] };

/** 股票池內各因子的排名分數：X[因子][成員] */
export function factorMatrix(p: Panel, ids: FactorId[], members: number[], t: number): number[][] {
  return ids.map((id) => rankScore(members.map((i) => factorValue(p, id, i, t))));
}

export const activeFactors = (cfg: QuantConfig): FactorId[] =>
  FACTORS.filter((f) => f.markets.includes(cfg.market) && Math.abs(cfg.weights[f.id] ?? 0) > 1e-9).map((f) => f.id);

/** 嶺迴歸：β = (XᵀX + λI)⁻¹Xᵀy。rows 為 [特徵…]，λ 以樣本數縮放 */
export function ridge(rows: number[][], y: number[], lambda: number): number[] {
  const k = rows[0]?.length ?? 0;
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (let r = 0; r < rows.length; r++) {
    const x = rows[r];
    for (let a = 0; a < k; a++) {
      for (let b = a; b < k; b++) A[a][b] += x[a] * x[b];
      A[a][k] += x[a] * y[r];
    }
  }
  for (let a = 0; a < k; a++) {
    for (let b = 0; b < a; b++) A[a][b] = A[b][a];
    A[a][a] += lambda * rows.length;
  }
  // 高斯消去（部分選主元）
  for (let c = 0; c < k; c++) {
    let m = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[m][c])) m = r;
    [A[c], A[m]] = [A[m], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) continue;
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (f) for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((row, a) => (Math.abs(row[a]) < 1e-12 ? 0 : row[k] / row[a]));
}

/** 執行價（開盤）；當天沒有成交則用前一日（沿用）收盤 */
export const pxAt = (p: Panel, i: number, t: number) => {
  const o = p.open[i][t];
  return o > 0 ? o : p.close[i][t];
};
/** 停止交易後沿用最後一個收盤價 */
export const lastPx = (p: Panel, i: number, t: number) => {
  const c = p.close[i][t];
  if (c > 0) return c;
  const l = p.last[i];
  return l >= 0 && l <= t ? p.close[i][l] : NaN;
};

export interface DecideOpts {
  start: number;
  end: number;
  /** 已經決定好的前一次持股（模擬上線接續用） */
  prev?: number[];
  /** 指定訊號日，取代預設的換股時間表 */
  days?: number[];
  /** 取代預設選股：回傳要持有的成員（隨機對照、等權重股票池用） */
  picker?: (members: number[], prev: number[], k: number, t: number) => number[];
}

const LEARN_MIN = 12;
const RIDGE = 0.1;

/** 逐次換股的決策：每次都只用到當天收盤為止的資料 */
export function decide(p: Panel, cfg: QuantConfig, o: DecideOpts): Rebalance[] {
  const ids = activeFactors(cfg);
  const sig = o.days ?? signalDays(p, cfg, o.start, o.end);
  const out: Rebalance[] = [];
  let prev = o.prev ?? [];
  const learn = cfg.weighting === 'learn' && !o.picker;
  // 滾動學習的訓練樣本要從回測起點之前開始累積
  const pre = learn ? signalDays(p, cfg, MIN_HISTORY, o.start - 1).slice(-cfg.learnWindow - 1) : [];
  const hist: { t: number; members: number[]; X: number[][] }[] = pre.map((t) => {
    const members = universeAt(p, t, cfg.topN);
    return { t, members, X: factorMatrix(p, ids, members, t) };
  });
  const samples: { rows: number[][]; y: number[] }[] = [];
  const addSample = (a: (typeof hist)[number], b: number) => {
    // 標籤：訊號日隔天開盤 → 下一個訊號日收盤（在 b 日收盤時已知）
    const y = rankScore(a.members.map((i) => (a.t + 1 <= b ? lastPx(p, i, b) / pxAt(p, i, a.t + 1) - 1 : NaN)));
    samples.push({ rows: a.members.map((_, m) => a.X.map((f) => f[m])), y });
  };
  for (let k = 1; k < hist.length; k++) addSample(hist[k - 1], hist[k].t);

  for (const t of sig) {
    const members = universeAt(p, t, cfg.topN);
    let weights: Partial<Record<FactorId, number>> = {};
    let score: number[] = [];
    if (!o.picker) {
      const X = factorMatrix(p, ids, members, t);
      let w = ids.map((id) => cfg.weights[id] ?? 0);
      if (learn) {
        if (hist.length) addSample(hist[hist.length - 1], t);
        hist.push({ t, members, X });
        const use = samples.slice(-cfg.learnWindow);
        if (use.length >= LEARN_MIN) w = ridge(use.flatMap((s) => s.rows), use.flatMap((s) => s.y), RIDGE);
      }
      const tot = w.reduce((s, x) => s + Math.abs(x), 0) || 1;
      w = w.map((x) => x / tot);
      ids.forEach((id, k) => { weights[id] = w[k]; });
      // 取到小數 9 位：同分時固定由成交金額大的優先，不受浮點數誤差影響
      score = members.map((_, m) => Math.round(X.reduce((s, f, k) => s + w[k] * f[m], 0) * 1e9) / 1e9);
    }
    const order = members.map((_, m) => m).sort((a, b) => (score[b] ?? 0) - (score[a] ?? 0) || a - b);
    const rankOf = new Map(order.map((m, r) => [members[m], r + 1]));
    let chosen: number[];
    if (o.picker) chosen = o.picker(members, prev, cfg.hold, t);
    else {
      const keepMax = cfg.hold * (1 + cfg.buffer);
      const keep = prev.filter((i) => (rankOf.get(i) ?? Infinity) <= keepMax).sort((a, b) => rankOf.get(a)! - rankOf.get(b)!).slice(0, cfg.hold);
      const set = new Set(keep);
      for (const m of order) { if (set.size >= cfg.hold) break; set.add(members[m]); }
      chosen = [...set];
    }
    const vol = cfg.sizing === 'invvol' ? chosen.map((i) => 1 / Math.max(0.005, dailyVol(p.close[i], t, 60) || 0.02)) : chosen.map(() => 1);
    const w = capWeights(vol, 2 / Math.max(1, chosen.length));
    const picks: Pick[] = chosen.map((i, k) => ({ i, rank: rankOf.get(i) ?? 0, score: score[members.indexOf(i)] ?? 0, w: w[k] }))
      .sort((a, b) => a.rank - b.rank);
    out.push({ t, exec: t + 1 < p.dates.length ? t + 1 : -1, members, scores: o.picker ? undefined : score, picks, exposure: exposureAt(p, cfg, t), weights });
    prev = chosen;
  }
  return out;
}

/** 正規化為總和 1，單檔上限 cap（超過的部分分給其他檔） */
export function capWeights(raw: number[], cap: number): number[] {
  const s = raw.reduce((a, b) => a + b, 0) || 1;
  let w = raw.map((x) => x / s);
  if (cap * raw.length <= 1 + 1e-9) return raw.map(() => 1 / raw.length);
  for (let it = 0; it < 20; it++) {
    const over = w.reduce((a, x) => a + Math.max(0, x - cap), 0);
    if (over < 1e-9) break;
    const free = w.reduce((a, x) => a + (x < cap ? x : 0), 0);
    w = w.map((x) => (x >= cap ? cap : x + (over * x) / free));
  }
  return w;
}

/** 大盤濾網：大盤收盤低於 N 日均線時降低持股比例 */
export function exposureAt(p: Panel, cfg: QuantConfig, t: number): number {
  if (!cfg.filterMa || t < cfg.filterMa - 1) return 1;
  let s = 0;
  for (let k = 0; k < cfg.filterMa; k++) s += p.bench.close[t - k];
  return p.bench.close[t] < s / cfg.filterMa ? cfg.filterExposure : 1;
}

interface Pos { units: number; entry: number; entryPx: number; paid: number; got: number }

/** 依決策逐日模擬成交、成本與資產 */
export function simulate(p: Panel, cfg: QuantConfig, rebs: Rebalance[], start: number, end: number): BtResult {
  const c = cfg.costs;
  let cash = cfg.capital, costPaid = 0, bought = 0, prevExp = 1;
  const pos = new Map<number, Pos>();
  const trades: QTrade[] = [];
  const equity = new Float64Array(end - start + 1), invested = new Float64Array(end - start + 1);
  const byExec = new Map(rebs.filter((r) => r.exec >= 0).map((r) => [r.exec, r]));
  const toSell = new Map<number, QTrade['reason']>();

  const canSell = (i: number, t: number) => {
    const o = p.open[i][t];
    if (!(o > 0)) return false;
    return !(c.limit && t > 0 && o / p.close[i][t - 1] - 1 <= -(c.limit - 0.005));
  };
  const canBuy = (i: number, t: number) => {
    const o = p.open[i][t];
    if (!(o > 0)) return false;
    return !(c.limit && t > 0 && o / p.close[i][t - 1] - 1 >= c.limit - 0.005);
  };
  /** 賣出 units；px 未給時用開盤價扣滑價 */
  const sell = (i: number, units: number, t: number, reason: QTrade['reason'], px0?: number) => {
    const q = pos.get(i)!;
    const base = px0 ?? p.open[i][t];
    const px = base * (1 - c.slip);
    const gross = units * px;
    const fee = Math.max(c.minFee, gross * c.fee), tax = gross * c.tax;
    const net = gross - fee - tax;
    cash += net; costPaid += fee + tax + units * (base - px);
    q.got += net; q.units -= units;
    if (q.units <= 1e-9) {
      trades.push({ i, entry: q.entry, exit: t, entryPx: q.entryPx, exitPx: px, ret: q.got / q.paid - 1, pnl: q.got - q.paid, reason });
      pos.delete(i);
    }
  };
  /** 以 amount（含手續費）買進 */
  const buy = (i: number, amount: number, t: number) => {
    const base = p.open[i][t], px = base * (1 + c.slip);
    const gross = Math.max(0, Math.min(amount - c.minFee, amount / (1 + c.fee)));
    if (gross <= 0) return;
    const fee = Math.max(c.minFee, gross * c.fee), units = gross / px;
    cash -= gross + fee; costPaid += fee + units * (px - base); bought += gross;
    const q = pos.get(i);
    if (q) { q.units += units; q.paid += gross + fee; }
    else pos.set(i, { units, entry: t, entryPx: px, paid: gross + fee, got: 0 });
  };

  for (let t = start; t <= end; t++) {
    // 1. 已停止交易（下市、合併）的股票以最後收盤價結清
    for (const i of [...pos.keys()]) if (p.last[i] < t) { sell(i, pos.get(i)!.units, t, 'delist', p.close[i][p.last[i]]); toSell.delete(i); }

    // 2. 開盤：先賣後買
    const r = byExec.get(t);
    if (r) {
      const want = new Map(r.picks.map((x) => [x.i, x.w]));
      let eq = cash;
      for (const [i, q] of pos) eq += q.units * pxAt(p, i, t);
      const inPool = new Set(r.members);
      for (const i of [...pos.keys()]) {
        if (want.has(i)) { toSell.delete(i); continue; }
        toSell.set(i, inPool.has(i) ? 'rank' : 'pool');
      }
      for (const [i, why] of [...toSell]) if (pos.has(i) && canSell(i, t)) { sell(i, pos.get(i)!.units, t, why); toSell.delete(i); }
      const force = r.exposure !== prevExp;
      const need: [number, number][] = [];
      for (const [i, w] of want) {
        const target = eq * r.exposure * w, q = pos.get(i);
        const now = q ? q.units * pxAt(p, i, t) : 0;
        const off = target > 0 ? now / target - 1 : 1;
        if (q && now > target && (force || off > cfg.band)) {
          if (canSell(i, t)) sell(i, Math.min(q.units, (now - target) / pxAt(p, i, t)), t, 'filter');
        } else if (now < target && (!q || force || -off > cfg.band) && canBuy(i, t)) need.push([i, target - now]);
      }
      const total = need.reduce((s, x) => s + x[1], 0);
      if (total > 0) {
        // 現金不足時等比例縮小（含手續費；金額太小的以最低手續費計）
        const withFee = (a: number) => a + Math.max(c.minFee, a * c.fee);
        let k = 1;
        for (let it = 0; it < 4; it++) {
          const cost = need.reduce((s, x) => s + withFee(x[1] * k), 0);
          if (cost <= cash) break;
          const fees = need.reduce((s, x) => s + (x[1] * k * c.fee < c.minFee ? c.minFee : 0), 0);
          const varPart = need.reduce((s, x) => s + x[1] * (x[1] * k * c.fee < c.minFee ? 1 : 1 + c.fee), 0);
          k = Math.max(0, Math.min(k, (cash - fees) / varPart));
        }
        for (const [i, a] of need) buy(i, Math.min(cash, withFee(a * k)), t);
      }
      prevExp = r.exposure;
    } else {
      for (const [i, why] of [...toSell]) if (pos.has(i) && canSell(i, t)) { sell(i, pos.get(i)!.units, t, why); toSell.delete(i); }
    }

    // 3. 收盤評價與停損檢查（隔天開盤賣出）
    let mv = 0;
    for (const [i, q] of pos) {
      const px = lastPx(p, i, t);
      mv += q.units * px;
      if (cfg.stop > 0 && !toSell.has(i) && px <= q.entryPx * (1 - cfg.stop)) toSell.set(i, 'stop');
    }
    equity[t - start] = cash + mv;
    invested[t - start] = mv / (cash + mv);
  }

  const eqEnd = equity[equity.length - 1];
  const holdings: Holding[] = [...pos].map(([i, q]) => {
    const value = q.units * lastPx(p, i, end);
    return { i, units: q.units, value, w: value / eqEnd, entry: q.entry, cost: q.paid - q.got };
  }).sort((a, b) => b.value - a.value);
  for (const [i, q] of pos) {
    const value = q.units * lastPx(p, i, end);
    trades.push({ i, entry: q.entry, exit: -1, entryPx: q.entryPx, exitPx: lastPx(p, i, end), ret: (q.got + value) / q.paid - 1, pnl: q.got + value - q.paid, reason: 'open' });
  }
  return { cfg, start, end, equity, invested, rebs, trades, holdings, cash, costPaid, bought };
}

export function runBacktest(p: Panel, cfg: QuantConfig, start: number, end: number): BtResult {
  return simulate(p, cfg, decide(p, cfg, { start: Math.max(0, start - 1), end }), start, end);
}

/** 對照組：同一股票池全部持有、等權重，成本規則相同 */
export function runEqualWeight(p: Panel, cfg: QuantConfig, start: number, end: number, days?: number[]): BtResult {
  const c: QuantConfig = { ...cfg, hold: 1e9, sizing: 'equal', filterMa: 0, stop: 0, band: 0.3, weighting: 'fixed' };
  return simulate(p, c, decide(p, c, { start: Math.max(0, start - 1), end, days, picker: (m) => m }), start, end);
}

/** 大盤 ETF 買進持有（含息），以相同資金起算 */
export function buyHold(p: Panel, cfg: QuantConfig, start: number, end: number): Float64Array {
  const out = new Float64Array(end - start + 1);
  const b = p.bench.close, b0 = b[start];
  for (let t = start; t <= end; t++) out[t - start] = (cfg.capital * b[t]) / b0;
  return out;
}
