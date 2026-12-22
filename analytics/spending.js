// neoviet360/analytics/spending.js
// Budget: what is left this month, then each limit with what was spent.
// Limits come from the server (live) or the demo file; spending comes from the same transactions as every other page.
const SpendingPage = {
  _container: null,

  async render(container) {
    this._container = container;
    container.innerHTML = UI.page(`${this._head()}${UI.loading(4, 'Đang tải ngân sách…')}`);
    await state.refreshBudgets();
    if (state.currentPage === 'spending' && container.isConnected) this._draw();
  },

  _head: () => UI.pageHead({ title: 'Ngân sách', back: 'dashboard', actions: UI.simulated() }),

  /** How a limit stands, in words, so that it never depends on colour. Same steps as UI.meter: over 80% and over 100%. */
  _standing(spent, budget) {
    const left = budget - spent;
    const used = budget > 0 ? (spent / budget) * 100 : 0;
    const status = left < 0 ? UI.status('Vượt hạn mức', 'bad', { icon: 'circle-alert' })
      : left === 0 ? UI.status('Hết hạn mức', 'warn', { icon: 'triangle-alert' })
        : used > 80 ? UI.status('Sắp hết', 'warn', { icon: 'triangle-alert' })
          : UI.status('Trong hạn mức', 'ok', { icon: 'check' });
    return { left, used, status, leftText: `${left < 0 ? 'Vượt' : 'Còn'} ${UI.money(Math.abs(left))}` };
  },

  /** 99,9% must not read as 100%, nor 100,2%. */
  _percent: (used) => UI.percent(used, used > 99 && used < 101 ? 1 : 0),

  _limitRow(limit) {
    const { used, status, leftText } = this._standing(limit.spent, limit.budget);
    return `<div class="nv-row"><span class="nv-ring">${UI.icon(limit.icon)}</span>
      <div class="nv-row-text">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4"><b>${UI.esc(limit.label)}</b><b class="nv-num">${leftText}</b></div>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"><small>Đã tiêu ${UI.money(limit.spent)} trên ${UI.money(limit.budget)} (${this._percent(used)})</small>${status}</div>
        ${UI.meter(limit.spent, limit.budget, `${limit.label} đã dùng`)}
      </div></div>`;
  },

  /** One sentence about the limit closest to running out. limits: fullest first. */
  _advice(limits) {
    const top = limits[0];
    const over = limits.filter((limit) => limit.spent > limit.budget).length;
    const { left, used } = this._standing(top.spent, top.budget);
    if (left < 0) return UI.notice(`${top.label} đã vượt hạn mức ${UI.money(-left)}.${over > 1 ? ` ${over - 1} mục khác cũng đã vượt.` : ''} Bạn cân nhắc giảm bớt.`, { tone: 'warn' });
    if (used > 80) return UI.notice(`${top.label} đã dùng ${this._percent(used)} hạn mức, còn ${UI.money(left)}.`, { tone: 'warn' });
    if (!top.spent) return UI.notice('Chưa có khoản chi nào trong các mục có hạn mức.');
    return UI.notice(`Chưa mục nào sắp hết. ${top.label} dùng nhiều nhất, ${this._percent(used)} hạn mức.`);
  },

  _draw(chosen = '') {
    const failed = state.loadError?.transactions || state.loadError?.budgets;
    const months = Monthly.list(state.transactions).slice(-6).reverse();
    const problem = failed ? UI.problem(state.loadError?.budgets && !state.budgets.length ? 'Chưa tải được hạn mức chi.' : months.length ? 'Số liệu này có thể chưa phải mới nhất.' : 'Chưa tải được giao dịch.', { retryId: 'btn-budget-retry' }) : '';

    if (!months.length) {
      this._container.innerHTML = UI.page(`${this._head()}${problem || UI.empty('Chưa có khoản chi nào', {
        icon: 'chart-pie', text: 'Khi có giao dịch, phần đã tiêu và phần còn lại của từng hạn mức sẽ hiện ở đây.'
      })}`);
      this._bind();
      return;
    }

    if (!state.budgets.length) {
      this._container.innerHTML = UI.page(`${this._head()}${problem || UI.empty('Chưa có hạn mức chi nào', {
        icon: 'chart-pie', text: 'Tài khoản này chưa đặt hạn mức cho mục nào.', action: UI.button('Xem chi tiêu', { go: 'insights' })
      })}`);
      this._bind();
      return;
    }

    const month = months.find((m) => m.month === chosen) || months[0];
    const limits = state.budgets
      .map(({ category, limit }) => {
        const [label, icon] = UI.category({ category, type: 'debit' });
        return { label, icon, budget: limit, spent: month.categories.find((c) => c.label === label)?.amount || 0 };
      })
      .sort((a, b) => b.spent / b.budget - a.spent / a.budget);
    const others = month.categories.filter((c) => !limits.some((limit) => limit.label === c.label));
    const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
    const spent = sum(limits, 'spent');
    const budget = sum(limits, 'budget');
    const total = this._standing(spent, budget);

    this._container.innerHTML = UI.page(`
      ${this._head()}
      ${problem}
      ${UI.tabs({ label: 'Chọn tháng', attr: 'data-month', active: month.month, items: months.map((m) => [m.month, m.name.replace('tháng', 'Tháng')]) })}
      <section class="nv-mint nv-stack mt-4" aria-label="Ngân sách ${month.name}">
        <div>
          <div class="nv-fig-head">${total.left < 0 ? 'Đã vượt ngân sách' : 'Còn được tiêu'} ${month.name} ${total.status}</div>
          ${UI.amount(Math.abs(total.left), { size: 'lg' })}
        </div>
        ${UI.meter(spent, budget, 'Ngân sách tháng đã dùng')}
        <p>${limits.length} mục có hạn mức đã tiêu <b>${UI.money(spent)}</b> trên ${UI.money(budget)} (${this._percent(total.used)}), tính đến ${Monthly.dayName(month.lastDay)}.${others.length ? ` Cả tháng đã tiêu ${UI.money(month.spent)}, gồm ${UI.money(sum(others, 'amount'))} ở mục chưa đặt hạn mức.` : ''}</p>
      </section>
      <div class="nv-split">
        ${UI.section({
          title: 'Hạn mức từng mục',
          note: `${state.isLiveSession() ? 'Áp' : 'Hạn mức mẫu, áp'} dụng cho mọi tháng. Bản này chưa cho sửa hạn mức.`,
          body: UI.rows(limits.map((limit) => this._limitRow(limit)))
        })}
        <div class="nv-stack">
          ${this._advice(limits)}
          ${others.length ? UI.section({
            title: 'Chưa đặt hạn mức',
            note: 'Tính vào chi tiêu cả tháng, không tính vào ngân sách.',
            body: UI.rows(others.map((c) => UI.row({ icon: c.icon, title: c.label, note: `${c.count} giao dịch`, value: UI.money(c.amount), valueClass: 'nv-num' })))
          }) : ''}
        </div>
      </div>
    `);
    this._bind();
  },

  _bind() {
    this._container.querySelectorAll('[data-month]').forEach((button) => button.addEventListener('click', () => {
      this._draw(button.dataset.month);
      this._container.querySelector(`[data-month="${button.dataset.month}"]`).focus({ preventScroll: true });
    }));
    document.getElementById('btn-budget-retry')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Đang tải…';
      if (state.isLiveSession()) await state.refreshTransactions();
      else await state.initData();
      await state.refreshBudgets();
      if (state.currentPage === 'spending') this._draw();
    });
  }
};

window.SpendingPage = SpendingPage;
