// neoviet360/banking/savings.js
// Savings goals: how far along each one is, and a form for a new one.
// The list is what the server has, plus goals made here, which stay in this browser only (neoviet_goals).
const SavingsPage = {
  MIN: 1_000_000,
  TERMS: [[1, 4.5], [3, 5.0], [6, 6.0], [12, 7.0]], // months, % a year

  render: async (container) => {
    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Tiết kiệm mục tiêu', back: 'accounts', actions: UI.simulated() })}
      <div class="nv-split">
        ${UI.section({
          title: 'Mục tiêu của bạn',
          actions: UI.button('Tạo mục tiêu mới', { kind: 'quiet', icon: 'plus', id: 'btn-new-goal' }),
          body: '<div id="goals-list-container"></div>'
        })}
        ${UI.section({
          title: 'Mục tiêu mới',
          id: 'savings-form-container',
          body: `<form id="savings-form" class="nv-form" novalidate>
            ${UI.field({ id: 'sv-goal-name', label: 'Tên mục tiêu', placeholder: 'Ví dụ: Mua máy tính, đi du lịch', required: true, attrs: 'maxlength="80" autocomplete="off"' })}
            ${UI.field({ id: 'sv-target-amount', label: 'Số tiền cần đạt', money: true, help: SavingsPage._minimum(), required: true })}
            ${UI.field({ id: 'sv-initial-amount', label: 'Gửi lần đầu', money: true, help: SavingsPage._minimum(), required: true })}
            ${UI.field({ id: 'sv-deadline', label: 'Ngày muốn đạt được', type: 'date', required: true })}
            <div role="group" aria-labelledby="sv-term-label">
              <span class="nv-label" id="sv-term-label">Kỳ hạn gửi</span>
              <div class="nv-terms">${SavingsPage.TERMS.map(([months, rate], i) => `
                <button type="button" class="term-box nv-term" data-months="${months}" data-rate="${rate.toFixed(1)}" aria-pressed="${i === 0}"><b>${months} tháng</b><small>${SavingsPage._rate(rate)}</small></button>`).join('')}
              </div>
            </div>
            <div aria-live="polite">${UI.facts([
              ['Lãi suất', { html: `<span id="sv-rate-display">${SavingsPage._rate(4.5)}</span>` }],
              ['Tiền lãi dự kiến', { html: `<span id="sv-interest" class="nv-in-money">+${UI.money(0)}</span>` }],
              ['Gốc và lãi khi đáo hạn', { html: `<b id="sv-total">${UI.money(0)}</b>` }]
            ])}</div>
            ${UI.button('Mở sổ tiết kiệm', { kind: 'main', type: 'submit', id: 'btn-savings', block: true })}
          </form>`
        })}
      </div>
    `);
    SavingsPage.renderGoals();
    SavingsPage.bindEvents();
  },

  _minimum: () => `Tối thiểu ${UI.money(SavingsPage.MIN)}`,
  _rate: (rate) => `${Number(rate).toLocaleString('vi-VN', { minimumFractionDigits: 1 })}%/năm`,

  /** Goals of the account: null when they cannot be loaded. The demo falls back to its file. */
  _accountGoals: async () => {
    try {
      const rows = await api.savings.list();
      if (Array.isArray(rows)) return rows;
    } catch (error) {
      console.warn('Savings goals unavailable:', error?.message);
    }
    return state.isLiveSession() ? null : (await api.fetchJSON('./data/savings-goals.json')) || [];
  },

  _goals: () => {
    try {
      const goals = JSON.parse(localStorage.getItem('neoviet_goals'));
      return Array.isArray(goals) ? goals : [];
    } catch {
      return [];
    }
  },

  _day: (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'chưa đặt' : date.toLocaleDateString('vi-VN');
  },

  renderGoals: async () => {
    const container = document.getElementById('goals-list-container');
    container.innerHTML = UI.loading(3, 'Đang tải mục tiêu…');
    const fromAccount = await SavingsPage._accountGoals();
    if (!container.isConnected) return; // đã rời trang trong lúc chờ
    const goals = [...SavingsPage._goals().map((goal) => ({ ...goal, here: true })), ...(fromAccount || [])]
      .map((goal) => ({ ...goal, currentAmount: Number(goal.currentAmount) || 0, targetAmount: Number(goal.targetAmount) || 0 }));
    const problem = fromAccount ? '' : UI.problem('Chưa tải được mục tiêu của tài khoản.', { retryId: 'btn-goals-retry' });

    if (goals.length === 0 && !problem) {
      container.innerHTML = UI.empty('Chưa có mục tiêu nào', { icon: 'target', text: 'Đặt tên, số tiền và ngày muốn đạt được. Tiến độ sẽ hiện ở đây.' });
      return;
    }
    container.innerHTML = problem + (goals.length ? UI.rows(goals.map((goal) => {
      const progress = goal.targetAmount > 0 ? Math.min(100, (goal.currentAmount / goal.targetAmount) * 100) : 0;
      return `<div class="nv-row"><span class="nv-ring">${UI.icon('target')}</span>
        <div class="nv-row-text">
          <div class="flex flex-wrap items-baseline justify-between gap-x-4"><b>${UI.esc(goal.name)}</b><b class="nv-num">${UI.money(goal.currentAmount)}</b></div>
          <div class="flex flex-wrap items-baseline justify-between gap-x-4"><small>Hạn ${UI.esc(SavingsPage._day(goal.deadline))}${progress < 100 && new Date(goal.deadline) < new Date() ? ', đã qua' : ''}${goal.here ? ' · Lưu trên trình duyệt này' : ''}</small><small>${Math.round(progress)}% của ${UI.money(goal.targetAmount)}</small></div>
          ${UI.share(progress, `Tiến độ ${goal.name}`)}
        </div></div>`;
    })) : '');
    document.getElementById('btn-goals-retry')?.addEventListener('click', SavingsPage.renderGoals);
  },

  bindEvents: () => {
    let currentRate = 4.5;
    let currentMonths = 1;
    const inputInitial = document.getElementById('sv-initial-amount');
    const inputTarget = document.getElementById('sv-target-amount');
    const interestOf = (amount) => (amount * (currentRate / 100) * (currentMonths * 30)) / 365;

    // Logic tính lãi suất real-time
    const calculate = () => {
      const amount = MoneyInput.read(inputInitial);
      const interest = interestOf(amount);
      document.getElementById('sv-interest').textContent = `+${UI.money(Math.round(interest))}`;
      document.getElementById('sv-total').textContent = UI.money(Math.round(amount + interest));
    };

    document.getElementById('btn-new-goal').addEventListener('click', () => {
      document.getElementById('savings-form-container').scrollIntoView();
      document.getElementById('sv-goal-name').focus({ preventScroll: true });
    });

    // Bắt sự kiện chọn kỳ hạn
    const terms = [...document.querySelectorAll('.term-box')];
    terms.forEach((box) => box.addEventListener('click', () => {
      terms.forEach((b) => b.setAttribute('aria-pressed', String(b === box)));
      currentRate = parseFloat(box.dataset.rate);
      currentMonths = parseInt(box.dataset.months, 10);
      document.getElementById('sv-rate-display').textContent = SavingsPage._rate(currentRate);
      calculate();
    }));

    inputInitial.addEventListener('input', calculate);

    const form = document.getElementById('savings-form');
    form.addEventListener('input', (e) => UI.fieldError(e.target.id));

    const errors = () => {
      const amountError = (input) => (MoneyInput.read(input) < SavingsPage.MIN ? `Nhập từ ${UI.money(SavingsPage.MIN)} trở lên.` : '');
      return [
        ['sv-goal-name', document.getElementById('sv-goal-name').value.trim() ? '' : 'Nhập tên mục tiêu.'],
        ['sv-target-amount', amountError(inputTarget)],
        ['sv-initial-amount', amountError(inputInitial)],
        ['sv-deadline', document.getElementById('sv-deadline').value ? '' : 'Chọn ngày muốn đạt được.']
      ];
    };

    // Logic Submit
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const found = errors();
      found.forEach(([id, message]) => UI.fieldError(id, message));
      const first = found.find(([, message]) => message);
      if (first) {
        document.getElementById(first[0]).focus();
        return;
      }

      const ready = UI.busy(document.getElementById('btn-savings'), 'Đang mở sổ…');
      await mockDelay(1200);
      if (!form.isConnected) return; // đã rời trang trong lúc chờ

      const goalName = document.getElementById('sv-goal-name').value.trim();
      const initialAmount = MoneyInput.read(inputInitial);
      const targetAmount = MoneyInput.read(inputTarget);
      const deadline = document.getElementById('sv-deadline').value;
      const interest = interestOf(initialAmount);
      const total = Math.round(initialAmount + interest);

      // Save Goal Persistence
      const newGoal = {
        id: "GOAL-" + Date.now(),
        name: goalName,
        targetAmount: targetAmount,
        currentAmount: initialAmount,
        deadline: deadline,
        rate: currentRate,
        months: currentMonths,
        timestamp: new Date().toISOString(),
        status: "active"
      };

      const goals = SavingsPage._goals();
      goals.unshift(newGoal);
      localStorage.setItem('neoviet_goals', JSON.stringify(goals));

      // Cập nhật state nếu cần
      if (window.state) {
        state.goals = goals;
        state.save();
      }

      SavingsPage.renderGoals();
      form.reset();
      calculate();
      ready();

      UI.dialog({
        title: 'Đã mở sổ tiết kiệm',
        body: `<p class="nv-tx-amount">${UI.money(initialAmount)}</p>
          ${UI.facts([
            ['Mục tiêu', goalName],
            ['Kỳ hạn', `${currentMonths} tháng`],
            ['Lãi suất', SavingsPage._rate(currentRate)],
            ['Tiền lãi dự kiến', `+${UI.money(Math.round(interest))}`],
            ['Tổng nhận khi đáo hạn', UI.money(total)]
          ])}
          <div class="mt-3">${UI.notice('Sổ mô phỏng, lưu trên trình duyệt này. Số dư tài khoản không bị trừ.')}</div>`,
        actions: UI.button('Xem tài khoản', { attrs: `onclick="Modal.close(); router.navigate('accounts');"` })
          + UI.button('Xong', { kind: 'main', attrs: 'data-do="close"' })
      });
    });
  }
};
