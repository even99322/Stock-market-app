// 每日趨勢圖：長條（左軸）＋折線（左軸或右軸），手指或滑鼠移動可查每天的數值
import { useState, type PointerEvent } from 'react';
import { useWidth } from './MiniCharts';

type V = (number | null | undefined)[];
export interface ComboBar { name: string; values: V; color?: string; /** 正值漲色、負值跌色 */ sign?: boolean; fmt?: (v: number) => string }
export interface ComboLine { name: string; values: V; color: string; axis?: 'L' | 'R'; dash?: boolean; fmt?: (v: number) => string; width?: number }
export interface HLine { value: number; axis?: 'L' | 'R'; label: string; color?: string }

const short = (v: number) => {
  const a = Math.abs(v);
  if (a < 1e-9) return '0';
  if (a >= 1e8) return (v / 1e8).toFixed(1) + '億';
  if (a >= 1e4) return (v / 1e4).toFixed(a >= 1e5 ? 0 : 1) + '萬';
  if (a >= 100) return v.toFixed(0);
  if (a >= 1) return v.toFixed(1);
  return v.toFixed(2);
};
const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

function domain(vals: number[], zero: boolean): [number, number] {
  if (!vals.length) return [0, 1];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1;
  return [zero && lo === 0 ? 0 : lo - pad, zero && hi === 0 ? 0 : hi + pad];
}
/** 三條刻度線：上下界與中間；跨過 0 時中間那條固定在 0 */
const ticks = ([lo, hi]: [number, number]) => [hi, lo < 0 && hi > 0 ? 0 : (hi + lo) / 2, lo];

export function ComboChart({ labels, bars, lines = [], hlines = [], height = 200, fmtL = short, fmtR = short }: {
  labels: string[]; bars?: ComboBar; lines?: ComboLine[]; hlines?: HLine[]; height?: number;
  fmtL?: (v: number) => string; fmtR?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [ref, W] = useWidth();
  const n = labels.length;
  const L = [...(bars ? bars.values.filter(fin) : []), ...lines.filter((l) => l.axis !== 'R').flatMap((l) => l.values.filter(fin)), ...hlines.filter((h) => h.axis !== 'R').map((h) => h.value)];
  const R = [...lines.filter((l) => l.axis === 'R').flatMap((l) => l.values.filter(fin)), ...hlines.filter((h) => h.axis === 'R').map((h) => h.value)];
  if (!n || (!L.length && !R.length)) return <div className="muted pad small">沒有資料</div>;
  const dL = domain(L, !!bars), dR = domain(R, false);
  const hasL = L.length > 0, hasR = R.length > 0;
  const H = height, padT = 8, padB = 20, padL = hasL ? 44 : 6, padR = hasR ? 48 : 6;
  const pw = Math.max(10, W - padL - padR), ph = H - padT - padB;
  const gw = pw / n;
  const x = (i: number) => padL + gw * (i + 0.5);
  const yL = (v: number) => padT + ((dL[1] - v) / (dL[1] - dL[0] || 1)) * ph;
  const yR = (v: number) => padT + ((dR[1] - v) / (dR[1] - dR[0] || 1)) * ph;
  const step = Math.max(1, Math.ceil(56 / gw));
  const bw = Math.max(1, Math.min(18, gw * 0.7));
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - padL) / gw);
    setHover(i >= 0 && i < n ? i : null);
  };
  const hi = hover ?? n - 1;
  const show = (s: { values: V; fmt?: (v: number) => string }, f: (v: number) => string) => (fin(s.values[hi]) ? (s.fmt || f)(s.values[hi]!) : '—');
  return (
    <div className="mini-chart combo" ref={ref}>
      <div className="combo-legend">
        <b>{labels[hi]}{hover == null ? '（最新）' : ''}</b>
        {bars && <span><i style={{ background: bars.sign ? 'var(--up)' : bars.color }} />{bars.name} <em className={bars.sign && fin(bars.values[hi]) ? (bars.values[hi]! > 0 ? 'up' : bars.values[hi]! < 0 ? 'down' : '') : ''}>{show(bars, fmtL)}</em></span>}
        {lines.map((l) => <span key={l.name}><i style={{ background: l.color }} />{l.name} <em>{show(l, l.axis === 'R' ? fmtR : fmtL)}</em></span>)}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: 'block', touchAction: 'pan-y' }}
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)}>
        {hasL && ticks(dL).map((t, k) => (
          <g key={'l' + k}>
            <line x1={padL} x2={padL + pw} y1={yL(t)} y2={yL(t)} stroke="var(--line)" strokeDasharray={k === 1 ? '2 4' : undefined} opacity={0.6} />
            <text x={padL - 4} y={yL(t) + 4} textAnchor="end" fontSize={10} fill="var(--muted)">{fmtL(t)}</text>
          </g>
        ))}
        {hasR && ticks(dR).map((t, k) => (
          <text key={'r' + k} x={padL + pw + 4} y={yR(t) + 4} fontSize={10} fill="var(--muted)">{fmtR(t)}</text>
        ))}
        {bars && dL[0] < 0 && dL[1] > 0 && <line x1={padL} x2={padL + pw} y1={yL(0)} y2={yL(0)} stroke="var(--muted)" opacity={0.5} />}
        {bars && bars.values.map((v, i) => {
          if (!fin(v)) return null;
          const y0 = yL(Math.max(dL[0], Math.min(0, dL[1]))), y1 = yL(v);
          return <rect key={i} x={x(i) - bw / 2} y={Math.min(y0, y1)} width={bw} height={Math.max(1, Math.abs(y1 - y0))}
            fill={bars.sign ? (v >= 0 ? 'var(--up)' : 'var(--down)') : bars.color || '#7aa2ff'} opacity={hover == null || hover === i ? 0.85 : 0.45} />;
        })}
        {hlines.map((h) => {
          const y = h.axis === 'R' ? yR(h.value) : yL(h.value);
          return (
            <g key={h.label}>
              <line x1={padL} x2={padL + pw} y1={y} y2={y} stroke={h.color || 'var(--muted)'} strokeDasharray="5 4" />
              <text x={padL + 4} y={y - 3} fontSize={10} fill={h.color || 'var(--muted)'}>{h.label}</text>
            </g>
          );
        })}
        {lines.map((l) => {
          const y = l.axis === 'R' ? yR : yL;
          let d = '', pen = false;
          l.values.forEach((v, i) => {
            if (!fin(v)) { pen = false; return; }
            d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true;
          });
          return <path key={l.name} d={d} fill="none" stroke={l.color} strokeWidth={l.width ?? 1.8} strokeDasharray={l.dash ? '4 3' : undefined} />;
        })}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + ph} stroke="var(--text)" opacity={0.35} />}
        {hover != null && lines.map((l) => fin(l.values[hover]) && (
          <circle key={l.name} cx={x(hover)} cy={(l.axis === 'R' ? yR : yL)(l.values[hover]!)} r={3.5} fill={l.color} />
        ))}
        {labels.map((lb, i) => ((n - 1 - i) % step === 0 ? (
          <text key={i} x={x(i)} y={H - 5} textAnchor="middle" fontSize={10} fill="var(--muted)">{lb}</text>
        ) : null))}
      </svg>
    </div>
  );
}
