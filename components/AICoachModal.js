// neoviet360/components/AICoachModal.js
// "AI Coach": figures of the newest month that has data, computed here, and a comment on them written by the model of /api/chat.
const AICoachModal = {
  _comment: null, // { key, text }: the last comment written by the model, kept while the figures stay the same

  open: async () => {
    if (!(await UI.whenHistory('AI Coach', () => AICoachModal.open()))) return;
    const month = Monthly.latest(state.transactions || []);
    const title = 'AI Coach';
    if (!month) {
      UI.dialog({ title, body: UI.empty('Chưa có giao dịch để phân tích', { text: 'Sau vài giao dịch, gợi ý về chi tiêu của bạn sẽ hiện ở đây.', icon: 'lightbulb' }) });
      return;
    }

    const insights = AICoachModal.insights(month);
    const anomalies = AICoachModal.anomalies();
    const forecast = aiAnalytics.forecast(state.transactions || []);

    const dialog = UI.dialog({
      title,
      size: 'lg',
      body: `<div id="ai-coach-modal">
        <p class="nv-muted">Đã chi trong ${month.name}, đến ${Monthly.dayName(month.lastDay)}</p>
        ${UI.amount(month.spent, { size: 'lg' })}
        <p>${month.count} giao dịch, trung bình ${UI.money(Math.round(month.perDay))} mỗi ngày.</p>
        ${UI.section({ title: 'Nhận xét của AI', body: '<div id="coach-comment" aria-live="polite"></div>' })}
        ${insights.length ? UI.section({ title: 'Điều đáng chú ý', body: UI.rows(insights) }) : ''}
        ${UI.section({ title: 'Đã chi vào đâu', body: ReportsModal.categoryRows({ categories: month.categories.slice(0, 5) }) })}
        ${forecast ? UI.section({ title: 'Ước tính chi tiêu một tháng', body: `${UI.amount(forecast.amount, { size: 'md' })}<p class="nv-muted">${UI.esc(forecast.basis)} Đây là phép tính, không phải dự báo của AI.</p>` }) : ''}
        ${anomalies.length ? UI.section({ title: 'Khoản chi lớn hơn thường lệ', body: UI.rows(anomalies) }) : ''}
        <p class="nv-small nv-muted" style="margin-top:14px">Chỉ tính tiền đồng. Tiền chuyển vào tiết kiệm không tính là chi tiêu.</p>
      </div>`,
      actions: `
        ${UI.button('Tải báo cáo', { icon: 'download', attrs: 'onclick="AICoachModal.generateReport()" aria-label="Tạo báo cáo chi tiêu"' })}
        ${UI.button('Phân tích', { kind: 'main', icon: 'chart-pie', go: 'insights', attrs: 'aria-label="Xem phân tích chi tiết"' })}`
    });
    AICoachModal.comment(dialog, month);
  },

  /** The comment of the model. When it does not answer, say so and offer to ask again; never show a template as if AI wrote it. */
  comment: async (dialog, month) => {
    const box = dialog.querySelector('#coach-comment');
    const key = `${api.user?.id}|${month.month}|${month.count}|${month.spent}`;
    if (AICoachModal._comment?.key !== key) {
      box.innerHTML = UI.loading(2, 'AI đang đọc số liệu của bạn…');
      const question = `Nhận xét về chi tiêu ${month.name} của tôi so với tháng trước và gợi ý một việc cụ thể nên làm. Viết tối đa 3 câu, không chào hỏi.`;
      const answer = await api.external.chat(question, { save: false }).catch(() => null);
      if (answer?.source === 'gemini' && answer.reply) AICoachModal._comment = { key, text: answer.reply };
      if (!box.isConnected) return; // closed while waiting
    }
    if (AICoachModal._comment?.key === key) {
      box.innerHTML = `${ChatbotPage.format(AICoachModal._comment.text)}<p class="nv-small nv-muted" style="margin-top:8px">Do AI viết từ số liệu của bạn, có thể sai. Hãy xem lại trước khi quyết định.</p>`;
      return;
    }
    box.innerHTML = UI.problem('AI chưa trả lời được lúc này. Các con số bên dưới vẫn đúng vì được tính từ giao dịch của bạn.', { retryId: 'btn-coach-retry' });
    box.querySelector('#btn-coach-retry').addEventListener('click', () => AICoachModal.comment(dialog, month));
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

  /** The same payments as the risk score of Phân tích. */
  anomalies: () => aiAnalytics.detectAnomalies((state.transactions || []).filter((tx) => Monthly.isSpending(tx)))
    .filter((a) => a.type === 'unusual_amount')
    .map(({ tx, times }) => UI.row({
      icon: UI.txIcon(tx), title: tx.merchant || 'Giao dịch', value: UI.money(tx.amount),
      note: `${UI.when(tx)} · gấp ${times.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} lần mức thường`
    })),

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
