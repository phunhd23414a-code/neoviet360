// neoviet360/components/ReportsModal.js
// "Báo cáo tài chính": the newest month that has data, with two exports. Every number comes from the account's own transactions.
const ReportsModal = {
  open: async function () {
    if (!(await UI.whenHistory('Báo cáo tài chính', () => ReportsModal.open()))) return;
    const transactions = state.transactions || [];
    const months = Monthly.list(transactions);
    const latest = Monthly.latest(transactions);
    if (!latest) {
      UI.dialog({ title: 'Báo cáo tài chính', body: UI.empty('Chưa có giao dịch', { text: 'Báo cáo sẽ có sau giao dịch đầu tiên của bạn.', icon: 'chart-column' }) });
      return;
    }

    const investment = latest.categories.find((c) => c.label === 'Đầu tư')?.amount || 0;
    const merchants = advancedAnalytics.getTopItems(latest.transactions.filter((tx) => Monthly.isSpending(tx)), 'merchant', 5);

    UI.dialog({
      title: 'Báo cáo tài chính',
      size: '4xl',
      body: `
        <p class="nv-muted">Thu trừ chi, ${latest.name}, đến ${Monthly.dayName(latest.lastDay)}</p>
        ${UI.amount(latest.net, { size: 'lg', sign: true })}
        ${UI.facts([
          ['Thu nhập', UI.money(latest.income)],
          ['Chi tiêu', UI.money(latest.spent)],
          investment && ['Trong đó đầu tư', UI.money(investment)],
          latest.income > 0 && ['Chi tiêu trên thu nhập', UI.percent((latest.spent / latest.income) * 100)],
          latest.previous && [`Thu trừ chi, ${latest.previous.name}`, UI.money(latest.previous.net)]
        ])}
        <p class="nv-small nv-muted">Chỉ tính tiền đồng. Tiền chuyển vào tiết kiệm không tính là chi tiêu.</p>
        ${UI.section({ title: 'Thu và chi theo tháng', body: '<div class="nv-chart"><canvas id="cashflow-line-chart" role="img" aria-label="Biểu đồ thu và chi theo tháng"></canvas></div>' })}
        ${UI.section({ title: `Đã chi vào đâu, ${latest.name}`, body: this.categoryRows(latest) })}
        ${UI.section({
          title: `Nơi chi nhiều nhất, ${latest.name}`,
          body: merchants.length ? UI.rows(merchants.map((m) => UI.row({ title: m.name || 'Giao dịch', note: `${m.count} giao dịch`, value: UI.money(m.amount) }))) : UI.empty('Tháng này chưa chi khoản nào', { icon: 'receipt-text' })
        })}`,
      actions: `
        ${UI.button('Báo cáo thuế', { icon: 'file-text', attrs: 'onclick="ReportsModal.exportTaxReport()"' })}
        ${UI.button('Xuất CSV', { icon: 'download', kind: 'main', attrs: 'onclick="ReportsModal.exportMonthlyReport()"' })}`
    });
    this.initCharts(months);
  },

  /** Categories of one month with their share; also used by the AI Coach. */
  categoryRows: function (month) {
    if (!month.categories.length) return UI.empty('Tháng này chưa chi khoản nào', { icon: 'receipt-text' });
    return UI.rows(month.categories.map((c) => `<div class="nv-row"><span class="nv-ring">${UI.icon(c.icon)}</span>
      <span class="nv-row-text"><b>${UI.esc(c.label)}</b>${UI.share(c.share, c.label)}</span>
      <span class="nv-row-value"><b>${UI.money(c.amount)}</b><small>${UI.percent(c.share)}</small></span></div>`));
  },

  initCharts: function (months) {
    const canvas = document.getElementById('cashflow-line-chart');
    if (!canvas || typeof Chart === 'undefined') return;
    new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: months.map((m) => m.name.replace('tháng', 'Tháng')),
        datasets: [ChartTheme.bar('Thu nhập', months.map((m) => m.income), { n: 1 }), ChartTheme.bar('Chi tiêu', months.map((m) => m.spent), { n: 2 })]
      },
      options: ChartTheme.options({ legend: true })
    });
  },

  exportTaxReport: async function () {
    const taxData = advancedAnalytics.generateTaxExport(state.transactions || []);
    const filename = `NeoViet_BaoCaoThue_${DemoDates.vnDay()}.csv`;
    advancedAnalytics.exportToCSV(taxData.headers, taxData.rows, filename);
    this.showSuccess('Báo cáo thuế đã được tải xuống.');
  },

  exportMonthlyReport: async function () {
    const headers = ['Tháng', 'Thu nhập', 'Chi tiêu', 'Đầu tư', 'Thu trừ chi', 'Chi tiêu trên thu nhập', 'Số giao dịch'];
    const rows = Monthly.list(state.transactions || []).map((m) => [
      m.month, m.income, m.spent, m.categories.find((c) => c.label === 'Đầu tư')?.amount || 0,
      m.net, m.income ? `${((m.spent / m.income) * 100).toFixed(1)}%` : '', m.transactions.length
    ]);
    const filename = `NeoViet_BaoCaoThang_${DemoDates.vnDay()}.csv`;
    advancedAnalytics.exportToCSV(headers, rows, filename);
    this.showSuccess('Báo cáo tháng đã được tải xuống.');
  },

  showSuccess: function (msg) {
    Toast.success(msg);
  }
};

window.ReportsModal = ReportsModal;
