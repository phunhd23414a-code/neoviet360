// neoviet360/pages/DashboardPage.js
// Home: total balance, the four main actions, the newest transactions and the accounts behind the total.
// Every number comes from state (demo files or the API). Shell: components/HomeShell.js, styles/shell.css.
const DashboardPage = {
  HIDE_KEY: 'neoviet_hide_balance',
  MASK: '••••••',
  _container: null,

  render(container) {
    this._container = container;
    this.draw();
  },

  /** While the first load is running: the page frame, with no number that could be wrong. */
  renderLoading(container) {
    this._container = container;
    this.draw(true);
  },

  hidden() {
    try { return localStorage.getItem(this.HIDE_KEY) === '1'; } catch { return false; }
  },

  vndAccounts() {
    return (state.accounts || []).filter((acc) => acc.currency === 'VND');
  },

  accountName(acc, all) {
    const name = { checking: 'Thanh toán', savings: 'Tiết kiệm', wallet: 'Ví NeoViet' }[acc.type];
    return name && all.filter((other) => other.type === acc.type).length === 1 ? name : acc.name || 'Tài khoản';
  },

  /** One row per VND account, so that the rows add up to the total. Also shown in the "Thêm" sheet on phones. */
  accountRows() {
    const all = this.vndAccounts();
    const shown = all.length > 4 ? all.slice(0, 3) : all;
    const rest = all.slice(shown.length);
    const balance = (n) => (this.hidden() ? `<span class="nv-num" aria-label="Số dư đang ẩn">${this.MASK}</span>` : `<span class="nv-num">${HomeShell.money(n)}</span>`);
    const row = (icon, name, amount) => `<li>${HomeShell.link('accounts', `${NvIcons.svg(icon)}<span class="nv-acc-name">${HomeShell.esc(name)}</span>${balance(amount)}`)}</li>`;
    const icons = { savings: 'piggy-bank', wallet: 'credit-card' };
    const foreign = (state.accounts || []).filter((acc) => acc.currency !== 'VND');

    const rows = shown.map((acc) => row(icons[acc.type] || 'wallet', this.accountName(acc, all), acc.balance));
    if (rest.length) rows.push(row('wallet', `${rest.length} tài khoản khác`, rest.reduce((sum, acc) => sum + acc.balance, 0)));
    return (rows.length ? `<ul class="nv-acc">${rows.join('')}</ul>` : '')
      + (foreign.length ? `<p class="nv-note">Ngoại tệ (ngoài tổng): ${this.hidden() ? this.MASK : foreign.map((acc) => HomeShell.esc(HomeShell.money(acc.balance, acc.currency))).join(', ')}</p>` : '');
  },

  txRow(tx) {
    const [category] = HomeShell.category(tx);
    const status = tx.status && tx.status !== 'success' ? ` · ${HomeShell.STATUS[tx.status] || 'Thất bại'}` : '';
    const name = HomeShell.esc(tx.merchant || 'Giao dịch');
    return `<li><button type="button" data-tx="${state.transactions.indexOf(tx)}" aria-haspopup="dialog" aria-label="Xem chi tiết giao dịch ${name}, ${category}${status}, ${HomeShell.signed(tx)}">
      <span class="nv-ring">${NvIcons.svg(HomeShell.txIcon(tx))}</span>
      <span class="nv-tx-text"><b>${name}</b><small>${category}${status}</small></span>
      <span class="nv-num${tx.type === 'credit' ? ' nv-in-money' : ''}">${HomeShell.signed(tx)}</span>
    </button></li>`;
  },

  problem(text) {
    return `<div class="nv-problem" role="status"><p>${text}</p><button type="button" class="nv-retry">Thử lại</button></div>`;
  },

  total(loading) {
    const accounts = this.vndAccounts();
    if (loading) return '<p class="nv-total nv-wait" aria-label="Đang tải số dư"></p>';
    if (!accounts.length && state.loadError?.accounts) return this.problem('Chưa tải được số dư.');
    if (this.hidden()) return `<p class="nv-total hero-balance" style="--len:13" aria-label="Số dư đang ẩn">${this.MASK}</p>`;
    const text = HomeShell.money(accounts.reduce((sum, acc) => sum + acc.balance, 0));
    return `<p class="nv-total hero-balance" style="--len:${text.length}">${text}</p>
      ${state.loadError?.accounts ? this.problem('Số dư này có thể chưa phải mới nhất.') : ''}`;
  },

  transactions(loading) {
    if (loading) return `<ul class="nv-tx" aria-label="Đang tải giao dịch">${'<li class="nv-wait"></li>'.repeat(3)}</ul>`;
    const rows = HomeShell.newest(3);
    if (rows.length) {
      return `<ul class="nv-tx">${rows.map((tx) => this.txRow(tx)).join('')}</ul>${state.loadError?.transactions ? this.problem('Danh sách này có thể chưa phải mới nhất.') : ''}`;
    }
    return state.loadError?.transactions
      ? this.problem('Chưa tải được giao dịch.')
      : '<p class="nv-empty">Chưa có giao dịch nào. Giao dịch mới sẽ hiện ở đây.</p>';
  },

  draw(loading = false) {
    const icon = (name) => NvIcons.svg(name);
    const hidden = this.hidden();
    const accounts = loading ? `<ul class="nv-acc">${'<li class="nv-wait"></li>'.repeat(3)}</ul>`
      : this.accountRows() || (state.loadError?.accounts ? '<p class="nv-empty">Chưa tải được tài khoản.</p>' : '<p class="nv-empty">Chưa có tài khoản nào.</p>');

    this._container.innerHTML = `
      <div class="nv nv-home">
        <section class="nv-band" aria-labelledby="nv-total-title">
          <picture aria-hidden="true"><source media="(max-width: 599px)" srcset="./public/home-wave-small.svg"><img class="nv-wave" src="./public/home-wave.svg" alt="" width="1248" height="921"></picture>
          <div class="nv-in">
            <div class="nv-total-head">
              <h1 id="nv-total-title">Tổng số dư</h1>
              <button type="button" class="nv-eye" aria-label="${hidden ? 'Hiện số dư' : 'Ẩn số dư'}">${icon(hidden ? 'eye-off' : 'eye')}</button>
              <span class="nv-tag" title="Tiền mô phỏng, không phải tiền thật">Mô phỏng</span>
            </div>
            ${this.total(loading)}
            <div class="nv-actions">
              ${HomeShell.link('transfer', `<span>${icon('transfer')}</span><b>Chuyển tiền</b>`, 'nv-act nv-act-main')}
              ${HomeShell.link('qr-pay', `<span>${icon('scan')}</span><b>Quét QR</b>`, 'nv-act')}
              ${HomeShell.link('collect', `<span>${icon('collect')}</span><b>Thu tiền</b>`, 'nv-act')}
              <button type="button" class="nv-act" data-do="more" aria-haspopup="dialog"><span>${icon('more')}</span><b>Xem thêm</b></button>
            </div>
          </div>
        </section>
        <div class="nv-in nv-cols">
          <section class="nv-recent" aria-labelledby="nv-recent-title">
            <div class="nv-head"><h2 id="nv-recent-title">Giao dịch gần đây</h2>
              ${HomeShell.link('activity', `Xem tất cả${icon('chevron-right')}`, 'nv-more-link')}</div>
            ${this.transactions(loading)}
          </section>
          <section class="nv-side" aria-labelledby="nv-side-title">
            <div class="nv-side-acc"><div class="nv-head"><h2 id="nv-side-title">Tài khoản của tôi</h2></div>${accounts}</div>
            ${HomeShell.link('chatbot', `${icon('spark')}Hỏi NeoViet AI${icon('chevron-right')}`, 'nv-ask')}
          </section>
        </div>
      </div>`;

    this._container.querySelector('.nv-eye').addEventListener('click', () => {
      try { localStorage.setItem(this.HIDE_KEY, this.hidden() ? '0' : '1'); } catch { /* private mode: nothing to remember */ }
      this.draw(loading);
      this._container.querySelector('.nv-eye').focus();
    });
    this._container.querySelectorAll('.nv-retry').forEach((button) => button.addEventListener('click', () => this.retry(button)));
  },

  async retry(button) {
    button.disabled = true;
    button.textContent = 'Đang tải…';
    if (state.isLiveSession()) await Promise.all([state.refreshAccounts(), state.refreshTransactions()]);
    else await state.initData();
    if (state.currentPage !== 'dashboard') return;
    this.draw();
    HomeShell.updateDot();
  }
};

window.DashboardPage = DashboardPage;
