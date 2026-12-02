// 台股大盤籌碼：三大法人買賣金額、融資融券、期貨法人未平倉、選擇權 P/C 比
import { getJSON } from './http';
import { finmindHeaders } from './twmarket';

/** 單位：億元 */
export interface MktInstDay { date: string; foreign: number; trust: number; dealer: number; total: number }
/** 融資餘額（億元、張）、融券餘額（張） */
export interface MktMarginDay { date: string; money: number; moneyChg: number; lots: number; short: number; shortChg: number }
/** 台指期（大台）各法人未平倉淨口數（多單−空單）與當日淨交易口數 */
export interface FutOiDay { date: string; foreign: number; trust: number; dealer: number; foreignTrade: number }
/** 選擇權 P/C 比（%）：成交量、未平倉 */
export interface PcrDay { date: string; vol: number; oi: number }

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const fm = (ds: string, start: string, id = '') =>
  getJSON<any>(`https://api.finmindtrade.com/api/v4/data?dataset=${ds}&start_date=${start}${id ? `&data_id=${id}` : ''}`, finmindHeaders())
    .then((d) => { if (d?.status && d.status !== 200) throw new Error(`FinMind：${d.msg}`); return d?.data || []; });

export function parseMktInst(rows: any[]): MktInstDay[] {
  const by: Record<string, MktInstDay> = {};
  for (const r of rows || []) {
    if (!r?.date || !r.name || r.name === 'total') continue;
    const d = (by[r.date] ||= { date: r.date, foreign: 0, trust: 0, dealer: 0, total: 0 });
    const net = ((+r.buy || 0) - (+r.sell || 0)) / 1e8;
    if (/^Foreign/.test(r.name)) d.foreign += net;
    else if (r.name === 'Investment_Trust') d.trust += net;
    else if (/^Dealer/.test(r.name)) d.dealer += net;
    else continue;
    d.total += net;
  }
  return Object.values(by).sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function parseMktMargin(rows: any[]): MktMarginDay[] {
  const by: Record<string, Partial<MktMarginDay> & { date: string }> = {};
  for (const r of rows || []) {
    if (!r?.date) continue;
    const d = (by[r.date] ||= { date: r.date });
    if (r.name === 'MarginPurchaseMoney') { d.money = (+r.TodayBalance || 0) / 1e8; d.moneyChg = ((+r.TodayBalance || 0) - (+r.YesBalance || 0)) / 1e8; }
    else if (r.name === 'MarginPurchase') d.lots = +r.TodayBalance || 0;
    else if (r.name === 'ShortSale') { d.short = +r.TodayBalance || 0; d.shortChg = (+r.TodayBalance || 0) - (+r.YesBalance || 0); }
  }
  return Object.values(by).filter((d) => d.money != null)
    .map((d) => ({ date: d.date, money: d.money!, moneyChg: d.moneyChg ?? 0, lots: d.lots ?? 0, short: d.short ?? 0, shortChg: d.shortChg ?? 0 }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function parseFutOi(rows: any[]): FutOiDay[] {
  const by: Record<string, FutOiDay> = {};
  for (const r of rows || []) {
    if (!r?.date || r.futures_id && r.futures_id !== 'TX') continue;
    const who = String(r.institutional_investors || '');
    const d = (by[r.date] ||= { date: r.date, foreign: 0, trust: 0, dealer: 0, foreignTrade: 0 });
    const net = (+r.long_open_interest_balance_volume || 0) - (+r.short_open_interest_balance_volume || 0);
    if (who.includes('外資')) { d.foreign = net; d.foreignTrade = (+r.long_deal_volume || 0) - (+r.short_deal_volume || 0); }
    else if (who.includes('投信')) d.trust = net;
    else if (who.includes('自營')) d.dealer = net;
  }
  return Object.values(by).sort((a, b) => (a.date < b.date ? -1 : 1));
}

const num = (v: any) => parseFloat(String(v ?? '').replace(/[,%\s]/g, ''));
export function parsePcr(rows: any[]): PcrDay[] {
  return (rows || [])
    .filter((r) => /^\d{8}$/.test(String(r?.Date || '')))
    .map((r) => {
      const d = String(r.Date);
      return { date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, vol: num(r['PutCallVolumeRatio%']), oi: num(r['PutCallOIRatio%']) };
    })
    .filter((x) => Number.isFinite(x.oi))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

const cache = new Map<string, { at: number; p: Promise<any> }>();
function cached<T>(key: string, fn: () => Promise<T>, ttl = 60 * 60_000): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.p;
  const p = fn();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}

export const fetchMktInst = () => cached('mi', async () => parseMktInst(await fm('TaiwanStockTotalInstitutionalInvestors', daysAgo(190))));
export const fetchMktMargin = () => cached('mm', async () => parseMktMargin(await fm('TaiwanStockTotalMarginPurchaseShortSale', daysAgo(190))));
export const fetchFutOi = () => cached('fo', async () => parseFutOi(await fm('TaiwanFuturesInstitutionalInvestors', daysAgo(190), 'TX')));
/** 期交所 OpenAPI 只提供最近約一個月 */
export const fetchPcr = () => cached('pcr', async () => parsePcr(await getJSON<any[]>('https://openapi.taifex.com.tw/v1/PutCallRatio')));
