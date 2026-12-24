// neoviet360/payment/scheduled.js
const ScheduledPage = {
  FREQUENCY: { ONCE: 'Một lần', DAILY: 'Hàng ngày', WEEKLY: 'Hàng tuần', MONTHLY: 'Hàng tháng' },
  TYPES: { topup: ['Nạp điện thoại', 'smartphone'], bill: ['Hóa đơn', 'receipt-text'], ewallet: ['Nạp ví NeoViet', 'wallet'] },
  _items: [],

  render: async (container) => {
    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Thanh toán định kỳ',
        note: 'Các khoản được trả tự động khi đến ngày.',
        back: 'bill-pay',
        simulated: true,
        actions: state.isLiveSession() ? UI.button('Thêm khoản định kỳ', { icon: 'plus', id: 'btn-add-scheduled' }) : ''
      })}
      <div id="scheduled-list" class="nv-card">${UI.loading(3)}</div>
    `, { narrow: true });
    document.getElementById('btn-add-scheduled')?.addEventListener('click', ScheduledPage._add);
    await ScheduledPage.loadScheduled();
  },

  /** A demo server keeps nothing, so the changes of a demo session are kept in this browser until it signs out. */
  _list: async () => {
    if (state.isLiveSession()) return await api.scheduled.list() || [];
    return state.demo.scheduled || await api.scheduled.list() || [];
  },

  _keepDemo: (items) => {
    state.demo.scheduled = items;
    state.save();
  },

  /** Demo: the bill just paid is paid again every month. */
  addDemoBill: async (recipient, amount, accountId) => {
    const items = await ScheduledPage._list();
    const next = new Date();
    next.setMonth(next.getMonth() + 1);
    const item = { id: `sched-demo-${Date.now()}`, accountId, type: 'bill', recipient, amount, frequency: 'MONTHLY', nextRunAt: next.toISOString(), isActive: true };
    ScheduledPage._keepDemo([...items.filter((it) => it.recipient !== recipient), item]);
  },

  loadScheduled: async () => {
    let failure = '';
    try {
      ScheduledPage._items = await ScheduledPage._list();
    } catch (error) {
      failure = UI.errorText(error);
    }
    const container = document.getElementById('scheduled-list');
    if (!container) return; // the user has left the page

    if (failure) {
      container.innerHTML = UI.problem(failure, { retryId: 'btn-scheduled-retry' });
      document.getElementById('btn-scheduled-retry').addEventListener('click', () => {
        container.innerHTML = UI.loading(3);
        ScheduledPage.loadScheduled();
      });
      return;
    }

    if (!ScheduledPage._items.length) {
      container.innerHTML = UI.empty('Chưa có thanh toán định kỳ nào', {
        icon: 'calendar-clock',
        text: state.isLiveSession()
          ? 'Bấm “Thêm khoản định kỳ”, hoặc bật “Tự động trả hàng tháng” khi trả một hóa đơn.'
          : 'Khi trả một hóa đơn, bật “Tự động trả hàng tháng” để khoản đó hiện ở đây.',
        action: UI.button('Thanh toán hóa đơn', { kind: 'main', go: 'bill-pay' })
      });
      return;
    }

    container.innerHTML = UI.rows(ScheduledPage._items.map((item) => `
      <div class="pay-item pay-item-wide">
        <div class="flex items-center gap-3"><span class="nv-ring">${UI.icon(ScheduledPage.TYPES[item.type]?.[1] || 'receipt-text')}</span><div class="min-w-0"><b>${UI.esc(item.type === 'topup' ? `Nạp điện thoại ${item.recipient}` : item.recipient)}</b><small>${UI.esc(ScheduledPage.FREQUENCY[item.frequency] || item.frequency)}${ScheduledPage._isDone(item) ? '' : `, lần tới ${ScheduledPage._date(item)}`}</small>${ScheduledPage._lastRun(item)}</div></div>
        <div class="pay-item-money"><b class="nv-num">${UI.money(item.amount)}</b>${ScheduledPage._isDone(item) ? '' : '<small>Dự kiến</small>'}</div>
        <div class="pay-item-tail">
          ${ScheduledPage._isDone(item) ? UI.status('Đã xong') : item.isActive === false ? UI.status('Đang tạm dừng') : UI.status('Đang chạy', 'ok')}
          ${state.isLiveSession() && !ScheduledPage._isDone(item) ? UI.button(item.isActive ? 'Tạm dừng' : 'Chạy tiếp', { icon: item.isActive ? 'pause' : 'play', attrs: `data-toggle-scheduled="${UI.esc(item.id)}" aria-label="${item.isActive ? 'Tạm dừng' : 'Chạy tiếp'} ${UI.esc(item.recipient)}"` }) : ''}
          ${ScheduledPage._isDone(item) ? UI.button('Xóa khỏi danh sách', { attrs: `data-cancel-scheduled="${UI.esc(item.id)}"` }) : UI.button('Hủy', { kind: 'danger', attrs: `data-cancel-scheduled="${UI.esc(item.id)}" aria-label="Hủy thanh toán định kỳ ${UI.esc(item.recipient)}"` })}
        </div>
      </div>`));
    container.querySelectorAll('[data-cancel-scheduled]').forEach((button) =>
      button.addEventListener('click', () => ScheduledPage.cancelScheduled(button.dataset.cancelScheduled)));
    container.querySelectorAll('[data-toggle-scheduled]').forEach((button) => button.addEventListener('click', async () => {
      const item = ScheduledPage._items.find((it) => String(it.id) === button.dataset.toggleScheduled);
      const ready = UI.busy(button);
      try {
        await api.scheduled.update(item.id, { isActive: !item.isActive });
        await ScheduledPage.loadScheduled();
      } catch (error) {
        ready();
        Toast.error(UI.errorText(error, 'Chưa đổi được. Bạn thử lại nhé.'));
      }
    }));
  },

  /** A single payment whose day has come: nothing is left to run. */
  _isDone: (item) => item.frequency === 'ONCE' && item.isActive === false && Boolean(item.lastRunAt),

  /** What happened on the last due date. */
  _lastRun: (item) => {
    const run = item.runs?.[0];
    if (!run) return '';
    const day = new Date(run.dueAt).toLocaleDateString('vi-VN');
    if (run.status === 'PAID') return `<small>Lần ${day}: đã trả ${UI.money(run.amount)}</small>`;
    const text = run.status === 'SKIPPED' ? 'bỏ qua' : 'chưa trả được';
    return `<small>${run.status === 'FAILED' ? UI.icon('triangle-alert') : ''} Lần ${day}: ${text}. ${UI.esc(run.detail || '')}</small>`;
  },

  _add: () => {
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    UI.dialog({
      title: 'Thêm khoản định kỳ',
      body: `<form id="scheduled-form" class="nv-form" novalidate>
        ${UI.field({ id: 'sched-type', label: 'Loại', type: 'select', options: Object.entries(ScheduledPage.TYPES).map(([value, [label]]) => [value, label]) })}
        <div id="sched-recipient-box">${UI.field({ id: 'sched-recipient', label: 'Số điện thoại', required: true, attrs: 'maxlength="60" inputmode="tel"' })}</div>
        ${UI.field({ id: 'sched-amount', label: 'Số tiền mỗi lần', money: true, required: true, help: 'Từ 10.000 ₫ đến 5.000.000 ₫' })}
        ${UI.field({ id: 'sched-frequency', label: 'Lặp lại', type: 'select', value: 'MONTHLY', options: Object.entries(ScheduledPage.FREQUENCY) })}
        ${UI.field({ id: 'sched-date', label: 'Ngày trả đầu tiên', type: 'date', value: today, required: true, help: 'Chọn hôm nay thì khoản đầu tiên được trả ngay.', attrs: `min="${today}"` })}
        <div id="scheduled-add-problem"></div>
      </form>`,
      actions: `${UI.button('Hủy', { attrs: 'data-do="close"' })}${UI.button('Đặt lịch', { kind: 'main', type: 'submit', id: 'btn-save-scheduled', attrs: 'form="scheduled-form"' })}`
    });
    const byId = (id) => document.getElementById(id);
    byId('sched-type').addEventListener('change', (e) => {
      const type = e.target.value;
      byId('sched-recipient-box').hidden = type === 'ewallet';
      byId('sched-recipient-box').querySelector('label').textContent = type === 'bill' ? 'Tên hóa đơn' : 'Số điện thoại';
      byId('sched-recipient').inputMode = type === 'bill' ? 'text' : 'tel';
      byId('sched-recipient').value = '';
      UI.fieldError('sched-recipient');
    });
    byId('scheduled-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const type = byId('sched-type').value;
      const recipient = type === 'ewallet' ? 'Nạp ví NeoViet' : byId('sched-recipient').value.trim();
      const amount = MoneyInput.read(byId('sched-amount'));
      const date = byId('sched-date').value;
      const errors = {
        'sched-recipient': !recipient ? (type === 'bill' ? 'Nhập tên hóa đơn.' : 'Nhập số điện thoại.')
          : type === 'topup' && !/^(0|\+?84)[35789]\d{8}$/.test(recipient.replace(/[\s.-]/g, '')) ? 'Nhập số di động 10 chữ số, bắt đầu bằng 0.' : '',
        'sched-amount': amount < 10000 || amount > 5000000 ? 'Nhập từ 10.000 ₫ đến 5.000.000 ₫.' : '',
        'sched-date': date >= today ? '' : 'Chọn từ hôm nay trở đi.'
      };
      Object.entries(errors).forEach(([id, message]) => UI.fieldError(id, message));
      const wrong = Object.keys(errors).find((id) => errors[id]);
      if (wrong) {
        byId(wrong).focus();
        return;
      }
      const ready = UI.busy(byId('btn-save-scheduled'), 'Đang đặt lịch…');
      try {
        const made = await api.scheduled.create({
          accountId: state.payAccount()?.id, type, recipient, amount, frequency: byId('sched-frequency').value, nextRunAt: `${date}T${date === today ? '00' : '08'}:00:00+07:00` // today: already due, so it runs at once
        });
        if (!made) return; // signed out meanwhile
        Modal.close();
        Toast.success('Đã đặt lịch (mô phỏng)');
        await ScheduledPage.loadScheduled();
        // Due today: the server pays it in the background, so look again shortly.
        if (new Date(made.nextRunAt) <= new Date()) setTimeout(async () => {
          await state.refreshMoney();
          if (state.currentPage === 'scheduled') ScheduledPage.loadScheduled();
        }, 4000);
      } catch (error) {
        ready();
        byId('scheduled-add-problem').innerHTML = UI.notice(UI.errorText(error, 'Chưa đặt được lịch.'), { tone: 'bad' });
      }
    });
  },

  _date: (item) => {
    const date = new Date(item.nextRunAt);
    return Number.isNaN(date.getTime()) ? 'chưa rõ' : date.toLocaleDateString('vi-VN');
  },

  cancelScheduled: (id) => {
    const item = ScheduledPage._items.find((it) => String(it.id) === String(id));
    const done = Boolean(item) && ScheduledPage._isDone(item);
    UI.dialog({
      title: done ? 'Xóa khỏi danh sách?' : 'Hủy thanh toán định kỳ?',
      body: `<p>${item ? `${UI.esc(item.recipient)}, ${UI.money(item.amount)}. ` : ''}${done ? 'Khoản này đã trả xong. Giao dịch vẫn còn trong Lịch sử.' : 'Khoản này sẽ không tự động trả nữa.'}</p><div id="scheduled-problem"></div>`,
      actions: `${UI.button('Giữ lại', { attrs: 'data-do="close"' })}${UI.button(done ? 'Xóa' : 'Hủy định kỳ', { kind: 'danger-main', id: 'btn-confirm-cancel' })}`
    });
    const confirmButton = document.getElementById('btn-confirm-cancel');
    confirmButton.addEventListener('click', async () => {
      const ready = UI.busy(confirmButton, done ? 'Đang xóa…' : 'Đang hủy…');
      try {
        if (state.isLiveSession()) await api.scheduled.delete(id);
        else ScheduledPage._keepDemo(ScheduledPage._items.filter((it) => String(it.id) !== String(id)));
        Modal.close();
        Toast.success(done ? 'Đã xóa khỏi danh sách' : 'Đã hủy thanh toán định kỳ');
        await ScheduledPage.loadScheduled();
      } catch (error) {
        ready();
        document.getElementById('scheduled-problem').innerHTML = UI.notice(UI.errorText(error, 'Không thể hủy thanh toán định kỳ lúc này.'), { tone: 'bad' });
      }
    });
  }
};

window.ScheduledPage = ScheduledPage;
