// 模型名單 → 模擬帳戶要買賣的股數
import { calcFees } from '../fees';
import type { Account, Settings, Side } from '../types';
import type { QMarket } from './types';

export const QUANT_NOTE = '量化模型';

/**
 * 目前持股中，由模型買進而且還沒賣掉的股數。
 * 自己另外買的同一檔股票分開計算，模型換股時不會賣到；如果已經手動賣掉，以實際持股為上限。
 */
export function modelHoldings(acc: Account, market: QMarket): Record<string, number> {
  const q: Record<string, number> = {};
  for (const t of acc.trades) if (t.market === market && t.note?.startsWith(QUANT_NOTE)) q[t.symbol] = (q[t.symbol] ?? 0) + (t.side === 'buy' ? t.qty : -t.qty);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(q)) { const n = Math.min(v, acc.positions[k]?.qty ?? 0); if (n > 0) out[k] = n; }
  return out;
}

export interface OrderRow { symbol: string; name: string; price: number; have: number; want: number; side: Side; qty: number }

/** 目標股數 = 總金額 × 比重 ÷ 現價（整股，預留手續費）；和現有股數差距在 10% 以內就不動 */
export function planOrders(acc: Account, market: QMarket, targets: { symbol: string; name: string; w: number }[], old: Record<string, number>, price: Record<string, number>, budget: number, s: Settings) {
  const rows: OrderRow[] = [], skipped: string[] = [];
  let buyNet = 0, sellNet = 0, costs = 0;
  const add = (symbol: string, name: string, want: number) => {
    const px = price[symbol], have = old[symbol] ?? 0;
    let d = want - have;
    if (have && want && Math.abs(d) < have * 0.1) d = 0;
    const side: Side = d >= 0 ? 'buy' : 'sell', qty = Math.abs(d);
    if (qty) {
      const f = calcFees(market, symbol, side, qty, px, s);
      costs += f.fee + f.tax;
      if (side === 'buy') buyNet += f.net; else sellNet += f.net;
    }
    rows.push({ symbol, name, price: px, have, want: d ? want : have, side, qty });
  };
  for (const t of targets) {
    const px = price[t.symbol];
    if (!(px > 0)) { skipped.push(t.name); continue; }
    const gross = budget * t.w;
    let want = Math.max(0, Math.floor(gross / px));
    while (want > 0 && calcFees(market, t.symbol, 'buy', want, px, s).net > gross) want--;
    if (!want && t.w > 0) skipped.push(t.name);
    add(t.symbol, t.name, want);
  }
  const set = new Set(targets.map((t) => t.symbol));
  for (const x of Object.keys(old)) if (!set.has(x) && price[x] > 0) add(x, acc.positions[x]?.name ?? x, 0);
  return { rows, skipped, buyNet, sellNet, costs };
}
