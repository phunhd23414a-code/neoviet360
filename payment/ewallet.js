// neoviet360/payment/ewallet.js
const EwalletPage = {
  render: (container) => {
    const walletAcc = (window.state?.accounts || []).find((a) => a.type === 'WALLET');
    const balanceDisplay = walletAcc
      ? formatUtils.currency(walletAcc.balance, walletAcc.currency || 'VND')
      : 'Không liên kết số dư thật';

    container.innerHTML = `
      <div class="max-w-4xl mx-auto w-full pt-4 animate__animated animate__fadeIn">
        <div class="flex items-center justify-between gap-3 mb-8">
          <div class="flex items-center gap-3">
            ${BackButton.render()}
            <h2 class="text-xl font-bold text-white tracking-wide">Ví NeoViet (VNPAY-E)</h2>
          </div>
          <span data-simulation-badge class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-status-warning/15 text-status-warning border border-status-warning/40">Mô phỏng</span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-8">
          <div class="layer-primary rounded-3xl p-8 relative overflow-hidden flex flex-col justify-between min-h-[280px]">
            <div class="absolute top-[-50%] right-[-20%] w-[300px] h-[300px] bg-[#FFB800] opacity-20 rounded-full blur-[80px] pointer-events-none"></div>
            <div class="relative z-10">
              <div class="text-ai-muted font-medium text-[13px] uppercase tracking-widest mb-2">Số dư Ví điện tử (Mô phỏng)</div>
              <div class="text-[28px] font-extrabold text-white drop-shadow-[0_0_15px_rgba(255,184,0,0.3)] mb-2">${balanceDisplay}</div>
              <p class="text-[12px] text-status-warning/90 mb-5">Màn hình mô phỏng: thao tác nạp/rút chỉ lưu lịch sử thử nghiệm và không thay đổi số dư tài khoản thật.</p>
              <label class="block text-[11px] font-mono text-ai-muted uppercase tracking-widest mb-2">Nhập số tiền giao dịch (VND)</label>
              <input type="number" id="ewallet-amount-input" min="10000" step="10000" placeholder="Ví dụ: 500000"
                     class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-xl font-bold text-status-warning outline-none focus:border-status-warning/50">
            </div>
            <div class="relative z-10 flex gap-4 mt-6">
              <button id="btn-ewallet-topup" class="flex-1 bg-status-warning/20 hover:bg-status-warning/30 text-status-warning border border-status-warning/40 py-3 rounded-xl font-bold transition-all shadow-[0_0_15px_rgba(255,184,0,0.1)]">Nạp Tiền</button>
              <button id="btn-ewallet-withdraw" class="flex-1 layer-tertiary text-white py-3 rounded-xl font-bold transition-all hover:border-white/20">Rút Tiền</button>
            </div>
          </div>

          <div class="layer-secondary rounded-3xl p-6">
            <h3 class="font-bold text-white mb-4 text-[16px]">Liên kết Ngân hàng</h3>
            <div class="layer-tertiary p-4 rounded-xl flex items-center justify-between mb-4 border-status-highlight/30">
              <div class="flex items-center gap-4">
                <div class="w-10 h-10 bg-white rounded-lg flex items-center justify-center p-1"><img src="./public/logo.svg" class="w-full h-full object-contain filter brightness-0"></div>
                <div><div class="text-white font-bold text-[14px]">VCB Digibank</div><div class="text-status-highlight text-[11px] font-mono mt-0.5">Đã liên kết</div></div>
              </div>
              <i data-lucide="check-circle" class="w-5 h-5 text-status-highlight"></i>
            </div>
          </div>
        </div>
      </div>
    `;
    lucide.createIcons();
    EwalletPage.bindEvents();
  },

  _readAmount() {
    const input = document.getElementById('ewallet-amount-input');
    const amount = Number(input?.value || 0);
    if (!Number.isInteger(amount) || amount < 10000) {
      if (window.Toast) Toast.error('Vui lòng nhập số tiền nguyên VND hợp lệ (tối thiểu 10.000 ₫).');
      input?.focus();
      return null;
    }
    return amount;
  },

  bindEvents: () => {
    const runAction = async (action, btnId, idleLabel, titleVerb) => {
      const amount = EwalletPage._readAmount();
      if (amount === null) return;

      const btn = document.getElementById(btnId);
      btn.disabled = true;
      btn.innerHTML = '<i data-lucide="loader" class="w-5 h-5 animate-spin"></i> ĐANG XỬ LÝ...';
      lucide.createIcons();

      try {
        await api.ewallet.create({
          toWallet: `VNPAY-E (${action})`,
          action,
          amount,
          accountId: state.accounts?.[0]?.id || 'acc-main-001'
        });

        if (window.Toast) {
          Toast.info(`Đã ghi nhận yêu cầu mô phỏng ${titleVerb.toLowerCase()} ${formatUtils.currency(amount, 'VND')} (không trừ/cộng tiền thật).`);
        }

        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-warning/20 border border-status-warning/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="flask-conical" class="w-8 h-8 text-status-warning"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Đã Ghi Nhận Mô Phỏng (${titleVerb})</h3>
            <p class="text-[14px] text-ai-muted">Yêu cầu mô phỏng ${formatUtils.currency(amount, 'VND')} đã được ghi nhận. Không có khoản tiền thật nào được trừ hoặc cộng vào tài khoản ngân hàng.</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close();" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              ĐÓNG
            </button>
          </div>
        `);
      } catch (error) {
        const msg = error.message || `Không thể ${titleVerb.toLowerCase()} lúc này.`;
        if (window.Toast) Toast.error(msg);

        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-alert/20 border border-status-alert/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="alert-circle" class="w-8 h-8 text-status-alert"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">${titleVerb} Thất Bại</h3>
            <p class="text-[14px] text-ai-muted">${msg}</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close();" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              ĐÓNG
            </button>
          </div>
        `);
      }
      lucide.createIcons();

      btn.disabled = false;
      btn.innerHTML = idleLabel;
    };

    document.getElementById('btn-ewallet-topup')?.addEventListener('click', () =>
      runAction('TOPUP', 'btn-ewallet-topup', 'Nạp Tiền', 'Nạp Tiền Ví')
    );

    document.getElementById('btn-ewallet-withdraw')?.addEventListener('click', () =>
      runAction('WITHDRAW', 'btn-ewallet-withdraw', 'Rút Tiền', 'Rút Tiền Ví')
    );
  }
};
