// neoviet360/payment/topup.js
const TopupPage = {
  _esc: (val) =>
    String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),

  _isDemoSession: () => {
    if (typeof auth === 'undefined') return false;
    const user = auth.getUser?.() || auth.getCurrentUser?.() || null;
    return (
      auth.getConnectionMode?.() === 'demo' ||
      Boolean(user?.mock) ||
      String(user?.id || '').startsWith('mock-')
    );
  },

  render: (container) => {
    if (!TopupPage._isDemoSession()) {
      container.innerHTML = `
        <div class="max-w-3xl mx-auto w-full pt-4 animate__animated animate__fadeIn">
          <div class="flex items-center gap-3 mb-8">
            ${BackButton.render()}
            <h2 class="text-xl font-bold text-white tracking-wide">Nạp Tiền Điện Thoại</h2>
          </div>

          <div id="topup-unavailable-notice" class="layer-primary rounded-3xl p-8 text-center space-y-5 border border-status-warning/30">
            <div class="w-16 h-16 rounded-2xl bg-status-warning/15 border border-status-warning/40 flex items-center justify-center mx-auto text-status-warning">
              <i data-lucide="qr-code" class="w-8 h-8"></i>
            </div>
            <h3 class="text-xl font-bold text-white">Nạp tiền điện thoại chưa hỗ trợ giao dịch thật</h3>
            <p class="text-[14px] text-ai-muted leading-relaxed max-w-xl mx-auto">
              Tính năng nạp tiền điện thoại hiện chưa hỗ trợ thanh toán thật cho tài khoản Live.
              Để thu và đối soát giao dịch thật qua chuyển khoản ngân hàng, vui lòng sử dụng trang
              <b class="text-white">Thu tiền VietQR</b>.
            </p>
            <div class="pt-2">
              <button type="button" id="btn-goto-collect-topup" onclick="router.navigate('collect')"
                      class="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-status-highlight text-black font-bold text-sm hover:opacity-90 transition-all">
                <i data-lucide="store" class="w-4 h-4"></i> Đi tới trang Thu tiền VietQR →
              </button>
            </div>
          </div>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    container.innerHTML = `
      <div class="max-w-3xl mx-auto w-full pt-4 animate__animated animate__fadeIn">
        <div class="flex items-center justify-between gap-3 mb-6">
          <div class="flex items-center gap-3">
            ${BackButton.render()}
            <h2 class="text-xl font-bold text-white tracking-wide">Nạp Tiền Điện Thoại</h2>
          </div>
          <span data-simulation-badge class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-status-warning/15 text-status-warning border border-status-warning/40">Mô phỏng</span>
        </div>

        <p class="text-[12px] text-status-warning/90 mb-6">
          Màn hình mô phỏng (phiên Demo): giao dịch nạp tiền chỉ dùng thử nghiệm, không trừ tiền tài khoản thật.
        </p>

        <div class="layer-primary rounded-3xl p-8">
          <form id="topup-form" class="space-y-6">
            <div>
              <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Số điện thoại</label>
              <div class="relative">
                <i data-lucide="smartphone" class="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-ai-muted"></i>
                <input type="text" id="topup-phone-input" value="${TopupPage._esc(auth.getUser()?.phone || '')}" placeholder="Nhập số điện thoại" required
                       class="w-full bg-ai-surface border border-white/10 rounded-xl pl-12 pr-4 py-4 text-white font-mono placeholder-ai-muted/30 outline-none focus:border-status-highlight/50 transition-colors">
              </div>
            </div>

            <div>
              <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Mệnh giá</label>
              <div class="grid grid-cols-3 gap-4" id="topup-options">
                ${[50, 100, 200, 300, 500].map((val, idx) => `
                  <div class="topup-item layer-tertiary p-4 rounded-xl text-center cursor-pointer hover:border-status-highlight/50 transition-colors border ${idx === 1 ? 'border-status-highlight bg-status-highlight/10 active' : 'border-transparent'}" data-amount="${val}">
                    <div class="text-white font-bold">${val}.000 ₫</div>
                  </div>
                `).join('')}
              </div>
            </div>

            <button id="btn-submit-topup" type="button" class="w-full bg-status-highlight/20 hover:bg-status-highlight/30 text-status-highlight border border-status-highlight/50 py-4 rounded-xl font-bold tracking-wide transition-all shadow-[0_0_15px_rgba(0,245,255,0.1)] flex justify-center items-center gap-2 mt-4">
              XÁC NHẬN NẠP TIỀN (MÔ PHỎNG)
            </button>
          </form>
        </div>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    TopupPage.bindEvents();
  },

  bindEvents: () => {
    const options = document.querySelectorAll('.topup-item');
    options.forEach(opt => {
      opt.addEventListener('click', (e) => {
        options.forEach(o => {
          o.classList.remove('border-status-highlight', 'bg-status-highlight/10', 'active');
          o.classList.add('border-transparent');
        });
        const current = e.currentTarget;
        current.classList.remove('border-transparent');
        current.classList.add('border-status-highlight', 'bg-status-highlight/10', 'active');
      });
    });

    const form = document.getElementById('topup-form');
    const btnSubmit = document.getElementById('btn-submit-topup');
    if (!btnSubmit) return;

    const handleSubmit = async () => {
      const phoneInput = document.getElementById('topup-phone-input');
      const phoneNumber = String(phoneInput?.value || '').trim();
      if (!phoneNumber) {
        if (window.Toast) Toast.error('Vui lòng nhập số điện thoại cần nạp.');
        phoneInput?.focus();
        return;
      }

      const activeOpt = document.querySelector('.topup-item.active');
      const amount = activeOpt ? activeOpt.getAttribute('data-amount') : '100';

      btnSubmit.disabled = true;
      btnSubmit.innerHTML = '<i data-lucide="loader-2" class="w-5 h-5 animate-spin"></i> ĐANG XỬ LÝ...';
      if (window.lucide) lucide.createIcons();

      try {
        if (state.accounts.length === 0) {
          state.accounts = await api.accounts.list();
        }

        const sourceAccount = state.accounts.find((acc) => acc.currency === 'VND') || state.accounts[0];
        if (!sourceAccount?.id) {
          throw new Error('Không tìm thấy tài khoản nguồn để nạp tiền');
        }

        await api.topup.create({
          phoneNumber,
          amount: parseInt(amount, 10) * 1000,
          accountId: sourceAccount.id,
          provider: 'mobile'
        });

        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-success/20 border border-status-success/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="check" class="w-8 h-8 text-status-success"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Nạp Tiền Thành Công (Mô Phỏng)</h3>
            <p class="text-[14px] text-ai-muted">Đã ghi nhận nạp mô phỏng ${amount}.000 ₫ vào số điện thoại ${TopupPage._esc(phoneNumber)}.</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close(); router.navigate('dashboard');" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              VỀ TRANG CHỦ
            </button>
          </div>
        `);
        if (window.lucide) lucide.createIcons();
      } catch (error) {
        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-error/20 border border-status-error/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="alert-circle" class="w-8 h-8 text-status-error"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Nạp Tiền Thất Bại</h3>
            <p class="text-[14px] text-ai-muted">${TopupPage._esc(error.message || 'Không thể thực hiện nạp tiền lúc này.')}</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close()" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              ĐÃ HIỂU
            </button>
          </div>
        `);
        if (window.lucide) lucide.createIcons();
      } finally {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = 'XÁC NHẬN NẠP TIỀN (MÔ PHỎNG)';
      }
    };

    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSubmit();
    });
    btnSubmit.addEventListener('click', handleSubmit);
  }
};