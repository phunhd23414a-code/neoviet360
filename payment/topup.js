// neoviet360/payment/topup.js
// Plain markup, not UI.*: tests/payments/findings-5-6.test.js runs this page without the rest of the app.
const TopupPage = {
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

  /** A Vietnamese mobile number, ten digits or with +84; '' when it is not one. A stored number may be masked (0901***567). */
  _phone: (text) => {
    const number = String(text || '').replace(/[\s.()-]/g, '').replace(/^\+?84(?=\d{9}$)/, '0');
    return /^0[35789]\d{8}$/.test(number) ? number : '';
  },

  _icon: (name, className = '') => `<i data-lucide="${name}" class="nv-i ${className}"></i>`,

  _head: (badge) => `
    <header class="nv-page-head">
      <div class="nv-page-title">${BackButton.render('payments')}<div><h1>Nạp tiền điện thoại</h1></div></div>
      ${badge ? '<div class="nv-page-actions"><span data-simulation-badge class="nv-status" data-tone="note" title="Dữ liệu mô phỏng, không phải tiền thật">Mô phỏng</span></div>' : ''}
    </header>`,

  render: (container) => {
    if (!TopupPage._isDemoSession()) {
      container.innerHTML = `
        <div class="nv nv-page">
          ${TopupPage._head(false)}
          <div class="nv-blank" id="topup-unavailable-notice">
            <span class="nv-ring">${TopupPage._icon('info')}</span>
            <b>Nạp tiền điện thoại chưa hỗ trợ giao dịch thật</b>
            <p>Phần này mới chỉ chạy trong bản Demo. Nếu cần nhận tiền qua ngân hàng, bạn dùng trang Thu tiền VietQR.</p>
            <button type="button" id="btn-goto-collect-topup" class="nv-btn nv-btn-main" onclick="router.navigate('collect')">${TopupPage._icon('store')}<span>Mở trang Thu tiền VietQR</span></button>
          </div>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    container.innerHTML = `
      <div class="nv nv-page nv-page-narrow">
        ${TopupPage._head(true)}
        <form id="topup-form" class="nv-form">
          <div class="nv-f">
            <label for="topup-phone-input">Số điện thoại</label>
            <div class="nv-input-box"><input type="tel" inputmode="tel" id="topup-phone-input" value="${TopupPage._phone(auth.getUser()?.phone)}" placeholder="Ví dụ: 0912345678" required maxlength="32" autocomplete="tel" aria-describedby="topup-phone-input-error"></div>
            <p class="nv-f-error" id="topup-phone-input-error" role="alert" hidden></p>
          </div>
          <div>
            <span class="nv-label" id="topup-label">Mệnh giá</span>
            <div class="pay-choices" id="topup-options" role="group" aria-labelledby="topup-label">
              ${[50, 100, 200, 300, 500].map((val, idx) => `<button type="button" class="topup-item pay-choice ${idx === 1 ? 'active' : ''}" data-amount="${val}" aria-pressed="${idx === 1}">${val}.000 ₫</button>`).join('')}
            </div>
          </div>
          <div id="topup-problem"></div>
          <button id="btn-submit-topup" type="button" class="nv-btn nv-btn-main nv-btn-block"><span>Nạp 100.000 ₫</span></button>
          <p class="nv-f-help">Đây là giao dịch mô phỏng để dùng thử, không trừ tiền trong tài khoản thật.</p>
        </form>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    TopupPage.bindEvents();
  },

  _phoneError: (message) => {
    const line = document.getElementById('topup-phone-input-error');
    if (!line) return;
    line.textContent = message;
    line.hidden = !message;
  },

  bindEvents: () => {
    const btnSubmit = document.getElementById('btn-submit-topup');
    if (!btnSubmit) return;
    const chosen = () => document.querySelector('.topup-item.active')?.getAttribute('data-amount') || '100';
    const label = () => `<span>Nạp ${chosen()}.000 ₫</span>`;

    const options = document.querySelectorAll('.topup-item');
    options.forEach((opt) => opt.addEventListener('click', () => {
      options.forEach((o) => {
        o.classList.toggle('active', o === opt);
        o.setAttribute('aria-pressed', String(o === opt));
      });
      btnSubmit.innerHTML = label();
    }));

    const phoneInput = document.getElementById('topup-phone-input');
    phoneInput?.addEventListener('input', () => TopupPage._phoneError(''));

    const handleSubmit = async () => {
      if (btnSubmit.disabled) return;
      const typed = String(phoneInput?.value || '').trim();
      const phoneNumber = TopupPage._phone(typed);
      if (!phoneNumber) {
        TopupPage._phoneError(typed ? 'Số điện thoại chưa đúng. Nhập số di động 10 chữ số, bắt đầu bằng 0.' : 'Nhập số điện thoại cần nạp.');
        phoneInput?.focus();
        return;
      }

      const amount = chosen();
      const problem = document.getElementById('topup-problem');
      if (problem) problem.innerHTML = '';
      btnSubmit.disabled = true;
      btnSubmit.innerHTML = `${TopupPage._icon('loader', 'nv-spin')}<span>Đang nạp…</span>`;
      if (window.lucide) lucide.createIcons();

      try {
        if (state.accounts.length === 0) {
          state.accounts = await api.accounts.list();
        }

        const sourceAccount = state.accounts.find((acc) => acc.currency === 'VND') || state.accounts[0];
        if (!sourceAccount?.id) {
          throw new Error('Không tìm thấy tài khoản nguồn để nạp tiền');
        }

        await api.topup.create({
          phoneNumber,
          amount: parseInt(amount, 10) * 1000,
          accountId: sourceAccount.id,
          provider: 'mobile'
        });

        Modal.open(`<div class="nv nv-dialog">
          <div class="nv-dialog-head"><h2>Đã nạp tiền (mô phỏng)</h2>
            <button type="button" class="nv-tool" data-do="close" aria-label="Đóng">${TopupPage._icon('x')}</button></div>
          <div class="nv-dialog-body">
            <span class="nv-amount nv-amount-md">${amount}.000 ₫</span>
            <dl class="nv-facts"><div><dt>Số điện thoại</dt><dd>${TopupPage._esc(phoneNumber)}</dd></div></dl>
            <p class="nv-muted">Đã ghi nhận nạp mô phỏng, không có tiền thật bị trừ.</p>
          </div>
          <div class="nv-dialog-foot">
            <button type="button" class="nv-btn" data-do="close"><span>Đóng</span></button>
            <button type="button" class="nv-btn nv-btn-main" onclick="Modal.close(); router.navigate('dashboard');"><span>Về trang chủ</span></button>
          </div>
        </div>`);
      } catch (error) {
        if (problem) problem.innerHTML = UI.notice(UI.errorText(error, 'Không thể thực hiện nạp tiền lúc này.'), { tone: 'bad', title: 'Chưa nạp được' });
      } finally {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = label();
      }
    };

    document.getElementById('topup-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSubmit();
    });
    btnSubmit.addEventListener('click', handleSubmit);
  }
};
