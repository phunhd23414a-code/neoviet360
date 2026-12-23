// neoviet360/payment/ewallet.js
const EwalletPage = {
  MIN: 10_000,

  render: (container) => {
    const live = state.isLiveSession();
    const accounts = state.accounts || [];
    const wallet = accounts.find((a) => String(a.type).toLowerCase() === 'wallet');
    const source = state.payAccount(); // the account the request below names
    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Ví NeoViet', back: 'payments', actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge' }) })}
      <section class="nv-mint" aria-label="Số dư ví">
        <p>Số dư ví</p>
        ${wallet ? UI.amount(wallet.balance, { currency: wallet.currency || 'VND', size: 'lg' }) : '<p class="nv-h2">Chưa có ví</p><p>Ví được tạo khi bạn nạp tiền lần đầu.</p>'}
      </section>
      <section class="nv-section" aria-label="Nạp hoặc rút tiền">
        <form id="ewallet-form" class="nv-form" novalidate>
          <div class="nv-f">
            <label for="ewallet-amount-input">Số tiền muốn nạp hoặc rút</label>
            <div class="nv-input-box"><input type="number" inputmode="numeric" id="ewallet-amount-input" class="nv-input-money" data-money="" min="10000" required placeholder="0" autocomplete="off" aria-describedby="ewallet-amount-input-help ewallet-amount-input-error"><span class="nv-input-unit" aria-hidden="true">₫</span></div>
            <p class="nv-f-help" id="ewallet-amount-input-help">Tối thiểu 10.000 ₫</p>
            <p class="nv-f-error" id="ewallet-amount-input-error" role="alert" hidden></p>
          </div>
          <div id="ewallet-problem"></div>
          <div class="nv-btns">
            ${UI.button('Rút tiền', { id: 'btn-ewallet-withdraw' })}
            ${UI.button('Nạp tiền', { id: 'btn-ewallet-topup', kind: 'main' })}
          </div>
        </form>
        <p class="nv-f-help">${live ? 'Tiền mô phỏng: chuyển giữa ví và tài khoản liên kết bên dưới, tối đa 5 triệu đồng mỗi lần.' : 'Màn hình mô phỏng: chỉ lưu lịch sử thử nghiệm, không thay đổi số dư thật.'}</p>
      </section>
      ${source ? UI.section({ title: 'Tài khoản liên kết', body: UI.rows([UI.row({ icon: 'landmark', title: source.name || 'Tài khoản', note: source.accountNumber || '', value: UI.money(source.balance, source.currency), valueClass: 'nv-num' })]) }) : ''}
    `, { narrow: true });
    EwalletPage.bindEvents(container);
  },

  _readAmount() {
    const input = document.getElementById('ewallet-amount-input');
    const amount = MoneyInput.read(input);
    const ok = amount >= EwalletPage.MIN;
    UI.fieldError('ewallet-amount-input', ok ? '' : `Nhập từ ${UI.money(EwalletPage.MIN)} trở lên.`);
    if (ok) return amount;
    input?.focus();
    return null;
  },

  bindEvents: (container) => {
    const problem = document.getElementById('ewallet-problem');
    const runAction = async (action, btnId, verb) => {
      const amount = EwalletPage._readAmount();
      if (amount === null) return;
      const withdraw = action === 'WITHDRAW';
      const from = withdraw ? state.accounts.find((a) => String(a.type).toLowerCase() === 'wallet') : state.accounts.find((a) => a.currency === 'VND' && String(a.type).toLowerCase() !== 'wallet');
      if (amount > Number(from?.balance || 0)) {
        UI.fieldError('ewallet-amount-input', from ? `Số dư không đủ. ${withdraw ? 'Ví' : 'Tài khoản'} còn ${UI.money(from.balance)}.` : withdraw ? 'Bạn chưa có ví để rút tiền.' : 'Bạn chưa có tài khoản để nạp tiền.');
        document.getElementById('ewallet-amount-input').focus();
        return;
      }

      problem.replaceChildren();
      const ready = UI.busy(document.getElementById(btnId));
      try {
        const moved = await api.ewallet.create({
          toWallet: `VNPAY-E (${action})`,
          action,
          amount,
          accountId: state.payAccount()?.id || 'acc-main-001'
        });
        if (!moved) return; // signed out meanwhile
        if (state.isLiveSession()) {
          await state.refreshMoney();
          if (state.currentPage === 'ewallet') EwalletPage.render(container); // both balances changed
          Toast.success(`Đã ${verb} ${UI.money(amount)} (mô phỏng)`);
          return;
        }
        UI.dialog({
          title: `Đã ghi nhận ${verb} (mô phỏng)`,
          body: `${UI.amount(amount, { size: 'md' })}<p class="nv-muted">Không có khoản tiền thật nào được trừ hoặc cộng.</p>`,
          actions: UI.button('Đóng', { kind: 'main', attrs: 'data-do="close"' })
        });
      } catch (error) {
        problem.innerHTML = UI.notice(UI.errorText(error, `Không thể ${verb} lúc này.`), { tone: 'bad', title: `Chưa ${verb} được` });
      }
      ready();
    };

    document.getElementById('ewallet-amount-input').addEventListener('input', () => UI.fieldError('ewallet-amount-input'));
    document.getElementById('ewallet-form').addEventListener('submit', (e) => {
      e.preventDefault(); // Enter alone does not say whether to add or withdraw
      EwalletPage._readAmount();
    });
    document.getElementById('btn-ewallet-topup').addEventListener('click', () => runAction('TOPUP', 'btn-ewallet-topup', 'nạp tiền'));
    document.getElementById('btn-ewallet-withdraw').addEventListener('click', () => runAction('WITHDRAW', 'btn-ewallet-withdraw', 'rút tiền'));
  }
};
