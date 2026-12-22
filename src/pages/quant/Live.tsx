import { useMemo, useState } from 'react';
import { go, Help, Modal, Seg, Stat, useUi } from '../../components/ui';
import { cls, fmtMoney, fmtPct } from '../../lib/format';
import { curOf } from '../../lib/engine';
import { describe, REASON } from '../../lib/quant/describe';
import { decidedInTime, liveResult, nextSignalDate, type LiveModel } from '../../lib/quant/live';
import { excess, perf } from '../../lib/quant/metrics';
import { addLive, configOf, getRun, incomplete, isDefault, liveModels, removeLive, stopLive } from '../../lib/quant/session';
import type { Panel, QMarket } from '../../lib/quant/types';
import { useApp } from '../../lib/store';
import { C_BENCH, C_EW, C_MODEL, EquityChart } from './charts';
import { OrderModal, type Target } from './Orders';
import { nameOf, StockCell } from './Signal';

export function StartLiveModal({ mk, onClose, onDone }: { mk: QMarket; onClose: () => void; onDone: () => void }) {
  const cfg = configOf(mk);
  const [name, setName] = useState(isDefault(mk) ? '內建模型' : '我的模型');
  return (
    <Modal title="開始模擬上線" onClose={onClose}>
      <div className="q-col">
        <p>從下一個交易日開盤起，用虛擬資金 {fmtMoney(cfg.capital, curOf(mk))} 照下面的規則買賣：</p>
        <div className="callout">{describe(cfg)}</div>
        <p className="muted small">開始後規則就固定，不能再改；想換參數就另外開一個。這樣之後的成績才是真正「沒看過」的資料。它和你的模擬帳戶分開計算，不會動到你的現金。</p>
        <label className="field"><span>名稱</span><input value={name} maxLength={20} onChange={(e) => setName(e.target.value)} /></label>
        {incomplete(getRun(mk).loaded) && <div className="note warn">這次有太多股票沒更新成功，名單可能不對。請先按「更新」，資料完整後再開始。</div>}
        <button className="btn block" disabled={!name.trim() || incomplete(getRun(mk).loaded)} onClick={() => { if (addLive(mk, name.trim())) onDone(); }}>開始</button>
      </div>
    </Modal>
  );
}

export function LiveTab({ mk, panel }: { mk: QMarket; panel: Panel }) {
  const app = useApp();
  const list = liveModels(mk, app);
  const [start, setStart] = useState(false);
  return (
    <div className="q-col">
      <div className="card">
        <div className="card-title">模擬上線 <Help id="forward" /></div>
        <div className="muted small">回測再漂亮，看的都是過去。模擬上線把規則凍結，只用之後才出現的行情計分，是判斷模型有沒有用最乾淨的方法。只要打開程式就會自動補上換股紀錄。</div>
        <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setStart(true)}>用目前設定開一個新的</button>
      </div>
      {list.map((m) => <LiveCard key={m.id} m={m} p={panel} />)}
      {!list.length && <div className="card"><div className="muted">還沒有上線中的模型。</div></div>}
      {start && <StartLiveModal mk={mk} onClose={() => setStart(false)} onDone={() => setStart(false)} />}
    </div>
  );
}

