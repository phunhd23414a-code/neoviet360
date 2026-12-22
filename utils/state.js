// API trả về enum viết hoa và số dư Decimal dạng chuỗi; UI dùng type viết thường và số dư là số.
const ACCOUNT_COLORS = { checking: '#1a56db', savings: '#047857', wallet: '#e02424' };
const normalizeAccount = (row) => {
  const type = String(row.type || 'checking').toLowerCase();
  return { ...row, type, balance: Number(row.balance) || 0, color: row.color || ACCOUNT_COLORS[type] || '#374151' };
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
  return {
    id: safeText(row.id),
    accountId: safeText(row.fromAccountId || row.toAccountId || ''),
    type: String(row.type).toUpperCase() === 'INCOME' ? 'credit' : 'debit',
    amount: Number(row.amount) || 0,
    currency: safeText(row.currency || 'VND'),
    category: safeText(TX_CATEGORIES[category] || category),
    merchant: text,
    note: text,
    status: TX_STATUS[String(row.status).toLowerCase()] || 'failed',
    timestamp: row.createdAt
  };
};

// Nơi lưu trữ data in-memory của toàn bộ app
const state = {
  user: null, // Thông tin user đang login
  accounts: [], // Dữ liệu tài khoản
  transactions: [], // Lịch sử giao dịch
  fxRates: {}, 
  cryptoPrices: [],
  notifications: [],
  budgets: {}, // Dữ liệu ngân sách theo danh mục
  chatHistory: [], // Lưu lịch sử chat Gemini
  savings: [],
  goals: [],
  currentPage: 'login',
  isLoading: false,
  loadError: { accounts: false, transactions: false }, // lần tải gần nhất bị lỗi (khác với danh sách rỗng)
  theme: 'light',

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
      const rows = await api.transactions.list({ limit: 100 });
      if (!Array.isArray(rows)) return false;
      this.transactions = rows.map(normalizeTransaction);
      this.loadError.transactions = false;
      return true;
    } catch (error) {
      console.error('Lỗi khi tải giao dịch từ máy chủ:', error);
      return false;
    }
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
    this.transactions = [];
    this.notifications = [];
    this.budgets = {};
    this.chatHistory = [];
    this.loadError = { accounts: false, transactions: false };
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
      const [transactions, accounts, budgets] = await Promise.all([
        live ? null : api.fetchJSON('./data/transactions.json'),
        live ? null : api.fetchJSON('./data/accounts.json'),
        api.fetchJSON('./data/budgets.json')
      ]);

      this.transactions = transactions || [];
      this.accounts = accounts || [];
      this.budgets = budgets || {};
      
      console.log('State initialized with transactions:', this.transactions.length);
      
      // Load thêm data từ localStorage nếu có để ghi đè/cập nhật
      this.load();
      this.loadError = { accounts: !accounts && !this.accounts.length, transactions: !transactions && !this.transactions.length };

      if (live) {
        // Không bao giờ hiển thị số dư hay giao dịch demo (file hoặc localStorage) cho phiên live
        this.accounts = [];
        this.transactions = [];
        await Promise.all([this.refreshAccounts(), this.refreshTransactions()]);
      }

      // Sau khi load xong data, render lại Header để cập nhật thông báo
      if (window.Header && typeof window.Header.renderNotifications === 'function') {
        window.Header.renderNotifications();
      }
    } catch (error) {
      console.error('Lỗi khi khởi tạo dữ liệu state:', error);
    }
  },

  // 1. Lưu state vào localStorage
  save() {
    try {
      const dataToSave = {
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
