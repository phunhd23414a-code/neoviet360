// neoviet360/pages/ActivityPage.js
// Lịch sử: find one transaction fast. Search, month, category and kind work together; the result is grouped by day (Vietnam time).
// From 1000px the chosen transaction stays open next to the list; on narrower screens it opens as a dialog.
const ActivityPage = {
  PAGE_SIZE: 60,
  LARGE: 500000,
  KINDS: [
    ['all', 'Tất cả'],
    ['income', 'Thu nhập'],
    ['expense', 'Chi tiêu'],
    ['transfer', 'Chuyển khoản'],
    ['investment', 'Đầu tư']
  ],

  _filter: null,
  _preset: null,
  _shown: 60,
  _open: null, // the transaction in the side panel
  _panelClosed: false,

  /** Opens the page already filtered, for example from Phân tích: { month: '2026-06', category: 'Ăn uống' }. */
  show(preset) {
    this._preset = preset;
    router.navigate('activity');
  },

  render(container) {
    this._filter = { kind: 'all', query: '', month: '', category: '', ...this._preset };
    this._preset = null;
    this._shown = this.PAGE_SIZE;
    this._open = null;
    this._panelClosed = false;

    const all = state.transactions || [];
    const months = [...new Set(all.map((tx) => Monthly.day(tx).slice(0, 7)).filter(Boolean))].sort().reverse();
    const head = UI.pageHead({
      title: 'Lịch sử giao dịch',
      simulated: true,
      actions: all.length ? `
        <form class="nv-pills nvi-find" role="search" onsubmit="return false">
          ${UI.field({ id: 'activity-search', type: 'search', label: 'Tìm giao dịch', icon: 'search', placeholder: 'Tìm giao dịch', attrs: 'autocomplete="off" enterkeyhint="search" title="Tên, số tiền, ghi chú hoặc mã"' })}
          ${UI.field({ id: 'activity-month', type: 'select', label: 'Tháng', icon: 'calendar', value: this._filter.month, options: [['', 'Mọi tháng'], ...months.map((m) => [m, this.capital(Monthly.name(m))])] })}
        </form>
        ${UI.button('Xu hướng', { icon: 'trending-up', id: 'btn-view-trends', attrs: 'aria-label="Xem xu hướng chi tiêu"' })}
        ${UI.button('Xuất CSV', { icon: 'download', id: 'btn-export-statement', attrs: 'aria-label="Xuất CSV: tải toàn bộ lịch sử giao dịch"' })}` : ''
    });

    if (!all.length) {
      container.innerHTML = UI.page(`${head}${state.loadError?.transactions
        ? UI.problem('Chưa tải được giao dịch.', { retryId: 'btn-activity-retry' })
        : UI.empty('Chưa có giao dịch nào', { text: 'Giao dịch mới sẽ hiện ở đây.', icon: 'receipt-text', action: UI.button('Chuyển tiền', { kind: 'main', go: 'transfer' }) })}`);
      this.bindRetry(container);
      return;
    }

    const categories = [...new Set(all.map((tx) => UI.category(tx)[0]))].sort((a, b) => a.localeCompare(b, 'vi'));

    container.innerHTML = UI.page(`${head}
      ${state.loadError?.transactions ? UI.problem('Danh sách này có thể chưa phải mới nhất.', { retryId: 'btn-activity-retry' }) : ''}
      <div class="nvi-kinds">
        ${UI.tabs({ label: 'Loại giao dịch', items: this.KINDS, active: this._filter.kind, attr: 'data-filter' })}
        <div class="nv-pills">${UI.field({ id: 'activity-category', type: 'select', label: 'Danh mục', value: this._filter.category, options: [['', 'Mọi danh mục'], ...categories.map((c) => [c, c])] })}</div>
        <div id="activity-summary" class="nvi-sum" role="status"></div>
      </div>
      <div class="nvi-history">
        <div id="log-container" class="nv-card"></div>
        <aside id="activity-detail" class="nv-card" aria-label="Chi tiết giao dịch" hidden></aside>
      </div>`);

    this.bind(container);
    this.draw();
  },

  bindRetry(container) {
    container.querySelector('#btn-activity-retry')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Đang tải…';
      if (state.isLiveSession()) await state.reloadTransactions();
      else await state.initData();
      if (state.currentPage === 'activity') this.render(container);
    });
  },

  bind(container) {
    const change = (part) => {
      Object.assign(this._filter, part);
      this._shown = this.PAGE_SIZE;
      this.draw();
    };
    this.bindRetry(container);
    container.querySelector('#activity-search').addEventListener('input', (e) => change({ query: e.target.value }));
    container.querySelector('#activity-month').addEventListener('change', (e) => change({ month: e.target.value }));
    container.querySelector('#activity-category').addEventListener('change', (e) => change({ category: e.target.value }));
    container.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
      UI.setTab(button);
      change({ kind: button.dataset.filter });
    }));
    container.querySelector('#btn-export-statement').addEventListener('click', () => this.exportCsv());
    container.querySelector('#btn-view-trends').addEventListener('click', () => TrendAnalysisChart.open());
    container.querySelector('.nv-page').addEventListener('click', (e) => {
      if (e.target.closest('[data-activity="clear"]')) this.clear(container);
      if (e.target.closest('[data-activity="more"]')) this.more();
      if (e.target.closest('[data-activity="close"]')) {
        this._panelClosed = true;
        this.drawDetail();
        document.querySelector(`#log-container [data-tx="${state.transactions.indexOf(this._open)}"]`)?.focus();
      }
      const row = e.target.closest('#log-container [data-tx]');
      if (row && this.wide()) {
        e.stopPropagation(); // the shell would open the dialog
        HomeShell.closePanels();
        this._open = state.transactions[Number(row.dataset.tx)];
        this._panelClosed = false;
        this.drawDetail();
      }
    });
  },

  wide: () => Boolean(window.matchMedia?.('(min-width: 1000px)').matches),

  /** The panel next to the list; styles/pages/insights.css shows it from 1000px. */
  drawDetail() {
    const panel = document.getElementById('activity-detail');
    if (!panel) return;
    panel.hidden = !this._open || this._panelClosed;
    document.querySelectorAll('#log-container [data-tx]').forEach((row) => {
      if (!panel.hidden && state.transactions[Number(row.dataset.tx)] === this._open) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    });
    if (panel.hidden) return panel.replaceChildren();
    panel.innerHTML = `<button type="button" class="nv-tool" data-activity="close" aria-label="Đóng chi tiết">${UI.icon('x')}</button>
      ${TransactionDetailModal.html(this._open)}
      <div class="nv-btns">${TransactionDetailModal.shareButton()}</div>`;
    TransactionDetailModal.bind(panel, this._open);
  },

  clear(container) {
    ['search', 'month', 'category'].forEach((name) => { container.querySelector(`#activity-${name}`).value = ''; });
    UI.setTab(container.querySelector('[data-filter="all"]'));
    this._filter = { kind: 'all', query: '', month: '', category: '' };
    this._shown = this.PAGE_SIZE;
    this.draw();
    container.querySelector('#activity-search').focus();
  },

  more() {
    const first = this._shown;
    this._shown += this.PAGE_SIZE;
    this.draw();
    document.querySelectorAll('#log-container .nv-row')[first]?.focus();
  },

  // ---- Finding ----
  capital: (text) => text.charAt(0).toUpperCase() + text.slice(1),

  /** Lower case without Vietnamese marks, so "dien" finds "điện". */
  plain: (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim(),

  matches(tx) {
    const { kind, query, month, category } = this._filter;
    if (kind === 'income' && (tx.type !== 'credit' || tx.isOrder)) return false;
    if (kind === 'expense' && (tx.type !== 'debit' || tx.category === 'transfer' || tx.category === 'investment')) return false;
    if (!['all', 'income', 'expense'].includes(kind) && tx.category !== kind) return false;
    if (month && !Monthly.day(tx).startsWith(month)) return false;
    if (category && UI.category(tx)[0] !== category) return false;

    return this.finds(tx, query);
  },

  /** Name, note, category, id or amount. The search in the top bar uses the same rule. */
  finds(tx, query) {
    const q = this.plain(query);
    if (!q) return true;
    const text = this.plain(`${tx.merchant || ''} ${tx.note || ''} ${tx.category || ''} ${UI.category(tx)[0]} ${tx.id || ''}`);
    if (text.includes(q) || q.split(/\s+/).every((word) => ` ${text}`.includes(` ${word}`))) return true;
    // "1.250.000", "1250000 đ" and "1250" all find 1.250.000 ₫
    return /^[\d.,\s]+(d|vnd|₫)?$/.test(q) && String(tx.amount).includes(q.replace(/\D/g, ''));
  },

  // ---- Drawing ----
  dayTitle(day) {
    if (!day) return 'Không rõ ngày';
    const [y, m, d] = day.split('-').map(Number);
    const back = (Date.parse(DemoDates.vnDay()) - Date.parse(day)) / 86400000;
    if (back === 0 || back === 1) return `${back ? 'Hôm qua' : 'Hôm nay'}, ${d}/${m}`;
    const weekday = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('vi-VN', { weekday: 'long', timeZone: 'UTC' });
    return `${this.capital(weekday)}, ${d}/${m}/${y}`;
  },

  row(tx) {
    const [category] = UI.category(tx);
    const status = tx.status && tx.status !== 'success' ? ` · ${UI.TX_STATUS[tx.status] || 'Thất bại'}` : '';
    const date = new Date(UI.time(tx));
    const time = Number.isNaN(date.getTime()) ? '' : `${date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })} · `;
    const name = tx.merchant || 'Giao dịch';
    return UI.row({
      icon: UI.txIcon(tx), title: name, note: `${time}${category}${status}`,
      value: UI.signed(tx), valueClass: `nv-num ${tx.type === 'credit' ? 'nv-in-money' : ''}`,
      tap: true,
      attrs: `data-tx="${state.transactions.indexOf(tx)}" aria-haspopup="dialog" aria-label="Giao dịch ${UI.esc(name)}, ${category}${status}, số tiền ${UI.esc(UI.signed(tx))}"`
    });
  },

  draw() {
    const list = document.getElementById('log-container');
    if (!list) return;
    const found = UI.newest().filter((tx) => this.matches(tx));
    const sum = (txs, test) => txs.filter((tx) => Monthly[test](tx)).reduce((total, tx) => total + tx.amount, 0);
    const { kind, query, month, category } = this._filter;
    const filtered = kind !== 'all' || query.trim() || month || category;

    const income = sum(found, 'isIncome');
    const spent = sum(found, 'isSpending');
    const large = found.filter((tx) => tx.type === 'debit' && !tx.isOrder && (tx.currency || 'VND') === 'VND' && tx.amount > this.LARGE).length;
    document.getElementById('activity-summary').innerHTML = `
      <span><b>${found.length.toLocaleString('vi-VN')}</b> giao dịch</span>
      ${income ? `<span>Thu <b class="nv-num nv-in-money">${UI.money(income)}</b></span>` : ''}
      ${spent ? `<span title="Chỉ tính tiền đồng, không gồm tiền chuyển vào tiết kiệm và mua bán đầu tư">Chi <b class="nv-num">${UI.money(spent)}</b></span>` : ''}
      ${filtered && found.length ? '<button type="button" class="nv-link" data-activity="clear">Xóa bộ lọc</button>' : ''}`;

    if (!found.includes(this._open)) this._open = found[0] || null;
    if (!found.length) {
      this.drawDetail();
      list.innerHTML = UI.empty('Không tìm thấy giao dịch nào', {
        icon: 'search', text: 'Thử từ khóa ngắn hơn hoặc bỏ bớt bộ lọc.',
        action: UI.button('Xóa bộ lọc', { attrs: 'data-activity="clear"' })
      });
      return;
    }

    const days = new Map();
    found.forEach((tx) => {
      const day = Monthly.day(tx);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(tx);
    });

    let left = this._shown;
    const groups = [];
    for (const [day, txs] of days) {
      if (left <= 0) break;
      const spentThatDay = txs.filter((tx) => Monthly.isSpending(tx)).length > 1 ? sum(txs, 'isSpending') : 0;
      groups.push(`<section aria-label="${this.dayTitle(day)}">
        <div class="nvi-day"><h2>${this.dayTitle(day)}</h2>${spentThatDay ? `<span>Chi ${UI.money(spentThatDay)}</span>` : ''}</div>
        ${UI.rows(txs.slice(0, left).map((tx) => this.row(tx)))}
      </section>`);
      left -= txs.length;
    }

    list.innerHTML = `${groups.join('')}
      ${found.length > this._shown ? UI.button(`Xem thêm (còn ${(found.length - this._shown).toLocaleString('vi-VN')})`, { block: true, attrs: 'data-activity="more"' }) : ''}
      <p class="nvi-note">Tổng thu và chi chỉ tính tiền đồng, không gồm tiền chuyển vào tiết kiệm và mua bán đầu tư.${large ? ` Có ${large} khoản tiền ra trên ${UI.money(this.LARGE)}. <button type="button" class="nv-link" data-do="coach">Xem gợi ý ngân sách từ AI Coach</button>` : ''}</p>`;
    this.drawDetail();
  },

  // ---- CSV: always the whole history, whatever the filters show ----
  exportCsv() {
    const transactions = state.transactions || [];
    const headers = ['Mã giao dịch', 'Thời gian', 'Nội dung', 'Danh mục', 'Loại', 'Tiền vào', 'Tiền ra', 'Chuyển nội bộ', 'Loại tiền', 'Trạng thái'];
    const rows = UI.newest(Infinity, transactions).map((tx) => [
      tx.id || '',
      Monthly.day(tx) ? new Date(UI.time(tx)).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '',
      tx.merchant || '',
      UI.category(tx)[0],
      Monthly.isOwnTransfer(tx) ? 'Chuyển giữa tài khoản của bạn' : tx.type === 'credit' ? 'Tiền vào' : 'Tiền ra',
      ...(Monthly.isOwnTransfer(tx) ? ['', '', tx.amount || 0] : tx.type === 'credit' ? [tx.amount || 0, '', ''] : ['', tx.amount || 0, '']),
      tx.currency || 'VND',
      UI.TX_STATUS[tx.status || 'success'] || 'Thất bại'
    ]);
    advancedAnalytics.exportToCSV(headers, rows, `NeoViet_SaoKe_${DemoDates.vnDay()}.csv`);
    Toast.success(`Đã tải tệp CSV gồm toàn bộ ${transactions.length.toLocaleString('vi-VN')} giao dịch`);
  }
};

window.ActivityPage = ActivityPage;
