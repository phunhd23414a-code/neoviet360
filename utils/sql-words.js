// neoviet360/utils/sql-words.js
// The rows a staff question brings back carry SQL names (total_spending_vnd, FOOD_DINING, 1234567.5). Here they become
// Vietnamese headings, names and numbers. All money of the analytics tables is in đồng, except "amount" next to a currency.
const SqlWords = {
  HEADINGS: {
    category: 'Danh mục', category_name: 'Danh mục', category_group: 'Nhóm danh mục', user_id: 'Người dùng', user_key: 'Người dùng', account_type: 'Loại tài khoản',
    account_id: 'Tài khoản', currency: 'Loại tiền', transaction_type: 'Loại giao dịch', transaction_status: 'Trạng thái', transaction_id: 'Mã giao dịch',
    date: 'Ngày', full_date: 'Ngày', date_key: 'Ngày', month: 'Tháng', month_key: 'Tháng', year: 'Năm', quarter: 'Quý', week: 'Tuần', day_of_week: 'Thứ', year_month: 'Tháng',
    is_weekend: 'Cuối tuần', day_type: 'Loại ngày', weekend_or_weekday: 'Loại ngày', hour: 'Giờ', source_created_at: 'Thời gian', created_date: 'Ngày đăng ký',
    amount: 'Số tiền', amount_vnd: 'Số tiền', total: 'Tổng', total_amount: 'Tổng số tiền', total_amount_vnd: 'Tổng số tiền', total_volume_vnd: 'Tổng giá trị', volume_vnd: 'Giá trị',
    total_vnd: 'Tổng số tiền', total_spending: 'Tổng chi', total_spending_vnd: 'Tổng chi', total_spent: 'Tổng chi', total_spent_vnd: 'Tổng chi', total_expense: 'Tổng chi', total_expense_vnd: 'Tổng chi',
    total_income: 'Tổng thu', total_income_vnd: 'Tổng thu', net_cashflow: 'Thu trừ chi', net_cashflow_vnd: 'Thu trừ chi', saving_rate: 'Tỷ lệ tiết kiệm', avg_saving_rate: 'Tỷ lệ tiết kiệm trung bình',
    avg_amount: 'Số tiền trung bình', avg_amount_vnd: 'Số tiền trung bình', average_amount_vnd: 'Số tiền trung bình', avg_spending_vnd: 'Chi trung bình', avg_transaction_vnd: 'Trung bình mỗi giao dịch',
    avg_transaction_amount_vnd: 'Trung bình mỗi giao dịch', max_amount_vnd: 'Lớn nhất', min_amount_vnd: 'Nhỏ nhất', transaction_count: 'Số giao dịch', total_transactions: 'Số giao dịch',
    num_transactions: 'Số giao dịch', completed_transactions: 'Số giao dịch hoàn tất', completed_transaction_count: 'Số giao dịch hoàn tất', user_count: 'Số người dùng', total_users: 'Số người dùng',
    num_users: 'Số người dùng', active_users: 'Người dùng hoạt động', count: 'Số lượng', percentage: 'Tỷ trọng', pct: 'Tỷ trọng', pct_of_total: 'Tỷ trọng', percent_of_total: 'Tỷ trọng',
    zscore: 'Độ lệch so với mức thường', z_score: 'Độ lệch so với mức thường', amount_original: 'Số tiền gốc', timestamp: 'Thời gian', anomaly_score: 'Điểm bất thường', severity: 'Mức độ',
    spending_share_pct: 'Tỷ trọng', share_pct: 'Tỷ trọng', percentage_of_total: 'Tỷ trọng', rank: 'Hạng'
  },
  // Single words, for a name that is not above.
  PARTS: {
    total: 'tổng', sum: 'tổng', avg: 'trung bình', average: 'trung bình', max: 'lớn nhất', min: 'nhỏ nhất', count: 'số lượng', num: 'số', number: 'số', amount: 'số tiền', vnd: '', transaction: 'giao dịch',
    transactions: 'giao dịch', tx: 'giao dịch', spending: 'chi tiêu', spent: 'đã chi', expense: 'chi tiêu', expenses: 'chi tiêu', income: 'thu nhập', user: 'người dùng', users: 'người dùng', category: 'danh mục',
    name: '', month: 'tháng', monthly: 'mỗi tháng', day: 'ngày', daily: 'mỗi ngày', date: 'ngày', year: 'năm', week: 'tuần', weekend: 'cuối tuần', weekday: 'ngày thường', currency: 'loại tiền',
    rate: 'tỷ lệ', ratio: 'tỷ lệ', share: 'tỷ trọng', pct: '(%)', percent: '(%)', percentage: '(%)', saving: 'tiết kiệm', savings: 'tiết kiệm', type: 'loại', status: 'trạng thái', completed: 'hoàn tất',
    volume: 'giá trị', value: 'giá trị', per: 'mỗi', of: 'trên', and: 'và', by: 'theo', group: 'nhóm', account: 'tài khoản', accounts: 'tài khoản', net: 'ròng', cashflow: 'dòng tiền', previous: 'trước', growth: 'tăng trưởng',
    holiday: 'ngày lễ', food: 'ăn uống', dining: 'nhà hàng', shopping: 'mua sắm', first: 'đầu', last: 'cuối', active: 'hoạt động', new: 'mới', highest: 'cao nhất', lowest: 'thấp nhất', id: 'mã'
  },
  // Names of the codes in the tables; categories are called as in the rest of Góc nhìn nhân viên.
  CODES: {
    FOOD_DINING: 'Ăn uống & Nhà hàng', HOUSING_RENT: 'Nhà ở & Tiền thuê', SHOPPING: 'Mua sắm & Thời trang', GROCERIES: 'Đi chợ & Siêu thị', TRAVEL_FX: 'Du lịch & Ngoại tệ',
    ENTERTAINMENT: 'Giải trí & Sự kiện', INVESTMENT: 'Đầu tư & Tích lũy', TRANSPORT: 'Di chuyển & Xăng xe', UTILITIES: 'Điện nước & Internet', EDUCATION: 'Giáo dục & Kỹ năng',
    HEALTHCARE: 'Y tế & Sức khỏe', SUBSCRIPTION: 'Đăng ký định kỳ', SALARY: 'Tiền lương', FREELANCE: 'Thu nhập tự do',
    INCOME: 'Thu nhập', EXPENSE: 'Chi tiêu', MIXED: 'Thu và chi', TRANSFER: 'Chuyển khoản', TOPUP: 'Nạp tiền', PAYMENT: 'Thanh toán', WITHDRAWAL: 'Rút tiền',
    COMPLETED: 'Hoàn tất', PENDING: 'Đang xử lý', FAILED: 'Thất bại', CANCELLED: 'Đã hủy', CHECKING: 'Thanh toán', SAVINGS: 'Tiết kiệm', WALLET: 'Ví', CREDIT: 'Tín dụng',
    WEEKEND: 'Cuối tuần', WEEKDAY: 'Ngày thường'
  },

  /** labels: [{ column, label }] written by the model for this question; the fixed names come first so one column never has two names. */
  heading(column, labels = []) {
    const key = String(column).toLowerCase();
    if (this.HEADINGS[key]) return this.HEADINGS[key];
    const given = (Array.isArray(labels) ? labels : []).find((l) => String(l?.column).toLowerCase() === key)?.label;
    const text = given && !/_/.test(given) ? given : key.split('_').map((part) => this.PARTS[part] ?? part).filter(Boolean).join(' ');
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : String(column);
  },

  _counts: (key) => /count|number|num_|_num|transactions$|users$|accounts$|rank|days|months|so_luong|so_giao_dich/.test(key),

  /** 'percent' | 'money' | 'number' | 'text' */
  kind(column) {
    const key = String(column).toLowerCase();
    if (/(^|_)(id|key|date|year|quarter|month|week|day|hour|name|type|status|currency|day_of_week)$/.test(key) || key === 'year_month') return 'text';
    if (this._counts(key)) return 'number';
    if (/pct|percent|share|saving_rate|savings_rate|ty_trong|ty_le/.test(key)) return 'percent';
    if (/vnd|amount|spend|spent|expense|income|cashflow|revenue|volume|balance|chi_tieu|tong_chi|tong_thu|so_tien|thu_nhap/.test(key)) return 'money';
    return 'number';
  },

  /** One value of an alert, as the model copied it: "472.44 USD", "2026-05-03T02:10:00", "4.1". */
  observed(metric, value) {
    const money = /^(-?[\d,]*\d(?:\.\d+)?)\s+([A-Z]{3})$/.exec(String(value ?? '').trim());
    return money ? UI.money(Number(money[1].replace(/,/g, '')), money[2]) : this.cell(metric, value);
  },

  cell(column, value, row = {}) {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Có' : 'Không';
    const key = String(column).toLowerCase();
    const text = String(value);
    if (/^(date_key|month_key)$/.test(key) && /^\d{8}$/.test(text)) return `${key === 'date_key' ? `${text.slice(6)}/` : ''}${text.slice(4, 6)}/${text.slice(0, 4)}`;
    const [, y, m, d, time] = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ](\d{2}:\d{2}))?)?/.exec(text) || [];
    if (y && /^\d{4}-\d{2}(-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?)?$/.test(text)) return `${d ? `${d}/` : ''}${m}/${y}${time && time !== '00:00' ? ` ${time}` : ''}`;
    const kind = this.kind(column);
    if (kind === 'text' || !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(text)) return this.CODES[text.toUpperCase()] || text;
    const n = Number(text);
    if (kind === 'percent') return UI.percent(n).replace('-', '−');
    if (kind === 'money') {
      const currency = String(row.currency || 'VND').toUpperCase();
      if (/vnd/.test(key) || currency === 'VND') return UI.money(Math.round(n));
      if (key === 'amount') return UI.money(n, currency);
    }
    return n.toLocaleString('vi-VN', { maximumFractionDigits: 2 }).replace('-', '−');
  }
};

window.SqlWords = SqlWords;
