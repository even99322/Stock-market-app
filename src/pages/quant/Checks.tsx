import { useEffect, type ReactNode } from 'react';
import { BarChart } from '../../components/MiniCharts';
import { Help, Spinner } from '../../components/ui';
import { fmtPct } from '../../lib/format';
import { ORIGIN, UNPROVEN } from '../../lib/quant/defaults';
import { factorDef } from '../../lib/quant/factors';
import { luckySharpe } from '../../lib/quant/metrics';
import type { Checks, Grade, Report } from '../../lib/quant/report';
import { isDefault, runChecks, triesOf, type Run } from '../../lib/quant/session';
import type { FactorId, QMarket } from '../../lib/quant/types';
import { C_MODEL, Heat, Hist } from './charts';

const s1 = (v: number) => fmtPct(v, true, 1);
const ICON: Record<Grade, string> = { good: '✓', warn: '△', bad: '✕' };
const WORD: Record<Grade, string> = { good: '通過', warn: '不確定', bad: '沒通過' };

function Item({ g, title, help, result, children }: { g: Grade; title: string; help?: string; result: ReactNode; children?: ReactNode }) {
  return (
    <div className="card q-check">
      <div className="q-check-head"><span className={`q-grade ${g}`}><b aria-hidden>{ICON[g]}</b>{WORD[g]}</span><span className="grow"><b>{title}</b>{help && <> <Help id={help} /></>}</span></div>
      <div>{result}</div>
      {children}
    </div>
  );
}

export function gradeAll(r: Report, c: Checks) {
  const S = r.segs.find((s) => s.id === 'out') ?? r.segs[0];
  const ic = c.factor.tests.find((t) => t.id === 'score');
  const an = c.anchors.map((a) => a.cagr - a.ew);
  const near = c.sens.cagr.flatMap((row, i) => row.map((x) => x - c.sens.ew[i]));
  const g = (x: boolean, y: boolean): Grade => (x ? 'good' : y ? 'warn' : 'bad');
  return {
    S, ic, an, near,
    oos: g(S.ci[0] > 0, S.vsEw.ann > 0),
    random: c.random ? g(c.random.beat >= 0.95, c.random.beat >= 0.8) : 'warn' as Grade,
    ic_: ic ? g(ic.t >= 2, ic.t >= 1) : 'warn' as Grade,
    cost: g(c.cost2.model - c.cost2.ew > 0.02, c.cost2.model > c.cost2.ew),
    day: g(an.every((x) => x > 0), an.filter((x) => x > 0).length >= an.length * 0.7),
    para: g(near.filter((x) => x > 0).length >= near.length * 0.9, near.filter((x) => x > 0).length >= near.length * 0.6),
  };
}

