// neoviet360/profile/security.js
// Password, PIN and devices. All three are simulated: the server has no endpoint for them, and the page says so.
const SecurityPage = {
  render: (container) => {
    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Bảo mật', back: 'profile', actions: UI.simulated() })}
      ${UI.notice('Các thao tác trên trang này là mô phỏng. Mật khẩu và phiên đăng nhập thật của bạn không thay đổi.')}
      ${UI.section({
        title: 'Mật khẩu và mã PIN',
        body: UI.rows([
          UI.row({ icon: 'key', title: 'Đổi mật khẩu đăng nhập', tap: true, end: UI.icon('chevron-right', 'nv-muted'), attrs: 'id="btn-change-password" aria-haspopup="dialog"' }),
          UI.row({ icon: 'grid', title: 'Đổi mã PIN Smart OTP', note: 'Dùng để xác thực giao dịch', tap: true, end: UI.icon('chevron-right', 'nv-muted'), attrs: 'id="btn-change-pin" aria-haspopup="dialog"' })
        ])
      })}
      ${UI.section({
        title: 'Thiết bị đăng nhập',
        body: UI.rows([
          UI.row({ icon: /android|iphone|ipad/i.test(navigator.userAgent) ? 'smartphone' : 'monitor', title: SecurityPage.thisDevice(), note: 'Thiết bị này', end: UI.status('Đang dùng', 'ok') }),
          UI.row({ icon: 'smartphone', title: 'iPhone 14 Pro Max', note: 'Thiết bị mẫu', attrs: 'id="sample-device"', end: Prefs.get('sampleDeviceOut', false) ? UI.status('Đã đăng xuất') : UI.button('Đăng xuất', { kind: 'danger', id: 'btn-logout-device', attrs: 'aria-label="Đăng xuất iPhone 14 Pro Max"' }) })
        ])
      })}`, { narrow: true });
    SecurityPage.bindEvents();
  },

  /** "Edge trên Windows", from what the browser says about itself. */
  thisDevice: () => {
    const ua = navigator.userAgent;
    const find = (list) => list.find(([pattern]) => pattern.test(ua))?.[1];
    const browser = find([[/Edg/, 'Edge'], [/OPR|Opera/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]) || 'Trình duyệt';
    const system = find([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS/, 'macOS'], [/Linux/, 'Linux']]);
    return system ? `${browser} trên ${system}` : browser;
  },

  done: (title, text) => UI.dialog({
    title,
    body: UI.notice(text, { icon: 'circle-check' }),
    actions: UI.button('Đóng', { kind: 'main', attrs: 'data-do="close"' })
  }),

  /** A dialog with password fields. check(values) returns [fieldId, message] when something is wrong. */
  openForm: ({ id, title, note, fields, action, check, onDone }) => {
    UI.dialog({
      title,
      body: `<form id="${id}" class="nv-form" novalidate>
        <p class="nv-muted">${UI.esc(note)}</p>
        ${fields.map((f) => UI.field({ type: 'password', required: true, ...f })).join('')}
        ${UI.button(action, { kind: 'main', type: 'submit', block: true })}
      </form>`
    });
    const form = document.getElementById(id);
    form.addEventListener('input', (event) => UI.fieldError(event.target.id));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const problem = check(Object.fromEntries(fields.map((f) => [f.id, document.getElementById(f.id).value])));
      if (problem) {
        UI.fieldError(...problem);
        document.getElementById(problem[0]).focus();
        return;
      }
      UI.busy(form.querySelector('[type="submit"]'), 'Đang cập nhật…');
      await mockDelay(500);
      if (form.isConnected) onDone(); // closed while waiting: nothing to show
    });
  },

  bindEvents: () => {
    document.getElementById('btn-change-password').addEventListener('click', () => SecurityPage.openForm({
      id: 'change-password-form',
      title: 'Đổi mật khẩu đăng nhập',
      note: 'Đây là mô phỏng. Đừng nhập mật khẩu bạn đang dùng ở nơi khác.',
      fields: [
        { id: 'current-password', label: 'Mật khẩu hiện tại', attrs: 'minlength="6" autocomplete="off"' },
        { id: 'new-password', label: 'Mật khẩu mới', help: 'Ít nhất 8 ký tự', attrs: 'minlength="8" autocomplete="off"' }
      ],
      action: 'Cập nhật mật khẩu',
      check: (v) => (v['current-password'].length < 6 ? ['current-password', 'Mật khẩu có ít nhất 6 ký tự.']
        : v['new-password'].length < 8 ? ['new-password', 'Mật khẩu mới cần ít nhất 8 ký tự.'] : null),
      onDone: () => SecurityPage.done('Đã đổi mật khẩu (mô phỏng)', 'Mật khẩu đăng nhập thật của bạn vẫn như cũ.')
    }));

    document.getElementById('btn-change-pin').addEventListener('click', () => SecurityPage.openForm({
      id: 'change-pin-form',
      title: 'Đổi mã PIN Smart OTP',
      note: 'Đây là mô phỏng. Đừng nhập mã PIN bạn đang dùng ở nơi khác.',
      fields: [{ id: 'new-pin', label: 'Mã PIN mới', help: '6 chữ số', attrs: 'minlength="6" maxlength="6" inputmode="numeric" autocomplete="off"' }],
      action: 'Cập nhật mã PIN',
      check: (v) => (/^\d{6}$/.test(v['new-pin']) ? null : ['new-pin', 'Mã PIN gồm đúng 6 chữ số.']),
      onDone: () => SecurityPage.done('Đã đổi mã PIN (mô phỏng)', 'Mã PIN mới không được lưu và không dùng cho giao dịch.')
    }));

    document.getElementById('btn-logout-device')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      UI.busy(btn, 'Đang đăng xuất…');
      await mockDelay(600);
      Prefs.set('sampleDeviceOut', true);
      btn.outerHTML = UI.status('Đã đăng xuất');
      Toast.success('Đã đăng xuất iPhone 14 Pro Max (mô phỏng)');
    });
  }
};

window.SecurityPage = SecurityPage;
