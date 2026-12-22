// neoviet360/payment/qr-pay.js
const QRPayPage = {
  MIN: 1000,

  _link: () => `https://neoviet360.vn/pay/${auth.getUser()?.id || 'MERCHANT'}`,

  render: (container) => {
    const phone = auth.getUser()?.phone;
    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Thanh toán QR', back: 'payments', actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge' }) })}
      <div class="nv-split">
        <section class="pay-form" aria-label="Trả tiền theo mã QR">
          <div class="nv-section-head"><h2>Trả tiền theo mã QR</h2></div>
          ${state.isLiveSession() ? `<div id="qr-pay-unavailable-notice">${UI.empty('Trả tiền bằng mã QR chưa hỗ trợ giao dịch thật', { icon: 'info', text: 'Phần này mới chỉ chạy trong bản Demo. Mã nhận tiền của bạn vẫn xem được trên trang này.' })}</div>` : `<form id="qr-pay-form" class="nv-form" novalidate>
            <div class="nv-f">
              <label for="qr-amount-input">Số tiền</label>
              <div class="nv-input-box"><input type="number" inputmode="numeric" id="qr-amount-input" class="nv-input-money" data-money="" min="1000" required placeholder="0" autocomplete="off" aria-describedby="qr-amount-input-help qr-amount-input-error"><span class="nv-input-unit" aria-hidden="true">₫</span></div>
              <p class="nv-f-help" id="qr-amount-input-help">Tối thiểu 1.000 ₫</p>
              <p class="nv-f-error" id="qr-amount-input-error" role="alert" hidden></p>
            </div>
            ${UI.field({ id: 'qr-merchant-name', label: 'Người nhận', value: 'Cửa hàng VietQR', required: true, attrs: 'maxlength="160"' })}
            ${UI.field({ id: 'qr-data-input', label: 'Nội dung mã QR', value: QRPayPage._link(), required: true, help: 'Dán chuỗi VietQR hoặc mã đơn hàng', attrs: 'maxlength="1024"' })}
            <div id="qr-problem"></div>
            ${UI.button('Thanh toán', { kind: 'main', type: 'submit', id: 'btn-qr-submit', block: true })}
          </form>
          <p class="nv-f-help">Đây là luồng mô phỏng, không trừ tiền trong tài khoản thật.</p>`}
        </section>
        <section class="pay-mine" aria-label="Mã nhận tiền cá nhân">
          <div class="nv-section-head"><h2>Mã nhận tiền cá nhân</h2></div>
          <div class="pay-mine-qr" id="qrcode-display" role="img" aria-label="Mã QR nhận tiền của bạn"></div>
          ${phone ? `<b class="nv-h3">${UI.esc(phone)}</b>` : ''}
          <p class="nv-muted">Bán hàng và cần biết khách đã trả đủ chưa? Dùng trang Thu tiền.</p>
          ${UI.button('Thu tiền cửa hàng', { go: 'collect', icon: 'store' })}
        </section>
      </div>
    `);
    QRPayPage.generateQR();
    if (!state.isLiveSession()) QRPayPage.bindEvents();
  },

  bindEvents: () => {
    const amountInput = document.getElementById('qr-amount-input');
    ['qr-amount-input', 'qr-merchant-name', 'qr-data-input'].forEach((id) =>
      document.getElementById(id).addEventListener('input', () => UI.fieldError(id)));

    document.getElementById('qr-pay-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = MoneyInput.read(amountInput);
      const merchantName = document.getElementById('qr-merchant-name').value.trim();
      const qrData = document.getElementById('qr-data-input').value.trim();

      const errors = {
        'qr-amount-input': amount < QRPayPage.MIN ? `Nhập từ ${UI.money(QRPayPage.MIN)} trở lên.` : '',
        'qr-merchant-name': merchantName ? '' : 'Nhập tên người nhận.',
        'qr-data-input': qrData ? '' : 'Nhập nội dung mã QR.'
      };
      Object.entries(errors).forEach(([id, message]) => UI.fieldError(id, message));
      const wrong = Object.keys(errors).find((id) => errors[id]);
      if (wrong) {
        document.getElementById(wrong).focus();
        return;
      }

      const problem = document.getElementById('qr-problem');
      problem.replaceChildren();
      const ready = UI.busy(document.getElementById('btn-qr-submit'));
      try {
        await api.qrpay.create({
          amount,
          qrData,
          merchantName: merchantName || 'VietQR NeoViet',
          accountId: state.accounts?.[0]?.id || 'acc-main-001'
        });
        UI.dialog({
          title: 'Đã ghi nhận (mô phỏng)',
          body: `${UI.amount(amount, { size: 'md' })}
            ${UI.facts([['Người nhận', merchantName]])}
            ${UI.notice('Đây là giao dịch mô phỏng, không trừ số dư tài khoản thật.')}`,
          actions: `${UI.button('Đóng', { attrs: 'data-do="close"' })}${UI.button('Về trang chủ', { kind: 'main', attrs: 'onclick="Modal.close(); router.navigate(\'dashboard\')"' })}`
        });
      } catch (error) {
        problem.innerHTML = UI.notice(UI.errorText(error, 'Không thể xử lý giao dịch QR lúc này.'), { tone: 'bad', title: 'Chưa thanh toán được' });
      }
      ready();
    });
  },

  generateQR: () => {
    const box = document.getElementById('qrcode-display');
    if (!box) return;
    if (typeof QRCode === 'undefined') {
      box.innerHTML = '<p class="nv-muted">Chưa vẽ được mã QR. Bạn kiểm tra mạng rồi mở lại trang.</p>';
      return;
    }
    const color = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    new QRCode(box, {
      text: QRPayPage._link(),
      width: 192, height: 192,
      colorDark: color('--nv-ink'),
      colorLight: color('--nv-page'),
      correctLevel: QRCode.CorrectLevel.H
    });
    box.removeAttribute('title'); // the library puts the whole link in a tooltip
  }
};
