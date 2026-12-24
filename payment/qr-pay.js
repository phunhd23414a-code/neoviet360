// neoviet360/payment/qr-pay.js
const QRPayPage = {
  MIN: 1000,

  /** The account a personal code pays into: the default đồng account. */
  _account: () => {
    const vnd = (state.accounts || []).filter((a) => a.currency === 'VND' && a.accountNumber);
    return vnd.find((a) => a.isDefault) || vnd[0];
  },

  /** Opens the transfer page of this app with the account filled in; '' without an account. */
  _link: () => {
    const account = QRPayPage._account();
    return account ? `${window.location.origin}${window.location.pathname}#/transfer?to=${encodeURIComponent(account.accountNumber)}` : '';
  },

  /** The amount and the receiving account inside a VietQR text; null for anything else. */
  readCode: (text) => {
    if (!text.startsWith('000201')) return null;
    const fields = (part = '') => {
      const out = {};
      for (let i = 0; i + 4 <= part.length;) {
        const length = Number(part.slice(i + 2, i + 4));
        if (!Number.isInteger(length)) break;
        out[part.slice(i, i + 2)] = part.slice(i + 4, i + 4 + length);
        i += 4 + length;
      }
      return out;
    };
    const root = fields(text);
    return { amount: Number(root['54']) || 0, account: fields(fields(root['38'])['01'])['01'] || '' };
  },

  render: (container) => {
    const live = state.isLiveSession();
    const source = state.payAccount();
    const mine = QRPayPage._account();
    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Thanh toán QR', back: 'payments', actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge' }) })}
      <div class="nv-split">
        <section class="pay-form" aria-label="Trả tiền theo mã QR">
          <div class="nv-section-head"><h2>Trả tiền theo mã QR</h2></div>
          <form id="qr-pay-form" class="nv-form" novalidate>
            <div class="nv-f">
              <label for="qr-amount-input">Số tiền</label>
              <div class="nv-input-box"><input type="number" inputmode="numeric" id="qr-amount-input" class="nv-input-money" data-money="" min="1000" required placeholder="0" autocomplete="off" aria-describedby="qr-amount-input-help qr-amount-input-error"><span class="nv-input-unit" aria-hidden="true">₫</span></div>
              <p class="nv-f-help" id="qr-amount-input-help">Tối thiểu 1.000 ₫</p>
              <p class="nv-f-error" id="qr-amount-input-error" role="alert" hidden></p>
            </div>
            ${UI.field({ id: 'qr-merchant-name', label: 'Người nhận', required: true, attrs: 'maxlength="160" placeholder="Ví dụ: Cửa hàng VietQR"' })}
            ${UI.field({ id: 'qr-data-input', label: 'Nội dung mã QR', required: true, help: 'Dán chuỗi VietQR hoặc mã đơn hàng', attrs: 'maxlength="1024"' })}
            <button type="button" class="nv-link" id="btn-qr-sample">Chưa có mã? Điền mã mẫu</button>
            ${UI.button('Thanh toán', { kind: 'main', type: 'submit', id: 'btn-qr-submit', block: true })}
          </form>
          <p class="nv-f-help">${live && source ? `Trả từ ${UI.esc(source.name)}, số dư ${UI.money(source.balance)}. Đây là tiền mô phỏng, tối đa 5 triệu đồng mỗi lần.` : 'Đây là luồng mô phỏng, không trừ tiền trong tài khoản thật.'}</p>
        </section>
        <section class="pay-mine" aria-label="Mã nhận tiền cá nhân">
          <div class="nv-section-head"><h2>Mã nhận tiền cá nhân</h2></div>
          <div class="pay-mine-qr" id="qrcode-display" role="img" aria-label="Mã QR nhận tiền của bạn"></div>
          ${mine ? `<b class="nv-h3">${UI.esc(mine.accountNumber)}</b><p>${UI.esc(mine.name)}. Người có tài khoản NeoViet 360 quét mã là mở trang chuyển tiền cho bạn.</p>` : ''}
          <p class="nv-muted">Bán hàng và cần biết khách đã trả đủ chưa? Dùng trang Thu tiền.</p>
          ${UI.button('Thu tiền cửa hàng', { go: 'collect', icon: 'store' })}
        </section>
      </div>
    `);
    QRPayPage.generateQR();
    QRPayPage.bindEvents();
  },

  bindEvents: () => {
    const amountInput = document.getElementById('qr-amount-input');
    ['qr-amount-input', 'qr-merchant-name', 'qr-data-input'].forEach((id) =>
      document.getElementById(id).addEventListener('input', () => UI.fieldError(id)));
    // A pasted VietQR text says who gets how much.
    document.getElementById('qr-data-input').addEventListener('input', (e) => {
      const code = QRPayPage.readCode(e.target.value.trim());
      if (code?.amount) MoneyInput.set(amountInput, code.amount);
      if (code?.account) document.getElementById('qr-merchant-name').value = `Tài khoản ${code.account}`;
    });

    document.getElementById('btn-qr-sample').addEventListener('click', () => {
      document.getElementById('qr-merchant-name').value = 'Cửa hàng VietQR';
      document.getElementById('qr-data-input').value = 'DONHANG-MAU-001';
      ['qr-merchant-name', 'qr-data-input'].forEach((id) => UI.fieldError(id));
      if (!MoneyInput.read(amountInput)) MoneyInput.set(amountInput, 50000);
    });

    document.getElementById('qr-pay-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = MoneyInput.read(amountInput);
      const merchantName = document.getElementById('qr-merchant-name').value.trim();
      const qrData = document.getElementById('qr-data-input').value.trim();

      const payer = state.payAccount() || QRPayPage._account();
      const errors = {
        'qr-amount-input': amount < QRPayPage.MIN ? `Nhập từ ${UI.money(QRPayPage.MIN)} trở lên.`
          : amount > Number(payer?.balance ?? amount) ? `Số dư không đủ. Tài khoản còn ${UI.money(payer.balance)}.` : '',
        'qr-merchant-name': merchantName ? '' : 'Nhập tên người nhận.',
        'qr-data-input': qrData ? '' : 'Nhập nội dung mã QR.'
      };
      Object.entries(errors).forEach(([id, message]) => UI.fieldError(id, message));
      const wrong = Object.keys(errors).find((id) => errors[id]);
      if (wrong) {
        document.getElementById(wrong).focus();
        return;
      }
      // The personal code of a NeoViet customer: that is a transfer, with the recipient checked and the password asked.
      const to = qrData.match(/#\/transfer\?to=([\w.%-]+)$/)?.[1];
      if (to) {
        router.navigate('transfer', { query: `to=${to}&amount=${amount}` });
        return;
      }

      const live = state.isLiveSession();
      const paid = await UI.confirmPay({
        amount,
        facts: [['Người nhận', merchantName], ['Nội dung', qrData.length > 60 ? `${qrData.slice(0, 57)}…` : qrData], live && payer && ['Trả từ', payer.name]],
        failed: 'Không thể xử lý giao dịch QR lúc này.',
        pay: () => api.qrpay.create({ amount, qrData, merchantName, accountId: state.payAccount()?.id || 'acc-main-001' })
      });
      if (!paid) return; // went back, or signed out meanwhile
      await state.refreshMoney();
      // The form behind starts empty again, with the new balance.
      if (state.currentPage === 'qr-pay') QRPayPage.render(document.getElementById('main-content'));
      UI.dialog({
        title: live ? 'Đã trả tiền (mô phỏng)' : 'Đã ghi nhận (mô phỏng)',
        body: `${UI.amount(amount, { size: 'md' })}
          ${UI.facts([['Người nhận', merchantName], live && ['Số dư còn lại', UI.money(paid.balance)]])}
          ${UI.notice(live ? 'Tiền mô phỏng đã trừ vào số dư. Khoản này có trong Lịch sử.' : 'Đây là giao dịch mô phỏng, không trừ số dư tài khoản thật.')}`,
        actions: `${UI.button('Đóng', { attrs: 'data-do="close"' })}${UI.button('Về trang chủ', { kind: 'main', attrs: 'onclick="Modal.close(); router.navigate(\'dashboard\')"' })}`
      });
    });
  },

  generateQR: () => {
    const box = document.getElementById('qrcode-display');
    if (!box) return;
    if (!QRPayPage._link()) {
      box.innerHTML = '<p class="nv-muted">Chưa có tài khoản tiền đồng để nhận tiền.</p>';
      return;
    }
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
