import { useEffect, useMemo, useState } from 'react';
import { align, closesOf, corrBeta, corrText, needsLag, normalize } from '../lib/correl';
import { cls, fmtNum, fmtPct, fmtPrice } from '../lib/format';
import { fetchChart } from '../lib/market';
import { relatedMarkets, type RelItem } from '../lib/related';
import { fetchTaifex, type TxQuote } from '../lib/taifex';
import type { ChartData } from '../lib/types';
import { ComboChart } from './ComboChart';
import { go, Help, Seg } from './ui';

const RANGES = [{ v: '1d', label: '今日' }, { v: '1mo', label: '1月' }, { v: '6mo', label: '6月' }, { v: '1y', label: '1年' }];
const COLORS = ['#f5c542', '#4fc3f7', '#ff8a65', '#b39ddb', '#81c784', '#f06292'];

function Spark({ v, base, up }: { v: number[]; base: number; up: boolean }) {
  if (v.length < 2) return <svg className="spark" />;
  const all = [...v, base];
  const max = Math.max(...all), min = Math.min(...all), W = 72, H = 26;
  const y = (x: number) => 2 + ((max - x) / (max - min || 1)) * (H - 4);
  const pts = v.map((x, i) => `${((i / (v.length - 1)) * W).toFixed(1)},${y(x).toFixed(1)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
      <line x1={0} x2={W} y1={y(base)} y2={y(base)} stroke="var(--muted)" strokeDasharray="2 3" strokeWidth={0.7} />
      <polyline points={pts} fill="none" stroke={up ? 'var(--up)' : 'var(--down)'} strokeWidth={1.5} />
    </svg>
  );
}

const TX_ITEM: RelItem = { s: 'TX.TAIFEX', name: '台指期（日盤）', why: '台股大盤的期貨（近月連續），常領先現貨反應' };

/** 與這檔股票相關的大盤、匯率、期貨、ETF：今日同步報價，或一段期間的走勢比較與連動程度 */
export function RelatedMarkets({ symbol, industry, refreshSec }: { symbol: string; industry?: string; refreshSec: number }) {
  const groups = useMemo(() => relatedMarkets(symbol, industry), [symbol, industry]);
  const [range, setRangeRaw] = useState(() => localStorage.getItem('stocksim.relrange') || '1mo');
  const setRange = (r: string) => { setRangeRaw(r); localStorage.setItem('stocksim.relrange', r); };
  const day = range === '1d';
  const items = (g: (typeof groups)[number]) => (g.taifex && !day ? [TX_ITEM, ...g.items] : g.items);
  const all = groups.flatMap(items);
  const syms = all.map((i) => i.s);
  const [data, setData] = useState<Record<string, ChartData | 'err'>>({});
  const [base, setBase] = useState<ChartData | null>(null);
  const [tx, setTx] = useState<TxQuote[]>([]);
  const [sel, setSel] = useState<string[] | null>(null);

  useEffect(() => {
    let dead = false;
    const load = (force: boolean) => {
      syms.forEach((s) => fetchChart(s, range, force)
        .then((c) => !dead && setData((d) => ({ ...d, [s + '|' + range]: c })))
        .catch(() => !dead && setData((d) => ({ ...d, [s + '|' + range]: 'err' }))));
      if (!day) fetchChart(symbol, range, force).then((c) => !dead && setBase(c)).catch(() => {});
    };
    setBase(null);
    load(false);
    if (day && groups.some((g) => g.taifex)) fetchTaifex().then((x) => !dead && setTx(x)).catch(() => {});
    const t = setInterval(() => document.visibilityState === 'visible' && load(true), Math.max(day ? 30 : 300, refreshSec) * 1000);
    return () => { dead = true; clearInterval(t); };
  }, [syms.join(','), range, refreshSec, symbol]); // eslint-disable-line

  const get = (s: string) => data[s + '|' + range];
  // 預設比較：第一個大盤指數＋第一個匯率
  const selected = sel ?? [groups.find((g) => g.title === '大盤指數')?.items[0]?.s, groups.find((g) => g.title === '匯率・利率')?.items[0]?.s].filter((x): x is string => !!x);

  // 與這檔股票的連動（日報酬相關係數）
  const stats = useMemo(() => {
    const out: Record<string, { corr: number; beta: number; n: number; lag: boolean; series: (number | null)[] }> = {};
    if (!base || day) return { out, baseC: [] as ReturnType<typeof closesOf> };
    const baseC = closesOf(base.bars, base.gmtoffset);
    for (const s of syms) {
      const c = get(s);
      if (!c || c === 'err' || c.demo) continue;
      const lag = needsLag(base, c);
      const series = align(baseC, closesOf(c.bars, c.gmtoffset), lag);
      const cb = corrBeta(baseC.map((x) => x.close), series);
      out[s] = { ...(cb || { corr: NaN, beta: NaN, n: 0 }), lag, series };
    }
    return { out, baseC };
  }, [base, data, range]); // eslint-disable-line

  const idx = groups.find((g) => g.title === '大盤指數')?.items[0];
  const idxStat = idx && stats.out[idx.s];
  const baseName = base?.name || symbol;

  return (
    <div className="card">
      <div className="card-title">相關市場 <span className="muted small">{day ? '大盤・匯率・期貨・ETF 同步報價' : '區間漲跌與連動程度'}</span><Help id="related" /><button className="btn sm ghost push" onClick={() => go('global')}>全球市場 →</button></div>
      <div className="trend-tools"><Seg small value={range} onChange={setRange} options={RANGES} />{!day && <span className="muted small">「相關」為和這檔股票日報酬的相關係數 <Help id="corr" /></span>}</div>
      {groups.map((g) => (
        <div key={g.title} className="rel-group">
          <div className="sub-title">{g.title}</div>
          <div className="rel-tiles">
            {day && g.taifex && tx.map((q) => (
              <button key={q.session} className="rel-tile" onClick={() => go('stock', q.session === '日盤' ? 'TX.TAIFEX' : 'TXN.TAIFEX')} title="期交所每日行情（收盤後更新）。點一下看日 K 走勢">
                <div className="rel-top"><b>台指期 {q.session}</b><span className={`num ${cls(q.change)}`}>{fmtPct(q.pct / 100)}</span></div>
                <div className="rel-mid"><span className={`rel-price ${cls(q.change)}`}>{fmtNum(q.last)}</span><span className="muted small">{q.date} · {q.month.slice(4)}月</span></div>
                <div className="rel-why">{q.session === '日盤' ? '台股大盤的期貨，常領先現貨反應' : '15:00 後的盤後交易，反映夜間國際股市'}</div>
              </button>
            ))}
            {items(g).map((i) => {
              const c = get(i.s);
              const ok = c && c !== 'err';
              const closes = ok ? c.bars.map((b) => b.close).filter((x) => x > 0) : [];
              const ref = ok ? (day ? c.prevClose : closes[0] ?? c.prevClose) : 0;
              const chg = ok ? c.price - ref : 0;
              const st = stats.out[i.s];
              return (
                <button key={i.s} className="rel-tile" onClick={() => go('stock', i.s)}>
                  <div className="rel-top"><b>{i.name}</b>{ok && <span className={`num ${cls(chg)}`}>{fmtPct(ref ? chg / ref : 0)}</span>}</div>
                  <div className="rel-mid">
                    <span className={`rel-price ${ok ? cls(chg) : ''}`}>{ok ? fmtPrice(c.price, c.market, c.digits) : c === 'err' ? '—' : '…'}</span>
                    {ok && <Spark v={closes} base={ref} up={chg >= 0} />}
                  </div>
                  <div className="rel-why">
                    {st && Number.isFinite(st.corr) ? <span className="corr-tag">相關 {st.corr.toFixed(2)}・{corrText(st.corr)}{st.lag ? '（對前一晚）' : ''}　</span> : null}
                    {i.why}{ok && c.demo ? '（示範資料）' : ''}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {!day && base && stats.baseC.length > 2 && (
        <>
          <div className="sub-title">走勢比較 <span className="muted small">以區間第一天為 0%，點選要比較的項目</span></div>
          <div className="cmp-chips">
            {all.map((i, k) => {
              const on = selected.includes(i.s);
              return (
                <button key={i.s} className={on ? 'on' : ''} disabled={!stats.out[i.s]}
                  onClick={() => setSel(on ? selected.filter((x) => x !== i.s) : [...selected, i.s].slice(-4))}>
                  <i style={{ background: COLORS[k % COLORS.length] }} />{i.name}
                </button>
              );
            })}
          </div>
          <ComboChart labels={stats.baseC.map((d) => d.date.slice(5).replace('-', '/'))} height={220}
            fmtL={(v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(0)}%`}
            hlines={[{ value: 0, label: '' }]}
            lines={[
              { name: baseName, values: normalize(stats.baseC.map((d) => d.close)), color: '#ffffff', width: 2.4, fmt: (v) => fmtPct(v) },
              ...all.map((i, k) => ({ i, k })).filter(({ i }) => selected.includes(i.s) && stats.out[i.s])
                .map(({ i, k }) => ({ name: i.name, values: normalize(stats.out[i.s].series), color: COLORS[k % COLORS.length], fmt: (v: number) => fmtPct(v) })),
            ]} />
          {idx && idxStat && Number.isFinite(idxStat.beta) && (
            <div className="muted small">
              相對{idx.name}：Beta {idxStat.beta.toFixed(2)}（大盤漲 1%，這檔平均漲 {idxStat.beta.toFixed(2)}%）、相關係數 {idxStat.corr.toFixed(2)}，以 {idxStat.n} 個交易日的日報酬計算{idxStat.lag ? '；美股以前一晚收盤對照' : ''}。
            </div>
          )}
        </>
      )}
    </div>
  );
}
