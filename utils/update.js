// neoviet360/utils/update.js
// A tab that stays open for hours must not keep running old code. The tab asks for a new version when it is looked at again and
// every half hour. When the new service worker takes over, the next link the person opens loads the page anew: never by itself,
// and never while something is open, being sent or just reported. The sign-in is in web storage and survives that.
const AppUpdate = {
  EVERY_MS: 30 * 60 * 1000,
  KEEP: 'neoviet_carry_chat',
  outdated: false,

  /** Call before registering: the worker of a first visit also takes over, but its page is new already. */
  listen(workers = navigator.serviceWorker) {
    let controlled = Boolean(workers.controller);
    workers.addEventListener('controllerchange', () => {
      if (controlled) AppUpdate.outdated = true;
      controlled = true;
    });
  },

  watch(registration) {
    const check = () => Promise.resolve(registration.update()).catch(() => {}); // offline: next time
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, AppUpdate.EVERY_MS);
  },

  /** Nothing would be lost: signed in, no dialog, no payment on its way, no message still to be read, no staff conversation. */
  safe() {
    return auth.isLoggedIn() && state.currentPage !== 'login' && !Modal.isOpen() && !api.writing
      && !document.querySelector('#toast-container > *') && !window.AiCopilotPanel?._entries?.length;
  },

  /** For links and Back. True when the new version is being loaded at that address, so the caller has nothing left to do. */
  open(page, query = '') {
    if (!AppUpdate.outdated || !AppUpdate.safe()) return false;
    try {
      if (state.chatHistory?.length) sessionStorage.setItem(AppUpdate.KEEP, JSON.stringify(state.chatHistory));
    } catch { /* storage is full: the conversation starts again */ }
    window.history.pushState(null, '', `#/${page}${query ? `?${query}` : ''}`);
    AppUpdate.reload();
    return true;
  },

  reload: () => window.location.reload(),

  /** The conversation from before the reload. It leaves the storage at once. */
  restore() {
    try {
      const kept = JSON.parse(sessionStorage.getItem(AppUpdate.KEEP) || 'null');
      sessionStorage.removeItem(AppUpdate.KEEP);
      if (Array.isArray(kept) && auth.isLoggedIn()) state.chatHistory = kept;
    } catch { /* not readable: nothing to restore */ }
  }
};

window.AppUpdate = AppUpdate;
