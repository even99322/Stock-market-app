// 「量化」分頁的執行狀態：放在模組層，切換頁面不會中斷下載，也不用重算
import { useSyncExternalStore } from 'react';
import { cloudGate, store } from '../store';
import type { AppState } from '../types';
import { Cancelled, completedDay, loadPanel, type Loaded, type Progress } from './data';
import { DEFAULTS, defaultFrom, POOLS } from './defaults';
import { usesRevenue } from './factors';
import { advanceLive, startLive, type LiveModel } from './live';
import { buildChecks, buildReport, latestRank, type Checks, type RankView, type Report } from './report';
import type { QMarket, QuantConfig } from './types';

export interface QuantState {
  /** 使用者改過的參數（只存和預設不同的部分） */
  cfg?: Partial<Record<QMarket, Partial<QuantConfig>>>;
  from?: Partial<Record<QMarket, string>>;
  live?: LiveModel[];
}

export interface Run {
  status: 'idle' | 'loading' | 'computing' | 'ready' | 'error';
  progress?: Progress;
  error?: string;
  loaded?: Loaded;
  /** 載入時的條件（起始日、股票池大小），變大時才需要重新下載 */
  scope?: { from: string; topN: number; revenue: boolean };
  report?: Report;
  rank?: RankView;
  checks?: Checks;
  checking?: boolean;
}

const runs: Record<QMarket, Run> = { TW: { status: 'idle' }, US: { status: 'idle' } };
const token: Record<QMarket, number> = { TW: 0, US: 0 };
const subs = new Set<() => void>();
function put(m: QMarket, p: Partial<Run>) { runs[m] = { ...runs[m], ...p }; subs.forEach((f) => f()); }
export function useRun(m: QMarket): Run {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => runs[m]);
}
export const getRun = (m: QMarket) => runs[m];

const paint = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------------- 設定 ----------------
const quantOf = (s: AppState = store.get()): QuantState => s.quant ?? {};
/** 成本沿用「設定」裡的手續費折數等 */
function costsOf(m: QMarket, s: AppState = store.get()): QuantConfig['costs'] {
  const d = DEFAULTS[m].costs;
  return m === 'TW' ? { ...d, fee: 0.001425 * s.settings.twFeeDiscount, minFee: s.settings.twMinFee } : { ...d, minFee: s.settings.usCommission };
}
export const configOf = (m: QMarket, s: AppState = store.get()): QuantConfig => ({ ...DEFAULTS[m], ...quantOf(s).cfg?.[m], market: m, costs: costsOf(m, s) });
export const fromOf = (m: QMarket, s: AppState = store.get()): string => quantOf(s).from?.[m] ?? defaultFrom(m);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 比較用：欄位與因子順序固定，不看資金與成本 */
const norm = (c: QuantConfig) => [...Object.keys(c)].sort().filter((k) => k !== 'costs' && k !== 'capital').map((k) => {
  const v = c[k as keyof QuantConfig];
  return [k, k === 'weights' ? Object.entries(v as object).filter(([, x]) => x).sort() : v];
});
export const isDefault = (m: QMarket, c: QuantConfig = configOf(m)) =>
  JSON.stringify(norm(c)) === JSON.stringify(norm(DEFAULTS[m]));

export function saveConfig(m: QMarket, c: QuantConfig, from: string) {
  const diff: Partial<QuantConfig> = {};
  for (const k of Object.keys(c) as (keyof QuantConfig)[]) if (k !== 'market' && k !== 'costs' && !same(c[k], DEFAULTS[m][k])) (diff as any)[k] = c[k];
  store.update((s) => ({ ...s, quant: { ...quantOf(s), cfg: { ...quantOf(s).cfg, [m]: diff }, from: { ...quantOf(s).from, [m]: from } } }));
}

// 試過幾組參數：試越多組，越容易只是剛好挑到好看的那一組
const TRY_KEY = (m: QMarket) => `stocksim.quant.tries.${m}`;
const keyOf = (c: QuantConfig, from: string) => JSON.stringify([norm(c), from]);
function countTry(m: QMarket, c: QuantConfig, from: string) {
  try {
    const a: string[] = JSON.parse(localStorage.getItem(TRY_KEY(m)) || '[]');
    const k = keyOf(c, from);
    if (!a.includes(k)) { a.push(k); localStorage.setItem(TRY_KEY(m), JSON.stringify(a.slice(-300))); }
  } catch { /* 只是統計用，失敗可忽略 */ }
}
export function triesOf(m: QMarket): number {
  try { return JSON.parse(localStorage.getItem(TRY_KEY(m)) || '[]').length; } catch { return 0; }
}

// ---------------- 執行 ----------------
export function cancelRun(m: QMarket) {
  token[m]++;
  put(m, { status: runs[m].report ? 'ready' : 'idle', progress: undefined });
}

