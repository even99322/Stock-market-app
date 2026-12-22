// 模擬上線：設定凍結後，用之後才出現的行情驗證模型。
// 每次換股的決定一旦算出就寫進紀錄、不再更改；資產曲線由紀錄＋行情重算，所以沒開程式的日子也補得回來。
import { decide, runEqualWeight, signalDays, simulate, universeAt } from './engine';
import type { BtResult, Panel, QMarket, QuantConfig, Rebalance } from './types';

export interface LiveDecision {
  /** 訊號日 */
  d: string;
  /** [代號, 權重] */
  p: [string, number][];
  /** 持股比例（大盤濾網） */
  e: number;
  /** 算出這筆決定的時間（毫秒） */
  at: number;
}
export interface LiveModel {
  id: string;
  name: string;
  cfg: QuantConfig;
  /** 上線當天的訊號日；隔一個交易日開盤買進 */
  d0: string;
  createdAt: number;
  log: LiveDecision[];
  /** 停止日（含），停止後不再換股也不再更新 */
  stopped?: string;
}

const toLog = (p: Panel, r: Rebalance, at: number): LiveDecision => ({
  d: p.dates[r.t], e: r.exposure, at, p: r.picks.map((x) => [p.syms[x.i], Math.round(x.w * 1e4) / 1e4]),
});
const idxOf = (p: Panel, d: string) => { let i = p.dates.length - 1; while (i > 0 && p.dates[i] > d) i--; return i; };

export function startLive(p: Panel, cfg: QuantConfig, name: string, now = Date.now()): LiveModel {
  const t = p.dates.length - 1;
  const [r] = decide(p, cfg, { start: t, end: t, days: [t] });
  return { id: now.toString(36), name, cfg, d0: p.dates[t], createdAt: now, log: [toLog(p, r, now)] };
}

/** 補上到最新交易日為止、還沒記錄的換股決定；沒有新決定時回傳原物件 */
export function advanceLive(p: Panel, m: LiveModel, now = Date.now()): LiveModel {
  const last = m.log[m.log.length - 1];
  const t0 = idxOf(p, last.d), end = m.stopped ? idxOf(p, m.stopped) : p.dates.length - 1;
  const days = signalDays(p, m.cfg, t0 + 1, end);
  if (!days.length) return m;
  const at = new Map(p.syms.map((s, i) => [s, i]));
  const prev = last.p.map(([s]) => at.get(s)).filter((x): x is number => x != null);
  const rebs = decide(p, m.cfg, { start: t0 + 1, end, days, prev });
  return { ...m, log: [...m.log, ...rebs.map((r) => toLog(p, r, now))] };
}

export interface LiveResult { bt: BtResult; ew: BtResult; bench: Float64Array; start: number; end: number; dates: string[]; /** 找不到行情的代號 */ missing: string[] }

/** 依紀錄重建上線以來的資產、持股與交易 */
export function liveResult(p: Panel, m: LiveModel): LiveResult {
  const at = new Map(p.syms.map((s, i) => [s, i]));
  const start = idxOf(p, m.d0), end = m.stopped ? idxOf(p, m.stopped) : p.dates.length - 1;
  const missing = new Set<string>();
  const rebs: Rebalance[] = m.log.map((l) => {
    const t = idxOf(p, l.d);
    return {
      t, exec: t + 1 <= end ? t + 1 : -1, members: universeAt(p, t, m.cfg.topN), exposure: l.e, weights: {},
      picks: l.p.flatMap(([s, w], k) => { const i = at.get(s); if (i == null) { missing.add(s); return []; } return [{ i, w, rank: k + 1, score: 0 }]; }),
    };
  });
  const bt = simulate(p, m.cfg, rebs, start, end);
  const ew = runEqualWeight(p, m.cfg, start, end, [start, ...signalDays(p, m.cfg, start + 1, end)]);
  const b = p.bench.close;
  const bench = Float64Array.from({ length: end - start + 1 }, (_, k) => (m.cfg.capital * b[start + k]) / b[start]);
  return { bt, ew, bench, start, end, dates: p.dates.slice(start, end + 1), missing: [...missing] };
}

/** 這筆決定是不是在實際開盤前就算好的（否則是之後補算） */
export function decidedInTime(market: QMarket, execDate: string | null, at: number): boolean {
  if (!execDate) return true;
  return at < Date.parse(`${execDate}T${market === 'TW' ? '01:00' : '13:30'}:00Z`);
}

/** 估計下一個訊號日（只跳過週末與元旦，遇到其他假日實際會順延） */
export function nextSignalDate(cfg: Pick<QuantConfig, 'freq' | 'anchor'>, after: string): string {
  const d = new Date(after + 'T00:00:00Z');
  const iso = () => d.toISOString().slice(0, 10);
  const wd = () => d.getUTCDay();
  if (cfg.freq === 'M') {
    // 本月的訊號日還沒過就是本月，否則下個月
    const first = (y: number, m: number) => { const x = new Date(Date.UTC(y, m, cfg.anchor)); while (x.getUTCDay() % 6 === 0 || (x.getUTCMonth() === 0 && x.getUTCDate() === 1)) x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
    const a = first(d.getUTCFullYear(), d.getUTCMonth());
    return a > after ? a : first(d.getUTCFullYear(), d.getUTCMonth() + 1);
  }
  do { d.setUTCDate(d.getUTCDate() + 1); } while (wd() !== 5 || (cfg.freq === '2W' && Math.floor((d.getTime() / 86400_000 + 3) / 7) % 2 !== 0));
  return iso();
}