function LiveCard({ m, p }: { m: LiveModel; p: Panel }) {
  const { toast } = useUi();
  const [view, setView] = useState<'hold' | 'log' | 'trades'>('hold');
  const [order, setOrder] = useState<Target[] | null>(null);
  const r = useMemo(() => liveResult(p, m), [p, m]);
  const cur = curOf(m.cfg.market), n = r.dates.length - 1;
  const pm = perf(r.bt.equity), pe = perf(r.ew.equity), pb = perf(r.bench);
  const lines = useMemo(() => [
    { name: '模型', color: C_MODEL, values: r.bt.equity }, { name: '股票池平均', color: C_EW, values: r.ew.equity }, { name: p.bench.symbol.replace('.TW', ''), color: C_BENCH, values: r.bench },
  ], [r, p]);
  const last = m.log[m.log.length - 1], at = new Map(p.syms.map((s, i) => [s, i]));
  const nm = (s: string) => { const i = at.get(s); return i == null ? s : nameOf(p, i); };
  const execOf = (d: string) => { const i = p.dates.findIndex((x) => x > d); return i < 0 ? null : p.dates[i]; };
  const waiting = !m.stopped && execOf(last.d) == null;
  const months = excess(r.dates, r.bt.equity, r.ew.equity);
  return (
    <div className="card">
      <div className="card-title">{m.name}<span className="muted small">{m.d0.replace(/-/g, '/')} 開始{m.stopped ? `・${m.stopped.replace(/-/g, '/')} 停止` : ''}</span></div>
      <div className="muted small">{describe(m.cfg)}</div>
      {n < 1 ? <div className="callout tip">已選好第一批股票，等下一個交易日開盤買進。之後打開程式就會看到績效。</div> : (
        <>
          <div className="stats">
            <Stat label="目前資產" value={fmtMoney(r.bt.equity[n], cur)} />
            <Stat label="模型報酬" value={fmtPct(pm.total)} className={cls(pm.total)} />
            <Stat label="股票池平均" value={fmtPct(pe.total)} className={cls(pe.total)} />
            <Stat label={p.bench.symbol.replace('.TW', '')} value={fmtPct(pb.total)} className={cls(pb.total)} />
            <Stat label="最大回撤" value={fmtPct(pm.mdd, false, 1)} help="mdd" />
          </div>
          {n >= 5 && <EquityChart dates={r.dates} lines={lines} height={170} ddHeight={60} />}
          <div className="muted small">{n < 250 ? `目前只有 ${n} 個交易日。選股模型的優勢通常很小，至少要一、兩年才看得出差別，短期輸贏多半是運氣。` : `已經 ${n} 個交易日，把每個月的差距平均後換算成一年，比股票池平均${months.ann >= 0 ? '多' : '少'}賺 ${fmtPct(Math.abs(months.ann), false, 1)}（t 值 ${months.t.toFixed(1)}，大於 2 才算明顯）。`}</div>
        </>
      )}
      <Seg small value={view} onChange={setView} options={[{ v: 'hold', label: '持股' }, { v: 'log', label: `換股紀錄 ${m.log.length}` }, { v: 'trades', label: '已結束交易' }]} />
      {view === 'hold' && (
        <div className="daily-wrap"><table className="sum-table q-click">
          <thead><tr><th>股票</th><th>比重</th><th>報酬</th></tr></thead>
          <tbody>{(r.bt.holdings.length ? r.bt.holdings.map((h) => ({ s: p.syms[h.i], w: h.w, ret: r.bt.trades.find((t) => t.exit < 0 && t.i === h.i)?.ret })) : last.p.map(([s, w]) => ({ s, w: w * last.e, ret: undefined as number | undefined }))).map((h) => (
            <tr key={h.s} onClick={() => go('stock', h.s)}><td><StockCell name={nm(h.s)} symbol={h.s} /></td><td>{fmtPct(h.w, false, 0)}</td><td className={cls(h.ret)}>{h.ret == null ? '等待買進' : fmtPct(h.ret, true, 1)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {view === 'log' && (
        <div className="q-log">{[...m.log].reverse().map((l, k, a) => {
          const prev = a[k + 1]?.p.map((x) => x[0]) ?? [], now = l.p.map((x) => x[0]), ex = execOf(l.d);
          const inn = now.filter((x) => !prev.includes(x)), out = prev.filter((x) => !now.includes(x));
          return (
            <div key={l.d}>
              <div><b>{l.d.replace(/-/g, '/')}</b> <span className="muted small">{ex ? `${+ex.slice(5, 7)}/${+ex.slice(8)} 開盤執行` : '等下一個交易日開盤'}{decidedInTime(m.cfg.market, ex, l.at) ? '・開盤前就算好' : '・事後補算'}</span></div>
              <div className="small">買進：{inn.map(nm).join('、') || '無'}</div>
              {prev.length > 0 && <div className="small">賣出：{out.map(nm).join('、') || '無'}</div>}
            </div>
          );
        })}</div>
      )}
      {view === 'trades' && (
        <div className="daily-wrap"><table className="sum-table">
          <thead><tr><th>股票</th><th>買進</th><th>賣出</th><th>報酬</th><th>原因</th></tr></thead>
          <tbody>{r.bt.trades.filter((t) => t.exit >= 0).reverse().map((t, k) => (
            <tr key={k}><td><StockCell name={nameOf(p, t.i)} symbol={p.syms[t.i]} /></td><td>{p.dates[t.entry].slice(5).replace('-', '/')}</td><td>{p.dates[t.exit].slice(5).replace('-', '/')}</td><td className={cls(t.ret)}>{fmtPct(t.ret, true, 1)}</td><td>{REASON[t.reason]}</td></tr>
          ))}</tbody>
        </table>{!r.bt.trades.some((t) => t.exit >= 0) && <div className="muted small pad">還沒有賣出過。</div>}</div>
      )}
      {r.missing.length > 0 && <div className="note warn">找不到這些股票的行情：{r.missing.join('、')}</div>}
      <div className="row gap wrap">
        {!m.stopped && <button className="btn sm" onClick={() => setOrder(last.p.map(([s, w]) => ({ symbol: s, name: nm(s), w: w * last.e })))}>{waiting ? '照新名單下單到模擬帳戶' : '把模擬帳戶調成這份名單'}</button>}
        <span className="grow" />
        {!m.stopped && <button className="btn sm ghost" onClick={() => { if (confirm(`停止「${m.name}」？停止後會保留紀錄，但不再更新。`)) { stopLive(m.id); toast('已停止', 'info'); } }}>停止</button>}
        <button className="btn sm ghost danger" onClick={() => { if (confirm(`刪除「${m.name}」和它的所有紀錄？無法復原。`)) { removeLive(m.id); toast('已刪除', 'info'); } }}>刪除</button>
      </div>
      {!m.stopped && <div className="muted small">下次換股訊號約在 {nextSignalDate(m.cfg, p.dates[p.dates.length - 1]).replace(/-/g, '/')} 收盤後。</div>}
      {order && <OrderModal market={m.cfg.market} targets={order} onClose={() => setOrder(null)} />}
    </div>
  );
}
