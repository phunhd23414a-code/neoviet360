// neoviet360/components/HomeShell.js
// The new light shell: top bar, phone bar at the bottom, "Xem thêm" and transaction dialogs.
// A page uses it when its route is in PAGES; every other route keeps Header.js / BottomNav.js as they were.
// Styles: styles/shell.css, scoped to html[data-shell] and .nv.
const HomeShell = {
  PAGES: ['dashboard'],

  NAV: [
    ['dashboard', 'Trang chủ'],
    ['collect', 'Thu tiền'],
    ['activity', 'Lịch sử'],
    ['payments', 'Thanh toán'],
    ['marketplace', 'Hệ sinh thái'],
    ['insights', 'Phân tích']
  ],

  // Everything behind "Xem thêm" / "Thêm": [route, icon, label]. A leading "!" marks an action, not a route.
  MORE: [
    ['Tiền của tôi', [
      ['accounts', 'wallet', 'Tài khoản'],
      ['cards', 'credit-card', 'Thẻ'],
      ['savings', 'piggy-bank', 'Tiết kiệm'],
      ['invest', 'trending-up', 'Đầu tư'],
      ['loan', 'hand-coins', 'Khoản vay']
    ]],
    ['Thanh toán', [
      ['bill-pay', 'receipt-text', 'Hóa đơn'],
      ['split-bill', 'split', 'Chia tiền'],
      ['payments', 'landmark', 'Tất cả thanh toán']
    ]],
    ['Theo dõi', [
      ['spending', 'target', 'Ngân sách'],
      ['insights', 'chart-pie', 'Phân tích'],
      ['!coach', 'lightbulb', 'AI Coach']
    ]],
    ['Khác', [
      ['marketplace', 'store', 'Hệ sinh thái'],
      ['profile', 'user', 'Cá nhân']
    ]]
  ],

  // Found by search only; the pages above lead to them.
  EXTRA: [
    ['dashboard', 'house', 'Trang chủ'],
    ['transfer', 'transfer', 'Chuyển tiền'],
    ['qr-pay', 'scan', 'Quét QR'],
    ['collect', 'collect', 'Thu tiền VietQR'],
    ['activity', 'clock', 'Lịch sử giao dịch'],
    ['chatbot', 'spark', 'Hỏi NeoViet AI'],
    ['scheduled', 'clock', 'Thanh toán định kỳ'],
    ['topup', 'zap', 'Nạp tiền điện thoại'],
    ['fx-exchange', 'arrow-left-right', 'Đổi ngoại tệ'],
    ['settings', 'settings', 'Cài đặt tài khoản'],
    ['security', 'lock', 'Bảo mật']
  ],

  CATEGORIES: {
    salary: ['Tiền lương', 'briefcase'],
    income: ['Thu nhập', 'briefcase'],
    food: ['Ăn uống', 'coffee'],
    transfer: ['Chuyển khoản', 'arrow-left-right'],
    bill: ['Hóa đơn', 'receipt-text'],
    shopping: ['Mua sắm', 'shopping-bag'],
    health: ['Sức khỏe', 'heart-pulse'],
    entertainment: ['Giải trí', 'clapperboard'],
    travel: ['Di chuyển', 'car'],
    education: ['Giáo dục', 'graduation-cap'],
    investment: ['Đầu tư', 'trending-up'],
    crypto: ['Đầu tư', 'trending-up'],
    savings: ['Tiết kiệm', 'piggy-bank'],
    loan: ['Khoản vay', 'hand-coins']
  },

  STATUS: { success: 'Thành công', pending: 'Đang xử lý' },

  _listening: false,
  _seenId: null,

  has(page) {
    return this.PAGES.includes(page);
  },

  /** Called by the router on every route: switches the page background, bars and fonts on or off. */
  apply(page) {
    this.closePanels();
    document.querySelectorAll('dialog.nv').forEach((d) => d.remove());
    const root = document.documentElement;
    if (this.has(page)) {
      if (!root.dataset.shell) window.scrollTo(0, 0);
      root.dataset.shell = page;
    } else {
      delete root.dataset.shell;
    }
  },

  // ---- Text helpers ----
  esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  },

  money(amount, currency = 'VND') {
    const value = Number(amount) || 0;
    let text;
    try {
      text = formatUtils.currency(Math.abs(value), currency || 'VND');
    } catch {
      text = `${Math.abs(value).toLocaleString('vi-VN')} ${currency}`; // not a currency code Intl knows
    }
    return value < 0 ? `−${text}` : text;
  },

  signed(tx) {
    return `${tx.type === 'credit' ? '+' : '−'}${this.money(Math.abs(tx.amount), tx.currency)}`;
  },

  time(tx) {
    return tx.timestamp || tx.date || '';
  },

  when(tx) {
    const date = new Date(this.time(tx));
    return Number.isNaN(date.getTime()) ? 'Không rõ thời gian' : date.toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
  },

  category(tx) {
    return this.CATEGORIES[tx.category] || ['Khác', tx.type === 'credit' ? 'landmark' : 'credit-card'];
  },

  txIcon(tx) {
    return /tiết kiệm/i.test(tx.merchant || '') ? 'piggy-bank' : this.category(tx)[1];
  },

  /** Newest first; the demo file and the API do not promise an order. */
  newest(count) {
    return [...(state.transactions || [])]
      .sort((a, b) => (Date.parse(this.time(b)) || 0) - (Date.parse(this.time(a)) || 0))
      .slice(0, count);
  },

  link(page, inner, className = '', attrs = '') {
    return `<a href="#/${page}" data-go="${page}" class="${className}" ${attrs}>${inner}</a>`;
  },

  // ---- Top bar ----
  renderHeader(container, page) {
    const user = window.auth?.getUser() || {};
    const name = String(user.fullName || user.name || 'Khách').trim();
    const initial = (name.split(/\s+/).pop() || 'K').charAt(0).toUpperCase();
    const icon = (n) => NvIcons.svg(n);

    container.innerHTML = `
      <div class="nv nv-bar">
        <a href="#/dashboard" data-go="dashboard" class="nv-logo" aria-label="NeoViet 360, trang chủ">
          <img src="./public/logo-mark.svg" alt="" width="192" height="172"><span>NeoViet 360</span>
        </a>
        <nav class="nv-nav" aria-label="Điều hướng chính">
          ${this.NAV.map(([id, label]) => this.link(id, label, '', `aria-label="Điều hướng đến ${label}"${id === page ? ' aria-current="page"' : ''}`)).join('')}
        </nav>
        <div class="nv-tools">
          <button type="button" class="nv-tool nv-tool-search" data-panel="nv-search" aria-expanded="false" aria-controls="nv-search" aria-label="Mở tìm kiếm">${icon('search')}</button>
          <button type="button" class="nv-tool" data-panel="nv-news" aria-expanded="false" aria-controls="nv-news" aria-label="Mở thông báo">${icon('bell')}<span class="nv-dot" hidden></span></button>
          <button type="button" class="nv-tool nv-me" data-panel="nv-user" aria-expanded="false" aria-controls="nv-user" aria-label="Mở menu tài khoản của ${this.esc(name)}">
            <span class="nv-avatar" aria-hidden="true">${this.esc(initial)}</span>${icon('chevron-down')}
          </button>
        </div>

        <div id="nv-search" class="nv-panel" role="search" hidden>
          <label class="nv-field">${icon('search')}<span class="nv-sr">Tìm giao dịch hoặc tính năng</span>
            <input type="search" id="nv-search-input" placeholder="Tìm giao dịch, tính năng" autocomplete="off">
          </label>
          <div class="nv-found" aria-live="polite"></div>
        </div>
        <div id="nv-news" class="nv-panel" hidden></div>
        <div id="nv-user" class="nv-panel nv-panel-user" hidden>
          <p class="nv-user"><b>${this.esc(name)}</b>${user.tier ? `<span>${this.esc(user.tier)}</span>` : ''}</p>
          ${this.link('profile', `${icon('user')}Hồ sơ cá nhân`, 'nv-item')}
          ${this.link('settings', `${icon('settings')}Cài đặt tài khoản`, 'nv-item')}
          ${this.link('security', `${icon('lock')}Bảo mật`, 'nv-item')}
          <button type="button" class="nv-item nv-item-out" data-do="logout">${icon('log-out')}Đăng xuất</button>
        </div>
      </div>`;
    this.updateDot();
    this.listen();
  },

  renderBottomNav(container, page) {
    const item = ([id, icon, label]) => this.link(id, `${NvIcons.svg(id === page && icon === 'house' ? 'house-solid' : icon)}<span>${label}</span>`, '', id === page ? 'aria-current="page"' : '');
    container.innerHTML = `
      <nav class="nv nv-bottom" aria-label="Thanh điều hướng">
        ${[['dashboard', 'house', 'Trang chủ'], ['collect', 'collect', 'Thu tiền'], ['activity', 'clock', 'Lịch sử']].map(item).join('')}
        <button type="button" data-do="more" aria-haspopup="dialog">${NvIcons.svg('more')}<span>Thêm</span></button>
      </nav>`;
  },

  // ---- Panels under the top bar ----
  closePanels(returnFocus = false) {
    document.querySelectorAll('.nv-panel:not([hidden])').forEach((panel) => {
      panel.hidden = true;
      const opener = document.querySelector(`[data-panel="${panel.id}"]`);
      opener?.setAttribute('aria-expanded', 'false');
      if (returnFocus && opener?.offsetParent) opener.focus();
    });
  },

  togglePanel(id) {
    const panel = document.getElementById(id);
    if (!panel) return;
    const open = panel.hidden;
    this.closePanels();
    if (!open) return;
    if (id === 'nv-news') this.fillNews(panel);
    if (id === 'nv-search') this.fillSearch('');
    panel.hidden = false;
    document.querySelector(`[data-panel="${id}"]`)?.setAttribute('aria-expanded', 'true');
    if (id === 'nv-search') {
      const input = document.getElementById('nv-search-input');
      input.value = '';
      input.focus();
    }
  },

  updateDot() {
    const dot = document.querySelector('.nv-dot');
    const latest = this.newest(1)[0];
    if (dot) dot.hidden = !latest || latest.id === this._seenId;
  },

  txLine(tx) {
    return `<button type="button" class="nv-item nv-item-tx" data-tx="${state.transactions.indexOf(tx)}">
      <span><b>${this.esc(tx.merchant || 'Giao dịch')}</b><small>${this.esc(this.when(tx))}</small></span>
      <span class="nv-num${tx.type === 'credit' ? ' nv-in-money' : ''}">${this.signed(tx)}</span>
    </button>`;
  },

  fillNews(panel) {
    const list = this.newest(5);
    panel.innerHTML = `<h2>Thông báo</h2>${list.length
      ? list.map((tx) => this.txLine(tx)).join('') + this.link('activity', `Xem tất cả${NvIcons.svg('chevron-right')}`, 'nv-more-link')
      : '<p class="nv-empty">Chưa có thông báo nào.</p>'}`;
    this._seenId = list[0]?.id ?? null;
    this.updateDot();
  },

  fillSearch(query) {
    const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
    const q = plain(query);
    const pages = [...this.EXTRA, ...this.MORE.flatMap(([, items]) => items)];
    const found = q ? pages.filter(([, , label]) => plain(label).includes(q)) : pages.filter(([id]) => ['transfer', 'qr-pay', 'collect', 'spending'].includes(id));
    const txs = q ? this.newest(Infinity).filter((tx) => plain(`${tx.merchant} ${tx.note} ${this.category(tx)[0]}`).includes(q)).slice(0, 5) : [];
    const box = document.querySelector('#nv-search .nv-found');
    if (!box) return;
    box.innerHTML = [
      found.length ? `<h2>Tính năng</h2>${found.slice(0, 6).map((p) => this.entry(p, 'nv-item')).join('')}` : '',
      txs.length ? `<h2>Giao dịch</h2>${txs.map((tx) => this.txLine(tx)).join('')}` : '',
      !found.length && !txs.length ? `<p class="nv-empty">Không tìm thấy “${this.esc(query)}”.</p>` : ''
    ].join('');
  },

  entry([id, icon, label], className) {
    const inner = `${NvIcons.svg(icon)}${label}`;
    return id.startsWith('!')
      ? `<button type="button" class="${className}" data-do="${id.slice(1)}">${inner}</button>`
      : this.link(id, inner, className);
  },

  // ---- Dialogs ----
  dialog(className, title, body) {
    document.querySelectorAll('dialog.nv').forEach((d) => d.remove());
    const box = document.createElement('dialog');
    box.className = `nv nv-dialog ${className}`;
    box.setAttribute('aria-labelledby', 'nv-dialog-title');
    box.innerHTML = `
      <div class="nv-dialog-head"><h2 id="nv-dialog-title">${title}</h2>
        <button type="button" class="nv-tool" data-do="close" aria-label="Đóng">${NvIcons.svg('x')}</button></div>
      <div class="nv-dialog-body">${body}</div>`;
    box.addEventListener('close', () => box.remove());
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); }); // the backdrop
    document.body.appendChild(box);
    if (box.showModal) box.showModal();
    else box.setAttribute('open', '');
    return box;
  },

  closeDialog() {
    const box = document.querySelector('dialog.nv');
    if (box?.close) box.close();
    else box?.remove();
  },

  openMore(opener) {
    const accounts = window.DashboardPage?.accountRows?.() || '';
    const box = this.dialog('nv-more', 'Thêm', `
      ${accounts ? `<section class="nv-more-accounts"><h3>Tài khoản của tôi</h3>${accounts}</section>` : ''}
      <button type="button" class="nv-item nv-more-search" data-do="search">${NvIcons.svg('search')}Tìm kiếm</button>
      ${this.MORE.map(([title, items]) => `<section><h3>${title}</h3><div class="nv-more-grid">${items.map((p) => this.entry(p, 'nv-item')).join('')}</div></section>`).join('')}`);
    // From 600px up it opens next to its button (shell.css reads these).
    const at = opener.getBoundingClientRect();
    box.style.setProperty('--x', `${Math.round(at.left)}px`);
    box.style.setProperty('--y', `${Math.round(at.bottom + 8)}px`);
  },

  openTx(tx) {
    if (!tx) return;
    const row = (label, value) => `<div><dt>${label}</dt><dd>${this.esc(value)}</dd></div>`;
    const account = (state.accounts || []).find((a) => a.id === tx.accountId);
    this.dialog('nv-tx-dialog', 'Chi tiết giao dịch', `
      <p class="nv-tx-amount nv-num${tx.type === 'credit' ? ' nv-in-money' : ''}">${this.signed(tx)}</p>
      <p class="nv-tx-name">${this.esc(tx.merchant || 'Giao dịch')}</p>
      <dl>
        ${row('Trạng thái', this.STATUS[tx.status] || 'Thất bại')}
        ${row('Thời gian', this.when(tx))}
        ${row('Danh mục', this.category(tx)[0])}
        ${account ? row('Tài khoản', account.name) : ''}
        ${tx.note && tx.note !== tx.merchant ? row('Nội dung', tx.note) : ''}
        ${tx.id ? row('Mã giao dịch', tx.id) : ''}
      </dl>`);
  },

  ACTIONS: {
    more: (el) => HomeShell.openMore(el),
    close: () => HomeShell.closeDialog(),
    logout: () => window.auth.logout(),
    search: () => { HomeShell.closeDialog(); HomeShell.togglePanel('nv-search'); },
    coach: () => {
      HomeShell.closeDialog();
      HomeShell.closePanels();
      // The coach is drawn once while the app starts, before any data is there: draw it again with today's data.
      const host = document.getElementById('ai-coach-modal')?.parentElement;
      if (host) AICoachModal.render(host);
      requestAnimationFrame(() => AICoachModal.open());
    }
  },

  /** One listener for the whole shell, registered once. */
  listen() {
    if (this._listening) return;
    this._listening = true;
    document.addEventListener('click', (e) => {
      const el = e.target.closest?.('.nv [data-go], .nv [data-do], .nv [data-tx], .nv [data-panel]');
      if (!el) {
        if (!e.target.closest?.('.nv-panel')) this.closePanels();
        return;
      }
      const { go, do: action, tx, panel } = el.dataset;
      if (go) {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; // new tab: let the browser do it
        e.preventDefault();
        this.closePanels();
        this.closeDialog();
        if (state.currentPage === go) window.scrollTo(0, 0);
        else router.navigate(go);
      } else if (panel) {
        this.togglePanel(panel);
      } else if (tx) {
        this.closePanels();
        this.openTx(state.transactions[Number(tx)]);
      } else {
        this.ACTIONS[action]?.(el);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closePanels(true);
    });
    document.addEventListener('focusin', (e) => {
      if (!e.target.closest?.('.nv-panel, [data-panel]')) this.closePanels();
    });
    document.addEventListener('input', (e) => {
      if (e.target.id === 'nv-search-input') this.fillSearch(e.target.value);
    });
  }
};

window.HomeShell = HomeShell;
