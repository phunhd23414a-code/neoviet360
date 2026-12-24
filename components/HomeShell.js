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
    ['rewards', 'gift', 'Điểm thưởng'],
    ['scheduled', 'clock', 'Thanh toán định kỳ'],
    ['ewallet', 'wallet', 'Ví NeoViet'],
    ['topup', 'zap', 'Nạp tiền điện thoại'],
    ['fx-exchange', 'arrow-left-right', 'Đổi ngoại tệ'],
    ['crypto', 'coins', 'Tiền mã hóa'],
    ['carbon', 'leaf', 'Dấu chân carbon'],
    ['settings', 'settings', 'Cài đặt tài khoản'],
    ['settings?muc=thong-bao', 'bell', 'Cài đặt thông báo'],
    ['settings?muc=han-muc', 'gauge', 'Hạn mức chuyển tiền'],
    ['security', 'lock', 'Bảo mật'],
    ['ekyc', 'scan-face', 'Xác thực khuôn mặt']
  ],

  // Other words people type for a page.
  WORDS: {
    accounts: 'số dư tiền accounts balance', cards: 'thẻ tín dụng ghi nợ visa mastercard khóa thẻ cards', savings: 'mục tiêu gửi tiết kiệm sổ savings goals',
    invest: 'invest cổ phiếu chứng khoán danh mục hose hnx stocks', loan: 'vay tiền trả góp loan', 'bill-pay': 'điện nước internet bills', 'split-bill': 'chia hóa đơn nhóm bạn',
    payments: 'dịch vụ', spending: 'hạn mức chi budget giới hạn', insights: 'báo cáo thống kê chi tiêu biểu đồ reports', '!coach': 'gợi ý tư vấn', marketplace: 'sản phẩm bảo hiểm dịch vụ',
    chatbot: 'trợ lý chat hỗ trợ trợ giúp help', profile: 'hồ sơ tài khoản của tôi', dashboard: 'home tổng quan', transfer: 'transfer gửi tiền chuyển khoản', 'qr-pay': 'mã qr thanh toán',
    collect: 'nhận tiền cửa hàng mã qr yêu cầu thu', activity: 'giao dịch sao kê lịch sử', rewards: 'neopoints điểm đổi quà tích điểm rewards', scheduled: 'tự động hẹn giờ lịch',
    ewallet: 'ewallet wallet ví điện tử momo zalopay', topup: 'topup nạp thẻ data 4g', 'fx-exchange': 'fx forex usd eur tỷ giá đô la', crypto: 'crypto giá tiền điện tử bitcoin btc eth coins', carbon: 'carbon môi trường co2 khí thải',
    settings: 'email số điện thoại ngôn ngữ liên hệ settings', 'settings?muc=thong-bao': 'notifications chuông tắt thông báo', 'settings?muc=han-muc': 'giới hạn chuyển khoản',
    security: 'security password mật khẩu mã pin thiết bị otp', ekyc: 'ekyc kyc sinh trắc học căn cước cccd'
  },

  // Where a notification leads. SYSTEM ones only say something.
  NEWS_GO: { TRANSACTION: ['activity', 'arrow-left-right'], BUDGET: ['spending', 'target'], BILL: ['bill-pay', 'receipt-text'], REWARD: ['rewards', 'gift'], SECURITY: ['security', 'shield'] },

  _listening: false,
  _newsOf: null, // token of the session whose notifications are loaded

  /** Called by the router on every route. */
  apply(page) {
    this.closePanels();
    // Back or a link with a dialog open: the dialog belongs to the page that is left.
    if (document.documentElement.dataset.page !== page) window.Modal?.close();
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
    this.loadNews();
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
    if (id === 'nv-news') {
      this.fillNews(panel);
      const before = (state.notifications || []).length;
      this.loadNews(true).then(() => {
        if (!panel.hidden && panel.isConnected && (state.notifications || []).length !== before) this.fillNews(panel);
      });
    }
    if (id === 'nv-search') this.fillSearch('');
    panel.hidden = false;
    document.querySelector(`[data-panel="${id}"]`)?.setAttribute('aria-expanded', 'true');
    if (id === 'nv-search') {
      const input = document.getElementById('nv-search-input');
      input.value = '';
      input.focus();
    }
  },

  // ---- Notifications: what the server has for this person, together with the newest transactions ----
  /** Once per session, and again when the bell is opened. Without an answer the bell still shows the transactions. */
  async loadNews(again = false) {
    const token = window.api?.token;
    if (!Prefs.hasServer() || (this._newsOf === token && !again)) return;
    this._newsOf = token;
    try {
      const rows = await api.notifications.list();
      if (!Array.isArray(rows) || window.api.token !== token) return;
      state.notifications = rows;
      this.updateDot();
    } catch (error) {
      if (this._newsOf === token) this._newsOf = null; // try again on the next page
      console.warn('Notifications unavailable:', error?.message);
    }
  },

  /** Types switched off in Cài đặt are left out everywhere, also from the dot. */
  news() {
    const off = Prefs.get('newsOff', []);
    const read = new Set(Prefs.get('newsRead', []));
    const notes = (state.notifications || []).filter((n) => !off.includes(n.type)).slice(0, 10)
      .map((note) => ({ note, key: note.id, at: Date.parse(note.createdAt) || 0, unread: !note.isRead && !read.has(note.id) }));
    const txs = off.includes('TRANSACTION') ? [] : UI.newest(5)
      .map((tx) => ({ tx, key: `tx:${tx.id}`, at: Date.parse(UI.time(tx)) || 0, unread: !read.has(`tx:${tx.id}`) }));
    return [...notes, ...txs].sort((a, b) => b.at - a.at);
  },

  updateDot() {
    const dot = document.querySelector('.nv-dot');
    if (!dot) return;
    const unread = this.news().some((item) => item.unread);
    dot.hidden = !unread;
    dot.closest('button').setAttribute('aria-label', `Mở thông báo${unread ? ', có thông báo mới' : ''}`);
  },

  /** Kept on this device for every session, and on the server when there is one. */
  markNewsRead() {
    const keys = [...(state.notifications || []).map((n) => n.id), ...UI.newest(20).map((tx) => `tx:${tx.id}`)];
    Prefs.set('newsRead', [...new Set([...keys, ...Prefs.get('newsRead', [])])].slice(0, 300));
    if (Prefs.hasServer() && (state.notifications || []).some((n) => !n.isRead)) {
      state.notifications = state.notifications.map((n) => ({ ...n, isRead: true }));
      api.notifications.markAllAsRead().catch((error) => console.warn('Not marked as read on the server:', error?.message));
    }
    this.updateDot();
  },

  noteLine({ note, unread }) {
    const [go, icon] = this.NEWS_GO[note.type] || ['', 'info'];
    const inner = `${UI.icon(icon)}<span class="nv-news-text">${unread ? '<i class="nv-unread"></i><span class="nv-sr">Chưa đọc. </span>' : ''}<b>${UI.esc(note.title)}</b><span>${UI.esc(note.message)}</span><small>${UI.esc(UI.when({ timestamp: note.createdAt }))}</small></span>`;
    return go ? UI.link(go, inner, 'nv-item nv-item-note') : `<div class="nv-item nv-item-note">${inner}</div>`;
  },

  txLine(tx, unread = false) {
    return `<button type="button" class="nv-item nv-item-tx" data-tx="${state.transactions.indexOf(tx)}">
      <span>${unread ? '<i class="nv-unread"></i><span class="nv-sr">Chưa đọc. </span>' : ''}<b>${UI.esc(tx.merchant || 'Giao dịch')}</b><small>${UI.esc(UI.when(tx))}</small></span>
      <span class="nv-num${tx.type === 'credit' ? ' nv-in-money' : ''}">${UI.signed(tx)}</span>
    </button>`;
  },

  fillNews(panel) {
    const list = this.news();
    panel.innerHTML = `<h2>Thông báo</h2>${list.length
      ? list.map((item) => (item.note ? this.noteLine(item) : this.txLine(item.tx, item.unread))).join('')
      : `<p class="nv-empty">${Prefs.get('newsOff', []).length ? 'Không có thông báo nào trong các loại bạn đang bật.' : 'Chưa có thông báo nào.'}</p>`}
      <div class="nv-panel-links">${UI.link('activity', `Xem mọi giao dịch${UI.icon('chevron-right')}`, 'nv-more-link')}${UI.link('settings?muc=thong-bao', `Cài đặt thông báo${UI.icon('chevron-right')}`, 'nv-more-link')}</div>`;
    this.markNewsRead();
  },

  fillSearch(query) {
    const { plain } = ActivityPage;
    const q = plain(query);
    const pages = [...this.EXTRA, ...this.MORE.flatMap(([, items]) => items)];
    // By name first, then by the other words people use for it.
    const named = pages.filter(([, , label]) => plain(label).includes(q));
    const meant = pages.filter((p) => !named.includes(p) && q.length > 1 && q.split(/\s+/).every((word) => ` ${plain(`${p[2]} ${this.WORDS[p[0]] || ''}`)}`.includes(` ${word}`)));
    const found = q ? [...named, ...meant] : pages.filter(([id]) => ['transfer', 'qr-pay', 'collect', 'spending'].includes(id));
    const txs = q ? UI.newest(Infinity).filter((tx) => ActivityPage.finds(tx, query)).slice(0, 5) : [];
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
        const { page, query } = router.parse(go);
        if (AppUpdate.open(page, query)) return;
        if (state.currentPage === page && !query && !router._query) window.scrollTo(0, 0);
        else router.navigate(page, { query, again: true });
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
      // Enter in the search box opens the first result.
      if (e.key === 'Enter' && e.target.id === 'nv-search-input' && !e.isComposing && e.target.value.trim()) {
        e.preventDefault();
        document.querySelector('#nv-search .nv-found .nv-item')?.click();
      }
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
