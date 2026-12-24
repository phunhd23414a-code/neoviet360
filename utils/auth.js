// neoviet360/utils/auth.js

const AUTH_KEYS = {
  TOKEN: 'neoviet_token',
  USER: 'neoviet_user',
  EXPIRES: 'neoviet_session_expires_at',
  MODE: 'neoviet_connection_mode',
};
const SESSION_DURATION_MS = 15 * 60 * 1000; // 15 minutes without a touch, click or key; the server's token ends after 2 hours in any case
const TOUCH_EVERY_MS = 20 * 1000; // how often use of the page is written down

const DEMO_CREDENTIALS = {
  'admin@neoviet360.vn': {
    password: 'password123',
    user: {
      id: 'mock-001',
      email: 'admin@neoviet360.vn',
      name: 'NeoViet Admin',
      fullName: 'NeoViet Admin',
      phone: '0909123456',
      kycStatus: 'VERIFIED',
      tier: 'Vàng', // by the points of data/user.json, see RewardsPage.TIERS
      provider: 'LOCAL',
      mock: true
    }
  },
  'demo@neoviet360.vn': {
    password: 'demo123',
    user: {
      id: 'mock-002',
      email: 'demo@neoviet360.vn',
      name: 'Nguyễn Hoàng Đức Phú', // as data/user.json
      fullName: 'Nguyễn Hoàng Đức Phú',
      phone: '0909123457',
      kycStatus: 'VERIFIED',
      tier: 'Vàng',
      provider: 'LOCAL',
      mock: true
    }
  }
};

