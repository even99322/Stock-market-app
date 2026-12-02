import { useEffect, useMemo, useState } from 'react';
import {
  analyzeChips, fetchChips, fetchDayTrade, fetchPer, fetchSbl, median, percentile, streak, sumLast,
  type ChipInsight, type Chips, type DayTradeDay, type PerDay, type SblDay,
} from '../lib/chips';
import { closesOf, dateKey } from '../lib/correl';
import { fmtNum } from '../lib/format';
import type { Bar } from '../lib/types';
import { ComboChart } from './ComboChart';
import { Help, Seg, Spinner, Stat } from './ui';

type Tab = 'inst' | 'credit' | 'foreign' | 'dt' | 'value';
const TABS: { v: Tab; label: string }[] = [
  { v: 'inst', label: '三大法人' }, { v: 'credit', label: '融資融券・借券' }, { v: 'foreign', label: '外資持股' },
  { v: 'dt', label: '當沖' }, { v: 'value', label: '本益比・估值' },
];
type Who = 'total' | 'foreign' | 'trust' | 'dealer';
const WHO: { v: Who; label: string }[] = [{ v: 'total', label: '合計' }, { v: 'foreign', label: '外資' }, { v: 'trust', label: '投信' }, { v: 'dealer', label: '自營商' }];
const RANGES = [{ v: '20', label: '20日' }, { v: '60', label: '60日' }, { v: '120', label: '120日' }];

