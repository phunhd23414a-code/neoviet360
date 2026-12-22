// neoviet360/banking/accounts.js
// Every account with its number and balance. Only VND accounts are added up; foreign currency is listed on its own.
const AccountsPage = {
  ICONS: { checking: 'wallet', savings: 'piggy-bank', wallet: 'credit-card', fx: 'globe' },
  TYPES: { checking: 'Thanh toán', savings: 'Tiết kiệm', wallet: 'Ví điện tử', fx: 'Ngoại tệ' },

  render: async (container) => {
    const page = state.currentPage;
    container.innerHTML = UI.page(`${AccountsPage._head()}${UI.loading(4, 'Đang tải tài khoản')}`);
    await state.ensureAccounts();
    if (state.currentPage !== page) return; // đã chuyển trang (hoặc hết phiên) trong lúc chờ
    AccountsPage._draw(container);
  },

  _head: () => UI.pageHead({ title: 'Tài khoản', back: 'dashboard' }),

  // The demo file names foreign accounts in English ("USD Account").
  _name: (acc) => (acc.name === `${acc.currency} Account` ? `Tài khoản ${acc.currency}` : acc.name || 'Tài khoản'),

  // Numbers in the demo file are already masked.
  _number: (acc) => {
    const number = String(acc.accountNumber || '');
    return number.includes('*') ? number : formatUtils.maskAccount(number);
  },

  _money: (acc) => (DashboardPage.hidden() ? DashboardPage.MASK : UI.money(acc.balance, acc.currency)),

  _row: (acc) => UI.row({
    icon: AccountsPage.ICONS[acc.type] || 'wallet',
    title: AccountsPage._name(acc),
    note: [AccountsPage.TYPES[acc.type], AccountsPage._number(acc)].filter(Boolean).join(' · '),
    value: AccountsPage._money(acc),
    valueClass: 'nv-num'
  }),

  _draw: (container) => {
    const accounts = state.accounts;
    const failed = state.loadError.accounts && (state.isLiveSession() || !accounts.length);

    if (!accounts.length) {
      container.innerHTML = UI.page(`${AccountsPage._head()}${failed
        ? UI.problem('Chưa tải được tài khoản nào.', { retryId: 'btn-accounts-retry' })
        : UI.empty('Chưa có tài khoản nào', { icon: 'wallet', text: 'Tài khoản của bạn sẽ hiện ở đây khi được mở.' })}`);
      AccountsPage._bind(container);
      return;
    }

    const hidden = DashboardPage.hidden();
    const vnd = accounts.filter((acc) => acc.currency === 'VND');
    const foreign = accounts.filter((acc) => acc.currency !== 'VND');
    const main = accounts.find((acc) => acc.isDefault) || accounts[0];
    const total = vnd.reduce((sum, acc) => sum + acc.balance, 0);

    container.innerHTML = UI.page(`
      ${AccountsPage._head()}
      <section class="nv-mint" aria-label="Tổng số dư VND">
        <div class="nv-fig-head">Tổng số dư VND
          <button type="button" class="nv-tool" id="btn-accounts-hide" aria-label="${hidden ? 'Hiện số dư' : 'Ẩn số dư'}">${UI.icon(hidden ? 'eye-off' : 'eye')}</button>
          ${UI.simulated()}</div>
        <div class="nv-fit">${hidden
          ? `<span class="nv-amount nv-amount-lg" aria-label="Số dư đang ẩn">${DashboardPage.MASK}</span>`
          : UI.amount(total, { size: 'lg' })}</div>
        ${failed ? UI.problem('Số dư này có thể chưa phải mới nhất.', { retryId: 'btn-accounts-retry' }) : ''}
        <div class="nv-btns max-w-[420px] mt-4">
          ${UI.button('Chuyển tiền', { kind: 'main', go: 'transfer' })}
          ${UI.button('Gửi tiết kiệm', { go: 'savings' })}
        </div>
      </section>
      <div class="nv-split nv-even nv-under nv-long">
        <div>
          ${UI.section({ title: 'Tài khoản VND', body: vnd.length ? UI.rows(vnd.map(AccountsPage._row)) : '<p class="nv-empty">Chưa có tài khoản VND nào.</p>' })}
          ${foreign.length ? UI.section({ title: 'Ngoại tệ', note: 'Không cộng vào tổng số dư VND.', body: UI.rows(foreign.map(AccountsPage._row)) }) : ''}
        </div>
        ${UI.section({
          title: 'Tài khoản chính',
          body: UI.facts([
            ['Tên tài khoản', AccountsPage._name(main)],
            ['Chủ tài khoản', auth.getUser()?.fullName || 'Chưa có tên'],
            ['Số tài khoản', AccountsPage._number(main)],
            ['Số dư khả dụng', AccountsPage._money(main)]
          ])
        })}
      </div>
    `);
    AccountsPage._bind(container);
  },

  _bind: (container) => {
    document.getElementById('btn-accounts-retry')?.addEventListener('click', () => AccountsPage.render(container));
    document.getElementById('btn-accounts-hide')?.addEventListener('click', () => {
      try { localStorage.setItem(DashboardPage.HIDE_KEY, DashboardPage.hidden() ? '0' : '1'); } catch { /* private mode: nothing to remember */ }
      AccountsPage._draw(container);
      document.getElementById('btn-accounts-hide').focus();
    });
  }
};
