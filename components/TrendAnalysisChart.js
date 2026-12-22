// neoviet360/components/TrendAnalysisChart.js
// "Xu hướng chi tiêu": the newest month against the one before, spending per day, and each category month by month.
const TrendAnalysisChart = {
  open: async function () {
    const transactions = state.transactions || [];
    const months = Monthly.list(transactions);
    const latest = Monthly.latest(transactions);
    if (!latest) {
      UI.dialog({ title: 'Xu hướng chi tiêu', body: UI.empty('Chưa có giao dịch để so sánh', { text: 'Xu hướng sẽ hiện ở đây sau vài giao dịch đầu tiên.', icon: 'trending-up' }) });
      return;
    }

    const { previous } = latest;
    const daily = Monthly.daily(transactions, 30);
    const amountIn = (month, label) => month?.categories.find((c) => c.label === label)?.amount || 0;
    const labels = [...new Set([...latest.categories, ...months.flatMap((m) => m.categories)].map((c) => c.label))];
    const icons = Object.fromEntries(months.flatMap((m) => m.categories).map((c) => [c.label, c.icon]));

    UI.dialog({
      title: 'Xu hướng chi tiêu',
      size: '4xl',
      body: `
        <p class="nv-muted">Đã chi trong ${latest.name}, đến ${Monthly.dayName(latest.lastDay)}</p>
        ${UI.amount(latest.spent, { size: 'lg' })}
        ${previous ? `<p>Cả ${previous.name}: <b class="nv-num">${UI.money(previous.spent)}</b></p>` : ''}
        ${UI.section({
          title: 'Chi tiêu từng ngày',
          note: `30 ngày đến ${Monthly.dayName(daily.at(-1)[0])}, chỉ tính tiền đồng, không tính tiền chuyển vào tiết kiệm.`,
          body: `<div class="nv-chart"><canvas id="main-trend-chart" role="img" aria-label="Biểu đồ chi tiêu 30 ngày, cao nhất ${UI.money(Math.max(...daily.map(([, v]) => v)))}"></canvas></div>`
        })}
        ${UI.section({
          title: 'Theo danh mục',
          body: `<div class="nv-table-box"><table class="nv-table">
            <thead><tr><th scope="col">Danh mục</th>${months.slice(-3).map((m) => `<th scope="col" class="nv-r">${m.name.replace('tháng', 'Tháng')}</th>`).join('')}</tr></thead>
            <tbody>${labels.map((label) => `<tr><th scope="row"><span style="display:inline-flex;gap:8px;align-items:center">${UI.icon(icons[label])}${UI.esc(label)}</span></th>
              ${months.slice(-3).map((m) => `<td class="nv-r">${UI.money(amountIn(m, label))}</td>`).join('')}</tr>`).join('')}</tbody>
          </table></div>`
        })}`
    });
    this.initMainChart(daily);
  },

  initMainChart: function (daily) {
    const canvas = document.getElementById('main-trend-chart');
    if (!canvas || typeof Chart === 'undefined') return;
    new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: { labels: daily.map(([day]) => day.slice(5).split('-').reverse().map(Number).join('/')), datasets: [ChartTheme.bar('Chi tiêu', daily.map(([, v]) => v))] },
      options: ChartTheme.options()
    });
  }
};

window.TrendAnalysisChart = TrendAnalysisChart;
