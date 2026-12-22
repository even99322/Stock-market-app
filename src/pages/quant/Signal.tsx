import { useState } from 'react';
import { go, Help, Seg, useUi } from '../../components/ui';
import { cls, fmtPct, fmtPrice } from '../../lib/format';
import { factorDef, factorValue } from '../../lib/quant/factors';
import { lookupName } from '../../lib/names';
import { nextSignalDate } from '../../lib/quant/live';
import type { RankView, Report } from '../../lib/quant/report';
import type { Run } from '../../lib/quant/session';
import type { Panel } from '../../lib/quant/types';
import { ScoreBar } from './charts';
import { OrderModal, type Target } from './Orders';
import { StartLiveModal } from './Live';

export const nameOf = (p: Panel, i: number) => p.names[i] || p.syms[i];
/** 名稱＋代號；手機上分兩行，太長就截斷 */
export const StockCell = ({ name, symbol }: { name: string; symbol: string }) => <div className="q-cell"><b>{name}</b><span>{symbol.replace(/\.TWO?$/, '')}</span></div>;
const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;

export function SignalTab({ run, report, rank, panel: p, onTab }: { run: Run; report: Report; rank: RankView; panel: Panel; onTab: (t: 'live') => void }) {
  const { bt, cfg } = report;
  const { toast } = useUi();
  const [view, setView] = useState<'rank' | 'hold'>('hold');
  const [all, setAll] = useState(false);
  const [order, setOrder] = useState<Target[] | null>(null);
  const [starting, setStarting] = useState(false);
  const last = bt.rebs[bt.rebs.length - 1];
  const pending = last && last.exec < 0 ? last : null;
  const held = new Set(bt.holdings.map((h) => h.i));
  const picks = new Set(pending?.picks.map((x) => x.i));
  const buys = pending ? pending.picks.filter((x) => !held.has(x.i)) : [], sells = pending ? bt.holdings.filter((h) => !picks.has(h.i)) : [];
  const rk = new Map(rank.rows.map((r) => [r.i, r.rank]));
  const next = nextSignalDate(cfg, p.dates[p.dates.length - 1]);
  const names = (l: { i: number }[]) => l.map((x) => nameOf(p, x.i)).join('、');
  // 今天才開始照做：不管之前的持股，直接買目前的前幾名
  const fresh = rank.rows.slice(0, cfg.hold);
  const targetsOf = (l: { i: number; w: number }[]): Target[] => l.map((x) => ({ symbol: p.syms[x.i], name: nameOf(p, x.i), w: x.w * rank.exposure }));

  return (
    <div className="q-col">
      {pending ? (
        <div className="card q-new">
          <div className="card-title">新的換股訊號 <span className="muted small">{p.dates[pending.t]} 收盤算出，下一個交易日開盤執行</span></div>
          <div className="q-bs"><span className="tag buy">買進 {buys.length}</span><span>{buys.length ? names(buys) : '沒有'}</span></div>
          <div className="q-bs"><span className="tag sell">賣出 {sells.length}</span><span>{sells.length ? names(sells) : '沒有'}</span></div>
          <div className="q-bs"><span className="tag">續抱 {pending.picks.length - buys.length}</span><span>{names(pending.picks.filter((x) => held.has(x.i))) || '沒有'}</span></div>
          {pending.exposure < 1 && <div className="note warn">大盤濾網觸發：總持股降到 {Math.round(pending.exposure * 100)}%，其餘保留現金。</div>}
        </div>
      ) : last && (
        <div className="card">
          <div className="card-title">目前不用換股</div>
          <div className="muted">上次換股是 {md(p.dates[last.t])} 收盤選股、{md(p.dates[last.exec])} 開盤買賣；下次訊號約在 <b className="q-em">{next.replace(/-/g, '/')}</b> 收盤後出現。中間這段時間照規則不動作，排行變動只供參考。</div>
        </div>
      )}

      <div className="card">
        <div className="trend-tools">
          <Seg small value={view} onChange={setView} options={[{ v: 'hold', label: `模型持股 ${bt.holdings.length}` }, { v: 'rank', label: '最新排行' }]} />
          <span className="muted small">{p.dates[rank.t]} 收盤<Help id="factor" /></span>
        </div>
        {view === 'hold' ? (
          <div className="daily-wrap">
            <table className="sum-table q-click">
              <thead><tr><th>股票</th><th>買進日</th><th>報酬</th><th>比重</th><th>名次</th></tr></thead>
              <tbody>{bt.holdings.map((h) => {
                const tr = bt.trades.find((t) => t.exit < 0 && t.i === h.i);
                const r = rk.get(h.i);
                return (
                  <tr key={h.i} onClick={() => go('stock', p.syms[h.i])}>
                    <td><StockCell name={nameOf(p, h.i)} symbol={p.syms[h.i]} /></td>
                    <td>{p.dates[h.entry].slice(2).replace(/-/g, '/')}</td>
                    <td className={cls(tr?.ret)}>{fmtPct(tr?.ret, true, 1)}</td>
                    <td>{fmtPct(h.w, false, 0)}</td>
                    <td>{r ? r : '池外'}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            {!bt.holdings.length && <div className="muted pad">目前沒有持股。</div>}
          </div>
        ) : (
          <>
            <div className="muted small">如果今天就重新選股的結果，點一下股票看分數怎麼來的。{cfg.buffer > 0 ? `「候補」是分數夠高，但目前持股都還在前 ${Math.floor(cfg.hold * (1 + cfg.buffer))} 名內、沒有空位的股票。` : ''}</div>
            <div className="q-rank">
              {(all ? rank.rows : rank.rows.slice(0, Math.max(15, Math.ceil(cfg.hold * (1 + cfg.buffer))))).map((r) => <Row key={r.i} r={r} rank={rank} p={p} hold={cfg.hold} />)}
            </div>
            {rank.rows.length > 15 && <button className="btn sm ghost" onClick={() => setAll(!all)}>{all ? '收合' : `顯示股票池全部 ${rank.rows.length} 檔`}</button>}
          </>
        )}
      </div>

      <div className="card">
        <div className="card-title">開始使用這個模型</div>
        <div className="q-act">
          <div>
            <b>模擬上線</b>
            <p className="muted small">把目前設定凍結，從今天起用真實行情往後驗證，換股由程式自動記錄。<Help id="forward" /></p>
            <button className="btn" onClick={() => setStarting(true)}>從今天開始模擬上線</button>
          </div>
          <div>
            <b>下單到模擬帳戶</b>
            <p className="muted small">用你的模擬帳戶現金，照最新排行前 {cfg.hold} 名的比重一次買進。</p>
            <button className="btn ghost" onClick={() => setOrder(targetsOf(fresh.map((r) => ({ i: r.i, w: 1 / cfg.hold }))))}>試算要買幾股</button>
          </div>
        </div>
      </div>
      {order && <OrderModal market={report.market} targets={order} onClose={() => setOrder(null)} />}
      {starting && <StartLiveModal mk={report.market} onClose={() => setStarting(false)} onDone={() => { setStarting(false); toast('已開始模擬上線'); onTab('live'); }} />}
      {run.loaded!.failed.length > 0 && <div className="note warn">有 {run.loaded!.failed.length} 檔股票這次沒更新成功（暫時沿用舊價格或不列入），排行可能不完整：{run.loaded!.failed.slice(0, 8).map((x) => lookupName(x) || x).join('、')}{run.loaded!.failed.length > 8 ? '…' : ''}</div>}
    </div>
  );
}

function Row({ r, rank, p, hold }: { r: RankView['rows'][number]; rank: RankView; p: Panel; hold: number }) {
  const [open, setOpen] = useState(false);
  const st = r.held ? (r.pick ? { t: '持有', c: 'hold' } : { t: '持有，已退步', c: 'sell' }) : r.pick ? { t: '可買進', c: 'buy' } : r.rank <= hold ? { t: '候補', c: '' } : null;
  return (
    <div className={`q-row ${open ? 'open' : ''} ${r.pick ? 'pick' : ''}`}>
      <button className="q-row-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="rank">{r.rank}</span>
        <span className="q-name"><b>{nameOf(p, r.i)}</b><span className="muted small">{p.syms[r.i].replace(/\.TWO?$/, '')}</span></span>
        <span className="q-fcols">{rank.ids.slice(0, 4).map((id) => { const v = factorValue(p, id, r.i, rank.t); return <span key={id}><small>{factorDef(id).name}</small>{Number.isFinite(v) ? factorDef(id).show(v) : '—'}</span>; })}</span>
        <ScoreBar v={r.score} w={64} />
        <span className="num q-score">{r.score > 0 ? '+' : ''}{r.score.toFixed(2)}</span>
        <span className="q-st">{st && <span className={`tag ${st.c}`}>{st.t}</span>}</span>
      </button>
      {open && (
        <div className="q-parts">
          {rank.ids.map((id, k) => {
            const v = factorValue(p, id, r.i, rank.t), f = factorDef(id), w = rank.weights[id] ?? 0;
            return (
              <div key={id}><span>{f.name}<small className="muted"> 權重 {fmtPct(w, false, 0)}</small></span><ScoreBar v={r.parts[k]} /><span className="num">{Number.isFinite(v) ? f.show(v) : '沒有資料（算中間）'}</span></div>
            );
          })}
          <div className="row gap wrap"><span className="muted small grow">收盤 {fmtPrice(p.raw[r.i][rank.t], p.market)}</span>
            <button className="btn sm ghost" onClick={() => go('stock', p.syms[r.i])}>看走勢</button>
            <button className="btn sm ghost" onClick={() => go('company', p.syms[r.i])}>看公司</button></div>
        </div>
      )}
    </div>
  );
}
