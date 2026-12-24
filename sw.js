// Both are written by scripts/sw-assets.js; the build puts a new name on every changed deploy.
const CACHE_NAME = 'neoviet360-v8';
const ASSETS = [
  './',
  './analytics/spending.js',
  './banking/accounts.js',
  './banking/cards.js',
  './banking/invest.js',
  './banking/loan.js',
  './banking/savings.js',
  './banking/transfer.js',
  './components/AICoachModal.js',
  './components/AiCopilotPanel.js',
  './components/BackButton.js',
  './components/BottomNav.js',
  './components/ChartTheme.js',
  './components/Header.js',
  './components/HomeShell.js',
  './components/Icons.js',
  './components/InvestParts.js',
  './components/LogoutModal.js',
  './components/Modal.js',
  './components/ReportsModal.js',
  './components/TransactionDetailModal.js',
  './components/TrendAnalysisChart.js',
  './components/UI.js',
  './config.js',
  './data/accounts.json',
  './data/analytics_snapshot.json',
  './data/bills.json',
  './data/budgets.json',
  './data/customer-bills.json',
  './data/fx-rates.json',
  './data/products.json',
  './data/recipients.json',
  './data/rewards.json',
  './data/savings-goals.json',
  './data/transactions.json',
  './data/user.json',
  './ecosystem/chatbot.js',
  './ecosystem/marketplace.js',
  './favicon.ico',
  './global/crypto.js',
  './global/fx-exchange.js',
  './index.html',
  './manifest.json',
  './models/model_registry.json',
  './pages/ActivityPage.js',
  './pages/CarbonPage.js',
  './pages/CollectPage.js',
  './pages/DashboardPage.js',
  './pages/EkycPage.js',
  './pages/InsightsPage.js',
  './pages/LoginPage.js',
  './pages/PaymentsPage.js',
  './pages/ProfilePage.js',
  './pages/RewardsPage.js',
  './payment/bill-pay.js',
  './payment/ewallet.js',
  './payment/qr-pay.js',
  './payment/qr-scan.js',
  './payment/scheduled.js',
  './payment/split-bill.js',
  './payment/topup.js',
  './profile/security.js',
  './profile/settings.js',
  './public/apple-touch-icon.png',
  './public/favicon.svg',
  './public/fonts/reddit-sans-latin-ext.woff2',
  './public/fonts/reddit-sans-latin.woff2',
  './public/fonts/reddit-sans-vietnamese.woff2',
  './public/logo-mark.svg',
  './public/scene-card.webp',
  './public/scene-field.webp',
  './public/scene-hero.webp',
  './public/scene-hills.webp',
  './public/vendor/chart-4.6.3.umd.min.js',
  './public/vendor/qrcodejs-1.0.0.min.js',
  './styles/components.css',
  './styles/pages/insights.css',
  './styles/pages/invest.css',
  './styles/pages/money.css',
  './styles/pages/pay.css',
  './styles/shell.css',
  './styles/tailwind.css',
  './styles/tokens.css',
  './utils/advancedAnalytics.js',
  './utils/ai-stream.js',
  './utils/aiAnalytics.js',
  './utils/api-adapter.js',
  './utils/auth.js',
  './utils/demo-dates.js',
  './utils/format.js',
  './utils/market.js',
  './utils/mockDelay.js',
  './utils/money-input.js',
  './utils/monthly.js',
  './utils/prefs.js',
  './utils/router.js',
  './utils/sql-words.js',
  './utils/start.js',
  './utils/state.js',
  './utils/toast.js',
  './utils/update.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS);
    }).then(() => self.skipWaiting())
  );
});

// Drop the caches of older versions: caches.match() searches every cache, oldest first.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // The API and other sites go straight to the network: account data is never kept and never served stale.
  if (/^https?:\/\/[^/]+\/api\//.test(request.url)) return;
  if (self.location && !request.url.startsWith(`${self.location.origin}/`)) return;
  if (request.method && request.method !== 'GET') return;

  // Static files: network first, so a deploy reaches returning users; the cache is the offline copy.
  event.respondWith(
    fetch(request).catch(async (error) => {
      const cached = await caches.match(request, { ignoreSearch: true });
      if (cached) return cached;
      throw error;
    })
  );
});
