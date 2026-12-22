import { useEffect, useMemo, useState } from 'react';
import { Help, Seg, Spinner, Stat } from '../components/ui';
import { cls, fmtPct } from '../lib/format';
import { UNPROVEN } from '../lib/quant/defaults';
import { describe, FREQ_NAME } from '../lib/quant/describe';
import { listed } from '../lib/quant/data';
import { activeFactors } from '../lib/quant/engine';
import { factorDef } from '../lib/quant/factors';
import { cancelRun, configOf, fromOf, isDefault, liveModels, runModel, useRun, type Run } from '../lib/quant/session';
import type { QMarket, QuantConfig } from '../lib/quant/types';
import { useApp } from '../lib/store';
import { BacktestTab } from './quant/Backtest';
import { ChecksTab } from './quant/Checks';
import { LiveTab } from './quant/Live';
import { ParamsTab } from './quant/Params';
import { SignalTab } from './quant/Signal';

type Tab = 'signal' | 'backtest' | 'checks' | 'live' | 'params';
const ls = {
  get: (k: string) => { try { return localStorage.getItem('stocksim.quant.' + k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem('stocksim.quant.' + k, v); } catch { /* ignore */ } },
};

export function QuantPage() {
  const app = useApp();
  const [mk, setMk] = useState<QMarket>(() => (ls.get('mk') === 'US' ? 'US' : 'TW'));
  const [tab, setTab] = useState<Tab>('signal');
  const run = useRun(mk);
  const cfg = configOf(mk, app), from = fromOf(mk, app);
  useEffect(() => { ls.set('mk', mk); }, [mk]);
  // 以前執行過（歷史股價已在這台裝置上）就直接更新，不用再按一次
  useEffect(() => { if (run.status === 'idle' && ls.get('ran.' + mk)) runModel(mk); }, [mk]); // eslint-disable-line
  useEffect(() => { if (run.status === 'ready') ls.set('ran.' + mk, '1'); }, [run.status, mk]);
  const lives = liveModels(mk, app);

  const tabs: { v: Tab; label: string }[] = [
    { v: 'signal', label: '今日訊號' }, { v: 'backtest', label: '回測績效' }, { v: 'checks', label: '可信度檢驗' },
    { v: 'live', label: `模擬上線${lives.length ? ` ${lives.length}` : ''}` }, { v: 'params', label: '模型設定' },
  ];
  return (
    <div className="page">
      <div className="page-head">
        <h2>量化交易模型</h2>
        <Seg small value={mk} onChange={setMk} options={[{ v: 'TW', label: '台股' }, { v: 'US', label: '美股' }]} />
      </div>
      <ModelCard mk={mk} cfg={cfg} from={from} run={run} onEdit={() => setTab('params')} onTab={setTab} />
      <div className="chip-tabs" role="tablist">
        {tabs.map((t) => <button key={t.v} role="tab" aria-selected={tab === t.v} className={tab === t.v ? 'on' : ''} onClick={() => setTab(t.v)}>{t.label}</button>)}
      </div>
      {tab === 'params' ? <ParamsTab key={mk} mk={mk} cfg={cfg} from={from} onApply={() => { setTab('backtest'); window.scrollTo(0, 0); }} />
        : run.report && run.loaded && run.rank ? (
          <div className={run.status === 'computing' || run.status === 'loading' ? 'q-dim' : ''}>
            {tab === 'signal' && <SignalTab run={run} report={run.report} rank={run.rank} panel={run.loaded.panel} onTab={setTab} />}
            {tab === 'backtest' && <BacktestTab report={run.report} panel={run.loaded.panel} />}
            {tab === 'checks' && <ChecksTab mk={mk} run={run} report={run.report} />}
            {tab === 'live' && <LiveTab mk={mk} panel={run.loaded.panel} />}
          </div>
        ) : <Before tab={tab} busy={run.status === 'loading' || run.status === 'computing'} />}
      <p className="muted small pad">
        股價來自 Yahoo Finance（含除權息還原），營收來自公開資訊觀測站。模型只根據歷史資料計算，過去有效不代表未來有效；所有交易都是模擬，不構成投資建議。
      </p>
    </div>
  );
}

/** 規則說明：執行後在手機上先收合，讓結果更快出現在畫面上 */
function Rule({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <button className={`q-desc q-rule ${open ? 'open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}><span>{text}</span><i aria-hidden>{open ? '收合' : '看完整規則'}</i></button>;
}

function Before({ tab, busy }: { tab: Tab; busy: boolean }) {
  const t = { signal: '現在該持有哪些股票、最新的分數排行', backtest: '過去幾年照著做的資產曲線、每年報酬、每筆交易', checks: '績效是實力還是運氣：樣本外、隨機對照、成本、參數敏感度', live: '把設定凍結，用之後的行情持續驗證', params: '' }[tab];
  return <div className="card"><div className="muted">{busy ? '計算完成後會顯示：' : '按上面的「執行模型」後會顯示：'}{t}。</div></div>;
}

function ModelCard({ mk, cfg, from, run, onEdit, onTab }: { mk: QMarket; cfg: QuantConfig; from: string; run: Run; onEdit: () => void; onTab: (t: Tab) => void }) {
  const ids = activeFactors(cfg), rep = run.report;
  const busy = run.status === 'loading' || run.status === 'computing';
  const pr = run.progress, pct = pr && pr.total ? pr.done / pr.total : 0;
  const all = rep?.segs[0], out = rep?.segs.find((s) => s.id === 'out');
  const S = out ?? all;
  const builtin = isDefault(mk, cfg);
  const count = useMemo(() => listed(mk, from, cfg.topN).length, [mk, from, cfg.topN]);
  return (
    <div className={`card q-model ${rep ? 'has' : ''}`}>
      <div className="card-title">
        {builtin ? '內建模型' : '自訂模型'}
        <Help id="quant" />
        {builtin && UNPROVEN[mk] && <span className="badge warn">練習用</span>}
        <button className="btn sm ghost push" onClick={onEdit}>調整參數</button>
      </div>
      <div className="q-flow">
        <div><small>股票池</small><b>{cfg.topN} 檔</b><span>成交金額最大</span></div>
        <i aria-hidden>→</i>
        <div className="wide"><small>打分數</small><b>{ids.length ? ids.map((i) => factorDef(i).name).join('＋') : '—'}</b><span>{cfg.weighting === 'learn' ? '權重自動學習' : ids.length > 1 ? '加權平均' : '單一因子'}</span></div>
        <i aria-hidden>→</i>
        <div><small>買進</small><b>前 {cfg.hold} 名</b><span>{cfg.sizing === 'equal' ? '平均分配' : '依波動分配'}</span></div>
        <i aria-hidden>→</i>
        <div><small>換股</small><b>{FREQ_NAME[cfg.freq]}</b><span>{cfg.freq === 'M' ? (cfg.anchor <= 1 ? '月初' : `${cfg.anchor} 日後`) : '週末前'}</span></div>
      </div>
      {rep ? <Rule text={describe(cfg)} /> : <p className="q-desc">{describe(cfg)}</p>}
      {builtin && UNPROVEN[mk] && <div className="note warn">{UNPROVEN[mk]}</div>}
      {busy ? (
        <div className="q-run">
          <div className="row gap"><Spinner /><span className="grow">{run.status === 'computing' ? '計算中…' : pr?.phase === 'revenue' ? '更新月營收…' : pr ? `下載歷史股價 ${pr.done} / ${pr.total}${pr.note ? `（${pr.note}）` : ''}` : '檢查資料…'}</span>
            <button className="btn sm ghost" onClick={() => cancelRun(mk)}>取消</button></div>
          {pr && pr.phase === 'prices' && pr.total > 0 && <div className="progress"><i style={{ width: `${Math.round(pct * 100)}%` }} /></div>}
        </div>
      ) : run.status === 'error' ? (
        <div className="q-run"><div className="callout warn">{run.error}</div><button className="btn" onClick={() => runModel(mk)}>再試一次</button></div>
      ) : !rep ? (
        <div className="q-run">
          <button className="btn block" onClick={() => runModel(mk)}>執行模型</button>
          <div className="muted small">第一次執行要下載 {from.slice(0, 4)} 年以來約 {count} 檔股票的日線（約 {Math.round(count * 0.07)} MB，通常 1～3 分鐘），建議用 Wi‑Fi。資料會存在這台裝置，之後每天只補最新的部分。</div>
        </div>
      ) : S && (
        <>
          <div className="stats">
            <Stat label={out ? '樣本外年化報酬' : '年化報酬'} value={fmtPct(S.model.cagr, true, 1)} className={cls(S.model.cagr)} help="overfit" />
            <Stat label="同期股票池平均" value={fmtPct(S.ew.cagr, true, 1)} className={cls(S.ew.cagr)} help="benchmark" />
            <Stat label={`同期 ${run.loaded!.panel.bench.symbol.replace('.TW', '')}`} value={fmtPct(S.bench.cagr, true, 1)} className={cls(S.bench.cagr)} />
            <Stat label="最大回撤" value={fmtPct(S.model.mdd, false, 1)} help="mdd" />
          </div>
          <div className="row gap wrap small muted q-status">
            <span className="grow">資料到 {run.loaded!.asOf} 收盤{out ? `；樣本外＝${out.from.slice(0, 7)} 以後，挑選內建規則時沒有看過的資料` : ''}。{run.loaded!.failed.length ? `有 ${run.loaded!.failed.length} 檔這次沒更新成功，按「更新」會再試。` : ''}</span>
            <button className="btn sm ghost" onClick={() => onTab('checks')}>這個成績可信嗎？</button>
            <button className="btn sm ghost" onClick={() => runModel(mk)}>更新</button>
          </div>
        </>
      )}
    </div>
  );
}
