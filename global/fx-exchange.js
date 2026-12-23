// neoviet360/global/fx-exchange.js
// Exchange đồng into another currency at the market rate (utils/market.js). Live session: the server moves the money between the customer's
// own accounts (POST /api/fx/exchange). Demo session: only the numbers in this browser change.
const FxExchangePage = {
  FEE: 0.005,
  NAMES: {
    USD: 'Đô la Mỹ', EUR: 'Euro', JPY: 'Yên Nhật', GBP: 'Bảng Anh', SGD: 'Đô la Singapore',
    AUD: 'Đô la Úc', KRW: 'Won Hàn Quốc', CNY: 'Nhân dân tệ', THB: 'Baht Thái', HKD: 'Đô la Hồng Kông'
  },

  currentRates: null, // units of the currency for 1 VND
  _key: null, // { of, value }: the same exchange sent again keeps its key, so it happens once

  render: async (container) => {
    const show = (body) => {
      container.innerHTML = UI.page(`
        ${UI.pageHead({ title: 'Đổi ngoại tệ', back: 'marketplace', actions: `<span data-simulation-badge>${UI.simulated('Mô phỏng')}</span>` })}
        ${body}`);
    };

    show(UI.loading(4, 'Đang tải tỷ giá…'));
    const [market] = await Promise.all([Market.fx(), state.ensureAccounts()]);
    if (state.currentPage !== 'fx-exchange') return; // left the page while it was loading

    const rates = market?.rates;
    FxExchangePage.currentRates = rates || null;
    if (!rates) {
      show(UI.problem('Chưa tải được tỷ giá.', { retryId: 'btn-fx-retry' }));
      document.getElementById('btn-fx-retry').addEventListener('click', () => FxExchangePage.render(container));
      return;
    }
    const currencies = Object.keys(rates);
    if (!currencies.length) {
      show(UI.empty('Chưa có tỷ giá nào', { text: 'Bảng tỷ giá đang trống.', icon: 'arrow-left-right' }));
      return;
    }

    const account = FxExchangePage.account();
    const closed = market.sample && state.isLiveSession(); // a sample rate must not change a balance kept by the server

    show(`<div class="nv-split">
      <form id="fx-form" class="nv-form content-start" novalidate>
        ${UI.field({
          id: 'fx-send-amount', label: 'Số tiền đổi', value: '1000000', money: true,
          help: account ? `Trừ từ ${account.name || 'tài khoản'}, còn ${UI.money(account.balance, account.currency)}` : 'Bạn chưa có tài khoản để đổi tiền',
          attrs: 'oninput="FxExchangePage.calculate()"'
        })}
        ${UI.field({
          id: 'fx-target-currency', label: 'Đổi sang', type: 'select', value: currencies[0],
          options: currencies.map((c) => [c, FxExchangePage.label(c)]), attrs: 'onchange="FxExchangePage.calculate()"'
        })}
        <div class="nv-mint">
          <p id="fx-receive-label">Bạn nhận</p>
          <output id="fx-receive-amount" for="fx-send-amount fx-target-currency" aria-labelledby="fx-receive-label"></output>
          <p id="fx-live-rate" class="nv-muted"></p>
        </div>
        <div id="fx-cost"></div>
        ${closed ? UI.notice('Chưa lấy được tỷ giá thị trường nên tạm thời chưa đổi được. Bạn thử lại sau nhé.', { tone: 'warn' }) : ''}
        ${UI.button('Xem lại và đổi', { kind: 'main', type: 'submit', id: 'btn-fx-confirm', block: true, attrs: closed || !account ? 'disabled' : '' })}
      </form>
      ${UI.section({
        title: market.sample ? 'Tỷ giá mẫu' : 'Tỷ giá',
        note: `${Market.origin(market, 'Tỷ giá')} Chọn một dòng để đổi sang tiền đó.`,
        body: UI.rows(currencies.map((c) => UI.row({
          lead: `<span class="nv-ring text-[14px] font-bold">${UI.esc(c)}</span>`,
          title: FxExchangePage.NAMES[c] || c,
          note: `1 ${c}`,
          value: UI.money(1 / rates[c]),
          valueClass: 'nv-num',
          tap: true,
          attrs: `data-fx="${UI.esc(c)}"`
        })))
      })}
    </div>`);

    document.getElementById('fx-form').addEventListener('submit', (event) => {
      event.preventDefault();
      FxExchangePage.confirm();
    });
    container.querySelectorAll('[data-fx]').forEach((row) => row.addEventListener('click', () => FxExchangePage.selectCurrency(row.dataset.fx)));
    FxExchangePage.calculate();
  },

  label: (currency) => (FxExchangePage.NAMES[currency] ? `${FxExchangePage.NAMES[currency]} (${currency})` : currency),

  /** The đồng account the money comes from: the default one, else the first. */
  account: () => {
    const vnd = state.accounts.filter((a) => a.currency === 'VND');
    return vnd.find((a) => a.isDefault) || vnd[0];
  },

  /** What is really paid out: whole yen and won, two decimals for the rest, never rounded up. */
  payout: (amount, currency) => {
    const unit = 10 ** formatUtils.decimals(currency);
    return Math.floor(Number((amount * unit).toFixed(6))) / unit;
  },

  /** 39,30 USD */
  foreign: (amount, currency) => {
    const digits = formatUtils.decimals(currency);
    return `${amount.toLocaleString('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${currency}`;
  },

  /** What the form says right now. */
  quote: () => {
    const amountVND = MoneyInput.read(document.getElementById('fx-send-amount'));
    const currency = document.getElementById('fx-target-currency').value;
    const rate = FxExchangePage.currentRates[currency];
    const fee = Math.round(amountVND * FxExchangePage.FEE);
    return { amountVND, currency, rate, receiveAmt: FxExchangePage.payout(amountVND * rate, currency), fee, totalVND: amountVND + fee };
  },

  costs: ({ fee, totalVND }) => [
    [`Phí ${UI.percent(FxExchangePage.FEE * 100)}`, UI.money(fee)],
    ['Tổng tiền trừ', { html: `<b>${UI.esc(UI.money(totalVND))}</b>` }]
  ],

  calculate: () => {
    if (!FxExchangePage.currentRates || !document.getElementById('fx-send-amount')) return;
    const quote = FxExchangePage.quote();
    const text = FxExchangePage.foreign(Math.max(0, quote.receiveAmt), quote.currency);
    document.getElementById('fx-receive-amount').innerHTML = `<span class="nv-amount nv-amount-lg whitespace-normal" style="--len:${text.length + 3}">${UI.esc(text)}</span>`;
    document.getElementById('fx-live-rate').textContent = `Tỷ giá: 1 ${quote.currency} = ${UI.money(1 / quote.rate)}`;
    document.getElementById('fx-cost').innerHTML = UI.facts(FxExchangePage.costs({ fee: Math.max(0, quote.fee), totalVND: Math.max(0, quote.totalVND) }));
    UI.fieldError('fx-send-amount');
  },

  /** A line of the rate list was chosen. */
  selectCurrency: (currency) => {
    const targetSelect = document.getElementById('fx-target-currency');
    if (!targetSelect) return;
    targetSelect.value = currency;
    FxExchangePage.calculate();
    targetSelect.focus({ preventScroll: true });
    targetSelect.scrollIntoView?.({ block: 'center' }); // on a phone the form is above the list
  },

  confirm: async () => {
    const quote = FxExchangePage.quote();
    const { amountVND, currency, rate, receiveAmt, totalVND } = quote;
    const account = FxExchangePage.account();
    const problem = amountVND <= 0 ? 'Nhập số tiền lớn hơn 0.'
      : !account ? 'Bạn chưa có tài khoản để đổi tiền.'
        : receiveAmt <= 0 ? 'Số tiền này quá nhỏ để đổi.'
        : account.balance < totalVND ? `Số dư không đủ. Cần ${UI.money(totalVND)}, gồm cả phí ${UI.percent(FxExchangePage.FEE * 100)}.` : '';
    UI.fieldError('fx-send-amount', problem);
    if (problem) {
      const input = document.getElementById('fx-send-amount');
      input.focus({ preventScroll: true });
      input.scrollIntoView?.({ block: 'center' }); // clear of the top bar
      return;
    }

    UI.dialog({
      title: 'Xác nhận đổi ngoại tệ',
      body: `
        ${UI.facts([
          ['Số tiền đổi', UI.money(amountVND)],
          ['Bạn nhận', FxExchangePage.foreign(receiveAmt, currency)],
          ['Tỷ giá', `1 ${currency} = ${UI.money(1 / rate)}`],
          ...FxExchangePage.costs(quote),
          ['Trừ từ', account.name || 'Tài khoản'],
          ['Cộng vào', FxExchangePage.target(currency)?.name || `Tài khoản ${currency} (mở mới)`]
        ])}
        ${UI.notice('Tiền trong NeoViet 360 là tiền mô phỏng. Không có tiền thật được đổi.')}
        <div id="fx-problem"></div>`,
      actions: `
        ${UI.button('Huỷ', { attrs: 'data-do="close"' })}
        ${UI.button('Đổi tiền', { kind: 'main', id: 'btn-fx-execute' })}`
    });
    document.getElementById('btn-fx-execute').addEventListener('click', () => FxExchangePage.execute(quote, account));
  },

  /** The customer's account in that currency, if there is one. */
  target: (currency) => state.accounts.find((a) => a.currency === currency),

  execute: async (quote, account) => {
    const ready = UI.busy(document.getElementById('btn-fx-execute'), 'Đang đổi…');
    try {
      if (state.isLiveSession()) await FxExchangePage.exchangeLive(quote, account);
      else await FxExchangePage.exchangeDemo(quote, account);
    } catch (error) {
      ready();
      const box = document.getElementById('fx-problem');
      if (box) box.innerHTML = UI.notice(UI.errorText(error, 'Chưa đổi được tiền. Bạn thử lại nhé.'), { tone: 'bad', title: error.isNetworkError ? 'Chưa rõ giao dịch đã xong hay chưa' : 'Chưa đổi được' });
      if (error.status === 409 && state.currentPage === 'fx-exchange') { // the rate moved: show the new one
        Modal.close();
        Toast.warning(error.message);
        FxExchangePage.render(document.getElementById('main-content'));
      }
      return;
    }
    if (document.getElementById('btn-fx-execute')) Modal.close();
    Toast.success(`Đã đổi sang ${FxExchangePage.foreign(quote.receiveAmt, quote.currency)} (mô phỏng)`);
    if (state.currentPage === 'fx-exchange') router.navigate('accounts');
  },

  exchangeLive: async ({ amountVND, currency, rate }, account) => {
    const of = JSON.stringify([account.id, amountVND, currency, rate]);
    if (FxExchangePage._key?.of !== of) FxExchangePage._key = { of, value: crypto.randomUUID?.() || `fx-${Date.now()}` };
    const result = await api.external.exchangeFx({ fromAccountId: account.id, toCurrency: currency, amount: amountVND, rate }, FxExchangePage._key.value);
    if (!result) throw new Error('Máy chủ không xác nhận giao dịch. Vui lòng thử lại.');
    FxExchangePage._key = null;
    await Promise.all([state.refreshAccounts(), state.refreshTransactions()]);
  },

  /** The same two rows and balances as the server would write, kept in this browser. */
  exchangeDemo: async ({ amountVND, currency, rate, receiveAmt, fee, totalVND }, account) => {
    await mockDelay(800);
    let to = FxExchangePage.target(currency);
    if (!to) {
      to = { id: `ACC-${currency}`, type: 'fx', name: `Tài khoản ${currency}`, accountNumber: '', balance: 0, currency, isDefault: false };
      state.accounts.push(to);
    }
    state.updateAccountBalance(account.id, account.balance - totalVND);
    state.updateAccountBalance(to.id, Number((to.balance + receiveAmt).toFixed(2)));
    const row = { accountId: account.id, type: 'debit', currency: 'VND', status: 'success', timestamp: new Date().toISOString() };
    if (fee) state.addTransaction({ ...row, id: `FX${Date.now()}P`, amount: fee, category: 'fees', merchant: `Phí đổi ngoại tệ ${currency}`, note: '' });
    state.addTransaction({
      ...row, id: `FX${Date.now()}`, toAccountId: to.id, amount: amountVND, category: 'fx', merchant: `Đổi ngoại tệ ${currency}`,
      note: `Nhận ${FxExchangePage.foreign(receiveAmt, currency)}, tỷ giá 1 ${currency} = ${UI.money(1 / rate)}`
    });
  }
};

window.FxExchangePage = FxExchangePage;