const sgn = (x: number | undefined | null, d = 0) => (x == null || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${fmtNum(+x.toFixed(d))}`);
const tone = (x: number | undefined | null) => (x == null ? '' : x > 0 ? 'up' : x < 0 ? 'down' : '');
const md = (d: string) => d.slice(5).replace('-', '/');
const PRICE = '#e6e9ef';

/** 依需要載入的資料（切到該分頁才抓） */
function useLazy<T>(on: boolean, key: string, fn: () => Promise<T>) {
  const [v, setV] = useState<T | null | 'err'>(null);
  useEffect(() => { setV(null); }, [key]);
  useEffect(() => {
    if (!on || v !== null) return;
    let dead = false;
    fn().then((x) => !dead && setV(x)).catch(() => !dead && setV('err'));
    return () => { dead = true; };
  }, [on, key, v]); // eslint-disable-line
  return v;
}

/** 籌碼面（台股）：每日趨勢、區間累計與明細 */
export function ChipsCard({ code, bars, gmtoffset = 28800 }: { code: string; bars?: Bar[]; gmtoffset?: number }) {
  const [data, setData] = useState<Chips | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('stocksim.chiptab') as Tab) || 'inst');
  const [range, setRange] = useState(() => localStorage.getItem('stocksim.chiprange') || '60');
  const [who, setWho] = useState<Who>('foreign');
  const [cum, setCum] = useState(false);
  const [rows, setRows] = useState(10);
  useEffect(() => { localStorage.setItem('stocksim.chiptab', tab); }, [tab]);
  useEffect(() => { localStorage.setItem('stocksim.chiprange', range); }, [range]);
  useEffect(() => {
    setData(null); setErr('');
    fetchChips(code).then(setData).catch((e) => setErr(e?.message || String(e)));
  }, [code]);
  const sbl = useLazy<SblDay[]>(tab === 'credit', code, () => fetchSbl(code));
  const dt = useLazy<DayTradeDay[]>(tab === 'dt', code, () => fetchDayTrade(code));
  const per = useLazy<PerDay[]>(tab === 'value', code, () => fetchPer(code));

  // 股價（Yahoo 日 K）依日期對照
  const px = useMemo(() => {
    const m = new Map<string, { close: number; vol: number }>();
    for (const b of bars || []) m.set(dateKey(b.time, gmtoffset), { close: b.close, vol: b.volume });
    return m;
  }, [bars, gmtoffset]);
  const priceChg20 = useMemo(() => {
    const c = closesOf(bars || [], gmtoffset);
    return c.length > 21 ? c[c.length - 1].close / c[c.length - 21].close - 1 : undefined;
  }, [bars, gmtoffset]);
  const insights = useMemo<ChipInsight[]>(() => {
    if (!data) return [];
    const out = analyzeChips(data, priceChg20);
    if (Array.isArray(dt) && dt.length >= 5) {
      const r = dt.slice(-5).map((d) => { const p = px.get(d.date); return p?.vol ? (d.vol * 1000) / p.vol : null; }).filter((x): x is number => x != null);
      const avg = r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0;
      if (avg > 0.4) out.push({ tab: 'dt', tone: 'bad', text: `近 5 日當沖比率平均 ${(avg * 100).toFixed(0)}%，短線投機資金很多，股價容易暴漲暴跌。` });
    }
    if (Array.isArray(sbl) && sbl.length > 21) {
      const a = sbl[sbl.length - 21].balance, b = sbl[sbl.length - 1].balance;
      if (a > 0 && b / a - 1 > 0.2) out.push({ tab: 'credit', tone: 'bad', text: `借券賣出餘額近 20 日增加 ${((b / a - 1) * 100).toFixed(0)}%，法人放空（或避險）部位變多。` });
      if (a > 0 && b / a - 1 < -0.2) out.push({ tab: 'credit', tone: 'good', text: `借券賣出餘額近 20 日減少 ${((1 - b / a) * 100).toFixed(0)}%，空方在回補。` });
    }
    if (Array.isArray(per) && per.length > 200) {
      const cur = per[per.length - 1].per, pc = percentile(per.map((d) => d.per), cur);
      if (pc != null && pc > 0.9) out.push({ tab: 'value', tone: 'bad', text: `本益比 ${cur.toFixed(1)} 倍，高於近 5 年 ${(pc * 100).toFixed(0)}% 的時間，評價偏高。` });
      if (pc != null && pc < 0.1) out.push({ tab: 'value', tone: 'good', text: `本益比 ${cur.toFixed(1)} 倍，低於近 5 年 ${((1 - pc) * 100).toFixed(0)}% 的時間，評價偏低（也可能是獲利前景變差）。` });
    }
    return out;
  }, [data, priceChg20, dt, sbl, per, px]);

  const head = <div className="card-title">籌碼面 <span className="muted small">台股・每日收盤後更新</span><Help id="chips" /></div>;
  if (err) return <div className="card">{head}<div className="muted small">無法取得籌碼資料（{err}）。可在「設定」填入 FinMind token 提高查詢次數上限。</div></div>;
  if (!data) return <div className="card">{head}<Spinner /></div>;

  const N = +range;
  const inst = data.inst.slice(-N);
  const dates = inst.map((d) => d.date);
  const labels = dates.map(md);
  const closes = dates.map((d) => px.get(d)?.close ?? null);
  const priceLine = { name: '收盤價', values: closes, color: PRICE, axis: 'R' as const, width: 1.4 };
  const mBy = new Map(data.margin.map((m) => [m.date, m]));
  const fBy = new Map(data.foreignRatio.map((f) => [f.date, f.ratio]));
  const sBy = Array.isArray(sbl) ? new Map(sbl.map((s) => [s.date, s])) : null;
  const dBy = Array.isArray(dt) ? new Map(dt.map((s) => [s.date, s])) : null;
  const dtRatio = (d: string) => { const x = dBy?.get(d), p = px.get(d); return x && p?.vol ? (x.vol * 1000) / p.vol : null; };
  const L = data.inst[data.inst.length - 1];
  const M = data.margin[data.margin.length - 1];
  const lazyState = (v: unknown) => (v === null ? <Spinner /> : v === 'err' ? <div className="muted small">讀取失敗，請稍後再試。</div> : null);

  let body: JSX.Element;
  if (tab === 'inst') {
    const vals = inst.map((d) => d[who]);
    let acc = 0;
    const cumv = vals.map((v) => (acc += v));
    const all = data.inst;
    const rowsSum = WHO.filter((w) => w.v !== 'total').concat(WHO[0]).map((w) => {
      const v = all.map((d) => d[w.v]);
      return { w, d1: v[v.length - 1], d5: sumLast(v, 5), d20: sumLast(v, 20), d60: sumLast(v, 60), st: streak(v) };
    });
    body = (
      <>
        <div className="trend-tools">
          <Seg small value={who} onChange={setWho} options={WHO} />
          <Seg small value={cum ? 'c' : 'd'} onChange={(v) => setCum(v === 'c')} options={[{ v: 'd', label: '每日' }, { v: 'c', label: '累計' }]} />
        </div>
        <ComboChart labels={labels} height={210}
          bars={cum ? undefined : { name: `${WHO.find((w) => w.v === who)!.label}買賣超`, values: vals, sign: true, fmt: (v) => `${sgn(v)} 張` }}
          lines={[...(cum ? [{ name: `${WHO.find((w) => w.v === who)!.label}累計`, values: cumv, color: '#f5c542', fmt: (v: number) => `${sgn(v)} 張` }] : []), priceLine]} />
        <div className="daily-wrap"><table className="sum-table">
          <thead><tr><th>張數</th><th>最新</th><th>5日</th><th>20日</th><th>60日</th><th>連續</th></tr></thead>
          <tbody>{rowsSum.map((r) => (
            <tr key={r.w.v}>
              <td>{r.w.label}</td>
              {[r.d1, r.d5, r.d20, r.d60].map((x, i) => <td key={i} className={tone(x)}>{sgn(x)}</td>)}
              <td className={tone(r.st)}>{r.st ? `${Math.abs(r.st)} 天${r.st > 0 ? '買' : '賣'}` : '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </>
    );
  } else if (tab === 'credit') {
    const mg = dates.map((d) => mBy.get(d));
    const use = M?.marginLimit ? M.margin / M.marginLimit : undefined;
    const S = Array.isArray(sbl) ? sbl[sbl.length - 1] : undefined;
    body = (
      <>
        <div className="stats">
          {M && <Stat label="融資餘額" value={`${fmtNum(M.margin)} 張`} help="margin" />}
          {M?.marginChg != null && <Stat label="融資增減" value={sgn(M.marginChg)} className={tone(M.marginChg)} />}
          {use != null && <Stat label="融資使用率" value={`${(use * 100).toFixed(1)}%`} help="margin" />}
          {M && <Stat label="融券餘額" value={`${fmtNum(M.short)} 張`} help="margin" />}
          {M && M.margin > 0 && <Stat label="券資比" value={`${((M.short / M.margin) * 100).toFixed(1)}%`} help="margin" />}
          {S && <Stat label="借券賣出餘額" value={`${fmtNum(Math.round(S.balance))} 張`} help="sbl" />}
          {S && <Stat label="今日借券賣出" value={`${fmtNum(Math.round(S.sold))} 張`} help="sbl" />}
        </div>
        <div className="sub-title">融資餘額與股價</div>
        <ComboChart labels={labels} height={170}
          bars={{ name: '融資增減', values: mg.map((m) => m?.marginChg), sign: true, fmt: (v) => `${sgn(v)} 張` }}
          lines={[{ name: '融資餘額', values: mg.map((m) => m?.margin), color: '#f5c542', axis: 'R', fmt: (v) => `${fmtNum(v)} 張` }]} />
        <div className="sub-title">融券與借券賣出餘額 <Help id="sbl" /></div>
        {sBy ? (
          <ComboChart labels={labels} height={170}
            lines={[
              { name: '融券餘額', values: mg.map((m) => m?.short), color: '#7aa2ff', fmt: (v) => `${fmtNum(Math.round(v))} 張` },
              { name: '借券賣出餘額', values: dates.map((d) => sBy.get(d)?.balance), color: '#ff8a65', axis: 'R', fmt: (v) => `${fmtNum(Math.round(v))} 張` },
            ]} />
        ) : lazyState(sbl)}
      </>
    );
  } else if (tab === 'foreign') {
    const fr = dates.map((d) => fBy.get(d));
    const last = data.foreignRatio[data.foreignRatio.length - 1];
    const ago = (k: number) => data.foreignRatio[Math.max(0, data.foreignRatio.length - 1 - k)]?.ratio;
    body = last ? (
      <>
        <div className="stats">
          <Stat label="外資持股比率" value={`${last.ratio.toFixed(2)}%`} help="foreignhold" />
          <Stat label="近 20 日變化" value={`${sgn(last.ratio - (ago(20) ?? last.ratio), 2)} 個百分點`} className={tone(last.ratio - (ago(20) ?? last.ratio))} />
          <Stat label="近 60 日變化" value={`${sgn(last.ratio - (ago(60) ?? last.ratio), 2)} 個百分點`} className={tone(last.ratio - (ago(60) ?? last.ratio))} />
        </div>
        <ComboChart labels={labels} height={200} fmtL={(v) => v.toFixed(1) + '%'}
          lines={[{ name: '外資持股', values: fr, color: '#4fc3f7', fmt: (v) => v.toFixed(2) + '%', width: 2 }, priceLine]} />
      </>
    ) : <div className="muted small">沒有外資持股資料</div>;
  } else if (tab === 'dt') {
    const r = dates.map(dtRatio);
    const avg = (k: number) => { const a = dates.slice(-k).map(dtRatio).filter((x): x is number => x != null); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : undefined; };
    const pct = (v?: number | null) => (v == null ? '—' : (v * 100).toFixed(1) + '%');
    body = dBy ? (
      <>
        <div className="stats">
          <Stat label="最新當沖比率" value={pct(r[r.length - 1])} help="daytrade" />
          <Stat label="5 日平均" value={pct(avg(5))} />
          <Stat label="20 日平均" value={pct(avg(20))} />
          <Stat label="最新當沖量" value={`${fmtNum(Math.round(dBy.get(dates[dates.length - 1])?.vol ?? 0))} 張`} />
        </div>
        <ComboChart labels={labels} height={200} fmtL={(v) => (v * 100).toFixed(0) + '%'}
          bars={{ name: '當沖比率', values: r, color: '#b39ddb', fmt: (v) => (v * 100).toFixed(1) + '%' }}
          hlines={[{ value: 0.4, label: '40%', color: '#f5c542' }]}
          lines={[priceLine]} />
      </>
    ) : lazyState(dt) || <div className="muted small">沒有當沖資料</div>;
  } else {
    const pr = Array.isArray(per) ? per : null;
    const pv = pr?.filter((d) => d.per > 0) || [];
    const cur = pr?.[pr.length - 1];
    const mPer = median(pr?.map((d) => d.per) || []), mPbr = median(pr?.map((d) => d.pbr) || []);
    const pcPer = cur ? percentile(pr!.map((d) => d.per), cur.per) : undefined;
    const pcPbr = cur ? percentile(pr!.map((d) => d.pbr), cur.pbr) : undefined;
    const pick = pr ? pr.filter((_, i) => i % Math.max(1, Math.ceil(pr.length / 260)) === 0 || i === pr.length - 1) : [];
    body = pr && cur ? (
      <>
        <div className="stats">
          <Stat label="本益比" value={cur.per > 0 ? `${cur.per.toFixed(1)} 倍` : '虧損'} help="pe" />
          <Stat label="5 年中位數" value={mPer ? `${mPer.toFixed(1)} 倍` : '—'} help="perband" />
          <Stat label="5 年百分位" value={pcPer != null ? `${(pcPer * 100).toFixed(0)}%` : '—'} help="perband" />
          <Stat label="股價淨值比" value={cur.pbr ? cur.pbr.toFixed(2) : '—'} help="pb" />
          <Stat label="P/B 5 年百分位" value={pcPbr != null ? `${(pcPbr * 100).toFixed(0)}%` : '—'} />
          <Stat label="殖利率" value={cur.yield ? cur.yield.toFixed(2) + '%' : '—'} help="yield" />
        </div>
        <div className="sub-title">近 5 年本益比與股價淨值比（每週取樣）</div>
        <ComboChart labels={pick.map((d) => d.date.slice(2, 7).replace('-', '/'))} height={200} fmtL={(v) => v.toFixed(0) + 'x'} fmtR={(v) => v.toFixed(1)}
          hlines={mPer ? [{ value: mPer, label: `本益比中位數 ${mPer.toFixed(1)}`, color: '#f5c542' }] : []}
          lines={[
            { name: '本益比', values: pick.map((d) => (d.per > 0 ? d.per : null)), color: '#f5c542', fmt: (v) => v.toFixed(1) + ' 倍', width: 2 },
            { name: '股價淨值比', values: pick.map((d) => d.pbr || null), color: '#4fc3f7', axis: 'R', fmt: (v) => v.toFixed(2) },
          ]} />
        {pv.length < pr.length * 0.8 && <div className="muted small">有一段期間虧損（本益比無意義），圖上留白。</div>}
        {mPbr != null && <div className="muted small">股價淨值比 5 年中位數 {mPbr.toFixed(2)}。百分位 80% 代表目前比過去 5 年 80% 的時間都貴。</div>}
      </>
    ) : lazyState(per) || <div className="muted small">沒有本益比資料</div>;
  }

  // 每日明細（新到舊）
  const detail = [...dates].reverse().slice(0, rows);
  const iBy = new Map(data.inst.map((d) => [d.date, d]));
  return (
    <div className="card">
      {head}
      <div className="stats">
        <Stat label={`外資（${md(L.date)}）`} value={sgn(L.foreign)} className={tone(L.foreign)} />
        <Stat label="投信" value={sgn(L.trust)} className={tone(L.trust)} />
        <Stat label="自營商" value={sgn(L.dealer)} className={tone(L.dealer)} />
        {M && <Stat label="融資增減" value={sgn(M.marginChg)} className={tone(M.marginChg)} />}
      </div>
      <div className="chip-tabs">{TABS.map((t) => <button key={t.v} className={tab === t.v ? 'on' : ''} onClick={() => setTab(t.v)}>{t.label}</button>)}</div>
      {tab !== 'value' && <div className="trend-tools"><span className="muted small">單位：張；白線為收盤價（右軸）</span><Seg small value={range} onChange={setRange} options={RANGES} /></div>}
      {body}
      {insights.some((x) => x.tab === tab) && <ul className="insights">{insights.filter((x) => x.tab === tab).map((x, i) => <li key={i} className={x.tone}>{x.text}</li>)}</ul>}

      <div className="sub-title">每日明細 <span className="muted small">（張；新到舊）</span></div>
      <div className="daily-wrap">
        <table className="daily-table">
          <thead><tr>
            <th>日期</th><th>收盤</th><th>漲跌</th><th>外資</th><th>投信</th><th>自營</th><th>合計</th><th>融資增減</th><th>融券增減</th><th>外資持股</th>
            {sBy && <th>借券賣出</th>}{dBy && <th>當沖率</th>}
          </tr></thead>
          <tbody>{detail.map((d) => {
            const i = iBy.get(d)!, m = mBy.get(d), p = px.get(d)?.close;
            const k = dates.indexOf(d), pp = k > 0 ? px.get(dates[k - 1])?.close : undefined;
            const chg = p && pp ? p / pp - 1 : undefined;
            const r = dtRatio(d);
            return (
              <tr key={d}>
                <td>{md(d)}</td>
                <td>{p != null ? fmtNum(p) : '—'}</td>
                <td className={tone(chg)}>{chg != null ? `${chg > 0 ? '+' : ''}${(chg * 100).toFixed(2)}%` : '—'}</td>
                <td className={tone(i.foreign)}>{sgn(i.foreign)}</td>
                <td className={tone(i.trust)}>{sgn(i.trust)}</td>
                <td className={tone(i.dealer)}>{sgn(i.dealer)}</td>
                <td className={tone(i.total)}>{sgn(i.total)}</td>
                <td className={tone(m?.marginChg)}>{sgn(m?.marginChg)}</td>
                <td className={tone(m?.shortChg)}>{sgn(m?.shortChg)}</td>
                <td>{fBy.get(d) != null ? fBy.get(d)!.toFixed(2) + '%' : '—'}</td>
                {sBy && <td>{sBy.get(d) ? fmtNum(Math.round(sBy.get(d)!.sold)) : '—'}</td>}
                {dBy && <td>{r != null ? (r * 100).toFixed(1) + '%' : '—'}</td>}
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {dates.length > rows ? <button className="btn sm ghost" onClick={() => setRows(dates.length)}>顯示全部 {dates.length} 天</button>
        : rows > 10 && <button className="btn sm ghost" onClick={() => setRows(10)}>收合</button>}
    </div>
  );
}
