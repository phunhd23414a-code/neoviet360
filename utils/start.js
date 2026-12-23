// neoviet360/utils/start.js
// Starts the app once every script above it has loaded, then registers the service worker.
document.addEventListener('DOMContentLoaded', () => {
  router.init();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('SW registration failed:', error));
    });
  }
});
