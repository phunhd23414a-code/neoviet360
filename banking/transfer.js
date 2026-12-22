// neoviet360/banking/transfer.js
// Send money in two steps: who and how much, then check the details and enter the password.
const TransferPage = {
  // Danh bạ thụ hưởng gợi ý
  CONTACTS: [
    { id: 'c1', name: 'Mẹ', account: '0011002233445', bank: 'Vietcombank' },
    { id: 'c2', name: 'Tech Co.', account: '1903123456789', bank: 'Techcombank' },
    { id: 'c3', name: 'Chủ nhà trọ', account: '1012345678', bank: 'SHB' },
    { id: 'c4', name: 'Em gái', account: '987654321', bank: 'MBBank' },
    { id: 'c5', name: 'Đóng học phí', account: '0909090909', bank: 'BIDV' }
  ],
  MIN: 1000,

  // The transfer API answers these in English.
  SERVER_TEXT: {
    'Insufficient balance': 'Số dư không đủ để thực hiện giao dịch này.',
    'Source account not found': 'Không tìm thấy tài khoản nguồn.',
    'Destination account not found': 'Không tìm thấy tài khoản nhận. Bạn kiểm tra lại số tài khoản.',
    'Cannot transfer to the same account': 'Tài khoản nhận trùng với tài khoản nguồn.'
  },

  _sourceOptions: (accounts) =>
    accounts.map((a) => `<option value="${UI.esc(a.id)}">${UI.esc(a.name)} - ${UI.money(a.balance, a.currency)}</option>`).join(''),

  _vndAccounts: () => state.accounts.filter((a) => a.currency === 'VND'),

  /** What to say above the form when the source accounts are missing or may be old. */
  _accountsProblem: (accounts) => {
    if (state.loadError.accounts && (state.isLiveSession() || !accounts.length)) {
      return UI.problem(accounts.length ? 'Số dư này có thể chưa phải mới nhất.' : 'Chưa tải được tài khoản của bạn, nên chưa thể chuyển tiền.', { retryId: 'btn-transfer-retry' });
    }
    return accounts.length ? '' : UI.notice('Bạn chưa có tài khoản VND nào để chuyển tiền.', { tone: 'warn' });
  },

  render: async (container) => {
    const page = state.currentPage;
    container.innerHTML = UI.page(`${UI.pageHead({ title: 'Chuyển tiền', back: 'dashboard' })}${UI.loading(4, 'Đang tải tài khoản')}`, { narrow: true });
    await state.ensureAccounts();
    if (state.currentPage !== page) return; // đã chuyển trang (hoặc hết phiên) trong lúc chờ
    const accounts = TransferPage._vndAccounts();
    const currentUser = window.auth?.getUser?.() || null;
    const isOAuthWithoutPassword = Boolean(
      currentUser &&
      (currentUser.hasPassword === false ||
        (currentUser.provider && currentUser.provider !== 'LOCAL' && currentUser.hasPassword !== true))
    );

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Chuyển tiền', back: 'dashboard' })}

      <div id="step-form">
        <div id="tf-accounts-problem">${TransferPage._accountsProblem(accounts)}</div>
        <section class="mt-3" aria-label="Người nhận đã lưu">
          <h2 class="nv-h3 mb-1">Người nhận đã lưu</h2>
          <ul class="nv-people">${TransferPage.CONTACTS.map((c) => `
            <li><button type="button" class="nv-person" data-contact="${UI.esc(c.id)}" aria-pressed="false" title="${UI.esc(`${c.name}, ${c.bank} ${c.account}`)}">${UI.avatar(c.name)}<span>${UI.esc(c.name)}</span></button></li>`).join('')}
          </ul>
        </section>

        <form id="transfer-form" class="nv-form mt-5" novalidate>
          <div>
            ${UI.field({ id: 'tf-target', label: 'Số tài khoản hoặc số thẻ người nhận', placeholder: 'Nhập số tài khoản hoặc tên người dùng', required: true, attrs: 'maxlength="64" autocomplete="off"' })}
            <p id="tf-target-name" class="hidden mt-2 font-semibold text-status-success" role="status"></p>
          </div>
          ${UI.field({ id: 'tf-amount', label: 'Số tiền', type: 'number', money: true, placeholder: '0', suffix: '<span>₫</span>', help: `Tối thiểu ${UI.money(TransferPage.MIN)}`, required: true, attrs: 'min="1000" inputmode="numeric"' })}
          ${UI.field({ id: 'tf-source', label: 'Từ tài khoản', type: 'select' })}
          ${UI.field({ id: 'tf-note', label: 'Nội dung chuyển khoản', value: `${currentUser?.fullName || 'Khach hang'} chuyen tien`, required: true, attrs: 'maxlength="500"' })}
          ${UI.button('Tiếp tục', { kind: 'main', type: 'submit', block: true })}
        </form>
      </div>

      <section id="step-confirm" class="hidden" aria-labelledby="tf-confirm-title">
        <h2 class="nv-h2 mb-3" id="tf-confirm-title" tabindex="-1">Kiểm tra rồi chuyển</h2>
        <div class="nv-mint">
          <div class="nv-fig-head">Số tiền chuyển</div>
          <div class="nv-fit"><span id="conf-amount" class="nv-amount nv-amount-lg"></span></div>
        </div>
        <div class="my-3">${UI.facts([
          ['Người nhận', { html: '<b id="conf-target-name"></b>' }],
          ['Tài khoản nhận', { html: '<b id="conf-target"></b>' }],
          ['Từ tài khoản', { html: '<span id="conf-source"></span>' }],
          ['Phí giao dịch', 'Miễn phí'],
          ['Nội dung', { html: '<span id="conf-note"></span>' }]
        ])}</div>

        <div class="nv-form">
          <div id="tf-password-confirm-group" class="nv-f ${isOAuthWithoutPassword ? 'hidden' : ''}">
            <label for="tf-confirm-password">Mật khẩu đăng nhập</label>
            <div class="nv-input-box">${UI.icon('lock')}<input type="password" id="tf-confirm-password" autocomplete="current-password" placeholder="Nhập mật khẩu để xác nhận" aria-describedby="confirm-password-error"></div>
            <p id="confirm-password-error" class="nv-f-error hidden" role="alert"></p>
          </div>
          ${isOAuthWithoutPassword ? UI.notice('Bạn đăng nhập bằng Google hoặc Zalo nên không cần nhập mật khẩu. Bấm “Chuyển tiền” để thực hiện giao dịch.') : ''}
          <div id="tf-error" class="hidden"></div>
          <div class="nv-btns">
            ${UI.button('Quay lại sửa', { id: 'btn-back-confirm' })}
            ${UI.button('Chuyển tiền', { kind: 'main', id: 'btn-submit-confirm' })}
          </div>
        </div>
      </section>
    `, { narrow: true });

    TransferPage.bindEvents(accounts, { requiresPasswordConfirm: !isOAuthWithoutPassword });
  },

  /** The words for a failed transfer. sent: the request to move money left this browser, so without an answer the result is unknown. */
  _failure: (error, sent) => {
    const text = TransferPage.SERVER_TEXT[error.message] || UI.errorText(error, 'Không thể thực hiện chuyển tiền. Vui lòng thử lại.');
    if (sent && (error.isNetworkError || !error.status || error.status === 504)) {
      return UI.notice(text, {
        tone: 'warn',
        title: 'Chưa rõ giao dịch đã xong hay chưa',
        body: '<p class="mt-2">Bạn xem số dư và lịch sử trước. Nếu bấm “Chuyển tiền” lại mà không sửa gì, giao dịch này chỉ được thực hiện một lần.</p>'
      });
    }
    return UI.notice(text, { tone: 'bad', title: 'Giao dịch chưa thực hiện được' });
  },

  /** Shown over the home page after the transfer. A demo server answers without moving money, and says so. */
  _receipt: (transferData, result) => {
    const demo = result.mode === 'demo' || !state.isLiveSession();
    UI.dialog({
      title: 'Đã chuyển tiền',
      body: `<p class="nv-tx-amount">${UI.money(transferData.amount)}</p>
        <p class="flex items-center gap-2 mt-1 mb-2">${UI.status('Thành công', 'ok', { icon: 'check' })}${demo ? UI.simulated() : ''}</p>
        ${UI.facts([
          ['Người nhận', transferData.merchantName],
          ['Tài khoản nhận', transferData.targetStr],
          ['Từ tài khoản', transferData.sourceAcc.name],
          ['Nội dung', transferData.note],
          result.id && ['Mã giao dịch', result.id]
        ])}
        ${demo ? `<div class="mt-3">${UI.notice('Đây là giao dịch mô phỏng. Số dư và lịch sử của bạn không thay đổi.')}</div>` : ''}`,
      actions: UI.button('Xong', { kind: 'main', attrs: 'data-do="close"' })
    });
  },

  bindEvents: (accounts, { requiresPasswordConfirm = true } = {}) => {
    const byId = (id) => document.getElementById(id);
    const stepForm = byId('step-form');
    const stepConfirm = byId('step-confirm');
    const target = byId('tf-target');
    const targetNameEl = byId('tf-target-name');
    const amountInput = byId('tf-amount');
    const source = byId('tf-source');
    const people = [...document.querySelectorAll('.nv-person')];

    let transferData = {};
    let transferIdempotencyKey = null;
    let transferFingerprint = null;

    const passwordError = (message = '') => {
      const line = byId('confirm-password-error');
      line.textContent = message;
      line.classList.toggle('hidden', !message);
      byId('tf-password-confirm-group').classList.toggle('nv-f-bad', Boolean(message));
    };
    const clearFailure = () => {
      byId('tf-error').classList.add('hidden');
      byId('tf-error').innerHTML = '';
    };

    const showBalance = () => {
      const acc = accounts.find((a) => a.id === source.value);
      byId('tf-source-help').hidden = !acc;
      byId('tf-source-help').textContent = acc ? `Số dư: ${UI.money(acc.balance, acc.currency)}` : '';
    };
    const showAccounts = () => {
      source.innerHTML = TransferPage._sourceOptions(accounts);
      byId('tf-accounts-problem').innerHTML = TransferPage._accountsProblem(accounts);
      showBalance();
      byId('btn-transfer-retry')?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        e.currentTarget.textContent = 'Đang tải…';
        const chosen = source.value;
        await state.ensureAccounts();
        if (!source.isConnected) return; // đã rời trang trong lúc chờ
        accounts.splice(0, accounts.length, ...TransferPage._vndAccounts());
        showAccounts(); // everything typed so far stays
        if (accounts.some((a) => a.id === chosen)) source.value = chosen;
        if (accounts.length) UI.fieldError('tf-source');
        showBalance();
      });
    };
    showAccounts();
    source.addEventListener('change', () => {
      showBalance();
      UI.fieldError('tf-source');
      UI.fieldError('tf-amount');
    });

    people.forEach((button) => button.addEventListener('click', () => {
      const contact = TransferPage.CONTACTS.find((c) => c.id === button.dataset.contact);
      target.value = contact.account;
      targetNameEl.textContent = `Người nhận: ${contact.name} - ${contact.bank}`;
      targetNameEl.classList.remove('hidden');
      people.forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      UI.fieldError('tf-target');
    }));
    // Another number is another person: do not keep the name of the saved one.
    target.addEventListener('input', () => {
      targetNameEl.classList.add('hidden');
      people.forEach((b) => b.setAttribute('aria-pressed', 'false'));
      UI.fieldError('tf-target');
    });
    // The typed number has no separators, so the line under it says the amount again.
    amountInput.addEventListener('input', () => {
      const amount = parseFloat(amountInput.value) || 0;
      byId('tf-amount-help').textContent = amount >= TransferPage.MIN ? UI.money(amount) : `Tối thiểu ${UI.money(TransferPage.MIN)}`;
      UI.fieldError('tf-amount');
    });
    byId('tf-note').addEventListener('input', () => UI.fieldError('tf-note'));

    byId('transfer-form').addEventListener('submit', (e) => {
      e.preventDefault();

      const sourceId = source.value;
      const amount = parseFloat(amountInput.value);
      const targetStr = target.value.trim();
      const note = byId('tf-note').value.trim();
      const sourceAcc = accounts.find(a => a.id === sourceId);

      const errors = [
        ['tf-target', targetStr ? '' : 'Nhập số tài khoản hoặc số thẻ người nhận.'],
        ['tf-amount', !(amount >= TransferPage.MIN) ? `Nhập từ ${UI.money(TransferPage.MIN)} trở lên.`
          : !Number.isInteger(amount) ? 'Nhập số tiền chẵn, không có phần lẻ.'
            : sourceAcc && sourceAcc.balance < amount ? `Số dư không đủ. Tài khoản này còn ${UI.money(sourceAcc.balance)}.` : ''],
        ['tf-source', sourceAcc ? '' : 'Chưa tải được tài khoản nguồn. Bạn thử tải lại rồi chuyển tiền.'],
        ['tf-note', note ? '' : 'Nhập nội dung chuyển khoản.']
      ];
      errors.forEach(([id, message]) => UI.fieldError(id, message));
      const first = errors.find(([, message]) => message);
      if (first) {
        byId(first[0]).focus();
        return;
      }

      const targetDisplayName = targetNameEl.classList.contains('hidden') ? 'Người nhận chưa xác định' : targetNameEl.textContent.replace('Người nhận: ', '');

      transferData = {
        sourceId: sourceId,
        sourceAcc: sourceAcc,
        targetStr: targetStr,
        merchantName: targetDisplayName,
        amount: amount,
        note: note
      };
      // Sửa lại rồi gửi đúng giao dịch cũ (ví dụ sau khi quá thời gian chờ) phải dùng lại khóa cũ,
      // nếu không máy chủ sẽ chuyển tiền hai lần. Chỉ giao dịch có nội dung khác mới có khóa mới.
      const fingerprint = JSON.stringify([sourceId, targetStr, amount, transferData.note]);
      if (fingerprint !== transferFingerprint) {
        transferFingerprint = fingerprint;
        transferIdempotencyKey =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `tf-${Date.now()}`;
      }

      const confAmount = byId('conf-amount');
      confAmount.textContent = UI.money(transferData.amount);
      confAmount.style.setProperty('--len', confAmount.textContent.length);
      byId('conf-target').textContent = transferData.targetStr;
      byId('conf-target-name').textContent = transferData.merchantName;
      byId('conf-source').textContent = sourceAcc.name;
      byId('conf-note').textContent = transferData.note;
      const pwInput = byId('tf-confirm-password');
      if (pwInput) pwInput.value = '';
      passwordError();
      clearFailure();

      stepForm.classList.add('hidden');
      stepConfirm.classList.remove('hidden');
      window.scrollTo(0, 0);
      (requiresPasswordConfirm && pwInput ? pwInput : byId('tf-confirm-title')).focus({ preventScroll: true });
    });

    byId('btn-back-confirm').addEventListener('click', () => {
      stepConfirm.classList.add('hidden');
      stepForm.classList.remove('hidden');
      window.scrollTo(0, 0);
      amountInput.focus({ preventScroll: true });
    });

    byId('tf-confirm-password').addEventListener('input', () => passwordError());
    byId('tf-confirm-password').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') byId('btn-submit-confirm').click(); // does nothing while the button is disabled
    });

    byId('btn-submit-confirm').addEventListener('click', async () => {
      const passwordInput = byId('tf-confirm-password');
      const btnConfirm = byId('btn-submit-confirm');
      const btnBack = byId('btn-back-confirm');
      const password = passwordInput ? passwordInput.value : '';

      if (requiresPasswordConfirm && !password) {
        passwordError('Vui lòng nhập mật khẩu đăng nhập để xác nhận giao dịch.');
        passwordInput?.focus();
        return;
      }
      passwordError();
      clearFailure();

      const ready = UI.busy(btnConfirm, 'Đang gửi…');
      btnBack.disabled = true;
      let sent = false;
      let result = null;

      try {
        let stepUpToken = null;
        if (requiresPasswordConfirm) {
          const verifyRes = await api.auth.verifyPassword(password);
          stepUpToken = verifyRes?.stepUpToken || null;
        }

        const headers = {};
        if (transferIdempotencyKey) headers['Idempotency-Key'] = transferIdempotencyKey;
        if (stepUpToken) headers['X-Step-Up-Token'] = stepUpToken;

        sent = true;
        result = await api.transfer.execute(
          {
            fromAccountId: transferData.sourceId,
            toAccountNumber: transferData.targetStr,
            amount: transferData.amount,
            description: transferData.note || 'Transfer',
            category: 'TRANSFER'
          },
          { headers }
        );

        if (!result) {
          // HTTP 401: api-adapter đã đăng xuất và trả về null. Tuyệt đối không báo thành công.
          if (!auth.isLoggedIn()) {
            if (window.Toast) Toast.error('Phiên đăng nhập đã hết hạn. Giao dịch chưa được thực hiện.');
            return;
          }
          throw new Error('Máy chủ không xác nhận giao dịch. Vui lòng thử lại.');
        }

        // Trang chủ và lịch sử phải có giao dịch vừa thực hiện
        if (state.isLiveSession()) await Promise.all([state.refreshAccounts(), state.refreshTransactions()]);
        await mockDelay(1200);
        router.navigate('dashboard');
      } catch (error) {
        ready();
        btnBack.disabled = false;

        if ((error.status === 401 || error.status === 403) && requiresPasswordConfirm) {
          passwordError(error.message || 'Mật khẩu xác nhận không chính xác.');
          passwordInput?.focus();
          return;
        }

        byId('tf-error').innerHTML = TransferPage._failure(error, sent);
        byId('tf-error').classList.remove('hidden');
        byId('tf-error').scrollIntoView?.({ block: 'center' });
        return;
      }
      if (state.currentPage === 'dashboard') TransferPage._receipt(transferData, result); // outside the try: the money has moved, nothing here may read as a failure
    });
  }
};
