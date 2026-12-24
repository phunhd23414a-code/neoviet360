// neoviet360/pages/ProfilePage.js
// Who is signed in, their points, and the way to settings and security.
const ProfilePage = {
  render: (container) => {
    const user = window.auth?.getUser() || {};
    const name = user.fullName || 'Khách hàng NeoViet';
    // A Google or Zalo sign-in brings the person's own photo; everyone else gets the initial.
    const photo = /^https?:\/\//i.test(user.avatar || '')
      ? `<img src="${UI.esc(user.avatar)}" alt="Ảnh đại diện của ${UI.esc(name)}" referrerpolicy="no-referrer" class="nv-avatar nv-avatar-lg">`
      : UI.avatar(name, { size: 'lg' });

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Hồ sơ cá nhân' })}
      <section class="flex flex-wrap items-center gap-x-5 gap-y-4" aria-label="Thông tin của tôi">
        <div class="relative flex-none">${photo}
          <button type="button" id="btn-change-avatar" class="nv-tool nv-avatar-edit" aria-label="Thay đổi ảnh đại diện">${UI.icon('camera')}</button>
        </div>
        <div class="min-w-0 flex-1 basis-[200px]">
          <h2 class="nv-h2 break-words">${UI.esc(name)}</h2>
          <p class="nv-muted break-words">${UI.esc(user.email || 'Chưa cập nhật email')}</p>
          <p class="nv-muted">${UI.esc(user.phone || 'Chưa cập nhật số điện thoại')}</p>
        </div>
        <div class="basis-full">${UI.rows([
        UI.row({
          icon: 'gift', title: 'Điểm thưởng', note: user.tier ? `Hạng ${user.tier}` : 'Xem điểm và đổi quà', go: 'rewards',
          end: `<b id="profile-points" class="nv-num"></b>${UI.icon('chevron-right', 'nv-muted')}`, attrs: 'aria-label="Xem điểm thưởng NeoPoints"'
        })
      ])}</div>
      </section>

      ${UI.section({
        title: 'Cài đặt chung',
        body: UI.rows([
          UI.row({ icon: 'user', title: 'Thông tin liên hệ', note: 'Họ tên, số điện thoại, email', go: 'settings' }),
          UI.row({ icon: 'globe', title: 'Ngôn ngữ', note: 'Tiếng Việt', go: 'settings?muc=ngon-ngu', attrs: 'aria-label="Chọn ngôn ngữ, đang dùng Tiếng Việt"' }),
          UI.row({ icon: 'bell', title: 'Quản lý thông báo', note: 'Chọn loại thông báo muốn nhận', go: 'settings?muc=thong-bao', attrs: 'aria-label="Quản lý thông báo"' })
        ])
      })}

      ${UI.section({
        title: 'Bảo mật',
        body: UI.rows([
          UI.row({ icon: 'shield', title: 'Đổi mật khẩu hoặc mã PIN', go: 'security', attrs: 'aria-label="Đổi mật khẩu hoặc mã PIN"' }),
          UI.row({ icon: 'smartphone', title: 'Quản lý thiết bị', go: 'security', attrs: 'aria-label="Quản lý thiết bị đăng nhập"' }),
          `<button type="button" class="nv-row" role="switch" aria-checked="${Prefs.get('biometric', true)}" id="btn-biometric" aria-label="Bật tắt đăng nhập sinh trắc học">
            <span class="nv-ring">${UI.icon('fingerprint')}</span>
            <span class="nv-row-text"><b>Đăng nhập sinh trắc học</b><small>Mô phỏng, chưa đổi cách bạn đăng nhập</small></span>
            <span class="nv-switch" aria-hidden="true"></span>
          </button>`
        ])
      })}

      <div class="mt-6">${UI.button('Đăng xuất', { kind: 'danger', icon: 'log-out', id: 'btn-profile-logout', attrs: 'aria-label="Đăng xuất khỏi tài khoản"' })}</div>
    `, { narrow: true });

    document.getElementById('btn-change-avatar').addEventListener('click', () => Toast.info('Bản này chưa hỗ trợ đổi ảnh đại diện.'));
    document.getElementById('btn-biometric').addEventListener('click', (event) => {
      ProfilePage.toggleSwitch(event.currentTarget);
      Prefs.set('biometric', event.currentTarget.getAttribute('aria-checked') === 'true');
    });
    document.getElementById('btn-profile-logout').addEventListener('click', () => window.auth.logout());
    ProfilePage.fillPoints();
  },

  /** The same number as the rewards page. Left out when it cannot be loaded; the row still opens that page. */
  fillPoints: async () => {
    let points = null;
    let simulated = false;
    try {
      ({ points, simulated } = await RewardsPage.load());
    } catch (error) {
      console.warn('Points could not be loaded:', error?.message);
    }
    const el = document.getElementById('profile-points');
    if (!el || points === null) return;
    el.textContent = `${RewardsPage.number(points)} điểm`;
    if (simulated) el.closest('.nv-row').querySelector('small').textContent += ', mô phỏng';
  },

  toggleSwitch: (el) => UI.setToggle(el, el.getAttribute('aria-checked') !== 'true'),

  /** Not on the page until there is a dark theme. The stored choice stays; bind a UI.toggle to this to bring it back. */
  toggleTheme: (el) => {
    const isLight = document.documentElement.classList.toggle('light-mode');
    localStorage.setItem('neoviet_theme', isLight ? 'light' : 'dark');
    if (el) UI.setToggle(el, isLight);
  }
};

window.ProfilePage = ProfilePage;
