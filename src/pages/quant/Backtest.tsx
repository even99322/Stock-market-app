import { useMemo, useState } from 'react';
import { go, Help, Seg, Stat } from '../../components/ui';
import { cls, fmtNum, fmtPct } from '../../lib/format';
import { REASON } from '../../lib/quant/describe';
import type { Report } from '../../lib/quant/report';
import type { Panel } from '../../lib/quant/types';
import { C_BENCH, C_EW, C_MODEL, EquityChart } from './charts';
import { nameOf, StockCell } from './Signal';

const p1 = (v: number) => fmtPct(v, false, 1);
const s1 = (v: number) => fmtPct(v, true, 1);

export function BacktestTab({ report: r, panel: p }: { report: Report; panel: Panel }) {
  const bn = p.bench.symbol.replace('.TW', '');
  const [sid, setSid] = useState(r.segs.some((s) => s.id === 'out') ? 'out' : 'all');
  const seg = r.segs.find((s) => s.id === sid) ?? r.segs[0];
  const [more, setMore] = useState(false);
  const lines = useMemo(() => [
    { name: '模型', color: C_MODEL, values: r.bt.equity }, { name: '股票池平均', color: C_EW, values: r.ew.equity }, { name: bn, color: C_BENCH, values: r.bench },
  ], [r, bn]);
  const closed = useMemo(() => r.bt.trades.filter((t) => t.exit >= 0).sort((a, b) => b.exit - a.exit), [r]);
  const rows: [string, (x: typeof seg.model) => string, string?][] = [
    ['年化報酬', (x) => s1(x.cagr), 'return'], ['累計報酬', (x) => s1(x.total)], ['年化波動', (x) => p1(x.vol), 'vol'],
    ['夏普值', (x) => x.sharpe.toFixed(2), 'sharpe'], ['最大回撤', (x) => p1(x.mdd), 'mdd'],
  ];
  return (
    <div className="q-col">
      <div className="card">
        <div className="card-title">資產曲線 <span className="muted small">{r.dates[0]} ～ {r.dates[r.dates.length - 1]}，起點 1 倍、已扣成本、含股息</span><Help id="backtest" /></div>
        <EquityChart dates={r.dates} lines={lines} split={r.split} />
        <div className="muted small">「股票池平均」是把股票池裡每一檔都買一樣多、每月調整一次。模型的價值在於有沒有贏過它：贏過 {bn} 可能只是因為股票池剛好比較好。</div>
      </div>

      <div className="card">
        <div className="trend-tools">
          <span className="card-title">績效比較 <Help id="overfit" /></span>
          {r.segs.length > 1 && <Seg small value={sid} onChange={setSid} options={r.segs.map((s) => ({ v: s.id as string, label: s.label }))} />}
        </div>
        <div className="muted small">{seg.from.replace(/-/g, '/')} ～ {seg.to.replace(/-/g, '/')}{seg.id === 'in' ? '：挑選內建規則時看過這段資料，成績通常偏好看。' : seg.id === 'out' ? '：挑選內建規則時沒有看過，比較接近真實情況。' : ''}</div>
        <div className="daily-wrap"><table className="sum-table">
          <thead><tr><th /><th><i className="q-key" style={{ background: C_MODEL }} />模型</th><th><i className="q-key" style={{ background: C_EW }} />股票池平均</th><th><i className="q-key" style={{ background: C_BENCH }} />{bn}</th></tr></thead>
          <tbody>
            {rows.map(([n, f, h]) => <tr key={n}><td>{n}{h && <> <Help id={h} /></>}</td><td><b>{f(seg.model)}</b></td><td>{f(seg.ew)}</td><td>{f(seg.bench)}</td></tr>)}
            <tr><td>模型年化領先</td><td>—</td><td className={cls(seg.model.cagr - seg.ew.cagr)}>{s1(seg.model.cagr - seg.ew.cagr)}</td><td className={cls(seg.model.cagr - seg.bench.cagr)}>{s1(seg.model.cagr - seg.bench.cagr)}</td></tr>
            <tr><td>模型贏的月份</td><td>—</td><td>{fmtPct(seg.vsEw.win, false, 0)}</td><td>{fmtPct(seg.vsBench.win, false, 0)}</td></tr>
          </tbody>
        </table></div>
      </div>

      <div className="card">
        <div className="card-title">每年報酬</div>
        <div className="daily-wrap"><table className="sum-table">
          <thead><tr><th>年度</th><th>模型</th><th>股票池</th><th>{bn}</th><th>領先股票池</th></tr></thead>
          <tbody>{[...r.years].reverse().map((y) => (
            <tr key={y.y}><td>{y.y}{y.y === r.dates[r.dates.length - 1].slice(0, 4) && <span className="muted small"> 至今</span>}</td>
              <td className={cls(y.model)}>{s1(y.model)}</td><td className={cls(y.ew)}>{s1(y.ew)}</td><td className={cls(y.bench)}>{s1(y.bench)}</td><td className={cls(y.model - y.ew)}>{s1(y.model - y.ew)}</td></tr>
          ))}</tbody>
        </table></div>
      </div>

      <div className="card">
        <div className="card-title">交易統計 <Help id="turnover" /></div>
        <div className="stats">
          <Stat label="已結束的交易" value={`${fmtNum(r.trades.n)} 筆`} />
          <Stat label="賺錢的比例" value={fmtPct(r.trades.win, false, 0)} />
          <Stat label="賺錢時平均" value={s1(r.trades.avgWin)} className="up" />
          <Stat label="賠錢時平均" value={s1(r.trades.avgLoss)} className="down" />
          <Stat label="平均持有" value={`${Math.round(r.trades.days)} 個交易日`} />
          <Stat label="一年換手" value={`${r.turn.turnover.toFixed(1)} 次`} />
          <Stat label="一年成本" value={fmtPct(r.turn.costPct, false, 1)} help="fees" />
        </div>
        <div className="daily-wrap"><table className="sum-table q-click">
          <thead><tr><th>股票</th><th>買進</th><th>賣出</th><th>報酬</th><th>賣出原因</th></tr></thead>
          <tbody>{closed.slice(0, more ? 200 : 12).map((t, k) => (
            <tr key={k} onClick={() => go('stock', p.syms[t.i])}><td><StockCell name={nameOf(p, t.i)} symbol={p.syms[t.i]} /></td><td>{p.dates[t.entry].slice(2).replace(/-/g, '/')}</td><td>{p.dates[t.exit].slice(2).replace(/-/g, '/')}</td>
              <td className={cls(t.ret)}>{s1(t.ret)}</td><td>{REASON[t.reason]}</td></tr>
          ))}</tbody>
        </table></div>
        {closed.length > 12 && <button className="btn sm ghost" onClick={() => setMore(!more)}>{more ? '收合' : `顯示更多（最近 ${Math.min(200, closed.length)} 筆）`}</button>}
      </div>
    </div>
  );
}
