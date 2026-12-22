import { describe, expect, it } from 'vitest';
import { capWeights, decide, ridge, runBacktest, runEqualWeight, signalDays, simulate, universeAt } from './engine';
import { factorValue, knownRevenueMonth, rankScore } from './factors';
import { bootstrapCI, excess, invNorm, luckySharpe, monthly, perf, randomTest, rng, testFactors, yearly } from './metrics';
import { mergeSeries, parseRevenueTable, trimSeries } from './data';
import { advanceLive, decidedInTime, liveResult, nextSignalDate, startLive } from './live';
import { buildPanel, cleanSeries, strToDay } from './panel';
import type { Panel, QuantConfig, RawSeries, Rebalance } from './types';

const CFG: QuantConfig = {
  market: 'TW', topN: 20, hold: 5, freq: 'M', anchor: 10, weights: { mom6: 1 }, weighting: 'fixed', learnWindow: 36, buffer: 0.5,
  sizing: 'equal', band: 0.3, filterMa: 0, filterExposure: 0.5, stop: 0, capital: 1_000_000,
  costs: { fee: 0.001425 * 0.6, minFee: 20, tax: 0.003, slip: 0.001, limit: 0.1 },
};
/** 平日曆 */
function weekdays(from: string, n: number): number[] {
  const out: number[] = [];
  for (let d = strToDay(from); out.length < n; d++) if ((((d + 3) % 7) + 7) % 7 < 5) out.push(d);
  return out;
}
/** 產生 n 檔隨機漫步股票；drift(i, t) 可植入可預測的報酬 */
function fake(n: number, days: number, seed = 1, drift: (i: number, t: number) => number = () => 0, vol = 0.015): RawSeries[] {
  const day = Int32Array.from(weekdays('2018-01-01', days)), r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  return Array.from({ length: n }, (_, i) => {
    const c = new Float32Array(days), o = new Float32Array(days), v = new Float32Array(days);
    let p = 50 + i;
    for (let t = 0; t < days; t++) {
      const prev = p;
      p *= 1 + Math.max(-0.09, Math.min(0.09, drift(i, t) + vol * gauss()));
      c[t] = p; o[t] = t ? prev * (1 + 0.3 * vol * gauss()) : p; v[t] = 1e6 * (n - i * 0.5);
    }
    return { symbol: `${1000 + i}.TW`, name: `股${i}`, day, o, c, a: c.slice(), v };
  });
}
const panelOf = (s: RawSeries[]): Panel => buildPanel('TW', s, { ...s[0], symbol: '0050.TW', name: 'ETF' });

describe('資料整理', () => {
  it('台股沒有還原的減資會被修正，不影響之後的價格', () => {
    const s = fake(1, 60)[0];
    const c = s.c.slice(), o = s.o.slice();
    for (let t = 30; t < 60; t++) { c[t] *= 2; o[t] *= 2; }
    const x = cleanSeries({ ...s, c, o, a: c }, 'TW');
    expect(x.fixes).toBe(1);
    for (let t = 1; t < 60; t++) expect(Math.abs(x.c[t] / x.c[t - 1] - 1)).toBeLessThan(0.105);
    expect(x.c[59]).toBeCloseTo(c[59], 3);
  });
  it('只有前一天收盤價報錯時，不會誤判成減資去改更早的價格', () => {
    const s = fake(1, 40)[0], c = s.c.slice(), o = s.o.slice();
    for (let t = 0; t < 40; t++) { c[t] = 100; o[t] = 100; }
    c[20] = 109; o[21] = 96; c[21] = 104; // 開盤比錯誤的前收低 12%，但收盤只差 5%
    const x = cleanSeries({ ...s, c, o, a: c }, 'TW');
    expect(x.fixes).toBe(0);
    expect(x.c[0]).toBe(100);
  });
  it('單日錯誤報價會被刪除，停牌日（量 0）不算成交', () => {
    const s = fake(1, 40)[0];
    const c = s.c.slice(); c[20] *= 1.6; c[10] = c[9];
    const v = s.v.slice(); v[10] = 0;
    const x = cleanSeries({ ...s, c, a: c, v }, 'TW');
    expect(x.day.length).toBe(38);
    expect([...x.day]).not.toContain(s.day[20]);
    expect([...x.day]).not.toContain(s.day[10]);
  });
  it('還原開盤價＝開盤 × 還原收盤 ÷ 收盤；停牌沿用前收', () => {
    const s = fake(3, 50);
    s[1].a = s[1].c.map((x, t) => (t < 25 ? x * 0.95 : x));
    s[1].v = s[1].v.map((x, t) => (t === 30 ? 0 : x)); s[1].c[30] = s[1].c[29]; s[1].a[30] = s[1].a[29];
    const p = panelOf(s);
    expect(p.open[1][10]).toBeCloseTo(s[1].o[10] * 0.95, 4);
    expect(p.has[1][30]).toBe(0);
    expect(p.close[1][30]).toBe(p.close[1][29]);
    expect(Number.isNaN(p.open[1][30])).toBe(true);
  });
});

