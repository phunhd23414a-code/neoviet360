// neoviet360/config.js
const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
const isLocalDevelopment = hostname === 'localhost' || hostname === '127.0.0.1';
const defaultApiBase = isLocalDevelopment
  ? 'http://localhost:3001'
  : (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3001');

const CONFIG = {
  // Backend API configuration
  API_BASE: defaultApiBase,
  
  // Environment variables exposed to frontend
  ENV: {
    API_URL: defaultApiBase
  },
  
  STORAGE_KEYS: {
    BUDGETS: 'neoviet_budgets'
  },
  MOCK_DELAY_MS: 0, // Giảm độ trễ mạng để UI phản hồi nhanh và mượt mà hơn
  APP_NAME: "NeoViet 360",
  DEFAULT_CURRENCY: "VND"
};

// Set window.ENV for api-adapter.js compatibility
window.ENV = CONFIG.ENV;
window.CONFIG = CONFIG;
