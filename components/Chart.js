// neoviet360/components/Chart.js
// Money in and out over time. Same call as before: ChartUI.renderCashFlow(canvasId, labels, { income, expense, savings }).
const ChartUI = {
  SERIES: [
    ['income', 'Thu nhập', 1],
    ['expense', 'Chi tiêu', 2],
    ['savings', 'Tiết kiệm', 3]
  ],

  renderCashFlow: (canvasId, labels, datasets) => {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === 'undefined') return null;
    Chart.getChart?.(canvas)?.destroy(); // drawn again after a state update
    const series = ChartUI.SERIES.filter(([key]) => datasets[key]?.length);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Biểu đồ ${series.map(([, label]) => label.toLowerCase()).join(', ')} theo thời gian`);
    return new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { labels, datasets: series.map(([key, label, n]) => ChartTheme.line(label, datasets[key], { n, dashed: key === 'savings' })) },
      options: ChartTheme.options({ legend: series.length > 1 })
    });
  }
};

window.ChartUI = ChartUI;
