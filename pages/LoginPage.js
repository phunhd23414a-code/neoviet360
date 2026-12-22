// neoviet360/pages/LoginPage.js
const LoginPage = {
  render: (container) => {
    container.innerHTML = `
      <div class="min-h-screen w-full flex items-center justify-center p-4 relative overflow-hidden select-none animate__animated animate__fadeIn">
        <div class="absolute inset-0 cyber-grid opacity-10 pointer-events-none"></div>
        <div class="absolute top-[-10%] left-[-20%] w-[500px] h-[500px] bg-status-highlight/10 rounded-full blur-[120px] pointer-events-none animate-pulse" style="animation-duration: 8s;"></div>
        <div class="absolute bottom-[-10%] right-[-20%] w-[500px] h-[500px] bg-status-premium/10 rounded-full blur-[120px] pointer-events-none animate-pulse" style="animation-duration: 10s;"></div>

        <div class="w-full max-w-md bg-[#0C1728]/70 backdrop-blur-[20px] border border-[#00F5FF]/10 rounded-3xl p-8 sm:p-10 shadow-[0_25px_60px_rgba(0,0,0,0.6)] relative z-10 transition-all hover:border-[#00F5FF]/20 duration-500">

          <div class="flex justify-center mb-5">
            <div id="system-status-badge"
                 class="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11.5px] font-medium border border-white/10 bg-white/5 text-ai-muted transition-all duration-300">
              <span id="system-status-dot" class="w-2 h-2 rounded-full bg-cyan-400 animate-pulse"></span>
              <span id="system-status-text">Đang kiểm tra trạng thái hệ thống...</span>
            </div>
          </div>

          <div class="text-center mb-7">
            <div class="inline-flex p-3.5 rounded-2xl bg-[#00E676]/10 border border-[#00E676]/20 mb-4 shadow-[0_0_25px_rgba(0,230,118,0.12)] animate__animated animate__zoomIn">
              <i data-lucide="shield-check" class="w-6 h-6 text-status-highlight"></i>
            </div>
            <h1 class="text-2xl font-bold text-white tracking-tight">Đăng nhập NeoViet 360</h1>
            <p class="text-ai-muted text-sm mt-1.5 leading-relaxed max-w-xs mx-auto">Quản lý tài chính, thanh toán và ưu đãi của bạn trong một nơi.</p>
          </div>

          <div id="login-form-container">
            <form id="spa-login-form" class="space-y-4">
              <div role="group" aria-labelledby="login-account-label">
                <p id="login-account-label" class="text-sm font-medium text-ai-muted mb-1.5">Chọn tài khoản có sẵn</p>
                <div class="grid grid-cols-2 gap-2">
                  <button type="button" data-login-account data-email="admin@neoviet360.vn" data-password="password123" aria-pressed="true"
                          class="text-left rounded-xl border border-white/10 bg-white/5 p-3 min-w-0 transition-colors hover:border-white/30 aria-pressed:border-[#00E676] aria-pressed:bg-[#00E676]/10">
                    <span class="block text-white text-[13px] font-semibold">Admin</span>
                    <span class="block text-ai-muted text-[11px] break-all">admin@neoviet360.vn</span>
                    <span class="block text-ai-muted text-[11px]">Mật khẩu: password123</span>
                  </button>
                  <button type="button" data-login-account data-email="demo@neoviet360.vn" data-password="demo123" aria-pressed="false"
                          class="text-left rounded-xl border border-white/10 bg-white/5 p-3 min-w-0 transition-colors hover:border-white/30 aria-pressed:border-[#00E676] aria-pressed:bg-[#00E676]/10">
                    <span class="block text-white text-[13px] font-semibold">Demo</span>
                    <span class="block text-ai-muted text-[11px] break-all">demo@neoviet360.vn</span>
                    <span class="block text-ai-muted text-[11px]">Mật khẩu: demo123</span>
                  </button>
                </div>
              </div>

              <div>
                <label class="block text-sm font-medium text-ai-muted mb-1.5">Email</label>
                <div class="relative">
                  <i data-lucide="mail" class="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ai-muted"></i>
                  <input type="email" id="login-username" value="admin@neoviet360.vn" required autocomplete="email"
                         class="w-full bg-black/30 border border-white/10 rounded-xl pl-12 pr-4 py-3.5 text-white placeholder-ai-muted/30 outline-none transition-all focus:border-status-highlight/40 focus:shadow-[0_0_15px_rgba(0,230,118,0.1)] text-[14px]">
                </div>
              </div>

              <div>
                <label class="block text-sm font-medium text-ai-muted mb-1.5">Mật khẩu</label>
                <div class="relative">
                  <i data-lucide="lock" class="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ai-muted"></i>
                  <input type="password" id="login-password" value="password123" required autocomplete="current-password"
                         class="w-full bg-black/30 border border-white/10 rounded-xl pl-12 pr-4 py-3.5 text-white placeholder-ai-muted/30 outline-none transition-all focus:border-status-highlight/40 focus:shadow-[0_0_15px_rgba(0,230,118,0.1)] text-[14px]">
                </div>
              </div>

              <div class="flex items-center justify-between text-[13px] pt-1">
                <label class="flex items-center gap-2 text-ai-muted cursor-pointer select-none transition-colors hover:text-white/80">
                  <input type="checkbox" id="login-remember" class="rounded bg-black/50 border-white/10 text-status-highlight focus:ring-0 accent-status-highlight cursor-pointer">
                  <span>Ghi nhớ đăng nhập trong 15 phút</span>
                </label>
                <a href="#" id="btn-recover-key" class="text-status-highlight hover:text-white transition-colors text-[13px] font-medium">Quên mật khẩu?</a>
              </div>

              <button type="submit" id="btn-submit-login"
                      class="relative w-full overflow-hidden rounded-xl border-0 py-3.5 font-bold text-[14px] tracking-wide transition-all duration-300 flex items-center justify-center gap-2 mt-2 group
                             bg-gradient-to-r from-[#00E676]/90 to-[#00C4F4]/80 text-white
                             shadow-[0_0_20px_rgba(0,230,118,0.15)] hover:shadow-[0_0_30px_rgba(0,230,118,0.3)]
                             hover:from-[#00E676]/100 hover:to-[#00C4F4]/90 active:scale-[0.98]">
                <i data-lucide="log-in" class="w-4 h-4 group-hover:translate-x-0.5 transition-transform"></i>
                Đăng nhập
              </button>

              <button type="button" id="btn-quick-demo"
                      class="w-full rounded-xl py-3 px-4 font-semibold text-[13px] tracking-wide whitespace-nowrap transition-all duration-300 flex items-center justify-center gap-2
                             bg-[#00F5FF]/10 hover:bg-[#00F5FF]/20 text-[#7DF9FF] border border-[#00F5FF]/30
                             hover:border-[#00F5FF]/60 shadow-[0_0_18px_rgba(0,245,255,0.08)] active:scale-[0.98]">
                <i data-lucide="zap" class="w-4 h-4 text-[#00F5FF]"></i>
                Vào nhanh chế độ Demo
              </button>
            </form>

            <div class="mt-7 pt-6 border-t border-white/10">
              <p class="text-center text-ai-muted text-[13px] mb-3">Bạn mới sử dụng NeoViet?</p>
              <button type="button" id="btn-open-register"
                      class="w-full bg-white/5 hover:bg-white/10 text-white border border-white/10 py-3 rounded-xl font-semibold text-[13px] tracking-wide transition-all
                             flex items-center justify-center gap-2 group">
                <i data-lucide="user-plus" class="w-4 h-4 group-hover:scale-110 transition-transform text-status-premium"></i>
                Tạo tài khoản
              </button>
            </div>
          </div>

          <div id="register-form-container" class="hidden space-y-4">
            <button type="button" id="btn-back-login" class="text-ai-muted hover:text-white transition-colors flex items-center gap-2 text-[13px] mb-4">
              <i data-lucide="arrow-left" class="w-4 h-4"></i> Quay lại đăng nhập
            </button>
            <form id="register-form" class="space-y-4">
              <div>
                <label class="block text-sm font-medium text-ai-muted mb-1.5">Họ và tên</label>
                <input type="text" id="register-name" class="w-full px-4 py-3 bg-black/30 border border-white/10 rounded-xl text-white placeholder-ai-muted/30 outline-none transition-all focus:border-status-highlight/40 focus:shadow-[0_0_15px_rgba(0,230,118,0.1)]" placeholder="Ví dụ: Nguyễn Văn A" required>
              </div>
              <div>
                <label class="block text-sm font-medium text-ai-muted mb-1.5">Email</label>
                <input type="email" id="register-email" class="w-full px-4 py-3 bg-black/30 border border-white/10 rounded-xl text-white placeholder-ai-muted/30 outline-none transition-all focus:border-status-highlight/40 focus:shadow-[0_0_15px_rgba(0,230,118,0.1)]" required>
              </div>
              <div>
                <label class="block text-sm font-medium text-ai-muted mb-1.5">Mật khẩu</label>
                <input type="password" id="register-password" class="w-full px-4 py-3 bg-black/30 border border-white/10 rounded-xl text-white placeholder-ai-muted/30 outline-none transition-all focus:border-status-highlight/40 focus:shadow-[0_0_15px_rgba(0,230,118,0.1)]" placeholder="Từ 6 ký tự trở lên" required>
              </div>
              <button type="submit" id="btn-submit-register"
                      class="w-full bg-gradient-to-r from-status-premium/90 to-[#A855F7]/80 text-white border-0 py-3 rounded-xl font-semibold text-[13px] tracking-wide transition-all shadow-[0_0_20px_rgba(168,85,247,0.15)] hover:shadow-[0_0_30px_rgba(168,85,247,0.3)] hover:from-status-premium hover:to-[#A855F7] flex items-center justify-center gap-2 mt-4 group active:scale-[0.98]">
                <i data-lucide="check-circle" class="w-4 h-4 group-hover:scale-110 transition-transform"></i> ĐĂNG KÝ & ĐỊNH DANH eKYC
              </button>
            </form>
          </div>
        </div>
      </div>
    `;
    lucide.createIcons();
    LoginPage.bindEvents();
    LoginPage.checkSystemHealth();
  },

  checkSystemHealth: async () => {
    const badge = document.getElementById('system-status-badge');
    const dot = document.getElementById('system-status-dot');
    const text = document.getElementById('system-status-text');
    if (!badge || !dot || !text) return;

    const setDemoBadge = () => {
      badge.className = 'inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11.5px] font-medium border border-cyan-400/30 bg-cyan-400/10 text-cyan-200 transition-all duration-300';
      dot.className = 'w-2 h-2 rounded-full bg-cyan-400';
      text.textContent = 'Chế độ Demo tức thì sẵn sàng';
    };

    const setLiveBadge = () => {
      badge.className = 'inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11.5px] font-medium border border-emerald-400/30 bg-emerald-400/10 text-emerald-300 transition-all duration-300';
      dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
      text.textContent = 'Hệ thống sẵn sàng • Live DB';
    };

    try {
      if (!window.api?.system?.health) {
        setDemoBadge();
        return;
      }
      const health = await window.api.system.health({ timeoutMs: 3500 });
      if (health && health.db === 'connected') {
        setLiveBadge();
      } else {
        setDemoBadge();
        // Silently trigger background DB wake without blocking user interaction
        if (window.api?.system?.wake) {
          window.api.system.wake().catch(() => {});
        }
      }
    } catch {
      setDemoBadge();
    }
  },

  /** Account cards fill the form; editing the form by hand clears the highlighted card. */
  bindAccountPicker: () => {
    const emailInput = document.getElementById('login-username');
    const passwordInput = document.getElementById('login-password');
    const cards = Array.from(document.querySelectorAll('[data-login-account]'));

    const syncCards = () => {
      cards.forEach((card) => {
        const active = card.dataset.email === emailInput.value.trim().toLowerCase()
          && card.dataset.password === passwordInput.value;
        card.setAttribute('aria-pressed', String(active));
      });
    };

    cards.forEach((card) => {
      card.addEventListener('click', () => {
        emailInput.value = card.dataset.email;
        passwordInput.value = card.dataset.password;
        syncCards();
      });
    });
    [emailInput, passwordInput].forEach((input) => input.addEventListener('input', syncCards));
  },

  bindEvents: () => {
    LoginPage.bindAccountPicker();

    // Handle login form submission
    document.getElementById('spa-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();

      const email = document.getElementById('login-username').value;
      const password = document.getElementById('login-password').value;
      const remember = document.getElementById('login-remember').checked;

      const btnSubmit = document.getElementById('btn-submit-login');
      try {
        btnSubmit.disabled = true;
        btnSubmit.innerHTML = '<i data-lucide="loader" class="w-4 h-4 animate-spin"></i> Đang đăng nhập...';
        lucide.createIcons();

        await auth.login(email, password, remember);

        if (window.state && typeof state.initData === 'function') {
          await state.initData();
        }

        if (window.Toast && auth.getConnectionMode() === 'live') {
          Toast.success('Đăng nhập thành công!');
        }

        if (window.router) {
          router.navigate('dashboard');
        }
      } catch (error) {
        console.error('Login error:', error);
        const message = error.message || 'Lỗi đăng nhập. Vui lòng kiểm tra thông tin.';

        if (window.Toast) {
          Toast.error(message);
        }

        btnSubmit.disabled = false;
        btnSubmit.innerHTML = '<i data-lucide="log-in" class="w-4 h-4"></i> Đăng nhập';
        lucide.createIcons();
      }
    });

    // Handle 1-click quick demo login for recruiters / CV viewers
    document.getElementById('btn-quick-demo')?.addEventListener('click', async () => {
      const btnDemo = document.getElementById('btn-quick-demo');
      if (!btnDemo) return;
      btnDemo.disabled = true;
      btnDemo.innerHTML = '<i data-lucide="loader" class="w-4 h-4 animate-spin"></i> Đang mở không gian Demo...';
      lucide.createIcons();

      try {
        await auth.demoLogin(true);

        if (window.state && typeof state.initData === 'function') {
          await state.initData();
        }

        if (window.router) {
          router.navigate('dashboard');
        }
      } catch (error) {
        console.error('Quick demo login error:', error);
        if (window.Toast) {
          Toast.error(error.message || 'Không thể mở chế độ Demo lúc này.');
        }
        btnDemo.disabled = false;
        btnDemo.innerHTML = '<i data-lucide="zap" class="w-4 h-4 text-[#00F5FF]"></i> Vào nhanh chế độ Demo';
        lucide.createIcons();
      }
    });

    // Handle recover key button
    document.getElementById('btn-recover-key').addEventListener('click', (e) => {
      e.preventDefault();
      Modal.open(`
        <div class="p-8 text-center border-b border-white/5 relative">
          <button onclick="Modal.close()" class="absolute top-6 right-6 text-ai-muted hover:text-white transition-colors">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
          <div class="w-20 h-20 rounded-full bg-status-highlight/20 border-2 border-status-highlight/30 flex items-center justify-center mx-auto mb-5 shadow-[0_0_30px_rgba(0,230,118,0.2)]">
            <i data-lucide="key" class="w-10 h-10 text-status-highlight"></i>
          </div>
          <h3 class="text-white text-xl font-bold mb-2">Quên mật khẩu</h3>
          <p class="text-[14px] text-ai-muted leading-relaxed">Tính năng đặt lại mật khẩu đang được hoàn thiện. Bạn có thể dùng nút "Vào nhanh chế độ Demo" để trải nghiệm ngay.</p>
        </div>
        <div class="p-6 bg-white/5">
          <button onclick="Modal.close()" class="w-full bg-status-highlight/20 hover:bg-status-highlight/30 text-status-highlight border border-status-highlight/50 py-4 rounded-xl font-bold transition-all">
            ĐÃ HIỂU
          </button>
        </div>
      `);
      lucide.createIcons();
    });

    document.getElementById('btn-open-register').addEventListener('click', () => {
      document.getElementById('login-form-container').classList.add('hidden');
      document.getElementById('register-form-container').classList.remove('hidden');
    });

    document.getElementById('btn-back-login').addEventListener('click', () => {
      document.getElementById('register-form-container').classList.add('hidden');
      document.getElementById('login-form-container').classList.remove('hidden');
    });

    document.getElementById('register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-submit-register');
      const name = document.getElementById('register-name').value.trim();
      const email = document.getElementById('register-email').value.trim();
      const password = document.getElementById('register-password').value;

      if (password.length < 6) {
        if (window.Toast) Toast.warning('Mật khẩu cần tối thiểu 6 ký tự.');
        return;
      }

      btn.innerHTML = `<i class="animate-spin w-4 h-4" data-lucide="loader"></i> ĐANG KHỞI TẠO...`;
      btn.disabled = true;
      lucide.createIcons();

      try {
        let established = false;
        if (window.api?.auth?.register) {
          try {
            const result = await window.api.auth.register(email, password, name);
            if (result?.token && result?.user) {
              window.auth.establishSession(result.token, result.user, false, result.mode || 'live');
              established = true;
            }
          } catch (regErr) {
            // Chỉ mở phiên demo khi máy chủ/DB không phản hồi; lỗi 4xx (email trùng, dữ liệu sai,
            // quá nhiều lần thử) phải hiện cho người dùng.
            if (!(regErr?.isNetworkError || regErr?.isTimeout || regErr?.status >= 500)) {
              throw regErr;
            }
            console.warn('Backend register fallback to local demo profile:', regErr?.message);
          }
        }

        if (!established) {
          let fallbackUser = null;
          try {
            const response = await fetch('./data/user.json');
            if (response.ok) {
              const text = await response.text();
              if (text.trim()) {
                fallbackUser = JSON.parse(text);
              }
            }
          } catch {
            // Safe fallback below
          }

          const user = {
            ...(fallbackUser || {}),
            id: `demo-reg-${Date.now()}`,
            email,
            name: name || email.split('@')[0],
            fullName: name || email.split('@')[0],
            kycStatus: 'VERIFIED',
            tier: 'Thành viên',
            mock: true
          };

          window.auth.establishSession(`demo-registration-token-${Date.now()}`, user, false, 'demo');
        }

        if (window.state && typeof state.initData === 'function') {
          await state.initData();
        }

        if (window.Toast) {
          Toast.success('Đăng ký & định danh eKYC thành công!');
        }

        if (window.router) {
          router.navigate('dashboard');
        }
      } catch (error) {
        console.error('Lỗi đăng ký:', error);
        if (window.Toast) {
          Toast.error(error.message || 'Không thể đăng ký tài khoản lúc này.');
        }
        btn.disabled = false;
        btn.innerHTML = `<i data-lucide="check-circle" class="w-4 h-4"></i> ĐĂNG KÝ & ĐỊNH DANH eKYC`;
        lucide.createIcons();
      }
    });
  }
};

window.LoginPage = LoginPage;
