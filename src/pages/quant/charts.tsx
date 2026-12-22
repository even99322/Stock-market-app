// 量化分頁的圖表：資產曲線＋回撤、分布圖、熱度表
import { useMemo, useState, type PointerEvent, type ReactNode } from 'react';
import { useWidth } from '../../components/MiniCharts';
import { fmtPct } from '../../lib/format';

/** 三條曲線固定配色（深色底色盲可辨） */
export const C_MODEL = '#338ced', C_EW = '#d28e05', C_BENCH = '#e24d8b';

export interface Line { name: string; color: string; values: ArrayLike<number> }

const nice = (lo: number, hi: number): number[] => {
  // 對數刻度：以倍數顯示
  const c = [0.25, 0.5, 0.7, 1, 1.5, 2, 3, 4, 5, 7, 10, 15, 20, 30, 50, 100];
  const t = c.filter((x) => x >= lo && x <= hi);
  if (t.length > 6) return t.filter((_, i) => i % 2 === t.indexOf(1) % 2);
  if (t.length >= 3) return t;
  const step = (hi - lo) / 3;
  const mag = 10 ** Math.floor(Math.log10(step || 1)), s = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= step) || step;
  const out: number[] = [];
  for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-9; v += s) out.push(v);
  return out;
};
const linTicks = (lo: number): number[] => {
  const s = [0.02, 0.05, 0.1, 0.2, 0.25].find((k) => -lo / k <= 3.5) || 0.25;
  const out: number[] = [];
  for (let v = 0; v >= lo - 1e-9; v -= s) out.push(v);
  return out;
};

/**
 * 資產曲線（對數刻度，起點 = 1 倍）與回撤，共用同一條查詢線。
 * split：樣本外起點（索引），右側加淡底色。
 */
