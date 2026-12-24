// neoviet360/utils/start.js
// Starts the app once every script above it has loaded, then registers the service worker and lets AppUpdate look for new versions.
document.addEventListener('DOMContentLoaded', () => {
  router.init().then(() => AppUpdate.restore());
  auth.watchIdle();

  if ('serviceWorker' in navigator) {
    AppUpdate.listen();
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((registration) => AppUpdate.watch(registration)).catch((error) => console.warn('SW registration failed:', error));
    });
  }
});
