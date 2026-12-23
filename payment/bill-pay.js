// neoviet360/payment/bill-pay.js
// Plain markup, not UI.*: tests/payments/findings-5-6.test.js runs this page without the rest of the app.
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

  _head: (badge) => `
    <header class="nv-page-head">
      <div class="nv-page-title">${BackButton.render('payments')}<div><h1>Thanh toán hóa đơn</h1></div></div>
      ${badge ? '<div class="nv-page-actions"><span data-simulation-badge class="nv-status" data-tone="note" title="Dữ liệu mô phỏng, không phải tiền thật">Mô phỏng</span></div>' : ''}
    </header>`,

  render: async (container) => {
    if (!BillPayPage._isDemoSession()) {
      container.innerHTML = `
        <div class="nv nv-page">
          ${BillPayPage._head(false)}
          <div class="nv-blank" id="bill-pay-unavailable-notice">
            <span class="nv-ring">${BillPayPage._icon('info')}</span>
            <b>Thanh toán hóa đơn chưa hỗ trợ giao dịch thật</b>
            <p>Phần này mới chỉ chạy trong bản Demo. Nếu cần nhận tiền qua ngân hàng, bạn dùng trang Thu tiền VietQR.</p>
            <button type="button" id="btn-goto-collect-bill" class="nv-btn nv-btn-main" onclick="router.navigate('collect')">${BillPayPage._icon('store')}<span>Mở trang Thu tiền VietQR</span></button>
          </div>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    const bills = await api.fetchJSON('./data/bills.json') || [];
    const sample = (await api.fetchJSON('./data/customer-bills.json') || []).find((b) => b.status === 'PENDING' && b.amount > 0);
    BillPayPage._bill = sample || { name: 'Hóa đơn điện', amount: 1250000 };
    const amount = BillPayPage._money(BillPayPage._bill.amount);

    container.innerHTML = `
      <div class="nv nv-page">
        ${BillPayPage._head(true)}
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
