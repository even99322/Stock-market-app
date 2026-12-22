// 把模型名單轉成模擬帳戶的買賣單
import { useEffect, useMemo, useState } from 'react';
import { Modal, Spinner, useUi } from '../../components/ui';
import { availableCash, availableQty, curOf, executeTrade } from '../../lib/engine';
import { fmtMoney, fmtNum, fmtPrice } from '../../lib/format';
import { fetchQuote, type Quote } from '../../lib/market';
import { modelHoldings, planOrders, QUANT_NOTE } from '../../lib/quant/orders';
import type { QMarket } from '../../lib/quant/types';
import { store, useApp } from '../../lib/store';
import { StockCell } from './Signal';

export interface Target { symbol: string; name: string; w: number }

export function OrderModal({ market, targets, onClose }: { market: QMarket; targets: Target[]; onClose: () => void }) {
  const app = useApp();
  const { toast } = useUi();
  const acc = app.account, cur = curOf(market), s = app.settings;
  // 只賣「之前由模型買進、這次不在名單上」的股票；自己買的持股不會動
  const old = useMemo(() => modelHoldings(acc, market), []);
  const oldN = Object.keys(old).length; // eslint-disable-line
  const syms = useMemo(() => [...new Set([...targets.map((t) => t.symbol), ...Object.keys(old)])], [targets, old]);
  const [q, setQ] = useState<Record<string, Quote> | null>(null);
  const [err, setErr] = useState('');
  const cash = availableCash(acc, cur, s);
  const [amt, setAmt] = useState('');
  useEffect(() => {
    let on = true;
    Promise.all(syms.map((x) => fetchQuote(x))).then((r) => {
      if (!on) return;
      const m = Object.fromEntries(r.map((x, i) => [syms[i], x]));
      setQ(m);
      const mine = Object.entries(old).reduce((a, [x, n]) => a + n * m[x].price, 0);
      setAmt(String(Math.floor(cash * 0.995 + mine)));
    }).catch((e) => on && setErr(e instanceof Error ? e.message : String(e)));
    return () => { on = false; };
  }, []); // eslint-disable-line
  const budget = parseFloat(amt) || 0;
  const plan = useMemo(() => (q ? planOrders(acc, market, targets, old, Object.fromEntries(Object.entries(q).map(([k, v]) => [k, v.price])), budget, s) : null), [q, budget, acc, targets, old, market, s]);
  const demo = q && Object.values(q).some((x) => x.demo), open = q && Object.values(q).some((x) => x.isOpen);

  const submit = () => {
    if (!plan || !q) return;
    try {
      let a = store.get().account, n = 0;
      for (const o of [...plan.rows].sort((x, y) => (x.side === y.side ? 0 : x.side === 'sell' ? -1 : 1))) {
        if (!o.qty) continue;
        const qty = o.side === 'sell' ? Math.min(o.qty, availableQty(a, o.symbol)) : o.qty;
        if (qty <= 0) continue;
        a = executeTrade(a, { symbol: o.symbol, name: o.name, market, side: o.side, qty, price: o.price, note: QUANT_NOTE + (open ? '' : '・盤後以最後成交價') }, s);
        n++;
      }
      store.update((st) => ({ ...st, account: a }));
      toast(`已在模擬帳戶成交 ${n} 筆`);
      onClose();
    } catch (e: any) { toast(e.message, 'err'); }
  };

  return (
    <Modal title="依模型名單下單（模擬帳戶）" onClose={onClose}>
      <div className="q-col">
        {err ? <div className="callout warn">取得報價失敗：{err}</div> : !q || !plan ? <div className="row gap"><Spinner />取得最新報價…</div> : (
          <>
            <label className="field"><span>投入這個模型的總金額（{cur}）</span>
              <input type="number" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
            <div className="muted small">可用現金 {fmtMoney(cash, cur)}{oldN ? `，加上模型先前買進的 ${oldN} 檔持股` : ''}。{market === 'TW' ? '以零股計算，' : ''}你自己買的股票不會被賣掉。</div>
            <div className="daily-wrap"><table className="sum-table">
              <thead><tr><th>股票</th><th>現價</th><th>目前</th><th>目標</th><th>動作</th></tr></thead>
              <tbody>{plan.rows.map((o) => (
                <tr key={o.symbol}><td><StockCell name={o.name} symbol={o.symbol} /></td><td>{fmtPrice(o.price, market)}</td><td>{fmtNum(o.have)}</td><td>{fmtNum(o.want)}</td>
                  <td>{o.qty ? <span className={`tag ${o.side}`}>{o.side === 'buy' ? '買' : '賣'} {fmtNum(o.qty)}</span> : <span className="muted">不動</span>}</td></tr>
              ))}</tbody>
            </table></div>
            <div className="kv small">
              <span>買進金額（含手續費）</span><b>{fmtMoney(plan.buyNet, cur)}</b>
              <span>賣出入帳（扣稅費）</span><b>{fmtMoney(plan.sellNet, cur)}</b>
              <span>手續費與稅</span><b>{fmtMoney(plan.costs, cur)}</b>
            </div>
            {plan.skipped.length > 0 && <div className="note warn">金額太小，買不到 1 股：{plan.skipped.join('、')}</div>}
            {demo && <div className="note warn">目前是離線的示範報價，不能用來下單。</div>}
            {!open && !demo && <div className="note">現在不是交易時間，會用最後成交價成交；模型回測用的是隔天開盤價，兩者會有差異。</div>}
            {plan.buyNet > cash + plan.sellNet + 1 && <div className="note warn">金額超過可用現金，請調低。</div>}
            <button className="btn block" disabled={!!demo || !plan.rows.some((o) => o.qty) || plan.buyNet > cash + plan.sellNet + 1} onClick={submit}>確認下單</button>
          </>
        )}
      </div>
    </Modal>
  );
}
