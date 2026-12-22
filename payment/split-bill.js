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
            ${UI.field({ id: 'split-total', label: 'Tổng hóa đơn', type: 'number', money: true, required: true, suffix: '<b>₫</b>', attrs: 'inputmode="numeric" min="1" step="1" oninput="SplitBillPage.calculate()"' })}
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
          <div id="split-problem"></div>
          <div class="pay-actions">${UI.button('Tạo yêu cầu chia tiền', { kind: 'main', id: 'btn-split', block: true, attrs: 'onclick="SplitBillPage.confirm()"' })}</div>
        </section>
      </div>
    `);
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

  calculate: () => {
    const totalAmount = parseFloat(document.getElementById('split-total').value) || 0;
    const selectedFriends = document.querySelectorAll('.friend-item.active').length;
    const totalPeople = selectedFriends + 1; // Bao gồm cả user
    const share = UI.money(totalAmount > 0 ? Math.round(totalAmount / totalPeople) : 0);

    UI.fieldError('split-total');
    document.getElementById('selected-count').textContent = `${selectedFriends} đã chọn`;
    document.getElementById('calc-people').textContent = `${totalPeople} (gồm cả bạn)`;
    document.getElementById('calc-you').textContent = share;
    const others = document.getElementById('calc-others');
    others.textContent = selectedFriends ? share : UI.money(0);
    others.style.setProperty('--len', Math.max(8, others.textContent.length));
  },

  confirm: async () => {
    const totalAmount = Number(document.getElementById('split-total').value);
    const selectedIds = Array.from(document.querySelectorAll('.friend-item.active'), (el) => el.dataset.id);
    const friends = SplitBillPage.FRIENDS.filter((f) => selectedIds.includes(f.id));
    const note = document.getElementById('split-note').value.trim() || 'Chia hóa đơn';

    const totalOk = Number.isSafeInteger(totalAmount) && totalAmount > 0;
    UI.fieldError('split-total', totalOk ? '' : 'Nhập tổng số tiền cần chia, không có số lẻ.');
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
    const splitAmount = Math.round(totalAmount / (friends.length + 1));

    try {
      await api.splitBills.create({
        title: note,
        totalAmount,
        members: friends.map(({ id, name }) => ({ id, name, amount: splitAmount, status: 'pending' }))
      });
      UI.dialog({
        title: 'Đã tạo yêu cầu chia tiền',
        body: `<p class="nv-muted">${UI.esc(note)}</p>${UI.amount(totalAmount, { size: 'md' })}
          ${UI.facts(friends.map((f) => [f.name, UI.money(splitAmount)]))}`,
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
