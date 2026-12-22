// 量化模型的資料載入：Yahoo 還原日線（存在本機，之後只補新的部分）、台股月營收
import { getJSON, HttpError, NetworkError, platform } from '../http';
import { fillLastClose } from '../market';
import { finmindHeaders, loadTwSnapshot } from '../twmarket';
import { knownRevenueMonth } from './factors';
import { buildPanel, dayToStr, strToDay } from './panel';
import { dbGetMany, dbPut, type CachedSeries } from './store';
import type { Panel, QMarket, RawSeries } from './types';
import { UNIVERSE, REVENUE, type Candidate } from './universe';

export const BENCH: Record<QMarket, { symbol: string; name: string }> = {
  TW: { symbol: '0050.TW', name: '元大台灣50' },
  US: { symbol: 'SPY', name: 'S&P 500 ETF' },
};
/** 每天都有大量成交的股票：和 ETF 一起判斷「最後一個交易日」，避免單一代號偶爾缺資料 */
const LEAD: Record<QMarket, { symbol: string; name: string }> = {
  TW: { symbol: '2330.TW', name: '台積電' },
  US: { symbol: 'AAPL', name: 'Apple' },
};

export interface Progress { phase: 'prices' | 'revenue' | 'compute'; done: number; total: number; note?: string }
export interface LoadOpts { from: string; /** 股票池大小：決定要下載哪些股票 */ topN: number; /** 模型有用到月營收：上網補最新月份；否則只用內建的歷史資料 */ revenue?: boolean; onProgress?: (p: Progress) => void; cancelled?: () => boolean; force?: boolean }
export interface Loaded {
  panel: Panel & { fixes: number };
  /** 這次沒有更新成功的代號（可能用舊資料，也可能完全沒有資料） */
  failed: string[];
  asOf: string;
  fetchedAt: number;
}

export class Cancelled extends Error { constructor() { super('已取消'); } }

