// 量化分頁的資料載入、報告、下單換算
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./universe', () => {
  const mk = (n: number) => ({ symbol: `${1000 + n}.TW`, name: `測試${n}`, best: () => 5 });
  return { UNIVERSE: { TW: [{ symbol: '2330.TW', name: '台積電', best: () => 5 }, ...Array.from({ length: 24 }, (_, i) => mk(i))], US: [] }, REVENUE: { months: ['2024-01'], val: {} } };
});
const net = { calls: [] as string[], fail: new Set<string>(), down: new Set<string>(), stop: {} as Record<string, number>, now: 0 };
vi.mock('../http', async (orig) => {
  const real = await orig<typeof import('../http')>();
  return {
    ...real,
    platform: () => 'web',
    getJSON: async (url: string) => {
      net.calls.push(url);
      const m = /chart\/([^?]+)\?(.*)&interval/.exec(url);
      if (!m) return [];
      const sym = decodeURIComponent(m[1]);
      if (net.fail.has(sym)) throw new real.HttpError(404, 'none');
      if (net.down.has(sym)) throw new real.HttpError(400 + 100, 'down');
      const seed = [...sym].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 97;
      const ts: number[] = [], o: number[] = [], c: (number | null)[] = [], v: number[] = [];
      const last = Math.floor((net.stop[sym] ?? net.now) / 86400_000);
      for (let d = 19700; d <= last; d++) { // 2023-12-09 起
        if ([0, 6].includes(new Date(d * 86400_000).getUTCDay())) continue;
        const k = d - 19000, p = 50 + seed + 8 * Math.sin((k + seed * 5) / 40) + k * 0.004 * (seed % 7);
        ts.push(d * 86400 + 3600); o.push(p * 0.998); c.push(p); v.push(1e6 * (1 + (seed % 13)));
      }
      const cut = m[2].startsWith('range=3mo') ? ts.length - 60 : 0;
      const px = c[c.length - 1]!;
      c[c.length - 1] = null; // Yahoo 收盤後整理期間：最後一天沒有收盤價
      return { chart: { result: [{ meta: { gmtoffset: 28800, regularMarketPrice: px, regularMarketTime: ts[ts.length - 1] + 16200 }, timestamp: ts.slice(cut), indicators: { quote: [{ open: o.slice(cut), close: c.slice(cut), volume: v.slice(cut) }], adjclose: [{ adjclose: c.slice(cut) }] } }] } };
    },
  };
});

import { newAccount } from '../engine';
import { fillLastClose } from '../market';
import { cloudGate, DEFAULT_SETTINGS, store } from '../store';
import type { Account, Trade } from '../types';
import { loadPanel } from './data';
import { DEFAULTS } from './defaults';
import { modelHoldings, planOrders, QUANT_NOTE } from './orders';
import { buildReport, latestRank } from './report';
import { addLive, configOf, getRun, isDefault, liveModels, runModel, saveConfig, stopLive } from './session';
import { dbClear } from './store';

const at = (s: string) => { net.now = Date.parse(s); vi.setSystemTime(net.now); };
beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); net.calls = []; net.fail.clear(); await dbClear(); });

describe('最後一天沒有收盤價', () => {
  const res = (t: number) => ({ meta: { gmtoffset: 28800, regularMarketPrice: 101, regularMarketTime: t }, timestamp: [86400 * 20000 + 3600, 86400 * 20001 + 3600], indicators: { quote: [{ open: [98, 99], high: [100, 100], low: [97, 98], close: [99, null] }], adjclose: [{ adjclose: [99, null] }] } });
  it('同一天的成交價補進收盤價，並修正最高價', () => {
    const r: any = res(86400 * 20001 + 19800); fillLastClose(r);
    expect(r.indicators.quote[0].close).toEqual([99, 101]);
    expect(r.indicators.quote[0].high[1]).toBe(101);
    expect(r.indicators.adjclose[0].adjclose[1]).toBe(101);
  });
  it('不是同一天就不補', () => { const r: any = res(86400 * 20000 + 19800); fillLastClose(r); expect(r.indicators.quote[0].close[1]).toBeNull(); });
});

