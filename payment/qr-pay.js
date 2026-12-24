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

  /** The checksum of a VietQR text: tag 63 at the end, CRC-16/CCITT-FALSE over everything before its value. */
  _isWhole: (text) => {
    if (text.slice(-8, -4) !== '6304') return false;
    let crc = 0xffff;
    new TextEncoder().encode(text.slice(0, -4)).forEach((byte) => {
      crc ^= byte << 8;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    });
    return crc === parseInt(text.slice(-4), 16);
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

  /**
   * What a code asks for: { to } a transfer to a NeoViet customer, { amount, account } a VietQR payment, { problem } nothing that can
   * be used here, null any other text, such as an order number. Only a personal code of this very site is followed.
   */
  understand: (text) => {
    if (text.startsWith('000201')) {
      return QRPayPage._isWhole(text) ? QRPayPage.readCode(text) : { problem: 'Mã VietQR này bị hỏng hoặc thiếu nội dung. Bạn xin lại mã khác.' };
    }
    if (!text.includes('://')) return null;
    let link = null;
    try { link = new URL(text); } catch { /* not a link after all */ }
    const [route, query = ''] = link?.origin === window.location.origin ? link.hash.split('?') : [];
    const to = route === '#/transfer' && new URLSearchParams(query).get('to');
    if (to && /^[\w.-]{1,64}$/.test(to)) return { to };
    return { problem: 'Mã này chứa một liên kết, không phải mã trả tiền. NeoViet 360 không mở liên kết đó.' };
  },

  /** Uses a scanned code. Returns why not when it cannot, or ''. */
  _take: (scanned) => {
    const text = scanned.trim();
    const code = QRPayPage.understand(text);
    if (!code) return 'Đây không phải mã VietQR hay mã nhận tiền của NeoViet 360.';
    if (code.problem) return code.problem;
    Modal.close();
    if (code.to) {
      router.navigate('transfer', { query: `to=${encodeURIComponent(code.to)}` });
      return '';
    }
    const data = document.getElementById('qr-data-input');
    data.value = text;
    data.dispatchEvent(new Event('input', { bubbles: true }));
    const empty = ['qr-amount-input', 'qr-merchant-name'].find((id) => !document.getElementById(id).value);
    const next = document.getElementById(empty || 'btn-qr-submit');
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: 'nearest' });
    Toast.success('Đã đọc mã QR. Bạn kiểm tra rồi bấm Thanh toán.');
    return '';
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
          <div class="nv-btns pay-scan-ways">
            ${UI.button('Quét bằng camera', { kind: 'main', icon: 'camera', id: 'btn-qr-camera', attrs: 'aria-haspopup="dialog"' })}
            ${UI.button('Chọn ảnh có mã QR', { icon: 'image', id: 'btn-qr-picture' })}
          </div>
          <input type="file" id="qr-picture-input" accept="image/*" aria-label="Ảnh có mã QR" hidden>
          <div id="qr-scan-problem" role="alert"></div>
          <h3 class="nv-h3 pay-by-text">Hoặc nhập nội dung mã</h3>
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
            ${UI.button('Thanh toán', { type: 'submit', id: 'btn-qr-submit', block: true })}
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
    // A VietQR text says who gets how much. What the code before it filled in goes away; what the customer typed stays.
    const dataInput = document.getElementById('qr-data-input');
    const nameInput = document.getElementById('qr-merchant-name');
    let filled = { amount: 0, name: '' };
    dataInput.addEventListener('input', () => {
      const code = QRPayPage.understand(dataInput.value.trim());
      const next = { amount: code?.amount || 0, name: code?.account ? `Tài khoản ${code.account}` : '' };
      if (next.amount || (filled.amount && MoneyInput.read(amountInput) === filled.amount)) MoneyInput.set(amountInput, next.amount || '');
      if (next.name || (filled.name && nameInput.value === filled.name)) nameInput.value = next.name;
      ['qr-amount-input', 'qr-merchant-name'].forEach((id) => UI.fieldError(id));
      filled = next;
    });
    dataInput.addEventListener('change', () => UI.fieldError('qr-data-input', QRPayPage.understand(dataInput.value.trim())?.problem));

    const pictureInput = document.getElementById('qr-picture-input');
    const pictureButton = document.getElementById('btn-qr-picture');
    const scanProblem = document.getElementById('qr-scan-problem');
    const showProblem = (text) => { scanProblem.innerHTML = text ? UI.notice(text, { tone: 'warn' }) : ''; };
    const pickPicture = () => {
      showProblem('');
      pictureInput.click();
    };
    pictureButton.addEventListener('click', pickPicture);
    document.getElementById('btn-qr-camera').addEventListener('click', () => {
      showProblem('');
      QRScan.camera({ onText: QRPayPage._take, onPicture: pickPicture });
    });
    pictureInput.addEventListener('change', async () => {
      const [file] = pictureInput.files;
      pictureInput.value = ''; // the same picture can be chosen again
      if (!file) return;
      const ready = UI.busy(pictureButton, 'Đang đọc ảnh…');
      let problem = '';
      try {
        const text = await QRScan.picture(file);
        if (pictureButton.isConnected) problem = QRPayPage._take(text);
      } catch (error) {
        problem = error.message;
      }
      ready();
      showProblem(problem);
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
      const code = QRPayPage.understand(qrData);
      // The personal code of a NeoViet customer: that is a transfer, with the recipient checked and the password asked.
      if (code?.to) {
        router.navigate('transfer', { query: `to=${encodeURIComponent(code.to)}${amount ? `&amount=${amount}` : ''}` });
        return;
      }

      const payer = state.payAccount() || QRPayPage._account();
      const errors = {
        'qr-amount-input': amount < QRPayPage.MIN ? `Nhập từ ${UI.money(QRPayPage.MIN)} trở lên.`
          : amount > Number(payer?.balance ?? amount) ? `Số dư không đủ. Tài khoản còn ${UI.money(payer.balance)}.` : '',
        'qr-merchant-name': merchantName ? '' : 'Nhập tên người nhận.',
        'qr-data-input': qrData ? code?.problem : 'Nhập nội dung mã QR.'
      };
      Object.entries(errors).forEach(([id, message]) => UI.fieldError(id, message));
      const wrong = Object.keys(errors).find((id) => errors[id]);
      if (wrong) {
        document.getElementById(wrong).focus();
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
