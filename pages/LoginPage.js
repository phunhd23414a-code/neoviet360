// neoviet360/pages/LoginPage.js
const LoginPage = {
  render: (container) => {
    container.innerHTML = `
      <div class="nv nv-login">
        <div class="nv-login-side nv-hero" aria-hidden="true">
          <p>Số dư, chuyển tiền, thu tiền và chi tiêu của bạn ở cùng một nơi.</p>
        </div>
        <main class="nv-login-main">
          <p class="nv-logo"><img src="./public/logo-mark.svg" alt="" width="192" height="172"><span>NeoViet 360</span></p>

          <div id="login-form-container">
            <h1>Đăng nhập</h1>
            <p id="system-status-badge" class="nv-login-state" role="status"><span id="system-status-dot"></span><span id="system-status-text">Đang kiểm tra máy chủ…</span></p>

            <div class="nv-login-demo">
              <p><b>Lần đầu xem NeoViet 360?</b> Mở ngay với dữ liệu mô phỏng, không cần tài khoản.</p>
              ${UI.button('Vào nhanh chế độ Demo', { id: 'btn-quick-demo', icon: 'arrow-right', block: true })}
            </div>

            ${LoginPage.endedNotice()}
            <form id="spa-login-form" class="nv-form">
              <div role="group" aria-labelledby="login-account-label">
                <p id="login-account-label" class="nv-label">Chọn tài khoản có sẵn</p>
                <div class="nv-login-accounts">
                  <button type="button" data-login-account data-email="admin@neoviet360.vn" data-password="password123" aria-pressed="true">
                    <b>Admin</b><span>admin@neoviet360.vn</span><span>Mật khẩu: password123</span>
                  </button>
                  <button type="button" data-login-account data-email="demo@neoviet360.vn" data-password="demo123" aria-pressed="false">
                    <b>Demo</b><span>demo@neoviet360.vn</span><span>Mật khẩu: demo123</span>
                  </button>
                </div>
              </div>

              <div class="nv-f">
                <label for="login-username">Email</label>
                <div class="nv-input-box">
                  <input type="email" id="login-username" value="admin@neoviet360.vn" required autocomplete="email">
                </div>
              </div>

              <div class="nv-f">
                <label for="login-password">Mật khẩu</label>
                <div class="nv-input-box">
                  <input type="password" id="login-password" value="password123" required autocomplete="current-password">
                  <button type="button" class="nv-tool" data-show-password="login-password" aria-label="Hiện mật khẩu">${UI.icon('eye')}</button>
                </div>
              </div>

              <div class="nv-login-line">
                <label class="nv-check"><input type="checkbox" id="login-remember"><span>Giữ đăng nhập khi đóng trình duyệt, tối đa 15 phút</span></label>
                <button type="button" id="btn-recover-key" class="nv-link">Quên mật khẩu?</button>
              </div>

              <div id="login-error" hidden></div>
              ${UI.button('Đăng nhập', { kind: 'main', type: 'submit', id: 'btn-submit-login', block: true })}
            </form>

            <p class="nv-login-new">Chưa có tài khoản? <button type="button" id="btn-open-register" class="nv-link">Tạo tài khoản</button></p>
          </div>

          <div id="register-form-container" class="hidden">
            <button type="button" id="btn-back-login" class="nv-back">${UI.icon('arrow-left')}<span>Quay lại đăng nhập</span></button>
            <h1>Tạo tài khoản</h1>
            <form id="register-form" class="nv-form">
              ${UI.field({ id: 'register-name', label: 'Họ và tên', placeholder: 'Ví dụ: Nguyễn Văn A', required: true, attrs: 'autocomplete="name"' })}
              ${UI.field({ id: 'register-email', label: 'Email', type: 'email', required: true, attrs: 'autocomplete="email"' })}
              ${UI.field({ id: 'register-password', label: 'Mật khẩu', type: 'password', required: true, help: 'Từ 8 ký tự trở lên', attrs: 'autocomplete="new-password"', suffix: `<button type="button" class="nv-tool" data-show-password="register-password" aria-label="Hiện mật khẩu">${UI.icon('eye')}</button>` })}
              <div id="register-error" hidden></div>
              ${UI.button('Tạo tài khoản', { kind: 'main', type: 'submit', id: 'btn-submit-register', block: true })}
            </form>
          </div>
        </main>
      </div>
    `;
    LoginPage.bindEvents();
    LoginPage.checkSystemHealth();
  },

  /** Why the person is here again although they did not sign out. */
  endedNotice: () => {
    const text = {
      idle: 'Bạn đã được đăng xuất vì không thao tác trong 15 phút.',
      expired: 'Phiên đăng nhập đã kết thúc. Bạn đăng nhập lại để tiếp tục nhé.'
    }[window.auth?.endedBy];
    return text ? `<div id="login-ended" class="nv-login-ended" role="status">${UI.notice(text)}</div>` : '';
  },

  checkSystemHealth: async () => {
    const badge = document.getElementById('system-status-badge');
    const text = document.getElementById('system-status-text');
    if (!badge || !text) return;

    const setDemoBadge = () => {
      badge.dataset.state = 'demo';
      text.textContent = 'Chế độ Demo sẵn sàng, dùng dữ liệu mô phỏng';
    };

    const setLiveBadge = () => {
      badge.dataset.state = 'live';
      text.textContent = 'Máy chủ đang hoạt động';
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

  /** An error stays next to the form until the next try. raw: the server's own words, folded away when they are not what we show. */
  showError: (box, message = '', raw = '') => {
    box.hidden = !message;
    const detail = raw && raw !== message ? `<details class="nv-details"><summary>Chi tiết kỹ thuật</summary><p class="nv-small">${UI.esc(raw)}</p></details>` : '';
    box.innerHTML = message ? UI.notice(message, { tone: 'bad', body: detail }) : '';
  },

  bindEvents: () => {
    LoginPage.bindAccountPicker();

    document.querySelectorAll('[data-show-password]').forEach((button) => button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.showPassword);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-label', show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
      button.innerHTML = UI.icon(show ? 'eye-off' : 'eye');
    }));

    // Handle login form submission
    document.getElementById('spa-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();

      const email = document.getElementById('login-username').value;
      const password = document.getElementById('login-password').value;
      const remember = document.getElementById('login-remember').checked;

      const btnSubmit = document.getElementById('btn-submit-login');
      const ready = UI.busy(btnSubmit, 'Đang đăng nhập…');
      const errorBox = document.getElementById('login-error');
      LoginPage.showError(errorBox);
      try {
        await auth.login(email, password, remember);

        if (window.state && typeof state.initData === 'function') {
          await state.initData();
        }

        if (window.Toast && auth.getConnectionMode() === 'live') {
          Toast.success('Đăng nhập thành công!');
        }

        if (window.router) {
          router.enter();
        }
      } catch (error) {
        console.error('Login error:', error);
        const message = UI.errorText(error, 'Lỗi đăng nhập. Vui lòng kiểm tra thông tin.');
        LoginPage.showError(errorBox, message, error.message);
        ready();
      }
    });

    // Handle 1-click quick demo login for recruiters / CV viewers
    document.getElementById('btn-quick-demo')?.addEventListener('click', async () => {
      const btnDemo = document.getElementById('btn-quick-demo');
      if (!btnDemo) return;
      const ready = UI.busy(btnDemo, 'Đang mở chế độ Demo…');

      try {
        await auth.demoLogin(true);

        if (window.state && typeof state.initData === 'function') {
          await state.initData();
        }

        if (window.router) {
          router.enter();
        }
      } catch (error) {
        console.error('Quick demo login error:', error);
        if (window.Toast) {
          Toast.error(UI.errorText(error, 'Không thể mở chế độ Demo lúc này.'));
        }
        ready();
      }
    });

    // Handle recover key button
    document.getElementById('btn-recover-key').addEventListener('click', () => {
      const box = UI.dialog({
        title: 'Quên mật khẩu',
        body: `<p>NeoViet 360 là bản mô phỏng và không gửi được email, nên không đặt lại mật khẩu được. Bạn chọn một cách vào khác:</p>
          <div class="mt-3">${UI.rows([
            UI.row({ icon: 'user', title: 'Dùng tài khoản có sẵn', note: 'Điền sẵn email và mật khẩu của Admin', tap: true, attrs: 'data-recover="admin"' }),
            UI.row({ icon: 'plus', title: 'Tạo tài khoản mới', note: 'Mật khẩu của tài khoản bạn tự tạo không lấy lại được', tap: true, attrs: 'data-recover="register"' }),
            UI.row({ icon: 'arrow-right', title: 'Vào chế độ Demo', note: 'Dữ liệu mô phỏng, không cần mật khẩu', tap: true, attrs: 'data-recover="demo"' })
          ])}</div>`
      });
      box.querySelectorAll('[data-recover]').forEach((row) => row.addEventListener('click', () => {
        Modal.close();
        if (row.dataset.recover === 'admin') {
          document.querySelector('[data-login-account]').click();
          document.getElementById('btn-submit-login').focus();
        } else {
          document.getElementById(row.dataset.recover === 'register' ? 'btn-open-register' : 'btn-quick-demo').click();
          if (row.dataset.recover === 'register') document.getElementById('register-name').focus();
        }
      }));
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

      if (password.length < 8) {
        UI.fieldError('register-password', 'Mật khẩu cần tối thiểu 8 ký tự.');
        document.getElementById('register-password').focus();
        return;
      }
      UI.fieldError('register-password');
      const errorBox = document.getElementById('register-error');
      LoginPage.showError(errorBox);
      const ready = UI.busy(btn, 'Đang tạo tài khoản…');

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
            mock: true
          };

          window.auth.establishSession(`demo-registration-token-${Date.now()}`, user, false, 'demo');
        }

        if (window.state && typeof state.initData === 'function') {
          await state.initData();
        }

        if (window.Toast) {
          Toast.success('Tạo tài khoản thành công!');
        }

        if (window.router) {
          router.enter();
        }
      } catch (error) {
        console.error('Lỗi đăng ký:', error);
        LoginPage.showError(errorBox, UI.errorText(error, 'Không thể đăng ký tài khoản lúc này.'));
        ready();
      }
    });
  }
};

window.LoginPage = LoginPage;