/** 交易所當地的日期與時間 */
function localNow(market: QMarket): { day: number; min: number } {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: market === 'TW' ? 'Asia/Taipei' : 'America/New_York', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const x = Object.fromEntries(f.formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { day: strToDay(`${x.year}-${x.month}-${x.day}`), min: +x.hour * 60 + +x.minute };
}
/** 已收盤的最後一個日曆日：盤中的當日 K 線還沒走完，不能拿來算訊號 */
export function completedDay(market: QMarket): number {
  const { day, min } = localNow(market);
  return min >= (market === 'TW' ? 14 * 60 + 15 : 16 * 60 + 30) ? day : day - 1;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function parseYahoo(j: any, symbol: string, name: string): RawSeries | null {
  const r = j?.chart?.result?.[0];
  const ts: number[] = r?.timestamp || [];
  if (!ts.length) return null;
  fillLastClose(r);
  const q = r.indicators?.quote?.[0] || {}, adj: (number | null)[] = r.indicators?.adjclose?.[0]?.adjclose || q.close || [];
  const off = r.meta?.gmtoffset ?? 0;
  const keep: number[] = [];
  for (let i = 0; i < ts.length; i++) if (q.close?.[i] != null && q.close[i] > 0) keep.push(i);
  const f = (a: any[]) => Float32Array.from(keep, (i) => a?.[i] ?? NaN);
  return { symbol, name, day: Int32Array.from(keep, (i) => Math.floor((ts[i] + off) / 86400)), o: f(q.open), c: f(q.close), a: f(adj), v: Float32Array.from(keep, (i) => q.volume?.[i] ?? 0) };
}

async function fetchSeries(c: Candidate, query: string): Promise<RawSeries | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(c.symbol)}?${query}&interval=1d&includePrePost=false`;
  for (let k = 0; ; k++) {
    try {
      return parseYahoo(await getJSON<any>(url), c.symbol, c.name);
    } catch (e) {
      const st = e instanceof HttpError ? e.status : 0;
      if (st === 404 || st === 400) return null;
      if (k >= 3) throw e;
      await sleep((st === 429 ? 4000 : 800) * (k + 1));
    }
  }
}

/** 去掉 upto 之後（尚未收盤）的 K 線 */
export function trimSeries(s: RawSeries, upto: number): RawSeries {
  let n = s.day.length;
  while (n > 0 && s.day[n - 1] > upto) n--;
  return n === s.day.length ? s : { ...s, day: s.day.slice(0, n), o: s.o.slice(0, n), c: s.c.slice(0, n), a: s.a.slice(0, n), v: s.v.slice(0, n) };
}

/**
 * 把新片段 b 接到舊資料 a 後面。除權息或分割會改變先前的還原價，
 * 用重疊日的比例把更早的資料一起調整；沒有重疊日時回傳 null（需要重新下載）。
 */
export function mergeSeries(a: RawSeries, b: RawSeries): RawSeries | null {
  let i = 0, j = 0;
  while (i < a.day.length && j < b.day.length && a.day[i] !== b.day[j]) { if (a.day[i] < b.day[j]) i++; else j++; }
  if (i >= a.day.length || j >= b.day.length) return null;
  const ka = b.a[j] / a.a[i], kc = b.c[j] / a.c[i];
  if (!(ka > 0) || !(kc > 0)) return null;
  const n = i + b.day.length - j;
  const out: RawSeries = { symbol: a.symbol, name: b.name || a.name, day: new Int32Array(n), o: new Float32Array(n), c: new Float32Array(n), a: new Float32Array(n), v: new Float32Array(n) };
  for (let k = 0; k < i; k++) { out.day[k] = a.day[k]; out.o[k] = a.o[k] * kc; out.c[k] = a.c[k] * kc; out.a[k] = a.a[k] * ka; out.v[k] = a.v[k] / kc; }
  for (let k = j; k < b.day.length; k++) { const x = i + k - j; out.day[x] = b.day[k]; out.o[x] = b.o[k]; out.c[x] = b.c[k]; out.a[x] = b.a[k]; out.v[x] = b.v[k]; }
  return out;
}

/** 同時最多 n 個工作 */
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { for (let x = q.shift(); x !== undefined; x = q.shift()) await fn(x); }));
}

/** 內建名單中，這段期間曾經進入（或很接近）成交金額前 topN 名的股票 */
export const listed = (market: QMarket, from: string, topN: number): Candidate[] => UNIVERSE[market].filter((c) => c.best(+from.slice(0, 4)) <= topN + 5);

/** 股票池候選名單：內建名單＋今天成交金額前段班的新面孔（名單產生之後才熱門起來的股票） */
export async function candidates(market: QMarket, from: string, topN: number): Promise<Candidate[]> {
  const out = [...listed(market, from, topN)];
  if (market === 'TW') {
    try {
      const snap = await loadTwSnapshot();
      const known = new Set(out.map((c) => c.symbol));
      // 91 開頭是存託憑證，不列入
      const hot = snap.quotes.filter((q) => q.market === 'twse' && !q.code.startsWith('91')).sort((a, b) => b.value - a.value).slice(0, topN + 10);
      for (const q of hot) if (!known.has(q.symbol)) out.push(UNIVERSE.TW.find((c) => c.symbol === q.symbol) ?? { symbol: q.symbol, name: q.name, best: () => 1 });
    } catch { /* 離線時只用內建名單 */ }
  }
  return out;
}

const DAY_MS = 86400_000;

export async function loadPanel(market: QMarket, o: LoadOpts): Promise<Loaded> {
  const stop = () => { if (o.cancelled?.()) throw new Cancelled(); };
  const upto = completedDay(market);
  const p1 = Math.floor(Date.parse(o.from + 'T00:00:00Z') / 1000) - 400 * 86400;
  const wantFrom = Math.floor(p1 / 86400);
  const full = () => `period1=${p1}&period2=${Math.floor(Date.now() / 1000) + 86400}`;
  const bench: Candidate = { ...BENCH[market], best: () => 1 };
  const list = await candidates(market, o.from, o.topN);
  const cache = await dbGetMany<CachedSeries & { from?: number }>('px', [bench, ...list].map((c) => c.symbol));
  if (o.force) cache.clear();
  stop();

  /** 更新單一股票：有快取就只抓近期並合併，否則抓完整歷史 */
  const refresh = async (c: Candidate, seen?: number): Promise<CachedSeries | null> => {
    const old = cache.get(c.symbol);
    const lastDay = old?.day.length ? old.day[old.day.length - 1] : 0;
    let s: RawSeries | null = null;
    if (old && !old.missing && (old.from ?? 0) <= wantFrom && upto - lastDay < 80) {
      const inc = await fetchSeries(c, 'range=3mo');
      s = inc ? mergeSeries(old, inc) : old;
    }
    if (!s) s = await fetchSeries(c, full());
    const rec: CachedSeries & { from: number } = s
      ? { ...trimSeries({ ...s, name: c.name }, upto), at: Date.now(), seen, from: old && !old.missing ? Math.min(old.from ?? wantFrom, wantFrom) : wantFrom }
      : { symbol: c.symbol, name: c.name, day: new Int32Array(0), o: new Float32Array(0), c: new Float32Array(0), a: new Float32Array(0), v: new Float32Array(0), at: Date.now(), missing: true, from: wantFrom };
    cache.set(c.symbol, rec);
    await dbPut('px', c.symbol, rec);
    return rec;
  };

  // 用大盤 ETF 與一檔權值股決定「最後一個交易日」是哪一天
  const lastOf = (sym: string) => { const s = cache.get(sym); return s && s.day.length ? s.day[s.day.length - 1] : 0; };
  const lead = list.find((c) => c.symbol === LEAD[market].symbol) ?? { ...LEAD[market], best: () => 1 };
  const heads = [bench, lead];
  if (!cache.has(lead.symbol)) for (const [k, v] of await dbGetMany<CachedSeries & { from?: number }>('px', [lead.symbol])) if (!o.force) cache.set(k, v);
  await Promise.all(heads.map(async (c) => {
    const s = cache.get(c.symbol);
    if (s && (s.from ?? 1e9) <= wantFrom && lastOf(c.symbol) >= upto) return;
    try { await refresh(c); } catch (e) { if (!s) throw friendly(e); }
  }));
  const need = Math.max(...heads.map((c) => lastOf(c.symbol)));
  const b = cache.get(bench.symbol);
  if (!b?.day.length) throw new Error('無法取得大盤資料');

  const now = Date.now();
  /** 上次查詢當時，最後成交日就已經落後市場 20 天以上 */
  const ended = (s: CachedSeries) => s.seen != null && s.day.length > 0 && s.seen - s.day[s.day.length - 1] > 20;
  const stale = list.filter((c) => {
    const s = cache.get(c.symbol);
    if (!s || (s.from ?? 1e9) > wantFrom) return true;
    if (s.missing) return now - s.at > DAY_MS;
    if (s.day[s.day.length - 1] >= need) return false;
    // 上次查詢時就已經停止交易：每 14 天確認一次即可；其他的今天查過就不再重查
    return ended(s) ? now - s.at > 14 * DAY_MS : now - s.at > 3 * 3600_000 || s.at < (need + 1) * DAY_MS || (s.seen ?? 0) < need;
  });
  const failed: string[] = [];
  let done = 0, lastErr: unknown = null;
  o.onProgress?.({ phase: 'prices', done: 0, total: stale.length });
  await pool(stale, platform() === 'android' ? 5 : 6, async (c) => {
    stop();
    // 連續失敗太多就不再嘗試，避免離線時空等
    if (failed.length > 12 && failed.length > done * 0.6) { failed.push(c.symbol); done++; return; }
    try { await refresh(c, need); } catch (e) { lastErr = e; failed.push(c.symbol); }
    done++;
    o.onProgress?.({ phase: 'prices', done, total: stale.length, note: c.name });
  });
  stop();
  const ok = list.filter((c) => { const s = cache.get(c.symbol); return s && !s.missing && s.day.length > 5; });
  if (ok.length < Math.max(15, list.length * 0.7)) throw friendly(lastErr, `只取得 ${ok.length} / ${list.length} 檔的歷史資料，請稍後再試一次（已下載的部分會保留）。`);

  const elig = new Map(ok.map((c, i) => [i, c.spans]));
  let eligible: Panel['eligible'];
  const panel = buildPanel(market, ok.map((c) => trimSeries(cache.get(c.symbol)!, need)), trimSeries(b, need), {
    upto: need,
    eligible: (i, t) => eligible!(i, t),
    // 沒更新到的股票先沿用最後價格，不能當成下市結清
    pending: new Set(failed),
  });
  // 美股只看「當時」的 S&P 500 成分股
  eligible = (i, t) => { const s = elig.get(i); if (!s) return true; const m = panel.dates[t].slice(0, 7); return s.some(([a, z]) => a <= m && m <= z); };
  if (market === 'TW') {
    if (o.revenue) o.onProgress?.({ phase: 'revenue', done: 0, total: 1 });
    panel.revenue = o.revenue ? await loadRevenue(panel).catch(() => staticRevenue(panel)) : staticRevenue(panel);
  }
  return { panel, failed, asOf: dayToStr(need), fetchedAt: now };
}

function friendly(e: unknown, msg?: string): Error {
  if (e instanceof Cancelled) return e;
  if (msg) return new Error(msg + (e instanceof HttpError && e.status === 429 ? '（Yahoo 暫時限制查詢次數，請等幾分鐘）' : ''));
  if (e instanceof NetworkError) return new Error('連不上網路。第一次執行需要下載歷史股價，請確認網路後再試。');
  return new Error('下載歷史股價失敗：' + (e instanceof Error ? e.message : String(e)));
}

// ---------------- 月營收 ----------------
type RevMap = Record<string, Record<string, number>>;
const codeOf = (s: string) => s.replace(/\.(TW|TWO)$/, '');
const ymAdd = (ym: string, k: number) => { const x = +ym.slice(0, 4) * 12 + +ym.slice(5, 7) - 1 + k; return `${Math.floor(x / 12)}-${String((x % 12) + 1).padStart(2, '0')}`; };

function toPanelRevenue(p: Panel, extra: RevMap): NonNullable<Panel['revenue']> {
  const months = [...REVENUE.months];
  const lastExtra = Object.values(extra).flatMap((x) => Object.keys(x)).sort().pop();
  while (lastExtra && months[months.length - 1] < lastExtra) months.push(ymAdd(months[months.length - 1], 1));
  const val = p.syms.map((s) => {
    const code = codeOf(s), base = REVENUE.val[code], e = extra[code] || {};
    return Float64Array.from(months, (m, k) => e[m] ?? (base && base[k] != null ? base[k]! : NaN));
  });
  return { months, val };
}
export const staticRevenue = (p: Panel) => toPanelRevenue(p, {});

/** 證交所「上市公司每月營業收入彙總表」：一次取得所有公司最新月份（含上月與去年同月） */
export function parseRevenueTable(rows: any[]): RevMap {
  const out: RevMap = {};
  const n = (v: any) => { const x = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(x) ? Math.round(x / 1000) : NaN; };
  for (const r of rows || []) {
    const code = r['公司代號'], ym = String(r['資料年月'] || '');
    if (!/^\d{4}$/.test(code) || !/^\d{5}$/.test(ym)) continue;
    const m = `${+ym.slice(0, 3) + 1911}-${ym.slice(3)}`;
    const o = (out[code] = {} as Record<string, number>);
    for (const [k, mm] of [['營業收入-當月營收', m], ['營業收入-上月營收', ymAdd(m, -1)], ['營業收入-去年當月營收', ymAdd(m, -12)]] as const) {
      const v = n(r[k]);
      if (Number.isFinite(v)) o[mm] = v;
    }
  }
  return out;
}

/** 內建歷史營收＋證交所最新一個月；若中間有缺月，用 FinMind 補目前股票池的公司 */
async function loadRevenue(p: Panel): Promise<NonNullable<Panel['revenue']>> {
  const kv = await dbGetMany<{ at: number; map: RevMap }>('kv', ['rev']);
  const saved = kv.get('rev') ?? { at: 0, map: {} };
  const t = p.dates.length - 1;
  const known = knownRevenueMonth(p.dates[t]);
  const knownYm = `${Math.floor(known / 12)}-${String((known % 12) + 1).padStart(2, '0')}`;
  const has = (code: string, ym: string) => saved.map[code]?.[ym] != null || REVENUE.val[code]?.[REVENUE.months.indexOf(ym)] != null;
  // 目前成交金額前 60 名裡，還有多少家缺最新月份（10 日當天公司會陸續公布到半夜）
  const top = p.syms.map((s, i) => ({ code: codeOf(s), i })).filter(({ i }) => p.last[i] >= t - 5)
    .map(({ code, i }) => ({ code, v: p.value[i].slice(Math.max(0, t - 125), t + 1).reduce((a, x) => a + x, 0) })).sort((a, b) => b.v - a.v).slice(0, 60);
  if (top.some(({ code }) => !has(code, knownYm)) && Date.now() - saved.at > 3 * 3600_000) {
    const rows = await getJSON<any[]>('https://openapi.twse.com.tw/v1/opendata/t187ap05_L').catch(() => []);
    const mine = new Set(p.syms.map(codeOf));
    for (const [c, x] of Object.entries(parseRevenueTable(rows))) if (mine.has(c)) saved.map[c] = { ...saved.map[c], ...x };
    // 證交所的表只有最新一個月。中間缺的月份、以及內建資料沒有的新面孔，改用 FinMind 逐檔補
    const lastStatic = REVENUE.months[REVENUE.months.length - 1], back = ymAdd(knownYm, -26);
    const startOf = (code: string) => (REVENUE.val[code] ? ymAdd(lastStatic, 1) : back);
    const lacks = (code: string) => { for (let m = startOf(code); m <= knownYm; m = ymAdd(m, 1)) if (!has(code, m)) return true; return false; };
    let bad = 0;
    await pool(top.filter(({ code }) => lacks(code)), 4, async ({ code }) => {
      if (bad > 3) return;
      try {
        const d = await getJSON<any>(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id=${code}&start_date=${startOf(code)}-01`, finmindHeaders());
        const x = (saved.map[code] ||= {});
        for (const r of d?.data || []) x[`${r.revenue_year}-${String(r.revenue_month).padStart(2, '0')}`] = Math.round(r.revenue / 1e6);
      } catch { bad++; }
    });
    saved.at = Date.now();
    await dbPut('kv', 'rev', saved);
  }
  return toPanelRevenue(p, saved.map);
}
