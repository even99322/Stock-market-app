// 績效統計與模型檢驗
import { activeFactors, decide, factorMatrix, lastPx, pxAt, universeAt } from './engine';
import { rankScore } from './factors';
import type { BtResult, FactorId, Panel, QuantConfig, Rebalance } from './types';

export const PPY = 252;
export const avg = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; };
export const sd = (a: ArrayLike<number>) => {
  if (a.length < 2) return 0;
  const m = avg(a); let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
  return Math.sqrt(s / (a.length - 1));
};

export interface Perf {
  total: number; cagr: number; vol: number; sharpe: number; sortino: number;
  mdd: number; mddFrom: number; mddTo: number; /** 從高點跌落後多久回到高點（交易日）；−1 = 還沒回來 */ mddDays: number;
  calmar: number; years: number;
}

/** 日資產序列 → 績效。夏普值以無風險利率 0 計算 */
export function perf(eq: ArrayLike<number>): Perf {
  const n = eq.length;
  const r: number[] = [];
  for (let i = 1; i < n; i++) r.push(eq[i] / eq[i - 1] - 1);
  const years = (n - 1) / PPY;
  const total = eq[n - 1] / eq[0] - 1;
  const cagr = years > 0 ? Math.pow(1 + total, 1 / years) - 1 : 0;
  const s = sd(r), m = avg(r);
  const down = Math.sqrt(avg(r.map((x) => Math.min(0, x) ** 2)));
  let peak = eq[0], pi = 0, mdd = 0, from = 0, to = 0;
  for (let i = 0; i < n; i++) {
    if (eq[i] > peak) { peak = eq[i]; pi = i; }
    const d = eq[i] / peak - 1;
    if (d < mdd) { mdd = d; from = pi; to = i; }
  }
  let rec = -1;
  for (let i = to; i < n; i++) if (eq[i] >= eq[from]) { rec = i - from; break; }
  return {
    total, cagr, vol: s * Math.sqrt(PPY), sharpe: s > 0 ? (m / s) * Math.sqrt(PPY) : 0,
    sortino: down > 0 ? (m / down) * Math.sqrt(PPY) : 0, mdd, mddFrom: from, mddTo: to, mddDays: mdd < 0 ? rec : 0,
    calmar: mdd < 0 ? cagr / -mdd : 0, years,
  };
}

/** 依月份彙總報酬：[{ ym, r }] */
export function monthly(dates: string[], eq: ArrayLike<number>): { ym: string; r: number }[] {
  const out: { ym: string; r: number }[] = [];
  let base = eq[0];
  for (let i = 1; i < eq.length; i++) {
    const last = i === eq.length - 1 || dates[i + 1].slice(0, 7) !== dates[i].slice(0, 7);
    if (last) { out.push({ ym: dates[i].slice(0, 7), r: eq[i] / base - 1 }); base = eq[i]; }
  }
  return out;
}

export function yearly(dates: string[], eq: ArrayLike<number>): { y: string; r: number }[] {
  const m = new Map<string, number>();
  for (const x of monthly(dates, eq)) m.set(x.ym.slice(0, 4), (m.get(x.ym.slice(0, 4)) ?? 1) * (1 + x.r));
  return [...m].map(([y, v]) => ({ y, r: v - 1 }));
}

/** 月超額報酬的平均、t 值與年化 */
export function excess(dates: string[], a: ArrayLike<number>, b: ArrayLike<number>) {
  const x = monthly(dates, a), y = monthly(dates, b);
  const d = x.map((m, i) => m.r - y[i].r);
  const m = avg(d), s = sd(d);
  return { mean: m, ann: m * 12, t: s > 0 ? m / (s / Math.sqrt(d.length)) : 0, ir: s > 0 ? (m / s) * Math.sqrt(12) : 0, win: d.filter((v) => v > 0).length / (d.length || 1), n: d.length, series: d };
}

