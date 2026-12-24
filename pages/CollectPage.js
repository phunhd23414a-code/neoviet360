// pages/CollectPage.js — Trang "Thu tiền" (VietQR + SePay + Đối soát sổ cái kép)
const collectInitialState = () => ({
  activeTab: 'charge',
  merchant: null,
  banks: [],
  demoMode: false,
  simulatorEnabled: false,
  notActivated: false,
  notActivatedMessage: '',
  loadError: '', // the page could not reach the server
  errors: { intents: '', reconciliation: '', apiKeys: '' }, // a list that could not be loaded must not look empty
  turn: 0, // the latest tab click; an older one that finishes later is ignored
  pollFailures: 0,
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

  // Server status -> label, tone of the label, icon, and the one word read from across the counter.
  STATUS: {
    CREATED: ['Chờ thanh toán', 'note', 'hourglass', 'Đang chờ thanh toán', ''],
    UNDERPAID: ['Chuyển thiếu', 'warn', 'triangle-alert', 'Thiếu', 'under'],
    PAID: ['Đã thanh toán', 'ok', 'circle-check', 'Đã đủ', 'ok'],
    OVERPAID: ['Chuyển thừa', 'warn', 'plus-circle', 'Thừa', 'over'],
    EXPIRED: ['Hết hạn', '', 'hourglass', 'Hết hạn', 'off'],
    CANCELLED: ['Đã hủy', '', 'circle-x', 'Đã hủy', 'off']
  },

  _status(status) {
    const [label, tone, icon, word, stage] = CollectPage.STATUS[status] || [status || 'Không rõ', '', 'circle-help', status || 'Không rõ', 'off'];
    return { label, tone, icon, word, stage };
  },

  // The tab frame, the counter and "Chưa khớp" below write their markup with these four and not with UI.*:
  // tests/payments/review-bugs-regression.test.js runs them without the rest of the app.
  _icon(name) {
    return `<i data-lucide="${name}" class="nv-i"></i>`;
  },

  _statusBadge(status, attrs = '') {
    const { label, tone } = CollectPage._status(status);
    return `<span class="nv-status" data-tone="${tone}" ${attrs}>${CollectPage._esc(label)}</span>`;
  },

  _simulatedTag() {
    return '<span class="nv-status" data-tone="note" title="Dữ liệu mô phỏng, không phải tiền thật">Mô phỏng</span>';
  },

  _money(value) {
    const text = CollectPage._fmtVnd(value);
    return `<span class="nv-amount" style="--len:${text.length}">${text}</span>`;
  },

  _isSimulated() {
    return CollectPage._state.demoMode || CollectPage._state.simulatorEnabled;
  },

  _clock(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? 'Không rõ' : date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  },

  _when(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : `${CollectPage._clock(iso)}, ${date.toLocaleDateString('vi-VN')}`;
  },

  /** Asks before something that cannot be undone. */
  /** The server's notes on a transfer it could not match, in Vietnamese. A note the shop typed stays as it is. */
  _matchNote(note) {
    const text = String(note);
    const [, code] = text.match(/^Unknown reference code: (.+)$/) || [];
    if (code) return `Không có yêu cầu nào mang mã ${code}`;
    if (/^No VietQR reference code/.test(text)) return 'Nội dung chuyển khoản không có mã thu tiền';
    if (text === 'Outgoing transfer ignored') return 'Tiền ra khỏi tài khoản nên không tính là thu tiền';
    const [, cancelled] = text.match(/^Late transfer for cancelled intent (.+)$/) || [];
    if (cancelled) return `Tiền đến sau khi yêu cầu ${cancelled} đã hủy`;
    const [, expired] = text.match(/^Late transfer after expiry for intent (.+)$/) || [];
    return expired ? `Tiền đến sau khi mã ${expired} hết hạn` : text;
  },

  _confirm({ title, text, label, run }) {
    UI.dialog({
      title,
      body: `<p>${UI.esc(text)}</p>`,
      actions: `${UI.button('Quay lại', { attrs: 'data-do="close"' })}${UI.button(label, { kind: 'danger-main', id: 'collect-confirm' })}`
    });
    document.getElementById('collect-confirm').addEventListener('click', async (e) => {
      UI.busy(e.currentTarget);
      await run();
      Modal.close();
    });
  },

  render: async (container) => {
    CollectPage._stopPolling();
    const s = CollectPage._state;
    if (!s.reconDate) s.reconDate = CollectPage._todayVn();

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Thu tiền', tag: '<span id="collect-mode-badge"></span>' })}
      <div id="collect-root">${UI.loading(4, 'Đang tải dữ liệu thu tiền…')}</div>
      <p class="nv-sr" id="collect-live" role="status"></p>
    `);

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
    s.loadError = '';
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
        s.loadError = UI.errorText(err, 'Không thể kết nối dịch vụ Thu tiền VietQR lúc này.');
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
      s.errors.intents = '';
    } catch (err) {
      if (reset) s.intents = []; // the old rows may belong to another filter
      s.errors.intents = UI.errorText(err);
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
      s.errors.reconciliation = '';
    } catch (err) {
      s.reconciliation = null; // never show another day's figures
      s.errors.reconciliation = UI.errorText(err);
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
      s.errors.apiKeys = '';
    } catch (err) {
      s.apiKeys = [];
      s.errors.apiKeys = UI.errorText(err);
    }
  },

  /** Shown instead of the tabs when there is nothing to work with. */
  _renderBlocked(root) {
    const s = CollectPage._state;
    root.innerHTML = s.loadError
      ? UI.empty('Chưa mở được trang Thu tiền', {
          icon: 'wifi',
          text: s.loadError,
          action: UI.button('Thử lại', { kind: 'main', id: 'btn-collect-retry', icon: 'refresh-cw' })
        })
      : `${UI.empty('Tính năng Thu tiền VietQR chưa được kích hoạt', {
          icon: 'store',
          text: s.notActivatedMessage,
          action: UI.button('Kiểm tra lại', { kind: 'main', id: 'btn-collect-retry', icon: 'refresh-cw' })
        })}
        <details class="nv-details"><summary>Hướng dẫn cho quản trị viên</summary>
          <ol class="pay-steps">
            <li>1. Chạy migration cơ sở dữ liệu <span class="nv-code">20261212000000_vietqr_payments_ledger</span></li>
            <li>2. Đặt biến môi trường <span class="nv-code">PAYMENTS_ENCRYPTION_KEY</span></li>
            <li>3. Tải lại trang để nhập tài khoản ngân hàng nhận tiền</li>
          </ol>
        </details>`;
    const retry = document.getElementById('btn-collect-retry');
    retry?.addEventListener('click', async () => {
      UI.busy(retry, 'Đang kiểm tra…');
      await CollectPage._loadBootstrap();
      CollectPage._renderRoot();
    });
  },

  _renderRoot() {
    const root = document.getElementById('collect-root');
    const badgeEl = document.getElementById('collect-mode-badge');
    if (!root) return;
    const s = CollectPage._state;
    const focused = document.activeElement; // drawing again must not throw a keyboard user back to the top

    if (badgeEl) badgeEl.innerHTML = CollectPage._isSimulated() ? CollectPage._simulatedTag() : '';

    if (s.loadError || s.notActivated) {
      CollectPage._renderBlocked(root);
      return;
    }

    const unmatchedCount = s.reconciliation?.unmatchedEvents?.length || 0;
    const tabs = [
      ['charge', 'Tạo mã'],
      ['list', 'Danh sách'],
      ['unmatched', s.reconciliation ? `Chưa khớp (${unmatchedCount})` : 'Chưa khớp'],
      ['recon', 'Đối soát'],
      ['settings', 'Cửa hàng']
    ];
    const demoBannerHtml = s.demoMode
      ? `
        <div id="collect-demo-banner" class="nv-notice pay-after">
          ${CollectPage._icon('info')}
          <div><b>Mô phỏng, cửa hàng Demo dùng chung.</b>
            Tài khoản ${CollectPage._esc(s.merchant?.accountNumber || '0000000000')}, ${CollectPage._esc(s.merchant?.accountName || 'NEOVIET DEMO')}
            là thông tin giả lập cố định, không phải tài khoản thật. Không thể chỉnh sửa hoặc quản lý khóa API.</div>
        </div>
      `
      : '';

    root.innerHTML = `
      <div class="nv-tabs pay-tabs" role="group" aria-label="Các phần của trang Thu tiền">
        ${tabs
          .map(([id, label]) => `<button type="button" class="nv-tab" data-collect-tab="${id}" aria-pressed="${s.activeTab === id}" ${s.merchant || id === 'settings' ? '' : 'disabled'}>${label}</button>`)
          .join('')}
      </div>
      <div id="collect-tab-body"></div>
      ${demoBannerHtml}
    `;

    root.querySelectorAll('[data-collect-tab]').forEach((btn) => {
      if (btn.getAttribute('aria-pressed') === 'true') btn.parentElement.scrollLeft = btn.offsetLeft - btn.parentElement.offsetLeft - 3; // in view on a phone
      btn.addEventListener('click', async () => {
        const nextTab = btn.getAttribute('data-collect-tab');
        if (!nextTab || btn.disabled) return;
        CollectPage._stopPolling();
        s.activeTab = nextTab;
        const turn = ++s.turn;
        if (nextTab !== 'charge') {
          CollectPage._renderRoot();
          document.getElementById('collect-tab-body').innerHTML =
            '<ul class="nv-card" role="status" aria-label="Đang tải…"><li class="nv-wait"></li><li class="nv-wait"></li><li class="nv-wait"></li></ul>';
        }
        if (nextTab === 'list') await CollectPage._loadIntents(true);
        if (nextTab === 'unmatched') {
          await Promise.all([CollectPage._loadReconciliation(), CollectPage._loadMatchableIntents()]);
        }
        if (nextTab === 'recon') await CollectPage._loadReconciliation();
        if (nextTab === 'settings') await CollectPage._loadApiKeys();
        if (turn === s.turn) CollectPage._renderRoot();
      });
    });

    const body = document.getElementById('collect-tab-body');
    if (s.activeTab === 'charge') CollectPage._renderChargeTab(body);
    else if (s.activeTab === 'list') CollectPage._renderListTab(body);
    else if (s.activeTab === 'unmatched') CollectPage._renderUnmatchedTab(body);
    else if (s.activeTab === 'recon') CollectPage._renderReconTab(body);
    else CollectPage._renderSettingsTab(body);

    if (window.lucide) lucide.createIcons();

    if (focused && !focused.isConnected) {
      const tab = focused.getAttribute('data-collect-tab');
      const again = tab ? document.querySelector(`[data-collect-tab="${tab}"]`) : focused.id && document.getElementById(focused.id);
      if (again) again.focus({ preventScroll: true });
    }
  },

  // ---- The counter: one request, its QR code and whether the money is in ----
  _stageHtml(intent) {
    const s = CollectPage._state;
    const { word, icon, stage } = CollectPage._status(intent.status);
    const amount = Number(intent.amountVnd) || 0;
    const received = Number(intent.receivedAmountVnd) || 0;
    const open = intent.status === 'CREATED' || intent.status === 'UNDERPAID';
    const vnd = (n) => CollectPage._fmtVnd(n);
    const line = {
      CREATED: 'Khách quét mã để trả',
      UNDERPAID: `Còn thiếu ${vnd(amount - received)}`,
      PAID: `Đã nhận ${vnd(received)}${intent.paidAt ? ` lúc ${CollectPage._clock(intent.paidAt)}` : ''}`,
      OVERPAID: `Khách chuyển dư ${vnd(received - amount)}`,
      EXPIRED: 'Tạo mã mới để thu',
      CANCELLED: 'Khoản này không thu nữa'
    }[intent.status] || '';
    const waiting = intent.status === 'CREATED' && !received;
    const safeSvg = typeof intent.qrSvg === 'string' && intent.qrSvg.startsWith('<svg ') ? intent.qrSvg : '';
    const closedText = { PAID: 'Đã thu xong', OVERPAID: 'Đã thu xong', EXPIRED: 'Mã đã hết hạn', CANCELLED: 'Mã đã hủy' }[intent.status] || 'Mã đã đóng';
    const qrNote = intent.status === 'UNDERPAID'
      ? `Mã ghi sẵn ${vnd(amount)}. Khách chỉ cần chuyển thêm ${vnd(amount - received)}, giữ nguyên nội dung ${CollectPage._esc(intent.referenceCode)}.`
      : 'Quét bằng ứng dụng ngân hàng bất kỳ';

    return `
      <section class="pay-stage" tabindex="-1" aria-label="Khoản đang thu">
        <div class="pay-qr" data-tone="${stage}" ${open ? '' : 'data-closed'}>
          <div>${safeSvg || (open ? '<p class="nv-empty">Không hiển thị được mã QR. Khách có thể chuyển khoản theo thông tin bên cạnh.</p>' : '')}</div>
          ${open ? `<div class="pay-qr-name"><b>${CollectPage._esc(s.merchant?.name || s.merchant?.accountName)}</b><span>${CollectPage._esc(s.merchant?.bankName || s.merchant?.bankBin)} ${CollectPage._esc(s.merchant?.accountNumber)}</span>
            ${safeSvg ? `<small>${CollectPage._isSimulated() ? 'Mã QR mô phỏng' : qrNote}${intent.status === 'UNDERPAID' && CollectPage._isSimulated() ? `. ${qrNote}` : ''}</small>` : ''}</div>` : `<div class="pay-qr-mark">${CollectPage._icon(intent.status === 'OVERPAID' ? 'circle-check' : icon)}<span>${closedText}</span></div>`}
        </div>
        <div class="pay-panel"><div class="pay-head">
          <div class="pay-state" data-tone="${stage}">
            ${CollectPage._icon(icon)}
            <div><h2>${CollectPage._esc(word)}</h2><p>${line}</p></div>
          </div>
          <div class="nv-notice pay-stale" data-tone="warn" id="collect-stale" role="status" ${s.pollFailures > 1 ? '' : 'hidden'}>${CollectPage._icon('triangle-alert')}<div>Mất kết nối, trạng thái có thể đã cũ. Đang tự thử lại…</div></div>
          <div class="pay-ask"><span class="nv-muted">Số tiền cần thu</span>${CollectPage._money(amount)}</div>
        </div>
        <div class="pay-rest">
          <dl class="nv-facts">
            ${/* the heading already says "waiting" and nothing has come in yet */''}<div ${waiting ? 'hidden' : ''}><dt>Đã nhận</dt><dd id="live-intent-received" class="nv-num">${vnd(received)}</dd></div>
            <div ${waiting ? 'hidden' : ''}><dt>Trạng thái</dt><dd id="live-intent-status">${CollectPage._statusBadge(intent.status)}</dd></div>
            <div><dt>Nội dung</dt><dd class="pay-ref">${CollectPage._esc(intent.referenceCode)}${open ? ` <button type="button" class="nv-tool nv-tx-copy" id="btn-copy-ref" aria-label="Sao chép nội dung chuyển khoản">${CollectPage._icon('copy')}</button>` : ''}</dd></div>
            ${intent.description ? `<div><dt>Mô tả</dt><dd>${CollectPage._esc(intent.description)}</dd></div>` : ''}
            <div><dt>Tài khoản nhận</dt><dd>${CollectPage._esc(s.merchant?.accountName)}<br>${CollectPage._esc(s.merchant?.bankName || s.merchant?.bankBin)} ${CollectPage._esc(s.merchant?.accountNumber)}</dd></div>
            ${intent.status === 'CREATED' || intent.status === 'EXPIRED' ? `<div><dt>Hết hạn lúc</dt><dd>${CollectPage._clock(intent.expiresAt)}</dd></div>` : ''}
          </dl>
          <div class="pay-actions">
            ${open ? '' : `<button type="button" class="nv-btn nv-btn-main" id="btn-next-charge">${CollectPage._icon('plus')}<span>Thu khoản mới</span></button>`}
            ${intent.status === 'CREATED' ? `<button type="button" class="nv-btn nv-btn-danger" id="btn-cancel-current"><span>Hủy yêu cầu</span></button>` : ''}
            ${open && safeSvg ? `<button type="button" class="nv-btn nv-btn-main" id="btn-zoom-qr">${CollectPage._icon('maximize')}<span>Phóng to mã QR</span></button>` : ''}
          </div>
        </div></div>
      </section>
      ${
        s.simulatorEnabled && open
          ? `
        <section class="pay-sim" aria-label="Mô phỏng khách chuyển tiền">
          <h3 class="nv-h3">Mô phỏng khách chuyển tiền</h3>
          <p class="nv-small nv-muted">Chỉ để dùng thử, không có tiền thật.</p>
          <div class="nv-btns">
            <button type="button" class="nv-btn" data-sim-type="exact"><span>${received > 0 ? 'Chuyển nốt' : 'Chuyển đủ'} ${vnd(amount - received)}</span></button>
            ${amount - received >= 2000 ? `<button type="button" class="nv-btn" data-sim-type="under"><span>Chuyển thiếu một nửa</span></button>` : ''}
            <button type="button" class="nv-btn" data-sim-type="over"><span>Chuyển thừa 10.000 ₫</span></button>
            <button type="button" class="nv-btn" data-sim-type="unknown"><span>Chuyển sai nội dung</span></button>
          </div>
        </section>
      `
          : ''
      }
    `;
  },

  /** Draws only the request again, so an amount being typed for the next customer stays. */
  _renderStage() {
    const box = document.getElementById('collect-stage');
    const intent = CollectPage._state.currentIntent;
    if (!box || !intent) return;
    box.innerHTML = CollectPage._stageHtml(intent);
    if (window.lucide) lucide.createIcons();
    CollectPage._bindStage(box);
  },

  _showStage() {
    const stage = document.querySelector('.pay-stage');
    stage?.focus({ preventScroll: true });
    stage?.scrollIntoView?.({ block: 'start' });
  },

  _renderChargeTab(body) {
    const s = CollectPage._state;
    const intent = s.currentIntent;
    // "Danh sách" may be filtered; the short list here never is.
    const recent = (s.statusFilter ? s.matchableIntents : s.intents).filter((it) => it.id !== intent?.id).slice(0, 5);

    body.innerHTML = `
      <div id="collect-stage">${intent ? CollectPage._stageHtml(intent) : ''}</div>
      <div class="nv-split ${intent ? 'pay-after' : ''}">
        <section class="nv-section pay-form" aria-label="${intent ? 'Thu khoản tiếp theo' : 'Tạo mã thu tiền'}">
          <div class="nv-section-head"><h2>${intent ? 'Thu khoản tiếp theo' : 'Tạo mã thu tiền'}</h2></div>
          <form id="collect-charge-form" class="nv-form" novalidate>
            <div class="nv-f">
              <label for="charge-amount">Số tiền cần thu</label>
              <div class="nv-input-box"><input type="number" inputmode="numeric" id="charge-amount" class="nv-input-money" data-money="" min="1000" required placeholder="0" autocomplete="off" aria-describedby="charge-amount-help charge-amount-error"><button type="button" class="pay-zeros" id="btn-charge-zeros" aria-label="Thêm ba số 0">000</button><span class="nv-input-unit" aria-hidden="true">₫</span></div>
              <p class="nv-f-help" id="charge-amount-help">Tối thiểu 1.000 ₫</p>
              <p class="nv-f-error" id="charge-amount-error" role="alert" hidden></p>
            </div>
            <details class="pay-more">
              <summary>Thêm mô tả, đổi thời hạn (15 phút)${CollectPage._icon('chevron-down')}</summary>
              <div>
                <div class="nv-f">
                  <label for="charge-desc">Mô tả đơn hàng</label>
                  <div class="nv-input-box"><input type="text" id="charge-desc" maxlength="200" placeholder="Ví dụ: Bàn 04, 2 cà phê sữa đá"></div>
                </div>
                <div class="nv-f">
                  <label for="charge-expiry">Thời hạn thanh toán</label>
                  <div class="nv-input-box">
                    <select id="charge-expiry">
                      <option value="300">5 phút</option>
                      <option value="900" selected>15 phút</option>
                      <option value="1800">30 phút</option>
                      <option value="3600">60 phút</option>
                    </select>${CollectPage._icon('chevron-down')}
                  </div>
                </div>
              </div>
            </details>
            <div id="charge-problem"></div>
            <button type="submit" id="btn-create-charge" class="nv-btn nv-btn-main nv-btn-block">${CollectPage._icon('qr-code')}<span>Tạo mã QR</span></button>
          </form>
          <p class="nv-f-help">Tiền vào ${CollectPage._esc(s.merchant.bankName || s.merchant.bankBin)} ${CollectPage._esc(s.merchant.accountNumber)}, ${CollectPage._esc(s.merchant.accountName)}</p>
        </section>
        <section class="nv-section" aria-label="Gần đây">
          <div class="nv-section-head"><h2>Gần đây</h2><button type="button" class="nv-more-link" data-collect-go="list">Xem tất cả${CollectPage._icon('arrow-up-right')}</button></div>
          ${
            recent.length
              ? `<ul class="nv-rows">${recent
                  .map((it) => `<li><button type="button" class="nv-row" data-open-intent="${CollectPage._esc(it.id)}">
                    <span class="nv-row-text"><b class="nv-num">${CollectPage._fmtVnd(it.amountVnd)}</b><small>${it.description ? `${CollectPage._esc(it.description)} · ` : ''}${CollectPage._when(it.createdAt)}</small></span>
                    <span class="pay-mark" data-tone="${CollectPage._status(it.status).tone}">${CollectPage._icon(CollectPage._status(it.status).icon)}${CollectPage._esc(CollectPage._status(it.status).label)}</span>
                  </button></li>`)
                  .join('')}</ul>`
              : `<p class="nv-muted">${s.errors.intents ? 'Chưa tải được danh sách.' : `Chưa có khoản thu nào${intent ? ' khác' : ''}.`}</p>`
          }
        </section>
      </div>
    `;

    CollectPage._bindChargeForm();
    CollectPage._bindOpenIntent(body);
    body.querySelectorAll('[data-collect-go]').forEach((link) => link.addEventListener('click', () => document.querySelector('[data-collect-tab="list"]').click()));
    if (intent) CollectPage._bindStage(body);
  },

  _bindChargeForm() {
    const s = CollectPage._state;
    const amountInput = document.getElementById('charge-amount');
    amountInput?.addEventListener('input', () => UI.fieldError('charge-amount'));
    document.getElementById('btn-charge-zeros')?.addEventListener('click', () => {
      const amount = MoneyInput.read(amountInput);
      if (amount > 0 && amount < 1e9) MoneyInput.set(amountInput, amount * 1000);
      amountInput.focus();
      UI.fieldError('charge-amount');
    });

    document.getElementById('collect-charge-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = MoneyInput.read(amountInput);
      const description = document.getElementById('charge-desc').value.trim();
      const expiresInSeconds = Number(document.getElementById('charge-expiry').value);
      const wrong = amount < 1000
        ? 'Nhập từ 1.000 ₫ trở lên.'
        : amount > 999_999_999_999 ? 'Số tiền quá lớn.' : '';
      if (wrong) {
        UI.fieldError('charge-amount', wrong);
        amountInput.focus();
        return;
      }
      const problem = document.getElementById('charge-problem');
      problem.replaceChildren();
      const ready = UI.busy(document.getElementById('btn-create-charge'), 'Đang tạo mã…');
      try {
        const key = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `ui-${Date.now()}`;
        const created = await api.collect.createIntent(
          { amountVnd: amount, description: description || undefined, expiresInSeconds },
          key
        );
        s.currentIntent = created;
        s.pollFailures = 0;
        await CollectPage._loadIntents(true);
        CollectPage._renderRoot();
        CollectPage._startPollingCurrentIntent();
        CollectPage._showStage();
      } catch (err) {
        ready();
        problem.innerHTML = UI.notice(UI.errorText(err, 'Không thể tạo yêu cầu thu tiền.'), { tone: 'bad', title: 'Chưa tạo được mã' });
      }
    });
  },

  _bindStage(box) {
    const s = CollectPage._state;
    const intent = s.currentIntent;

    document.getElementById('btn-next-charge')?.addEventListener('click', () => {
      // A finished request leaves the screen; one still waiting stays above the form.
      if (intent.status !== 'CREATED' && intent.status !== 'UNDERPAID') {
        s.currentIntent = null;
        CollectPage._renderRoot();
      }
      document.getElementById('charge-amount').focus();
    });

    document.getElementById('btn-zoom-qr')?.addEventListener('click', () => {
      const { qrSvg, amountVnd } = CollectPage._state.currentIntent;
      UI.dialog({ title: `Quét để trả ${CollectPage._fmtVnd(amountVnd)}`, size: '2xl', className: 'pay-zoom', body: qrSvg });
    });
    document.getElementById('btn-copy-ref')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(intent.referenceCode);
        Toast.success(`Đã sao chép ${intent.referenceCode}`);
      } catch {
        Toast.error('Trình duyệt không cho sao chép. Bạn chọn và chép nội dung bằng tay nhé.');
      }
    });

    const cancelBtn = document.getElementById('btn-cancel-current');
    cancelBtn?.addEventListener('click', () => CollectPage._confirm({
      ...CollectPage._cancelWords(intent.referenceCode, intent.amountVnd),
      run: async () => {
        try {
          const cancelled = await api.collect.cancelIntent(intent.id);
          if (s.currentIntent?.id === intent.id) {
            s.currentIntent = { ...s.currentIntent, ...cancelled };
            CollectPage._stopPolling();
          }
          await CollectPage._loadIntents(true);
          if (state.currentPage !== 'collect') return;
          CollectPage._renderStage();
          CollectPage._showStage();
        } catch (err) {
          Toast.error(UI.errorText(err, 'Không thể hủy yêu cầu.'));
        }
      }
    }));

    box.querySelectorAll('[data-sim-type]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const type = btn.getAttribute('data-sim-type');
        const left = intent.amountVnd - (Number(intent.receivedAmountVnd) || 0); // the customer may have paid a part already
        let amountVnd = left;
        let content = `${intent.referenceCode} thanh toan don hang`;
        if (type === 'under') amountVnd = Math.max(1000, Math.floor(left / 2));
        if (type === 'over') amountVnd = left + 10000;
        if (type === 'unknown') content = 'KHACH CHUYEN KHOAN KHONG GHI MA';

        btn.disabled = true;
        try {
          await api.collect.simulateBankEvent({ amountVnd, content, transferType: 'in' });
          if (window.Toast) Toast.success(type === 'unknown' ? 'Đã mô phỏng một khoản sai nội dung. Xem ở mục Chưa khớp.' : 'Đã gửi sự kiện ngân hàng mô phỏng.');
          await CollectPage._refreshCurrentIntent();
          await CollectPage._loadReconciliation();
          CollectPage._renderRoot();
        } catch (err) {
          if (window.Toast) Toast.error(UI.errorText(err, 'Mô phỏng thất bại.'));
        } finally {
          btn.disabled = false;
        }
      });
    });

    if (intent.status === 'CREATED' || intent.status === 'UNDERPAID') CollectPage._startPollingCurrentIntent();
  },

  _cancelWords: (code, amount) => ({
    title: 'Hủy yêu cầu thu tiền?',
    text: `Mã ${code || 'này'}${amount ? `, ${CollectPage._fmtVnd(amount)},` : ''} sẽ không thu được nữa và không mở lại được. Nếu khách đã quét, bạn báo khách đừng chuyển.`,
    label: 'Hủy yêu cầu'
  }),

  _bindOpenIntent(body) {
    const s = CollectPage._state;
    body.querySelectorAll('[data-open-intent]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          s.currentIntent = await api.collect.getIntent(btn.getAttribute('data-open-intent'));
          s.pollFailures = 0;
          s.activeTab = 'charge';
          CollectPage._renderRoot();
          CollectPage._showStage();
        } catch (err) {
          btn.disabled = false;
          Toast.error(UI.errorText(err, 'Không thể tải chi tiết.'));
        }
      });
    });
  },

  async _refreshCurrentIntent() {
    const s = CollectPage._state;
    if (!s.currentIntent) return;
    if (window.state && state.currentPage !== 'collect') {
      CollectPage._stopPolling();
      return;
    }
    const { id } = s.currentIntent;
    const showStale = () => {
      const line = document.getElementById('collect-stale');
      if (line) line.hidden = s.pollFailures < 2;
    };
    try {
      const latest = await api.collect.getIntent(id);
      if (!latest || s.currentIntent?.id !== id) return; // another request is on screen by now
      s.pollFailures = 0;
      showStale();
      const changed =
        latest.status !== s.currentIntent.status ||
        latest.receivedAmountVnd !== s.currentIntent.receivedAmountVnd;
      s.currentIntent = latest;
      if (changed) {
        const live = document.getElementById('collect-live');
        if (latest.status === 'PAID' || latest.status === 'OVERPAID') {
          CollectPage._stopPolling();
          if (window.Toast) Toast.success(`Đã nhận tiền cho mã ${latest.referenceCode}!`);
        } else if (latest.status === 'EXPIRED' || latest.status === 'CANCELLED') {
          CollectPage._stopPolling();
        }
        if (live && latest.status !== 'PAID') live.textContent = `${latest.referenceCode}: ${CollectPage._status(latest.status).label}`;
        CollectPage._renderStage();
      }
    } catch {
      // The next check tries again; after two misses the page says that what it shows may be old.
      s.pollFailures += 1;
      showStale();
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
    const item = (it) => `
      <div class="pay-item">
        <div><b>${UI.esc(it.description || 'Không có mô tả')}</b><small>${UI.esc(it.referenceCode)}${it.createdAt ? ` · ${CollectPage._when(it.createdAt)}` : ''}</small></div>
        <div class="pay-item-money"><b class="nv-num">${CollectPage._fmtVnd(it.amountVnd)}</b><small>Đã nhận ${CollectPage._fmtVnd(it.receivedAmountVnd)}</small></div>
        <div class="pay-item-tail">
          ${CollectPage._statusBadge(it.status)}
          ${UI.button('Xem QR', { attrs: `data-open-intent="${UI.esc(it.id)}" aria-label="Xem QR ${UI.esc(it.referenceCode)}"` })}
          ${it.status === 'CREATED' ? UI.button('Hủy', { kind: 'danger', attrs: `data-cancel-intent="${UI.esc(it.id)}" aria-label="Hủy ${UI.esc(it.referenceCode)}"` }) : ''}
        </div>
      </div>`;
    const filters = [['', 'Tất cả trạng thái'], ...Object.entries(CollectPage.STATUS).map(([value, [label]]) => [value, label])];

    body.innerHTML = UI.card(`
      <div class="nv-section-head"><h2>Danh sách yêu cầu thu tiền</h2></div>
      <div class="pay-pair">
        ${UI.field({ id: 'collect-status-filter', label: 'Trạng thái', type: 'select', value: s.statusFilter, options: filters })}
        ${UI.button('Làm mới', { id: 'btn-reload-intents', icon: 'refresh-cw' })}
      </div>
      ${
        s.errors.intents
          ? UI.problem(s.errors.intents, { retryId: 'btn-retry-intents' })
          : s.intents.length
            ? `${UI.rows(s.intents.map(item))}${s.intentsHasMore ? UI.button('Tải thêm', { id: 'btn-load-more-intents', block: true }) : ''}`
            : s.statusFilter
              ? UI.empty(`Không có yêu cầu nào ở trạng thái “${CollectPage._status(s.statusFilter).label}”`)
              : UI.empty('Chưa có yêu cầu thu tiền nào', { text: 'Mỗi mã QR bạn tạo sẽ nằm ở đây.' })
      }
    `);

    ['btn-reload-intents', 'btn-retry-intents'].forEach((id) => document.getElementById(id)?.addEventListener('click', async (e) => {
      UI.busy(e.currentTarget, 'Đang tải…');
      await CollectPage._loadIntents(true);
      CollectPage._renderRoot();
    }));
    document.getElementById('collect-status-filter')?.addEventListener('change', async (e) => {
      s.statusFilter = e.target.value;
      await CollectPage._loadIntents(true);
      CollectPage._renderRoot();
    });
    document.getElementById('btn-load-more-intents')?.addEventListener('click', async (e) => {
      UI.busy(e.currentTarget, 'Đang tải…');
      await CollectPage._loadIntents(false);
      CollectPage._renderRoot();
    });
    CollectPage._bindOpenIntent(body);
    body.querySelectorAll('[data-cancel-intent]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-cancel-intent');
        const row = s.intents.find((it) => it.id === id);
        CollectPage._confirm({
          ...CollectPage._cancelWords(row?.referenceCode, row?.amountVnd),
          run: async () => {
            try {
              const cancelled = await api.collect.cancelIntent(id);
              if (s.currentIntent?.id === id) s.currentIntent = { ...s.currentIntent, ...cancelled };
              Toast.success('Đã hủy yêu cầu thu tiền.');
              await CollectPage._loadIntents(true);
              if (state.currentPage === 'collect') CollectPage._renderRoot();
            } catch (err) {
              Toast.error(UI.errorText(err, 'Không thể hủy.'));
            }
          }
        });
      });
    });
  },

  _renderUnmatchedTab(body) {
    const s = CollectPage._state;
    const unmatched = s.reconciliation?.unmatchedEvents || [];
    const matchableIntents = s.matchableIntentsLoaded
      ? s.matchableIntents
      : s.intents.filter((it) => it.status !== 'CANCELLED');

    const option = (it) =>
      `<option value="${CollectPage._esc(it.id)}">${CollectPage._esc(it.referenceCode)}, ${CollectPage._fmtVnd(it.amountVnd)}, ${CollectPage._esc(CollectPage._status(it.status).label)}</option>`;

    body.innerHTML = `<div class="nv-card">
      <div class="nv-section-head">
        <h2>Tiền vào chưa khớp</h2>
        <button type="button" class="nv-btn" id="btn-reload-unmatched">${CollectPage._icon('refresh-cw')}<span>Làm mới</span></button>
        <p>Khách chuyển sai nội dung, hoặc chuyển sau khi mã hết hạn. Tiền đang ghi ở tài khoản tạm giữ. Chọn đúng yêu cầu để ghi nhận.</p>
      </div>
      ${
        s.errors.reconciliation
          ? UI.problem(s.errors.reconciliation)
          : unmatched.length === 0
            ? `<div class="nv-blank"><span class="nv-ring">${CollectPage._icon('check-check')}</span><b>Không có giao dịch nào chưa khớp</b><p>Mọi khoản tiền vào đều đã gắn với một yêu cầu.</p></div>`
            : `<ul class="nv-rows">
                ${unmatched
                  .map(
                    (ev) => `
                  <li class="pay-event">
                    <div class="pay-item">
                      <div><b>${CollectPage._esc(ev.content || 'Không có nội dung')}</b>
                        <small>${CollectPage._when(ev.receivedAt)} · Mã giao dịch ${CollectPage._esc(ev.providerEventId)}</small>
                        ${ev.matchNote ? `<small>Ghi chú hệ thống: ${CollectPage._esc(CollectPage._matchNote(ev.matchNote))}</small>` : ''}</div>
                      <div class="pay-item-money"><b class="nv-num">${CollectPage._fmtVnd(ev.amountVnd)}</b></div>
                    </div>
                    <form data-match-form="${CollectPage._esc(ev.id)}" class="pay-event-form">
                      <div class="nv-f"><label for="match-intent-${CollectPage._esc(ev.id)}">Yêu cầu thu tiền</label>
                        <div class="nv-input-box"><select id="match-intent-${CollectPage._esc(ev.id)}" name="paymentIntentId" required>
                          <option value="">Chọn yêu cầu</option>
                          ${matchableIntents.map(option).join('')}
                        </select>${CollectPage._icon('chevron-down')}</div></div>
                      <div class="nv-f"><label for="match-reason-${CollectPage._esc(ev.id)}">Lý do (được lưu lại)</label>
                        <div class="nv-input-box"><input type="text" id="match-reason-${CollectPage._esc(ev.id)}" name="reason" required maxlength="300"></div></div>
                      <button type="submit" class="nv-btn nv-btn-main"><span>Khớp thủ công</span></button>
                    </form>
                  </li>
                `
                  )
                  .join('')}
              </ul>`
      }
    </div>`;

    document.getElementById('btn-reload-unmatched')?.addEventListener('click', async (e) => {
      UI.busy(e.currentTarget, 'Đang tải…');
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
        const ready = UI.busy(form.querySelector('button[type="submit"]'), 'Đang khớp…');
        try {
          await api.collect.manualMatch(bankEventId, { paymentIntentId, reason });
          Toast.success('Đã khớp thủ công và ghi bút toán điều chỉnh sổ cái.');
          await Promise.all([
            CollectPage._loadIntents(true),
            CollectPage._loadMatchableIntents(),
            CollectPage._loadReconciliation()
          ]);
          CollectPage._renderRoot();
        } catch (err) {
          ready();
          Toast.error(UI.errorText(err, 'Khớp thủ công thất bại.'));
        }
      });
    });
  },

  ACCOUNT_TYPES: { ASSET: 'Tài sản', LIABILITY: 'Nợ phải trả', REVENUE: 'Doanh thu', EXPENSE: 'Chi phí', EQUITY: 'Vốn' },

  _renderReconTab(body) {
    const s = CollectPage._state;
    const r = s.reconciliation;
    const dailyAccounts = r?.ledger?.daily?.accounts || {};
    const cumAccounts = r?.ledger?.cumulative?.accounts || {};
    const check = (ok, yes, no) => ({ html: UI.status(ok ? yes : no, ok ? 'ok' : 'bad') });
    const day = new Date(`${r?.date || s.reconDate}T00:00:00`).toLocaleDateString('vi-VN');
    const accounts = Object.entries(cumAccounts);

    body.innerHTML = `
      ${UI.card(`
      <div class="nv-section-head"><h2>Đối soát trong ngày</h2><p>So yêu cầu thu tiền với biến động ngân hàng (SePay) và sổ cái kép, theo giờ Việt Nam.</p></div>
      <div class="pay-pair">
        ${UI.field({ id: 'recon-date-input', label: 'Ngày', type: 'date', value: s.reconDate })}
        ${UI.button('Xem đối soát', { id: 'btn-reload-recon' })}
      </div>`)}
      ${
        !r
          ? s.errors.reconciliation
            ? UI.problem(s.errors.reconciliation)
            : UI.empty('Chưa có dữ liệu đối soát')
          : `
        <section class="nv-section nv-mint" aria-label="Tiền vào ngân hàng">
          <p>Tiền vào ngân hàng ngày ${day}</p>
          ${UI.amount(r.bankEvents.incomingVnd, { size: 'lg' })}
          <p>${r.bankEvents.incomingCount} giao dịch vào, ${r.bankEvents.outgoingIgnoredCount} giao dịch ra bỏ qua</p>
        </section>
        <section class="nv-section" aria-label="Kết quả đối soát">
          ${UI.facts([
            ['Yêu cầu tạo trong ngày', `${r.intents.totalCount} yêu cầu`],
            ['Tổng tiền cần thu', CollectPage._fmtVnd(r.intents.expectedVnd)],
            ['Đã khớp trong ngày', `${r.bankEvents.matchedCount} giao dịch`],
            ['Chưa khớp đang mở', { html: UI.status(`${r.checks.openUnmatchedCount} giao dịch`, r.checks.openUnmatchedCount ? 'warn' : 'ok') }],
            ['Ngân hàng so với sổ cái', check(r.checks.bankMatchesLedgerDaily, 'Khớp', 'Cần kiểm tra')],
            ['Cân đối sổ cái', check(r.checks.ledgerBalanced, 'Cân bằng (0 ₫)', `Lệch ${CollectPage._fmtVnd(r.ledger.cumulative.trialBalanceVnd)}`)]
          ])}
        </section>
        ${UI.section({
          title: 'Sổ cái',
          body: accounts.length
            ? `<div class="nv-table-box" tabindex="0" role="region" aria-label="Bảng sổ cái"><table class="nv-table">
                <thead><tr><th scope="col">Tài khoản</th><th scope="col" class="pay-wide-only">Loại</th><th scope="col" class="nv-r">Trong ngày</th><th scope="col" class="nv-r">Lũy kế</th></tr></thead>
                <tbody>${accounts
                  .map(([code, acc]) => `<tr>
                    <td><b>${UI.esc(acc.name)}</b><br><span class="nv-small nv-muted">${UI.esc(code)}</span></td>
                    <td class="pay-wide-only">${UI.esc(CollectPage.ACCOUNT_TYPES[acc.type] || acc.type)}</td>
                    <td class="nv-r">${CollectPage._fmtVnd(dailyAccounts[code]?.displayBalanceVnd)}</td>
                    <td class="nv-r"><b>${CollectPage._fmtVnd(acc.displayBalanceVnd)}</b></td>
                  </tr>`)
                  .join('')}</tbody></table></div>`
            : UI.empty('Sổ cái chưa có bút toán nào')
        })}`
      }
    `;

    document.getElementById('btn-reload-recon')?.addEventListener('click', async (e) => {
      UI.busy(e.currentTarget, 'Đang tải…');
      s.reconDate = document.getElementById('recon-date-input').value || CollectPage._todayVn();
      await CollectPage._loadReconciliation();
      CollectPage._renderRoot();
    });
  },

  _renderSettingsTab(body) {
    const s = CollectPage._state;
    const m = s.merchant;
    const webhookUrl = m ? `${api.getBaseUrl()}${m.webhookPath}` : '';

    const locked = s.demoMode ? 'disabled' : '';
    const banks = [['', 'Chọn ngân hàng'], ...s.banks.map((b) => [b.bin, `${b.name} (${b.code})`])];
    const secret = (title, value) =>
      `<div class="pay-secret">${UI.notice('Chỉ hiển thị một lần, hãy sao chép ngay.', { tone: 'warn', title, body: `<p class="nv-code">${UI.esc(value)}</p>` })}</div>`;
    const keyRow = (k) => UI.row({
      icon: 'key-round',
      title: k.name,
      note: `${k.keyPrefix}••••${k.active ? ', đang hoạt động' : ''}`,
      end: k.active
        ? UI.button('Thu hồi', { kind: 'danger', attrs: `data-revoke-key="${UI.esc(k.id)}" aria-label="Thu hồi khóa ${UI.esc(k.name)}" ${locked}` })
        : UI.status('Đã thu hồi')
    });

    body.innerHTML = `
      <div class="nv-split">
        <section class="nv-section pay-form" aria-label="Tài khoản nhận tiền">
          <div class="nv-section-head"><h2>${m ? 'Tài khoản nhận tiền' : 'Thêm tài khoản nhận tiền'}</h2>
            <p>Khách chuyển thẳng vào tài khoản này. NeoViet 360 không giữ tiền hộ.</p></div>
          <form id="merchant-setup-form" class="nv-form">
            ${UI.field({ id: 'm-name', label: 'Tên cửa hàng', value: m?.name || '', required: true, placeholder: 'Ví dụ: Cà phê Phố Cổ', attrs: `maxlength="120" ${locked}` })}
            ${UI.field({ id: 'm-bin', label: 'Ngân hàng', type: 'select', value: m?.bankBin || '', required: true, options: banks, attrs: locked })}
            ${UI.field({ id: 'm-acc-num', label: 'Số tài khoản', value: m?.accountNumber || '', required: true, attrs: `inputmode="numeric" autocomplete="off" ${locked}` })}
            ${UI.field({ id: 'm-acc-name', label: 'Tên chủ tài khoản', value: m?.accountName || '', required: true, placeholder: 'NGUYEN VAN A', attrs: `autocapitalize="characters" autocomplete="off" ${locked}` })}
            <div id="merchant-problem"></div>
            ${UI.button(s.demoMode ? 'Cửa hàng demo cố định, không sửa được' : m ? 'Lưu thay đổi' : 'Bắt đầu thu tiền', { kind: s.demoMode ? '' : 'main', type: 'submit', id: 'btn-save-merchant', block: true, attrs: locked })}
          </form>
        </section>
        <section aria-label="Kết nối">
          ${
            m
              ? `
            <div class="nv-section-head"><h2>Báo có từ SePay</h2><p>Dán địa chỉ này vào phần webhook của SePay để trang tự biết khi tiền vào.</p></div>
            <p class="nv-code">${UI.esc(webhookUrl)}</p>
            <p class="nv-small nv-muted">Hỗ trợ chữ ký HMAC-SHA256 và tiêu đề Authorization: Apikey.</p>
            <div class="pay-actions">${UI.button('Đổi khóa webhook', { id: 'btn-rotate-secret', icon: 'rotate-ccw', attrs: locked })}</div>
            ${s.lastRevealedSecret ? secret('Khóa webhook SePay', s.lastRevealedSecret) : ''}

            <div class="nv-section">
              <div class="nv-section-head"><h2>Khóa API</h2><p>Để nối máy bán hàng hoặc trang web với phần thu tiền. Hệ thống chỉ lưu bản băm của khóa.</p></div>
              <form id="api-key-create-form" class="pay-pair">
                ${UI.field({ id: 'apikey-name', label: 'Tên khóa', required: true, placeholder: 'Ví dụ: Máy bán hàng quầy 1', attrs: `maxlength="80" ${locked}` })}
                ${UI.button('Tạo khóa', { type: 'submit', icon: 'plus', id: 'btn-create-key', attrs: locked })}
              </form>
              ${s.lastRevealedApiKey ? secret('Khóa API mới', s.lastRevealedApiKey) : ''}
              ${s.errors.apiKeys ? UI.problem(s.errors.apiKeys) : s.apiKeys.length ? UI.rows(s.apiKeys.map(keyRow)) : '<p class="nv-empty">Chưa có khóa API nào.</p>'}
            </div>
          `
              : UI.empty('Kết nối SePay và khóa API', { icon: 'webhook', text: 'Hiện ra sau khi bạn lưu tài khoản nhận tiền.' })
          }
        </section>
      </div>
    `;

    document.getElementById('merchant-setup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const problem = document.getElementById('merchant-problem');
      problem.replaceChildren();
      const ready = UI.busy(document.getElementById('btn-save-merchant'), 'Đang lưu…');
      try {
        const res = await api.collect.saveMerchant({
          name: document.getElementById('m-name').value.trim(),
          bankBin: document.getElementById('m-bin').value,
          accountNumber: document.getElementById('m-acc-num').value.trim(),
          accountName: document.getElementById('m-acc-name').value.trim()
        });
        s.merchant = res.merchant;
        if (res.webhookSecret) s.lastRevealedSecret = res.webhookSecret;
        Toast.success('Đã lưu thông tin cửa hàng.');
        await Promise.all([
          CollectPage._loadIntents(true),
          CollectPage._loadMatchableIntents(),
          CollectPage._loadReconciliation(),
          CollectPage._loadApiKeys()
        ]);
        CollectPage._renderRoot();
      } catch (err) {
        ready();
        problem.innerHTML = UI.notice(UI.errorText(err, 'Không thể lưu thông tin cửa hàng.'), { tone: 'bad' });
      }
    });

    document.getElementById('btn-rotate-secret')?.addEventListener('click', () => CollectPage._confirm({
      title: 'Đổi khóa webhook?',
      text: 'Khóa cũ ngừng hoạt động ngay. Bạn cần dán khóa mới vào SePay thì trang mới tiếp tục nhận báo có.',
      label: 'Đổi khóa',
      run: async () => {
        try {
          const res = await api.collect.rotateWebhookSecret();
          s.lastRevealedSecret = res.webhookSecret;
          Toast.success('Đã tạo khóa webhook SePay mới.');
          CollectPage._renderRoot();
        } catch (err) {
          Toast.error(UI.errorText(err, 'Không thể đổi khóa.'));
        }
      }
    }));

    document.getElementById('api-key-create-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('apikey-name').value.trim();
      const ready = UI.busy(document.getElementById('btn-create-key'), 'Đang tạo…');
      try {
        const res = await api.collect.createApiKey({ name });
        s.lastRevealedApiKey = res.rawKey;
        await CollectPage._loadApiKeys();
        Toast.success('Đã tạo khóa API mới.');
        CollectPage._renderRoot();
      } catch (err) {
        ready();
        Toast.error(UI.errorText(err, 'Không thể tạo khóa API.'));
      }
    });

    body.querySelectorAll('[data-revoke-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keyId = btn.getAttribute('data-revoke-key');
        const name = s.apiKeys.find((k) => k.id === keyId)?.name || '';
        CollectPage._confirm({
          title: 'Thu hồi khóa API?',
          text: `Máy hoặc trang web đang dùng khóa “${name}” sẽ không tạo được mã thu tiền nữa. Không khôi phục được khóa đã thu hồi.`,
          label: 'Thu hồi khóa',
          run: async () => {
            try {
              await api.collect.revokeApiKey(keyId);
              await CollectPage._loadApiKeys();
              Toast.success('Đã thu hồi khóa API.');
              CollectPage._renderRoot();
            } catch (err) {
              Toast.error(UI.errorText(err, 'Không thể thu hồi khóa.'));
            }
          }
        });
      });
    });
  }
};

window.CollectPage = CollectPage;
