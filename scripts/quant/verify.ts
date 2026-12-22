// 用 verify.py（獨立的 Python 實作）比對 App 引擎：npx vite-node scripts/quant/verify.ts 2017-01-01 2026-12-31 '{"high":1,"week":1}'
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPanel } from './load';
import { DEFAULTS } from '../../src/lib/quant/defaults';
import { runBacktest, signalDays } from '../../src/lib/quant/engine';
import { perf } from '../../src/lib/quant/metrics';
import { staticRevenue } from '../../src/lib/quant/data';
const [from, to, w, anchor] = [process.argv[2] || '2016-01-01', process.argv[3] || '2021-12-31', process.argv[4] || '{"high":1,"week":1}', +(process.argv[5] || 10)];
const p = loadPanel('tw', 100); p.revenue = staticRevenue(p);
const s = p.dates.findIndex((d) => d >= from); let e = p.dates.findIndex((d) => d > to) - 1; if (e < 0) e = p.dates.length - 1;
const cfg = { ...DEFAULTS.TW, weights: JSON.parse(w), anchor };
const st = signalDays(p, cfg, s, e)[0] + 1, r = runBacktest(p, cfg, st, e), x = perf(r.equity);
console.log('app   ', p.dates[st], p.dates[e], 'CAGR', (x.cagr * 100).toFixed(4) + '%', 'Sharpe', x.sharpe.toFixed(4), 'MDD', (x.mdd * 100).toFixed(4) + '%', 'final', r.equity[r.equity.length - 1].toFixed(2));
console.log(execFileSync('python3', [fileURLToPath(new URL('./verify.py', import.meta.url)), from, to, w, String(anchor), '/tmp/indep.json']).toString().trim());
const j = JSON.parse(readFileSync('/tmp/indep.json', 'utf8'));
let mx = 0, at = ''; for (let k = 0; k < j.equity.length; k++) { const d = Math.abs(j.equity[k] / r.equity[k] - 1); if (d > mx) { mx = d; at = j.dates[k]; } }
let diff = 0; for (const q of r.rebs) { const a = q.picks.map((z) => p.syms[z.i]).sort().join(), b = (j.picks[p.dates[q.t]] || []).sort().join(); if (q.exec >= 0 && q.exec <= e && a !== b) { diff++; if (diff < 4) console.log('  名單不同', p.dates[q.t], a, '|', b); } }
console.log('天數', j.equity.length, r.equity.length, '最大相對誤差', mx.toExponential(2), at, '名單不同的次數', diff, '/', r.rebs.length);
