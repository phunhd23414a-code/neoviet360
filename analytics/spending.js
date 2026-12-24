// neoviet360/analytics/spending.js
// Budget: what is left this month, then each limit with what was spent.
// Limits come from the server (live) or the demo file; spending comes from the same transactions as every other page.
const SpendingPage = {
  // Categories that can have a limit: name in the app → code on the server.
  CODES: { food: 'FOOD', shopping: 'SHOPPING', travel: 'TRANSPORT', bill: 'BILLS', entertainment: 'ENTERTAINMENT', health: 'HEALTH', education: 'EDUCATION' },
  MIN: 10_000,

  _container: null,
  _month: null,

  async render(container) {
    this._container = container;
    container.innerHTML = UI.page(`${this._head()}${UI.loading(4, 'Đang tải ngân sách…')}`);
    await state.refreshBudgets();
    if (state.currentPage !== 'spending' || !container.isConnected) return;
    this._draw();
    const wanted = router.param('dat');
    if (!wanted) return;
    history.replaceState(null, '', '#/spending'); // a reload does not open the dialog again
    router.moved();
    if (this.CODES[wanted]) this.openEditor(wanted);
  },

  /** Address that opens the limit of a category, by its Vietnamese name. */
  editLink(label) {
    const category = Object.keys(this.CODES).find((key) => UI.CATEGORIES[key][0] === label);
    return category ? `spending?dat=${category}` : 'spending';
  },

  // ---- Changing limits: on the server in a live session, on this device in the demo ----
  /** Prefs 'budgets' holds { category: amount } for changed limits and null for removed ones. */
  withDemoEdits(budgets) {
    const edits = Prefs.get('budgets', {});
    const kept = budgets.filter((b) => !(b.category in edits));
    return [...kept, ...Object.keys(edits).filter((category) => edits[category] > 0).map((category) => ({ category, limit: edits[category], ids: [] }))];
  },

  async _save(category, amount) {
    if (!state.isLiveSession()) {
      Prefs.set('budgets', { ...Prefs.get('budgets', {}), [category]: amount || null });
      return;
    }
    const ids = state.budgets.find((b) => b.category === category)?.ids || [];
    if (!amount) await Promise.all(ids.map((id) => api.budgets.delete(id).catch((error) => { if (error.status !== 404) throw error; })));
    else if (ids.length) await api.budgets.update(ids[0], { limitAmount: amount });
    else await api.budgets.create({ category: this.CODES[category], limitAmount: amount, period: 'MONTHLY' });
  },

  /** category: a key of CODES; '' lets the person choose among the ones without a limit. */
  openEditor(category = '') {
    const limitOf = (key) => state.budgets.find((b) => b.category === key)?.limit || 0;
    const free = Object.keys(this.CODES).filter((key) => !limitOf(key));
    const current = category ? limitOf(category) : 0;
    const name = (key) => UI.CATEGORIES[key][0];
    const spent = (key) => this._month?.categories.find((c) => c.label === name(key))?.amount || 0;
    const help = (key) => (this._month ? `${this._month.name.replace('tháng', 'Tháng')} đã tiêu ${UI.money(spent(key))} cho mục này` : 'Áp dụng cho mọi tháng');

    const box = UI.dialog({
      title: current ? `Sửa hạn mức ${name(category).toLowerCase()}` : 'Đặt hạn mức chi',
      body: `<form id="budget-form" class="nv-form" novalidate>
        ${category
          ? (current ? '' : `<p>Danh mục: <b>${name(category)}</b></p>`)
          : UI.field({ id: 'budget-category', type: 'select', label: 'Danh mục', options: free.map((key) => [key, name(key)]) })}
        ${UI.field({ id: 'budget-amount', label: 'Hạn mức mỗi tháng', money: true, value: current || '', help: help(category || free[0]), required: true, attrs: 'autofocus' })}
        ${state.isLiveSession() ? '' : UI.notice('Dữ liệu mẫu: thay đổi chỉ lưu trên thiết bị này.')}
        <div id="budget-error" hidden></div>
        <div class="flex flex-wrap gap-3">
          ${UI.button('Lưu hạn mức', { kind: 'main', type: 'submit', id: 'btn-budget-save' })}
          ${current ? UI.button('Xóa hạn mức', { kind: 'danger', id: 'btn-budget-remove' }) : ''}
        </div>
      </form>`
    });
    const form = box.querySelector('#budget-form');
    const chosen = () => category || form.querySelector('#budget-category').value;
    form.querySelector('#budget-category')?.addEventListener('change', () => { document.getElementById('budget-amount-help').textContent = help(chosen()); });
    form.addEventListener('input', () => UI.fieldError('budget-amount'));

    const store = async (button, amount, done) => {
      const key = chosen();
      const others = [...form.querySelectorAll('button')].filter((b) => b !== button);
      others.forEach((b) => { b.disabled = true; });
      const ready = UI.busy(button, 'Đang lưu…');
      try {
        await this._save(key, amount);
        await state.refreshBudgets();
        if (form.isConnected) Modal.close();
        if (state.currentPage === 'spending') this._draw(this._month?.month);
        Toast.success(done(name(key).toLowerCase()));
      } catch (error) {
        ready();
        others.forEach((b) => { b.disabled = false; });
        const line = form.querySelector('#budget-error');
        line.hidden = false;
        line.innerHTML = UI.notice(UI.errorText(error, 'Chưa lưu được hạn mức. Bạn thử lại nhé.'), { tone: 'bad' });
      }
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const amount = MoneyInput.read(document.getElementById('budget-amount'));
      if (amount < this.MIN) {
        UI.fieldError('budget-amount', `Nhập từ ${UI.money(this.MIN)} trở lên.`);
        document.getElementById('budget-amount').focus();
        return;
      }
      store(document.getElementById('btn-budget-save'), amount, (label) => `Đã đặt hạn mức ${label} ${UI.money(amount)} mỗi tháng`);
    });
    form.querySelector('#btn-budget-remove')?.addEventListener('click', (e) => store(e.currentTarget, 0, (label) => `Đã xóa hạn mức ${label}`));
  },

  _addButton: (kind = 'quiet') => UI.button('Đặt hạn mức', { kind, icon: 'plus', attrs: 'data-budget="" aria-haspopup="dialog"' }),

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
      </div>${this.CODES[limit.category] ? `<button type="button" class="nv-tool flex-none" data-budget="${limit.category}" aria-haspopup="dialog" aria-label="Sửa hạn mức ${UI.esc(limit.label.toLowerCase())}">${UI.icon('pencil')}</button>` : ''}</div>`;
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

    this._month = months.find((m) => m.month === chosen) || months[0] || null;

    if (!months.length) {
      this._container.innerHTML = UI.page(`${this._head()}${problem || UI.empty('Chưa có khoản chi nào', {
        icon: 'chart-pie', text: 'Khi có giao dịch, phần đã tiêu và phần còn lại của từng hạn mức sẽ hiện ở đây.',
        action: state.budgets.length < Object.keys(this.CODES).length ? this._addButton('') : ''
      })}`);
      this._bind();
      return;
    }

    if (!state.budgets.length) {
      this._container.innerHTML = UI.page(`${this._head()}${problem || UI.empty('Chưa có hạn mức chi nào', {
        icon: 'chart-pie', text: 'Đặt số tiền tối đa mỗi tháng cho ăn uống, mua sắm… để biết còn được tiêu bao nhiêu.', action: this._addButton('main')
      })}`);
      this._bind();
      return;
    }

    const month = this._month;
    const limits = state.budgets
      .map(({ category, limit }) => {
        const [label, icon] = UI.category({ category, type: 'debit' });
        return { category, label, icon, budget: limit, spent: month.categories.find((c) => c.label === label)?.amount || 0 };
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
          note: `${state.isLiveSession() ? 'Áp' : 'Hạn mức mẫu, áp'} dụng cho mọi tháng.`,
          actions: Object.keys(this.CODES).some((key) => !state.budgets.some((b) => b.category === key)) ? this._addButton() : '',
          body: UI.rows(limits.map((limit) => this._limitRow(limit)))
        })}
        <div class="nv-stack">
          ${this._advice(limits)}
          ${others.length ? UI.section({
            title: 'Chưa đặt hạn mức',
            note: 'Tính vào chi tiêu cả tháng, không tính vào ngân sách.',
            body: UI.rows(others.map((c) => {
              const category = Object.keys(this.CODES).find((key) => UI.CATEGORIES[key][0] === c.label);
              return UI.row({
                icon: c.icon, title: c.label, note: `${c.count} giao dịch${category ? ', bấm để đặt hạn mức' : ''}`, value: UI.money(c.amount), valueClass: 'nv-num',
                tap: Boolean(category), attrs: category ? `data-budget="${category}" aria-haspopup="dialog"` : ''
              });
            }))
          }) : ''}
        </div>
      </div>
    `);
    this._bind();
  },

  _bind() {
    this._container.querySelectorAll('[data-budget]').forEach((button) => button.addEventListener('click', () => this.openEditor(button.dataset.budget)));
    this._container.querySelectorAll('[data-month]').forEach((button) => button.addEventListener('click', () => {
      this._draw(button.dataset.month);
      this._container.querySelector(`[data-month="${button.dataset.month}"]`).focus({ preventScroll: true });
    }));
    document.getElementById('btn-budget-retry')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Đang tải…';
      if (state.isLiveSession()) await state.reloadTransactions();
      else await state.initData();
      await state.refreshBudgets();
      if (state.currentPage === 'spending') this._draw();
    });
  }
};

window.SpendingPage = SpendingPage;