const auth = {
  _connectionMode: 'live',
  /** Why the last session ended by itself ('idle' | 'expired'), for the login page. '' after a normal sign-out. */
  endedBy: '',
  _touchedAt: 0,

  _storage(type) {
    return type === 'local' ? localStorage : sessionStorage;
  },

  _write(type, key, value) {
    this._storage(type).setItem(key, value);
  },

  _read(type, key) {
    return this._storage(type).getItem(key);
  },

  _remove(type, key) {
    this._storage(type).removeItem(key);
  },

  _clearAll(type) {
    const store = this._storage(type);
    store.removeItem(AUTH_KEYS.TOKEN);
    store.removeItem(AUTH_KEYS.USER);
    store.removeItem(AUTH_KEYS.EXPIRES);
    store.removeItem(AUTH_KEYS.MODE);
  },

  _clearBoth() {
    this._clearAll('local');
    this._clearAll('session');
  },

  getConnectionMode() {
    const stored =
      sessionStorage.getItem(AUTH_KEYS.MODE) ||
      localStorage.getItem(AUTH_KEYS.MODE);
    return stored || this._connectionMode || 'live';
  },

  setConnectionMode(mode, storageType = 'session') {
    const normalized = mode === 'demo' ? 'demo' : 'live';
    this._connectionMode = normalized;
    try {
      this._write(storageType, AUTH_KEYS.MODE, normalized);
    } catch {
      // Ignore storage quota errors
    }
    return normalized;
  },

  _findValidSession() {
    // Priority: sessionStorage first, then localStorage
    for (const type of ['session', 'local']) {
      const token = this._read(type, AUTH_KEYS.TOKEN);
      const userStr = this._read(type, AUTH_KEYS.USER);
      const expiresStr = this._read(type, AUTH_KEYS.EXPIRES);
      const mode = this._read(type, AUTH_KEYS.MODE);

      if (token && userStr && expiresStr) {
        const expiresAt = parseInt(expiresStr, 10);
        if (Date.now() < expiresAt) {
          try {
            const user = this.normalizeUser(JSON.parse(userStr));
            return { token, user, storage: type, mode: mode || (user.mock ? 'demo' : 'live') };
          } catch {
            // Malformed user data — clean up this storage
            this._clearAll(type);
            continue;
          }
        } else {
          // Expired — clean up this storage. Whoever asked first, the login page says why.
          this.endedBy = 'idle';
          this._clearAll(type);
        }
      }
    }
    return null;
  },

  establishSession(token, user, remember = false, mode = null) {
    const storageType = remember ? 'local' : 'session';
    this.endedBy = '';
    this._touchedAt = Date.now();
    const normalizedUser = this.normalizeUser(user);
    const resolvedMode = mode || (normalizedUser?.mock ? 'demo' : 'live');

    this._write(storageType, AUTH_KEYS.TOKEN, token);
    this._write(storageType, AUTH_KEYS.USER, JSON.stringify(normalizedUser));
    this._write(storageType, AUTH_KEYS.EXPIRES, String(Date.now() + SESSION_DURATION_MS));
    this.setConnectionMode(resolvedMode, storageType);

    // Clear opposite storage to prevent stale data resurrection
    const oppositeType = storageType === 'local' ? 'session' : 'local';
    this._clearAll(oppositeType);

    if (window.api) {
      window.api.token = token;
      window.api.user = normalizedUser;
    }

    if (window.state) {
      window.state.user = normalizedUser;
    }

    return normalizedUser;
  },

  _createLocalDemoSession(email = 'demo@neoviet360.vn', remember = true) {
    const normalizedEmail = String(email || 'demo@neoviet360.vn').trim().toLowerCase();
    const matched = DEMO_CREDENTIALS[normalizedEmail] || DEMO_CREDENTIALS['demo@neoviet360.vn'];
    const demoToken = `local-demo-token-${Date.now()}`;
    return this.establishSession(demoToken, { ...matched.user }, remember, 'demo');
  },

  updateStoredUser(user) {
    const session = this._findValidSession();
    if (!session) return null;

    const normalizedUser = this.normalizeUser(user);
    this._write(session.storage, AUTH_KEYS.USER, JSON.stringify(normalizedUser));

    if (window.api) {
      window.api.user = normalizedUser;
    }

    if (window.state) {
      window.state.user = normalizedUser;
    }

    return normalizedUser;
  },

  normalizeUser(user) {
    if (!user) return null;
    return {
      ...user,
      fullName: user.fullName || user.name || user.email?.split('@')[0] || 'Khách hàng NeoViet',
      name: user.name || user.fullName || user.email?.split('@')[0] || 'Khách hàng NeoViet',
      tier: user.tier || ''
    };
  },

  async initSession() {
    const session = this._findValidSession();
    if (session) {
      this._connectionMode = session.mode;
      if (window.api) {
        window.api.token = session.token;
        window.api.user = session.user;
      }
      if (window.state) {
        window.state.user = session.user;
      }
      return session.user;
    }
    if (window.api?.foundExpired) this.endedBy = 'idle';
    // No valid session found — clear everything to be safe
    this._clearBoth();
    if (window.api) {
      window.api.token = null;
      window.api.user = null;
    }
    if (window.state) {
      window.state.user = null;
    }
    return null;
  },

  async login(email, password, remember = false) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || !password) {
      throw new Error('Vui lòng nhập đầy đủ thông tin đăng nhập.');
    }

    try {
      const result = await window.api.auth.login(normalizedEmail, password);
      if (!result || !result.token || !result.user) {
        throw new Error('Phản hồi đăng nhập không hợp lệ từ máy chủ.');
      }

      const mode = result.mode || (result._mock ? 'demo' : 'live');
      const user = this.establishSession(result.token, result.user, remember, mode);

      if (mode === 'demo' && window.Toast) {
        window.Toast.info('Bạn đang xem chế độ Demo với dữ liệu mô phỏng');
      }
      return user;
    } catch (error) {
      // Never bypass authentication on explicit 401/400 wrong credentials
      const isServerOrNetworkFailure =
        error?.isNetworkError ||
        error?.isTimeout ||
        (typeof error?.status === 'number' && error.status >= 500);

      const demoEntry = DEMO_CREDENTIALS[normalizedEmail];
      if (isServerOrNetworkFailure && demoEntry && demoEntry.password === password) {
        console.warn('[Auth] Backend unavailable; activating seamless local demo session.');
        const demoUser = this._createLocalDemoSession(normalizedEmail, remember);
        if (window.Toast) {
          window.Toast.info('Bạn đang xem chế độ Demo với dữ liệu mô phỏng');
        }
        return demoUser;
      }

      console.error('Lỗi khi đăng nhập:', error);
      throw error;
    }
  },

  async demoLogin(remember = true) {
    try {
      const loginCall = window.api?.auth?.loginWithOptions
        ? window.api.auth.loginWithOptions('demo@neoviet360.vn', 'demo123', { timeoutMs: 4000 })
        : window.api.auth.login('demo@neoviet360.vn', 'demo123');
      const result = await loginCall;
      if (result && result.token && result.user) {
        const mode = result.mode || (result._mock ? 'demo' : 'live');
        const user = this.establishSession(result.token, result.user, remember, mode);
        if (window.Toast) {
          window.Toast.success(
            mode === 'live'
              ? 'Đăng nhập Demo thành công (Live DB)'
              : 'Đã mở chế độ Demo'
          );
        }
        return user;
      }
    } catch (error) {
      console.warn('[Auth] demoLogin backend unreachable, using local Demo Session:', error?.message);
    }

    const demoUser = this._createLocalDemoSession('demo@neoviet360.vn', remember);
    if (window.api?.system?.wake) {
      window.api.system.wake().catch(() => {});
    }
    if (window.Toast) {
      window.Toast.info('Bạn đang xem chế độ Demo với dữ liệu mô phỏng');
    }
    return demoUser;
  },

  getUser() {
    const session = this._findValidSession();
    return session ? session.user : null;
  },

  isLoggedIn() {
    return this._findValidSession() !== null;
  },

  /** The page is in use: the 15 minutes start again. */
  touch() {
    if (Date.now() - this._touchedAt < TOUCH_EVERY_MS) return;
    const session = this._findValidSession();
    if (!session) return;
    this._touchedAt = Date.now();
    try {
      this._write(session.storage, AUTH_KEYS.EXPIRES, String(Date.now() + SESSION_DURATION_MS));
    } catch {
      // Storage is full: the old time stays
    }
  },

  /** Signs out when the time is over. A shop's QR page waits for payments without being touched, so it counts as use. */
  checkIdle() {
    if (!window.api?.token || window.api.writing) return;
    if (window.state?.currentPage === 'collect' && this.isLoggedIn()) {
      this.touch();
      return;
    }
    if (this.isLoggedIn()) return;
    const address = window.location.hash;
    window.Modal?.close();
    this.logout(this.endedBy || 'expired'); // no time was found: another tab signed out
    if (window.router) window.router._wanted = address; // sign in again and be back on the same page
  },

  watchIdle() {
    const used = () => { this.checkIdle(); this.touch(); };
    for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, used, { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.checkIdle(); });
    setInterval(() => this.checkIdle(), 30 * 1000);
  },

  logout(endedBy = '') {
    this.endedBy = endedBy;
    this._clearBoth();
    this._connectionMode = 'live';
    if (window.api) {
      window.api.token = null;
      window.api.user = null;
    }
    if (window.state) {
      // Dữ liệu của người dùng cũ không được còn lại cho người đăng nhập sau trên cùng trình duyệt
      window.state.reset?.();
      window.state.user = null;
      window.state.currentPage = 'login';
    }
    window.CollectPage?.reset?.();
    if (typeof AiCopilotPanel !== 'undefined') {
      AiCopilotPanel._history = [];
      AiCopilotPanel._entries = [];
      AiCopilotPanel._pendingAlert = null;
    }
    if (window.router) {
      window.router.navigate('login');
    } else {
      window.location.hash = '#/login';
    }
  },

  checkProtection() {
    if (!this.isLoggedIn()) {
      window.location.hash = '#/login';
      return false;
    }
    return true;
  }
};

window.auth = auth;
