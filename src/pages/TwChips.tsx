import { useEffect, useMemo, useState } from 'react';
import { ComboChart } from '../components/ComboChart';
import { go, Help, Seg, Spinner, Stat } from '../components/ui';
import { streak, sumLast } from '../lib/chips';
import { closesOf } from '../lib/correl';
import { fmtNum } from '../lib/format';
import { fetchChart } from '../lib/market';
import { fetchFutOi, fetchMktInst, fetchMktMargin, fetchPcr, type FutOiDay, type MktInstDay, type MktMarginDay, type PcrDay } from '../lib/mktchips';
import type { ChartData } from '../lib/types';

type Who = 'total' | 'foreign' | 'trust' | 'dealer';
const WHO: { v: Who; label: string }[] = [{ v: 'foreign', label: '外資' }, { v: 'trust', label: '投信' }, { v: 'dealer', label: '自營商' }, { v: 'total', label: '合計' }];
const RANGES = [{ v: '20', label: '20日' }, { v: '60', label: '60日' }, { v: '120', label: '120日' }];
const sgn = (x: number | undefined | null, d = 0) => (x == null || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${fmtNum(+x.toFixed(d))}`);
const tone = (x: number | undefined | null) => (x == null ? '' : x > 0 ? 'up' : x < 0 ? 'down' : '');
const md = (d: string) => d.slice(5).replace('-', '/');
type S<T> = T | null | 'err';

/** 載入大盤籌碼的所有資料 */
function useMkt() {
  const [inst, setInst] = useState<S<MktInstDay[]>>(null);
  const [mg, setMg] = useState<S<MktMarginDay[]>>(null);
  const [oi, setOi] = useState<S<FutOiDay[]>>(null);
  const [pcr, setPcr] = useState<S<PcrDay[]>>(null);
  const [twii, setTwii] = useState<S<ChartData>>(null);
  const [tx, setTx] = useState<S<ChartData>>(null);
  useEffect(() => {
    fetchMktInst().then(setInst).catch(() => setInst('err'));
    fetchMktMargin().then(setMg).catch(() => setMg('err'));
    fetchFutOi().then(setOi).catch(() => setOi('err'));
    fetchPcr().then(setPcr).catch(() => setPcr('err'));
    fetchChart('^TWII', '1y').then(setTwii).catch(() => setTwii('err'));
    fetchChart('TX.TAIFEX', '1y').then(setTx).catch(() => setTx('err'));
  }, []);
  return { inst, mg, oi, pcr, twii, tx };
}
const ok = <T,>(v: S<T>): v is T => v != null && v !== 'err';

/** 綜合判讀：只描述資料，不做預測 */
function summarize(inst?: MktInstDay[], oi?: FutOiDay[], mg?: MktMarginDay[], pcr?: PcrDay[]): { tone: string; text: string }[] {
  const out: { tone: string; text: string }[] = [];
  if (inst?.length) {
    const f = inst.map((d) => d.foreign), s = streak(f), f5 = sumLast(f, 5);
    out.push({ tone: f5 >= 0 ? 'good' : 'bad', text: `外資現貨近 5 日${f5 >= 0 ? '買超' : '賣超'} ${fmtNum(Math.abs(Math.round(f5)))} 億元${Math.abs(s) >= 3 ? `，連續 ${Math.abs(s)} 天${s > 0 ? '買超' : '賣超'}` : ''}。` });
    const t5 = sumLast(inst.map((d) => d.trust), 5);
    if (Math.abs(t5) >= 10) out.push({ tone: t5 > 0 ? 'good' : 'bad', text: `投信近 5 日${t5 > 0 ? '買超' : '賣超'} ${fmtNum(Math.abs(Math.round(t5)))} 億元。` });
  }
  if (oi && oi.length > 5) {
    const L = oi[oi.length - 1], P = oi[oi.length - 6];
    const d5 = L.foreign - P.foreign;
    out.push({
      tone: d5 >= 0 ? 'good' : 'bad',
      text: `外資台指期淨${L.foreign >= 0 ? '多單' : '空單'} ${fmtNum(Math.abs(L.foreign))} 口，近 5 日${d5 >= 0 ? (L.foreign >= 0 ? '增加多單' : '減少空單') : (L.foreign >= 0 ? '減少多單' : '增加空單')} ${fmtNum(Math.abs(d5))} 口。外資的期貨空單有一部分是現貨持股的避險，要和現貨買賣超一起看。`,
    });
  }
  if (mg && mg.length > 20) {
    const L = mg[mg.length - 1], P = mg[mg.length - 21];
    const c = L.money / P.money - 1;
    out.push({ tone: 'neutral', text: `上市融資餘額 ${fmtNum(Math.round(L.money))} 億元，近 20 日${c >= 0 ? '增加' : '減少'} ${(Math.abs(c) * 100).toFixed(1)}%。${c > 0.05 ? '散戶槓桿增加，大盤急跌時可能出現斷頭賣壓。' : c < -0.05 ? '散戶在降低槓桿，籌碼較乾淨。' : ''}` });
  }
  if (pcr?.length) {
    const L = pcr[pcr.length - 1];
    out.push({ tone: 'neutral', text: `選擇權未平倉 P/C 比 ${L.oi.toFixed(1)}%${L.oi > 120 ? '，賣權未平倉明顯多於買權' : L.oi < 80 ? '，買權未平倉明顯多於賣權' : ''}。台灣常見的解讀是賣權多為法人賣方所建，P/C 上升代表下檔支撐增強；但也可能是避險需求增加，宜看趨勢。` });
  }
  return out;
}

export function TwChipsPage() {
  const { inst, mg, oi, pcr, twii, tx } = useMkt();
  const [range, setRange] = useState(() => localStorage.getItem('stocksim.mkrange') || '60');
  const [who, setWho] = useState<Who>('foreign');
  const [cum, setCum] = useState(false);
  const [rows, setRows] = useState(10);
  useEffect(() => { localStorage.setItem('stocksim.mkrange', range); }, [range]);
  const N = +range;
  const tw = useMemo(() => new Map(ok(twii) ? closesOf(twii.bars, twii.gmtoffset).map((d) => [d.date, d.close]) : []), [twii]);
  const txc = useMemo(() => new Map(ok(tx) ? closesOf(tx.bars, 28800).map((d) => [d.date, d.close]) : []), [tx]);
  const dates = (ok(inst) ? inst.map((d) => d.date) : [...tw.keys()]).slice(-N);
  const labels = dates.map(md);
  const twLine = { name: '加權指數', values: dates.map((d) => tw.get(d) ?? null), color: '#e6e9ef', axis: 'R' as const, width: 1.4, fmt: (v: number) => fmtNum(Math.round(v)) };
  const iBy = new Map(ok(inst) ? inst.map((d) => [d.date, d]) : []);
  const oBy = new Map(ok(oi) ? oi.map((d) => [d.date, d]) : []);
  const mBy = new Map(ok(mg) ? mg.map((d) => [d.date, d]) : []);
  const pBy = new Map(ok(pcr) ? pcr.map((d) => [d.date, d]) : []);
  const basis = (d: string) => { const a = txc.get(d), b = tw.get(d); return a != null && b != null ? a - b : null; };
  const insights = summarize(ok(inst) ? inst : undefined, ok(oi) ? oi : undefined, ok(mg) ? mg : undefined, ok(pcr) ? pcr : undefined);
  const fail = (v: S<unknown>, what: string) => (v === null ? <Spinner /> : v === 'err' ? <div className="muted small">無法取得{what}，請稍後再試（可在「設定」填入 FinMind token 提高查詢上限）。</div> : null);
  const yi = (v: number) => `${sgn(v, Math.abs(v) < 10 ? 1 : 0)} 億`;

  return (
    <div className="page">
      <div className="page-head">
        <div className="row gap">
          <button className="icon-btn" onClick={() => (history.length > 1 ? history.back() : go('market'))}>←</button>
          <h2>台股大盤籌碼</h2>
        </div>
        <Seg small value={range} onChange={setRange} options={RANGES} />
      </div>
      <div className="muted small">資料於每個交易日收盤後陸續公布（法人約 15:00、融資約 21:00）。白線為加權指數（右軸）。<Help id="mktchips" /></div>

      {insights.length > 0 && (
        <div className="card">
          <div className="card-title">今日重點</div>
          <ul className="insights">{insights.map((x, i) => <li key={i} className={x.tone}>{x.text}</li>)}</ul>
          <div className="muted small">以上是資料的描述，不是買賣建議；籌碼只是判斷的其中一項依據。</div>
        </div>
      )}

      <div className="card">
        <div className="card-title">三大法人買賣超 <span className="muted small">上市・億元</span><Help id="chips" /></div>
        {ok(inst) ? (() => {
          const vals = dates.map((d) => iBy.get(d)?.[who] ?? null);
          let a = 0;
          const cumv = vals.map((v) => (a += v || 0));
          const sum = WHO.map((w) => { const v = inst.map((d) => d[w.v]); return { w, d1: v[v.length - 1], d5: sumLast(v, 5), d20: sumLast(v, 20), d60: sumLast(v, 60), st: streak(v) }; });
          return (
            <>
              <div className="trend-tools">
                <Seg small value={who} onChange={setWho} options={WHO} />
                <Seg small value={cum ? 'c' : 'd'} onChange={(v) => setCum(v === 'c')} options={[{ v: 'd', label: '每日' }, { v: 'c', label: '累計' }]} />
              </div>
              <ComboChart labels={labels} height={220}
                bars={cum ? undefined : { name: `${WHO.find((w) => w.v === who)!.label}`, values: vals, sign: true, fmt: yi }}
                lines={[...(cum ? [{ name: '累計', values: cumv, color: '#f5c542', fmt: yi }] : []), twLine]} />
              <div className="daily-wrap"><table className="sum-table">
                <thead><tr><th>億元</th><th>最新</th><th>5日</th><th>20日</th><th>60日</th><th>連續</th></tr></thead>
                <tbody>{sum.map((r) => (
                  <tr key={r.w.v}><td>{r.w.label}</td>
                    {[r.d1, r.d5, r.d20, r.d60].map((x, i) => <td key={i} className={tone(x)}>{sgn(x, Math.abs(x) < 10 ? 1 : 0)}</td>)}
                    <td className={tone(r.st)}>{r.st ? `${Math.abs(r.st)} 天${r.st > 0 ? '買' : '賣'}` : '—'}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          );
        })() : fail(inst, '法人資料')}
      </div>

      <div className="card">
        <div className="card-title">台指期法人未平倉 <span className="muted small">大台・淨口數（多單−空單）</span><Help id="futoi" /></div>
        {ok(oi) && oi.length ? (() => {
          const L = oi[oi.length - 1], P = oi[oi.length - 2];
          return (
            <>
              <div className="stats">
                <Stat label={`外資（${md(L.date)}）`} value={`${sgn(L.foreign)} 口`} className={tone(L.foreign)} />
                <Stat label="較前一日" value={P ? `${sgn(L.foreign - P.foreign)} 口` : '—'} className={P ? tone(L.foreign - P.foreign) : ''} />
                <Stat label="投信" value={`${sgn(L.trust)} 口`} className={tone(L.trust)} />
                <Stat label="自營商" value={`${sgn(L.dealer)} 口`} className={tone(L.dealer)} />
              </div>
              <ComboChart labels={labels} height={200}
                bars={{ name: '外資淨未平倉', values: dates.map((d) => oBy.get(d)?.foreign ?? null), sign: true, fmt: (v) => `${sgn(v)} 口` }}
                lines={[{ name: '投信', values: dates.map((d) => oBy.get(d)?.trust ?? null), color: '#b39ddb', fmt: (v) => `${sgn(v)} 口` }, twLine]} />
            </>
          );
        })() : fail(oi, '期貨法人資料')}
      </div>

      <div className="card">
        <div className="card-title">大盤融資融券 <span className="muted small">上市</span><Help id="margin" /></div>
        {ok(mg) && mg.length ? (() => {
          const L = mg[mg.length - 1];
          return (
            <>
              <div className="stats">
                <Stat label="融資餘額" value={`${fmtNum(Math.round(L.money))} 億`} />
                <Stat label="融資增減" value={yi(L.moneyChg)} className={tone(L.moneyChg)} />
                <Stat label="融券餘額" value={`${fmtNum(L.short)} 張`} />
                <Stat label="券資比" value={L.lots ? `${((L.short / L.lots) * 100).toFixed(2)}%` : '—'} />
              </div>
              <ComboChart labels={labels} height={190}
                bars={{ name: '融資增減', values: dates.map((d) => mBy.get(d)?.moneyChg ?? null), sign: true, fmt: yi }}
                lines={[{ name: '融資餘額', values: dates.map((d) => mBy.get(d)?.money ?? null), color: '#f5c542', axis: 'R', fmt: (v) => `${fmtNum(Math.round(v))} 億` }]} />
            </>
          );
        })() : fail(mg, '融資融券資料')}
      </div>

      <div className="card">
        <div className="card-title">選擇權 Put/Call 比 <span className="muted small">臺指選擇權・期交所提供最近約一個月</span><Help id="pcr" /></div>
        {ok(pcr) && pcr.length ? (() => {
          const L = pcr[pcr.length - 1];
          const pd = pcr.map((d) => d.date);
          return (
            <>
              <div className="stats">
                <Stat label={`未平倉 P/C（${md(L.date)}）`} value={`${L.oi.toFixed(1)}%`} />
                <Stat label="成交量 P/C" value={`${L.vol.toFixed(1)}%`} />
              </div>
              <ComboChart labels={pd.map(md)} height={190} fmtL={(v) => v.toFixed(0) + '%'}
                hlines={[{ value: 100, label: '100%' }]}
                lines={[
                  { name: '未平倉 P/C', values: pcr.map((d) => d.oi), color: '#4fc3f7', width: 2.2, fmt: (v) => v.toFixed(1) + '%' },
                  { name: '成交量 P/C', values: pcr.map((d) => d.vol), color: '#81c784', dash: true, fmt: (v) => v.toFixed(1) + '%' },
                  { ...twLine, values: pd.map((d) => tw.get(d) ?? null) },
                ]} />
            </>
          );
        })() : fail(pcr, 'P/C 比資料')}
      </div>

      <div className="card">
        <div className="card-title">期現貨價差 <span className="muted small">台指期近月收盤 − 加權指數收盤</span><Help id="basis" /></div>
        {ok(tx) && ok(twii) ? (() => {
          const b = dates.map(basis);
          const L = b[b.length - 1] ?? b.filter((x) => x != null).pop();
          return (
            <>
              <div className="stats"><Stat label="最新價差" value={L != null ? `${sgn(L)} 點（${L >= 0 ? '正價差' : '逆價差'}）` : '—'} className={tone(L)} /></div>
              <ComboChart labels={labels} height={180}
                bars={{ name: '價差', values: b, sign: true, fmt: (v) => `${sgn(v)} 點` }}
                lines={[twLine]} />
              <div className="muted small">期貨日盤 13:45 收盤、現貨 13:30 收盤，相差 15 分鐘的漲跌也會算進價差；結算日前後換月時會跳動。</div>
            </>
          );
        })() : fail(ok(tx) ? twii : tx, '台指期或加權指數資料')}
      </div>

      <div className="card">
        <div className="card-title">每日明細 <span className="muted small">新到舊</span></div>
        <div className="daily-wrap">
          <table className="daily-table">
            <thead><tr><th>日期</th><th>加權指數</th><th>漲跌</th><th>外資(億)</th><th>投信(億)</th><th>自營(億)</th><th>外資期貨(口)</th><th>融資增減(億)</th><th>P/C</th><th>價差</th></tr></thead>
            <tbody>{[...dates].reverse().slice(0, rows).map((d) => {
              const i = iBy.get(d), o = oBy.get(d), m = mBy.get(d), p = pBy.get(d), t = tw.get(d);
              const k = dates.indexOf(d), pt = k > 0 ? tw.get(dates[k - 1]) : undefined;
              const chg = t && pt ? t / pt - 1 : undefined;
              const bs = basis(d);
              return (
                <tr key={d}>
                  <td>{md(d)}</td><td>{t ? fmtNum(Math.round(t)) : '—'}</td>
                  <td className={tone(chg)}>{chg != null ? `${chg > 0 ? '+' : ''}${(chg * 100).toFixed(2)}%` : '—'}</td>
                  <td className={tone(i?.foreign)}>{sgn(i?.foreign, 1)}</td><td className={tone(i?.trust)}>{sgn(i?.trust, 1)}</td><td className={tone(i?.dealer)}>{sgn(i?.dealer, 1)}</td>
                  <td className={tone(o?.foreign)}>{sgn(o?.foreign)}</td><td className={tone(m?.moneyChg)}>{sgn(m?.moneyChg, 1)}</td>
                  <td>{p ? p.oi.toFixed(0) + '%' : '—'}</td><td className={tone(bs)}>{sgn(bs)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {dates.length > rows ? <button className="btn sm ghost" onClick={() => setRows(dates.length)}>顯示全部 {dates.length} 天</button>
          : rows > 10 && <button className="btn sm ghost" onClick={() => setRows(10)}>收合</button>}
      </div>
    </div>
  );
}

/** 市場首頁的摘要卡 */
export function TwChipsStrip() {
  const [inst, setInst] = useState<S<MktInstDay[]>>(null);
  const [oi, setOi] = useState<S<FutOiDay[]>>(null);
  const [pcr, setPcr] = useState<S<PcrDay[]>>(null);
  useEffect(() => {
    fetchMktInst().then(setInst).catch(() => setInst('err'));
    fetchFutOi().then(setOi).catch(() => setOi('err'));
    fetchPcr().then(setPcr).catch(() => setPcr('err'));
  }, []);
  const I = ok(inst) ? inst[inst.length - 1] : undefined;
  const O = ok(oi) ? oi[oi.length - 1] : undefined;
  const P = ok(pcr) ? pcr[pcr.length - 1] : undefined;
  const f5 = ok(inst) ? sumLast(inst.map((d) => d.foreign), 5) : undefined;
  const yi = (v?: number) => (v == null ? '…' : `${sgn(v, Math.abs(v) < 10 ? 1 : 0)} 億`);
  return (
    <div className="card">
      <div className="card-title">
        台股大盤籌碼 <span className="muted small">{I ? `${md(I.date)} 收盤後` : '法人・期貨・融資・選擇權'}</span>
        <button className="btn sm ghost push" onClick={() => go('twchips')}>每日趨勢 →</button>
      </div>
      <div className="stats">
        <Stat label="外資現貨" value={yi(I?.foreign)} className={tone(I?.foreign)} />
        <Stat label="外資近 5 日" value={yi(f5)} className={tone(f5)} />
        <Stat label="三大法人合計" value={yi(I?.total)} className={tone(I?.total)} />
        <Stat label="外資台指期淨單" value={O ? `${sgn(O.foreign)} 口` : '…'} className={tone(O?.foreign)} help="futoi" />
        <Stat label="P/C 比（未平倉）" value={P ? `${P.oi.toFixed(0)}%` : '…'} help="pcr" />
      </div>
      {(inst === 'err' && oi === 'err') && <div className="muted small">暫時無法取得籌碼資料。</div>}
    </div>
  );
}