describe('載入歷史股價', () => {
  it('第一次抓完整歷史、之後只補近三個月；收盤前不使用當天資料', async () => {
    at('2026-11-10T07:00:00Z'); // 台北 15:00，已收盤
    const a = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(a.asOf).toBe('2026-11-10');
    expect(a.panel.syms.length).toBe(25);
    expect(net.calls.filter((u) => u.includes('period1')).length).toBe(26);
    net.calls = [];
    at('2026-11-11T03:00:00Z'); // 隔天盤中
    const b = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(b.asOf).toBe('2026-11-10');
    expect(net.calls.filter((u) => u.includes('chart')).length).toBe(0);
    at('2026-11-11T07:00:00Z');
    const c = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(c.asOf).toBe('2026-11-11');
    expect(net.calls.filter((u) => u.includes('chart')).every((u) => u.includes('range=3mo'))).toBe(true);
    expect(c.panel.dates.length).toBe(a.panel.dates.length + 1);
    // 分段合併後和一次抓完整的結果相同
    await dbClear();
    const d = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(d.panel.dates).toEqual(c.panel.dates);
    for (let i = 0; i < 25; i++) for (let t = 0; t < d.panel.dates.length; t += 37) expect(c.panel.close[i][t]).toBeCloseTo(d.panel.close[i][t], 3);
  });
  it('隔很久才更新、或更新失敗，不會把股票誤判成下市', async () => {
    at('2026-11-10T07:00:00Z');
    await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    // 35 天後：全部都要補新資料；其中一檔連不上
    at('2026-12-15T07:00:00Z'); net.down.add('1007.TW'); net.calls = [];
    const a = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    const T = a.panel.dates.length - 1, i = a.panel.syms.indexOf('1007.TW');
    expect(new Set(net.calls.filter((u) => u.includes('range=3mo')).map((u) => /chart\/([^?]+)/.exec(u)![1])).size).toBe(26);
    expect(a.failed).toEqual(['1007.TW']);
    expect([...a.panel.last].every((x) => x === T)).toBe(true); // 沒有任何一檔被視為停止交易
    expect(a.panel.has[i][T]).toBe(0);
    expect(a.panel.close[i][T]).toBeGreaterThan(0);
    // 恢復連線後補齊
    net.down.clear(); at('2026-12-15T11:00:00Z');
    const b = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(b.failed).toEqual([]);
    expect(b.panel.has[i][T]).toBe(1);
  }, 30000);
  it('真的停止交易的股票：最後成交日之後不再查詢，14 天後才確認一次', async () => {
    net.stop['1005.TW'] = Date.parse('2026-08-01'); at('2026-11-10T07:00:00Z');
    const a = await loadPanel('TW', { from: '2025-01-01', topN: 50 }), i = a.panel.syms.indexOf('1005.TW');
    expect(a.panel.dates[a.panel.last[i]] < '2026-08-02').toBe(true);
    net.calls = []; at('2026-11-12T07:00:00Z');
    await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(net.calls.some((u) => u.includes('1005.TW'))).toBe(false);
    expect(net.calls.some((u) => u.includes('1006.TW'))).toBe(true);
    net.calls = []; at('2026-11-30T07:00:00Z');
    await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(net.calls.some((u) => u.includes('1005.TW'))).toBe(true);
    delete net.stop['1005.TW'];
  });
  it('大盤 ETF 缺最後一天時，以權值股的日期為準', async () => {
    at('2026-11-10T07:00:00Z'); net.fail.add('1003.TW');
    const a = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    expect(a.panel.syms).not.toContain('1003.TW');
    expect(a.failed).toEqual([]); // 查無資料不算下載失敗
    expect(a.panel.bench.close[a.panel.dates.length - 1]).toBeGreaterThan(0);
  });
});

describe('執行狀態與模擬上線', () => {
  it('執行、存設定、上線、隔月自動補上換股紀錄', async () => {
    cloudGate.open();
    at('2026-10-20T07:00:00Z');
    saveConfig('TW', { ...DEFAULTS.TW, weights: { mom6: 1 }, hold: 5, topN: 20 }, '2025-06-01');
    expect(isDefault('TW')).toBe(false);
    expect(store.get().quant!.cfg!.TW).toEqual({ weights: { mom6: 1 }, hold: 5, topN: 20 });
    expect(await runModel('TW')).toBe(true);
    const r = getRun('TW');
    expect(r.status).toBe('ready');
    expect(r.report!.bt.holdings.length).toBe(5);
    const m = addLive('TW', '測試')!;
    expect(m.log.length).toBe(1);
    expect(m.log[0].p.length).toBe(5);
    expect(m.cfg.hold).toBe(5);
    // 兩個月後再開程式：10/20 之後的 11 月、12 月各一次
    at('2026-12-15T07:00:00Z');
    expect(await runModel('TW')).toBe(true);
    const L = liveModels('TW')[0];
    expect(L.log.map((x) => x.d.slice(0, 7))).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(L.log[0]).toEqual(m.log[0]);
    expect(Object.keys(JSON.parse(JSON.stringify(store.get())).quant.live[0])).toContain('cfg');
    stopLive(L.id);
    at('2027-01-20T07:00:00Z'); await runModel('TW');
    expect(liveModels('TW')[0].log.length).toBe(3);
    // 恢復內建設定
    saveConfig('TW', DEFAULTS.TW, '2017-01-01');
    expect(isDefault('TW')).toBe(true);
    expect(configOf('TW').costs.fee).toBeCloseTo(0.001425 * DEFAULT_SETTINGS.twFeeDiscount, 10);
  }, 20000);
});

