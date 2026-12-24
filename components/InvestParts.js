// neoviet360/components/InvestParts.js
// What the pages Đầu tư and Tiền mã hóa share: prices, the page of one share or coin, the order box, holdings and order rows.
// Prices are real and come from the server; orders use the simulated money of the account and never reach a market.
const Invest = {
  SOURCES: { 'vn-market-risk': 'VN Market Risk', coingecko: 'CoinGecko', binance: 'Binance', coinlore: 'CoinLore' },
  SECTORS: {
    Financials: 'Tài chính', Consumer: 'Tiêu dùng', 'Real Estate': 'Bất động sản', Industrials: 'Công nghiệp', Materials: 'Nguyên vật liệu',
    Technology: 'Công nghệ', Healthcare: 'Y tế', Utilities: 'Tiện ích', Energy: 'Năng lượng'
  },
  // [name, tone, what it means]. The VN Market Risk project scores 0 to 100 from price swings, liquidity, floor sessions, the deepest fall and beta.
  TIERS: {
    A: ['Rủi ro thấp', 'ok', 'Giá ít biến động và dễ mua bán hơn phần lớn các mã khác.'],
    B: ['Rủi ro vừa phải', 'ok', 'Giá biến động ở mức thường gặp trên thị trường.'],
    C: ['Rủi ro khá cao', 'warn', 'Giá biến động mạnh hơn hoặc khó mua bán hơn mức thường gặp.'],
    D: ['Rủi ro cao', 'warn', 'Giá có thể tăng giảm nhanh và mất nhiều giá trị trong thời gian ngắn.'],
    E: ['Rủi ro rất cao', 'bad', 'Rất ít giao dịch, đang bị hạn chế hoặc giá biến động rất mạnh. Có lúc muốn bán cũng khó bán được.']
  },
  // [id, label, interval of the API, how many days of it]
  RANGES: {
    STOCK: [['1m', '1T', 'd1', 31], ['3m', '3T', 'd1', 92], ['6m', '6T', 'd1', 183], ['1y', '1N', 'd1', 366], ['all', 'Tất cả', 'd1', Infinity]],
    CRYPTO: [['1d', '24 giờ', 'm15', 1], ['7d', '7 ngày', 'h1', 7], ['30d', '30 ngày', 'h1', 30], ['1y', '1 năm', 'd1', 366]]
  },
  RANGE_WORDS: { '1m': '1 tháng', '3m': '3 tháng', '6m': '6 tháng', '1y': '1 năm', all: 'toàn bộ thời gian có số liệu', '1d': '24 giờ', '7d': '7 ngày', '30d': '30 ngày' },
  PAGES: { STOCK: 'invest', CRYPTO: 'crypto' },
  KEEP_MS: 60000, // prices on this device older than this are asked for again

  _markets: {}, // kind -> { at, data }
  _charts: {},
  _range: { STOCK: '6m', CRYPTO: '7d' },

  // ---- Words and numbers ----
  /** 47.350 ₫, 87,41 ₫, 0,1234 ₫ */
  price(value) {
    if (value >= 1000) return UI.money(value);
    return `${Number(value).toLocaleString('vi-VN', value >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 })} ₫`;
  },

  usd(value) {
    if (value >= 1) return UI.money(value, 'USD');
    return `${Number(value).toLocaleString('vi-VN', { maximumSignificantDigits: 4 })} US$`;
  },

  /** 'Tăng 1,24%', 'Giảm 0,5%', 'Không đổi' */
  moved(change, digits = 2) {
    if (change === null || change === undefined) return 'Chưa có số liệu';
    const text = UI.percent(Math.abs(change), digits);
    return Number(Math.abs(change).toFixed(digits)) === 0 ? 'Không đổi' : `${change > 0 ? 'Tăng' : 'Giảm'} ${text}`;
  },

  /** '+1.250.000 ₫', '−35.000 ₫' */
  gain(value) {
    return `${value > 0 ? '+' : ''}${UI.money(value)}`;
  },

  units(quantity) {
    return Number(quantity).toLocaleString('vi-VN', { maximumFractionDigits: 8 });
  },

  /** 23/12/2026 */
  date(iso) {
    return new Date(iso).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  },

  time(iso) {
    const time = new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
    return DemoDates.vnDay(new Date(iso)) === DemoDates.vnDay() ? time : `${time} ngày ${Invest.date(iso)}`;
  },

  /** When the price is from: a share has one per session, a coin one per minute. */
  priced(kind, quote) {
    return kind === 'STOCK' ? `Giá đóng cửa phiên ${Invest.date(quote.pricedAt)}` : `Cập nhật ${Invest.time(quote.pricedAt)}`;
  },

  tierStatus(tier) {
    const [name, tone] = Invest.TIERS[tier] || [];
    return name ? UI.status(tier, tone, { attrs: `title="Hạng rủi ro ${tier}: ${name}" aria-label="Hạng rủi ro ${tier}, ${name.toLowerCase()}"` }) : '';
  },

  sector: (name) => Invest.SECTORS[name] || name || '',

  /** What a person types as a quantity, as the decimal text the server wants: '0,5' and '0.5' → '0.5', '1.200' → '1200'. '' when it is not one. */
  parseUnits(text) {
    let value = String(text ?? '').replace(/\s/g, '');
    if (value.includes(',')) value = value.replace(/\./g, '').replace(',', '.');
    else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(value)) value = value.replace(/\./g, '');
    if (!/^(\d+\.?\d*|\.\d+)$/.test(value)) return '';
    const [whole, part = ''] = value.split('.');
    return Invest.trim(`${whole.replace(/^0+(?=\d)/, '') || '0'}.${part}`);
  },

  trim: (decimal) => decimal.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''),

  /** The most units an amount buys, cut to 8 places. */
  unitsFor(amount, price) {
    return Invest.trim((Math.floor((amount / price) * 1e8) / 1e8).toFixed(8));
  },

  /** What an order costs or brings, as the server works it out: { amount, fee, tax, total }. */
  sums(rules, side, quantity, price) {
    const amount = Math.round(Number(quantity) * price);
    const fee = Math.round(amount * rules.fee);
    const tax = side === 'SELL' ? Math.round(amount * rules.tax) : 0;
    return { amount, fee, tax, total: side === 'BUY' ? amount + fee : amount - fee - tax };
  },

  // ---- Data ----
  /** The price list of one kind. maxAge 0 asks the server in any case. */
  async market(kind, { maxAge = Invest.KEEP_MS } = {}) {
    const held = Invest._markets[kind];
    if (held && Date.now() - held.at < maxAge) return held.data;
    const data = await api.invest.market(kind);
    if (!data?.quotes?.length) throw new Error('Chưa lấy được giá. Bạn thử lại sau ít phút.');
    Invest._markets[kind] = { at: Date.now(), data };
    return data;
  },

  /** True while the page that started loading is still the one on the screen. */
  turn() {
    const mine = Invest._turn = {};
    const address = window.location.hash;
    return () => Invest._turn === mine && window.location.hash === address;
  },

  draw(id, config) {
    const canvas = document.getElementById(id);
    if (!canvas || !window.Chart) return; // the chart script did not load; the same numbers are in words next to it
    Invest._charts[id]?.destroy();
    Invest._charts[id] = new Chart(canvas, config);
  },

  chartOptions({ money = UI.money.bind(UI), legend = false } = {}) {
    const options = ChartTheme.options({ legend, extra: { plugins: { tooltip: { callbacks: { label: (item) => ` ${item.dataset.label}: ${money(item.parsed.y)}` } } } } });
    options.scales.y.beginAtZero = false;
    // Prices move in a narrow band: as many decimals as the step between two lines needs, so that no two lines read the same.
    options.scales.y.ticks.callback = (value, _i, ticks) => {
      const [unit, name] = value >= 1e9 ? [1e9, ' tỷ'] : value >= 1e6 ? [1e6, ' tr'] : value >= 1e4 ? [1e3, ' ng'] : [1, ' ₫'];
      const step = Math.abs(ticks[1]?.value - ticks[0]?.value) || unit;
      return `${(value / unit).toLocaleString('vi-VN', { maximumFractionDigits: Math.min(8, Math.max(0, Math.ceil(-Math.log10(step / unit) - 0.001) + 1)) })}${name}`;
    };
    return options;
  },

  // ---- Rows ----
  holdingRow(h) {
    const page = Invest.PAGES[h.kind];
    const note = `${Invest.units(h.quantity)} ${h.kind === 'STOCK' ? 'cổ phiếu' : h.symbol} · vốn ${Invest.price(h.averageCost)}${h.price === null ? '' : ` · giá ${Invest.price(h.price)}`}`;
    return UI.row({
      lead: `<span class="nv-ring nvv-code">${UI.esc(h.symbol)}</span>`,
      title: h.kind === 'STOCK' ? h.symbol : h.name, note,
      value: h.value === null ? 'Chưa có giá' : UI.money(h.value),
      valueNote: h.value === null ? '' : `${Invest.gain(h.profit)}${h.profitPercent === null ? '' : ` (${UI.percent(h.profitPercent, 2).replace('-', '−')})`}`,
      valueClass: 'nv-num', go: `${page}?ma=${h.symbol}`
    });
  },

  orderRow(order) {
    const buy = order.side === 'BUY';
    const total = buy ? order.amount + order.fee : order.amount - order.fee - order.tax;
    const costs = `${order.tax ? 'Phí và thuế' : 'Phí'} ${UI.money(order.fee + order.tax)}`;
    return UI.row({
      icon: buy ? 'arrow-down-left' : 'arrow-up-right',
      title: `${buy ? 'Mua' : 'Bán'} ${Invest.units(order.quantity)} ${order.symbol}`,
      note: `${UI.day({ timestamp: order.createdAt })} · giá ${Invest.price(order.price)}`,
      value: `${buy ? '−' : '+'}${UI.money(total)}`, valueClass: `nv-num ${buy ? '' : 'nv-in-money'}`,
      valueNote: buy || order.profit === null ? costs : `${order.profit < 0 ? 'Lỗ' : 'Lãi'} ${UI.money(Math.abs(order.profit))}`
    });
  },

  /** Order history in `box`, a page at a time. */
  async orders(box, filter = {}, { size = 5 } = {}) {
    const rows = [];
    const more = async (limit) => {
      const next = await api.invest.orders({ ...filter, limit, offset: rows.length });
      rows.push(...(next || []));
      const rest = (next || []).length === limit;
      box.innerHTML = rows.length
        ? `${UI.rows(rows.map(Invest.orderRow))}${rest ? UI.button('Xem thêm lệnh', { block: true, attrs: 'data-orders-more' }) : ''}`
        : UI.empty('Chưa có lệnh nào', { text: 'Lệnh mua và bán của bạn sẽ hiện ở đây.', icon: 'clock' });
      box.querySelector('[data-orders-more]')?.addEventListener('click', async (e) => {
        const ready = UI.busy(e.currentTarget, 'Đang tải…');
        try { await more(20); } catch (error) { ready(); Toast.error(UI.errorText(error, 'Chưa tải được thêm lệnh.')); }
      });
    };
    box.innerHTML = UI.loading(2);
    try {
      await more(size);
    } catch (error) {
      box.innerHTML = UI.problem(UI.errorText(error, 'Chưa tải được lệnh đã đặt.'), { retryId: 'btn-orders-retry' });
      box.querySelector('#btn-orders-retry').addEventListener('click', () => Invest.orders(box, filter, { size }));
    }
  },

  /** Shown to demo sessions in place of everything that belongs to an account. */
  demoNotice() {
    return UI.notice('Phiên dùng thử xem được giá thị trường. Để mua bán mô phỏng và có danh mục riêng, bạn hãy đăng nhập bằng tài khoản NeoViet.');
  },

  // ---- One share or coin ----
  async detail(container, kind, symbol) {
    const live = state.isLiveSession();
    const current = Invest.turn();
    const page = Invest.PAGES[kind];
    const head = (quote, actions = '') => UI.pageHead({
      title: quote ? (kind === 'STOCK' ? quote.symbol : `${quote.name} (${quote.symbol})`) : symbol,
      note: !quote ? '' : kind === 'STOCK' ? [quote.name, quote.exchange, Invest.sector(quote.sector)].filter(Boolean).join(' · ') : 'Tiền mã hóa',
      back: page, actions, tag: `<span data-simulation-badge>${UI.simulated()}</span>`
    });
    const fail = (text, retry) => {
      container.innerHTML = UI.page(`${head()}${UI.problem(text, retry ? { retryId: 'btn-invest-retry' } : {})}`);
      container.querySelector('#btn-invest-retry')?.addEventListener('click', () => Invest.detail(container, kind, symbol));
    };
    container.innerHTML = UI.page(`${head()}${UI.loading(5, 'Đang tải giá…')}`);

    let market;
    try {
      market = await Invest.market(kind);
    } catch (error) {
      if (current()) fail(UI.errorText(error, 'Chưa lấy được giá. Bạn thử lại sau ít phút.'), true);
      return;
    }
    if (!current()) return;
    const quote = market.quotes.find((q) => q.symbol === symbol);
    if (!quote) {
      container.innerHTML = UI.page(`${head()}${UI.empty(`Không có mã ${symbol}`, { text: 'Mã này không có trong danh sách giá.', icon: 'search', action: UI.button(kind === 'STOCK' ? 'Xem danh sách cổ phiếu' : 'Xem danh sách tiền mã hóa', { kind: 'main', go: page }) })}`);
      return;
    }

    const change = kind === 'STOCK' ? 'so với phiên trước' : 'trong 24 giờ';
    container.innerHTML = UI.page(`
      ${head(quote, live ? '<span id="invest-watch"></span>' : '')}
      <section class="nv-mint nvi-figure" aria-label="Giá hiện tại">
        <div>
          <h2>Giá 1 ${kind === 'STOCK' ? 'cổ phiếu' : quote.symbol}</h2>
          ${Invest.priceFigure(quote.price)}
          <p>${kind === 'CRYPTO' ? `${UI.esc(Invest.usd(quote.priceUsd))} · ` : ''}${UI.esc(Invest.moved(quote.change1d))}${quote.change1d === null ? '' : ` ${change}`}</p>
          <p class="nv-small nv-muted">${UI.esc(Invest.priced(kind, quote))}. Nguồn ${UI.esc(Invest.SOURCES[market.source] || market.source)}.</p>
        </div>
        ${live ? `<div id="invest-position">${UI.loading(2)}</div>` : Invest.demoNotice()}
      </section>
      ${quote.problem ? `<div class="nvv-gap">${UI.notice(quote.problem, { tone: 'warn', title: 'Tạm thời chưa mua bán được' })}</div>` : ''}
      ${quote.notice ? `<div class="nvv-gap">${UI.notice(`${quote.notice}${quote.noticeDay ? `, từ ${Invest.date(quote.noticeDay)}` : ''}.`, { tone: 'warn', title: 'Lưu ý từ sở giao dịch' })}</div>` : ''}
      <div class="nv-split">
        ${UI.section({
          title: 'Diễn biến giá',
          body: `${UI.tabs({ label: 'Khoảng thời gian', items: Invest.RANGES[kind].map(([id, label]) => [id, label]), active: Invest._range[kind], attr: 'data-range' })}
            <div id="invest-chart" class="nvv-chart"></div>`
        })}
        <div>
          ${UI.section({ title: 'Số liệu chính', body: '<div id="invest-facts"></div>' })}
          ${kind === 'STOCK' ? Invest.riskSection(quote, market.site) : UI.section({ title: 'Trước khi mua', body: UI.notice(Invest.COIN_RISK, { tone: 'warn' }) })}
        </div>
      </div>
      ${live ? UI.section({ title: `Lệnh ${symbol} của bạn`, body: '<div id="invest-orders"></div>' }) : ''}`);

    const facts = document.getElementById('invest-facts');
    facts.innerHTML = Invest.keyFacts(kind, quote, null, market);
    container.querySelectorAll('[data-range]').forEach((tab) => tab.addEventListener('click', () => {
      UI.setTab(tab);
      Invest._range[kind] = tab.dataset.range;
      Invest.priceChart(kind, quote, current);
    }));
    Invest.priceChart(kind, quote, current, (stats) => { facts.innerHTML = Invest.keyFacts(kind, quote, stats, market); });
    if (live) {
      Invest.orders(document.getElementById('invest-orders'), { kind, symbol });
      Invest.position(kind, quote, current);
    }
  },

  COIN_RISK: 'Giá tiền mã hóa có thể tăng giảm vài chục phần trăm trong thời gian ngắn, và bạn có thể mất toàn bộ số tiền bỏ vào. Trang này để tập theo dõi và đặt lệnh, không phải lời khuyên đầu tư.',

  priceFigure(value) {
    const text = Invest.price(value);
    return `<span class="nv-amount nv-amount-lg" style="--len:${text.length}">${UI.esc(text)}</span>`;
  },

  riskSection(quote, site) {
    const [name, , meaning] = Invest.TIERS[quote.tier] || ['Chưa chấm hạng', '', 'Chưa đủ số liệu để chấm hạng rủi ro cho mã này.'];
    return UI.section({
      title: 'Mức rủi ro',
      body: `<p class="nvi-line">${Invest.tierStatus(quote.tier)} <b>${UI.esc(name)}</b>${quote.score === null || quote.score === undefined ? '' : ` <span class="nv-muted">${Number(quote.score).toLocaleString('vi-VN', { maximumFractionDigits: 0 })} trên 100 điểm rủi ro</span>`}</p>
        <p class="nvi-note">${UI.esc(meaning)} Hạng A là ít rủi ro nhất, E là nhiều nhất. Điểm tính từ mức biến động giá và thanh khoản, không dự báo giá sẽ tăng hay giảm.</p>
        <p><a class="nv-more-link" href="${UI.esc(`${site}/ticker/${encodeURIComponent(quote.symbol)}`)}" target="_blank" rel="noopener noreferrer">Xem phân tích ${UI.esc(quote.symbol)} trên VN Market Risk${UI.icon('external-link')}</a></p>`
    });
  },

  keyFacts(kind, quote, stats, market) {
    if (kind === 'CRYPTO') {
      return UI.facts([
        ['24 giờ qua', Invest.moved(quote.change1d)],
        ['7 ngày qua', Invest.moved(quote.change7d)],
        ['Giá đô la Mỹ', Invest.usd(quote.priceUsd)],
        ['Tỷ giá đã dùng', `1 USD = ${UI.rate(market.vndPerUsd)}`],
        ['Phí mua bán', UI.percent(market.rules.fee * 100, 2)]
      ]);
    }
    const shares = (n) => `${Math.round(n).toLocaleString('vi-VN')} cổ phiếu`;
    return UI.facts([
      ['5 phiên qua', Invest.moved(quote.change7d)],
      ['1 tháng qua', Invest.moved(quote.change1m)],
      stats?.last?.open && ['Mở cửa', Invest.price(stats.last.open)],
      stats?.last?.high && ['Cao và thấp trong phiên', `${Invest.price(stats.last.high)} và ${Invest.price(stats.last.low)}`],
      stats?.high && [`Đóng cửa cao nhất ${stats.sessions >= 240 ? '1 năm' : `${stats.sessions} phiên`}`, Invest.price(stats.high)],
      stats?.low && [`Đóng cửa thấp nhất ${stats.sessions >= 240 ? '1 năm' : `${stats.sessions} phiên`}`, Invest.price(stats.low)],
      stats?.last?.volume && ['Khối lượng phiên', shares(stats.last.volume)],
      stats?.volume20 && ['Trung bình 20 phiên', shares(stats.volume20)],
      ['Phí mua bán', UI.percent(market.rules.fee * 100, 2)],
      ['Thuế khi bán', UI.percent(market.rules.tax * 100, 2)]
    ]);
  },

  async priceChart(kind, quote, current, withStats) {
    const box = document.getElementById('invest-chart');
    const [range, , interval, days] = Invest.RANGES[kind].find(([id]) => id === Invest._range[kind]);
    const stillHere = () => current() && Invest._range[kind] === range;
    box.innerHTML = UI.loading(3, 'Đang tải biểu đồ…');
    let history;
    try {
      history = await api.invest.history({ kind, symbol: quote.symbol, interval });
    } catch (error) {
      if (!stillHere()) return;
      box.innerHTML = UI.problem(UI.errorText(error, 'Chưa lấy được giá quá khứ.'), { retryId: 'btn-chart-retry' });
      box.querySelector('#btn-chart-retry').addEventListener('click', () => Invest.priceChart(kind, quote, current, withStats));
      return;
    }
    if (current() && history?.stats) withStats?.(history.stats);
    if (!stillHere()) return;
    const at = (point) => new Date(point[0]).getTime();
    const all = history?.points || [];
    const points = days === Infinity ? all : all.filter((p) => at(p) >= at(all.at(-1)) - days * 864e5);
    if (points.length < 2) {
      box.innerHTML = UI.empty('Chưa đủ số liệu để vẽ', { text: 'Mã này chưa có giá trong khoảng thời gian bạn chọn.', icon: 'chart-column' });
      return;
    }
    const values = points.map((p) => p[1]);
    const [first, last, high, low] = [values[0], values.at(-1), Math.max(...values), Math.min(...values)];
    const label = (p) => {
      if (range === '1d') return new Date(p[0]).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
      const day = DemoDates.vnDay(new Date(p[0])).split('-').map(Number);
      if (interval === 'h1') return `${day[2]}/${day[1]} ${new Date(p[0]).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })}`;
      return `${day[2]}/${day[1]}${days > 183 ? `/${day[0]}` : ''}`;
    };
    const words = `${Invest.moved((last / first - 1) * 100)} trong ${Invest.RANGE_WORDS[range]}. Cao nhất ${Invest.price(high)}, thấp nhất ${Invest.price(low)}.`;
    box.innerHTML = `<div class="nv-chart"><canvas id="invest-price-canvas" role="img" aria-label="${UI.esc(`Biểu đồ giá ${quote.symbol}. ${words}`)}"></canvas></div>
      <p class="nvi-note">${UI.esc(words)}${kind === 'STOCK' ? ' Giá quá khứ đã điều chỉnh theo cổ tức và chia tách.' : ' Giá đồng của các ngày trước tính theo tỷ giá hiện tại.'}</p>`;
    const line = ChartTheme.line('Giá', values, { area: true });
    Invest.draw('invest-price-canvas', { type: 'line', data: { labels: points.map(label), datasets: [{ ...line, fill: 'start' }] }, options: Invest.chartOptions({ money: Invest.price }) });
  },

  /** What the customer holds of it, the buttons, and the star. */
  async position(kind, quote, current) {
    const box = document.getElementById('invest-position');
    let portfolio;
    try {
      portfolio = await api.invest.portfolio();
    } catch (error) {
      if (!current()) return;
      box.innerHTML = UI.problem(UI.errorText(error, 'Chưa tải được danh mục của bạn.'), { retryId: 'btn-position-retry' });
      box.querySelector('#btn-position-retry').addEventListener('click', () => Invest.position(kind, quote, current));
      return;
    }
    if (!current() || !portfolio) return;
    const held = portfolio.holdings.find((h) => h.kind === kind && h.symbol === quote.symbol);
    const off = quote.problem ? 'disabled' : '';
    box.innerHTML = `
      ${held ? UI.facts([
        ['Bạn đang có', `${Invest.units(held.quantity)} ${kind === 'STOCK' ? 'cổ phiếu' : quote.symbol}`],
        ['Giá vốn trung bình', Invest.price(held.averageCost)],
        ['Giá trị hiện tại', UI.money(held.value)],
        [held.profit < 0 ? 'Đang lỗ' : 'Đang lãi', `${UI.money(Math.abs(held.profit))}${held.profitPercent === null ? '' : ` (${UI.percent(Math.abs(held.profitPercent), 2)})`}`]
      ]) : `<p>Bạn chưa có ${UI.esc(quote.symbol)}. Mua bằng số dư mô phỏng, khớp ngay theo ${kind === 'STOCK' ? 'giá đóng cửa gần nhất' : 'giá đang hiện'}.</p>`}
      <div class="nv-btns nvv-gap">
        ${UI.button('Mua', { kind: 'main', id: 'btn-invest-buy', attrs: off })}
        ${held ? UI.button('Bán', { id: 'btn-invest-sell', attrs: off }) : ''}
      </div>`;
    const order = (side) => (e) => Invest.ticket({ kind, side, symbol: quote.symbol, held, opener: e.currentTarget });
    box.querySelector('#btn-invest-buy').addEventListener('click', order('BUY'));
    box.querySelector('#btn-invest-sell')?.addEventListener('click', order('SELL'));
    Invest.star(kind, quote.symbol, portfolio.watch.some((w) => w.kind === kind && w.symbol === quote.symbol));
  },

  star(kind, symbol, on) {
    const slot = document.getElementById('invest-watch');
    if (!slot) return;
    slot.innerHTML = UI.button(on ? 'Đang theo dõi' : 'Theo dõi', { icon: 'star', kind: on ? '' : 'quiet', id: 'btn-invest-watch', attrs: `aria-pressed="${on}"` });
    slot.firstElementChild.addEventListener('click', async (e) => {
      const ready = UI.busy(e.currentTarget, 'Đang lưu…');
      try {
        await (on ? api.invest.unwatch(kind, symbol) : api.invest.watch(kind, symbol));
        Invest.star(kind, symbol, !on);
        slot.firstElementChild?.focus({ preventScroll: true });
      } catch (error) {
        ready();
        Toast.error(UI.errorText(error, 'Chưa lưu được. Bạn thử lại nhé.'));
      }
    });
  },

  // ---- The order box ----
  async ticket({ kind, side, symbol, held, opener }) {
    const ready = UI.busy(opener, 'Đang lấy giá…');
    const address = window.location.hash;
    let market;
    try {
      [market] = await Promise.all([Invest.market(kind), state.accounts.length ? null : state.ensureAccounts()]);
    } catch (error) {
      Toast.error(UI.errorText(error, 'Chưa lấy được giá. Bạn thử lại sau ít phút.'));
      return;
    } finally {
      ready();
    }
    if (window.location.hash !== address) return;
    const account = state.payAccount();
    if (!account || account.currency !== 'VND') {
      Toast.warning('Bạn chưa có tài khoản thanh toán tiền đồng để đặt lệnh.');
      return;
    }

    const { rules } = market;
    const buy = side === 'BUY';
    const byMoney = kind === 'CRYPTO' && buy;
    let quote = market.quotes.find((q) => q.symbol === symbol);
    const input = byMoney
      ? UI.field({ id: 'invest-amount', label: `Số tiền mua ${symbol}`, value: '1000000', money: true })
      : UI.field({
        id: 'invest-amount', label: kind === 'STOCK' ? 'Số cổ phiếu' : `Số ${symbol} muốn bán`,
        value: kind === 'STOCK' ? MoneyInput.group(buy ? rules.lot : held.quantity.split('.')[0]) : held.quantity.replace('.', ','),
        help: buy ? `Mua bán theo lô ${rules.lot} cổ phiếu.` : `Bạn đang có ${Invest.units(held.quantity)}.`,
        attrs: kind === 'STOCK' ? 'data-money="" inputmode="numeric" autocomplete="off"' : 'inputmode="decimal" autocomplete="off"'
      });
    const box = UI.dialog({
      title: `${buy ? 'Mua' : 'Bán'} ${symbol}`,
      body: `<form id="invest-form" class="nv-form" novalidate>
          ${input}
          <div id="invest-sums" aria-live="polite"></div>
          ${UI.notice(`Lệnh mô phỏng: khớp ngay ở giá trên, dùng tiền trong ứng dụng. Không có lệnh nào gửi tới ${kind === 'STOCK' ? 'sở giao dịch' : 'sàn tiền mã hóa'}.`)}
          <div id="invest-problem"></div>
        </form>`,
      actions: `${UI.button('Hủy', { attrs: 'data-do="close"' })}${UI.button(buy ? 'Đặt lệnh mua' : 'Đặt lệnh bán', { kind: 'main', id: 'btn-invest-order', type: 'submit', attrs: 'form="invest-form"' })}`
    });
    const field = box.querySelector('#invest-amount');
    const button = box.querySelector('#btn-invest-order');
    const problem = box.querySelector('#invest-problem');

    const read = () => {
      const quantity = byMoney ? Invest.unitsFor(MoneyInput.read(field), quote.price) : kind === 'STOCK' ? String(MoneyInput.read(field)) : Invest.parseUnits(field.value);
      return { quantity, ...Invest.sums(rules, side, quantity || 0, quote.price) };
    };
    const refuse = ({ quantity, amount, total }) => {
      if (!quantity) return 'Nhập số lượng, ví dụ 0,5.';
      if (!Number(quantity)) return byMoney ? 'Nhập số tiền lớn hơn 0.' : 'Nhập số lượng lớn hơn 0.';
      if ((quantity.split('.')[1] || '').length > 8) return 'Số lượng có tối đa 8 chữ số sau dấu phẩy.';
      if (rules.lot && Number(quantity) % rules.lot) return `Nhập số chia hết cho ${rules.lot}, ví dụ ${rules.lot}, ${rules.lot * 2}, ${rules.lot * 3}.`;
      if (!buy && Number(quantity) > Number(held.quantity)) return `Bạn chỉ có ${Invest.units(held.quantity)} ${symbol}.`;
      if (amount > rules.maxOrder) return `Mỗi lệnh tối đa ${UI.money(rules.maxOrder)}.`;
      if (buy && total > account.balance) return `Số dư không đủ. Cần ${UI.money(total)}, gồm cả phí.`;
      return '';
    };
    const show = () => {
      const order = read();
      box.querySelector('#invest-sums').innerHTML = UI.facts([
        [kind === 'STOCK' ? Invest.priced(kind, quote) : `Giá lúc ${Invest.time(quote.pricedAt)}`, Invest.price(quote.price)],
        byMoney && ['Bạn nhận', `${Invest.units(order.quantity || 0)} ${symbol}`],
        !byMoney && ['Giá trị', UI.money(order.amount)],
        [`Phí ${UI.percent(rules.fee * 100, 2)}`, UI.money(order.fee)],
        !buy && rules.tax > 0 && [`Thuế bán ${UI.percent(rules.tax * 100, 2)}`, UI.money(order.tax)],
        [buy ? 'Tổng tiền trả' : 'Tiền nhận về', { html: `<b>${UI.esc(UI.money(order.total))}</b>` }],
        [buy ? 'Trừ từ' : 'Cộng vào', `${account.name}, ${buy ? 'còn' : 'đang có'} ${UI.money(account.balance)}`]
      ]);
      UI.fieldError('invest-amount');
    };
    const stop = (text, title) => { problem.innerHTML = UI.notice(text, { tone: 'bad', title }); };

    field.addEventListener('input', show);
    show();
    if (quote.problem) {
      stop(quote.problem, 'Tạm thời chưa mua bán được');
      button.disabled = true;
    }
    box.querySelector('#invest-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      problem.replaceChildren();
      const order = read();
      const wrong = refuse(order);
      UI.fieldError('invest-amount', wrong);
      if (wrong) {
        field.focus({ preventScroll: true });
        return;
      }
      const done = UI.busy(button, 'Đang đặt lệnh…');
      try {
        const result = await api.invest.order({ kind, symbol, side, quantity: order.quantity, price: String(quote.price), accountId: account.id });
        if (!result) throw new Error('Máy chủ không xác nhận lệnh. Bạn xem lại lịch sử lệnh trước khi đặt lại.');
        if (button.isConnected) Modal.close();
        Toast.success(`Đã ${buy ? 'mua' : 'bán'} ${Invest.units(result.quantity)} ${symbol}, giá ${Invest.price(result.price)} (mô phỏng)`);
        await state.refreshMoney();
        if (window.location.hash === address) Invest.detail(document.getElementById('main-content'), kind, symbol);
      } catch (error) {
        done();
        if (!button.isConnected) {
          Toast.error(UI.errorText(error, 'Chưa đặt được lệnh.'));
          return;
        }
        stop(UI.errorText(error, 'Chưa đặt được lệnh. Bạn thử lại nhé.'), error.isNetworkError ? 'Chưa rõ lệnh đã đặt hay chưa' : 'Chưa đặt được lệnh');
        if (error.status === 409) { // another price now: show it, and let the person decide again
          try {
            quote = (await Invest.market(kind, { maxAge: 0 })).quotes.find((q) => q.symbol === symbol) || quote;
            if (button.isConnected) show();
          } catch { /* the message above stays */ }
        }
      }
    });
  }
};

window.Invest = Invest;
