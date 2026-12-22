import { useState, type ReactNode } from 'react';
import { go, Help, Seg } from '../../components/ui';
import { curOf } from '../../lib/engine';
import { fmtPct } from '../../lib/format';
import { DEFAULTS, defaultFrom, FROMS, POOLS } from '../../lib/quant/defaults';
import { describe } from '../../lib/quant/describe';
import { FACTORS } from '../../lib/quant/factors';
import { runModel, saveConfig } from '../../lib/quant/session';
import type { FactorId, QMarket, QuantConfig } from '../../lib/quant/types';

function F({ label, help, note, children }: { label: string; help?: string; note?: ReactNode; children: ReactNode }) {
  return <div className="q-field"><div className="q-label">{label}{help && <Help id={help} />}</div>{children}{note && <div className="muted small">{note}</div>}</div>;
}
/** 數字選項的分段按鈕 */
function Num({ v, opts, on, fmt = String }: { v: number; opts: number[]; on: (x: number) => void; fmt?: (x: number) => string }) {
  const all = opts.includes(v) ? opts : [...opts, v].sort((a, b) => a - b);
  return <Seg small value={String(v)} onChange={(x) => on(+x)} options={all.map((o) => ({ v: String(o), label: fmt(o) }))} />;
}

export function ParamsTab({ mk, cfg, from, onApply }: { mk: QMarket; cfg: QuantConfig; from: string; onApply: () => void }) {
  const [d, setD] = useState<QuantConfig>(cfg);
  const [f, setF] = useState(from);
  const set = (p: Partial<QuantConfig>) => setD((x) => ({ ...x, ...p }));
  const w = (id: FactorId, v: number) => setD((x) => { const n = { ...x.weights }; if (v) n[id] = v; else delete n[id]; return { ...x, weights: n }; });
  const dirty = JSON.stringify(d) !== JSON.stringify(cfg) || f !== from;
  const none = !Object.values(d.weights).some(Boolean);
  const c = d.costs;
  const apply = () => { saveConfig(mk, d, f); runModel(mk); onApply(); };
  return (
    <div className="q-col">
      <div className="card">
        <div className="card-title">用哪些條件打分數 <Help id="factor" /></div>
        <div className="muted small">每個條件先在股票池裡排名次（最好 +1、最差 −1），再乘上權重相加。「反向」代表越低越好。</div>
        {FACTORS.filter((x) => x.markets.includes(mk)).map((x) => (
          <div key={x.id} className={`q-factor ${d.weights[x.id] ? 'on' : ''}`}>
            <div><b>{x.name}</b><div className="muted small">{x.short}</div><div className="muted small q-formula">{x.formula}</div></div>
            <Seg small value={String(d.weights[x.id] ?? 0)} onChange={(v) => w(x.id, +v)} options={[{ v: '-1', label: '反向' }, { v: '0', label: '不用' }, { v: '1', label: '1' }, { v: '2', label: '2' }, { v: '3', label: '3' }]} />
          </div>
        ))}
        <F label="權重怎麼決定" help="learnweights" note={d.weighting === 'learn' ? '每次換股前，只用當時已知的結果重新學習權重。上面選的條件是可用的材料；最初 12 次換股資料還不夠，先用上面填的數字。' : '用上面填的權重，不會變動。'}>
          <Seg small value={d.weighting} onChange={(v) => set({ weighting: v })} options={[{ v: 'fixed', label: '固定' }, { v: 'learn', label: '自動學習' }]} />
        </F>
        {d.weighting === 'learn' && <F label="學習期間（過去幾次換股）"><Num v={d.learnWindow} opts={[24, 36, 60]} on={(v) => set({ learnWindow: v })} /></F>}
      </div>

      <div className="card">
        <div className="card-title">買賣規則</div>
        <div className="q-grid">
          <F label="股票池：成交金額前幾名"><Num v={d.topN} opts={POOLS[mk]} on={(v) => set({ topN: v, hold: Math.min(d.hold, Math.floor(v / 2)) })} /></F>
          <F label="持有幾檔"><Num v={d.hold} opts={[5, 8, 10, 15, 20].filter((x) => x <= d.topN / 2)} on={(v) => set({ hold: v })} /></F>
          <F label="多久換一次股"><Seg small value={d.freq} onChange={(v) => set({ freq: v })} options={[{ v: 'M', label: '每月' }, { v: '2W', label: '每兩週' }, { v: 'W', label: '每週' }]} /></F>
          {d.freq === 'M' && <F label="每月幾號之後選股" help="rebalday" note={mk === 'TW' ? '上市公司每月 10 日前要公布上月營收。' : undefined}><Num v={d.anchor} opts={[1, 5, 10, 15, 20]} on={(v) => set({ anchor: v })} fmt={(x) => `${x} 日`} /></F>}
          <F label="續抱緩衝" help="turnover" note={d.buffer ? `已持有的股票在前 ${Math.floor(d.hold * (1 + d.buffer))} 名內就不賣。` : '掉出前幾名就賣，換手最高。'}><Num v={d.buffer} opts={[0, 0.5, 1]} on={(v) => set({ buffer: v })} fmt={(x) => (x ? `前 ${1 + x} 倍` : '不用')} /></F>
          <F label="資金怎麼分"><Seg small value={d.sizing} onChange={(v) => set({ sizing: v })} options={[{ v: 'equal', label: '平均' }, { v: 'invvol', label: '波動小的多買' }]} /></F>
          <F label="續抱股票的比重" note={d.band === 0 ? '每次換股都調回目標比重，成本較高。' : d.band >= 9 ? '讓賺錢的部位自然變大。' : '比重偏離目標超過 30% 才調整。'}><Num v={d.band} opts={[0, 0.3, 99]} on={(v) => set({ band: v })} fmt={(x) => (x === 0 ? '每次調回' : x >= 9 ? '不調整' : `偏離 ${x * 100}% 才調`)} /></F>
        </div>
      </div>

      <div className="card">
        <div className="card-title">風險控制</div>
        <div className="q-grid">
          <F label="大盤濾網：跌破均線就減碼" note={d.filterMa ? '只在換股日檢查。' : undefined}><Num v={d.filterMa} opts={[0, 120, 200]} on={(v) => set({ filterMa: v })} fmt={(x) => (x ? `${x} 日線` : '不用')} /></F>
          {d.filterMa > 0 && <F label="觸發時的持股比例"><Num v={d.filterExposure} opts={[0, 0.3, 0.5, 0.7]} on={(v) => set({ filterExposure: v })} fmt={(x) => fmtPct(x, false, 0)} /></F>}
          <F label="個股停損" help="stoploss" note={d.stop ? '收盤跌破買進價這個幅度，隔天開盤賣出，資金留到下次換股。' : undefined}><Num v={d.stop} opts={[0, 0.1, 0.15, 0.2]} on={(v) => set({ stop: v })} fmt={(x) => (x ? `−${Math.round(x * 100)}%` : '不用')} /></F>
        </div>
      </div>

      <div className="card">
        <div className="card-title">回測條件</div>
        <div className="q-grid">
          <F label="從哪一年開始" help="survivor" note={f < defaultFrom(mk) ? '越早期缺的下市公司越多，成績越容易偏高，也要多下載一些資料。' : undefined}>
            <Seg small value={f} onChange={setF} options={(FROMS[mk].includes(f) ? FROMS[mk] : [f, ...FROMS[mk]]).map((x) => ({ v: x, label: `${x.slice(0, 4)} 年` }))} /></F>
          <F label={`虛擬資金（${curOf(mk)}）`}><input type="number" inputMode="numeric" value={d.capital || ''} onChange={(e) => set({ capital: Math.max(0, +e.target.value || 0) })} /></F>
        </div>
        <div className="muted small">
          成本：手續費單邊 {fmtPct(c.fee, false, 4)}{c.minFee ? `（每筆最低 ${c.minFee}）` : ''}{c.tax ? `、賣出稅 ${fmtPct(c.tax, false, 1)}` : ''}、滑價單邊 {fmtPct(c.slip, false, 2)}。手續費折數可到<button className="link" onClick={() => go('settings')}>設定</button>修改。
        </div>
        <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => { runModel(mk, { force: true }); window.scrollTo(0, 0); }}>重新下載歷史股價</button>
      </div>

      <div className="card q-apply">
        <div className="callout">{none ? '至少要選一個條件。' : describe(d)}</div>
        <div className="row gap wrap">
          <button className="btn grow" disabled={none || d.capital < 1000} onClick={apply}>{dirty ? '套用並重新執行' : '重新執行'}</button>
          <button className="btn ghost" onClick={() => { setD({ ...DEFAULTS[mk], costs: cfg.costs }); setF(defaultFrom(mk)); }}>恢復內建設定</button>
        </div>
        <div className="muted small">參數試越多組，越容易挑到「剛好」在這段歷史表現好的組合。<Help id="overfit" /></div>
      </div>
    </div>
  );
}
