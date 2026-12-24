// neoviet360/banking/invest.js
// Đầu tư: the customer's portfolio (shares and coins) at real prices, and the list of Vietnamese shares. #/invest?ma=FPT is one share.
// The parts shared with global/crypto.js are in components/InvestParts.js.
const InvestPage = {
  PAGE_SIZE: 15,
  _filter: { query: '', sector: '', exchange: '', watched: false },
  _shown: 15,

  render: (container) => {
    const symbol = (router.param('ma') || '').trim().toUpperCase();
    if (symbol) {
      Invest.detail(container, 'STOCK', symbol);
      return;
    }
    const live = state.isLiveSession();
    const current = Invest.turn();
    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Đầu tư', note: 'Giá thị trường thật, mua bán bằng tiền mô phỏng. Không có lệnh nào gửi tới sở giao dịch.', back: 'dashboard',
        tag: `<span data-simulation-badge>${UI.simulated('Mô phỏng')}</span>`,
        actions: UI.button('Tiền mã hóa', { icon: 'coins', go: 'crypto' })
      })}
      ${live ? `<div id="invest-portfolio">${UI.loading(3, 'Đang tải danh mục…')}</div>` : Invest.demoNotice()}
      ${UI.section({ id: 'invest-market', title: 'Cổ phiếu', body: UI.loading(6, 'Đang tải bảng giá…') })}`);
    if (live) InvestPage._portfolio(document.getElementById('invest-portfolio'), current);
    InvestPage._market(document.getElementById('invest-market'), current);
  },

  // ---- Portfolio ----
  _portfolio: async (box, current) => {
    let portfolio;
    try {
      [portfolio] = await Promise.all([api.invest.portfolio(), state.accounts.length ? null : state.ensureAccounts()]);
    } catch (error) {
      if (!current()) return;
      box.innerHTML = UI.problem(UI.errorText(error, 'Chưa tải được danh mục của bạn.'), { retryId: 'btn-portfolio-retry' });
      box.querySelector('#btn-portfolio-retry').addEventListener('click', () => {
        box.innerHTML = UI.loading(3);
        InvestPage._portfolio(box, current);
      });
      return;
    }
    if (!current() || !portfolio) return;
    const account = state.payAccount();
    const cash = ['Tiền có thể đầu tư', account ? UI.money(account.balance, account.currency) : 'Chưa có tài khoản'];
    InvestPage._watched = new Set(portfolio.watch.filter((w) => w.kind === 'STOCK').map((w) => w.symbol));
    InvestPage._drawMarket();

    if (!portfolio.holdings.length) {
      box.innerHTML = `
        <section class="nv-mint nvi-figure" aria-label="Danh mục của bạn">
          <div><h2>${portfolio.orders ? 'Bạn không còn khoản đầu tư nào' : 'Bạn chưa có khoản đầu tư nào'}</h2>
            <p>${portfolio.orders ? 'Bạn đã bán hết. Các lệnh đã đặt ở ngay dưới.' : 'Chọn một cổ phiếu, xem giá và mức rủi ro, rồi đặt lệnh mua đầu tiên bằng số dư mô phỏng.'}</p>
            <div class="nv-btns nvv-gap">${UI.button('Chọn cổ phiếu', { kind: 'main', id: 'btn-invest-first' })}${UI.button('Xem tiền mã hóa', { go: 'crypto' })}</div></div>
          ${UI.facts([cash, portfolio.orders > 0 && InvestPage._realized(portfolio)])}
        </section>
        ${portfolio.orders ? UI.section({ title: 'Lệnh đã đặt', body: '<div id="invest-orders"></div>' }) : ''}`;
      box.querySelector('#btn-invest-first').addEventListener('click', () => {
        document.getElementById('invest-market').scrollIntoView?.({ block: 'start' });
        document.getElementById('invest-search')?.focus({ preventScroll: true });
      });
      if (portfolio.orders) Invest.orders(box.querySelector('#invest-orders'));
      return;
    }

    const { value, cost, profit, profitPercent, today, unpriced } = portfolio;
    box.innerHTML = `
      <section class="nv-mint nvi-figure" aria-labelledby="invest-value">
        <div>
          <h2 id="invest-value">Giá trị danh mục</h2>
          ${UI.amount(value, { size: 'lg' })}
          <p>${profit < 0 ? 'Đang lỗ' : 'Đang lãi'} <b>${UI.money(Math.abs(profit))}</b>${profitPercent === null ? '' : ` (${UI.percent(Math.abs(profitPercent), 2)})`} so với giá vốn</p>
          <p class="nv-small nv-muted">${UI.esc(InvestPage._priceDates(portfolio))}</p>
        </div>
        ${UI.facts([
          cash,
          ['Giá vốn, gồm phí mua', UI.money(cost)],
          ['Thay đổi gần nhất', Invest.gain(today)],
          InvestPage._realized(portfolio)
        ])}
      </section>
      ${unpriced.length ? `<div class="nvv-gap">${UI.notice(`Chưa có giá của ${unpriced.join(', ')} nên chưa tính vào các số trên.`, { tone: 'warn' })}</div>` : ''}
      <div class="nv-split">
        <div>
          ${UI.section({ title: 'Đang nắm giữ', body: `<div class="nv-long">${UI.rows(portfolio.holdings.map(Invest.holdingRow))}</div>` })}
          ${UI.section({ title: 'Giá trị theo ngày', body: `<div id="invest-history">${UI.loading(3, 'Đang tính…')}</div>` })}
        </div>
        ${UI.section({ title: 'Lệnh gần đây', body: '<div id="invest-orders"></div>' })}
      </div>
      <p class="nvi-note">Thay đổi gần nhất: cổ phiếu so với phiên trước, tiền mã hóa so với 24 giờ trước. Danh mục mô phỏng không có cổ tức và chưa điều chỉnh khi cổ phiếu chia tách.</p>`;
    Invest.orders(box.querySelector('#invest-orders'));
    InvestPage._history(box.querySelector('#invest-history'), current);
  },

  _realized: ({ realized }) => [realized < 0 ? 'Lỗ từ các lần bán' : 'Lãi từ các lần bán', UI.money(Math.abs(realized))],

  /** 'Cổ phiếu: giá đóng cửa phiên 23/12/2026. Tiền mã hóa: cập nhật 12:24.' */
  _priceDates: ({ holdings, priceDates }) => {
    const has = (kind) => holdings.some((h) => h.kind === kind);
    return [
      has('STOCK') && priceDates.STOCK && `Cổ phiếu: giá đóng cửa phiên ${Invest.date(priceDates.STOCK)}.`,
      has('CRYPTO') && priceDates.CRYPTO && `Tiền mã hóa: cập nhật ${Invest.time(priceDates.CRYPTO)}.`
    ].filter(Boolean).join(' ');
  },

  _history: async (box, current) => {
    let history;
    try {
      history = await api.invest.portfolioHistory();
    } catch (error) {
      if (!current()) return;
      box.innerHTML = UI.problem(UI.errorText(error, 'Chưa tính được giá trị các ngày trước.'), { retryId: 'btn-history-invest-retry' });
      box.querySelector('#btn-history-invest-retry').addEventListener('click', () => InvestPage._history(box, current));
      return;
    }
    if (!current()) return;
    const { points = [], missing = [] } = history || {};
    if (points.length < 2) {
      box.innerHTML = '<p class="nvi-note">Bạn mới bắt đầu hôm nay. Biểu đồ hiện từ ngày mai, tính từ các lệnh của bạn và giá đóng cửa từng ngày.</p>';
      return;
    }
    const day = (text) => text.split('-').slice(1).reverse().map(Number).join('/');
    const last = points.at(-1);
    box.innerHTML = `<div class="nv-chart"><canvas id="invest-value-canvas" role="img" aria-label="Biểu đồ giá trị danh mục từ ${day(points[0].day)} đến ${day(last.day)}. Hiện tại ${UI.money(last.value)}, giá vốn ${UI.money(last.cost)}."></canvas></div>
      ${missing.length ? `<p class="nvi-note">Chưa lấy được giá quá khứ của ${UI.esc(missing.join(', '))}: các ngày trước đang tính theo giá lúc mua.</p>` : ''}`;
    Invest.draw('invest-value-canvas', {
      type: 'line',
      data: {
        labels: points.map((p) => day(p.day)),
        datasets: [ChartTheme.line('Giá trị', points.map((p) => p.value)), ChartTheme.line('Giá vốn', points.map((p) => p.cost), { n: 'rest', dashed: true })]
      },
      options: Invest.chartOptions({ legend: true })
    });
  },

  // ---- Price list ----
  _quotes: null,
  _watched: new Set(),

  _market: async (section, current) => {
    let market;
    InvestPage._quotes = null;
    try {
      market = await Invest.market('STOCK');
    } catch (error) {
      if (!current()) return;
      section.innerHTML = `<div class="nv-section-head"><h2>Cổ phiếu</h2></div>${UI.problem(UI.errorText(error, 'Chưa lấy được giá cổ phiếu.'), { retryId: 'btn-invest-retry' })}`;
      section.querySelector('#btn-invest-retry').addEventListener('click', () => InvestPage._market(section, current));
      return;
    }
    if (!current()) return;
    InvestPage._quotes = market.quotes;
    const filter = InvestPage._filter;
    const choices = (key, all, name = (v) => v) => [['', all], ...[...new Set(market.quotes.map((q) => q[key]).filter(Boolean))].map((v) => [v, name(v)]).sort((a, b) => a[1].localeCompare(b[1], 'vi'))];
    section.innerHTML = `
      <div class="nv-section-head"><h2>Cổ phiếu</h2>
        <p>Giá đóng cửa phiên ${Invest.date(market.asOf)}, ${market.quotes.length} mã trên HOSE và HNX. Nguồn <a class="nv-link" href="${UI.esc(market.site)}" target="_blank" rel="noopener noreferrer">${UI.esc(Invest.SOURCES[market.source] || market.source)}</a>. Chữ cái A đến E là hạng rủi ro, A ít rủi ro nhất.</p></div>
      <div class="nvv-find">
        ${UI.field({ id: 'invest-search', label: 'Tìm mã hoặc tên công ty', type: 'search', icon: 'search', value: filter.query, attrs: 'autocomplete="off"' })}
        ${UI.field({ id: 'invest-sector', label: 'Ngành', type: 'select', value: filter.sector, options: choices('sector', 'Mọi ngành', Invest.sector) })}
        ${UI.field({ id: 'invest-exchange', label: 'Sàn', type: 'select', value: filter.exchange, options: choices('exchange', 'Mọi sàn') })}
      </div>
      ${state.isLiveSession() ? UI.tabs({ label: 'Danh sách', items: [['all', 'Tất cả'], ['watched', 'Đang theo dõi']], active: filter.watched ? 'watched' : 'all', attr: 'data-list' }) : ''}
      <div id="invest-list" aria-live="polite"></div>`;
    const changed = (change) => {
      Object.assign(filter, change);
      InvestPage._shown = InvestPage.PAGE_SIZE;
      InvestPage._drawMarket();
    };
    section.querySelector('#invest-search').addEventListener('input', (e) => changed({ query: e.target.value }));
    section.querySelector('#invest-sector').addEventListener('change', (e) => changed({ sector: e.target.value }));
    section.querySelector('#invest-exchange').addEventListener('change', (e) => changed({ exchange: e.target.value }));
    section.querySelectorAll('[data-list]').forEach((tab) => tab.addEventListener('click', () => {
      UI.setTab(tab);
      changed({ watched: tab.dataset.list === 'watched' });
    }));
    InvestPage._drawMarket();
  },

  /** The quotes that fit the filters; a query that starts a code comes before one inside a company name. */
  _find: (quotes, { query, sector, exchange, watched }, watchedCodes) => {
    const q = ActivityPage.plain(query);
    const rank = (quote) => (quote.symbol.toLowerCase().startsWith(q) ? 0 : 1);
    return quotes.filter((quote) => (!sector || quote.sector === sector) && (!exchange || quote.exchange === exchange)
      && (!watched || watchedCodes.has(quote.symbol)) && (!q || ActivityPage.plain(`${quote.symbol} ${quote.name}`).includes(q)))
      .sort((a, b) => (q ? rank(a) - rank(b) : 0) || a.symbol.localeCompare(b.symbol));
  },

  _drawMarket: () => {
    const list = document.getElementById('invest-list');
    if (!list || !InvestPage._quotes) return;
    const filter = InvestPage._filter;
    const found = InvestPage._find(InvestPage._quotes, filter, InvestPage._watched);
    if (!found.length) {
      list.innerHTML = filter.watched && !InvestPage._watched.size
        ? UI.empty('Bạn chưa theo dõi mã nào', { text: 'Mở một cổ phiếu rồi bấm Theo dõi để thấy mã đó ở đây.', icon: 'star' })
        : UI.empty('Không tìm thấy cổ phiếu nào', { text: 'Thử từ khóa ngắn hơn hoặc bỏ bớt bộ lọc.', icon: 'search' });
      return;
    }
    const rest = found.length - InvestPage._shown;
    list.innerHTML = `${UI.rows(found.slice(0, InvestPage._shown).map(InvestPage._row))}
      ${rest > 0 ? UI.button(`Xem thêm (còn ${rest})`, { block: true, id: 'btn-invest-more' }) : ''}`;
    list.querySelector('#btn-invest-more')?.addEventListener('click', () => {
      const first = InvestPage._shown;
      InvestPage._shown += 30;
      InvestPage._drawMarket();
      list.querySelectorAll('.nv-row')[first]?.focus();
    });
  },

  _row: (quote) => UI.row({
    lead: `<span class="nv-ring nvv-code">${UI.esc(quote.symbol)}</span>`,
    title: quote.name,
    note: `${[quote.exchange, Invest.sector(quote.sector)].filter(Boolean).join(' · ')}${quote.problem ? ' · Tạm chưa mua bán được' : ''}`,
    value: Invest.price(quote.price), valueNote: Invest.moved(quote.change1d), valueClass: 'nv-num',
    end: Invest.tierStatus(quote.tier),
    go: `invest?ma=${encodeURIComponent(quote.symbol)}`
  })
};

window.InvestPage = InvestPage;
