// neoviet360/utils/advancedAnalytics.js
// Net worth, most used merchants and CSV files. Monthly figures are in utils/monthly.js.

const advancedAnalytics = {
  // Calculate net worth based on accounts
  calculateNetWorth: async (accounts, transactions) => {
    if (!Array.isArray(accounts)) {
      accounts = await api.fetchJSON('./data/accounts.json') || [];
    }
    
    let totalAssets = 0;
    let totalLiabilities = 0;
    
    accounts.forEach(acc => {
      if (acc.balance) {
        if (acc.type === 'credit' || acc.name?.includes('Nợ')) {
          totalLiabilities += acc.balance || 0;
        } else {
          totalAssets += acc.balance || 0;
        }
      }
    });
    
    const netWorth = totalAssets - totalLiabilities;
    
    return {
      totalAssets,
      totalLiabilities,
      netWorth,
      accounts: accounts.map(acc => ({
        name: acc.name,
        type: acc.type,
        balance: acc.balance,
        currency: acc.currency || 'VND'
      }))
    };
  },

  /**
   * One row per transaction, oldest first. The đồng columns follow the rules of Monthly, so they add up to what the
   * app shows: foreign amounts, failed payments and money moved into savings appear only in "Số tiền gốc".
   */
  generateTaxExport: (transactions) => {
    const headers = [
      'Ngày giao dịch', 'Mô tả', 'Danh mục', 'Số tiền gốc', 'Loại tiền',
      'Thu nhập (VND)', 'Chi tiêu (VND)', 'Đầu tư (VND)', 'Ghi chú'
    ];
    const rows = [...transactions]
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
      .map((tx) => {
        const amount = tx.amount || 0;
        const currency = tx.currency || 'VND';
        const spent = Monthly.isSpending(tx);
        const invested = ['investment', 'crypto'].includes(tx.category);
        const note = tx.status === 'failed' ? 'Thất bại, không tính'
          : currency !== 'VND' ? 'Ngoại tệ, không quy đổi'
            : tx.isOrder ? 'Mua bán tài sản đầu tư, không phải thu chi'
            : tx.type === 'debit' && !spent ? 'Chuyển giữa các tài khoản của bạn, không phải chi tiêu'
              : tx.status === 'pending' ? 'Đang xử lý' : '';
        return [
          Monthly.day(tx).split('-').reverse().join('/'),
          tx.merchant || '',
          UI.category(tx)[0],
          tx.type === 'credit' ? amount : -amount,
          currency,
          Monthly.isIncome(tx) ? amount : '',
          spent && !invested ? amount : '',
          spent && invested ? amount : '',
          note
        ];
      });
    return { headers, rows };
  },

  // Export to CSV format
  exportToCSV: (headers, rows, filename = 'report.csv') => {
    // A text that starts like a formula would run in Excel; the apostrophe keeps it text. Numbers stay numbers.
    const escapeCsv = (value) => {
      const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csvContent = [headers, ...rows]
      .map(row => row.map(escapeCsv).join(','))
      .join('\n');
    
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  },

  // Top merchants/categories analysis
  getTopItems: (transactions, type = 'merchant', limit = 10) => {
    const items = {};
    
    transactions.forEach(tx => {
      const key = type === 'merchant' ? tx.merchant : tx.category;
      if (!items[key]) {
        items[key] = { count: 0, amount: 0 };
      }
      items[key].count++;
      items[key].amount += tx.amount || 0;
    });
    
    return Object.entries(items)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, limit);
  }
};

window.advancedAnalytics = advancedAnalytics;
