// neoviet360/components/AICoachModal.js
// "AI Coach": the newest month that has data, by name, with what stands out in it. Built again each time it opens.
const AICoachModal = {
  open: () => {
    const month = Monthly.latest(state.transactions || []);
    const title = 'AI Coach';
    if (!month) {
      UI.dialog({ title, body: UI.empty('Chưa có giao dịch để phân tích', { text: 'Sau vài giao dịch, gợi ý về chi tiêu của bạn sẽ hiện ở đây.', icon: 'lightbulb' }) });
      return;
    }

    const insights = AICoachModal.insights(month);
    const anomalies = AICoachModal.anomalies(month);
    const { prediction } = aiAnalytics.predictNextMonth((state.transactions || []).filter((tx) => Monthly.isSpending(tx)));

    UI.dialog({
      title,
      size: 'lg',
      body: `<div id="ai-coach-modal">
        <p class="nv-muted">Đã chi trong ${month.name}, đến ${Monthly.dayName(month.lastDay)}</p>
        ${UI.amount(month.spent, { size: 'lg' })}
        <p>${month.count} giao dịch, trung bình ${UI.money(Math.round(month.perDay))} mỗi ngày.</p>
        ${insights.length ? UI.section({ title: 'Điều đáng chú ý', body: UI.rows(insights) }) : ''}
        ${UI.section({ title: 'Đã chi vào đâu', body: ReportsModal.categoryRows({ categories: month.categories.slice(0, 5) }) })}
        ${prediction > 0 ? UI.section({ title: 'Ước tính tháng tới', body: `${UI.amount(prediction, { size: 'md' })}<p class="nv-muted">Tính từ chi tiêu 30 ngày gần nhất và mức tăng giảm so với 30 ngày trước đó.</p>` }) : ''}
        ${anomalies.length ? UI.section({ title: 'Khoản chi lớn hơn thường lệ', body: UI.rows(anomalies) }) : ''}
        <p class="nv-small nv-muted" style="margin-top:14px">Chỉ tính tiền đồng. Tiền chuyển vào tiết kiệm không tính là chi tiêu.</p>
      </div>`,
      actions: `
        ${UI.button('Tải báo cáo', { icon: 'download', attrs: 'onclick="AICoachModal.generateReport()" aria-label="Tạo báo cáo chi tiêu"' })}
        ${UI.button('Phân tích', { kind: 'main', icon: 'chart-pie', go: 'insights', attrs: 'aria-label="Xem phân tích chi tiết"' })}`
    });
  },

  close: () => {
    if (document.getElementById('ai-coach-modal')) Modal.close();
  },

  /** Rows for the largest category, the month before, and budgets that are nearly used up. */
  insights: (month) => {
    const rows = [];
    const top = month.categories[0];
    if (top && top.share > 25) {
      rows.push(UI.row({ icon: top.icon, title: `${UI.percent(top.share)} chi tiêu là ${top.label.toLowerCase()}`, note: 'Đặt hạn mức cho danh mục này', go: SpendingPage.editLink(top.label) }));
    }
    if (month.previous?.spent) {
      rows.push(UI.row({ icon: 'calendar-days', title: `Cả ${month.previous.name} bạn đã chi ${UI.money(month.previous.spent)}`, note: `Đến ${Monthly.dayName(month.lastDay)}, tháng này bằng ${UI.percent((month.spent / month.previous.spent) * 100, 0)} mức đó`, go: 'insights' }));
    }
    return rows;
  },

  /** At least three times the average payment, over every payment the account has. */
  anomalies: (month) => {
    const spending = (state.transactions || []).filter((tx) => Monthly.isSpending(tx));
    const average = spending.reduce((sum, tx) => sum + tx.amount, 0) / (spending.length || 1);
    return UI.newest(Infinity, month.transactions).filter((tx) => Monthly.isSpending(tx) && tx.amount > average * 3).slice(0, 2).map((tx) => UI.row({
      icon: UI.txIcon(tx), title: tx.merchant || 'Giao dịch', value: UI.money(tx.amount),
      note: `${UI.when(tx)} · gấp ${(tx.amount / average).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} lần mức trung bình`
    }));
  },

  generateReport: () => {
    const month = Monthly.latest(state.transactions || []);
    if (!month) return;
    const lines = [
      'NeoViet 360 - Báo cáo chi tiêu',
      `Ngày lập: ${new Date().toLocaleDateString('vi-VN')}`,
      '',
      `Chi tiêu ${month.name}, đến ${Monthly.dayName(month.lastDay)}: ${UI.money(month.spent)}`,
      `Số giao dịch: ${month.count}`,
      `Trung bình mỗi ngày: ${UI.money(Math.round(month.perDay))}`,
      '',
      'Theo danh mục:',
      ...month.categories.map((c) => `- ${c.label}: ${UI.money(c.amount)} (${UI.percent(c.share)})`),
      '',
      'Chỉ tính tiền đồng. Tiền chuyển vào tiết kiệm không tính là chi tiêu.'
    ];
    const link = document.createElement('a');
    link.href = `data:text/plain;charset=utf-8,${encodeURIComponent(lines.join('\n'))}`;
    link.download = `neoviet-report-${month.month}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    Toast.success('Báo cáo đã được tải xuống');
  }
};

window.AICoachModal = AICoachModal;
