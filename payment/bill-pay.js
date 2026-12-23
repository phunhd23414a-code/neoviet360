// neoviet360/payment/bill-pay.js
// The demo part is plain markup, not UI.*: tests/payments/findings-5-6.test.js runs it without the rest of the app.
const BillPayPage = {
  _esc: (val) =>
    String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),

  _isDemoSession: () => {
    if (typeof auth === 'undefined') return false;
    const user = auth.getUser?.() || auth.getCurrentUser?.() || null;
    return (
      auth.getConnectionMode?.() === 'demo' ||
      Boolean(user?.mock) ||
      String(user?.id || '').startsWith('mock-')
    );
  },

  _money: (amount) => `${Number(amount).toLocaleString('vi-VN')} ₫`,

  _icon: (name, className = '') => `<i data-lucide="${name}" class="nv-i ${className}"></i>`,

  _head: () => `
    <header class="nv-page-head">
      <div class="nv-page-title">${BackButton.render('payments')}<div><h1>Thanh toán hóa đơn</h1></div></div>
      <div class="nv-page-actions"><span data-simulation-badge class="nv-status" data-tone="note" title="Dữ liệu mô phỏng, không phải tiền thật">Mô phỏng</span></div>
    </header>`,

  render: async (container) => {
    if (!BillPayPage._isDemoSession()) {
      await BillPayPage._renderLive(container);
      return;
    }

    const bills = await api.fetchJSON('./data/bills.json') || [];
    const sample = (await api.fetchJSON('./data/customer-bills.json') || []).find((b) => b.status === 'PENDING' && b.amount > 0);
    BillPayPage._bill = sample || { name: 'Hóa đơn điện', amount: 1250000 };
    const amount = BillPayPage._money(BillPayPage._bill.amount);

    container.innerHTML = `
      <div class="nv nv-page">
        ${BillPayPage._head()}
        <div class="nv-split">
          <section class="pay-form" aria-label="Tìm hóa đơn">
            <form id="bill-form" class="nv-form">
              <div class="nv-f">
                <label for="bill-customer-code">Mã khách hàng hoặc mã hợp đồng</label>
                <div class="nv-input-box"><input type="text" id="bill-customer-code" value="PE123456" required maxlength="64" autocapitalize="characters" autocomplete="off" aria-describedby="bill-code-help"></div>
                <p class="nv-f-help" id="bill-code-help">Ghi trên hóa đơn giấy hoặc tin nhắn báo cước, ví dụ PE123456</p>
              </div>
              <button type="submit" id="btn-search-bill" class="nv-btn nv-btn-main nv-btn-block">${BillPayPage._icon('search')}<span>Tìm hóa đơn</span></button>
            </form>

            <div id="bill-result" class="nv-section hidden">
              <div class="nv-mint">
                <p>Hóa đơn mẫu (mô phỏng): ${BillPayPage._esc(BillPayPage._bill.name)}</p>
                <span class="nv-amount nv-amount-lg" style="--len:${amount.length}">${amount}</span>
              </div>
              <label class="nv-check pay-after-field"><input type="checkbox" id="recurring-toggle"><span>Tự động trả hàng tháng</span></label>
              <button type="button" id="btn-pay-bill" class="nv-btn nv-btn-main nv-btn-block">${BillPayPage._icon('check')}<span>Thanh toán ${amount}</span></button>
              <div id="bill-problem"></div>
            </div>
            <p class="nv-f-help">Mã nào cũng hiện cùng một hóa đơn mẫu để dùng thử. Tiền trong tài khoản thật không bị trừ.</p>
          </section>
          ${bills.length ? `
          <section aria-label="Nhà cung cấp">
            <h2 class="nv-h2">Nhà cung cấp</h2>
            <ul class="nv-rows">${bills.map((b) => `<li><div class="nv-row"><span class="nv-ring">${BillPayPage._icon(BillPayPage._esc(b.icon))}</span><span class="nv-row-text"><b>${BillPayPage._esc(b.name)}</b></span></div></li>`).join('')}</ul>
          </section>` : ''}
        </div>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    BillPayPage.bindEvents();
  },

  // ---- Signed-in account: its own bills, paid from its balance ----
  _bills: [],

  _renderLive: async (container) => {
    container.innerHTML = UI.page(`
      ${BillPayPage._head()}
      <div id="bill-list">${UI.loading(3)}</div>
    `, { narrow: true });
    await BillPayPage._loadBills();
  },

  _loadBills: async () => {
    let failure = '';
    try {
      BillPayPage._bills = await api.bills.list() || [];
    } catch (error) {
      failure = UI.errorText(error);
    }
    const box = document.getElementById('bill-list');
    if (!box) return; // the user has left the page
    if (failure) {
      box.innerHTML = UI.problem(failure, { retryId: 'btn-bills-retry' });
      document.getElementById('btn-bills-retry').addEventListener('click', BillPayPage._loadBills);
      return;
    }

    const day = (value) => new Date(value).toLocaleDateString('vi-VN');
    const unpaid = BillPayPage._bills.filter((b) => b.status === 'PENDING' || b.status === 'OVERDUE').sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
    const paid = BillPayPage._bills.filter((b) => b.status === 'PAID').sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)).slice(0, 5);
    const late = (b) => new Date(b.dueDate).toDateString() !== new Date().toDateString() && new Date(b.dueDate) < new Date();
    const source = state.payAccount();
    box.innerHTML = `
      ${UI.section({
        title: 'Chưa trả',
        actions: UI.button('Thêm hóa đơn', { kind: 'quiet', icon: 'plus', id: 'btn-add-bill' }),
        body: unpaid.length
          ? UI.rows(unpaid.map((b) => UI.row({
              icon: 'receipt-text', title: b.name, note: `${late(b) ? 'Quá hạn' : 'Hạn trả'} ${day(b.dueDate)}`, value: UI.money(b.amount), valueClass: 'nv-num',
              end: UI.button('Trả', { attrs: `data-pay-bill="${UI.esc(b.id)}" aria-label="Trả ${UI.esc(b.name)}, ${UI.money(b.amount)}"` })
            })))
          : UI.empty('Không còn hóa đơn nào phải trả', { icon: 'circle-check', text: `${paid.some((b) => b.isRecurring) ? 'Hóa đơn hàng tháng có lại vào đầu tháng sau. ' : ''}Bạn có thể thêm hóa đơn để trả thử.` })
      })}
      ${paid.length ? UI.section({
        title: 'Đã trả gần đây',
        body: UI.rows(paid.map((b) => UI.row({ icon: 'circle-check', title: b.name, note: `Đã trả ${day(b.updatedAt)}`, value: UI.money(b.amount), valueClass: 'nv-num' })))
      }) : ''}
      ${UI.section({ title: 'Tự động trả', body: UI.rows([UI.row({ go: 'scheduled', icon: 'calendar-clock', title: 'Thanh toán định kỳ', note: 'Xem, tạm dừng hoặc hủy các khoản tự động trả' })]) })}
      <p class="nv-f-help">${source ? `Trả từ ${UI.esc(source.name)}, số dư ${UI.money(source.balance)}. ` : ''}Đây là tiền mô phỏng, tối đa 5 triệu đồng mỗi lần.</p>`;
    box.querySelectorAll('[data-pay-bill]').forEach((button) => button.addEventListener('click', () => BillPayPage._confirmBill(button.dataset.payBill)));
    document.getElementById('btn-add-bill').addEventListener('click', BillPayPage._addBill);
  },

  _confirmBill: (id) => {
    const bill = BillPayPage._bills.find((b) => String(b.id) === String(id));
    const source = state.payAccount();
    UI.dialog({
      title: 'Trả hóa đơn',
      body: `${UI.amount(bill.amount, { size: 'md' })}
        ${UI.facts([['Hóa đơn', bill.name], source && ['Trả từ', source.name], source && ['Số dư hiện tại', UI.money(source.balance)]])}
        <label class="nv-check pay-after-field"><input type="checkbox" id="recurring-toggle"><span>Tự động trả hàng tháng</span></label>
        <div id="bill-problem"></div>`,
      actions: `${UI.button('Để sau', { attrs: 'data-do="close"' })}${UI.button('Trả tiền', { kind: 'main', id: 'btn-pay-bill' })}`
    });
    const button = document.getElementById('btn-pay-bill');
    button.addEventListener('click', async () => {
      const ready = UI.busy(button, 'Đang thanh toán…');
      try {
        const paid = await api.bills.pay(bill.id, {
          amount: Number(bill.amount), accountId: source?.id, recurring: document.getElementById('recurring-toggle').checked
        });
        if (!paid) return; // signed out meanwhile
        await state.refreshMoney();
        Modal.close();
        Toast.success(`Đã trả ${bill.name}, ${UI.money(bill.amount)} (mô phỏng)`);
        if (paid.scheduleProblem) Toast.info(`Chưa đặt được lịch tự động trả: ${paid.scheduleProblem}`);
        await BillPayPage._loadBills();
      } catch (error) {
        ready();
        document.getElementById('bill-problem').innerHTML = UI.notice(UI.errorText(error, 'Không thể thanh toán hóa đơn lúc này.'), { tone: 'bad', title: 'Chưa thanh toán được' });
      }
    });
  },

  _addBill: () => {
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    UI.dialog({
      title: 'Thêm hóa đơn',
      body: `<form id="add-bill-form" class="nv-form" novalidate>
        ${UI.field({ id: 'add-bill-name', label: 'Tên hóa đơn', placeholder: 'Ví dụ: Tiền gas', required: true, attrs: 'maxlength="60"' })}
        ${UI.field({ id: 'add-bill-amount', label: 'Số tiền', money: true, required: true })}
        ${UI.field({ id: 'add-bill-due', label: 'Hạn trả', type: 'date', value: today, required: true, attrs: `min="${today}"` })}
        <div id="add-bill-problem"></div>
      </form>`,
      actions: `${UI.button('Hủy', { attrs: 'data-do="close"' })}${UI.button('Thêm', { kind: 'main', type: 'submit', id: 'btn-save-bill', attrs: 'form="add-bill-form"' })}`
    });
    document.getElementById('add-bill-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('add-bill-name').value.trim();
      const amount = MoneyInput.read(document.getElementById('add-bill-amount'));
      const due = document.getElementById('add-bill-due').value;
      const errors = {
        'add-bill-name': name ? '' : 'Nhập tên hóa đơn.',
        'add-bill-amount': amount < 1000 ? 'Nhập từ 1.000 ₫ trở lên.' : amount > 5000000 ? 'Tối đa 5.000.000 ₫ mỗi hóa đơn (mô phỏng).' : '',
        'add-bill-due': due >= today ? '' : 'Chọn từ hôm nay trở đi.'
      };
      Object.entries(errors).forEach(([id, message]) => UI.fieldError(id, message));
      const wrong = Object.keys(errors).find((id) => errors[id]);
      if (wrong) {
        document.getElementById(wrong).focus();
        return;
      }
      const ready = UI.busy(document.getElementById('btn-save-bill'), 'Đang thêm…');
      try {
        await api.bills.create({ name, amount, dueDate: `${due}T09:00:00+07:00`, category: 'UTILITIES' });
        Modal.close();
        await BillPayPage._loadBills();
      } catch (error) {
        ready();
        document.getElementById('add-bill-problem').innerHTML = UI.notice(UI.errorText(error, 'Chưa thêm được hóa đơn.'), { tone: 'bad' });
      }
    });
  },

  _busy: (button, text) => {
    button.innerHTML = `${BillPayPage._icon('loader', 'nv-spin')}<span>${text}</span>`;
    if (window.lucide) lucide.createIcons();
  },

  bindEvents: () => {
    document.getElementById('bill-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-search-bill');
      if (btn) BillPayPage._busy(btn, 'Đang tìm…');

      await mockDelay(600);
      if (btn) {
        // The bill below now has the main button.
        btn.classList.remove('nv-btn-main');
        btn.innerHTML = `${BillPayPage._icon('search')}<span>Tìm lại</span>`;
        if (window.lucide) lucide.createIcons();
      }
      document.getElementById('bill-result')?.classList.remove('hidden');
    });

    document.getElementById('btn-pay-bill')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const problem = document.getElementById('bill-problem');
      const idle = btn.innerHTML;
      if (problem) problem.innerHTML = '';
      btn.disabled = true;
      BillPayPage._busy(btn, 'Đang thanh toán…');

      try {
        if (!Array.isArray(state.accounts) || state.accounts.length === 0) {
          const fetchedAccounts = await api.accounts.list().catch(() => null);
          if (Array.isArray(fetchedAccounts) && fetchedAccounts.length > 0) {
            state.accounts = fetchedAccounts;
          }
        }

        const sourceAccount =
          state.accounts.find((acc) => acc.currency === 'VND') ||
          state.accounts[0] ||
          { id: 'acc-main-001' };

        const customerCode =
          document.getElementById('bill-customer-code')?.value?.trim()?.toUpperCase() || 'PE123456';
        const isRecurring = document.getElementById('recurring-toggle')?.checked;

        await api.billpay.create({
          billerCode: 'EVN_HCMC',
          customerCode,
          amount: BillPayPage._bill.amount,
          accountId: sourceAccount.id,
          recurring: !!isRecurring
        });

        if (isRecurring && typeof ScheduledPage !== 'undefined') {
          await ScheduledPage.addDemoBill(`${BillPayPage._bill.name} (${customerCode})`, BillPayPage._bill.amount, sourceAccount.id);
          Toast.info('Đã đặt tự động trả hàng tháng. Xem trong Thanh toán định kỳ.');
        }
        if (window.Toast) {
          Toast.success(`Đã thanh toán mô phỏng hóa đơn ${customerCode} (${BillPayPage._money(BillPayPage._bill.amount)})`);
        }

        btn.innerHTML = `${BillPayPage._icon('circle-check')}<span>Đã thanh toán (mô phỏng)</span>`;
        if (window.lucide) lucide.createIcons();
        setTimeout(() => {
          if (state.currentPage === 'bill-pay') router.navigate('dashboard');
        }, 1000);
      } catch (error) {
        btn.disabled = false;
        btn.innerHTML = idle;
        if (problem) problem.innerHTML = UI.notice(UI.errorText(error, 'Không thể thanh toán hóa đơn lúc này.'), { tone: 'bad', title: 'Chưa thanh toán được' });
      }
    });
  }
};
