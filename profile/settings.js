// neoviet360/profile/settings.js
const SettingsPage = {
  render: (container) => {
    const user = window.auth?.getUser() || {};

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Cài đặt tài khoản', back: 'profile' })}
      ${UI.section({
        title: 'Thông tin liên hệ',
        note: 'Thay đổi chỉ lưu trên thiết bị này.',
        body: `<form id="settings-contact-form" class="nv-form" novalidate>
          ${UI.field({ id: 'settings-fullname', label: 'Họ và tên', value: user.fullName, attrs: 'autocomplete="name"' })}
          ${UI.field({ id: 'settings-phone', label: 'Số điện thoại', type: 'tel', value: user.phone, attrs: 'autocomplete="tel"' })}
          ${UI.field({ id: 'settings-email', label: 'Email', type: 'email', value: user.email, help: 'Để nhận thông báo và biên lai', attrs: 'autocomplete="email"' })}
          <div>${UI.button('Lưu thay đổi', { kind: 'main', type: 'submit', id: 'settings-save-btn' })}</div>
        </form>`
      })}
      ${UI.section({
        title: 'Ứng dụng',
        body: UI.rows([
          UI.row({ icon: 'globe', title: 'Ngôn ngữ', note: 'Tiếng Việt', tap: true, end: UI.icon('chevron-right', 'nv-muted'), attrs: 'id="btn-language" aria-haspopup="dialog"' }),
          UI.row({ icon: 'gauge', title: 'Hạn mức chuyển tiền', note: '500.000.000 ₫ mỗi ngày (mô phỏng)', tap: true, end: UI.icon('chevron-right', 'nv-muted'), attrs: 'id="btn-limit" aria-haspopup="dialog"' })
        ])
      })}`, { narrow: true });
    SettingsPage.bindEvents();
  },

  bindEvents: () => {
    const email = document.getElementById('settings-email');
    email.addEventListener('input', () => UI.fieldError('settings-email'));

    document.getElementById('settings-contact-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!email.checkValidity()) {
        UI.fieldError('settings-email', 'Email chưa đúng, ví dụ: ten@email.com');
        email.focus();
        return;
      }

      const ready = UI.busy(document.getElementById('settings-save-btn'), 'Đang lưu…');
      const contact = {
        fullName: document.getElementById('settings-fullname').value.trim(),
        phone: document.getElementById('settings-phone').value.trim(),
        email: email.value.trim()
      };
      await mockDelay(700);

      const updatedUser = { ...(window.auth?.getUser() || {}), ...contact };
      localStorage.setItem('neoviet_user', JSON.stringify(updatedUser));

      // Also sync with active auth storage so tier-aware sessions reflect the change
      if (window.auth && typeof window.auth.updateStoredUser === 'function') {
        window.auth.updateStoredUser(updatedUser);
      }
      ready();

      UI.dialog({
        title: 'Đã lưu thay đổi',
        body: UI.notice('Thông tin liên hệ của bạn đã được cập nhật trên thiết bị này.', { icon: 'circle-check' }),
        actions: `${UI.button('Đóng', { attrs: 'data-do="close"' })}${UI.button('Xem hồ sơ', { kind: 'main', go: 'profile' })}`
      });
    });

    document.getElementById('btn-language').addEventListener('click', () => UI.dialog({
      title: 'Ngôn ngữ',
      body: `<p class="nv-muted">NeoViet 360 hiện chỉ có tiếng Việt.</p>
        ${UI.rows([UI.row({ title: 'Tiếng Việt', end: UI.status('Đang dùng', 'ok') })])}`
    }));

    document.getElementById('btn-limit').addEventListener('click', () => UI.dialog({
      title: 'Hạn mức chuyển tiền',
      body: `<div class="mb-2">${UI.simulated()}</div>
        <p class="nv-muted">Muốn tăng hạn mức, bạn cần xác thực khuôn mặt.</p>
        ${UI.rows([
          UI.row({ title: '500.000.000 ₫', note: 'Mỗi ngày', tap: true, end: UI.status('Đang áp dụng', 'ok'), attrs: 'data-do="close"' }),
          UI.row({ title: 'Nâng lên 1.000.000.000 ₫', note: 'Mỗi ngày, cần xác thực', go: 'ekyc' })
        ])}`
    }));
  }
};

window.SettingsPage = SettingsPage;