/** 載入資料（有快取時只補新的）並計算。資料已足夠時只重新計算 */
export async function runModel(m: QMarket, o: { force?: boolean; quiet?: boolean } = {}): Promise<boolean> {
  const id = ++token[m];
  const live = () => token[m] === id;
  const cfg = configOf(m), from = fromOf(m), cur = runs[m];
  // 上線中的模型也要用同一份資料，所以下載範圍取兩者較大的
  const act = liveModels(m).filter((x) => !x.stopped).map((x) => x.cfg);
  const topN = Math.max(cfg.topN, ...act.map((x) => x.topN)), revenue = [cfg, ...act].some((x) => usesRevenue(x.weights));
  const enough = cur.loaded && cur.scope && cur.scope.from <= from && cur.scope.topN >= topN && (cur.scope.revenue || !revenue);
  const fresh = enough && strDay(cur.loaded!.asOf) >= completedDay(m);
  try {
    let loaded = cur.loaded;
    if (!enough || o.force || (!fresh && Date.now() - cur.loaded!.fetchedAt > 10 * 60_000)) {
      put(m, { status: 'loading', error: undefined, progress: undefined });
      loaded = await loadPanel(m, { from, topN, revenue, force: o.force, cancelled: () => !live(), onProgress: (p) => live() && put(m, { progress: p }) });
      if (!live()) return false;
      put(m, { loaded, scope: { from, topN, revenue } });
    }
    put(m, { status: 'computing', error: undefined, progress: undefined });
    await paint(); await paint();
    const p = loaded!.panel;
    const report = buildReport(p, cfg, from);
    const rank = latestRank(p, cfg, report.bt.holdings.map((h) => h.i));
    if (!live()) return false;
    put(m, { status: 'ready', report, rank, checks: undefined, checking: false });
    if (!o.quiet) countTry(m, cfg, from);
    await updateLive(m);
    return true;
  } catch (e) {
    if (!live() || e instanceof Cancelled) return false;
    put(m, { status: 'error', error: e instanceof Error ? e.message : String(e), progress: undefined });
    return false;
  }
}
const strDay = (s: string) => Math.round(Date.parse(s + 'T00:00:00Z') / 86400_000);

export async function runChecks(m: QMarket) {
  const r = runs[m];
  if (!r.report || !r.loaded || r.checks || r.checking) return;
  const rep = r.report;
  put(m, { checking: true });
  try {
    const checks = await buildChecks(r.loaded.panel, rep, paint, POOLS[m].filter((n) => n <= runs[m].scope!.topN));
    if (runs[m].report === rep) put(m, { checks, checking: false });
  } catch (e) {
    if (runs[m].report === rep) put(m, { checking: false, error: e instanceof Error ? e.message : String(e) });
  }
}

// ---------------- 模擬上線 ----------------
export const liveModels = (m?: QMarket, s: AppState = store.get()) => (quantOf(s).live ?? []).filter((x) => !m || x.cfg.market === m);
const setLive = (fn: (l: LiveModel[]) => LiveModel[]) => store.update((s) => ({ ...s, quant: { ...quantOf(s), live: fn(quantOf(s).live ?? []) } }));

/** 換股決定寫進紀錄就不能改，所以資料缺太多時寧可不記 */
export const incomplete = (l?: Loaded) => !l || l.failed.length > Math.max(2, l.panel.syms.length * 0.02);

export function addLive(m: QMarket, name: string): LiveModel | null {
  const p = runs[m].loaded?.panel;
  if (!p || incomplete(runs[m].loaded)) return null;
  const x = startLive(p, configOf(m), name);
  setLive((l) => [x, ...l]);
  return x;
}
export const removeLive = (id: string) => setLive((l) => l.filter((x) => x.id !== id));
export function stopLive(id: string) {
  const x = liveModels().find((y) => y.id === id), p = x && runs[x.cfg.market].loaded?.panel;
  if (p) setLive((l) => l.map((y) => (y.id === id ? { ...y, stopped: p.dates[p.dates.length - 1] } : y)));
}

/** 最近一次更新時新增的換股決定（畫面用來提示） */
let onNew: ((m: LiveModel) => void) | null = null;
export const onLiveSignal = (f: typeof onNew) => { onNew = f; };

/** 補上新的換股決定並存檔 */
async function updateLive(m: QMarket) {
  await cloudGate.wait();
  const p = runs[m].loaded?.panel, failed = runs[m].loaded?.failed ?? [];
  if (!p || incomplete(runs[m].loaded)) return;
  const changed: LiveModel[] = [];
  const next = (quantOf().live ?? []).map((x) => {
    if (x.cfg.market !== m || x.stopped || x.log[x.log.length - 1].p.some(([s]) => failed.includes(s))) return x;
    const y = advanceLive(p, x);
    if (y !== x) changed.push(y);
    return y;
  });
  if (changed.length) { setLive(() => next); changed.forEach((x) => onNew?.(x)); }
}

const AUTO_KEY = (m: QMarket) => `stocksim.quant.auto.${m}`;
/** 開啟程式後：有上線中的模型、而且有新的交易日，就在背景更新（每天最多一次） */
export async function autoUpdateLive() {
  await cloudGate.wait();
  for (const m of ['TW', 'US'] as const) {
    if (!liveModels(m).some((x) => !x.stopped) || runs[m].status !== 'idle') continue;
    const day = String(completedDay(m));
    try { if (localStorage.getItem(AUTO_KEY(m)) === day) continue; } catch { /* ignore */ }
    if (await runModel(m, { quiet: true })) { try { localStorage.setItem(AUTO_KEY(m), day); } catch { /* ignore */ } }
  }
}
