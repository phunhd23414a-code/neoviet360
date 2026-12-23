// neoviet360/payment/split-bill.js
const SplitBillPage = {
  // Danh bạ mẫu
  FRIENDS: [
    { id: 'f1', name: 'Nguyễn Văn A', phone: '0901***123' },
    { id: 'f2', name: 'Trần Thị B', phone: '0982***456' },
    { id: 'f3', name: 'Lê Hoàng C', phone: '0913***789' },
    { id: 'f4', name: 'Phạm Văn D', phone: '0934***012' }
  ],

  render: (container) => {
    const friend = (f) => `<button type="button" class="nv-row friend-item" data-id="${UI.esc(f.id)}" aria-pressed="false" onclick="SplitBillPage.toggleFriend(this)">
      ${UI.avatar(f.name)}
      <span class="nv-row-text"><b>${UI.esc(f.name)}</b><small>${UI.esc(f.phone)}</small></span>
      <span class="pay-tick" aria-hidden="true">${UI.icon('check')}</span>
    </button>`;

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Chia tiền nhóm', back: 'payments', actions: state.isLiveSession() ? '' : UI.simulated() })}
      <div class="nv-split">
        <section aria-label="Hóa đơn và người cùng trả">
          <div class="pay-form nv-form">
            ${UI.field({ id: 'split-total', label: 'Tổng hóa đơn', money: true, required: true, attrs: 'oninput="SplitBillPage.calculate()"' })}
            ${UI.field({ id: 'split-note', label: 'Nội dung', placeholder: 'Ví dụ: Tiền ăn lẩu', attrs: 'maxlength="160"' })}
          </div>
          <div class="nv-section">
            <div class="nv-section-head"><h2>Chia với ai</h2><span id="selected-count" class="nv-muted" aria-live="polite">0 đã chọn</span></div>
            ${SplitBillPage.FRIENDS.length ? UI.rows(SplitBillPage.FRIENDS.map(friend)) : UI.empty('Danh bạ đang trống', { icon: 'users' })}
            <p class="nv-f-error" id="split-friends-error" role="alert" hidden></p>
          </div>
        </section>
        <section aria-label="Kết quả chia">
          <div class="nv-mint">
            <p>Mỗi người bạn trả</p>
            <span id="calc-others" class="nv-amount nv-amount-lg" aria-live="polite">0 ₫</span>
          </div>
          <dl class="nv-facts">
            <div><dt>Bạn tự trả</dt><dd id="calc-you" class="nv-num">0 ₫</dd></div>
            <div><dt>Tổng số người</dt><dd id="calc-people">1 (gồm cả bạn)</dd></div>
          </dl>
          <p id="calc-note" class="nv-small nv-muted" hidden></p>
          <div id="split-problem"></div>
          <div class="pay-actions">${UI.button('Tạo yêu cầu chia tiền', { kind: 'main', id: 'btn-split', block: true, attrs: 'onclick="SplitBillPage.confirm()"' })}</div>
        </section>
      </div>
      ${UI.section({ title: 'Yêu cầu đã tạo', note: 'Đánh dấu khi bạn đã nhận tiền của từng người. Số dư tài khoản không đổi.', body: `<div id="split-list">${UI.loading(2)}</div>` })}
    `);
    SplitBillPage.loadList();
  },

  // ---- Requests already made ----
  _requests: [],
  _demoFor: '', // the demo stores nothing on the server: its changes stay in this tab, for this user

  STATUS: { OPEN: ['Đang chờ', 'note'], SETTLED: ['Đã nhận đủ', 'ok'], CANCELLED: ['Đã hủy', ''] },

  _isPaid: (member) => member.paid === true || member.status === 'paid',

  loadList: async () => {
    const box = document.getElementById('split-list');
    const user = String(auth.getUser()?.id || '');
    if (state.isLiveSession() || SplitBillPage._demoFor !== user) {
      try {
        SplitBillPage._requests = await api.splitBills.list() || [];
        SplitBillPage._demoFor = state.isLiveSession() ? '' : user;
      } catch (error) {
        if (!box?.isConnected) return;
        box.innerHTML = UI.problem(UI.errorText(error), { retryId: 'btn-split-retry' });
        document.getElementById('btn-split-retry').addEventListener('click', SplitBillPage.loadList);
        return;
      }
    }
    SplitBillPage._drawList();
  },

  _drawList: () => {
    const box = document.getElementById('split-list');
    if (!box) return; // the user has left the page
    if (!SplitBillPage._requests.length) {
      box.innerHTML = UI.empty('Chưa có yêu cầu nào', { icon: 'split', text: 'Yêu cầu bạn tạo sẽ hiện ở đây để theo dõi ai đã trả.' });
      return;
    }
    box.innerHTML = UI.rows(SplitBillPage._requests.map((bill) => {
      const members = bill.members || [];
      const owed = members.filter((m) => !SplitBillPage._isPaid(m)).reduce((sum, m) => sum + Number(m.amount), 0);
      const [label, tone] = SplitBillPage.STATUS[bill.status] || [bill.status, ''];
      const open = bill.status !== 'CANCELLED';
      return `<div class="pay-item pay-item-wide" data-split="${UI.esc(bill.id)}">
        <div><b>${UI.esc(bill.title)}</b><small>${new Date(bill.createdAt).toLocaleDateString('vi-VN')}, ${members.filter(SplitBillPage._isPaid).length}/${members.length} người đã trả${open && owed ? `, còn ${UI.money(owed)}` : ''}</small></div>
        <div class="pay-item-money"><b class="nv-num">${UI.money(bill.totalAmount)}</b><small>Tổng hóa đơn</small></div>
        ${open ? `<div class="pay-split-members">${UI.rows(members.map((m, i) => UI.toggle({
          label: m.name, note: `${UI.money(m.amount)}, ${SplitBillPage._isPaid(m) ? 'đã nhận' : 'chưa nhận'}`, on: SplitBillPage._isPaid(m), attrs: `data-member="${i}" aria-label="Đã nhận tiền của ${UI.esc(m.name)}, ${UI.money(m.amount)}"`
        })))}</div>` : ''}
        <div class="pay-item-tail">${UI.status(label, tone)}${bill.status === 'OPEN' ? UI.button('Hủy yêu cầu', { kind: 'danger', attrs: `data-cancel-split aria-label="Hủy yêu cầu ${UI.esc(bill.title)}"` }) : ''}</div>
      </div>`;
    }));
    box.querySelectorAll('[data-split]').forEach((item) => {
      const id = item.dataset.split;
      item.querySelectorAll('[data-member]').forEach((button) => button.addEventListener('click', async () => {
        button.disabled = true;
        const change = { member: Number(button.dataset.member), paid: button.getAttribute('aria-checked') !== 'true' };
        try {
          await SplitBillPage._change(id, change);
          document.querySelector(`[data-split="${CSS.escape(id)}"] [data-member="${change.member}"]`)?.focus({ preventScroll: true }); // the list was drawn again
        } catch (error) {
          button.disabled = false;
          Toast.error(UI.errorText(error, 'Chưa lưu được. Bạn thử lại nhé.'));
        }
      }));
      item.querySelector('[data-cancel-split]')?.addEventListener('click', () => SplitBillPage._cancel(id));
    });
  },

  _change: async (id, change) => {
    const at = SplitBillPage._requests.findIndex((bill) => String(bill.id) === String(id));
    const bill = SplitBillPage._requests[at];
    let next;
    if (state.isLiveSession()) {
      next = await api.splitBills.update(id, change);
      if (!next) return; // signed out meanwhile
    } else if (change.cancel) {
      next = { status: 'CANCELLED' };
    } else {
      const members = bill.members.map((m, i) => ({ ...m, paid: i === change.member ? change.paid : SplitBillPage._isPaid(m), status: undefined }));
      next = { members, status: members.every((m) => m.paid) ? 'SETTLED' : 'OPEN' };
    }
    SplitBillPage._requests[at] = { ...bill, ...next };
    SplitBillPage._drawList();
  },

  _cancel: (id) => {
    const bill = SplitBillPage._requests.find((it) => String(it.id) === String(id));
    UI.dialog({
      title: 'Hủy yêu cầu chia tiền?',
      body: `<p>${UI.esc(bill.title)}, ${UI.money(bill.totalAmount)}. Yêu cầu vẫn nằm trong danh sách với trạng thái Đã hủy.</p><div id="split-cancel-problem"></div>`,
      actions: `${UI.button('Giữ lại', { attrs: 'data-do="close"' })}${UI.button('Hủy yêu cầu', { kind: 'danger-main', id: 'btn-confirm-cancel-split' })}`
    });
    const button = document.getElementById('btn-confirm-cancel-split');
    button.addEventListener('click', async () => {
      const ready = UI.busy(button, 'Đang hủy…');
      try {
        await SplitBillPage._change(id, { cancel: true });
        Modal.close();
      } catch (error) {
        ready();
        document.getElementById('split-cancel-problem').innerHTML = UI.notice(UI.errorText(error, 'Chưa hủy được yêu cầu.'), { tone: 'bad' });
      }
    });
  },

  toggleFriend: (el) => {
    el.setAttribute('aria-pressed', String(el.classList.toggle('active')));
    SplitBillPage._friendsError('');
    SplitBillPage.calculate();
  },

  _friendsError: (message) => {
    const line = document.getElementById('split-friends-error');
    line.textContent = message;
    line.hidden = !message;
  },

  /** Whole đồng each. What does not divide evenly stays with the person who paid, so the shares always add up to the bill. */
  shares: (total, friends) => {
    const each = friends ? Math.floor(total / (friends + 1)) : 0;
    const you = total - each * friends;
    return { each, you, extra: friends ? you - each : 0 };
  },

  _extraText: (extra) => (extra > 0 ? `Hóa đơn không chia hết, nên bạn trả thêm ${UI.money(extra)} để đủ tổng.` : ''),

  calculate: () => {
    const totalAmount = MoneyInput.read(document.getElementById('split-total'));
    const selectedFriends = document.querySelectorAll('.friend-item.active').length;
    const totalPeople = selectedFriends + 1; // Bao gồm cả user
    const { each, you, extra } = SplitBillPage.shares(totalAmount, selectedFriends);

    UI.fieldError('split-total');
    document.getElementById('selected-count').textContent = `${selectedFriends} đã chọn`;
    document.getElementById('calc-people').textContent = `${totalPeople} (gồm cả bạn)`;
    document.getElementById('calc-you').textContent = UI.money(you);
    const note = document.getElementById('calc-note');
    note.textContent = SplitBillPage._extraText(extra);
    note.hidden = !extra;
    const others = document.getElementById('calc-others');
    others.textContent = UI.money(each);
    others.style.setProperty('--len', Math.max(8, others.textContent.length));
  },

  confirm: async () => {
    const totalAmount = MoneyInput.read(document.getElementById('split-total'));
    const selectedIds = Array.from(document.querySelectorAll('.friend-item.active'), (el) => el.dataset.id);
    const friends = SplitBillPage.FRIENDS.filter((f) => selectedIds.includes(f.id));
    const note = document.getElementById('split-note').value.trim() || 'Chia hóa đơn';

    const totalOk = totalAmount > friends.length; // at least 1 đồng each
    UI.fieldError('split-total', totalOk ? '' : 'Nhập tổng số tiền cần chia.');
    SplitBillPage._friendsError(friends.length ? '' : 'Chọn ít nhất một người để chia tiền.');
    if (!totalOk) {
      document.getElementById('split-total').focus();
      return;
    }
    if (!friends.length) {
      document.querySelector('.friend-item')?.focus();
      return;
    }

    const problem = document.getElementById('split-problem');
    problem.replaceChildren();
    const ready = UI.busy(document.getElementById('btn-split'), 'Đang tạo yêu cầu…');
    const { each, you, extra } = SplitBillPage.shares(totalAmount, friends.length);

    try {
      const created = await api.splitBills.create({
        title: note,
        totalAmount,
        members: friends.map(({ id, name }) => ({ id, name, amount: each, status: 'pending' }))
      });
      if (created?.id) {
        SplitBillPage._requests = [created, ...SplitBillPage._requests];
        SplitBillPage._drawList();
      }
      UI.dialog({
        title: 'Đã tạo yêu cầu chia tiền',
        body: `<p class="nv-muted">${UI.esc(note)}</p>${UI.amount(totalAmount, { size: 'md' })}
          ${UI.facts([...friends.map((f) => [f.name, UI.money(each)]), ['Bạn', UI.money(you)]])}
          ${extra ? `<p class="nv-small nv-muted">${SplitBillPage._extraText(extra)}</p>` : ''}`,
        actions: `${UI.button('Đóng', { attrs: 'data-do="close"' })}${UI.button('Về trang chủ', { kind: 'main', attrs: 'onclick="Modal.close(); router.navigate(\'dashboard\')"' })}`
      });
    } catch (error) {
      problem.innerHTML = UI.notice(UI.errorText(error, 'Không thể tạo yêu cầu chia tiền lúc này.'), { tone: 'bad', title: 'Chưa tạo được yêu cầu' });
    } finally {
      ready();
    }
  }
};

window.SplitBillPage = SplitBillPage;