describe('因子', () => {
  it('排名分數：−1 到 +1，同分取平均，缺值為 0', () => {
    expect(rankScore([3, 1, 2])).toEqual([1, -1, 0]);
    expect(rankScore([1, 1, 5])).toEqual([-0.5, -0.5, 1]);
    expect(rankScore([NaN, 1, 2])).toEqual([0, -1, 1]);
  });
  it('營收只使用當時已公布的月份', () => {
    const f = (d: string) => { const m = knownRevenueMonth(d); return `${Math.floor(m / 12)}-${(m % 12) + 1}`; };
    expect(f('2026-03-10')).toBe('2026-2');
    expect(f('2026-03-09')).toBe('2026-1');
    expect(f('2026-01-05')).toBe('2025-11');
    expect(f('2026-01-12')).toBe('2025-12');
  });
  it('營收年增率：負營收是有效資料、最新月缺值用前一個月、基期不是正數就不算', () => {
    const p = panelOf(fake(3, 600)); // 2018-01 起
    const months = Array.from({ length: 40 }, (_, k) => { const x = 2016 * 12 + k; return `${Math.floor(x / 12)}-${String((x % 12) + 1).padStart(2, '0')}`; });
    const base = months.map((_, k) => 100 + k), at = (ym: string) => months.indexOf(ym);
    const neg = Float64Array.from(base); neg[at('2019-02')] = -50;
    const miss = Float64Array.from(base); miss[at('2019-03')] = NaN;
    const bad = Float64Array.from(base, (x, k) => (k <= at('2018-03') && k >= at('2018-01') ? -10 : x));
    p.revenue = { months, val: [neg, miss, bad] };
    const t = p.dates.findIndex((d) => d >= '2019-04-10');
    const sum = (v: ArrayLike<number>, e: string, off = 0) => [0, 1, 2].reduce((s, k) => s + v[at(e) - k - off], 0);
    expect(factorValue(p, 'revenue', 0, t)).toBeCloseTo(sum(neg, '2019-03') / sum(neg, '2019-03', 12) - 1, 12);
    expect(factorValue(p, 'revenue', 1, t)).toBeCloseTo(sum(miss, '2019-02') / sum(miss, '2019-02', 12) - 1, 12);
    expect(factorValue(p, 'revenue', 2, t)).toBeNaN();
  });
  it('動能與高點', () => {
    const p = panelOf(fake(2, 400));
    const c = p.close[1];
    expect(factorValue(p, 'mom', 1, 300)).toBeCloseTo(c[279] / c[48] - 1, 12);
    expect(factorValue(p, 'mom6', 1, 300)).toBeCloseTo(c[300] / c[174] - 1, 12);
    expect(factorValue(p, 'high', 1, 300)).toBeCloseTo(c[300] / Math.max(...c.slice(49, 301)), 12);
  });
});

describe('換股日', () => {
  const p = panelOf(fake(2, 300));
  it('每月第一個 10 日以後的交易日', () => {
    const d = signalDays(p, { freq: 'M', anchor: 10 }, 0, p.dates.length - 1).map((t) => p.dates[t]);
    expect(d.slice(0, 4)).toEqual(['2018-01-10', '2018-02-12', '2018-03-12', '2018-04-10']);
  });
  it('每週最後一個交易日', () => {
    const d = signalDays(p, { freq: 'W', anchor: 0 }, 0, 20).map((t) => p.dates[t]);
    expect(d).toEqual(['2018-01-05', '2018-01-12', '2018-01-19', '2018-01-26']);
    const w2 = signalDays(p, { freq: '2W', anchor: 0 }, 0, 30);
    expect(w2.every((t, k) => !k || t - w2[k - 1] === 10)).toBe(true);
  });
});

