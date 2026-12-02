import { describe, expect, it } from 'vitest';
import { parseDayTrade, parseMargin, parsePer, parseSbl, percentile, median } from './chips';
import { align, corrBeta, corrText, dateKey, needsLag, normalize } from './correl';
import { parseFutOi, parseMktInst, parseMktMargin, parsePcr } from './mktchips';

// 欄位名稱與數值取自 2026-12 實際回傳的資料
describe('個股籌碼', () => {
  it('融資融券含限額與增減', () => {
    const m = parseMargin([{ date: '2026-12-02', MarginPurchaseLimit: 6483092, MarginPurchaseTodayBalance: 26407, MarginPurchaseYesterdayBalance: 27030, ShortSaleTodayBalance: 46, ShortSaleYesterdayBalance: 35 }]);
    expect(m[0]).toMatchObject({ margin: 26407, marginChg: -623, short: 46, shortChg: 11, marginLimit: 6483092 });
  });
  it('借券賣出換算成張', () => {
    const s = parseSbl([{ date: '2026-11-21', SBLShortSalesCurrentDayBalance: 24300000, SBLShortSalesShortSales: 50000 }, { date: '2026-11-20', SBLShortSalesCurrentDayBalance: 24155514, SBLShortSalesShortSales: 39000 }]);
    expect(s.map((x) => x.date)).toEqual(['2026-11-20', '2026-11-21']);
    expect(s[0].balance).toBeCloseTo(24155.514);
    expect(s[0].sold).toBe(39);
  });
  it('當沖與本益比', () => {
    expect(parseDayTrade([{ stock_id: '2330', date: '2026-12-02', Volume: 7903000, BuyAmount: 18271545000, SellAmount: 18294780000 }])[0]).toMatchObject({ vol: 7903, amount: 18283162500 });
    expect(parsePer([{ date: '2026-12-02', PER: 23.51, PBR: 8.56, dividend_yield: 0.95 }])[0]).toEqual({ date: '2026-12-02', per: 23.51, pbr: 8.56, yield: 0.95 });
    const h = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(h, 90.5)).toBeCloseTo(0.9);
    expect(percentile([...h, 0, 0], 90.5)).toBeCloseTo(0.9); // 虧損（0）不列入
    expect(percentile(h.slice(0, 10), 5)).toBeUndefined();
    expect(median([0, 3, 1, 2])).toBe(2);
  });
});

describe('大盤籌碼', () => {
  it('三大法人金額（億元），不重複計入 total', () => {
    const rows = [
      { date: '2026-12-02', name: 'Foreign_Investor', buy: 3e10, sell: 2e10 },
      { date: '2026-12-02', name: 'Foreign_Dealer_Self', buy: 0, sell: 0 },
      { date: '2026-12-02', name: 'Investment_Trust', buy: 5e9, sell: 6e9 },
      { date: '2026-12-02', name: 'Dealer_self', buy: 1e9, sell: 2e9 },
      { date: '2026-12-02', name: 'Dealer_Hedging', buy: 3e9, sell: 1e9 },
      { date: '2026-12-02', name: 'total', buy: 444619170420, sell: 445666763728 },
    ];
    expect(parseMktInst(rows)[0]).toEqual({ date: '2026-12-02', foreign: 100, trust: -10, dealer: 10, total: 100 });
  });
  it('融資餘額（億元）與融券', () => {
    const m = parseMktMargin([
      { date: '2026-12-02', name: 'MarginPurchaseMoney', TodayBalance: 434179602000, YesBalance: 434052438000 },
      { date: '2026-12-02', name: 'MarginPurchase', TodayBalance: 8706209, YesBalance: 8711806 },
      { date: '2026-12-02', name: 'ShortSale', TodayBalance: 190624, YesBalance: 188172 },
    ])[0];
    expect(m.money).toBeCloseTo(4341.796, 2);
    expect(m.moneyChg).toBeCloseTo(1.27164, 4);
    expect(m.lots).toBe(8706209);
    expect(m.shortChg).toBe(2452);
  });
  it('台指期法人淨未平倉', () => {
    const r = (who: string, lo: number, so: number, ld = 0, sd = 0) => ({ futures_id: 'TX', date: '2026-11-20', institutional_investors: who, long_open_interest_balance_volume: lo, short_open_interest_balance_volume: so, long_deal_volume: ld, short_deal_volume: sd });
    expect(parseFutOi([r('自營商', 4128, 3846), r('投信', 30000, 2000), r('外資', 12000, 40000, 50000, 52000)])[0])
      .toEqual({ date: '2026-11-20', foreign: -28000, trust: 28000, dealer: 282, foreignTrade: -2000 });
  });
  it('期交所 P/C 比', () => {
    const p = parsePcr([
      { Date: '20261201', 'PutCallVolumeRatio%': '115.84', 'PutCallOIRatio%': '72.42' },
      { Date: '20261130', 'PutCallVolumeRatio%': '97.56', 'PutCallOIRatio%': '60.44' },
    ]);
    expect(p).toEqual([{ date: '2026-11-30', vol: 97.56, oi: 60.44 }, { date: '2026-12-01', vol: 115.84, oi: 72.42 }]);
  });
});

describe('走勢比較', () => {
  const d = (date: string, close: number) => ({ date, close });
  it('台股對美股要錯開一天', () => {
    const tw = [d('2026-12-01', 100), d('2026-12-02', 101)];
    const us = [d('2026-11-30', 50), d('2026-12-01', 55), d('2026-12-02', 60)];
    expect(align(tw, us, true)).toEqual([50, 55]);
    expect(align(tw, us, false)).toEqual([55, 60]);
    expect(align([d('2026-01-01', 1)], us, false)).toEqual([null]);
    expect(needsLag({ market: 'TW' } as any, { market: 'US', kind: 'index' } as any)).toBe(true);
    expect(needsLag({ market: 'TW' } as any, { market: 'US', kind: 'fx' } as any)).toBe(false);
    expect(needsLag({ market: 'US' } as any, { market: 'TW', kind: 'stock' } as any)).toBe(false);
    expect(dateKey(Date.parse('2026-12-01T16:30:00Z') / 1000, 28800)).toBe('2026-12-02');
  });
  it('相關係數與 Beta', () => {
    const x = [100]; const y = [50];
    for (let i = 1; i < 40; i++) { const r = Math.sin(i) * 0.01; x.push(x[i - 1] * (1 + r)); y.push(y[i - 1] * (1 + 2 * r)); }
    const cb = corrBeta(y, x)!;
    expect(cb.corr).toBeCloseTo(1, 6);
    expect(cb.beta).toBeCloseTo(2, 6);
    const inv = corrBeta(x.map((v) => 1 / v), x)!;
    expect(inv.corr).toBeLessThan(-0.99);
    expect(corrBeta(y.slice(0, 10), x.slice(0, 10))).toBeNull();
    expect(normalize([null, 100, 110])).toEqual([null, 0, expect.closeTo(0.1, 10)]);
    expect(corrText(0.8)).toBe('高度同向連動');
    expect(corrText(-0.5)).toBe('中度反向連動');
    expect(corrText(0.1)).toBe('幾乎沒有連動');
  });
});