/** 區塊拔靴法：把月超額報酬以 block 個月為一塊重複抽樣，估計年化超額報酬的 90% 區間 */
export function bootstrapCI(d: number[], runs = 2000, block = 6, seed = 7): [number, number] {
  if (d.length < 12) return [NaN, NaN];
  const rnd = rng(seed), out: number[] = [];
  for (let k = 0; k < runs; k++) {
    let s = 0, c = 0;
    while (c < d.length) {
      const st = Math.floor(rnd() * d.length);
      for (let j = 0; j < block && c < d.length; j++, c++) s += d[(st + j) % d.length];
    }
    out.push((s / d.length) * 12);
  }
  out.sort((a, b) => a - b);
  return [out[Math.floor(runs * 0.05)], out[Math.floor(runs * 0.95)]];
}

/** 可重現的亂數（mulberry32） */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 平均每次換股換掉的比例、年換手率（單邊）與成本 */
export function turnoverStats(r: BtResult) {
  const years = (r.equity.length - 1) / PPY;
  const avgEq = avg(r.equity);
  return { turnover: years > 0 ? r.bought / avgEq / years : 0, costPct: years > 0 ? r.costPaid / avgEq / years : 0 };
}

/** 兩個相鄰換股日之間的報酬（隔日開盤 → 下次隔日開盤；最後一期算到面板最後收盤） */
export function periodRet(p: Panel, i: number, e0: number, e1: number): number {
  const a = pxAt(p, i, e0);
  const b = e1 < p.dates.length && p.open[i][e1] > 0 ? p.open[i][e1] : lastPx(p, i, Math.min(e1, p.dates.length - 1));
  return b / a - 1;
}

export interface FactorTest {
  id: FactorId | 'score';
  /** 每期排名相關（IC） */
  ic: number[]; mean: number; t: number; pos: number;
  /** 依分數分成 5 組後各組的平均每期報酬（第 1 組最差、第 5 組最好） */
  groups: number[];
}

/** 因子檢驗：每期用訊號日的分數，對照之後一期的報酬 */
export function testFactors(p: Panel, cfg: QuantConfig, rebs: Rebalance[], ids: FactorId[] = activeFactors(cfg)): { perYear: number; tests: FactorTest[] } {
  const all: (FactorId | 'score')[] = ['score', ...ids];
  const ic: Record<string, number[]> = {}, g: Record<string, number[][]> = {};
  for (const id of all) { ic[id] = []; g[id] = [[], [], [], [], []]; }
  const rs = rebs.filter((r) => r.exec >= 0);
  for (let k = 0; k + 1 < rs.length; k++) {
    const r = rs[k], m = r.members;
    const fwd = m.map((i) => periodRet(p, i, r.exec, rs[k + 1].exec));
    const y = rankScore(fwd);
    const X = factorMatrix(p, ids, m, r.t);
    const cols: number[][] = [m.map((_, j) => X.reduce((s, f, a) => s + (r.weights[ids[a]] ?? 0) * f[j], 0)), ...X];
    cols.forEach((f, a) => {
      const id = all[a], x = rankScore(f);
      if (!x.some((v) => v !== 0)) return;
      ic[id].push(corr(x, y));
      const ord = m.map((_, j) => j).filter((j) => Number.isFinite(fwd[j])).sort((u, v) => x[u] - x[v]);
      ord.forEach((j, q) => g[id][Math.min(4, Math.floor((q / ord.length) * 5))].push(fwd[j]));
    });
  }
  const span = rs.length > 1 ? (rs[rs.length - 1].exec - rs[0].exec) / PPY : 1;
  return {
    perYear: (rs.length - 1) / span,
    tests: all.map((id) => {
      const a = ic[id], m = avg(a), s = sd(a);
      return { id, ic: a, mean: m, t: s > 0 ? m / (s / Math.sqrt(a.length)) : 0, pos: a.filter((x) => x > 0).length / (a.length || 1), groups: g[id].map((x) => avg(x)) };
    }),
  };
}

export function corr(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const mx = avg(x), my = avg(y);
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; }
  return b > 0 && c > 0 ? a / Math.sqrt(b * c) : 0;
}