export function ChecksTab({ mk, run, report: r }: { mk: QMarket; run: Run; report: Report }) {
  useEffect(() => { runChecks(mk); }, [mk, r]);
  const c = run.checks;
  if (!c) return <div className="card"><div className="row gap"><Spinner /><span>檢驗中：500 組隨機投組、成本加倍、換股日與參數測試…</span></div></div>;
  const G = gradeAll(r, c), { S, ic } = G;
  const all: Grade[] = [G.oos, G.random, G.ic_, G.cost, G.day, G.para];
  const own = !isDefault(mk, r.cfg), tries = triesOf(mk), years = S.model.years;
  const n = { good: all.filter((x) => x === 'good').length, warn: all.filter((x) => x === 'warn').length, bad: all.filter((x) => x === 'bad').length };
  const verdict = !own && UNPROVEN[mk] ? '證據互相矛盾：挑規則的那段期間沒有通過門檻，之後幾年卻表現很好。先當作練習，不要當成可靠的規則。'
    : n.bad >= 3 || G.oos === 'bad' ? '證據不足：歷史成績很可能只是運氣或整體市場上漲，不適合照著投入真錢。'
      : G.oos === 'good' && n.good >= 5 ? '歷史證據算紮實，但未來仍可能失效。建議先模擬上線一段時間再判斷。'
        : n.good >= 4 ? '有優勢的跡象，但最關鍵的一項（沒看過的資料贏多少）還不能排除運氣。適合先模擬上線，累積新的證據。'
          : '有一些跡象，但證據不夠強。可以拿來學習與觀察，先用模擬上線累積新的證據。';
  const cur: [number, number] = [c.sens.pools.indexOf(r.cfg.topN), c.sens.holds.indexOf(r.cfg.hold)];
  const lo = Math.min(...c.anchors.map((a) => a.cagr)), hi = Math.max(...c.anchors.map((a) => a.cagr));
  return (
    <div className="q-col">
      <div className="card">
        <div className="card-title">這個成績可信嗎？</div>
        <div className="q-verdict">{(['good', 'warn', 'bad'] as Grade[]).map((k) => <span key={k} className={`q-grade ${k}`}><b aria-hidden>{ICON[k]}</b>{WORD[k]} {n[k]} 項</span>)}</div>
        <div>{verdict}</div>
        {c.outOnly && !own && <div className="muted small">下面每一項都只用 {c.from.slice(0, 7)} 以後的資料計算。挑規則時看過的年份一定會好看，不能拿來證明有效。</div>}
        {own && <div className="note warn">你改過參數。參數是看著這段歷史挑的，所以 2022 年以後對你的設定來說也不再是「沒看過」的資料，檢驗結果會偏樂觀；真正的考驗是模擬上線。</div>}
      </div>

      <Item g={G.oos} title={`${S.id === 'out' ? '在沒看過的資料上' : '這段期間'}，有贏股票池平均嗎？`} help="overfit"
        result={<>{S.from.slice(0, 7)} ～ {S.to.slice(0, 7)}，把每個月的差距平均後換算成一年，模型比股票池平均{S.vsEw.ann >= 0 ? '多' : '少'}賺 <b className="q-em">{fmtPct(Math.abs(S.vsEw.ann), false, 1)}</b>。考慮運氣後，真正的差距有九成機會落在 <b className="q-em">{s1(S.ci[0])} ～ {s1(S.ci[1])}</b> 之間{S.ci[0] > 0 ? '，整個範圍都大於 0。' : '，範圍包含 0，所以還不能排除只是運氣。'}</>} />

      {c.random && (
        <Item g={G.random} title="比隨機抽籤選股好嗎？" help="randomtest"
          result={<>用抽籤組成 500 個投組：同一個股票池、同樣檔數、每次換股的檔數與成本也相同。模型的年化報酬贏過其中 <b className="q-em">{fmtPct(c.random.beat, false, 1)}</b>；抽籤的中間值是 {s1(c.random.median)}。</>}>
          <Hist values={c.random.runs} mark={c.random.model} markLabel={`模型 ${s1(c.random.model)}`} />
        </Item>
      )}

      {ic && (
        <Item g={G.ic_} title="分數高的股票，之後真的漲比較多嗎？" help="ic"
          result={<>每次換股，把股票池依分數分成 5 組，看之後一期的平均報酬（年化）。分數和報酬的排名相關（IC）平均 <b className="q-em">{ic.mean.toFixed(3)}</b>，t 值 {ic.t.toFixed(1)}（大於 2 才算明顯）。</>}>
          <BarChart labels={['分數最低', '第 2 組', '第 3 組', '第 4 組', '分數最高']} height={170} format={(v) => fmtPct(v, true, 1)}
            series={[{ name: '平均年化報酬', color: C_MODEL, values: ic.groups.map((g) => g * c.factor.perYear) }]} sub={ic.groups.map((g) => fmtPct(g * c.factor.perYear, true, 0))} />
          <div className="daily-wrap"><table className="sum-table">
            <thead><tr><th>因子</th><th>IC</th><th>t 值</th><th>方向正確</th><th>高低組差距</th></tr></thead>
            <tbody>{c.factor.tests.filter((t) => t.id !== 'score').map((t) => (
              <tr key={t.id}><td>{factorDef(t.id as FactorId).name}</td><td>{t.mean.toFixed(3)}</td><td>{t.t.toFixed(1)}</td><td>{fmtPct(t.pos, false, 0)}</td><td>{s1((t.groups[4] - t.groups[0]) * c.factor.perYear)}</td></tr>
            ))}</tbody>
          </table></div>
          <div className="muted small">方向正確＝IC 大於 0 的期數比例；高低組差距＝最高分那組減最低分那組的年化報酬。</div>
        </Item>
      )}

      <Item g={G.cost} title="成本變成兩倍還有效嗎？" help="turnover"
        result={<>手續費、稅、滑價全部加倍後，模型年化 <b className="q-em">{s1(c.cost2.model)}</b>，股票池平均 {s1(c.cost2.ew)}。{c.cost2.model > c.cost2.ew ? '仍然領先。' : '優勢被成本吃掉了。'}</>} />

      <Item g={G.day} title="換股日剛好挑到好日子嗎？" help="rebalday"
        result={<>同一套規則，把換股日往後移幾天再跑一次，年化報酬在 <b className="q-em">{s1(lo)} ～ {s1(hi)}</b> 之間，{c.anchors.length} 種裡有 {G.an.filter((x) => x > 0).length} 種贏過股票池平均。</>}>
        <div className="daily-wrap"><table className="sum-table">
          <thead><tr><th>換股日</th>{c.anchors.map((a) => <th key={a.label}>{a.label}</th>)}</tr></thead>
          <tbody><tr><td>模型</td>{c.anchors.map((a) => <td key={a.label}>{fmtPct(a.cagr, false, 1)}</td>)}</tr><tr><td>股票池平均</td>{c.anchors.map((a) => <td key={a.label}>{fmtPct(a.ew, false, 1)}</td>)}</tr></tbody>
        </table></div>
      </Item>

      <Item g={G.para} title="換一組參數結果會差很多嗎？" help="sensitivity"
        result={<>改變股票池大小與持有檔數，{G.near.length} 種組合裡有 {G.near.filter((x) => x > 0).length} 種贏過同樣大小股票池的平均。如果只有某一格特別好、旁邊都很差，多半是巧合。</>}>
        <Heat rows={c.sens.pools.map((x) => `池 ${x} 檔`)} cols={c.sens.holds.map((x) => `買 ${x} 檔`)} v={c.sens.cagr} base={c.sens.ew} current={cur} corner="年化報酬" />
        <div className="muted small">大字是年化報酬，小字是和同一個股票池平均的差距；藍色較好、紅褐色較差，外框是目前設定。</div>
      </Item>

      {!own && (
        <div className="card">
          <div className="card-title">內建規則怎麼選出來的 <Help id="overfit" /></div>
          <ul className="lesson-ul small">{ORIGIN[mk].map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}

      <div className="card">
        <div className="card-title">還要知道的限制</div>
        <ul className="lesson-ul small">
          <li><b>試過幾組參數：</b>這台裝置上跑過 {Math.max(1, tries)} 組{tries > 1 ? `。就算每一組都沒有真本事，試 ${tries} 組裡最好的那組，夏普值平均也會因為運氣高出約 ${luckySharpe(tries, years).toFixed(2)}` : ''}。</li>
          <li><b>消失的股票：</b>{mk === 'TW' ? '日月光（舊）、晶電、新光金等已下市或合併的公司，Yahoo 沒有歷史資料，所以回測裡看不到它們。2017 年每月約少 3 檔（股票池 50 檔），2021 年以後幾乎沒有。' : '已下市或被併購的成分股沒有歷史資料，早年缺得較多，成績會偏樂觀。'}<Help id="survivor" /></li>
          <li><b>成交假設：</b>假設開盤價加上滑價就能全部成交{mk === 'TW' ? '；開盤漲停視為買不到、跌停視為賣不掉' : ''}。資金很大時會更難買到。</li>
        </ul>
      </div>
    </div>
  );
}
