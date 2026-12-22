// neoviet360/banking/transfer.js
const TransferPage = {
  _esc: (val) =>
    String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),

  render: async (container) => {
    const page = state.currentPage;
    await state.ensureAccounts();
    if (state.currentPage !== page) return; // đã chuyển trang (hoặc hết phiên) trong lúc chờ
    const accounts = state.accounts.filter(a => a.currency === 'VND');
    const accOptions = accounts.map(a => `<option value="${TransferPage._esc(a.id)}">${TransferPage._esc(a.name)} - ${formatUtils.currency(a.balance, a.currency)}</option>`).join('');
    const currentUser = window.auth?.getUser?.() || null;
    const isOAuthWithoutPassword = Boolean(
      currentUser &&
      (currentUser.hasPassword === false ||
        (currentUser.provider && currentUser.provider !== 'LOCAL' && currentUser.hasPassword !== true))
    );

    // Danh bạ thụ hưởng gợi ý
    const savedContacts = [
      { id: 'c1', name: 'Mẹ', account: '0011002233445', bank: 'Vietcombank', avatar: 'https://ui-avatars.com/api/?name=Me&background=FF5F56&color=fff' },
      { id: 'c2', name: 'Tech Co.', account: '1903123456789', bank: 'Techcombank', avatar: 'https://ui-avatars.com/api/?name=TC&background=00BCD4&color=fff' },
      { id: 'c3', name: 'Chủ nhà trọ', account: '1012345678', bank: 'SHB', avatar: 'https://ui-avatars.com/api/?name=CN&background=A855F7&color=fff' },
      { id: 'c4', name: 'Em gái', account: '987654321', bank: 'MBBank', avatar: 'https://ui-avatars.com/api/?name=EG&background=00E676&color=fff' },
      { id: 'c5', name: 'Đóng học phí', account: '0909090909', bank: 'BIDV', avatar: 'https://ui-avatars.com/api/?name=HP&background=FFB800&color=fff' }
    ];

    const contactsHtml = savedContacts.map(c => `
      <div onclick="document.getElementById('tf-target').value = '${c.account}'; document.getElementById('tf-target-name').textContent = 'Người nhận: ${c.name} - ${c.bank}'; document.getElementById('tf-target-name').classList.remove('hidden');" 
           class="flex flex-col items-center gap-2 cursor-pointer min-w-[72px] group">
        <img src="${c.avatar}" class="w-12 h-12 rounded-full border border-white/10 group-hover:border-status-highlight group-hover:scale-105 transition-all shadow-md">
        <span class="text-[11px] text-ai-muted group-hover:text-white text-center whitespace-nowrap overflow-hidden text-ellipsis w-full px-1">${c.name}</span>
      </div>
    `).join('');

    container.innerHTML = `
      <div class="max-w-2xl mx-auto w-full pt-4 animate__animated animate__fadeIn pb-24 md:pb-8">
        <div class="flex items-center gap-3 mb-8">
          ${BackButton.render()}
          <h2 class="text-xl font-bold text-white tracking-wide">Chuyển tiền</h2>
        </div>

        <div id="step-form" class="layer-primary rounded-3xl p-6 md:p-8 block">
          
          <div class="mb-8">
            <div class="flex justify-between items-center mb-4">
              <label class="block text-[12px] font-mono text-ai-muted uppercase tracking-widest">Danh bạ thụ hưởng</label>
              <button class="text-status-highlight text-[12px] font-medium flex items-center gap-1 hover:underline">
                <i data-lucide="users" class="w-3 h-3"></i> Quản lý
              </button>
            </div>
            <div class="flex gap-4 overflow-x-auto pb-2 native-scrollbar">
               <div class="flex flex-col items-center gap-2 cursor-pointer min-w-[72px] group">
                  <div class="w-12 h-12 rounded-full border border-dashed border-white/30 flex items-center justify-center text-white/50 group-hover:border-status-highlight group-hover:text-status-highlight transition-colors">
                    <i data-lucide="search" class="w-5 h-5"></i>
                  </div>
                  <span class="text-[11px] text-ai-muted group-hover:text-white">Tìm kiếm</span>
               </div>
               ${contactsHtml}
            </div>
          </div>

          <form id="transfer-form" class="space-y-6">
            <div>
              <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Từ tài khoản</label>
              <select id="tf-source" class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3.5 text-white outline-none focus:border-status-highlight/50 transition-colors appearance-none">
                ${accOptions}
              </select>
            </div>
            <div>
              <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Số tài khoản / Thẻ người nhận</label>
              <input type="text" id="tf-target" placeholder="Nhập số tài khoản hoặc tên người dùng" required
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3.5 text-white placeholder-ai-muted/50 outline-none focus:border-status-highlight/50 transition-colors">
              <div id="tf-target-name" class="hidden mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-status-success/10 border border-status-success/20 text-[12px] text-status-success font-medium ml-1"></div>
            </div>
            <div>
              <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Số tiền (VND)</label>
              <div class="relative">
                <input type="number" id="tf-amount" placeholder="0" required min="1000"
                       class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-4 text-2xl font-bold text-status-highlight placeholder-ai-muted/30 outline-none focus:border-status-highlight/50 transition-colors">
                <div class="absolute right-4 top-1/2 -translate-y-1/2 text-ai-muted font-bold">VND</div>
              </div>
            </div>
            <div>
              <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Nội dung chuyển khoản</label>
              <input type="text" id="tf-note" value="${TransferPage._esc(window.auth?.getUser()?.fullName || 'Khach hang')} chuyen tien" required
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white outline-none focus:border-status-highlight/50 transition-colors">
            </div>
            <button type="submit" class="w-full bg-status-highlight/20 hover:bg-status-highlight/30 text-status-highlight border border-status-highlight/50 py-4 rounded-xl font-bold tracking-wide transition-all mt-4">
              TIẾP TỤC
            </button>
          </form>
        </div>

        <div id="step-confirm" class="layer-primary rounded-3xl p-6 md:p-8 hidden">
          <h3 class="text-white text-lg font-bold mb-6 text-center">Xác nhận giao dịch</h3>
          <div class="space-y-4 mb-6 bg-ai-surface p-6 rounded-2xl border border-white/5">
            <div class="flex justify-between border-b border-white/10 pb-3">
              <span class="text-ai-muted text-sm">Tài khoản nhận</span>
              <span id="conf-target" class="text-white font-semibold"></span>
            </div>
            <div class="flex justify-between border-b border-white/10 pb-3">
              <span class="text-ai-muted text-sm">Người nhận</span>
              <span id="conf-target-name" class="text-status-success font-semibold"></span>
            </div>
            <div class="flex justify-between border-b border-white/10 pb-3">
              <span class="text-ai-muted text-sm">Số tiền</span>
              <span id="conf-amount" class="text-status-highlight font-bold text-lg"></span>
            </div>
            <div class="flex justify-between border-b border-white/10 pb-3">
              <span class="text-ai-muted text-sm">Phí giao dịch</span>
              <span class="text-status-success font-semibold">Miễn phí</span>
            </div>
            <div class="flex justify-between pt-1">
              <span class="text-ai-muted text-sm">Nội dung</span>
              <span id="conf-note" class="text-white font-medium text-right max-w-[60%] truncate"></span>
            </div>
          </div>

          <div id="tf-password-confirm-group" class="mb-6 ${isOAuthWithoutPassword ? 'hidden' : ''}">
            <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Xác nhận mật khẩu đăng nhập</label>
            <input type="password" id="tf-confirm-password" autocomplete="current-password" placeholder="Nhập mật khẩu tài khoản để xác thực"
                   class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3.5 text-white outline-none focus:border-status-highlight/50 transition-colors">
            <p id="confirm-password-error" class="text-status-alert text-xs font-medium mt-2 hidden"></p>
          </div>
          ${
            isOAuthWithoutPassword
              ? `<div class="mb-6 rounded-xl bg-white/5 border border-white/10 px-4 py-3 text-xs text-ai-muted">
                   Tài khoản đăng nhập qua OAuth không dùng mật khẩu cục bộ. Nhấn <b class="text-white">Xác nhận & Chuyển tiền</b> để thực hiện giao dịch.
                 </div>`
              : ''
          }

          <div class="flex gap-4">
            <button id="btn-back-confirm" class="w-1/3 bg-white/5 hover:bg-white/10 text-white py-3.5 rounded-xl font-semibold transition-colors">Quay lại</button>
            <button id="btn-submit-confirm" class="w-2/3 bg-status-highlight text-black py-3.5 rounded-xl font-bold transition-all shadow-[0_0_15px_rgba(0,245,255,0.4)] flex justify-center items-center gap-2">
              Xác nhận & Chuyển tiền
            </button>
          </div>
        </div>

      </div>
    `;
    lucide.createIcons();
    TransferPage.bindEvents(accounts, { requiresPasswordConfirm: !isOAuthWithoutPassword });
  },

  bindEvents: (accounts, { requiresPasswordConfirm = true } = {}) => {
    const stepForm = document.getElementById('step-form');
    const stepConfirm = document.getElementById('step-confirm');

    let transferData = {};
    let transferIdempotencyKey = null;
    let transferFingerprint = null;

    document.getElementById('transfer-form').addEventListener('submit', (e) => {
      e.preventDefault();
      
      const sourceId = document.getElementById('tf-source').value;
      const amount = parseFloat(document.getElementById('tf-amount').value);
      
      const sourceAcc = accounts.find(a => a.id === sourceId);
      if (!sourceAcc) {
        if (window.Toast) Toast.error('Chưa tải được tài khoản nguồn. Vui lòng tải lại trang và thử lại.');
        return;
      }
      if (sourceAcc.balance < amount) {
        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-error/20 border border-status-error/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="alert-circle" class="w-8 h-8 text-status-error"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Số dư không đủ</h3>
            <p class="text-[14px] text-ai-muted">Tài khoản nguồn không đủ số dư để thực hiện giao dịch này.</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close()" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              ĐÃ HIỂU
            </button>
          </div>
        `);
        lucide.createIcons();
        return;
      }

      const targetStr = document.getElementById('tf-target').value.trim();
      const targetNameEl = document.getElementById('tf-target-name');
      const targetDisplayName = targetNameEl.classList.contains('hidden') ? 'Người nhận chưa xác định' : targetNameEl.textContent.replace('Người nhận: ', '');

      transferData = {
        sourceId: sourceId,
        sourceAcc: sourceAcc,
        targetStr: targetStr,
        merchantName: targetDisplayName,
        amount: amount,
        note: document.getElementById('tf-note').value.trim()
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

      document.getElementById('conf-target').textContent = transferData.targetStr;
      document.getElementById('conf-target-name').textContent = transferData.merchantName;
      document.getElementById('conf-amount').textContent = formatUtils.currency(transferData.amount, 'VND');
      document.getElementById('conf-note').textContent = transferData.note;
      const pwInput = document.getElementById('tf-confirm-password');
      if (pwInput) pwInput.value = '';
      document.getElementById('confirm-password-error')?.classList.add('hidden');

      stepForm.classList.add('hidden');
      stepConfirm.classList.remove('hidden');
      if (requiresPasswordConfirm && pwInput) pwInput.focus();
    });

    document.getElementById('btn-back-confirm').addEventListener('click', () => {
      stepConfirm.classList.add('hidden');
      stepForm.classList.remove('hidden');
    });

    document.getElementById('btn-submit-confirm').addEventListener('click', async () => {
      const passwordInput = document.getElementById('tf-confirm-password');
      const errorMsg = document.getElementById('confirm-password-error');
      const btnConfirm = document.getElementById('btn-submit-confirm');
      const btnBack = document.getElementById('btn-back-confirm');
      const password = passwordInput ? passwordInput.value : '';

      if (requiresPasswordConfirm && !password) {
        if (errorMsg) {
          errorMsg.textContent = 'Vui lòng nhập mật khẩu đăng nhập để xác nhận giao dịch.';
          errorMsg.classList.remove('hidden');
        }
        passwordInput?.focus();
        return;
      }
      errorMsg?.classList.add('hidden');

      btnConfirm.disabled = true;
      btnBack.disabled = true;
      btnConfirm.innerHTML = `<i class="animate-spin w-4 h-4" data-lucide="loader"></i> ĐANG XÁC THỰC & CHUYỂN TIỀN...`;
      lucide.createIcons();

      try {
        let stepUpToken = null;
        if (requiresPasswordConfirm) {
          const verifyRes = await api.auth.verifyPassword(password);
          stepUpToken = verifyRes?.stepUpToken || null;
        }

        const headers = {};
        if (transferIdempotencyKey) headers['Idempotency-Key'] = transferIdempotencyKey;
        if (stepUpToken) headers['X-Step-Up-Token'] = stepUpToken;

        const result = await api.transfer.execute(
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

        btnConfirm.innerHTML = `<i data-lucide="check-circle" class="w-5 h-5"></i> GIAO DỊCH THÀNH CÔNG`;
        btnConfirm.classList.replace('bg-status-highlight', 'bg-status-success');
        lucide.createIcons();

        // Trang chủ và lịch sử phải có giao dịch vừa thực hiện
        if (state.isLiveSession()) await Promise.all([state.refreshAccounts(), state.refreshTransactions()]);
        await mockDelay(1200);
        router.navigate('dashboard');
      } catch (error) {
        btnConfirm.disabled = false;
        btnBack.disabled = false;
        btnConfirm.innerHTML = `Xác nhận & Chuyển tiền`;
        lucide.createIcons();

        if ((error.status === 401 || error.status === 403) && requiresPasswordConfirm && errorMsg) {
          errorMsg.textContent = error.message || 'Mật khẩu xác nhận không chính xác.';
          errorMsg.classList.remove('hidden');
          passwordInput?.focus();
          return;
        }

        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-error/20 border border-status-error/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="alert-circle" class="w-8 h-8 text-status-error"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Giao dịch thất bại</h3>
            <p class="text-[14px] text-ai-muted">${TransferPage._esc(error.message || 'Không thể thực hiện chuyển tiền. Vui lòng thử lại.')}</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close()" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              ĐÃ HIỂU
            </button>
          </div>
        `);
        lucide.createIcons();
      }
    });
  }
};
