// neoviet360/banking/transfer.js
// Send money in two steps: who and how much, then check the details and enter the password.
const TransferPage = {
  MIN: 1000,

  /** { saved, recent }: people of this customer, each { id?, name?, accountNumber, holderName, currency }. failed: could not be loaded. */
  _people: { saved: [], recent: [], failed: false },

  _loadPeople: async () => {
    if (!state.isLiveSession()) {
      const saved = state.demo.recipients || (await api.fetchJSON('./data/recipients.json')) || [];
      return { saved, recent: [], failed: false };
    }
    try {
      const { saved = [], recent = [] } = (await api.transfer.recipients()) || {};
      return { saved, recent, failed: false };
    } catch {
      return { saved: [], recent: [], failed: true };
    }
  },

  _number: (text) => String(text || '').replace(/\s+/g, ''),

  /** Who owns this account number. Throws an Error with words for the field when nobody does, or when it cannot receive đồng. */
  _find: async (number) => {
    const own = state.accounts.find((a) => a.accountNumber === number);
    let found = own && { own: true, accountNumber: number, holderName: own.name, currency: own.currency };
    found ||= [...TransferPage._people.saved, ...TransferPage._people.recent].find((p) => p.accountNumber === number);
    if (!found && !state.isLiveSession()) {
      if (!/^\d{8,16}$/.test(number)) throw new Error('Số tài khoản gồm 8 đến 16 chữ số.');
      found = { accountNumber: number, holderName: 'Khách hàng mẫu', currency: 'VND' };
    }
    if (!found) {
      try {
        found = await api.transfer.lookup(number);
      } catch (error) {
        if (error.status === 400) throw new Error('Số tài khoản chưa đúng. Bạn kiểm tra lại nhé.');
        throw new Error(error.status === 404 || error.status === 429 ? UI.errorText(error) : 'Chưa kiểm tra được người nhận. Bạn thử lại nhé.');
      }
      if (!found) throw new Error('Chưa kiểm tra được người nhận. Bạn thử lại nhé.');
    }
    if (found.currency !== 'VND') {
      throw new Error(own ? `Tài khoản này giữ ${own.currency}. Dùng trang Đổi ngoại tệ để chuyển tiền vào.` : `Tài khoản này chỉ nhận ${found.currency}, chưa nhận được tiền đồng.`);
    }
    return found;
  },

  _nameOf: (person) => (person.own ? `${person.holderName} (tài khoản của bạn)` : person.name && person.name !== person.holderName ? `${person.holderName} (${person.name})` : person.holderName),

  _save: async (accountNumber, name) => {
    const { saved, recent } = TransferPage._people;
    const found = await TransferPage._find(accountNumber);
    if (found.own) throw new Error('Đây là tài khoản của bạn, không cần lưu.');
    const person = state.isLiveSession()
      ? await api.transfer.saveRecipient({ accountNumber, name })
      : { ...found, id: `rec-${accountNumber}`, name };
    if (!person) throw new Error('Chưa lưu được người nhận. Bạn thử lại nhé.');
    TransferPage._people = { saved: [person, ...saved.filter((p) => p.accountNumber !== accountNumber)], recent: recent.filter((p) => p.accountNumber !== accountNumber), failed: false };
    TransferPage._keepDemo();
    return person;
  },

  _remove: async (person) => {
    if (state.isLiveSession()) await api.transfer.deleteRecipient(person.id);
    TransferPage._people.saved = TransferPage._people.saved.filter((p) => p.accountNumber !== person.accountNumber);
    TransferPage._keepDemo();
  },

  _keepDemo: () => {
    if (state.isLiveSession()) return;
    state.demo.recipients = TransferPage._people.saved;
    state.save();
  },

  _sourceOptions: (accounts) =>
    accounts.map((a) => `<option value="${UI.esc(a.id)}">${UI.esc(a.name)} - ${UI.money(a.balance, a.currency)}</option>`).join(''),

  /** The default account first, so it is the one chosen when the page opens. */
  _vndAccounts: () => state.accounts.filter((a) => a.currency === 'VND').sort((a, b) => Boolean(b.isDefault) - Boolean(a.isDefault)),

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
    const [people] = await Promise.all([TransferPage._loadPeople(), state.ensureAccounts()]);
    TransferPage._people = people;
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

      <div id="step-form" class="nv-card">
        <div id="tf-accounts-problem">${TransferPage._accountsProblem(accounts)}</div>
        <div id="tf-people"></div>

        <form id="transfer-form" class="nv-form mt-5" novalidate>
          <div>
            ${UI.field({ id: 'tf-target', label: 'Số tài khoản người nhận', placeholder: 'Nhập số tài khoản', value: router.param('to') || '', help: 'Tài khoản mở tại NeoViet 360. Chưa chuyển được sang ngân hàng khác.', required: true, attrs: 'maxlength="64" inputmode="numeric" autocomplete="off"' })}
            <p id="tf-target-name" class="hidden mt-2 font-semibold nv-in-money" role="status"></p>
            <p id="tf-target-act" class="mt-1"></p>
          </div>
          ${UI.field({ id: 'tf-amount', label: 'Số tiền', money: true, value: router.param('amount') || '', help: `Tối thiểu ${UI.money(TransferPage.MIN)}`, required: true })}
          ${UI.field({ id: 'tf-source', label: 'Từ tài khoản', type: 'select' })}
          ${UI.field({ id: 'tf-note', label: 'Nội dung chuyển khoản', value: `${currentUser?.fullName || currentUser?.name || 'Khách hàng'} chuyển tiền`, required: true, attrs: 'maxlength="500"' })}
          ${UI.button('Tiếp tục', { kind: 'main', type: 'submit', block: true })}
        </form>
      </div>

      <section id="step-confirm" class="hidden" aria-labelledby="tf-confirm-title">
        <h2 class="nv-h2 mb-3" id="tf-confirm-title" tabindex="-1">Kiểm tra rồi chuyển</h2>
        <div class="nv-mint">
          <div class="nv-fig-head">Số tiền chuyển</div>
          <span id="conf-amount" class="nv-amount nv-amount-lg"></span>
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
    const text = UI.errorText(error, 'Không thể thực hiện chuyển tiền. Vui lòng thử lại.');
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
    let recipient = null; // the checked owner of the number in the field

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
      drawPeople();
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
        drawPeople();
      });
    };
    source.addEventListener('change', () => {
      showBalance();
      drawPeople();
      UI.fieldError('tf-source');
      UI.fieldError('tf-amount');
    });

    /** The person of the number in the field, with what can be done with them. */
    const showRecipient = (person) => {
      recipient = person;
      targetNameEl.textContent = person ? `Người nhận: ${TransferPage._nameOf(person)}` : '';
      targetNameEl.classList.toggle('hidden', !person);
      const saved = person && TransferPage._people.saved.find((p) => p.accountNumber === person.accountNumber);
      byId('tf-target-act').innerHTML = !person || person.own ? ''
        : saved ? '<button type="button" class="nv-link" id="tf-remove">Xóa khỏi người nhận đã lưu</button>'
          : '<button type="button" class="nv-link" id="tf-save">Lưu người nhận này</button>';
      byId('tf-save')?.addEventListener('click', () => openSave(person.accountNumber));
      byId('tf-remove')?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await TransferPage._remove(saved);
          Toast.success(`Đã xóa ${saved.name} khỏi người nhận đã lưu`);
        } catch (error) {
          Toast.error(UI.errorText(error, 'Chưa xóa được người nhận. Bạn thử lại nhé.'));
        }
        if (!target.isConnected) return;
        drawPeople();
        showRecipient({ ...person, name: undefined });
        target.focus({ preventScroll: true });
      });
      document.querySelectorAll('.nv-person[data-number]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.number === person?.accountNumber)));
    };

    /** Asks who owns the number in the field and shows the name, or the reason under the field. Returns the person or null. */
    const checkRecipient = async () => {
      const number = TransferPage._number(target.value);
      if (!number) return null;
      if (recipient?.accountNumber === number) return recipient;
      let person = null;
      let problem = '';
      try { person = await TransferPage._find(number); } catch (error) { problem = error.message; }
      if (!target.isConnected || TransferPage._number(target.value) !== number) return null; // changed or left while waiting
      showRecipient(person);
      UI.fieldError('tf-target', problem);
      return person;
    };

    const choose = (number) => {
      target.value = number;
      UI.fieldError('tf-target');
      checkRecipient();
    };

    const openSave = (number = '') => {
      const dialog = UI.dialog({
        title: 'Lưu người nhận',
        body: `<form id="recipient-form" class="nv-form" novalidate>
          ${UI.field({ id: 'rc-number', label: 'Số tài khoản', value: number, help: 'Tài khoản mở tại NeoViet 360.', required: true, attrs: 'maxlength="64" inputmode="numeric" autocomplete="off"' })}
          ${UI.field({ id: 'rc-name', label: 'Tên gợi nhớ', placeholder: 'Ví dụ: Mẹ, Chủ nhà', required: true, attrs: 'maxlength="60" autocomplete="off"' })}
          ${UI.button('Kiểm tra và lưu', { kind: 'main', type: 'submit', block: true })}
        </form>`
      });
      dialog.querySelector(number ? '#rc-name' : '#rc-number').focus();
      ['rc-number', 'rc-name'].forEach((id) => byId(id).addEventListener('input', () => UI.fieldError(id)));
      byId('recipient-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const accountNumber = TransferPage._number(byId('rc-number').value);
        const name = byId('rc-name').value.trim();
        UI.fieldError('rc-number', accountNumber ? '' : 'Nhập số tài khoản.');
        UI.fieldError('rc-name', name ? '' : 'Nhập tên gợi nhớ.');
        if (!accountNumber || !name) return;
        const ready = UI.busy(e.target.querySelector('button[type="submit"]'), 'Đang kiểm tra…');
        let person;
        try {
          person = await TransferPage._save(accountNumber, name);
        } catch (error) {
          ready();
          if (byId('rc-number')) UI.fieldError('rc-number', UI.errorText(error, 'Chưa lưu được người nhận. Bạn thử lại nhé.'));
          return;
        }
        Toast.success(`Đã lưu ${person.name}: ${person.holderName}`);
        if (byId('recipient-form')) Modal.close();
        if (!target.isConnected) return;
        recipient = null;
        drawPeople();
        choose(accountNumber);
      });
    };

    /** The saved and recent people, and the customer's other accounts. */
    const drawPeople = () => {
      const { saved, recent, failed } = TransferPage._people;
      const chip = (number, name, title, lead) => `<li><button type="button" class="nv-person" data-number="${UI.esc(number)}" aria-pressed="${number === recipient?.accountNumber}" title="${UI.esc(title)}">${lead}<span>${UI.esc(name)}</span></button></li>`;
      const person = (p) => chip(p.accountNumber, p.name || p.holderName, `${p.holderName}, ${p.accountNumber}`, UI.avatar(p.name || p.holderName, { nickname: Boolean(p.name) }));
      const own = accounts.filter((a) => a.id !== source.value && a.accountNumber);
      const group = (title, chips) => `<section class="mt-3" aria-label="${title}"><h2 class="nv-h3 mb-1">${title}</h2><ul class="nv-people">${chips}</ul></section>`;
      byId('tf-people').innerHTML = `
        ${group(state.isLiveSession() ? 'Người nhận' : 'Người nhận (mẫu)', `${[...saved, ...recent].map(person).join('')}
          <li><button type="button" class="nv-person" id="tf-add"><span class="nv-ring">${UI.icon('plus')}</span><span>Thêm</span></button></li>`)}
        ${failed ? '<p class="nv-small nv-muted">Chưa tải được người nhận đã lưu. Bạn vẫn nhập được số tài khoản.</p>' : ''}
        ${own.length ? group('Tài khoản của bạn', own.map((a) => chip(a.accountNumber, a.name, `${a.name}, ${a.accountNumber}`, `<span class="nv-ring">${UI.icon(a.type === 'savings' ? 'piggy-bank' : 'wallet')}</span>`)).join('')) : ''}`;
      byId('tf-people').querySelectorAll('[data-number]').forEach((button) => button.addEventListener('click', () => choose(button.dataset.number)));
      byId('tf-add').addEventListener('click', () => openSave());
    };

    showAccounts();
    if (target.value) checkRecipient(); // the number came with the link of a QR code
    if (router.param('them')) openSave(); // "Thêm" on the Thanh toán page

    // Another number is another person: do not keep the name of the one before.
    target.addEventListener('input', () => {
      showRecipient(null);
      UI.fieldError('tf-target');
    });
    target.addEventListener('change', checkRecipient);
    amountInput.addEventListener('input', () => UI.fieldError('tf-amount'));
    byId('tf-note').addEventListener('input', () => UI.fieldError('tf-note'));

    byId('transfer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const next = e.target.querySelector('button[type="submit"]');
      if (next.disabled) return; // still checking the recipient

      const sourceId = source.value;
      const amount = MoneyInput.read(amountInput);
      const targetStr = TransferPage._number(target.value);
      const note = byId('tf-note').value.trim();
      const sourceAcc = accounts.find(a => a.id === sourceId);

      const errors = [
        ['tf-target', !targetStr ? 'Nhập số tài khoản người nhận.' : targetStr === sourceAcc?.accountNumber ? 'Tài khoản nhận trùng với tài khoản nguồn.' : ''],
        ['tf-amount', amount < TransferPage.MIN ? `Nhập từ ${UI.money(TransferPage.MIN)} trở lên.`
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

      // The recipient is checked here, before the customer reads the details and enters a password.
      const ready = UI.busy(next, 'Đang kiểm tra người nhận…');
      const person = await checkRecipient();
      if (!target.isConnected) return;
      ready();
      if (!person) {
        target.focus();
        return;
      }

      transferData = {
        sourceId: sourceId,
        sourceAcc: sourceAcc,
        targetStr: targetStr,
        merchantName: TransferPage._nameOf(person),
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
          passwordError(UI.errorText(error, 'Mật khẩu xác nhận không chính xác.'));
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
