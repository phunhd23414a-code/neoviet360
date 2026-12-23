// neoviet360/payment/scheduled.js
const ScheduledPage = {
  FREQUENCY: { ONCE: 'Một lần', DAILY: 'Hàng ngày', WEEKLY: 'Hàng tuần', MONTHLY: 'Hàng tháng' },
  _items: [],

  render: async (container) => {
    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Thanh toán định kỳ',
        note: 'Các khoản được trả tự động khi đến ngày.',
        back: 'bill-pay',
        actions: state.isLiveSession() ? '' : UI.simulated()
      })}
      <div id="scheduled-list">${UI.loading(3)}</div>
    `, { narrow: true });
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
        text: 'Khi trả một hóa đơn, bật “Tự động trả hàng tháng” để khoản đó hiện ở đây.',
        action: UI.button('Thanh toán hóa đơn', { kind: 'main', go: 'bill-pay' })
      });
      return;
    }

    container.innerHTML = UI.rows(ScheduledPage._items.map((item) => `
      <div class="pay-item pay-item-wide">
        <div class="flex items-center gap-3"><span class="nv-ring">${UI.icon('receipt-text')}</span><div class="min-w-0"><b>${UI.esc(item.recipient)}</b><small>${UI.esc(ScheduledPage.FREQUENCY[item.frequency] || item.frequency)}, lần tới ${ScheduledPage._date(item)}</small></div></div>
        <div class="pay-item-money"><b class="nv-num">${UI.money(item.amount)}</b><small>Dự kiến</small></div>
        <div class="pay-item-tail">
          ${item.isActive === false ? UI.status('Đang tạm dừng') : UI.status('Đang chạy', 'ok')}
          ${UI.button('Hủy', { kind: 'danger', attrs: `data-cancel-scheduled="${UI.esc(item.id)}" aria-label="Hủy thanh toán định kỳ ${UI.esc(item.recipient)}"` })}
        </div>
      </div>`));
    container.querySelectorAll('[data-cancel-scheduled]').forEach((button) =>
      button.addEventListener('click', () => ScheduledPage.cancelScheduled(button.dataset.cancelScheduled)));
  },

  _date: (item) => {
    const date = new Date(item.nextRunAt);
    return Number.isNaN(date.getTime()) ? 'chưa rõ' : date.toLocaleDateString('vi-VN');
  },

  cancelScheduled: (id) => {
    const item = ScheduledPage._items.find((it) => String(it.id) === String(id));
    UI.dialog({
      title: 'Hủy thanh toán định kỳ?',
      body: `<p>${item ? `${UI.esc(item.recipient)}, ${UI.money(item.amount)}. ` : ''}Khoản này sẽ không tự động trả nữa.</p><div id="scheduled-problem"></div>`,
      actions: `${UI.button('Giữ lại', { attrs: 'data-do="close"' })}${UI.button('Hủy định kỳ', { kind: 'danger-main', id: 'btn-confirm-cancel' })}`
    });
    const confirmButton = document.getElementById('btn-confirm-cancel');
    confirmButton.addEventListener('click', async () => {
      const ready = UI.busy(confirmButton, 'Đang hủy…');
      try {
        if (state.isLiveSession()) await api.scheduled.delete(id);
        else ScheduledPage._keepDemo(ScheduledPage._items.filter((it) => String(it.id) !== String(id)));
        Modal.close();
        Toast.success('Đã hủy thanh toán định kỳ');
        await ScheduledPage.loadScheduled();
      } catch (error) {
        ready();
        document.getElementById('scheduled-problem').innerHTML = UI.notice(UI.errorText(error, 'Không thể hủy thanh toán định kỳ lúc này.'), { tone: 'bad' });
      }
    });
  }
};

window.ScheduledPage = ScheduledPage;
