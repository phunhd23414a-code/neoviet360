// neoviet360/components/HomeShell.js
// The frame around every page after sign-in: top bar, phone bar at the bottom, "Thêm" sheet, and one click listener for
// data-go (open a route), data-do (an ACTION below), data-tx (transaction details) and data-panel, anywhere inside ".nv".
// Styles: styles/shell.css.
const HomeShell = {
  // Pages without their own entry in the main menu light up the entry they belong to.
  PARENT: {
    transfer: 'payments', 'qr-pay': 'payments', 'bill-pay': 'payments', scheduled: 'payments', 'split-bill': 'payments', topup: 'payments',
    ewallet: 'payments', 'fx-exchange': 'marketplace', crypto: 'marketplace', invest: 'marketplace', spending: 'insights', carbon: 'insights'
  },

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
      ['chatbot', 'spark', 'Hỏi NeoViet AI'],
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
    ['scheduled', 'clock', 'Thanh toán định kỳ'],
    ['topup', 'zap', 'Nạp tiền điện thoại'],
    ['fx-exchange', 'arrow-left-right', 'Đổi ngoại tệ'],
    ['settings', 'settings', 'Cài đặt tài khoản'],
    ['security', 'lock', 'Bảo mật']
  ],

  _listening: false,
  _seenId: null,

  /** Called by the router on every route. */
  apply(page) {
    this.closePanels();
    this.closeDialog();
    document.documentElement.dataset.page = page;
    window.scrollTo(0, 0);
  },

  current(page) {
    return this.PARENT[page] || page;
  },

  // ---- Top bar ----
  renderHeader(container, page) {
    const user = window.auth?.getUser() || {};
    const name = String(user.fullName || user.name || 'Khách').trim();
    const icon = (n) => UI.icon(n);
    const current = this.current(page);

    container.innerHTML = `
      <div class="nv nv-bar">
        <a href="#/dashboard" data-go="dashboard" class="nv-logo" aria-label="NeoViet 360, trang chủ">
          <img src="./public/logo-mark.svg" alt="" width="192" height="172"><span>NeoViet 360</span>
        </a>
        <nav class="nv-nav" aria-label="Điều hướng chính">
          ${Header.NAV.map(([id, label]) => UI.link(id, label, '', `aria-label="Điều hướng đến ${label}"${id === current ? ` aria-current="${id === page ? 'page' : 'true'}"` : ''}`)).join('')}
        </nav>
        <div class="nv-tools">
          ${page === 'dashboard' || page === 'chatbot' ? '' : UI.link('chatbot', icon('spark'), 'nv-tool nv-tool-ai', 'aria-label="Hỏi NeoViet AI" title="Hỏi NeoViet AI"')}
          <button type="button" class="nv-tool nv-tool-search" data-panel="nv-search" aria-expanded="false" aria-controls="nv-search" aria-label="Mở tìm kiếm">${icon('search')}</button>
          <button type="button" class="nv-tool" data-panel="nv-news" aria-expanded="false" aria-controls="nv-news" aria-label="Mở thông báo">${icon('bell')}<span class="nv-dot" hidden></span></button>
          <button type="button" class="nv-tool nv-me" data-panel="nv-user" aria-expanded="false" aria-controls="nv-user" aria-label="Mở menu tài khoản của ${UI.esc(name)}">
            ${UI.avatar(name)}${icon('chevron-down')}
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
          <p class="nv-user"><b>${UI.esc(name)}</b>${user.tier ? `<span>${UI.esc(user.tier)}</span>` : ''}</p>
          ${UI.link('profile', `${icon('user')}Hồ sơ cá nhân`, 'nv-item')}
          ${UI.link('settings', `${icon('settings')}Cài đặt tài khoản`, 'nv-item')}
          ${UI.link('security', `${icon('lock')}Bảo mật`, 'nv-item')}
          <button type="button" class="nv-item nv-item-out" data-do="logout">${icon('log-out')}Đăng xuất</button>
        </div>
      </div>`;
    this.updateDot();
  },

  renderBottomNav(container, page) {
    const item = ([id, icon, label]) => UI.link(id, `${UI.icon(id === page && icon === 'house' ? 'house-solid' : icon)}<span>${label}</span>`, '', id === page ? 'aria-current="page"' : '');
    container.innerHTML = `
      <nav class="nv nv-bottom" aria-label="Thanh điều hướng">
        ${[['dashboard', 'house', 'Trang chủ'], ['collect', 'collect', 'Thu tiền'], ['activity', 'clock', 'Lịch sử']].map(item).join('')}
        <button type="button" data-do="more" aria-haspopup="dialog">${UI.icon('more')}<span>Thêm</span></button>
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
    const latest = UI.newest(1)[0];
    if (dot) dot.hidden = !latest || latest.id === this._seenId;
  },

  txLine(tx) {
    return `<button type="button" class="nv-item nv-item-tx" data-tx="${state.transactions.indexOf(tx)}">
      <span><b>${UI.esc(tx.merchant || 'Giao dịch')}</b><small>${UI.esc(UI.when(tx))}</small></span>
      <span class="nv-num${tx.type === 'credit' ? ' nv-in-money' : ''}">${UI.signed(tx)}</span>
    </button>`;
  },

  fillNews(panel) {
    const list = UI.newest(5);
    panel.innerHTML = `<h2>Thông báo</h2>${list.length
      ? list.map((tx) => this.txLine(tx)).join('') + UI.link('activity', `Xem tất cả${UI.icon('chevron-right')}`, 'nv-more-link')
      : '<p class="nv-empty">Chưa có thông báo nào.</p>'}`;
    this._seenId = list[0]?.id ?? null;
    this.updateDot();
  },

  fillSearch(query) {
    const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
    const q = plain(query);
    const pages = [...this.EXTRA, ...this.MORE.flatMap(([, items]) => items)];
    const found = q ? pages.filter(([, , label]) => plain(label).includes(q)) : pages.filter(([id]) => ['transfer', 'qr-pay', 'collect', 'spending'].includes(id));
    const txs = q ? UI.newest(Infinity).filter((tx) => plain(`${tx.merchant} ${tx.note} ${UI.category(tx)[0]}`).includes(q)).slice(0, 5) : [];
    const box = document.querySelector('#nv-search .nv-found');
    if (!box) return;
    box.innerHTML = [
      found.length ? `<h2>Tính năng</h2>${found.slice(0, 6).map((p) => this.entry(p, 'nv-item')).join('')}` : '',
      txs.length ? `<h2>Giao dịch</h2>${txs.map((tx) => this.txLine(tx)).join('')}` : '',
      !found.length && !txs.length ? `<p class="nv-empty">Không tìm thấy “${UI.esc(query)}”.</p>` : ''
    ].join('');
  },

  entry([id, icon, label], className) {
    const inner = `${UI.icon(icon)}${label}`;
    return id.startsWith('!')
      ? `<button type="button" class="${className}" data-do="${id.slice(1)}">${inner}</button>`
      : UI.link(id, inner, className);
  },

  // ---- "Thêm" ----
  /** Only closes a dialog the shell itself opened: a page may show its own result while it changes route. */
  closeDialog() {
    if (document.querySelector('#neo-modal-container.nv-more')) Modal.close();
  },

  openMore(opener) {
    const accounts = window.DashboardPage?.accountRows?.() || '';
    const quick = state.currentPage === 'dashboard' ? '' : `<section><h3>Dùng nhiều</h3><div class="nv-more-grid">
      ${[['transfer', 'transfer', 'Chuyển tiền'], ['qr-pay', 'scan', 'Quét QR']].map((p) => this.entry(p, 'nv-item')).join('')}</div></section>`;
    const box = UI.dialog({ title: 'Thêm', className: 'nv-more', body: `
      ${accounts ? `<section class="nv-more-accounts"><h3>Tài khoản của tôi</h3>${accounts}</section>` : ''}
      <button type="button" class="nv-item nv-more-search" data-do="search">${UI.icon('search')}Tìm kiếm</button>
      ${quick}
      ${this.MORE.map(([title, items]) => `<section><h3>${title}</h3><div class="nv-more-grid">${items.map((p) => this.entry(p, 'nv-item')).join('')}</div></section>`).join('')}` });
    // From 600px up it opens next to its button (shell.css reads these).
    const at = opener.getBoundingClientRect();
    box.style.setProperty('--x', `${Math.round(at.left)}px`);
    box.style.setProperty('--y', `${Math.round(at.bottom + 8)}px`);
  },

  ACTIONS: {
    more: (el) => HomeShell.openMore(el),
    close: () => Modal.close(),
    logout: () => window.auth.logout(),
    search: () => { HomeShell.closeDialog(); HomeShell.togglePanel('nv-search'); },
    coach: () => {
      HomeShell.closeDialog();
      HomeShell.closePanels();
      AICoachModal.open();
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
        Modal.close();
        if (state.currentPage === go) window.scrollTo(0, 0);
        else router.navigate(go);
      } else if (panel) {
        this.togglePanel(panel);
      } else if (tx) {
        this.closePanels();
        TransactionDetailModal.open(state.transactions[Number(tx)]);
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
HomeShell.listen();
