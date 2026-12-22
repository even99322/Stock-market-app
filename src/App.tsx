import { lazy, Suspense, useEffect } from 'react';
import { UpdateBanner } from './components/UpdateBanner';
import { go, Spinner, UiProvider, useRoute, useUi } from './components/ui';
import { fmtNum, fmtPrice } from './lib/format';
import { loadTwData } from './lib/names';
import { checkOrders, refreshPortfolio } from './lib/portfolio';
import { cloudGate, store, useApp } from './lib/store';
import { initSync, useSync } from './lib/sync';
import { LearnPage } from './pages/Learn';
import { MarketPage } from './pages/Market';
import { SectorsPage } from './pages/Sectors';
import { CompanyPage } from './pages/Company';
import { CoursePage } from './pages/Course';
import { GlobalPage } from './pages/Global';
import { TwChipsPage } from './pages/TwChips';
import { PortfolioPage } from './pages/Portfolio';
import { ReplayPage } from './pages/Replay';
import { SettingsPage } from './pages/Settings';
import { StockPage } from './pages/Stock';

// 量化分頁（含股票名單與歷史營收）較大，用到時才載入
const QuantPage = lazy(() => import('./pages/Quant').then((m) => ({ default: m.QuantPage })));

const NAV = [
  { page: 'market', label: '市場', icon: '📈' },
  { page: 'sectors', label: '板塊', icon: '🧭' },
  { page: 'quant', label: '量化', icon: '🧮' },
  { page: 'portfolio', label: '帳戶', icon: '💼' },
  { page: 'replay', label: '回放', icon: '⏪' },
  { page: 'learn', label: '學習', icon: '📘' },
  { page: 'settings', label: '設定', icon: '⚙️' },
];

function Shell() {
  const route = useRoute();
  const app = useApp();
  const sync = useSync();
  const { toast } = useUi();

  useEffect(() => {
    document.documentElement.style.setProperty('--up', app.settings.redUp ? '#f0475a' : '#22b07d');
    document.documentElement.style.setProperty('--down', app.settings.redUp ? '#22b07d' : '#f0475a');
  }, [app.settings.redUp]);

  // 啟動時：雲端同步、台股清單、背景撮合限價單
  useEffect(() => {
    initSync();
    loadTwData();
    const tick = async () => {
      if (document.visibilityState !== 'visible' || !cloudGate.ready()) return;
      const filled = await checkOrders();
      for (const t of filled) toast(`${t.note || '掛單成交'}：${t.side === 'buy' ? '買進' : '賣出'} ${t.name} ${fmtNum(t.qty)} 股 @ ${fmtPrice(t.price, t.market)}`, 'info');
      refreshPortfolio().catch(() => {});
    };
    let first: ReturnType<typeof setTimeout> | undefined;
    cloudGate.wait().then(() => { first = setTimeout(tick, 1500); });
    // 有上線中的量化模型：背景補上最新的換股決定（每個交易日最多一次）
    const auto = setTimeout(() => {
      if (!store.get().quant?.live?.some((x) => !x.stopped)) return;
      import('./lib/quant/session').then((q) => {
        q.onLiveSignal((m) => toast(`量化模型「${m.name}」有新的換股名單`, 'info'));
        q.autoUpdateLive();
      }).catch(() => {});
    }, 8000);
    const t = setInterval(tick, 60_000);
    return () => { clearTimeout(first); clearTimeout(auto); clearInterval(t); };
  }, []); // eslint-disable-line

  const active = route.page === 'stock' || route.page === 'global' || route.page === 'twchips' ? 'market' : route.page === 'company' ? 'sectors' : route.page === 'course' ? 'learn' : route.page;
  let body;
  switch (route.page) {
    case 'stock': body = <StockPage key={route.arg} symbol={route.arg || '2330.TW'} />; break;
    case 'sectors': body = <SectorsPage />; break;
    case 'company': body = <CompanyPage key={route.arg} symbol={route.arg || '2330.TW'} />; break;
    case 'portfolio': body = <PortfolioPage />; break;
    case 'replay': body = <ReplayPage key={route.arg || 'home'} id={route.arg} />; break;
    case 'global': body = <GlobalPage />; break;
    case 'twchips': body = <TwChipsPage />; break;
    case 'quant': body = <Suspense fallback={<div className="center"><Spinner /></div>}><QuantPage /></Suspense>; break;
    case 'learn': body = <LearnPage />; break;
    case 'course': body = <CoursePage key={route.arg || 'home'} id={route.arg} />; break;
    case 'settings': body = <SettingsPage />; break;
    default: body = <MarketPage />;
  }

  return (
    <div className="app">
      <nav className="nav">
        <div className="brand">股市模擬<span>學習平台</span></div>
        {NAV.map((n) => (
          <button key={n.page} className={active === n.page ? 'on' : ''} onClick={() => go(n.page)}>
            <span className="ni">{n.icon}</span><span className="nl">{n.label}</span>
          </button>
        ))}
        <div className="nav-foot">
          <div>v{__APP_VERSION__}</div>
          {sync.status === 'synced' ? '☁️ 已同步' : sync.status === 'syncing' ? '☁️ 同步中' : sync.status === 'error' ? '⚠️ 同步錯誤' : sync.status === 'signed-out' ? '☁️ 未登入' : '💾 本機儲存'}
        </div>
      </nav>
      <main className="main"><UpdateBanner />{body}</main>
    </div>
  );
}

export default function App() {
  return (
    <UiProvider>
      <Shell />
    </UiProvider>
  );
}
