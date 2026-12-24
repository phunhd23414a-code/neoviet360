// neoviet360/utils/router.js
const router = {
  /** Lịch sử điều hướng để hỗ trợ nút Back */
  _history: [],
  _maxHistory: 20,

  /** Phần sau dấu ? của trang đang mở: một trang có thể có nhiều địa chỉ, ví dụ #/invest và #/invest?ma=FPT. */
  _query: '',

  /** Trang tự đổi phần sau dấu ? của mình bằng history.pushState thì báo lại ở đây. */
  moved() {
    this._query = this.parse().query;
  },

  _address: () => `${state.currentPage}${router._query ? `?${router._query}` : ''}`,

  /** Địa chỉ mở lúc chưa đăng nhập; dùng một lần sau khi đăng nhập xong. */
  _wanted: '',

  /** '#/insights?staff=ml' → { page: 'insights', query: 'staff=ml' } */
  parse(hash = window.location.hash) {
    const [page, query = ''] = hash.replace(/^#\/?/, '').split('?');
    return { page, query };
  },

  /** Tham số trong địa chỉ của trang đang mở, ví dụ router.param('staff'). */
  param(name) {
    return new URLSearchParams(this.parse().query).get(name);
  },

  /** Sau khi đăng nhập: về trang chủ, hoặc tới liên kết mà người dùng đã mở trước đó. */
  enter() {
    const { page, query } = this.parse(this._wanted);
    this._wanted = '';
    this.navigate(page || 'dashboard', { query });
  },

  /** Lưu trang trước khi điều hướng,
   *  tránh lưu nếu navigate('login') liên tục */
  _pushHistory(address) {
    const prev = this._history[this._history.length - 1];
    if (prev !== address && address && address !== 'login') {
      this._history.push(address);
      if (this._history.length > this._maxHistory) {
        this._history.shift();
      }
    }
  },

  /** Các trang cộng số liệu theo tháng: cần đủ lịch sử, thiếu thì số sẽ sai. */
  HISTORY_PAGES: ['activity', 'insights', 'spending', 'carbon'],

  /** Trong lúc phần lịch sử cũ còn đang tải: hiện khung chờ, vẽ trang khi đã đủ. Trả về false nếu không phải chờ. */
  _waitForHistory(page, container) {
    if (state.historyComplete || !router.HISTORY_PAGES.includes(page)) return false;
    container.innerHTML = UI.page(UI.loading(5));
    state.loadHistory().then((loaded) => {
      if (state.currentPage !== page) return;
      if (loaded) {
        state.currentPage = '';
        router.navigate(page, { replace: true, query: router.parse().query });
        return;
      }
      container.innerHTML = UI.page(UI.problem('Chưa tải được lịch sử giao dịch.', { retryId: 'btn-history-retry' }));
      container.querySelector('#btn-history-retry').addEventListener('click', () => router._waitForHistory(page, container));
    });
    return true;
  },

  _title: document.title,

  /** Lấy trang trước đó trong lịch sử */
  getPreviousPage() {
    return this._history[this._history.length - 1] || 'dashboard';
  },

  /** Quay lại trang trước đó. Trả về true nếu có lịch sử, false nếu không */
  back() {
    // Bỏ qua chính trang đang mở: nút Back của trình duyệt có thể đã đưa về đó
    while (this._history.length > 0 && this._history[this._history.length - 1] === this._address()) this._history.pop();
    if (this._history.length > 0) {
      const { page, query } = this.parse(this._history.pop());
      if (!AppUpdate.open(page, query)) this.navigate(page, { replace: true, query });
      return true;
    }
    return false; // không có lịch sử — BackButton sẽ xử lý fallback
  },

  navigate: (page, opts = {}) => {
    // Signed out: keep the address and ask to sign in first. LoginPage calls enter(), which goes there.
    if (page !== 'login' && page !== 'register' && !auth.isLoggedIn()) {
      router._wanted = `#/${page}${opts.query ? `?${opts.query}` : ''}`;
      router.navigate('login', { replace: true });
      return;
    }
    const query = opts.query || '';
    if (state.currentPage === page && router._query === query && !opts.again && page !== 'login' && page !== 'register') return;

    if (!opts.replace) {
      // Chỉ push history nếu không phải replace
      if (state.currentPage !== 'login' && router._address() !== `${page}${query ? `?${query}` : ''}`) {
        router._pushHistory(router._address());
      }
    }
    const moved = Boolean(state.currentPage);
    state.currentPage = page;
    router._query = query;

    // Cập nhật URL hash cho mọi trang — tạo "địa chỉ" riêng cho từng trang
    // Dùng history.replaceState cho replace (không fire hashchange, không tạo entry mới)
    // Dùng window.location.hash cho normal (tạo entry browser history)
    const newHash = `#/${page}${opts.query ? `?${opts.query}` : ''}`;
    if (window.location.hash !== newHash) {
      if (opts.replace) {
        history.replaceState(null, '', newHash);
      } else {
        window.location.hash = newHash;
      }
    }

    window.HomeShell?.apply(page);

    const appContainer = document.getElementById('app');
    const authContainer = document.getElementById('auth-layout');

    if (page === 'login' || page === 'register') {
      state.currentPage = 'login';
      if (window.location.hash !== '#/login') {
        window.location.hash = '#/login';
      }
      document.title = router._title;

      appContainer.classList.add('hidden');
      authContainer.classList.remove('hidden');
      authContainer.innerHTML = '';
      // Không để lại số dư, mã QR hay khóa API của phiên trước trong DOM ẩn
      document.getElementById('main-content')?.replaceChildren();
      LoginPage.render(authContainer);
    } else {
      auth.checkProtection();

      if (!auth.isLoggedIn()) return;

      appContainer.classList.remove('hidden');
      authContainer.classList.add('hidden');

      const mainContent = document.getElementById('main-content');
      const headerContainer = document.getElementById('header-container');
      Header.render(headerContainer, page);
      if (window.BottomNav) {
        BottomNav.render(document.getElementById('bottom-nav-container'), page);
      }

      // Khối định tuyến
      if (router._waitForHistory(page, mainContent)) {
        // vẽ khi đã tải đủ lịch sử
      } else if (page === 'dashboard') {
        DashboardPage.render(mainContent);
      } else if (page === 'ekyc') {
        EkycPage.render(mainContent);
      } else if (page === 'accounts') {
        AccountsPage.render(mainContent);
      } else if (page === 'transfer') {
        TransferPage.render(mainContent);
      } else if (page === 'savings') {
        SavingsPage.render(mainContent);
      } else if (page === 'loan') {
        LoanPage.render(mainContent);
      } else if (page === 'cards') {
        CardsPage.render(mainContent);
      } else if (page === 'invest') {
        InvestPage.render(mainContent);
      } else if (page === 'qr-pay') {
        QRPayPage.render(mainContent);
      } else if (page === 'bill-pay') {
        BillPayPage.render(mainContent);
      } else if (page === 'scheduled') {
        ScheduledPage.render(mainContent);
      } else if (page === 'split-bill') {
        SplitBillPage.render(mainContent);
      } else if (page === 'ewallet') {
        EwalletPage.render(mainContent);
      } else if (page === 'topup') {
        TopupPage.render(mainContent);
      } else if (page === 'fx-exchange') {
        FxExchangePage.render(mainContent);
      } else if (page === 'crypto') {
        CryptoPage.render(mainContent);
      } else if (page === 'chatbot') {
        ChatbotPage.render(mainContent);
      } else if (page === 'spending') {
        SpendingPage.render(mainContent);
      } else if (page === 'marketplace') {
        MarketplacePage.render(mainContent);
      } else if (page === 'activity') {
        ActivityPage.render(mainContent);
      } else if (page === 'payments') {
        PaymentsPage.render(mainContent);
      } else if (page === 'collect') {
        CollectPage.render(mainContent);
      } else if (page === 'insights') {
        InsightsPage.render(mainContent);
      } else if (page === 'rewards') {
        RewardsPage.render(mainContent);
      } else if (page === 'carbon') {
        CarbonPage.render(mainContent);
      } else if (page === 'profile') {
        ProfilePage.render(mainContent);
      } else if (page === 'settings') {
        SettingsPage.render(mainContent);
      } else if (page === 'security') {
        SecurityPage.render(mainContent);
      } else {
        mainContent.innerHTML = UI.page(UI.empty('Không tìm thấy trang này', { icon: 'search', action: UI.button('Về trang chủ', { kind: 'main', go: 'dashboard' }) }));
      }

      const heading = mainContent.querySelector('h1')?.firstChild?.textContent.trim(); // without the label "Mô phỏng" after it
      document.title = page === 'dashboard' || !heading ? router._title : `${heading} - NeoViet 360`;
      // The clicked link is gone after the redraw: keyboard and screen reader users go on from the new page.
      if (moved) mainContent.focus({ preventScroll: true });
    }
  },

  /** Khung trang trong lúc chờ dữ liệu lần đầu, thay cho màn hình trống. Chưa bấm được gì cho tới khi có dữ liệu. */
  _showLoading(page) {
    const app = document.getElementById('app');
    app.classList.remove('hidden');
    document.getElementById('auth-layout').classList.add('hidden');
    Header.render(document.getElementById('header-container'), page);
    BottomNav.render(document.getElementById('bottom-nav-container'), page);
    const main = document.getElementById('main-content');
    if (page === 'dashboard') DashboardPage.renderLoading(main);
    else main.innerHTML = UI.page(UI.loading(5));
    app.inert = true;
  },

  init: async () => {
    try {
      if (window.auth && typeof auth.initSession === 'function') {
        await auth.initSession();
      }

      if (auth.isLoggedIn()) {
        const { page = '', query } = router.parse();
        router._showLoading(page || 'dashboard');
        await state.initData();
        router.navigate(page || 'dashboard', { query });
      } else {
        if (!['', 'login', 'register'].includes(router.parse().page)) router._wanted = window.location.hash;
        router.navigate('login');
      }
    } catch (err) {
      console.error('Router init error:', err);
      router.navigate('login');
    }

    document.getElementById('app').inert = false;

    // Lắng nghe hashchange (Back/Forward của trình duyệt)
    window.addEventListener('hashchange', () => {
      const { page, query } = router.parse();
      if (page && (page !== state.currentPage || query !== router._query)) {
        if (AppUpdate.open(page, query)) return;
        if (page === state.currentPage) Modal.close(); // the dialog belongs to the address that is left
        router.navigate(page, { replace: true, query });
      } else if (!page) {
        router.navigate(auth.isLoggedIn() ? 'dashboard' : 'login', { replace: true });
      }
    });
  }
};

window.router = router;
