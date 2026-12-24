// neoviet360/utils/prefs.js
// Small choices of the signed-in person, kept on this device: which notifications to show, what was read, demo card locks.
// Stored per user id, so the next person who signs in on this browser never gets them.
const Prefs = {
  _key: () => `neoviet_prefs:${window.auth?.getUser?.()?.id || 'guest'}`,

  all() {
    try {
      return JSON.parse(localStorage.getItem(this._key())) || {};
    } catch {
      return {};
    }
  },

  get(name, fallback) {
    return this.all()[name] ?? fallback;
  },

  set(name, value) {
    try {
      localStorage.setItem(this._key(), JSON.stringify({ ...this.all(), [name]: value }));
    } catch (error) {
      console.warn('Preference not saved:', error?.message); // private mode or full storage: it still works until the reload
    }
  },

  /** False for a demo session made in this browser: the server does not know its token and would answer 401, which signs the person out. */
  hasServer: () => Boolean(window.api?.token) && !/^(local-demo|demo-registration)-token-/.test(window.api.token)
};

window.Prefs = Prefs;