export function EquityChart({ dates, lines, split = -1, height = 230, ddHeight = 90, splitLabel = '沒看過的資料 →' }: {
  dates: string[]; lines: Line[]; split?: number; height?: number; ddHeight?: number; splitLabel?: string;
}) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const d = useMemo(() => {
    const n = dates.length;
    // 超過約 700 點時抽樣，避免手機重畫太慢；最後一天一定保留
    const step = Math.max(1, Math.floor(n / 700));
    const idx: number[] = [];
    for (let i = 0; i < n; i += step) idx.push(i);
    if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
    const eq = lines.map((l) => idx.map((i) => l.values[i] / l.values[0]));
    const dd = lines.map((l) => { let pk = 0; const all: number[] = []; for (let i = 0; i < n; i++) { pk = Math.max(pk, l.values[i]); all.push(l.values[i] / pk - 1); } return idx.map((i) => all[i]); });
    const v = eq.flat();
    return { idx, eq, dd, lo: Math.min(...v), hi: Math.max(...v), ddLo: Math.min(-0.02, ...dd.flat()) };
  }, [dates, lines]);
  const n = d.idx.length, padL = 40, padR = 8, pw = Math.max(10, W - padL - padR);
  const x = (k: number) => padL + (d.idx[k] / Math.max(1, dates.length - 1)) * pw;
  const xi = (i: number) => padL + (i / Math.max(1, dates.length - 1)) * pw;
  const l0 = Math.log(d.lo) - 0.03, l1 = Math.log(d.hi) + 0.03, H1 = height, H2 = ddHeight, top = 6, gap = 22;
  const y = (v: number) => top + ((l1 - Math.log(v)) / (l1 - l0 || 1)) * (H1 - top);
  const y2 = (v: number) => H1 + gap + (v / d.ddLo) * (H2 - 6);
  const path = (a: number[], f: (v: number) => number) => a.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${f(v).toFixed(1)}`).join('');
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), t = ((e.clientX - r.left - padL) / pw) * (dates.length - 1);
    if (t < -5 || t > dates.length + 5) return setHover(null);
    let a = 0, b = n - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (d.idx[m] <= t) a = m; else b = m; }
    setHover(t - d.idx[a] < d.idx[b] - t ? a : b);
  };
  const h = hover ?? n - 1;
  // 年份刻度（資料少於兩年改用月份）
  const long = dates.length > 500;
  const marks: { i: number; t: string }[] = [];
  for (let i = 1; i < dates.length; i++) {
    if (long ? dates[i].slice(0, 4) !== dates[i - 1].slice(0, 4) : dates[i].slice(0, 7) !== dates[i - 1].slice(0, 7)) marks.push({ i, t: long ? dates[i].slice(0, 4) : dates[i].slice(5, 7) + '月' });
  }
  const every = Math.max(1, Math.ceil(marks.length / Math.max(2, Math.floor(pw / 48))));
  const total = H1 + gap + H2 + 20;
  return (
    <div className="mini-chart" ref={ref}>
      <div className="combo-legend">
        <b>{dates[d.idx[h]]}</b>
        {lines.map((l, k) => <span key={l.name}><i style={{ background: l.color }} />{l.name} <em>{fmtPct(d.eq[k][h] - 1, true, 0)}</em> <span className="muted">（回撤 {fmtPct(d.dd[k][h], false, 0)}）</span></span>)}
      </div>
      <svg viewBox={`0 0 ${W} ${total}`} width={W} height={total} style={{ display: 'block', touchAction: 'pan-y' }}
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)} role="img" aria-label="資產曲線與回撤">
        {split > 0 && <rect x={xi(split)} y={top} width={Math.max(0, padL + pw - xi(split))} height={H1 + gap + H2 - top} fill="var(--text)" opacity={0.045} />}
        {split > 0 && <text x={xi(split) + 5} y={top + 12} fontSize={10.5} fill="var(--muted)">{splitLabel}</text>}
        {nice(d.lo, d.hi).map((t) => (
          <g key={t}><line x1={padL} x2={padL + pw} y1={y(t)} y2={y(t)} stroke="var(--grid)" /><text x={padL - 5} y={y(t) + 4} textAnchor="end" fontSize={10} fill="var(--muted)">{+t.toFixed(2)}×</text></g>
        ))}
        {linTicks(d.ddLo).map((t) => (
          <g key={'d' + t}><line x1={padL} x2={padL + pw} y1={y2(t)} y2={y2(t)} stroke="var(--grid)" /><text x={padL - 5} y={y2(t) + 4} textAnchor="end" fontSize={10} fill="var(--muted)">{Math.round(t * 100)}%</text></g>
        ))}
        <text x={padL + 4} y={H1 + gap - 7} fontSize={10.5} fill="var(--muted)">從最高點下跌的幅度（回撤）</text>
        {marks.filter((_, k) => k % every === 0).map((m) => <text key={m.i} x={xi(m.i)} y={total - 5} textAnchor="middle" fontSize={10} fill="var(--muted)">{m.t}</text>)}
        {[...lines.keys()].reverse().map((k) => <path key={k} d={path(d.eq[k], y)} fill="none" stroke={lines[k].color} strokeWidth={k ? 1.5 : 2.2} strokeLinejoin="round" />)}
        {[...lines.keys()].reverse().map((k) => <path key={'d' + k} d={path(d.dd[k], y2)} fill="none" stroke={lines[k].color} strokeWidth={k ? 1.2 : 1.8} strokeLinejoin="round" />)}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={top} y2={H1 + gap + H2} stroke="var(--text)" opacity={0.35} />}
        {hover != null && lines.map((l, k) => <circle key={k} cx={x(hover)} cy={y(d.eq[k][hover])} r={4} fill={l.color} stroke="var(--panel)" strokeWidth={2} />)}
      </svg>
    </div>
  );
}

/** 分布圖：隨機投組的年化報酬分布，標出模型落在哪裡 */
export function Hist({ values, mark, markLabel, height = 170 }: { values: number[]; mark: number; markLabel: string; height?: number }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const lo0 = Math.min(mark, ...values), hi0 = Math.max(mark, ...values), pad = (hi0 - lo0) * 0.05 || 0.01;
  const lo = lo0 - pad, hi = hi0 + pad, B = Math.min(36, Math.max(12, Math.floor(W / 14))), bw = (hi - lo) / B;
  const bins = new Array(B).fill(0);
  for (const v of values) bins[Math.min(B - 1, Math.floor((v - lo) / bw))]++;
  const max = Math.max(...bins), H = height, top = 24, bot = 20, px = W / B, mx = ((mark - lo) / (hi - lo)) * W;
  const ticks = [0.1, 0.5, 0.9].map((k) => lo + (hi - lo) * k);
  return (
    <div className="mini-chart" ref={ref}>
      <div className="combo-legend">{hover != null
        ? <><b>{fmtPct(lo + hover * bw, true, 1)} ～ {fmtPct(lo + (hover + 1) * bw, true, 1)}</b><span>{bins[hover]} 組隨機投組</span></>
        : <span>橫軸：年化報酬　高度：有幾組隨機投組落在這裡</span>}</div>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: 'block' }} onPointerLeave={() => setHover(null)} role="img" aria-label="隨機投組報酬分布">
        <line x1={0} x2={W} y1={H - bot} y2={H - bot} stroke="var(--line)" />
        {bins.map((b, i) => {
          const h = (b / max) * (H - top - bot);
          return (
            <g key={i} onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)}>
              <rect x={i * px} y={0} width={px} height={H} fill="transparent" />
              {b > 0 && <rect x={i * px + 1} y={H - bot - h} width={Math.max(1, px - 2)} height={h} rx={Math.min(3, px / 4)} fill="#7f8aa3" opacity={hover == null || hover === i ? 0.85 : 0.5} />}
            </g>
          );
        })}
        <line x1={mx} x2={mx} y1={18} y2={H - bot} stroke={C_MODEL} strokeWidth={2.5} />
        <text x={Math.min(W - 4, Math.max(4, mx))} y={12} textAnchor={mx > W * 0.7 ? 'end' : mx < W * 0.3 ? 'start' : 'middle'} fontSize={11.5} fontWeight={600} fill="var(--text)">{markLabel}</text>
        {ticks.map((t) => <text key={t} x={((t - lo) / (hi - lo)) * W} y={H - 5} textAnchor="middle" fontSize={10} fill="var(--muted)">{fmtPct(t, true, 0)}</text>)}
      </svg>
    </div>
  );
}

/** 熱度表：顏色深淺＝相對於基準的差距；藍＝較好、紅褐＝較差、灰＝差不多 */
export function Heat({ rows, cols, v, base, current, corner, onPick }: {
  rows: string[]; cols: string[]; v: number[][]; /** 每列的基準值 */ base: number[]; current?: [number, number]; corner: string; onPick?: (r: number, c: number) => void;
}) {
  const m = Math.max(0.02, ...v.flatMap((r, i) => r.map((x) => Math.abs(x - base[i]))));
  const bg = (d: number) => {
    const k = Math.min(1, Math.abs(d) / m);
    return `color-mix(in srgb, ${d >= 0 ? '#338ced' : '#c0563f'} ${Math.round(12 + k * 58)}%, #2a3243)`;
  };
  const cell = (r: number, c: number): ReactNode => {
    const d = v[r][c] - base[r], on = current && current[0] === r && current[1] === c;
    return (
      <td key={c} className={on ? 'on' : ''} style={{ background: bg(d) }} onClick={() => onPick?.(r, c)} title={`${rows[r]}・${cols[c]}：年化 ${fmtPct(v[r][c])}，比對照組 ${fmtPct(d)}`}>
        <b>{fmtPct(v[r][c], false, 1)}</b><small>{fmtPct(d, true, 1)}</small>
      </td>
    );
  };
  return (
    <div className="daily-wrap">
      <table className="q-heat">
        <thead><tr><th>{corner}</th>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={r}><th>{r}</th>{cols.map((_, j) => cell(i, j))}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** 因子分數條：−1（左）～ +1（右），中線為 0 */
export function ScoreBar({ v, w = 54 }: { v: number; w?: number }) {
  const c = w / 2, x = Math.max(-1, Math.min(1, v)) * (c - 1);
  return (
    <svg viewBox={`0 0 ${w} 10`} height={10} preserveAspectRatio="none" className="q-sbar" role="img" aria-label={v.toFixed(2)}>
      <rect x={0} y={3} width={w} height={4} rx={2} fill="var(--line)" />
      <rect x={x >= 0 ? c : c + x} y={2} width={Math.max(1, Math.abs(x))} height={6} rx={2} fill={x >= 0 ? '#338ced' : '#8a94a8'} />
      <line x1={c} x2={c} y1={0} y2={10} stroke="var(--muted)" />
    </svg>
  );
}
