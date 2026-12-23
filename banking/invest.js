// neoviet360/banking/invest.js
// A sample portfolio: its value now, how it moved over six months, and a few share prices. All figures are samples.
const InvestPage = {
  // Sample portfolio value over the last six months, in million đồng. The last one is this month, the value shown at the top.
  VALUES: [300, 320, 310, 360, 390, 452.15],
  STOCKS: [
    { sym: 'VCB', name: 'Vietcombank', price: 92500, change: 1.2 },
    { sym: 'FPT', name: 'Công ty Cổ phần FPT', price: 115000, change: 2.8 },
    { sym: 'HPG', name: 'Tập đoàn Hòa Phát', price: 28400, change: -0.5 },
    { sym: 'VHM', name: 'Vinhomes', price: 42100, change: -1.1 }
  ],
  _chart: null,

  /** The value now. Not part of any account, so never of the total balance or the net worth. */
  total: () => Math.round(InvestPage.VALUES.at(-1) * 1e6),

  /** 'T7/2026' … 'T12/2026': the months that end with this one. */
  months: (now = Date.now()) => {
    const [year, month] = DemoDates.vnDay(now).split('-').map(Number);
    return InvestPage.VALUES.map((_, i) => {
      const date = new Date(Date.UTC(year, month - InvestPage.VALUES.length + i, 1));
      return `T${date.getUTCMonth() + 1}/${date.getUTCFullYear()}`;
    });
  },

  render: (container) => {
    const values = InvestPage.VALUES.map((million) => Math.round(million * 1e6));
    const labels = InvestPage.months();
    const total = values[values.length - 1];
    const gain = total - values[0];
    const signed = (n, text) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${text}`;

    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Đầu tư',
        note: 'Danh mục và giá cổ phiếu trên trang này là dữ liệu mẫu, không nằm trong tổng số dư và tài sản ròng của bạn.',
        back: 'dashboard',
        actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge title="Dữ liệu mẫu, không phải tiền thật"' })
      })}
      <div class="nv-split">
        <div>
          <section class="nv-mint" aria-label="Giá trị danh mục">
            <div class="nv-fig-head">Giá trị danh mục</div>
            ${UI.amount(total, { size: 'lg' })}
            <p>${signed(gain, UI.money(Math.abs(gain)))} (${signed(gain, UI.percent(Math.abs(gain / values[0]) * 100))}) từ ${labels[0]} đến ${labels.at(-1)}</p>
          </section>
          ${UI.section({
            title: 'Giá trị 6 tháng qua',
            body: `<div class="nv-chart"><canvas id="investCanvas" role="img" aria-label="Biểu đồ giá trị danh mục từ ${labels[0]} đến ${labels.at(-1)}, tăng từ ${UI.money(values[0])} lên ${UI.money(total)}"></canvas></div>
              <details class="nv-details"><summary>Xem số liệu từng tháng</summary>
                <div class="nv-table-box"><table class="nv-table"><thead><tr><th scope="col">Tháng</th><th scope="col" class="nv-r">Giá trị</th></tr></thead>
                <tbody>${labels.map((month, i) => `<tr><td>${month}</td><td class="nv-r">${UI.money(values[i])}</td></tr>`).join('')}</tbody></table></div>
              </details>`
          })}
        </div>
        ${UI.section({
          title: 'Giá cổ phiếu',
          body: UI.rows(InvestPage.STOCKS.map((stock) => UI.row({
            title: stock.sym,
            note: stock.name,
            value: UI.money(stock.price),
            valueNote: `${stock.change < 0 ? 'Giảm' : 'Tăng'} ${UI.percent(Math.abs(stock.change))}`,
            valueClass: 'nv-num'
          })))
        })}
      </div>
    `);

    if (!window.Chart) return; // the chart script did not load; the table has the same numbers
    InvestPage._chart?.destroy();
    InvestPage._chart = new Chart(document.getElementById('investCanvas'), {
      type: 'line',
      data: { labels, datasets: [ChartTheme.line('Giá trị danh mục', values, { area: true })] },
      options: ChartTheme.options()
    });
  }
};
