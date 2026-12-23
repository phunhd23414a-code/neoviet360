// neoviet360/utils/market.js
// Exchange rates and crypto prices for the pages: the market data of the API, or the sample files when there is none. `sample` says which.
const Market = {
  SOURCES: { 'exchangerate-api': 'ExchangeRate-API', coingecko: 'CoinGecko', coinlore: 'CoinLore' },

  _real: async (load) => {
    try {
      const rows = await load();
      return Array.isArray(rows) && rows.length && rows[0].source !== 'demo-fallback' ? rows : null;
    } catch {
      return null;
    }
  },

  /** { rates: { USD: units for 1 đồng }, source, at, sample }, or null when nothing could be loaded. */
  fx: async () => {
    const rows = await Market._real(() => api.external.getFxRates());
    if (rows) {
      const rates = Object.fromEntries(rows.filter((r) => Number(r.rate) > 0).map((r) => [r.toCurrency, Number(r.rate)]));
      const order = ['USD', 'EUR', 'JPY', 'GBP', 'SGD'];
      const codes = [...order.filter((c) => rates[c]), ...Object.keys(rates).filter((c) => !order.includes(c)).sort()];
      return { rates: Object.fromEntries(codes.map((c) => [c, rates[c]])), source: rows[0].source, at: rows[0].fetchedAt, sample: false };
    }
    const file = await api.fetchJSON('./data/fx-rates.json');
    return file?.rates ? { rates: file.rates, at: file.updated, sample: true } : null;
  },

  /** { coins: [{ symbol, name, price, change }], source, at, sample }, or null. */
  crypto: async () => {
    const rows = await Market._real(() => api.external.getCryptoPrices());
    if (rows) {
      return {
        coins: rows.map((c) => ({ symbol: c.symbol, name: c.name, price: Number(c.priceUsd), change: Number(c.change24h) || 0 })).sort((a, b) => b.price - a.price),
        source: rows[0].source, at: rows[0].fetchedAt, sample: false
      };
    }
    const file = await api.fetchJSON('./data/crypto.json');
    return Array.isArray(file?.coins) ? { coins: file.coins.map((c) => ({ symbol: c.symbol, name: c.name, price: c.price_usd, change: c.change_24h })), at: file.updated, sample: true } : null;
  },

  /** 'Nguồn CoinGecko, cập nhật lúc 08:30 24/12/2026' or 'Giá mẫu ngày 15/6/2026, không phải giá thị trường'. */
  origin: (data, what = 'Giá') => {
    const at = new Date(data.at);
    const known = !Number.isNaN(at.getTime());
    if (data.sample) return `${what} mẫu${known ? ` ngày ${at.toLocaleDateString('vi-VN')}` : ''}, vì chưa lấy được ${what.toLowerCase()} thị trường.`;
    const when = known ? `, cập nhật lúc ${at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} ${at.toLocaleDateString('vi-VN')}` : '';
    return `Nguồn ${Market.SOURCES[data.source] || data.source}${when}.`;
  }
};

window.Market = Market;
