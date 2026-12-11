// neoviet360/payment/qr-pay.js
const QRPayPage = {
  render: (container) => {
    container.innerHTML = `
      <div class="max-w-5xl mx-auto w-full pt-4 animate__animated animate__fadeIn">
        <div class="flex items-center justify-between gap-3 mb-8">
          <div class="flex items-center gap-3">
            ${BackButton.render()}
            <h2 class="text-xl font-bold text-white tracking-wide">Thanh toán QR (VietQR)</h2>
            <span data-simulation-badge class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-status-warning/15 text-status-warning border border-status-warning/40">Mô phỏng</span>
          </div>
          <button onclick="router.navigate('collect')" class="px-4 py-2 rounded-xl bg-status-success/15 hover:bg-status-success/25 text-status-success border border-status-success/30 text-xs font-bold transition-all">
            Thu tiền cửa hàng (VietQR) →
          </button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-8">

          <div class="layer-primary rounded-3xl p-8 flex flex-col justify-between min-h-[400px]">
            <div class="mb-6">
              <h3 class="text-white font-bold text-[18px] mb-1">Thanh toán theo mã QR (Mô phỏng)</h3>
              <p class="text-ai-muted text-[13px]">Nhập số tiền và thông tin mã QR để chạy luồng mô phỏng (không trừ tiền tài khoản ngân hàng thật).</p>
            </div>

            <form id="qr-pay-form" class="space-y-4">
              <div>
                <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Đơn vị thụ hưởng</label>
                <input type="text" id="qr-merchant-name" value="Cửa hàng VietQR" required maxlength="160"
                       class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white outline-none focus:border-status-highlight/50">
              </div>
              <div>
                <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Nội dung / Chuỗi mã QR</label>
                <input type="text" id="qr-data-input" placeholder="Nhập chuỗi VietQR hoặc mã đơn hàng" required maxlength="1024"
                       value="https://neoviet360.vn/pay/${auth.getUser()?.id || 'MERCHANT'}"
                       class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3 text-white font-mono text-xs outline-none focus:border-status-highlight/50">
              </div>
              <div>
                <label class="block text-[12px] font-mono text-ai-muted mb-2 uppercase tracking-widest">Số tiền thanh toán (VND)</label>
                <input type="number" id="qr-amount-input" placeholder="Nhập số tiền (VD: 50000)" required min="1000" step="1000"
                       class="w-full bg-ai-surface border border-white/10 rounded-xl px-4 py-3.5 text-2xl font-bold text-status-highlight outline-none focus:border-status-highlight/50">
              </div>

              <button type="submit" id="btn-qr-submit" class="w-full bg-status-highlight/15 hover:bg-status-highlight/25 text-status-highlight border border-status-highlight/40 py-4 rounded-xl font-bold transition-all shadow-[0_0_15px_rgba(0,245,255,0.1)] flex items-center justify-center gap-2">
                <i data-lucide="qr-code" class="w-5 h-5"></i> XÁC NHẬN THANH TOÁN QR
              </button>
            </form>
          </div>

          <div class="layer-secondary rounded-3xl p-8 flex flex-col items-center text-center justify-center">
            <h3 class="text-white font-bold mb-2 text-[18px]">Mã Nhận Tiền Cá Nhân</h3>
            <p class="text-ai-muted text-[13px] mb-8">Để nhận tiền cửa hàng có đối soát tự động, hãy dùng trang <b>Thu tiền</b>.</p>

            <div class="bg-white p-5 rounded-2xl shadow-[0_0_40px_rgba(0,245,255,0.15)] mb-8 relative group">
              <div class="absolute inset-0 bg-status-highlight/10 blur-xl group-hover:blur-2xl transition-all"></div>
              <div id="qrcode-display" class="relative z-10 w-48 h-48 flex items-center justify-center"></div>
            </div>

            <div class="text-status-highlight font-mono tracking-widest text-[15px] bg-status-highlight/10 px-6 py-3 rounded-xl border border-status-highlight/20">
              ${auth.getUser()?.phone || '0901234567'}
            </div>
          </div>

        </div>
      </div>
    `;
    lucide.createIcons();
    QRPayPage.generateQR();
    QRPayPage.bindEvents();
  },

  bindEvents: () => {
    document.getElementById('qr-pay-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById('qr-amount-input').value);
      const merchantName = document.getElementById('qr-merchant-name').value.trim();
      const qrData = document.getElementById('qr-data-input').value.trim();

      if (!Number.isInteger(amount) || amount < 1000) {
        if (window.Toast) Toast.error('Vui lòng nhập số tiền VND hợp lệ (tối thiểu 1.000 ₫).');
        return;
      }

      const btn = document.getElementById('btn-qr-submit');
      btn.disabled = true;
      btn.innerHTML = '<i data-lucide="loader" class="w-5 h-5 animate-spin"></i> ĐANG XỬ LÝ...';
      lucide.createIcons();

      try {
        await api.qrpay.create({
          amount,
          qrData,
          merchantName: merchantName || 'VietQR NeoViet',
          accountId: state.accounts?.[0]?.id || 'acc-main-001'
        });

        if (window.Toast) {
          Toast.info(`Đã ghi nhận thanh toán QR mô phỏng ${formatUtils.currency(amount, 'VND')} (không trừ số dư thật).`);
        }

        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-warning/20 border border-status-warning/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="flask-conical" class="w-8 h-8 text-status-warning"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Đã Ghi Nhận Thanh Toán QR (Mô Phỏng)</h3>
            <p class="text-[14px] text-ai-muted">Yêu cầu thanh toán QR mô phỏng ${formatUtils.currency(amount, 'VND')} đã được ghi nhận. Đây là giao dịch mô phỏng và không trừ số dư tài khoản thật.</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close(); router.navigate('dashboard');" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              VỀ TRANG CHỦ
            </button>
          </div>
        `);
      } catch (error) {
        const msg = error.message || 'Không thể xử lý giao dịch QR lúc này.';
        if (window.Toast) Toast.error(msg);

        Modal.open(`
          <div class="p-6 text-center border-b border-white/5 relative">
            <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
              <i data-lucide="x" class="w-5 h-5"></i>
            </button>
            <div class="w-16 h-16 rounded-full bg-status-alert/20 border border-status-alert/30 flex items-center justify-center mx-auto mb-4">
              <i data-lucide="alert-circle" class="w-8 h-8 text-status-alert"></i>
            </div>
            <h3 class="text-white text-lg font-bold mb-1">Giao Dịch QR Thất Bại</h3>
            <p class="text-[14px] text-ai-muted">${msg}</p>
          </div>
          <div class="p-6 bg-white/5">
            <button onclick="Modal.close()" class="w-full bg-white/10 hover:bg-white/20 text-white py-3 rounded-xl font-bold transition-all">
              ĐÓNG
            </button>
          </div>
        `);
      }
      lucide.createIcons();

      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="qr-code" class="w-5 h-5"></i> XÁC NHẬN THANH TOÁN QR';
      lucide.createIcons();
    });
  },

  generateQR: () => {
    setTimeout(() => {
      const qrContainer = document.getElementById('qrcode-display');
      if (qrContainer && typeof QRCode !== 'undefined') {
        qrContainer.innerHTML = '';
        new QRCode(qrContainer, {
          text: 'https://neoviet360.vn/pay/' + (auth.getUser()?.id || 'TEST'),
          width: 192, height: 192,
          colorDark: '#07111F',
          colorLight: '#ffffff',
          correctLevel: QRCode.CorrectLevel.H
        });
      } else if (qrContainer) {
        qrContainer.innerHTML = '<span class="text-status-alert text-sm">Thiếu CDN QRCode</span>';
      }
    }, 150);
  }
};