/**
 * 隨機選股對照：同一股票池、同樣檔數、每次換掉的檔數也和模型一樣（所以成本相同），只是選股用抽籤。
 * 回傳模型與每一組隨機投組的年化報酬，以及模型贏過多少比例。
 */
export function randomTest(p: Panel, cfg: QuantConfig, rebs: Rebalance[], runs = 500, seed = 11) {
  const rs = rebs.filter((r) => r.exec >= 0);
  const c = cfg.costs, cost = 2 * (c.fee + c.slip) + c.tax;
  const P = rs.length - 1;
  if (P < 6) return null;
  // 先算好每期每檔報酬
  const ret: Map<number, number>[] = [];
  for (let k = 0; k < P; k++) ret.push(new Map([...new Set([...rs[k].members, ...rs[k].picks.map((x) => x.i)])].map((i) => [i, periodRet(p, i, rs[k].exec, rs[k + 1].exec)])));
  const years = (rs[P].exec - rs[0].exec) / PPY;
  const run = (sets: number[][]) => {
    let v = 1, prev: number[] = [];
    for (let k = 0; k < P; k++) {
      const s = sets[k], old = new Set(prev);
      const fresh = s.filter((i) => !old.has(i)).length / Math.max(1, s.length);
      v *= 1 - fresh * cost;
      let r = 0, n = 0;
      for (const i of s) { const x = ret[k].get(i); if (x != null && Number.isFinite(x)) { r += x; n++; } }
      v *= 1 + (n ? r / n : 0);
      prev = s;
    }
    return Math.pow(v, 1 / years) - 1;
  };
  const model = rs.slice(0, P).map((r) => r.picks.map((x) => x.i));
  const swaps = model.map((s, k) => (k ? s.filter((i) => !model[k - 1].includes(i)).length : s.length));
  const rnd = rng(seed), out: number[] = [];
  for (let n = 0; n < runs; n++) {
    const sets: number[][] = [];
    let cur: number[] = [];
    for (let k = 0; k < P; k++) {
      const m = rs[k].members, ms = new Set(m);
      let keep = cur.filter((i) => ms.has(i));
      const want = Math.min(model[k].length, m.length);
      // 換掉與模型相同的檔數（已離開股票池的優先算入）
      const drop = Math.max(0, swaps[k] - (cur.length - keep.length));
      for (let d = 0; d < drop && keep.length; d++) keep.splice(Math.floor(rnd() * keep.length), 1);
      const has = new Set(keep), gone = new Set(cur);
      while (has.size < want) {
        const x = m[Math.floor(rnd() * m.length)];
        if (has.has(x) || (gone.has(x) && m.length - gone.size > want)) continue;
        has.add(x);
      }
      cur = [...has];
      sets.push(cur);
    }
    out.push(run(sets));
  }
  const mine = run(model);
  out.sort((a, b) => a - b);
  return { model: mine, runs: out, beat: out.filter((x) => x < mine).length / runs, median: out[Math.floor(runs / 2)], p5: out[Math.floor(runs * 0.05)], p95: out[Math.floor(runs * 0.95)] };
}

/** 若試過 n 組「其實沒有優勢」的參數，最好的那組夏普值平均會多好（多重測試的運氣成分） */
export function luckySharpe(n: number, years: number): number {
  if (n < 2 || years <= 0) return 0;
  const g = 0.5772156649;
  const z = (1 - g) * invNorm(1 - 1 / n) + g * invNorm(1 - 1 / (n * Math.E));
  return z / Math.sqrt(years);
}
export function invNorm(q: number): number {
  // Acklam 近似
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (q <= 0) return -Infinity;
  if (q >= 1) return Infinity;
  if (q < 0.02425 || q > 1 - 0.02425) {
    const s = q < 0.5 ? 1 : -1, r = Math.sqrt(-2 * Math.log(q < 0.5 ? q : 1 - q));
    return (s * (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5])) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1);
  }
  const u = q - 0.5, r = u * u;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * u) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export { decide, universeAt };
