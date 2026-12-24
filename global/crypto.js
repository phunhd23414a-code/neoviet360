// neoviet360/global/crypto.js
// Tiền mã hóa: prices of the large coins in đồng and dollars, with the customer's own coins. #/crypto?ma=BTC is one coin.
// The parts shared with banking/invest.js are in components/InvestParts.js.
const CryptoPage = {
  _filter: { query: '', watched: false },
  _coins: null,
  _watched: new Set(),

  render: (container) => {
    const symbol = (router.param('ma') || '').trim().toUpperCase();
    if (symbol) {
      Invest.detail(container, 'CRYPTO', symbol);
      return;
    }
    const live = state.isLiveSession();
    const current = Invest.turn();
    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Tiền mã hóa', note: 'Giá thị trường thật, mua bán bằng tiền mô phỏng. Không có lệnh nào gửi tới sàn.', back: 'marketplace',
        tag: `<span data-simulation-badge>${UI.simulated()}</span>`,
        actions: UI.button('Danh mục đầu tư', { icon: 'trending-up', go: 'invest' })
      })}
      ${live ? '<div id="crypto-own"></div>' : Invest.demoNotice()}
      ${UI.section({ id: 'crypto-market', title: 'Bảng giá', body: UI.loading(6, 'Đang tải bảng giá…') })}
      ${UI.section({ title: 'Rủi ro', body: UI.notice(Invest.COIN_RISK, { tone: 'warn' }) })}`);
    if (live) CryptoPage._own(document.getElementById('crypto-own'), current);
    CryptoPage._market(document.getElementById('crypto-market'), current);
  },

  /** The coins the customer holds. The whole portfolio, with shares, is on the page Đầu tư. */
  _own: async (box, current) => {
    let portfolio;
    try {
      portfolio = await api.invest.portfolio();
    } catch (error) {
      if (current()) box.innerHTML = UI.notice(UI.errorText(error, 'Chưa tải được danh mục của bạn.'), { tone: 'warn' });
      return;
    }
    if (!current() || !portfolio) return;
    CryptoPage._watched = new Set(portfolio.watch.filter((w) => w.kind === 'CRYPTO').map((w) => w.symbol));
    CryptoPage._draw();
    const coins = portfolio.holdings.filter((h) => h.kind === 'CRYPTO');
    if (!coins.length) return;
    const sum = (key) => coins.reduce((total, h) => total + (h[key] || 0), 0);
    const profit = sum('profit');
    box.innerHTML = `
      <section class="nv-mint" aria-labelledby="crypto-value">
        <div class="nv-fig-head" id="crypto-value">Tiền mã hóa của bạn</div>
        ${UI.amount(sum('value'), { size: 'lg' })}
        <p>${profit < 0 ? 'Đang lỗ' : 'Đang lãi'} <b>${UI.money(Math.abs(profit))}</b> so với giá vốn</p>
      </section>
      ${UI.section({ title: 'Đang nắm giữ', body: `<div class="nv-long">${UI.rows(coins.map(Invest.holdingRow))}</div>` })}`;
  },

  _market: async (section, current, options) => {
    let market;
    CryptoPage._coins = null;
    try {
      market = await Invest.market('CRYPTO', options);
    } catch (error) {
      if (!current()) return;
      section.innerHTML = `<div class="nv-section-head"><h2>Bảng giá</h2></div>${UI.problem(UI.errorText(error, 'Chưa lấy được giá tiền mã hóa.'), { retryId: 'btn-crypto-retry' })}`;
      section.querySelector('#btn-crypto-retry').addEventListener('click', () => CryptoPage._market(section, current));
      return;
    }
    if (!current()) return;
    CryptoPage._coins = market.quotes;
    const filter = CryptoPage._filter;
    section.innerHTML = `
      <div class="nv-section-head"><h2>Bảng giá</h2>${UI.button('Cập nhật giá', { kind: 'quiet', icon: 'refresh-cw', id: 'btn-crypto-refresh' })}
        <p>Cập nhật ${Invest.time(market.fetchedAt)}. Nguồn ${UI.esc(Invest.SOURCES[market.source] || market.source)}. Giá đồng tính theo tỷ giá 1 USD = ${UI.rate(market.vndPerUsd)}. Dưới giá là thay đổi trong 24 giờ.</p></div>
      <div class="nvv-find">${UI.field({ id: 'crypto-search', label: 'Tìm tên hoặc mã', type: 'search', icon: 'search', value: filter.query, attrs: 'autocomplete="off"' })}</div>
      ${state.isLiveSession() ? UI.tabs({ label: 'Danh sách', items: [['all', 'Tất cả'], ['watched', 'Đang theo dõi']], active: filter.watched ? 'watched' : 'all', attr: 'data-list' }) : ''}
      <div id="crypto-list" aria-live="polite"></div>`;
    section.querySelector('#btn-crypto-refresh').addEventListener('click', (e) => {
      UI.busy(e.currentTarget, 'Đang lấy giá…');
      CryptoPage._market(section, current, { maxAge: 0 });
    });
    section.querySelector('#crypto-search').addEventListener('input', (e) => { filter.query = e.target.value; CryptoPage._draw(); });
    section.querySelectorAll('[data-list]').forEach((tab) => tab.addEventListener('click', () => {
      UI.setTab(tab);
      filter.watched = tab.dataset.list === 'watched';
      CryptoPage._draw();
    }));
    CryptoPage._draw();
  },

  _draw: () => {
    const list = document.getElementById('crypto-list');
    if (!list || !CryptoPage._coins) return;
    const { query, watched } = CryptoPage._filter;
    const q = ActivityPage.plain(query);
    const found = CryptoPage._coins.filter((c) => (!watched || CryptoPage._watched.has(c.symbol)) && (!q || ActivityPage.plain(`${c.symbol} ${c.name}`).includes(q)));
    if (found.length) list.innerHTML = UI.rows(found.map(CryptoPage._row));
    else if (watched && !CryptoPage._watched.size) list.innerHTML = UI.empty('Bạn chưa theo dõi đồng nào', { text: 'Mở một đồng rồi bấm Theo dõi để thấy đồng đó ở đây.', icon: 'star' });
    else list.innerHTML = UI.empty('Không tìm thấy đồng nào', { text: 'Thử tên ngắn hơn, ví dụ BTC.', icon: 'search' });
  },

  _row: (coin) => UI.row({
    lead: `<span class="nv-ring nvv-code">${UI.esc(coin.symbol)}</span>`,
    title: coin.name,
    note: `${Invest.usd(coin.priceUsd)}${coin.change7d === null ? '' : ` · 7 ngày ${Invest.moved(coin.change7d).toLowerCase()}`}`,
    value: Invest.price(coin.price), valueNote: Invest.moved(coin.change1d), valueClass: 'nv-num',
    end: CryptoPage._spark(coin),
    go: `crypto?ma=${encodeURIComponent(coin.symbol)}`
  }),

  /** Seven days as a small line, for screens with room. Left out when the points are a day old. */
  _spark: ({ spark, name }) => {
    if (!spark || spark.points.length < 2 || Date.now() - new Date(spark.at).getTime() > 864e5) return '';
    const [min, max] = [Math.min(...spark.points), Math.max(...spark.points)];
    const at = (value, i) => `${((i / (spark.points.length - 1)) * 96).toFixed(1)},${(30 - ((value - min) / (max - min || 1)) * 28).toFixed(1)}`;
    return `<svg class="nvv-spark" viewBox="0 0 96 32" role="img" aria-label="Diễn biến 7 ngày của ${UI.esc(name)}"><polyline points="${spark.points.map(at).join(' ')}"/></svg>`;
  }
};

window.CryptoPage = CryptoPage;
