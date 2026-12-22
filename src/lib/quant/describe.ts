// 把參數翻成白話
import { activeFactors } from './engine';
import { factorDef } from './factors';
import type { QuantConfig, QTrade } from './types';

export const FREQ_NAME = { M: '每月', '2W': '每兩週', W: '每週' } as const;
export const POOL_NAME = { TW: '台股上市公司', US: ' S&P 500 成分股' } as const;
export const REASON: Record<QTrade['reason'], string> = {
  rank: '名次退步', pool: '離開股票池', stop: '停損', filter: '大盤濾網', delist: '停止交易', open: '持有中',
};

/** 因子權重的文字，例如「營收成長 ×2、接近一年新高」 */
export function factorText(cfg: QuantConfig): string {
  return activeFactors(cfg).map((id) => {
    const w = cfg.weights[id] ?? 0, a = Math.abs(w);
    return `${w < 0 ? '反向' : ''}${factorDef(id).name}${a !== 1 ? ` ×${+a.toFixed(2)}` : ''}`;
  }).join('、') || '（還沒選因子）';
}
export function whenText(cfg: Pick<QuantConfig, 'freq' | 'anchor'>): string {
  return cfg.freq === 'M' ? (cfg.anchor <= 1 ? '每月第一個交易日' : `每月 ${cfg.anchor} 日（遇假日順延）`) : cfg.freq === '2W' ? '每兩週的最後一個交易日' : '每週最後一個交易日';
}
export function describe(cfg: QuantConfig): string {
  const s = [
    `${whenText(cfg)}收盤後，從過去半年成交金額最大的 ${cfg.topN} 檔${POOL_NAME[cfg.market]}裡，`,
    cfg.weighting === 'learn' ? `用過去 ${cfg.learnWindow} 次換股的結果，自動學出「${factorText(cfg).replace(/ ×[\d.]+|反向/g, '')}」各佔多少權重，` : `依「${factorText(cfg)}」打分數，`,
    `隔天開盤買進分數最高的 ${cfg.hold} 檔，${cfg.sizing === 'equal' ? '資金平均分配' : '波動小的股票分到較多資金'}。`,
  ];
  if (cfg.buffer > 0) s.push(`已持有的股票只要還在前 ${Math.floor(cfg.hold * (1 + cfg.buffer))} 名就續抱，減少換手。`);
  if (cfg.filterMa) s.push(`大盤 ETF 跌破 ${cfg.filterMa} 日均線時，持股降到 ${Math.round(cfg.filterExposure * 100)}%。`);
  if (cfg.stop) s.push(`個股收盤跌破成本 ${Math.round(cfg.stop * 100)}% 就停損。`);
  return s.join('');
}