describe('報告', () => {
  it('各年度報酬連乘等於累計報酬；三條線同一天開始；排行依分數排序', async () => {
    at('2026-11-10T07:00:00Z');
    const { panel: p } = await loadPanel('TW', { from: '2025-01-01', topN: 50 });
    const cfg = { ...DEFAULTS.TW, topN: 20, hold: 5, weights: { mom6: 1, high: 1 } };
    const r = buildReport(p, cfg, '2025-06-01');
    expect(r.bt.equity.length).toBe(r.dates.length);
    expect(r.ew.equity.length).toBe(r.dates.length);
    for (const k of ['model', 'ew', 'bench'] as const) {
      const tot = r.years.reduce((a, y) => a * (1 + y[k]), 1) - 1;
      expect(tot).toBeCloseTo(r.segs[0][k].total, 10);
    }
    // 第一天就滿倉，而不是等到下一次換股
    expect(r.bt.invested[0]).toBeGreaterThan(0.95);
    expect(r.ew.invested[0]).toBeGreaterThan(0.95);
    const v = latestRank(p, cfg, r.bt.holdings.map((h) => h.i));
    expect(v.rows.length).toBe(20);
    for (let k = 1; k < v.rows.length; k++) expect(v.rows[k - 1].score).toBeGreaterThanOrEqual(v.rows[k].score);
    expect(v.rows.filter((x) => x.pick).length).toBe(5);
    expect(v.rows[0].score).toBeCloseTo((v.rows[0].parts[0] + v.rows[0].parts[1]) / 2, 8);
  });
});

describe('名單換算成股數', () => {
  const s = DEFAULT_SETTINGS;
  const T = (symbol: string, side: 'buy' | 'sell', qty: number, note?: string): Trade => ({ id: symbol + side + qty, time: 0, symbol, name: symbol, market: 'TW', side, qty, price: 100, fee: 0, tax: 0, amount: 0, note });
  const acc = (pos: Record<string, number>, trades: Trade[]): Account => ({ ...newAccount(s), trades, positions: Object.fromEntries(Object.entries(pos).map(([k, q]) => [k, { symbol: k, name: k, market: 'TW' as const, currency: 'TWD' as const, qty: q, avgCost: 100 }])) });
  it('只認得模型買的股數，自己買的分開算', () => {
    const a = acc({ A: 500, B: 100, C: 50 }, [T('C', 'buy', 80, QUANT_NOTE), T('A', 'buy', 300, QUANT_NOTE + '・盤後以最後成交價'), T('A', 'buy', 200), T('B', 'buy', 100)]);
    expect(modelHoldings(a, 'TW')).toEqual({ A: 300, C: 50 });
  });
  it('總花費不超過金額；不在名單上的模型持股全部賣出；差距小的不動', () => {
    const a = acc({ A: 105, B: 300, Z: 999 }, [T('A', 'buy', 105, QUANT_NOTE), T('B', 'buy', 300, QUANT_NOTE)]);
    const r = planOrders(a, 'TW', [{ symbol: 'A', name: 'A', w: 0.5 }, { symbol: 'N', name: 'N', w: 0.5 }], modelHoldings(a, 'TW'), { A: 100, B: 50, N: 37 }, 20000, s);
    const by = Object.fromEntries(r.rows.map((x) => [x.symbol, x]));
    expect(by.A.qty).toBe(0);
    expect(by.B).toMatchObject({ side: 'sell', qty: 300 });
    expect(by.N.side).toBe('buy');
    expect(by.N.qty * 37 + 20).toBeLessThanOrEqual(10000);
    expect((by.N.qty + 1) * 37 + 20).toBeGreaterThan(10000);
    expect(by.Z).toBeUndefined();
  });
  it('金額太小買不到 1 股會列出來', () => {
    const r = planOrders(acc({}, []), 'TW', [{ symbol: 'A', name: '貴的', w: 1 }], {}, { A: 5000 }, 3000, s);
    expect(r.skipped).toEqual(['貴的']);
    expect(r.buyNet).toBe(0);
  });
});
