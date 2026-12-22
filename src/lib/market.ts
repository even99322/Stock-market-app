import { getJSON, HttpError, NetworkError } from './http';
import { demoChart } from './demo';
import { digitsOf, isEtf, isForeign, isIndex, kindOf, lookupName, marketOf } from './names';
import { fetchTxChart, isTaifex } from './taifex';
import { cleanSpikes, fxLooksBroken, fxPairOf, synthChart, USDTWD } from './fxcross';
import type { Bar, ChartData } from './types';

/** 圖表區間 → Yahoo range/interval */
export const RANGES: Record<string, { label: string; interval: string; ttl: number }> = {
  '1d': { label: '1日', interval: '5m', ttl: 20_000 },
  '5d': { label: '5日', interval: '15m', ttl: 60_000 },
  '1mo': { label: '1月', interval: '1d', ttl: 120_000 },
  '6mo': { label: '6月', interval: '1d', ttl: 300_000 },
  '1y': { label: '1年', interval: '1d', ttl: 300_000 },
  '5y': { label: '5年', interval: '1wk', ttl: 600_000 },
  '10y': { label: '10年', interval: '1d', ttl: 3_600_000 },
};

const cache = new Map<string, ChartData>();
/** 最近一次是否因為離線而使用示範資料 */
export const dataStatus = { offline: false, lastError: '' };

/** 「Harbor ETF Trust - Anthropic AI Lab Ecosystem ETF」→ 發行商與基金名稱 */
export function splitFundName(long?: string): { name?: string; issuer?: string } {
  const m = long?.match(/^(.*?\b(?:Trust|Funds?|Series|Portfolios?|Shares)\b[^-]*?)\s+-\s+(.+)$/i);
  return m ? { issuer: m[1].trim(), name: m[2].trim() } : { name: long };
}

/**
 * Yahoo 在收盤後整理資料的期間，當天日線的收盤價會是空值，實際收盤價只在 meta.regularMarketPrice。
 * 補上這一格，圖表與模型才不會少掉最新一天。直接修改傳入的陣列。
 */
export function fillLastClose(res: any): void {
  const ts: number[] = res?.timestamp || [], q = res?.indicators?.quote?.[0], m = res?.meta;
  const i = ts.length - 1;
  if (i < 0 || !q?.close || q.close[i] != null || !(m?.regularMarketPrice > 0) || !m.regularMarketTime) return;
  const day = (t: number) => Math.floor((t + (m.gmtoffset || 0)) / 86400);
  if (day(ts[i]) !== day(m.regularMarketTime)) return;
  const p = m.regularMarketPrice;
  q.close[i] = p;
  if (q.open?.[i] != null) {
    if (q.high?.[i] != null) q.high[i] = Math.max(q.high[i], p);
    if (q.low?.[i] != null) q.low[i] = Math.min(q.low[i], p);
  }
  const adj = res.indicators?.adjclose?.[0]?.adjclose;
  if (adj && adj[i] == null) adj[i] = p;
}