describe('決策不偷看未來', () => {
  for (const weighting of ['fixed', 'learn'] as const) {
    it(`${weighting}：竄改訊號日之後的價格，之前的決策完全不變`, () => {
      const s = fake(30, 700, 3);
      const cfg: QuantConfig = { ...CFG, weighting, learnWindow: 12, weights: { mom: 1, mom6: 0.5, lowvol: 1, high: 1, trend: 1, week: -0.3, volume: 0.2 }, filterMa: 100 };
      const p = panelOf(s);
      const cut = signalDays(p, cfg, 560, 699)[1];
      const s2 = s.map((x) => {
        const y = { ...x, o: x.o.slice(), c: x.c.slice(), v: x.v.slice() };
        const r = rng(99);
        for (let t = cut + 1; t < 700; t++) { const k = 0.6 + r() * 0.8; y.c[t] = x.c[cut] * k; y.o[t] = x.c[cut] * k; y.v[t] = x.v[t] * k * 5; }
        y.a = y.c;
        return y;
      });
      // 直接用未清理的價格重建，確認決策只依賴過去
      const p2 = buildPanel('US', s2, { ...s2[0], symbol: 'B', name: 'B' }), p1 = buildPanel('US', s, { ...s[0], symbol: 'B', name: 'B' });
      const a = decide(p1, cfg, { start: 520, end: cut }), b = decide(p2, cfg, { start: 520, end: cut });
      expect(a.length).toBeGreaterThan(2);
      expect(b.map((r) => [r.t, r.exposure, r.picks.map((k) => [k.i, +k.score.toFixed(10)])])).toEqual(a.map((r) => [r.t, r.exposure, r.picks.map((k) => [k.i, +k.score.toFixed(10)])]));
    });
  }
  it('執行日一定在訊號日之後一個交易日', () => {
    const p = panelOf(fake(25, 600, 5));
    for (const r of decide(p, CFG, { start: 300, end: 599 })) if (r.exec >= 0) expect(r.exec).toBe(r.t + 1);
  });
});

