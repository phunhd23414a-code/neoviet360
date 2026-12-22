const CACHE_NAME = 'neoviet360-v7';
const ASSETS = [
  './',
  './index.html',
  './styles/tokens.css',
  './styles/components.css',
  './styles/shell.css',
  './styles/pages/money.css',
  './styles/pages/insights.css',
  './styles/pages/pay.css',
  './styles/legacy.css',
  './styles/tailwind.css',
  './config.js',
  './utils/state.js',
  './utils/router.js',
  './components/Icons.js',
  './components/UI.js',
  './components/Modal.js',
  './components/HomeShell.js',
  './pages/DashboardPage.js',
  './public/logo.svg',
  './public/favicon.svg',
  './public/logo-mark.svg',
  './public/home-wave.svg',
  './public/home-wave-small.svg',
  './public/fonts/reddit-sans-vietnamese.woff2',
  './public/fonts/reddit-sans-latin.woff2'
];

// API endpoints to NEVER cache - always fetch fresh
const NEVER_CACHE_PATTERNS = [
  /\/api\//,
  /vercel\.app/,
  /neoviet360-backend/,
  /\.json$/  // Don't cache JSON data files
];

function shouldNeverCache(url) {
  return NEVER_CACHE_PATTERNS.some(pattern => pattern.test(url));
}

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
  const url = request.url;

  // NEVER cache API requests - always go to network
  if (shouldNeverCache(url)) {
    event.respondWith(fetch(request));
    return;
  }

  // Static assets: network first, so a deploy reaches returning users; the cache is the offline copy.
  event.respondWith(
    fetch(request).catch(async (error) => {
      const cached = await caches.match(request);
      if (cached) return cached;
      throw error;
    })
  );
});
