// API trả về enum viết hoa và số dư Decimal dạng chuỗi; UI dùng type viết thường và số dư là số.
const normalizeAccount = (row) => {
  const type = String(row.type || 'checking').toLowerCase();
  return { ...row, type, balance: Number(row.balance) || 0 };
};

// Nội dung giao dịch do người dùng nhập và được các trang chèn thẳng vào HTML, nên thay mọi ký tự có thể
// mở thẻ hoặc thoát khỏi thuộc tính bằng ký tự trông tương tự.
const SAFE_CHARS = { '<': '‹', '>': '›', '"': '”', "'": '’', '`': '’', '&': '＆' };
const safeText = (value) => String(value ?? '').replace(/[<>"'`&]/g, (c) => SAFE_CHARS[c]);

// Giao dịch từ API (enum viết hoa, Decimal dạng chuỗi) sang dạng các trang đang dùng.
const TX_CATEGORIES = { bills: 'bill', utilities: 'bill', transport: 'travel' };
const TX_STATUS = { completed: 'success', pending: 'pending' };
const normalizeTransaction = (row) => {
  const category = String(row.category || 'other').toLowerCase();
  const text = safeText(row.description) || 'Giao dịch';
  // A simulated order for shares or coins: the money became an asset or came back from one. Neither spending nor income.
  const isOrder = /^sim-invest-/.test(row.id);
  return {
    id: safeText(row.id),
    accountId: safeText(row.fromAccountId || row.toAccountId || ''),
    toAccountId: safeText(row.toAccountId || ''),
    type: String(row.type).toUpperCase() === 'INCOME' || (isOrder && !row.fromAccountId) ? 'credit' : 'debit',
    ...(isOrder ? { isOrder } : {}),
    amount: Number(row.amount) || 0,
    currency: safeText(row.currency || 'VND'),
    category: safeText(TX_CATEGORIES[category] || category),
    merchant: isOrder ? text.split(', giá ')[0] : text, // 'Mua 100 FPT'; price and fees stay in the note
    note: text,
    status: TX_STATUS[String(row.status).toLowerCase()] || 'failed',
    timestamp: row.createdAt
  };
};

// Hạn mức từ API (FOOD, limitAmount) và từ file demo (eating, limit) về cùng danh mục với giao dịch.
const BUDGET_CATEGORIES = { eating: 'food', healthcare: 'health' };
const normalizeBudget = (row) => {
  const category = String(row.category || 'other').toLowerCase();
  return {
    category: safeText(BUDGET_CATEGORIES[category] || TX_CATEGORIES[category] || category),
    limit: Number(row.limitAmount ?? row.limit) || 0
  };
};

// Nơi lưu trữ data in-memory của toàn bộ app
const state = {
  user: null, // Thông tin user đang login
  accounts: [], // Dữ liệu tài khoản
  transactions: [], // Lịch sử giao dịch
  fxRates: {}, 
  notifications: [],
  budgets: [], // Hạn mức chi theo danh mục: [{ category, limit }]
  chatHistory: [], // Lịch sử trò chuyện với trợ lý
  savings: [],
  goals: [],
  currentPage: 'login',
  isLoading: false,
  demo: {}, // thay đổi của phiên demo mà máy chủ không giữ: { recipients, scheduled }
  loadError: { accounts: false, transactions: false, budgets: false }, // lần tải gần nhất bị lỗi (khác với danh sách rỗng)
  theme: 'light',

  // Lịch sử giao dịch của phiên live: trang mới nhất tải trước để mở trang chủ nhanh, phần còn lại tải tiếp phía sau.
  NEWEST: 100,
  PAGE: 500,
  historyComplete: true, // state.transactions đã có đủ mọi giao dịch
  _history: null, // lượt tải phần còn lại đang chạy
  _epoch: 0, // đổi khi danh sách bắt đầu lại, để kết quả của lượt cũ bị bỏ

  // Phiên live (đăng nhập bằng DB thật): tài khoản phải lấy từ backend, không dùng file demo
  isLiveSession() {
    return Boolean(
      typeof api !== 'undefined' && api.token && window.auth?.getConnectionMode?.() === 'live'
    );
  },

  // Tải lại tài khoản thật từ backend. Trả về false (giữ nguyên dữ liệu cũ) nếu không tải được.
  async refreshAccounts() {
    try {
      this.loadError.accounts = true;
      const rows = await api.accounts.list();
      if (!Array.isArray(rows)) return false;
      this.accounts = rows.map(normalizeAccount);
      this.loadError.accounts = false;
      return true;
    } catch (error) {
      console.error('Lỗi khi tải tài khoản từ máy chủ:', error);
      return false;
    }
  },

  // Tải lại lịch sử giao dịch thật (mới nhất trước). Trả về false và giữ dữ liệu cũ nếu không tải được.
  async refreshTransactions() {
    try {
      this.loadError.transactions = true;
      const epoch = this._epoch;
      const rows = await api.transactions.list({ limit: this.NEWEST });
      if (!Array.isArray(rows) || epoch !== this._epoch) return false;
      const newest = rows.map(normalizeTransaction);
      const ids = new Set(newest.map((tx) => tx.id));
      const older = this.transactions.filter((tx) => !ids.has(tx.id));
      if (rows.length < this.NEWEST) {
        this.transactions = newest;
        this.historyComplete = true;
      } else if (older.length < this.transactions.length) {
        this.transactions = [...newest, ...older]; // nối liền với phần đã tải
      } else {
        this._restartHistory(newest);
      }
      this.loadError.transactions = false;
      return true;
    } catch (error) {
      console.error('Lỗi khi tải giao dịch từ máy chủ:', error);
      return false;
    }
  },

  _restartHistory(transactions) {
    this.transactions = transactions;
    this.historyComplete = false;
    this._history = null;
    this._epoch += 1;
  },

  /** Tải nốt các giao dịch cũ hơn. true khi đã có đủ; false nếu không tải được (gọi lại để thử tiếp). */
  loadHistory() {
    if (this.historyComplete) return Promise.resolve(true);
    if (!this._history) {
      const load = this._loadHistory().finally(() => { if (this._history === load) this._history = null; });
      this._history = load;
    }
    return this._history;
  },

  /** Tải lại từ đầu: trang mới nhất, rồi phần còn thiếu. */
  async reloadTransactions() {
    return (await this.refreshTransactions()) && this.loadHistory();
  },

  async _loadHistory() {
    try {
      if (!this.transactions.length && !(await this.refreshTransactions())) return false;
      const epoch = this._epoch;
      const known = new Set(this.transactions.map((tx) => tx.id));
      let offset = this.NEWEST;
      while (!this.historyComplete) {
        const rows = await api.transactions.list({ limit: this.PAGE, offset });
        if (!Array.isArray(rows) || epoch !== this._epoch) return false;
        // Giao dịch mới phát sinh giữa hai lần tải đẩy các dòng xuống, nên một dòng có thể tới hai lần.
        const added = rows.map(normalizeTransaction).filter((tx) => !known.has(tx.id));
        added.forEach((tx) => known.add(tx.id));
        this.transactions = [...this.transactions, ...added];
        offset += rows.length;
        this.historyComplete = rows.length < this.PAGE || !added.length;
      }
      return true;
    } catch (error) {
      console.error('Lỗi khi tải lịch sử giao dịch:', error);
      return false;
    }
  },

  // Hạn mức chi mỗi tháng: phiên live lấy từ máy chủ, phiên demo dùng file demo. Trả về false nếu không tải được.
  async refreshBudgets() {
    try {
      this.loadError.budgets = true;
      const rows = this.isLiveSession()
        ? await api.budgets.list()
        : (await api.fetchJSON('./data/budgets.json'))?.budgets?.filter((b) => b.enabled !== false);
      if (!Array.isArray(rows)) return false;
      // Một danh mục chỉ giữ hạn mức mới nhất (máy chủ trả mới nhất trước), để một khoản chi không bị tính hai lần.
      this.budgets = rows.map(normalizeBudget).filter((b, i, all) => b.limit > 0 && all.findIndex((o) => o.category === b.category) === i);
      // Every id of a category (older limits too), so removing the limit removes all of them. Demo changes stay on this device.
      this.budgets.forEach((b) => { b.ids = rows.filter((row) => normalizeBudget(row).category === b.category).map((row) => row.id); });
      if (!this.isLiveSession()) this.budgets = SpendingPage.withDemoEdits(this.budgets);
      this.loadError.budgets = false;
      return true;
    } catch (error) {
      console.error('Lỗi khi tải ngân sách:', error);
      return false;
    }
  },

  // Sau khi trả tiền: số dư và lịch sử phải đúng ngay trên mọi trang (phiên live).
  async refreshMoney() {
    if (this.isLiveSession()) await Promise.all([this.refreshAccounts(), this.refreshTransactions()]);
  },

  // Tài khoản trả tiền cho QR, hóa đơn, nạp điện thoại và ví: tài khoản thanh toán tiền đồng, mặc định trước.
  payAccount() {
    const vnd = this.accounts.filter((a) => a.currency === 'VND');
    const checking = vnd.filter((a) => String(a.type).toLowerCase() === 'checking');
    return checking.find((a) => a.isDefault) || checking[0] || vnd[0] || this.accounts[0];
  },

  // Bảo đảm có danh sách tài khoản: phiên live luôn lấy số dư mới nhất, phiên demo dùng file demo.
  async ensureAccounts() {
    if (this.isLiveSession()) {
      await this.refreshAccounts();
    } else if (!this.accounts.length) {
      this.accounts = (await api.fetchJSON('./data/accounts.json')) || [];
    }
    return this.accounts;
  },

  // Xóa dữ liệu của người dùng khỏi bộ nhớ và localStorage (đăng xuất)
  reset() {
    this.user = null;
    this.accounts = [];
    this._restartHistory([]);
    this.notifications = [];
    this.budgets = [];
    this.chatHistory = [];
    this.demo = {};
    this.loadError = { accounts: false, transactions: false, budgets: false };
    try {
      localStorage.removeItem('neoviet_state');
    } catch (error) {
      console.error('Lỗi khi xóa state:', error);
    }
  },

  // Hàm khởi tạo dữ liệu: file JSON demo, riêng tài khoản và giao dịch của phiên live lấy từ backend
  async initData() {
    try {
      const live = this.isLiveSession();
      const [transactions, accounts] = await Promise.all([
        live ? null : api.fetchJSON('./data/transactions.json'),
        live ? null : api.fetchJSON('./data/accounts.json')
      ]);

      this._restartHistory(transactions || []);
      this.historyComplete = !live;
      this.accounts = accounts || [];
      
      console.log('State initialized with transactions:', this.transactions.length);
      
      // Load thêm data từ localStorage nếu có để ghi đè/cập nhật
      this.load();
      this.loadError = { ...this.loadError, accounts: !accounts && !this.accounts.length, transactions: !transactions && !this.transactions.length };

      if (live) {
        // Không bao giờ hiển thị số dư hay giao dịch demo (file hoặc localStorage) cho phiên live
        this.accounts = [];
        this.transactions = [];
        await Promise.all([this.refreshAccounts(), this.refreshTransactions()]);
        if (!this.loadError.transactions) this.loadHistory();
      }

      // Sau khi load xong data, render lại Header để cập nhật thông báo
      if (window.Header && typeof window.Header.renderNotifications === 'function') {
        window.Header.renderNotifications();
      }
    } catch (error) {
      console.error('Lỗi khi khởi tạo dữ liệu state:', error);
    }
  },

  // 1. Lưu state vào localStorage: chỉ phiên demo, và chỉ dùng lại trong ngày (dữ liệu mẫu đi theo ngày hôm nay)
  save() {
    if (this.isLiveSession()) return;
    try {
      const dataToSave = {
        day: DemoDates.vnDay(),
        demo: this.demo,
        accounts: this.accounts,
        transactions: this.transactions
      };
      localStorage.setItem('neoviet_state', JSON.stringify(dataToSave));
      console.log('State saved to localStorage');
    } catch (error) {
      console.error('Lỗi khi save state:', error);
    }
  },

  // 2. Load state từ localStorage
  load() {
    try {
      const savedData = localStorage.getItem('neoviet_state');
      if (savedData) {
        const parsedData = JSON.parse(savedData);
        if (parsedData.day !== DemoDates.vnDay()) return;
        this.demo = parsedData.demo || {};
        if (parsedData.accounts) this.accounts = parsedData.accounts;
        if (parsedData.transactions) this.transactions = parsedData.transactions;
        console.log('State loaded from localStorage');
      }
    } catch (error) {
      console.error('Lỗi khi load state:', error);
    }
  },

  // 3. Cập nhật số dư tài khoản và tự động save
  updateAccountBalance(accountId, newBalance) {
    const account = this.accounts.find(acc => acc.id === accountId);
    if (account) {
      account.balance = newBalance;
      this.save();
      return true;
    }
    return false;
  },

  // 4. Thêm giao dịch mới vào đầu danh sách và tự động save
  addTransaction(txObject) {
    if (!txObject) return;
    // Thêm vào đầu mảng
    this.transactions.unshift({
      id: Date.now().toString(), // Tạo ID tạm thời nếu chưa có
      date: new Date().toISOString(),
      ...txObject
    });
    this.save();
  }
};

window.state = state;