describe('成交與成本', () => {
  it('手算對照：買進、換股、賣出的每一塊錢', () => {
    const day = Int32Array.from(weekdays('2020-01-01', 6));
    const mk = (symbol: string, o: number[], c: number[]): RawSeries => ({ symbol, name: symbol, day, o: Float32Array.from(o), c: Float32Array.from(c), a: Float32Array.from(c), v: new Float32Array(6).fill(1e6) });
    const p = panelOf([mk('1111.TW', [100, 100, 102, 104, 103, 103], [100, 101, 103, 104, 103, 103]), mk('2222.TW', [50, 50, 50, 50, 51, 52], [50, 50, 50, 50, 52, 52])]);
    const reb = (t: number, i: number): Rebalance => ({ t, exec: t + 1, members: [0, 1], picks: [{ i, rank: 1, score: 1, w: 1 }], exposure: 1, weights: {} });
    const c = CFG.costs;
    const r = simulate(p, { ...CFG, hold: 1 }, [reb(0, 0), reb(2, 1)], 0, 5);
    // 第 1 天開盤 100 買進：成交價 100.1
    const gross0 = 1_000_000 / (1 + c.fee), units0 = gross0 / (100 * 1.001);
    // 第 3 天開盤 104 賣出：成交價 103.896，扣手續費與證交稅
    const g1 = units0 * 104 * 0.999, net1 = g1 * (1 - c.fee - c.tax);
    const units1 = net1 / (1 + c.fee) / (50 * 1.001);
    expect(r.equity[0]).toBe(1_000_000);
    expect(r.equity[1]).toBeCloseTo(units0 * 101, 2);
    expect(r.equity[3]).toBeCloseTo(units1 * 50, 2);
    expect(r.equity[5]).toBeCloseTo(units1 * 52, 2);
    expect(r.trades[0].ret).toBeCloseTo(net1 / 1_000_000 - 1, 8);
    expect(r.trades[0].reason).toBe('rank');
    expect(r.cash).toBeCloseTo(0, 4);
  });
  it('資產變化＝所有交易損益的總和', () => {
    const p = panelOf(fake(30, 900, 8));
    for (const cfg of [CFG, { ...CFG, stop: 0.08 }, { ...CFG, filterMa: 60 }, { ...CFG, sizing: 'invvol' as const, freq: 'W' as const, band: 0.1 }]) {
      const r = runBacktest(p, cfg, 300, 899);
      const pnl = r.trades.reduce((s, x) => s + x.pnl, 0);
      expect(r.equity[r.equity.length - 1] - cfg.capital).toBeCloseTo(pnl, 2);
      expect(Math.min(...r.invested)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...r.invested)).toBeLessThanOrEqual(1 + 1e-9);
      expect(r.cash).toBeGreaterThanOrEqual(-1e-6);
    }
  });
  it('開盤漲停買不到、跌停賣不掉', () => {
    const day = Int32Array.from(weekdays('2020-01-01', 5));
    const mk = (symbol: string, o: number[], c: number[]): RawSeries => ({ symbol, name: symbol, day, o: Float32Array.from(o), c: Float32Array.from(c), a: Float32Array.from(c), v: new Float32Array(5).fill(1e6) });
    const p = panelOf([mk('1111.TW', [100, 110, 100, 90, 85], [100, 110, 100, 90, 85]), mk('2222.TW', [50, 50, 50, 50, 50], [50, 50, 50, 50, 50])]);
    const reb = (t: number, i: number): Rebalance => ({ t, exec: t + 1, members: [0, 1], picks: [{ i, rank: 1, score: 1, w: 1 }], exposure: 1, weights: {} });
    expect(simulate(p, CFG, [reb(0, 0)], 0, 4).trades).toHaveLength(0); // 第 1 天開盤漲停
    const r = simulate(p, CFG, [reb(1, 0), reb(2, 1)], 0, 4); // 第 2 天買進，第 3 天跌停賣不掉，第 4 天才賣
    expect(r.trades.find((x) => x.i === 0)!.exit).toBe(4);
  });
  it('停損：收盤跌破後隔天開盤賣出，下次換股前不買回', () => {
    const s = fake(25, 700, 4, (i, t) => (i === 3 && t > 420 ? -0.02 : 0.001));
    const p = panelOf(s);
    const r = runBacktest(p, { ...CFG, stop: 0.1 }, 300, 699);
    for (const x of r.trades.filter((k) => k.reason === 'stop')) {
      expect(p.close[x.i][x.exit - 1]).toBeLessThanOrEqual(x.entryPx * 0.9 + 1e-9);
    }
  });
  it('權重上限與等權重', () => {
    expect(capWeights([1, 1, 1, 1], 0.5)).toEqual([0.25, 0.25, 0.25, 0.25]);
    const w = capWeights([10, 1, 1, 1, 1], 0.4);
    expect(w[0]).toBeCloseTo(0.4, 9);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });
});

describe('股票池', () => {
  it('依當時的成交金額排名，未滿一年不列入', () => {
    const s = fake(10, 400);
    s[0] = { ...s[0], day: s[0].day.slice(200), o: s[0].o.slice(200), c: s[0].c.slice(200), a: s[0].a.slice(200), v: s[0].v.slice(200) };
    const p = panelOf([...s, ...fake(1, 400, 77).map((x) => ({ ...x, symbol: '0050.TW' }))].slice(0, 10));
    expect(universeAt(p, 380, 5)).not.toContain(0);
    expect(universeAt(p, 380, 5)).toHaveLength(5);
  });
});

