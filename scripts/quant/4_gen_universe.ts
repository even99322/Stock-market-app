// 產生 src/lib/quant/universe.ts：候選股名單（各年度最佳成交金額名次、美股成分股期間）與台股月營收
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadPanel, loadRaw, WORK } from './load';
import { LIQ_DAYS, MIN_HISTORY } from '../../src/lib/quant/engine';
import { lookupName } from '../../src/lib/names';
const Y0 = 2013, Y1 = 2026, MAX = 65, REV0 = '2011-01';
const chr = (r: number) => (r > MAX ? '-' : String.fromCharCode(64 + Math.ceil(r / 5))); // A=1–5、B=6–10 … M=61–65
function ranks(mk: 'tw' | 'us') {
  const p = loadPanel(mk, 120), S = p.syms.length, T = p.dates.length;
  const best = p.syms.map(() => new Array(Y1 - Y0 + 1).fill(999));
  const sum = new Float64Array(S);
  const t0 = p.dates.findIndex((d) => d >= `${Y0}-01-01`);
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < S; i++) { sum[i] += p.value[i][t] || 0; if (t >= LIQ_DAYS) sum[i] -= p.value[i][t - LIQ_DAYS] || 0; }
    if (t < t0) continue;
    const y = +p.dates[t].slice(0, 4) - Y0, l: [number, number][] = [];
    for (let i = 0; i < S; i++) {
      if (p.first[i] < 0 || t - p.first[i] < MIN_HISTORY || p.last[i] < t - 4) continue;
      if (p.eligible && !p.eligible(i, t)) continue;
      l.push([i, sum[i]]);
    }
    l.sort((a, b) => b[1] - a[1]).slice(0, MAX).forEach(([i], k) => { if (k + 1 < best[i][y]) best[i][y] = k + 1; });
  }
  return { p, best };
}
const lines: Record<string, string[]> = { tw: [], us: [] };
const codes: string[] = [];
for (const mk of ['tw', 'us'] as const) {
  const { p, best } = ranks(mk);
  const { uni, names } = loadRaw(mk);
  const months = Object.keys(uni).sort();
  p.syms.forEach((s, i) => {
    const r = best[i].map(chr).join('');
    if (/^-+$/.test(r)) return;
    if (mk === 'tw') { codes.push(s.slice(0, 4)); lines.tw.push([s, (names as any)[s.slice(0, 4)] || p.names[i], r].join('|')); return; }
    // 成分股期間（月）：清單是月底的，下個月起可用；最後一個月仍在名單上則不設結束
    const on = months.map((m) => uni[m].includes(s));
    const spans: string[] = [];
    for (let k = 0; k < on.length; k++) {
      if (!on[k]) continue;
      let e = k, z = k;
      while (z + 1 < on.length && z - e < 7) { z++; if (on[z]) e = z; }
      const nx = (m: string) => { const v = +m.slice(0, 4) * 12 + +m.slice(5, 7); return `${Math.floor(v / 12)}-${String((v % 12) + 1).padStart(2, '0')}`; };
      // 最近一年內仍在名單上（只是名次掉到 120 名外）的視為仍是成分股
      spans.push(`${nx(months[k])}~${e >= on.length - 13 ? '' : nx(months[e])}`);
      if (e >= on.length - 13) break;
      k = e;
    }
    const zh = lookupName(s) || (names as any)[s] || p.names[i];
    lines.us.push([s, String(zh).replace(/,? (Inc|Corporation|Corp|Company|Co|plc|Ltd|N\.V|Incorporated|Holdings|Group)\.?$/g, '').replace(/^The /, '').replace(/ (and|&)$/, ''), r, spans.join(',')].join('|'));
  });
  for (const n of [20, 30, 40, 50]) for (const y of [2013, 2017, 2020]) {
    const k = lines[mk].filter((l) => [...l.split('|')[2]].slice(y - Y0).some((c) => c !== '-' && (c.charCodeAt(0) - 64) * 5 <= n + 5)).length;
    console.log(mk, 'pool', n, 'from', y, '→', k, 'symbols');
  }
}
let rev = 'months: [], rows: ``';
const RF = WORK + '/samples/tw_rev.json.gz';
if (existsSync(RF)) {
  const j = JSON.parse(gunzipSync(readFileSync(RF)).toString());
  const all = [...new Set(Object.values(j.rev as Record<string, Record<string, number>>).flatMap((x) => Object.keys(x)))].filter((m) => m >= REV0).sort();
  const rows = codes.filter((c) => j.rev[c]).map((c) => {
    const a = all.map((m) => (j.rev[c][m] == null ? '' : String(Math.round(j.rev[c][m] / 1000))));
    return `${c}:${a.join(',')}`;
  });
  console.log('revenue', rows.length, 'of', codes.length, 'codes', all[0], all[all.length - 1], 'missing', codes.filter((c) => !j.rev[c]).join(' '));
  rev = `first: '${all[0]}', n: ${all.length}, rows: \`${rows.join('\n')}\``;
} else rev = "first: '2011-01', n: 0, rows: ``";
const src = `// 由研究腳本產生，請勿手動修改。
// 名單來源：證交所每日成交行情（台股）、S&P 500 歷史成分股名單（美股）；營收來源：公開資訊觀測站每月營收彙總表。
// 每行：代號|名稱|${Y0}～${Y1} 各年度「半年平均成交金額」最佳名次（A＝1–5 名、B＝6–10 名…、- 表示 ${MAX} 名以外）|成分股期間（美股）
export const Y0 = ${Y0};
export const TW = \`${lines.tw.join('\n')}\`;
export const US = \`${lines.us.join('\n')}\`;
/** 台股月營收（百萬元），每行：代號:從 first 起每個月的營收，空白＝沒有資料 */
export const REV = { ${rev} };
`;
writeFileSync(fileURLToPath(new URL('../../src/lib/quant/universe.data.ts', import.meta.url)), src);
console.log('bytes', src.length);
