// API Adapter - Kết nối UI với Backend NeoViet 360
// Thay thế tất cả fetch('./data') bằng gọi API thực

const DEFAULT_TIMEOUT_MS = 8000;
const MARKET_TIMEOUT_MS = 20000; // the server may ask up to three price sources
const CARD_TIMEOUT_MS = 25000; // the simulated card network may have to wake up first

function getStorage(type) {
  if (typeof window === 'undefined') return null;
  try {
    if (type === 'session' && typeof sessionStorage !== 'undefined') return sessionStorage;
    if (type === 'local' && typeof localStorage !== 'undefined') return localStorage;
  } catch {
    return null;
  }
  return null;
}

// Determine API base URL based on environment
function getApiBase() {
  // 1. Check window.ENV (set by config.js)
  if (typeof window !== 'undefined' && window.ENV?.API_URL) {
    return window.ENV.API_URL;
  }

  // 2. Check window.API_URL (direct config)
  if (typeof window !== 'undefined' && window.API_URL) {
    return window.API_URL;
  }

  // 3. Check meta tag for API URL
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="api-url"]');
    if (meta) return meta.content;
  }

  // 4. Default to localhost for development
  return 'http://localhost:3001';
}

/**
 * Safely parse a Fetch Response without ever throwing
 * "Unexpected end of JSON input" on empty 204/500/502/504 or HTML error pages.
 */
async function safeParseResponse(response) {
  if (!response || response.status === 204) {
    return null;
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    return null;
  }

  if (!rawText || !rawText.trim()) {
    return null;
  }

  try {
    return JSON.parse(rawText);
  } catch {
    const trimmed = rawText.trim();
    const isHtml = /^<!doctype html|^<html/i.test(trimmed);
    return {
      _nonJson: true,
      rawText: trimmed.slice(0, 300),
      message: isHtml
        ? `Máy chủ tạm thời không phản hồi đúng định dạng (HTTP ${response.status}).`
        : trimmed.slice(0, 180)
    };
  }
}

function buildQuery(params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!entries.length) return '';
  return `?${new URLSearchParams(entries).toString()}`;
}

class APIAdapter {
  constructor(baseUrl = null) {
    this.baseUrl = baseUrl;
    this.token = null;
    this.user = null;
    this.writing = 0; // requests that change something and have no answer yet

    const sessionStore = getStorage('session');
    const localStore = getStorage('local');
    if (!sessionStore && !localStore) return;

    // Read from sessionStorage first, then localStorage
    const expires = parseInt(
      sessionStore?.getItem('neoviet_session_expires_at') ||
      localStore?.getItem('neoviet_session_expires_at') || '0', 10);

    if (Date.now() < expires) {
      this.token = sessionStore?.getItem('neoviet_token') || localStore?.getItem('neoviet_token') || null;
      const userStr = sessionStore?.getItem('neoviet_user') || localStore?.getItem('neoviet_user');
      try {
        this.user = userStr ? JSON.parse(userStr) : null;
      } catch (error) {
        console.warn('Invalid stored user JSON; clearing auth state.', error);
        this.user = null;
        this.clearAuth();
      }
    } else {
      this.foundExpired = expires > 0; // the login page says why the person has to sign in again
      this.clearAuth();
    }
  }

  getBaseUrl() {
    return this.baseUrl !== null ? this.baseUrl : getApiBase();
  }

  setAuth(token, user, storageType = 'local') {
    this.token = token;
    this.user = user;
    const target = getStorage(storageType === 'session' ? 'session' : 'local');
    const opposite = getStorage(storageType === 'session' ? 'local' : 'session');
    if (opposite) {
      opposite.removeItem('neoviet_token');
      opposite.removeItem('neoviet_user');
      opposite.removeItem('neoviet_session_expires_at');
    }
    if (target) {
      target.setItem('neoviet_token', token);
      target.setItem('neoviet_user', JSON.stringify(user));
      target.setItem('neoviet_session_expires_at', String(Date.now() + 900000));
    }
  }

  clearAuth() {
    this.token = null;
    this.user = null;
    for (const type of ['local', 'session']) {
      const store = getStorage(type);
      if (store) {
        store.removeItem('neoviet_token');
        store.removeItem('neoviet_user');
        store.removeItem('neoviet_session_expires_at');
      }
    }
  }