describe('學習與檢驗', () => {
  it('嶺迴歸還原已知係數', () => {
    const r = rng(2), rows = Array.from({ length: 400 }, () => [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
    const b = ridge(rows, rows.map((x) => 0.5 * x[0] - 0.3 * x[1]), 1e-6);
    expect(b[0]).toBeCloseTo(0.5, 3); expect(b[1]).toBeCloseTo(-0.3, 3); expect(b[2]).toBeCloseTo(0, 3);
  });
  // 植入「每檔股票有固定的強弱」：動能因子應該有效
  const skill = panelOf(fake(40, 1300, 6, (i) => ((i * 7) % 40 - 20) * 0.00012, 0.012));
  const noise = panelOf(fake(40, 1300, 6, () => 0, 0.012));
  const cfg: QuantConfig = { ...CFG, topN: 40, hold: 8, weights: { mom6: 1, week: -1 }, weighting: 'learn', learnWindow: 24 };
  it('有規律的市場：學到動能為正、IC 顯著、贏過隨機', () => {
    const r = runBacktest(skill, cfg, 600, 1299);
    expect(r.rebs[r.rebs.length - 1].weights.mom6!).toBeGreaterThan(0.5);
    const f = testFactors(skill, cfg, r.rebs);
    expect(f.tests.find((x) => x.id === 'mom6')!.t).toBeGreaterThan(4);
    const g = f.tests[0].groups;
    expect(g[4]).toBeGreaterThan(g[0]);
    expect(randomTest(skill, cfg, r.rebs, 300)!.beat).toBeGreaterThan(0.95);
  });
  it('純雜訊市場：贏過隨機的比例不極端，綜合分數沒有顯著預測力', () => {
    const beats: number[] = [];
    for (let k = 0; k < 6; k++) {
      const p = panelOf(fake(40, 900, 100 + k, () => 0, 0.012));
      const r = runBacktest(p, { ...cfg, weighting: 'fixed' }, 300, 899);
      beats.push(randomTest(p, cfg, r.rebs, 200)!.beat);
    }
    const m = beats.reduce((a, b) => a + b, 0) / beats.length;
    expect(m).toBeGreaterThan(0.2); expect(m).toBeLessThan(0.8);
    const f = testFactors(noise, { ...cfg, weighting: 'fixed' }, runBacktest(noise, { ...cfg, weighting: 'fixed' }, 300, 1299).rebs);
    expect(Math.abs(f.tests[0].t)).toBeLessThan(3);
  });
  it('等權重對照組幾乎持有整個股票池', () => {
    const r = runEqualWeight(skill, cfg, 600, 1299);
    expect(r.holdings.length).toBeGreaterThan(35);
  });
});

describe('績效統計', () => {
  it('年化、回撤與恢復天數', () => {
    const eq = [100, 110, 99, 105, 120];
    const x = perf(eq);
    expect(x.total).toBeCloseTo(0.2, 12);
    expect(x.mdd).toBeCloseTo(-0.1, 12);
    expect(x.mddFrom).toBe(1); expect(x.mddTo).toBe(2); expect(x.mddDays).toBe(3);
  });
  it('月、年報酬', () => {
    const d = ['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-30', '2026-02-02'];
    const m = monthly(d, [100, 110, 121, 132, 145.2]);
    expect(m.map((x) => x.ym)).toEqual(['2025-12', '2026-01', '2026-02']);
    expect(m[1].r).toBeCloseTo(0.2, 12);
    expect(yearly(d, [100, 110, 121, 132, 145.2])[1].r).toBeCloseTo(0.32, 12);
    expect(excess(d, [100, 110, 121, 132, 145.2], [100, 100, 100, 100, 100]).mean).toBeCloseTo((0.1 + 0.2 + 0.1) / 3, 12);
  });
  it('拔靴區間包含真實平均；常態反函數；多重測試運氣', () => {
    const r = rng(4), d = Array.from({ length: 120 }, () => (r() - 0.5) * 0.06 + 0.005);
    const [a, b] = bootstrapCI(d);
    const m = d.reduce((s, x) => s + x, 0) / d.length * 12;
    expect(a).toBeLessThan(m); expect(b).toBeGreaterThan(m); expect(b - a).toBeLessThan(0.15);
    expect(invNorm(0.975)).toBeCloseTo(1.96, 3);
    expect(luckySharpe(1, 5)).toBe(0);
    expect(luckySharpe(20, 5)).toBeGreaterThan(luckySharpe(5, 5));
  });
});

describe('模擬上線', () => {
  const raw = fake(30, 760, 21);
  const cut = (n: number) => panelOf(raw.map((x) => trimSeries(x, x.day[n - 1])));
  const cfg: QuantConfig = { ...CFG, weights: { mom6: 1, lowvol: 0.5 }, freq: '2W' };
  it('每天推進一次，和隔很久才一次補算，決定完全相同', () => {
    const m0 = startLive(cut(600), cfg, '測試', 1);
    let a = m0;
    for (let n = 601; n <= 700; n++) a = advanceLive(cut(n), a, n);
    const b = advanceLive(cut(700), m0, 9999);
    expect(a.log.length).toBeGreaterThan(8);
    // 每天推進時，最後一天若不是週末前最後交易日就還不會產生訊號，但累積結果相同
    expect(a.log.map((x) => [x.d, x.p, x.e])).toEqual(b.log.map((x) => [x.d, x.p, x.e]));
    const r = liveResult(cut(700), a);
    expect(r.start).toBe(599);
    expect(r.bt.equity[0]).toBe(cfg.capital);
    expect(r.bt.equity.length).toBe(101);
    expect(r.missing).toEqual([]);
    expect(r.bt.holdings.length).toBe(cfg.hold);
  });
  it('已寫入的決定不會因為之後的資料而改變', () => {
    const m = advanceLive(cut(650), startLive(cut(600), cfg, 'x', 1), 2);
    const n = advanceLive(cut(700), m, 3);
    expect(n.log.slice(0, m.log.length)).toEqual(m.log);
    expect(advanceLive(cut(700), n, 4)).toBe(n);
  });
  it('補算標記與下次訊號日', () => {
    expect(decidedInTime('TW', '2026-12-23', Date.parse('2026-12-22T14:00:00Z'))).toBe(true);
    expect(decidedInTime('TW', '2026-12-23', Date.parse('2026-12-23T03:00:00Z'))).toBe(false);
    expect(nextSignalDate({ freq: 'M', anchor: 10 }, '2026-12-22')).toBe('2027-01-11');
    expect(nextSignalDate({ freq: 'M', anchor: 10 }, '2026-12-01')).toBe('2026-12-10');
    expect(nextSignalDate({ freq: 'W', anchor: 10 }, '2026-12-22')).toBe('2026-12-25');
    expect(nextSignalDate({ freq: 'M', anchor: 1 }, '2026-12-22')).toBe('2027-01-04'); // 跳過元旦與週末
  });
});

describe('資料合併', () => {
  const f = (a: number[]) => Float32Array.from(a);
  const base: RawSeries = { symbol: 'A', name: 'A', day: Int32Array.from([1, 2, 3, 4]), o: f([10, 11, 12, 13]), c: f([10, 11, 12, 13]), a: f([9, 9.9, 10.8, 11.7]), v: f([100, 100, 100, 100]) };
  it('除息後：更早的還原價依比例調整', () => {
    // 第 5 天除息，之前的還原價全部乘 0.95
    const inc: RawSeries = { ...base, day: Int32Array.from([3, 4, 5]), o: f([12, 13, 12.5]), c: f([12, 13, 12.6]), a: f([10.26, 11.115, 12.6]), v: f([100, 100, 200]) };
    const m = mergeSeries(base, inc)!;
    expect([...m.day]).toEqual([1, 2, 3, 4, 5]);
    expect(m.a[0]).toBeCloseTo(9 * 0.95, 4);
    expect(m.a[3]).toBeCloseTo(11.115, 4);
    expect(m.c[0]).toBeCloseTo(10, 5);
  });
  it('分割後：收盤與成交量一起調整；沒有重疊則要求重抓', () => {
    const inc: RawSeries = { ...base, day: Int32Array.from([4, 5]), o: f([1.3, 1.4]), c: f([1.3, 1.4]), a: f([1.17, 1.26]), v: f([1000, 900]) };
    const m = mergeSeries(base, inc)!;
    expect(m.c[0]).toBeCloseTo(1, 5); expect(m.v[0]).toBeCloseTo(1000, 2); expect(m.a[0]).toBeCloseTo(0.9, 5);
    expect(mergeSeries(base, { ...inc, day: Int32Array.from([8, 9]) })).toBeNull();
  });
  it('月營收彙總表：民國年月、本月、上月、去年同月', () => {
    const m = parseRevenueTable([{ 公司代號: '2330', 資料年月: '11511', '營業收入-當月營收': '343,614,000', '營業收入-上月營收': '367,473,000', '營業收入-去年當月營收': '276,058,000' }, { 公司代號: '合計', 資料年月: '11511' }]);
    expect(m['2330']).toEqual({ '2026-11': 343614, '2026-10': 367473, '2025-11': 276058 });
    expect(Object.keys(m)).toEqual(['2330']);
  });
});