async function fetchYahoo(symbol: string, range: string): Promise<ChartData> {
  const interval = RANGES[range]?.interval || '1d';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`;
  const data = await getJSON<any>(url);
  const res = data?.chart?.result?.[0];
  if (!res) throw new HttpError(404, data?.chart?.error?.description || '找不到此代號');
  fillLastClose(res);
  const meta = res.meta || {};
  const ts: number[] = res.timestamp || [];
  const q = res.indicators?.quote?.[0] || {};
  const bars: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    bars.push({ time: ts[i], open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 });
  }
  if (!bars.length && meta.regularMarketPrice == null) throw new HttpError(404, '沒有資料');
  const market = marketOf(symbol);
  const per = meta.currentTradingPeriod?.regular;
  const now = Date.now() / 1000;
  const intraday = !/d|wk|mo/.test(interval);
  const price = meta.regularMarketPrice ?? bars[bars.length - 1]?.close;
  let prevClose: number = meta.previousClose ?? meta.chartPreviousClose;
  if (!intraday && bars.length >= 2) {
    // 日線：若最後一根是今天，前收 = 倒數第二根
    const last = bars[bars.length - 1];
    const lastDay = Math.floor((last.time + (meta.gmtoffset || 0)) / 86400);
    const mktDay = Math.floor(((meta.regularMarketTime || last.time) + (meta.gmtoffset || 0)) / 86400);
    prevClose = lastDay === mktDay ? bars[bars.length - 2].close : last.close;
  }
  const kind = kindOf(symbol, meta.instrumentType);
  return {
    kind,
    digits: digitsOf(kind, price ?? 0, kind === 'stock' && isForeign(symbol) ? -1 : meta.priceHint),
    ccy: meta.currency || undefined,
    instType: meta.instrumentType || undefined,
    volUnit: kind === 'future' ? '口' : kind === 'fx' || kind === 'rate' ? 'none' : undefined,
    symbol: meta.symbol || symbol,
    name: lookupName(symbol) || splitFundName(meta.longName).name || meta.shortName || symbol,
    issuer: splitFundName(meta.longName).issuer,
    listedAt: meta.firstTradeDate || undefined,
    market,
    currency: market === 'TW' ? 'TWD' : 'USD',
    bars,
    price,
    prevClose: prevClose ?? price,
    // 匯率、加密貨幣 24 小時交易，Yahoo 以 GMT 回傳；改用台灣時間顯示比較直覺
    gmtoffset: kind === 'fx' || kind === 'crypto' ? 28800 : meta.gmtoffset ?? (market === 'TW' ? 28800 : -18000),
    isOpen: !!per && now >= per.start && now < per.end,
    intraday,
    demo: false,
    tradable: !isIndex(symbol),
    fetchedAt: Date.now(),
    high52: meta.fiftyTwoWeekHigh,
    low52: meta.fiftyTwoWeekLow,
    exchangeName: kind === 'fx' ? '外匯市場（24 小時）' : kind === 'crypto' ? '加密貨幣（24 小時）' : meta.fullExchangeName || meta.exchangeName,
  };
}

/**
 * 取得 K 線資料。連不上網路時回傳示範資料（demo=true）；
 * 代號不存在時丟出錯誤。
 */
export async function fetchChart(symbol: string, range = '6mo', force = false): Promise<ChartData> {
  const key = `${symbol}|${range}`;
  const hit = cache.get(key);
  const ttl = RANGES[range]?.ttl ?? 60_000;
  if (!force && hit && Date.now() - hit.fetchedAt < ttl) return hit;
  let data: ChartData;
  try {
    try {
      data = isTaifex(symbol) ? await fetchTxChart(symbol, range) : fxPairOf(symbol) ? await fetchFxPair(symbol, range, force) : await fetchYahoo(symbol, range);
      if (data.kind === 'fx' && data.intraday && !fxPairOf(symbol)) data = { ...data, bars: cleanSpikes(data.bars) };
    } catch (e) {
      // 上市找不到就試上櫃
      if (e instanceof HttpError && /^\d{4,6}[A-Z]?\.TW$/.test(symbol)) {
        data = await fetchYahoo(symbol + 'O', range);
      } else throw e;
    }
    dataStatus.offline = false;
  } catch (e) {
    if (e instanceof NetworkError) {
      dataStatus.offline = true;
      dataStatus.lastError = e.message;
      const mk = marketOf(symbol);
      data = demoChart(symbol, lookupName(symbol) || symbol, mk, range);
      const kind = kindOf(symbol);
      data = { ...data, kind, digits: digitsOf(kind, data.price, kind === 'stock' && isForeign(symbol) ? -1 : undefined), volUnit: kind === 'future' ? '口' : kind === 'fx' || kind === 'rate' ? 'none' : undefined, tradable: !isIndex(symbol) };
      if (isTaifex(symbol) && data.intraday) data = { ...data, intraday: false, bars: demoChart(symbol, data.name, mk, '1mo').bars.slice(-1) };
    } else throw e;
  }
  cache.set(key, data);
  if (data.symbol !== symbol) cache.set(`${data.symbol}|${range}`, data);
  return data;
}

/**
 * 外幣兌台幣：同時取直接報價與「美元/台幣 × 美元腿」的換算值。
 * 人民幣一律用換算值；其他幣別在直接報價明顯偏離換算值時才改用換算值。
 */
async function fetchFxPair(symbol: string, range: string, force: boolean): Promise<ChartData> {
  const p = fxPairOf(symbol)!;
  const name = lookupName(symbol) || symbol;
  const [twd, leg, direct] = await Promise.all([
    fetchChart(USDTWD, range, force),
    fetchChart(p.leg, range, force),
    p.always ? Promise.resolve(null) : fetchYahoo(symbol, range).catch(() => null),
  ]);
  if (twd.demo || leg.demo) throw new NetworkError('離線');
  const synth = synthChart(symbol, name, twd, leg, p);
  const base = direct || twd;
  const kind = 'fx' as const;
  const digits = digitsOf(kind, synth.price);
  if (direct && !fxLooksBroken(direct, synth)) return { ...direct, bars: direct.intraday ? cleanSpikes(direct.bars) : direct.bars };
  return { ...synth, kind, digits, volUnit: 'none', ccy: p.inverse ? p.ccy : 'TWD', market: base.market, currency: base.currency, tradable: false,
    // 只有 1 年以上的區間才算 52 週高低，其餘交給個股頁另外抓的 1 年走勢
    ...(['1y', '5y'].includes(range) && synth.bars.length ? { high52: Math.max(...synth.bars.slice(-252).map((b) => b.high)), low52: Math.min(...synth.bars.slice(-252).map((b) => b.low)) } : {}) };
}

export interface Quote {
  symbol: string;
  name: string;
  price: number;
  prevClose: number;
  change: number;
  changePct: number;
  isOpen: boolean;
  demo: boolean;
  market: ChartData['market'];
  currency: ChartData['currency'];
  tradable: boolean;
  digits?: number;
  /** ETF 或基金：沒有財報 */
  etf?: boolean;
}

export async function fetchQuote(symbol: string, force = false): Promise<Quote> {
  const c = await fetchChart(symbol, '1d', force);
  const change = c.price - c.prevClose;
  return {
    symbol: c.symbol, name: c.name, price: c.price, prevClose: c.prevClose,
    change, changePct: c.prevClose ? (change / c.prevClose) * 100 : 0,
    isOpen: c.isOpen, demo: c.demo, market: c.market, currency: c.currency, tradable: c.tradable, digits: c.digits, etf: isEtf(c.symbol, c.instType),
  };
}

/** 美元兌台幣匯率（1 USD = ? TWD） */
export async function fetchUsdTwd(): Promise<{ rate: number; demo: boolean }> {
  try {
    const c = await fetchYahoo('TWD=X', '1d');
    if (c.price > 10 && c.price < 60) return { rate: c.price, demo: false };
  } catch { /* fallthrough */ }
  return { rate: 32, demo: true };
}

/** 取得 K 線，對於 1d 之外的區間仍會由 cache 補上 */
export function cachedQuote(symbol: string): Quote | undefined {
  const c = cache.get(`${symbol}|1d`);
  if (!c) return undefined;
  const change = c.price - c.prevClose;
  return {
    symbol: c.symbol, name: c.name, price: c.price, prevClose: c.prevClose, change,
    changePct: c.prevClose ? (change / c.prevClose) * 100 : 0, isOpen: c.isOpen, demo: c.demo,
    market: c.market, currency: c.currency, tradable: c.tradable,
  };
}
