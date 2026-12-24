// neoviet360/banking/savings.js
// Savings goals: how far along each one is, and a form for a new one.
// The list is what the server has, plus goals made here, which stay in this browser only (neoviet_goals, each with its owner).
// Goals of the server are changed there in a live session; the sample goals of the demo are changed on this device only.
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
            ${UI.field({ id: 'sv-deadline', label: 'Ngày muốn đạt được', type: 'date', required: true, attrs: `min="${SavingsPage._today()}"` })}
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
    let rows = null;
    if (Prefs.hasServer()) {
      try {
        rows = await api.savings.list();
      } catch (error) {
        console.warn('Savings goals unavailable:', error?.message);
      }
    }
    if (state.isLiveSession()) return Array.isArray(rows) ? rows : null;
    if (!Array.isArray(rows)) rows = (await api.fetchJSON('./data/savings-goals.json')) || [];
    const edits = Prefs.get('goalEdits', {}); // { id: changed fields, or null when deleted }
    return rows.filter((goal) => edits[goal.id] !== null).map((goal) => ({ ...goal, ...edits[goal.id] }));
  },

  /** Every goal kept in this browser, whoever made it. */
  _stored: () => {
    try {
      const goals = JSON.parse(localStorage.getItem('neoviet_goals'));
      return Array.isArray(goals) ? goals : [];
    } catch {
      return [];
    }
  },

  _me: () => auth.getUser()?.id || '',

  /** Only the goals of the signed-in person; one without an owner could be anybody's. */
  _goals: () => SavingsPage._stored().filter((goal) => goal.owner && goal.owner === SavingsPage._me()),

  _today: () => Monthly.day({ timestamp: new Date().toISOString() }),

  /** Changes a goal where it lives. changes: fields to set, or null to delete it. */
  _change: async (goal, changes) => {
    if (goal.here) {
      const goals = SavingsPage._stored().flatMap((g) => (g.id !== goal.id ? [g] : changes ? [{ ...g, ...changes }] : []));
      localStorage.setItem('neoviet_goals', JSON.stringify(goals));
    } else if (!state.isLiveSession()) {
      const edits = Prefs.get('goalEdits', {});
      Prefs.set('goalEdits', { ...edits, [goal.id]: changes && { ...edits[goal.id], ...changes } });
    } else if (changes) {
      await api.savings.update(goal.id, changes);
    } else {
      await api.savings.delete(goal.id).catch((error) => { if (error.status !== 404) throw error; });
    }
  },

  /** What is wrong with a deadline: '' when it is fine. before: the day the goal has now, which may stay. */
  _deadlineError: (day, before = '') => (!day ? 'Chọn ngày muốn đạt được.' : day < SavingsPage._today() && day !== before ? 'Chọn từ hôm nay trở đi.' : ''),

  openGoal: (goal) => {
    const day = Monthly.day({ timestamp: goal.deadline });
    const box = UI.dialog({
      title: 'Sửa mục tiêu',
      body: `<form id="goal-form" class="nv-form" novalidate>
        ${UI.field({ id: 'goal-name', label: 'Tên mục tiêu', value: goal.name, required: true, attrs: 'maxlength="80" autocomplete="off"' })}
        ${UI.field({ id: 'goal-target', label: 'Số tiền cần đạt', money: true, value: goal.targetAmount, help: `Đã có ${UI.money(goal.currentAmount)}`, required: true })}
        ${UI.field({ id: 'goal-deadline', label: 'Ngày muốn đạt được', type: 'date', value: day, required: true, attrs: `min="${SavingsPage._today()}"` })}
        <div id="goal-error" hidden></div>
        <div class="flex flex-wrap gap-3">
          ${UI.button('Lưu thay đổi', { kind: 'main', type: 'submit', id: 'btn-goal-save' })}
          ${UI.button('Xóa mục tiêu', { kind: 'danger', id: 'btn-goal-delete' })}
        </div>
      </form>`
    });
    const form = box.querySelector('#goal-form');
    form.addEventListener('input', (e) => UI.fieldError(e.target.id));

    const store = async (button, changes, done) => {
      const others = [...form.querySelectorAll('button')].filter((b) => b !== button);
      others.forEach((b) => { b.disabled = true; });
      const ready = UI.busy(button, changes ? 'Đang lưu…' : 'Đang xóa…');
      try {
        await SavingsPage._change(goal, changes);
        if (form.isConnected) Modal.close();
        Toast.success(done);
        if (state.currentPage === 'savings') SavingsPage.renderGoals();
      } catch (error) {
        ready();
        others.forEach((b) => { b.disabled = false; });
        const line = form.querySelector('#goal-error');
        line.hidden = false;
        line.innerHTML = UI.notice(UI.errorText(error, 'Chưa lưu được. Bạn thử lại nhé.'), { tone: 'bad' });
      }
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('goal-name').value.trim();
      const target = MoneyInput.read(document.getElementById('goal-target'));
      const deadline = document.getElementById('goal-deadline').value;
      const least = Math.max(SavingsPage.MIN, Math.min(goal.currentAmount, goal.targetAmount));
      const found = [
        ['goal-name', name ? '' : 'Nhập tên mục tiêu.'],
        ['goal-target', target < least ? `Nhập từ ${UI.money(least)} trở lên.` : ''],
        ['goal-deadline', SavingsPage._deadlineError(deadline, day)]
      ];
      found.forEach(([id, message]) => UI.fieldError(id, message));
      const first = found.find(([, message]) => message);
      if (first) {
        document.getElementById(first[0]).focus();
        return;
      }
      store(document.getElementById('btn-goal-save'), { name, targetAmount: target, ...(deadline === day ? {} : { deadline }) }, 'Đã lưu mục tiêu');
    });

    // The first press asks, the second one deletes.
    document.getElementById('btn-goal-delete').addEventListener('click', (e) => {
      const button = e.currentTarget;
      if (button.dataset.sure) {
        store(button, null, `Đã xóa mục tiêu ${goal.name}`);
        return;
      }
      button.dataset.sure = 'yes';
      button.querySelector('span').textContent = 'Bấm lần nữa để xóa';
    });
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
    container.innerHTML = problem + (goals.length ? UI.rows(goals.map((goal, index) => {
      const progress = goal.targetAmount > 0 ? Math.min(100, (goal.currentAmount / goal.targetAmount) * 100) : 0;
      return `<div class="nv-row"><span class="nv-ring">${UI.icon('target')}</span>
        <div class="nv-row-text">
          <div class="flex flex-wrap items-baseline justify-between gap-x-4"><b>${UI.esc(goal.name)}</b><b class="nv-num">${UI.money(goal.currentAmount)}</b></div>
          <div class="flex flex-wrap items-baseline justify-between gap-x-4"><small>Hạn ${UI.esc(SavingsPage._day(goal.deadline))}${progress < 100 && new Date(goal.deadline) < new Date() ? ', đã qua' : ''}${goal.here ? ' · Lưu trên trình duyệt này' : ''}</small><small>${Math.round(progress)}% của ${UI.money(goal.targetAmount)}</small></div>
          ${UI.share(progress, `Tiến độ ${goal.name}`)}
        </div><button type="button" class="nv-tool flex-none" data-goal="${index}" aria-haspopup="dialog" aria-label="Sửa mục tiêu ${UI.esc(goal.name)}">${UI.icon('pencil')}</button></div>`;
    })) : '');
    container.querySelectorAll('[data-goal]').forEach((button) => button.addEventListener('click', () => SavingsPage.openGoal(goals[Number(button.dataset.goal)])));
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
        ['sv-initial-amount', amountError(inputInitial) || (MoneyInput.read(inputInitial) > MoneyInput.read(inputTarget) ? 'Số tiền gửi lần đầu không được lớn hơn số tiền cần đạt.' : '')],
        ['sv-deadline', SavingsPage._deadlineError(document.getElementById('sv-deadline').value)]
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
        owner: SavingsPage._me(),
        name: goalName,
        targetAmount: targetAmount,
        currentAmount: initialAmount,
        deadline: deadline,
        rate: currentRate,
        months: currentMonths,
        timestamp: new Date().toISOString(),
        status: "active"
      };

      const goals = SavingsPage._stored();
      goals.unshift(newGoal);
      localStorage.setItem('neoviet_goals', JSON.stringify(goals));

      // Cập nhật state nếu cần
      if (window.state) {
        state.goals = SavingsPage._goals();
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
