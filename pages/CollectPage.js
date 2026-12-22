// pages/CollectPage.js — Trang "Thu tiền" (VietQR + SePay + Đối soát sổ cái kép)
const collectInitialState = () => ({
  activeTab: 'charge',
  merchant: null,
  banks: [],
  demoMode: false,
  simulatorEnabled: false,
  notActivated: false,
  notActivatedMessage: '',
  currentIntent: null,
  intents: [],
  matchableIntents: [],
  matchableIntentsLoaded: false,
  intentsCursor: null,
  intentsHasMore: false,
  statusFilter: '',
  reconciliation: null,
  reconDate: '',
  apiKeys: [],
  lastRevealedSecret: null,
  lastRevealedApiKey: null,
  pollTimer: null
});

const CollectPage = {
  _state: collectInitialState(),

  /** Đăng xuất: dừng theo dõi và quên cửa hàng, mã QR, khóa bí mật của người dùng trước. */
  reset() {
    CollectPage._stopPolling();
    CollectPage._state = collectInitialState();
  },

  _esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  _fmtVnd(n) {
    const num = Number(n || 0);
    return `${num.toLocaleString('vi-VN')} ₫`;
  },

  _stopPolling() {
    if (CollectPage._state.pollTimer) {
      clearInterval(CollectPage._state.pollTimer);
      CollectPage._state.pollTimer = null;
    }
  },

  _todayVn() {
    return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  },

  _statusBadge(status) {
    const map = {
      CREATED: { label: 'Chờ thanh toán', cls: 'bg-status-insight/15 text-status-insight border-status-insight/40' },
      UNDERPAID: { label: 'Chuyển thiếu', cls: 'bg-status-warning/15 text-status-warning border-status-warning/40' },
      PAID: { label: 'Đã thanh toán', cls: 'bg-status-success/15 text-status-success border-status-success/40' },
      OVERPAID: { label: 'Chuyển thừa', cls: 'bg-status-premium/15 text-status-premium border-status-premium/40' },
      EXPIRED: { label: 'Hết hạn', cls: 'bg-white/10 text-ai-muted border-white/20' },
      CANCELLED: { label: 'Đã hủy', cls: 'bg-status-alert/15 text-status-alert border-status-alert/40' }
    };
    const meta = map[status] || { label: status || 'Không rõ', cls: 'bg-white/10 text-white border-white/20' };
    return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.cls}">${CollectPage._esc(meta.label)}</span>`;
  },

  render: async (container) => {
    CollectPage._stopPolling();
    const s = CollectPage._state;
    if (!s.reconDate) s.reconDate = CollectPage._todayVn();

    container.innerHTML = `
      <div class="max-w-6xl mx-auto w-full pt-4 pb-24 md:pb-12 animate__animated animate__fadeIn">
        <div class="flex items-center justify-between gap-4 mb-6">
          <div class="flex items-center gap-3">
            ${BackButton.render()}
            <div>
              <h2 class="text-2xl font-display font-bold text-white tracking-wide">Thu tiền VietQR</h2>
              <p class="text-[13px] text-ai-muted">Tiền về thẳng tài khoản ngân hàng của cửa hàng · Tự động đối soát qua SePay</p>
            </div>
          </div>
          <div id="collect-mode-badge"></div>
        </div>
        <div id="collect-root" class="layer-primary rounded-3xl p-8 text-center text-ai-muted">
          <i data-lucide="loader" class="w-6 h-6 animate-spin inline-block mr-2"></i> Đang tải dữ liệu thu tiền...
        </div>
      </div>
    `;
    if (window.lucide) lucide.createIcons();

    await CollectPage._loadBootstrap();
    CollectPage._renderRoot();
  },

  _isNotActivatedError(err) {
    if (!err) return false;
    if (err.data?.code === 'PAYMENTS_NOT_ACTIVATED') return true;
    if (err.status === 503 && /chưa được kích hoạt|migration|PAYMENTS_NOT_ACTIVATED/i.test(String(err.message || ''))) {
      return true;
    }
    return false;
  },

  async _loadBootstrap() {
    const s = CollectPage._state;
    s.notActivated = false;
    s.notActivatedMessage = '';
    try {
      const res = await api.collect.getMerchant();
      s.merchant = res?.merchant || null;
      s.banks = res?.banks || [];
      s.simulatorEnabled = Boolean(res?.simulatorEnabled);
      const isLocalDemo =
        typeof auth !== 'undefined' &&
        (auth.getConnectionMode?.() === 'demo' || String(auth.getCurrentUser?.()?.id || '').startsWith('mock-'));
      s.demoMode = Boolean(res?.demoMode || isLocalDemo);
      if (!s.merchant) {
        s.activeTab = 'settings';
      } else {
        await Promise.all([
          CollectPage._loadIntents(true),
          CollectPage._loadMatchableIntents(),
          CollectPage._loadReconciliation(),
          CollectPage._loadApiKeys()
        ]);
      }
    } catch (err) {
      if (CollectPage._isNotActivatedError(err)) {
        s.notActivated = true;
        s.notActivatedMessage =
          err.message || 'Tính năng Thu tiền VietQR chưa được kích hoạt trên cơ sở dữ liệu.';
      } else {
        s.notActivated = true;
        s.notActivatedMessage =
          err?.message || 'Không thể kết nối dịch vụ Thu tiền VietQR lúc này.';
      }
    }
  },

  async _loadIntents(reset = true) {
    const s = CollectPage._state;
    if (!s.merchant) return;
    try {
      const res = await api.collect.listIntents({
        limit: 15,
        cursor: reset ? undefined : s.intentsCursor,
        status: s.statusFilter || undefined
      });
      const rows = res?.data || [];
      s.intents = reset ? rows : [...s.intents, ...rows];
      s.intentsCursor = res?.nextCursor || null;
      s.intentsHasMore = Boolean(res?.hasMore);
    } catch (err) {
      if (CollectPage._isNotActivatedError(err)) {
        s.notActivated = true;
        s.notActivatedMessage = err.message;
      }
    }
  },

  async _loadMatchableIntents() {
    const s = CollectPage._state;
    if (!s.merchant) return;
    try {
      const res = await api.collect.listIntents({ limit: 50 });
      s.matchableIntents = (res?.data || []).filter((it) => it.status !== 'CANCELLED');
      s.matchableIntentsLoaded = true;
    } catch {
      s.matchableIntents = [];
      s.matchableIntentsLoaded = false;
    }
  },

  async _loadReconciliation() {
    const s = CollectPage._state;
    if (!s.merchant) return;
    try {
      s.reconciliation = await api.collect.getReconciliation(s.reconDate);
    } catch (err) {
      if (CollectPage._isNotActivatedError(err)) {
        s.notActivated = true;
        s.notActivatedMessage = err.message;
      }
    }
  },

  async _loadApiKeys() {
    const s = CollectPage._state;
    if (!s.merchant) return;
    try {
      const res = await api.collect.listApiKeys();
      s.apiKeys = res?.data || [];
    } catch {
      s.apiKeys = [];
    }
  },

  _renderRoot() {
    const root = document.getElementById('collect-root');
    const badgeEl = document.getElementById('collect-mode-badge');
    if (!root) return;
    const s = CollectPage._state;

    if (badgeEl) {
      const badges = [];
      if (s.demoMode) {
        badges.push(
          `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-status-warning/15 text-status-warning border border-status-warning/40">
             <i data-lucide="flask-conical" class="w-3.5 h-3.5"></i> Mô phỏng · Cửa hàng Demo dùng chung
           </span>`
        );
      }
      if (s.simulatorEnabled) {
        badges.push(
          `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-status-warning/15 text-status-warning border border-status-warning/40">
             <i data-lucide="flask-conical" class="w-3.5 h-3.5"></i> Chế độ Mô phỏng (PAYMENTS_SIMULATOR=1)
           </span>`
        );
      }
      badgeEl.innerHTML = badges.length
        ? `<div class="flex flex-wrap items-center justify-end gap-2">${badges.join('')}</div>`
        : '';
    }

    if (s.notActivated) {
      root.innerHTML = `
        <div class="max-w-xl mx-auto py-8 text-center">
          <div class="w-16 h-16 rounded-2xl bg-status-warning/15 border border-status-warning/40 flex items-center justify-center mx-auto mb-5 text-status-warning">
            <i data-lucide="database" class="w-8 h-8"></i>
          </div>
          <h3 class="text-xl font-bold text-white mb-2">Tính năng Thu tiền VietQR chưa được kích hoạt</h3>
          <p class="text-[14px] text-ai-muted leading-relaxed mb-6">${CollectPage._esc(s.notActivatedMessage)}</p>
          <div class="bg-black/30 border border-white/10 rounded-2xl p-4 text-left text-[12px] font-mono text-ai-muted space-y-1.5 mb-6">
            <div class="text-white font-semibold mb-1">Quản trị viên cần áp dụng migration cơ sở dữ liệu:</div>
            <div>1. Chạy migration <span class="text-status-highlight">20261212000000_vietqr_payments_ledger</span></div>
            <div>2. Cấu hình biến môi trường <span class="text-status-highlight">PAYMENTS_ENCRYPTION_KEY</span></div>
            <div>3. Tải lại trang để thiết lập tài khoản ngân hàng nhận tiền</div>
          </div>
          <button id="btn-collect-retry" class="px-6 py-3 rounded-xl bg-status-highlight/20 hover:bg-status-highlight/30 text-status-highlight border border-status-highlight/40 font-bold text-sm transition-all">
            Kiểm tra lại
          </button>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      document.getElementById('btn-collect-retry')?.addEventListener('click', async () => {
        await CollectPage._loadBootstrap();
        CollectPage._renderRoot();
      });
      return;
    }

    const unmatchedCount = s.reconciliation?.unmatchedEvents?.length || 0;
    const tabs = [
      { id: 'charge', icon: 'qr-code', label: 'Tạo mã thu tiền', disabled: !s.merchant },
      { id: 'list', icon: 'list', label: 'Danh sách thu', disabled: !s.merchant },
      { id: 'unmatched', icon: 'alert-triangle', label: `Chưa khớp (${unmatchedCount})`, disabled: !s.merchant },
      { id: 'recon', icon: 'scale', label: 'Đối soát ngày', disabled: !s.merchant },
      { id: 'settings', icon: 'store', label: 'Cửa hàng & API Keys', disabled: false }
    ];

    root.className = 'space-y-6';
    const demoBannerHtml = s.demoMode
      ? `
        <div id="collect-demo-banner" class="rounded-2xl px-4 py-3 bg-status-warning/15 border border-status-warning/40 text-[13px] flex items-start gap-3">
          <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-status-warning/15 text-status-warning border border-status-warning/40 shrink-0 mt-0.5">
            <i data-lucide="flask-conical" class="w-3 h-3"></i> Mô phỏng
          </span>
          <div class="text-white/90 leading-relaxed">
            <b class="text-status-warning">Cửa hàng Demo dùng chung:</b>
            Cửa hàng này dùng thông tin ngân hàng giả lập cố định
            (<span class="font-mono text-white">${CollectPage._esc(s.merchant?.accountNumber || '0000000000')} · ${CollectPage._esc(s.merchant?.accountName || 'NEOVIET DEMO')}</span>)
            — không phải tài khoản thật và không thể chỉnh sửa hoặc quản lý khóa API.
          </div>
        </div>
      `
      : '';

    root.innerHTML = `
      ${demoBannerHtml}
      <div class="flex flex-wrap gap-2">
        ${tabs
          .map(
            (t) => `
          <button data-collect-tab="${t.id}" ${t.disabled ? 'disabled' : ''}
            class="px-4 py-2.5 rounded-xl text-[13px] font-semibold flex items-center gap-2 transition-all border ${
              s.activeTab === t.id
                ? 'bg-status-highlight/20 text-status-highlight border-status-highlight/50'
                : t.disabled
                  ? 'bg-white/5 text-ai-muted/40 border-white/5 cursor-not-allowed'
                  : 'bg-ai-surface text-ai-muted border-white/10 hover:text-white hover:border-white/25'
            }">
            <i data-lucide="${t.icon}" class="w-4 h-4"></i>
            <span>${t.label}</span>
          </button>
        `
          )
          .join('')}
      </div>
      <div id="collect-tab-body"></div>
    `;

    root.querySelectorAll('[data-collect-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextTab = btn.getAttribute('data-collect-tab');
        if (!nextTab || btn.disabled) return;
        CollectPage._stopPolling();
        s.activeTab = nextTab;
        if (nextTab === 'list') await CollectPage._loadIntents(true);
        if (nextTab === 'unmatched') {
          await Promise.all([CollectPage._loadReconciliation(), CollectPage._loadMatchableIntents()]);
        }
        if (nextTab === 'recon') await CollectPage._loadReconciliation();
        if (nextTab === 'settings') await CollectPage._loadApiKeys();
        CollectPage._renderRoot();
      });
    });

    const body = document.getElementById('collect-tab-body');
    if (s.activeTab === 'charge') CollectPage._renderChargeTab(body);
    else if (s.activeTab === 'list') CollectPage._renderListTab(body);
    else if (s.activeTab === 'unmatched') CollectPage._renderUnmatchedTab(body);
    else if (s.activeTab === 'recon') CollectPage._renderReconTab(body);
    else CollectPage._renderSettingsTab(body);

    if (window.lucide) lucide.createIcons();
  },

  _renderChargeTab(body) {
    const s = CollectPage._state;
    const intent = s.currentIntent;
    const safeSvg =
      intent && typeof intent.qrSvg === 'string' && intent.qrSvg.startsWith('<svg ')
        ? intent.qrSvg
        : '';

    body.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div class="lg:col-span-5 layer-primary rounded-3xl p-6 space-y-5">
          <div>
            <h3 class="text-white font-bold text-[17px]">Tạo yêu cầu thu tiền VietQR</h3>
            <p class="text-[12px] text-ai-muted mt-1">
              Tài khoản nhận: <b class="text-white">${CollectPage._esc(s.merchant.bankName || s.merchant.bankBin)}</b> ·
              <span class="font-mono text-status-highlight">${CollectPage._esc(s.merchant.accountNumber)}</span>
            </p>
          </div>
          <form id="collect-charge-form" class="space-y-4">
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase tracking-widest mb-2">Số tiền (VND, số nguyên)</label>
              <input type="number" id="charge-amount" min="1000" step="1000" required placeholder="Ví dụ: 150000"
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3.5 text-2xl font-bold text-status-highlight outline-none focus:border-status-highlight/50">
            </div>
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase tracking-widest mb-2">Mô tả đơn hàng</label>
              <input type="text" id="charge-desc" maxlength="200" placeholder="Ví dụ: Bàn 04 - 2 cà phê sữa đá"
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white outline-none focus:border-status-highlight/50">
            </div>
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase tracking-widest mb-2">Thời hạn thanh toán</label>
              <select id="charge-expiry" class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white outline-none">
                <option value="300">5 phút</option>
                <option value="900" selected>15 phút (Khuyến nghị)</option>
                <option value="1800">30 phút</option>
                <option value="3600">60 phút</option>
              </select>
            </div>
            <button type="submit" id="btn-create-charge" class="w-full bg-status-highlight text-black py-3.5 rounded-xl font-bold hover:opacity-90 transition-all">
              TẠO MÃ VIETQR
            </button>
          </form>
        </div>

        <div class="lg:col-span-7 layer-secondary rounded-3xl p-6">
          ${
            intent
              ? `
            <div class="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/10 mb-5">
              <div>
                <div class="text-[12px] text-ai-muted">Mã đối chiếu (Nội dung chuyển khoản)</div>
                <div class="text-xl font-mono font-bold text-status-highlight tracking-wider">${CollectPage._esc(intent.referenceCode)}</div>
              </div>
              <div id="live-intent-status">${CollectPage._statusBadge(intent.status)}</div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
              <div class="flex flex-col items-center">
                <div class="bg-white p-4 rounded-2xl shadow-lg inline-block">${safeSvg}</div>
                <div class="text-[11px] text-ai-muted mt-2">Quét bằng bất kỳ ứng dụng ngân hàng Việt Nam</div>
              </div>
              <div class="space-y-3 text-[13px]">
                <div class="flex justify-between py-2 border-b border-white/5">
                  <span class="text-ai-muted">Số tiền yêu cầu</span>
                  <span class="text-white font-bold text-[16px]">${CollectPage._fmtVnd(intent.amountVnd)}</span>
                </div>
                <div class="flex justify-between py-2 border-b border-white/5">
                  <span class="text-ai-muted">Đã nhận</span>
                  <span id="live-intent-received" class="text-status-success font-bold">${CollectPage._fmtVnd(intent.receivedAmountVnd)}</span>
                </div>
                <div class="flex justify-between py-2 border-b border-white/5">
                  <span class="text-ai-muted">Chủ tài khoản</span>
                  <span class="text-white font-medium">${CollectPage._esc(s.merchant.accountName)}</span>
                </div>
                <div class="flex justify-between py-2 border-b border-white/5">
                  <span class="text-ai-muted">Hết hạn lúc</span>
                  <span class="text-white font-mono text-[12px]">${new Date(intent.expiresAt).toLocaleTimeString('vi-VN')}</span>
                </div>
                <div class="flex gap-2 pt-2">
                  <button id="btn-copy-ref" class="flex-1 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Sao chép mã</button>
                  ${
                    intent.status === 'CREATED'
                      ? `<button id="btn-cancel-current" class="px-4 py-2.5 rounded-xl bg-status-alert/15 hover:bg-status-alert/25 text-status-alert border border-status-alert/30 text-xs font-bold">Hủy yêu cầu</button>`
                      : ''
                  }
                </div>
              </div>
            </div>

            ${
              s.simulatorEnabled
                ? `
              <div class="mt-6 pt-5 border-t border-status-warning/30 bg-status-warning/5 rounded-2xl p-4">
                <div class="flex items-center justify-between mb-3">
                  <span class="text-[12px] font-bold text-status-warning uppercase tracking-wider flex items-center gap-1.5">
                    <i data-lucide="flask-conical" class="w-4 h-4"></i> Mô phỏng sự kiện ngân hàng (Chỉ dùng kiểm thử)
                  </span>
                </div>
                <div class="flex flex-wrap gap-2">
                  <button data-sim-type="exact" class="px-3 py-2 rounded-lg bg-status-warning/20 hover:bg-status-warning/30 text-status-warning border border-status-warning/40 text-xs font-bold">
                    Mô phỏng nhận đủ (${CollectPage._fmtVnd(intent.amountVnd)})
                  </button>
                  <button data-sim-type="under" class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold">
                    Mô phỏng chuyển thiếu (50%)
                  </button>
                  <button data-sim-type="over" class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold">
                    Mô phỏng chuyển thừa (+10.000 ₫)
                  </button>
                  <button data-sim-type="unknown" class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold">
                    Mô phỏng sai nội dung (Chưa khớp)
                  </button>
                </div>
              </div>
            `
                : ''
            }
          `
              : `
            <div class="h-full min-h-[300px] flex flex-col items-center justify-center text-center text-ai-muted">
              <i data-lucide="qr-code" class="w-14 h-14 opacity-30 mb-3"></i>
              <p class="text-[14px]">Nhập số tiền bên trái để tạo mã VietQR động kèm theo dõi trạng thái tự động.</p>
            </div>
          `
          }
        </div>
      </div>
    `;

    document.getElementById('collect-charge-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById('charge-amount').value);
      const description = document.getElementById('charge-desc').value.trim();
      const expiresInSeconds = Number(document.getElementById('charge-expiry').value);
      if (!Number.isInteger(amount) || amount <= 0) {
        if (window.Toast) Toast.error('Số tiền phải là số nguyên dương VND.');
        return;
      }
      const btn = document.getElementById('btn-create-charge');
      btn.disabled = true;
      btn.textContent = 'ĐANG TẠO MÃ...';
      try {
        const key = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `ui-${Date.now()}`;
        const created = await api.collect.createIntent(
          { amountVnd: amount, description: description || undefined, expiresInSeconds },
          key
        );
        s.currentIntent = created;
        await CollectPage._loadIntents(true);
        CollectPage._renderRoot();
        CollectPage._startPollingCurrentIntent();
      } catch (err) {
        if (window.Toast) Toast.error(err.message || 'Không thể tạo yêu cầu thu tiền.');
        btn.disabled = false;
        btn.textContent = 'TẠO MÃ VIETQR';
      }
    });

    document.getElementById('btn-copy-ref')?.addEventListener('click', () => {
      if (intent && navigator.clipboard) {
        navigator.clipboard.writeText(intent.referenceCode).catch(() => {});
        if (window.Toast) Toast.success(`Đã sao chép mã ${intent.referenceCode}`);
      }
    });

    document.getElementById('btn-cancel-current')?.addEventListener('click', async () => {
      if (!intent) return;
      try {
        const cancelled = await api.collect.cancelIntent(intent.id);
        s.currentIntent = { ...intent, ...cancelled };
        CollectPage._stopPolling();
        await CollectPage._loadIntents(true);
        CollectPage._renderRoot();
      } catch (err) {
        if (window.Toast) Toast.error(err.message || 'Không thể hủy yêu cầu.');
      }
    });

    body.querySelectorAll('[data-sim-type]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!intent) return;
        const type = btn.getAttribute('data-sim-type');
        let amountVnd = intent.amountVnd;
        let content = `${intent.referenceCode} thanh toan don hang`;
        if (type === 'under') amountVnd = Math.max(1000, Math.floor(intent.amountVnd / 2));
        if (type === 'over') amountVnd = intent.amountVnd + 10000;
        if (type === 'unknown') content = 'KHACH CHUYEN KHOAN KHONG GHI MA';

        btn.disabled = true;
        try {
          await api.collect.simulateBankEvent({ amountVnd, content, transferType: 'in' });
          if (window.Toast) Toast.success('Đã gửi sự kiện ngân hàng mô phỏng.');
          await CollectPage._refreshCurrentIntent();
          await CollectPage._loadReconciliation();
          CollectPage._renderRoot();
        } catch (err) {
          if (window.Toast) Toast.error(err.message || 'Mô phỏng thất bại.');
        } finally {
          btn.disabled = false;
        }
      });
    });

    if (intent && (intent.status === 'CREATED' || intent.status === 'UNDERPAID')) {
      CollectPage._startPollingCurrentIntent();
    }
  },

  async _refreshCurrentIntent() {
    const s = CollectPage._state;
    if (!s.currentIntent) return;
    if (window.state && state.currentPage !== 'collect') {
      CollectPage._stopPolling();
      return;
    }
    try {
      const latest = await api.collect.getIntent(s.currentIntent.id);
      if (!latest) return;
      const changed =
        latest.status !== s.currentIntent.status ||
        latest.receivedAmountVnd !== s.currentIntent.receivedAmountVnd;
      s.currentIntent = latest;
      if (changed) {
        if (latest.status === 'PAID' || latest.status === 'OVERPAID') {
          CollectPage._stopPolling();
          if (window.Toast) Toast.success(`Đã nhận tiền cho mã ${latest.referenceCode}!`);
        } else if (latest.status === 'EXPIRED' || latest.status === 'CANCELLED') {
          CollectPage._stopPolling();
        }
        CollectPage._renderRoot();
      }
    } catch {
      // Ignore transient poll errors
    }
  },

  _startPollingCurrentIntent() {
    CollectPage._stopPolling();
    CollectPage._state.pollTimer = setInterval(() => {
      CollectPage._refreshCurrentIntent();
    }, 3000);
  },

  _renderListTab(body) {
    const s = CollectPage._state;
    body.innerHTML = `
      <div class="layer-primary rounded-3xl p-6 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h3 class="text-white font-bold text-[17px]">Danh sách yêu cầu thu tiền</h3>
          <div class="flex items-center gap-2">
            <select id="collect-status-filter" class="bg-ai-surface border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <option value="" ${s.statusFilter === '' ? 'selected' : ''}>Tất cả trạng thái</option>
              <option value="CREATED" ${s.statusFilter === 'CREATED' ? 'selected' : ''}>Chờ thanh toán</option>
              <option value="UNDERPAID" ${s.statusFilter === 'UNDERPAID' ? 'selected' : ''}>Chuyển thiếu</option>
              <option value="PAID" ${s.statusFilter === 'PAID' ? 'selected' : ''}>Đã thanh toán</option>
              <option value="OVERPAID" ${s.statusFilter === 'OVERPAID' ? 'selected' : ''}>Chuyển thừa</option>
              <option value="EXPIRED" ${s.statusFilter === 'EXPIRED' ? 'selected' : ''}>Hết hạn</option>
              <option value="CANCELLED" ${s.statusFilter === 'CANCELLED' ? 'selected' : ''}>Đã hủy</option>
            </select>
            <button id="btn-reload-intents" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold">Làm mới</button>
          </div>
        </div>

        ${
          s.intents.length === 0
            ? `<div class="py-12 text-center text-ai-muted text-sm">Chưa có yêu cầu thu tiền nào.</div>`
            : `
          <div class="overflow-x-auto">
            <table class="w-full text-left text-[13px]">
              <thead class="text-[11px] font-mono uppercase text-ai-muted border-b border-white/10">
                <tr>
                  <th class="py-3 pr-3">Mã đối chiếu</th>
                  <th class="py-3 pr-3">Số tiền</th>
                  <th class="py-3 pr-3">Đã nhận</th>
                  <th class="py-3 pr-3">Trạng thái</th>
                  <th class="py-3 pr-3">Mô tả</th>
                  <th class="py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-white/5">
                ${s.intents
                  .map(
                    (it) => `
                  <tr class="hover:bg-white/5">
                    <td class="py-3 pr-3 font-mono text-status-highlight font-semibold">${CollectPage._esc(it.referenceCode)}</td>
                    <td class="py-3 pr-3 text-white font-bold">${CollectPage._fmtVnd(it.amountVnd)}</td>
                    <td class="py-3 pr-3 text-status-success">${CollectPage._fmtVnd(it.receivedAmountVnd)}</td>
                    <td class="py-3 pr-3">${CollectPage._statusBadge(it.status)}</td>
                    <td class="py-3 pr-3 text-ai-muted max-w-[200px] truncate">${CollectPage._esc(it.description || '—')}</td>
                    <td class="py-3 text-right whitespace-nowrap space-x-2">
                      <button data-open-intent="${CollectPage._esc(it.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs">Xem QR</button>
                      ${
                        it.status === 'CREATED'
                          ? `<button data-cancel-intent="${CollectPage._esc(it.id)}" class="px-2.5 py-1 rounded-lg bg-status-alert/15 hover:bg-status-alert/25 text-status-alert text-xs">Hủy</button>`
                          : ''
                      }
                    </td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          ${
            s.intentsHasMore
              ? `<div class="pt-3 text-center">
                   <button id="btn-load-more-intents" class="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Tải thêm</button>
                 </div>`
              : ''
          }
        `
        }
      </div>
    `;

    document.getElementById('collect-status-filter')?.addEventListener('change', async (e) => {
      s.statusFilter = e.target.value;
      await CollectPage._loadIntents(true);
      CollectPage._renderRoot();
    });
    document.getElementById('btn-reload-intents')?.addEventListener('click', async () => {
      await CollectPage._loadIntents(true);
      CollectPage._renderRoot();
    });
    document.getElementById('btn-load-more-intents')?.addEventListener('click', async () => {
      await CollectPage._loadIntents(false);
      CollectPage._renderRoot();
    });
    body.querySelectorAll('[data-open-intent]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-open-intent');
        try {
          s.currentIntent = await api.collect.getIntent(id);
          s.activeTab = 'charge';
          CollectPage._renderRoot();
        } catch (err) {
          if (window.Toast) Toast.error(err.message || 'Không thể tải chi tiết.');
        }
      });
    });
    body.querySelectorAll('[data-cancel-intent]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-cancel-intent');
        try {
          await api.collect.cancelIntent(id);
          if (window.Toast) Toast.success('Đã hủy yêu cầu thu tiền.');
          await CollectPage._loadIntents(true);
          CollectPage._renderRoot();
        } catch (err) {
          if (window.Toast) Toast.error(err.message || 'Không thể hủy.');
        }
      });
    });
  },

  _renderUnmatchedTab(body) {
    const s = CollectPage._state;
    const unmatched = s.reconciliation?.unmatchedEvents || [];
    const matchableIntents = s.matchableIntentsLoaded
      ? s.matchableIntents
      : s.intents.filter((it) => it.status !== 'CANCELLED');

    body.innerHTML = `
      <div class="layer-primary rounded-3xl p-6 space-y-4">
        <div class="flex items-center justify-between">
          <div>
            <h3 class="text-white font-bold text-[17px]">Giao dịch ngân hàng chưa khớp</h3>
            <p class="text-xs text-ai-muted mt-0.5">Các khoản tiền vào sai nội dung hoặc chuyển trễ sau khi hết hạn (đang ghi nhận tại tài khoản tạm giữ)</p>
          </div>
          <button id="btn-reload-unmatched" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold">Làm mới</button>
        </div>

        ${
          unmatched.length === 0
            ? `<div class="py-12 text-center text-status-success text-sm">Không có giao dịch nào chưa khớp!</div>`
            : `<div class="space-y-4">
                ${unmatched
                  .map(
                    (ev) => `
                  <div class="layer-tertiary rounded-2xl p-4 space-y-3 border border-status-warning/20">
                    <div class="flex flex-wrap justify-between gap-2">
                      <div>
                        <span class="text-lg font-bold text-status-warning">${CollectPage._fmtVnd(ev.amountVnd)}</span>
                        <span class="ml-2 text-xs font-mono text-ai-muted">#${CollectPage._esc(ev.providerEventId)}</span>
                      </div>
                      <span class="text-xs text-ai-muted">${new Date(ev.receivedAt).toLocaleString('vi-VN')}</span>
                    </div>
                    <div class="text-sm text-white">Nội dung: <span class="font-mono text-status-highlight">${CollectPage._esc(ev.content)}</span></div>
                    ${ev.matchNote ? `<div class="text-xs text-ai-muted">Ghi chú hệ thống: ${CollectPage._esc(ev.matchNote)}</div>` : ''}
                    <form data-match-form="${CollectPage._esc(ev.id)}" class="grid grid-cols-1 md:grid-cols-12 gap-2 pt-2">
                      <select name="paymentIntentId" required class="md:col-span-5 bg-ai-surface border border-white/10 rounded-xl px-3 py-2 text-xs text-white">
                        <option value="">-- Chọn yêu cầu thu tiền để khớp --</option>
                        ${matchableIntents
                          .map(
                            (it) =>
                              `<option value="${CollectPage._esc(it.id)}">${CollectPage._esc(it.referenceCode)} · ${CollectPage._fmtVnd(it.amountVnd)} (${CollectPage._esc(it.status)})</option>`
                          )
                          .join('')}
                      </select>
                      <input type="text" name="reason" required maxlength="300" placeholder="Lý do khớp thủ công (lưu kiểm toán)..."
                             class="md:col-span-5 bg-ai-surface border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none">
                      <button type="submit" class="md:col-span-2 bg-status-highlight text-black rounded-xl py-2 px-3 text-xs font-bold">Khớp thủ công</button>
                    </form>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </div>
    `;

    document.getElementById('btn-reload-unmatched')?.addEventListener('click', async () => {
      await Promise.all([
        CollectPage._loadIntents(true),
        CollectPage._loadMatchableIntents(),
        CollectPage._loadReconciliation()
      ]);
      CollectPage._renderRoot();
    });

    body.querySelectorAll('[data-match-form]').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const bankEventId = form.getAttribute('data-match-form');
        const paymentIntentId = form.elements.paymentIntentId.value;
        const reason = form.elements.reason.value.trim();
        try {
          await api.collect.manualMatch(bankEventId, { paymentIntentId, reason });
          if (window.Toast) Toast.success('Đã khớp thủ công và ghi bút toán điều chỉnh sổ cái.');
          await Promise.all([
            CollectPage._loadIntents(true),
            CollectPage._loadMatchableIntents(),
            CollectPage._loadReconciliation()
          ]);
          CollectPage._renderRoot();
        } catch (err) {
          if (window.Toast) Toast.error(err.message || 'Khớp thủ công thất bại.');
        }
      });
    });
  },

  _renderReconTab(body) {
    const s = CollectPage._state;
    const r = s.reconciliation;
    const dailyAccounts = r?.ledger?.daily?.accounts || {};
    const cumAccounts = r?.ledger?.cumulative?.accounts || {};

    body.innerHTML = `
      <div class="space-y-6">
        <div class="layer-primary rounded-3xl p-6">
          <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
            <div>
              <h3 class="text-white font-bold text-[17px]">Đối soát trong ngày</h3>
              <p class="text-xs text-ai-muted">So sánh yêu cầu thu tiền, biến động ngân hàng SePay và sổ cái kép (giờ Việt Nam UTC+7)</p>
            </div>
            <div class="flex items-center gap-2">
              <input type="date" id="recon-date-input" value="${CollectPage._esc(s.reconDate)}"
                     class="bg-ai-surface border border-white/10 rounded-xl px-3 py-2 text-xs text-white">
              <button id="btn-reload-recon" class="px-4 py-2 rounded-xl bg-status-highlight/20 text-status-highlight border border-status-highlight/40 text-xs font-bold">Xem đối soát</button>
            </div>
          </div>

          ${
            r
              ? `
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
              <div class="layer-tertiary rounded-2xl p-4">
                <div class="text-[11px] font-mono text-ai-muted uppercase">Yêu cầu tạo trong ngày</div>
                <div class="text-xl font-bold text-white mt-1">${r.intents.totalCount} yêu cầu</div>
                <div class="text-xs text-ai-muted mt-1">Kỳ vọng: ${CollectPage._fmtVnd(r.intents.expectedVnd)}</div>
              </div>
              <div class="layer-tertiary rounded-2xl p-4">
                <div class="text-[11px] font-mono text-ai-muted uppercase">Tiền vào ngân hàng (SePay)</div>
                <div class="text-xl font-bold text-status-success mt-1">${CollectPage._fmtVnd(r.bankEvents.incomingVnd)}</div>
                <div class="text-xs text-ai-muted mt-1">${r.bankEvents.incomingCount} giao dịch vào · ${r.bankEvents.outgoingIgnoredCount} tiền ra bỏ qua</div>
              </div>
              <div class="layer-tertiary rounded-2xl p-4">
                <div class="text-[11px] font-mono text-ai-muted uppercase">Cân đối sổ cái (Trial Balance)</div>
                <div class="text-xl font-bold ${r.checks.ledgerBalanced ? 'text-status-success' : 'text-status-alert'} mt-1">
                  ${r.checks.ledgerBalanced ? 'Cân bằng (0 ₫)' : `Lệch ${CollectPage._fmtVnd(r.ledger.cumulative.trialBalanceVnd)}`}
                </div>
                <div class="text-xs text-ai-muted mt-1">Ngân hàng khớp sổ cái: ${r.checks.bankMatchesLedgerDaily ? 'Khớp 100%' : 'Cần kiểm tra'}</div>
              </div>
              <div class="layer-tertiary rounded-2xl p-4">
                <div class="text-[11px] font-mono text-ai-muted uppercase">Chưa khớp đang mở</div>
                <div class="text-xl font-bold ${r.checks.openUnmatchedCount === 0 ? 'text-status-success' : 'text-status-warning'} mt-1">${r.checks.openUnmatchedCount}</div>
                <div class="text-xs text-ai-muted mt-1">Đã khớp trong ngày: ${r.bankEvents.matchedCount}</div>
              </div>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full text-left text-[13px]">
                <thead class="text-[11px] font-mono uppercase text-ai-muted border-b border-white/10">
                  <tr>
                    <th class="py-3">Tài khoản sổ cái</th>
                    <th class="py-3">Loại</th>
                    <th class="py-3 text-right">Phát sinh trong ngày</th>
                    <th class="py-3 text-right">Số dư lũy kế</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-white/5">
                  ${Object.entries(cumAccounts)
                    .map(([code, acc]) => {
                      const d = dailyAccounts[code] || { displayBalanceVnd: 0 };
                      return `
                        <tr>
                          <td class="py-3">
                            <div class="text-white font-semibold">${CollectPage._esc(acc.name)}</div>
                            <div class="text-[11px] font-mono text-ai-muted">${CollectPage._esc(code)}</div>
                          </td>
                          <td class="py-3 text-xs font-mono text-ai-muted">${CollectPage._esc(acc.type)}</td>
                          <td class="py-3 text-right font-mono text-white">${CollectPage._fmtVnd(d.displayBalanceVnd)}</td>
                          <td class="py-3 text-right font-mono text-status-highlight font-bold">${CollectPage._fmtVnd(acc.displayBalanceVnd)}</td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `
              : `<div class="py-8 text-center text-ai-muted">Chưa có dữ liệu đối soát.</div>`
          }
        </div>
      </div>
    `;

    document.getElementById('btn-reload-recon')?.addEventListener('click', async () => {
      s.reconDate = document.getElementById('recon-date-input').value || CollectPage._todayVn();
      await CollectPage._loadReconciliation();
      CollectPage._renderRoot();
    });
  },

  _renderSettingsTab(body) {
    const s = CollectPage._state;
    const m = s.merchant;
    const webhookUrl = m ? `${api.getBaseUrl()}${m.webhookPath}` : '';

    body.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div class="lg:col-span-6 layer-primary rounded-3xl p-6 space-y-5">
          <div>
            <h3 class="text-white font-bold text-[17px]">Thiết lập cửa hàng & Tài khoản nhận tiền</h3>
            <p class="text-xs text-ai-muted mt-1">Tiền khách chuyển sẽ đi trực tiếp vào số tài khoản này (NeoViet360 không giữ tiền hộ).</p>
          </div>
          <form id="merchant-setup-form" class="space-y-4">
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase mb-1.5">Tên cửa hàng</label>
              <input type="text" id="m-name" required maxlength="120" value="${CollectPage._esc(m?.name || '')}" placeholder="Ví dụ: Cà Phê Phố Cổ"
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white outline-none">
            </div>
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase mb-1.5">Ngân hàng (NAPAS BIN)</label>
              <select id="m-bin" required class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white outline-none">
                <option value="">-- Chọn ngân hàng --</option>
                ${s.banks
                  .map(
                    (b) =>
                      `<option value="${CollectPage._esc(b.bin)}" ${m?.bankBin === b.bin ? 'selected' : ''}>${CollectPage._esc(b.name)} (${CollectPage._esc(b.code)} - ${CollectPage._esc(b.bin)})</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase mb-1.5">Số tài khoản nhận tiền</label>
              <input type="text" id="m-acc-num" required value="${CollectPage._esc(m?.accountNumber || '')}" placeholder="Ví dụ: 1017588888"
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white font-mono outline-none">
            </div>
            <div>
              <label class="block text-[11px] font-mono text-ai-muted uppercase mb-1.5">Tên chủ tài khoản</label>
              <input type="text" id="m-acc-name" required value="${CollectPage._esc(m?.accountName || '')}" placeholder="NGUYEN VAN A"
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white uppercase outline-none">
            </div>
            <button type="submit" ${s.demoMode ? 'disabled' : ''} class="w-full py-3.5 rounded-xl font-bold ${
              s.demoMode
                ? 'bg-white/10 text-ai-muted cursor-not-allowed'
                : 'bg-status-highlight text-black'
            }">
              ${
                s.demoMode
                  ? 'CỬA HÀNG DEMO CỐ ĐỊNH (KHÔNG THỂ CHỈNH SỬA)'
                  : m
                    ? 'CẬP NHẬT CỬA HÀNG'
                    : 'KÍCH HOẠT THU TIỀN VIETQR'
              }
            </button>
          </form>

          ${
            m
              ? `
            <div class="pt-4 border-t border-white/10 space-y-3">
              <div class="text-xs font-bold text-white uppercase tracking-wider">Cấu hình SePay Webhook</div>
              <div class="bg-black/30 rounded-xl p-3 font-mono text-[11px] text-status-highlight break-all">${CollectPage._esc(webhookUrl)}</div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs text-ai-muted">Hỗ trợ HMAC-SHA256 và Authorization: Apikey</span>
                <button id="btn-rotate-secret" class="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold">Đổi khóa Webhook</button>
              </div>
              ${
                s.lastRevealedSecret
                  ? `<div class="p-3 rounded-xl bg-status-warning/15 border border-status-warning/40 text-xs">
                       <div class="font-bold text-status-warning mb-1">Khóa Webhook SePay (chỉ hiển thị 1 lần):</div>
                       <div class="font-mono text-white break-all select-all">${CollectPage._esc(s.lastRevealedSecret)}</div>
                     </div>`
                  : ''
              }
            </div>
          `
              : ''
          }
        </div>

        <div class="lg:col-span-6 layer-secondary rounded-3xl p-6 space-y-5">
          <div>
            <h3 class="text-white font-bold text-[17px]">Khóa API tích hợp (/api/v1)</h3>
            <p class="text-xs text-ai-muted mt-1">Dùng cho POS, website hoặc SDK <span class="font-mono">@neoviet360/payments-sdk</span>. Khóa chỉ lưu dạng băm SHA-256.</p>
          </div>
          ${
            m
              ? `
            <form id="api-key-create-form" class="flex gap-2">
              <input type="text" id="apikey-name" required maxlength="80" placeholder="Tên khóa (VD: Máy POS Quầy 1)"
                     class="flex-1 bg-ai-surface border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white outline-none">
              <button type="submit" class="px-4 py-2.5 rounded-xl bg-status-highlight/20 hover:bg-status-highlight/30 text-status-highlight border border-status-highlight/40 text-xs font-bold whitespace-nowrap">
                + Tạo API Key
              </button>
            </form>
            ${
              s.lastRevealedApiKey
                ? `<div class="p-3 rounded-xl bg-status-success/15 border border-status-success/40 text-xs">
                     <div class="font-bold text-status-success mb-1">Khóa API mới (chỉ hiển thị 1 lần — hãy sao chép ngay):</div>
                     <div class="font-mono text-white break-all select-all">${CollectPage._esc(s.lastRevealedApiKey)}</div>
                   </div>`
                : ''
            }
            <div class="space-y-2.5">
              ${
                s.apiKeys.length === 0
                  ? `<div class="text-xs text-ai-muted py-6 text-center">Chưa có khóa API nào.</div>`
                  : s.apiKeys
                      .map(
                        (k) => `
                    <div class="layer-tertiary rounded-xl p-3.5 flex items-center justify-between gap-3">
                      <div class="min-w-0">
                        <div class="text-sm font-semibold text-white truncate">${CollectPage._esc(k.name)}</div>
                        <div class="text-[11px] font-mono text-ai-muted">${CollectPage._esc(k.keyPrefix)}••••••••</div>
                      </div>
                      <div class="flex items-center gap-2">
                        ${
                          k.active
                            ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-status-success/15 text-status-success font-bold">Hoạt động</span>
                               <button data-revoke-key="${CollectPage._esc(k.id)}" class="px-2.5 py-1 rounded-lg bg-status-alert/15 hover:bg-status-alert/25 text-status-alert text-xs font-semibold">Thu hồi</button>`
                            : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-ai-muted">Đã thu hồi</span>`
                        }
                      </div>
                    </div>
                  `
                      )
                      .join('')
              }
            </div>
          `
              : `<div class="py-10 text-center text-xs text-ai-muted">Hãy thiết lập thông tin cửa hàng ở bên trái trước khi tạo khóa API.</div>`
          }
        </div>
      </div>
    `;

    document.getElementById('merchant-setup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api.collect.saveMerchant({
          name: document.getElementById('m-name').value.trim(),
          bankBin: document.getElementById('m-bin').value,
          accountNumber: document.getElementById('m-acc-num').value.trim(),
          accountName: document.getElementById('m-acc-name').value.trim()
        });
        s.merchant = res.merchant;
        if (res.webhookSecret) s.lastRevealedSecret = res.webhookSecret;
        if (window.Toast) Toast.success('Đã lưu thông tin cửa hàng thành công!');
        await Promise.all([
          CollectPage._loadIntents(true),
          CollectPage._loadMatchableIntents(),
          CollectPage._loadReconciliation(),
          CollectPage._loadApiKeys()
        ]);
        CollectPage._renderRoot();
      } catch (err) {
        if (window.Toast) Toast.error(err.message || 'Không thể lưu thông tin cửa hàng.');
      }
    });

    document.getElementById('btn-rotate-secret')?.addEventListener('click', async () => {
      try {
        const res = await api.collect.rotateWebhookSecret();
        s.lastRevealedSecret = res.webhookSecret;
        if (window.Toast) Toast.success('Đã tạo khóa Webhook SePay mới.');
        CollectPage._renderRoot();
      } catch (err) {
        if (window.Toast) Toast.error(err.message || 'Không thể xoay khóa.');
      }
    });

    document.getElementById('api-key-create-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('apikey-name').value.trim();
      try {
        const res = await api.collect.createApiKey({ name });
        s.lastRevealedApiKey = res.rawKey;
        await CollectPage._loadApiKeys();
        if (window.Toast) Toast.success('Đã tạo API key mới.');
        CollectPage._renderRoot();
      } catch (err) {
        if (window.Toast) Toast.error(err.message || 'Không thể tạo API key.');
      }
    });

    body.querySelectorAll('[data-revoke-key]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const keyId = btn.getAttribute('data-revoke-key');
        try {
          await api.collect.revokeApiKey(keyId);
          await CollectPage._loadApiKeys();
          if (window.Toast) Toast.success('Đã thu hồi khóa API.');
          CollectPage._renderRoot();
        } catch (err) {
          if (window.Toast) Toast.error(err.message || 'Không thể thu hồi khóa.');
        }
      });
    });
  }
};

window.CollectPage = CollectPage;
