// neoviet360/global/fx-exchange.js
// Exchange VND into another currency at the sample rates of data/fx-rates.json. A simulation: only this app's own numbers change.
const FxExchangePage = {
  FEE: 0.005,
  NAMES: { USD: 'Đô la Mỹ', EUR: 'Euro', JPY: 'Yên Nhật', GBP: 'Bảng Anh', SGD: 'Đô la Singapore' },

  currentRates: null, // units of the currency for 1 VND

  render: async (container) => {
    const show = (body) => {
      container.innerHTML = UI.page(`
        ${UI.pageHead({ title: 'Đổi ngoại tệ', back: 'marketplace', actions: `<span data-simulation-badge>${UI.simulated('Mô phỏng')}</span>` })}
        ${body}`);
    };

    show(UI.loading(4, 'Đang tải tỷ giá…'));
    const fxData = await api.fetchJSON('./data/fx-rates.json');
    if (state.currentPage !== 'fx-exchange') return; // left the page while it was loading

    const rates = fxData?.rates;
    FxExchangePage.currentRates = rates || null;
    if (!rates) {
      show(UI.problem('Chưa tải được tỷ giá.', { retryId: 'btn-fx-retry' }));
      document.getElementById('btn-fx-retry').addEventListener('click', () => FxExchangePage.render(container));
      return;
    }
    const currencies = Object.keys(rates);
    if (!currencies.length) {
      show(UI.empty('Chưa có tỷ giá nào', { text: 'Bảng tỷ giá mẫu đang trống.', icon: 'arrow-left-right' }));
      return;
    }

    const account = FxExchangePage.account();
    const updated = fxData.updated ? new Date(`${fxData.updated}T00:00:00`).toLocaleDateString('vi-VN') : '';

    show(`<div class="nv-split max-[999px]:gap-0">
      <form id="fx-form" class="nv-form content-start" novalidate>
        ${UI.field({
          id: 'fx-send-amount', label: 'Số tiền đổi', type: 'number', value: '1000000', money: true, suffix: '<b aria-hidden="true">₫</b>',
          help: account ? `Trừ từ ${account.name || 'tài khoản'}, còn ${UI.money(account.balance, account.currency)}` : 'Bạn chưa có tài khoản để đổi tiền',
          attrs: 'min="1" inputmode="numeric" oninput="FxExchangePage.calculate()"'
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
        ${UI.button('Xem lại và đổi', { kind: 'main', type: 'submit', id: 'btn-fx-confirm', block: true })}
      </form>
      ${UI.section({
        title: 'Tỷ giá mẫu',
        note: `${updated ? `Ngày ${updated}. ` : ''}Không phải tỷ giá ngân hàng đang áp dụng. Chọn một dòng để đổi sang tiền đó.`,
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

  /** The account the money comes from. */
  account: () => state.accounts.find((a) => a.type === 'payment') || state.accounts[0],

  /** 39,30 USD */
  foreign: (amount, currency) => `${amount.toLocaleString('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`,

  /** What the form says right now. */
  quote: () => {
    const amountVND = parseFloat(document.getElementById('fx-send-amount').value) || 0;
    const currency = document.getElementById('fx-target-currency').value;
    const rate = FxExchangePage.currentRates[currency];
    const fee = amountVND * FxExchangePage.FEE;
    return { amountVND, currency, rate, receiveAmt: amountVND * rate, fee, totalVND: amountVND + fee };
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
    const { amountVND, currency, rate, receiveAmt, fee, totalVND } = quote;
    const account = FxExchangePage.account();
    const problem = amountVND <= 0 ? 'Nhập số tiền lớn hơn 0.'
      : !account ? 'Bạn chưa có tài khoản để đổi tiền.'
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
          ['Trừ từ', account.name || 'Tài khoản']
        ])}
        ${UI.notice('Đây là giao dịch mô phỏng. Không có tiền thật được đổi.')}`,
      actions: `
        ${UI.button('Huỷ', { attrs: 'data-do="close"' })}
        ${UI.button('Đổi tiền', { kind: 'main', id: 'btn-fx-execute' })}`
    });
    document.getElementById('btn-fx-execute').addEventListener('click', () => FxExchangePage.execute(currency, amountVND, receiveAmt, fee));
  },

  execute: async (currency, amountVND, receiveAmt, fee) => {
    UI.busy(document.getElementById('btn-fx-execute'), 'Đang đổi…');

    await mockDelay(2000);

    const totalVND = amountVND + fee;
    const account = FxExchangePage.account();

    // Cập nhật số dư
    state.updateAccountBalance(account.id, account.balance - totalVND);

    // Thêm giao dịch
    state.addTransaction({
      id: `FX${Date.now()}`,
      accountId: account.id,
      type: 'debit',
      amount: totalVND,
      currency: 'VND',
      category: 'fx-exchange',
      merchant: `Đổi ngoại tệ ${currency}`,
      status: 'success',
      timestamp: new Date().toISOString(),
      note: `Đổi ${formatUtils.currency(amountVND)} sang ${receiveAmt.toFixed(2)} ${currency} (Phí: ${formatUtils.currency(fee)})`
    });

    Modal.close();
    Toast.success(`Đã đổi sang ${FxExchangePage.foreign(receiveAmt, currency)} (mô phỏng)`);
    router.navigate('dashboard');
  }
};

window.FxExchangePage = FxExchangePage;