  async fetchJSON(path) {
    try {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`Failed to fetch ${path}`);
      const data = await safeParseResponse(response);
      return globalThis.DemoDates?.FILES.test(path) ? globalThis.DemoDates.shift(data) : data; // sample rows are read as of today
    } catch (error) {
      console.error(`fetchJSON Error [${path}]:`, error);
      return null;
    }
  }

  clearPersistedJSON(path) {
    console.log(`Mock: Clearing persisted data at ${path}`);
  }

  async request(method, endpoint, data = null, requestOptions = {}) {
    const url = `${this.getBaseUrl()}${endpoint}`;
    const timeoutMs = requestOptions.timeoutMs || DEFAULT_TIMEOUT_MS;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const callerSignal = requestOptions.signal; // lets a page cancel its own request, for example the chat's Stop button
    const cancel = () => controller?.abort();
    if (callerSignal?.aborted) cancel();
    callerSignal?.addEventListener('abort', cancel, { once: true });
    let timeoutId = null;

    const options = {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(requestOptions.headers || {})
      },
      ...(controller ? { signal: controller.signal } : {})
    };

    if (this.token) {
      options.headers['Authorization'] = `Bearer ${this.token}`;
    }

    if (data !== null && data !== undefined && method !== 'GET' && method !== 'HEAD') {
      options.body = JSON.stringify(data);
    }

    if (controller && timeoutMs > 0) {
      timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    }

    const writes = method !== 'GET' && method !== 'HEAD';
    if (writes) this.writing += 1; // the app does not reload itself while something is being sent (utils/update.js)

    const isAuthCredentialEndpoint =
      endpoint.startsWith('/api/auth/login') ||
      endpoint.startsWith('/api/auth/register') ||
      endpoint.startsWith('/api/auth/verify-password');

    try {
      const response = await fetch(url, options);
      const parsed = await safeParseResponse(response);

      if (response.status === 401) {
        if (isAuthCredentialEndpoint) {
          const authError = new Error(
            parsed?.message || 'Email hoặc mật khẩu không chính xác.'
          );
          authError.status = 401;
          authError.data = parsed;
          throw authError;
        }

        // Delegate to auth.logout() for unified cleanup on protected endpoints
        if (typeof window !== 'undefined' && window.auth && typeof window.auth.logout === 'function') {
          window.auth.logout('expired');
        } else {
          this.clearAuth();
          if (typeof window !== 'undefined' && window.location) {
            window.location.hash = '#/login';
          }
        }
        return null;
      }

      if (!response.ok) {
        const fallbackMsg =
          response.status === 504
            ? 'Máy chủ đang khởi động lại cơ sở dữ liệu (HTTP 504). Vui lòng thử lại.'
            : response.status >= 500
              ? `Máy chủ tạm thời gián đoạn (HTTP ${response.status}).`
              : `Yêu cầu không thành công (HTTP ${response.status}).`;

        const apiError = new Error(parsed?.message || fallbackMsg);
        apiError.status = response.status;
        apiError.data = parsed;
        throw apiError;
      }

      if (parsed && parsed._nonJson) {
        return null;
      }

      return parsed;
    } catch (error) {
      if (error && error.name === 'AbortError') {
        if (callerSignal?.aborted) throw error;
        const timeoutErr = new Error('Kết nối máy chủ quá thời gian chờ. Vui lòng thử lại.');
        timeoutErr.isTimeout = true;
        timeoutErr.isNetworkError = true;
        timeoutErr.status = 504;
        throw timeoutErr;
      }

      if (error && typeof error.status === 'undefined') {
        error.isNetworkError = true;
      }

      console.error(`API Error [${method} ${endpoint}]:`, error);
      throw error;
    } finally {
      if (writes) this.writing -= 1;
      callerSignal?.removeEventListener('abort', cancel);
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }

  /**
   * Sends a payment with an Idempotency-Key, so it is paid once. Sending the same payment again after a lost answer uses the
   * same key for two minutes; after an answer that it was paid, the next one is a new payment.
   */
  async payOnce(endpoint, data) {
    const payment = `${endpoint} ${JSON.stringify(data)}`;
    this._payKeys ||= new Map();
    let held = this._payKeys.get(payment);
    if (!held || Date.now() - held.at > 120000) {
      held = { at: Date.now(), key: globalThis.crypto?.randomUUID ? crypto.randomUUID() : `pay-${Date.now()}-${Math.random().toString(36).slice(2)}` };
      this._payKeys.set(payment, held);
    }
    const result = await this.request('POST', endpoint, data, { timeoutMs: 20000, headers: { 'Idempotency-Key': held.key } });
    if (result) this._payKeys.delete(payment);
    return result;
  }

  // System Health & Auto-Wake APIs
  system = {
    health: (opts = {}) => {
      const query = buildQuery({
        force: opts.force ? 'true' : undefined,
        wake: opts.wake ? 'true' : undefined
      });
      return this.request('GET', `/api/health${query}`, null, { timeoutMs: opts.timeoutMs || 5000 });
    },

    wake: () =>
      this.request('POST', '/api/system/wake', {}, { timeoutMs: 6000 }),
  };

  // Analytics APIs
  analytics = {
    summary: (params = {}) =>
      this.request('GET', `/api/analytics/summary${buildQuery(params)}`),

    monthlySpending: (params = {}) =>
      this.request('GET', `/api/analytics/monthly-spending${buildQuery(params)}`),

    categoryBreakdown: (params = {}) =>
      this.request('GET', `/api/analytics/category-breakdown${buildQuery(params)}`),

    cohortRetention: (params = {}) =>
      this.request('GET', `/api/analytics/cohort-retention${buildQuery(params)}`),

    anomalies: (params = {}) =>
      this.request('GET', `/api/analytics/anomalies${buildQuery(params)}`),

    forecast: (params = {}) =>
      this.request('GET', `/api/analytics/forecast${buildQuery(params)}`),

    userSegments: (params = {}) =>
      this.request('GET', `/api/analytics/user-segments${buildQuery(params)}`),
  };

  // Auth APIs
  auth = {
    register: (email, password, name) =>
      this.request('POST', '/api/auth/register', { email, password, name }),

    login: (email, password) =>
      this.request('POST', '/api/auth/login', { email, password }),

    loginWithOptions: (email, password, opts = {}) =>
      this.request('POST', '/api/auth/login', { email, password }, opts),

    getMe: () => this.request('GET', '/api/auth/me'),

    verifyPassword: (password) =>
      this.request('POST', '/api/auth/verify-password', { password }),

    logout: () => {
      this.clearAuth();
      return Promise.resolve();
    },

    googleLogin: (code) =>
      this.request('POST', '/api/auth/google', { code }),

    zaloLogin: (code) =>
      this.request('POST', '/api/auth/zalo', { code }),
  };

  // Accounts APIs
  accounts = {
    list: () => this.request('GET', '/api/accounts'),

    get: (id) => this.request('GET', `/api/accounts/${id}`),

    create: (data) => this.request('POST', '/api/accounts', data),

    update: (id, data) => this.request('PUT', `/api/accounts/${id}`, data),
  };

  // Transactions APIs
  transactions = {
    list: (filters = {}) => {
      const query = new URLSearchParams(filters).toString();
      return this.request('GET', `/api/transactions${query ? '?' + query : ''}`);
    },

    get: (id) => this.request('GET', `/api/transactions/${id}`),
  };

  // Transfer API
  transfer = {
    execute: (data, opts = {}) => this.request('POST', '/api/transfer', data, opts),

    recipients: () => this.request('GET', '/api/transfer/recipients'),

    lookup: (accountNumber) => this.request('GET', `/api/transfer/recipient${buildQuery({ accountNumber })}`),

    saveRecipient: (data) => this.request('POST', '/api/transfer/recipients', data),

    deleteRecipient: (id) => this.request('DELETE', `/api/transfer/recipients/${encodeURIComponent(id)}`),
  };

  // VietQR Merchant Collection & Reconciliation APIs (JWT Console)
  collect = {
    getMerchant: () => this.request('GET', '/api/v1/merchants/me'),

    saveMerchant: (data) => this.request('PUT', '/api/v1/merchants/me', data),

    rotateWebhookSecret: () => this.request('POST', '/api/v1/merchants/me/webhook-secret/rotate', {}),

    listApiKeys: () => this.request('GET', '/api/v1/merchants/me/api-keys'),

    createApiKey: (data) => this.request('POST', '/api/v1/merchants/me/api-keys', data),

    revokeApiKey: (keyId) => this.request('DELETE', `/api/v1/merchants/me/api-keys/${encodeURIComponent(keyId)}`),

    createIntent: (data, idempotencyKey) =>
      this.request('POST', '/api/v1/merchants/me/payment-intents', data, {
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
      }),

    getIntent: (id) => this.request('GET', `/api/v1/merchants/me/payment-intents/${encodeURIComponent(id)}`),

    listIntents: (params = {}) =>
      this.request('GET', `/api/v1/merchants/me/payment-intents${buildQuery(params)}`),

    cancelIntent: (id) =>
      this.request('POST', `/api/v1/merchants/me/payment-intents/${encodeURIComponent(id)}/cancel`, {}),

    getReconciliation: (date) =>
      this.request('GET', `/api/v1/merchants/me/reconciliation${buildQuery({ date })}`),

    manualMatch: (bankEventId, data) =>
      this.request('POST', `/api/v1/merchants/me/unmatched/${encodeURIComponent(bankEventId)}/match`, data),

    simulateBankEvent: (data) =>
      this.request('POST', '/api/v1/merchants/me/simulate-bank-event', data),
  };

  // Topup APIs
  topup = {
    list: () => this.request('GET', '/api/payment/topups'),

    create: (data) => this.payOnce('/api/payment/topups', data),
  };

  // E-wallet APIs
  ewallet = {
    list: () => this.request('GET', '/api/payment/ewallet'),

    create: (data) => this.payOnce('/api/payment/ewallet', data),
  };

  // QR Pay APIs
  qrpay = {
    list: () => this.request('GET', '/api/payment/qrpay'),

    create: (data) => this.payOnce('/api/payment/qrpay', data),
  };

  // Scheduled Payments APIs
  scheduled = {
    list: () => this.request('GET', '/api/payment/scheduled'),

    get: (id) => this.request('GET', `/api/payment/scheduled/${id}`),

    create: (data) => this.payOnce('/api/payment/scheduled', data),

    update: (id, data) => this.request('PUT', `/api/payment/scheduled/${id}`, data),

    delete: (id) => this.request('DELETE', `/api/payment/scheduled/${id}`),

    toggle: (id) => this.request('PATCH', `/api/payment/scheduled/${id}/toggle`),
  };

  // Budgets APIs
  budgets = {
    list: () => this.request('GET', '/api/budgets'),

    get: (id) => this.request('GET', `/api/budgets/${id}`),

    create: (data) => this.request('POST', '/api/budgets', data),

    update: (id, data) => this.request('PUT', `/api/budgets/${id}`, data),

    delete: (id) => this.request('DELETE', `/api/budgets/${id}`),
  };

  // Savings Goals APIs
  savings = {
    list: () => this.request('GET', '/api/savings'),

    get: (id) => this.request('GET', `/api/savings/${id}`),

    create: (data) => this.request('POST', '/api/savings', data),

    update: (id, data) => this.request('PUT', `/api/savings/${id}`, data),

    delete: (id) => this.request('DELETE', `/api/savings/${id}`),
  };

  // Loans APIs
  loans = {
    list: () => this.request('GET', '/api/loans'),

    get: (id) => this.request('GET', `/api/loans/${id}`),

    create: (data) => this.request('POST', '/api/loans', data),

    update: (id, data) => this.request('PUT', `/api/loans/${id}`, data),

    delete: (id) => this.request('DELETE', `/api/loans/${id}`),
  };

  // Cards APIs
  cards = {
    list: () => this.request('GET', '/api/cards', null, { timeoutMs: CARD_TIMEOUT_MS }),

    get: (id) => this.request('GET', `/api/cards/${id}`, null, { timeoutMs: CARD_TIMEOUT_MS }),

    create: (data) => this.request('POST', '/api/cards', data, { timeoutMs: CARD_TIMEOUT_MS }),

    update: (id, data) => this.request('PUT', `/api/cards/${id}`, data, { timeoutMs: CARD_TIMEOUT_MS }),

    freeze: (id) => this.request('PUT', `/api/cards/${id}/freeze`, null, { timeoutMs: CARD_TIMEOUT_MS }),

    // To a given state, so pressing twice or on two devices never undoes it.
    setFrozen: (id, isFrozen) => this.request('PUT', `/api/cards/${encodeURIComponent(id)}/freeze`, { isFrozen }, { timeoutMs: CARD_TIMEOUT_MS }),

    unfreeze: (id) => this.request('PUT', `/api/cards/${id}/freeze`, null, { timeoutMs: CARD_TIMEOUT_MS }),
  };

  // Bills APIs
  bills = {
    list: () => this.request('GET', '/api/bills'),

    get: (id) => this.request('GET', `/api/bills/${id}`),

    create: (data) => this.request('POST', '/api/bills', data),

    update: (id, data) => this.request('PUT', `/api/bills/${id}`, data),

    pay: (id, data = {}) => this.payOnce('/api/payment/bill/pay', { billId: id, ...data }),
  };

  // Compatibility aliases for payment pages
  billpay = {
    list: () => this.bills.list(),

    create: (data) => this.payOnce('/api/payment/bill/pay', data),

    pay: (data) => this.payOnce('/api/payment/bill/pay', data),
  };

  payments = {
    ewallet: (data) => this.ewallet.create(data),

    qrpay: (data) => this.qrpay.create(data),

    topup: (data) => this.topup.create(data),

    payBill: (data) => this.payOnce('/api/payment/bill/pay', data),

    settleSplitBill: (data) => this.request('POST', '/api/payment/split-bill/settle', data),
  };

  // Split Bills APIs
  splitBills = {
    list: () => this.request('GET', '/api/split-bills'),

    get: (id) => this.request('GET', `/api/split-bills/${id}`),

    create: (data) => this.request('POST', '/api/split-bills', data),

    // { member: index, paid } marks one share; { cancel: true } cancels the request
    update: (id, change) => this.request('PATCH', `/api/split-bills/${encodeURIComponent(id)}`, change),

    settle: (id, data = {}) => this.request('POST', '/api/payment/split-bill/settle', { splitBillId: id, ...data }),
  };

  // Rewards APIs
  rewards = {
    list: () => this.request('GET', '/api/rewards'),

    getBalance: () => this.request('GET', '/api/rewards'),
  };

  // Notifications APIs
  notifications = {
    list: () => this.request('GET', '/api/notifications'),

    markAsRead: (id) => this.request('PUT', `/api/notifications/${id}/read`),

    markAllAsRead: () => this.request('POST', '/api/notifications/read-all'),
  };

  // Shares and crypto: real prices, simulated orders. kind: STOCK | CRYPTO
  invest = {
    market: (kind) => this.request('GET', `/api/invest/market${buildQuery({ kind: kind.toLowerCase() })}`, null, { timeoutMs: MARKET_TIMEOUT_MS }),

    history: ({ kind, symbol, interval }) =>
      this.request('GET', `/api/invest/history${buildQuery({ kind: kind.toLowerCase(), symbol, interval })}`, null, { timeoutMs: MARKET_TIMEOUT_MS }),

    portfolio: () => this.request('GET', '/api/invest/portfolio', null, { timeoutMs: MARKET_TIMEOUT_MS }),

    portfolioHistory: () => this.request('GET', '/api/invest/portfolio/history', null, { timeoutMs: MARKET_TIMEOUT_MS }),

    orders: ({ kind, ...params } = {}) => this.request('GET', `/api/invest/orders${buildQuery({ kind: kind?.toLowerCase(), ...params })}`),

    order: (data) => this.payOnce('/api/invest/orders', data),

    watch: (kind, symbol) => this.request('PUT', `/api/invest/watchlist/${kind.toLowerCase()}/${encodeURIComponent(symbol)}`, {}, { timeoutMs: MARKET_TIMEOUT_MS }),

    unwatch: (kind, symbol) => this.request('DELETE', `/api/invest/watchlist/${kind.toLowerCase()}/${encodeURIComponent(symbol)}`),
  };

  // External APIs
  external = {
    getFxRates: () => this.request('GET', '/api/fx-rates'),

    exchangeFx: (data, idempotencyKey) => this.request('POST', '/api/fx/exchange', data, { headers: { 'Idempotency-Key': idempotencyKey } }),

    // Longer than the default: the server itself waits up to 8 s for the model, plus its database reads.
    chat: (message, { history = [], save = true, ...opts } = {}) => this.request('POST', '/api/chat', { message, history, save }, { timeoutMs: 27000, ...opts }),

    getCarbonTracks: () => this.request('GET', '/api/carbon'),

    addCarbonTrack: (data) => this.request('POST', '/api/carbon', data),
  };
}

const api = new APIAdapter();
api.APIAdapter = APIAdapter;
api.safeParseResponse = safeParseResponse;

// Export cho dùng trong các file khác
if (typeof window !== 'undefined') {
  window.api = api;
}

// Export cho dùng với modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
