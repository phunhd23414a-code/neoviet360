// neoviet360/profile/settings.js
const SettingsPage = {
  // [type, icon, label, note]: what the bell shows. Security and system notices always do.
  NEWS: [
    ['TRANSACTION', 'arrow-left-right', 'Giao dịch', 'Tiền vào và tiền ra'],
    ['BUDGET', 'target', 'Ngân sách', 'Khi một hạn mức chi gần hết'],
    ['BILL', 'receipt-text', 'Hóa đơn', 'Hóa đơn sắp đến hạn hoặc quá hạn'],
    ['REWARD', 'gift', 'Điểm thưởng', 'Điểm nhận được và quà']
  ],
  LIMITS: [500_000_000, 1_000_000_000], // đồng a day; the higher one needs the face check
  limit: () => Prefs.get('transferLimit', SettingsPage.LIMITS[0]),
  limitNote: () => `${UI.money(SettingsPage.limit())} mỗi ngày (mô phỏng)`,

  render: (container) => {
    const user = window.auth?.getUser() || {};
    const off = Prefs.get('newsOff', []);

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Cài đặt tài khoản', back: 'profile' })}
      ${UI.section({
        title: 'Thông tin liên hệ',
        note: 'Chỉ đổi trên thiết bị này, cho đến khi bạn đăng xuất. Email đăng nhập không đổi.',
        body: `<form id="settings-contact-form" class="nv-form" novalidate>
          ${UI.field({ id: 'settings-fullname', label: 'Họ và tên', value: user.fullName, required: true, attrs: 'maxlength="80" autocomplete="name"' })}
          ${UI.field({ id: 'settings-phone', label: 'Số điện thoại', type: 'tel', value: user.phone, help: 'Số Việt Nam, 10 chữ số. Có thể để trống', attrs: 'maxlength="20" autocomplete="tel"' })}
          ${UI.field({ id: 'settings-email', label: 'Email', type: 'email', value: user.email, required: true, attrs: 'maxlength="120" autocomplete="email"' })}
          <div>${UI.button('Lưu thay đổi', { kind: 'main', type: 'submit', id: 'settings-save-btn' })}</div>
        </form>`
      })}
      ${UI.section({
        title: 'Thông báo',
        id: 'settings-news',
        note: 'Chọn loại hiện ở biểu tượng chuông. Lựa chọn lưu trên thiết bị này. Thông báo bảo mật và hệ thống luôn hiện.',
        body: UI.rows(SettingsPage.NEWS.map(([type, icon, label, note]) => UI.toggle({ label, note, icon, on: !off.includes(type), attrs: `data-news="${type}"` })))
      })}
      ${UI.section({
        title: 'Ứng dụng',
        body: UI.rows([
          UI.row({ icon: 'globe', title: 'Ngôn ngữ', note: 'Tiếng Việt', tap: true, end: UI.icon('chevron-right', 'nv-muted'), attrs: 'id="btn-language" aria-haspopup="dialog"' }),
          UI.row({ icon: 'gauge', title: 'Hạn mức chuyển tiền', note: SettingsPage.limitNote(), tap: true, end: UI.icon('chevron-right', 'nv-muted'), attrs: 'id="btn-limit" aria-haspopup="dialog"' })
        ])
      })}`, { narrow: true });
    SettingsPage.bindEvents();
    SettingsPage.openPart(router.param('muc'));
  },

  /** #/settings?muc=thong-bao | ngon-ngu | han-muc: links from other pages go straight to what they name. */
  openPart: (part) => {
    if (part === 'ngon-ngu') document.getElementById('btn-language').click();
    if (part === 'han-muc') document.getElementById('btn-limit').click();
    if (part !== 'thong-bao') return;
    const section = document.getElementById('settings-news');
    setTimeout(() => { // after the router has moved the focus to the new page
      if (!section.isConnected) return;
      const heading = section.querySelector('h2');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      section.scrollIntoView?.({ block: 'start' });
    });
  },

  /** '+84 909 123 456' → '0909123456'; '' when it is not a Vietnamese number. The saved number may be masked ('0901***567') and stays as it is. */
  phone: (text) => {
    if (text && text === window.auth.getUser()?.phone) return text;
    const digits = String(text).replace(/[\s.()-]/g, '').replace(/^(\+84|84(?=\d{9}$))/, '0');
    return /^0[2-9]\d{8}$/.test(digits) ? digits : '';
  },

  /** [field id, message] for everything that is wrong with the contact form. */
  problems: ({ fullName, phone, email }) => [
    ['settings-fullname', /\p{L}.*\p{L}/u.test(fullName) && !/[\d<>]/.test(fullName) ? '' : 'Nhập họ và tên, chỉ gồm chữ.'],
    ['settings-phone', !phone || SettingsPage.phone(phone) ? '' : 'Số điện thoại chưa đúng, ví dụ: 0909 123 456'],
    ['settings-email', /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(email) ? '' : 'Email chưa đúng, ví dụ: ten@email.com']
  ],

  bindEvents: () => {
    document.querySelectorAll('[data-news]').forEach((button) => button.addEventListener('click', () => {
      const on = button.getAttribute('aria-checked') !== 'true';
      const others = Prefs.get('newsOff', []).filter((type) => type !== button.dataset.news);
      Prefs.set('newsOff', on ? others : [...others, button.dataset.news]);
      UI.setToggle(button, on);
      HomeShell.updateDot();
    }));

    const form = document.getElementById('settings-contact-form');
    form.addEventListener('input', (event) => UI.fieldError(event.target.id));

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const contact = {
        fullName: document.getElementById('settings-fullname').value.trim().replace(/\s+/g, ' '),
        phone: document.getElementById('settings-phone').value.trim(),
        email: document.getElementById('settings-email').value.trim()
      };
      const found = SettingsPage.problems(contact);
      found.forEach(([id, message]) => UI.fieldError(id, message));
      const first = found.find(([, message]) => message);
      if (first) {
        document.getElementById(first[0]).focus();
        return;
      }
      contact.phone = SettingsPage.phone(contact.phone);

      const ready = UI.busy(document.getElementById('settings-save-btn'), 'Đang lưu…');
      await mockDelay(700);

      if (!window.auth.updateStoredUser({ ...(window.auth.getUser() || {}), ...contact, name: contact.fullName })) return; // signed out meanwhile
      ready();
      if (form.isConnected) Header.render(document.getElementById('header-container'), state.currentPage); // the new name in the menu

      UI.dialog({
        title: 'Đã lưu thay đổi',
        body: UI.notice('Thông tin mới được giữ trên thiết bị này cho đến khi bạn đăng xuất.', { icon: 'circle-check' }),
        actions: `${UI.button('Đóng', { attrs: 'data-do="close"' })}${UI.button('Xem hồ sơ', { kind: 'main', go: 'profile' })}`
      });
    });

    document.getElementById('btn-language').addEventListener('click', () => UI.dialog({
      title: 'Ngôn ngữ',
      body: `<p class="nv-muted">NeoViet 360 hiện chỉ có tiếng Việt.</p>
        ${UI.rows([UI.row({ title: 'Tiếng Việt', end: UI.status('Đang dùng', 'ok') })])}`
    }));

    document.getElementById('btn-limit').addEventListener('click', SettingsPage.openLimit);
  },

  openLimit: () => {
    const verified = Prefs.get('faceVerified', false);
    const box = UI.dialog({
      title: 'Hạn mức chuyển tiền',
      body: `<div class="mb-2">${UI.simulated()}</div>
        <p class="nv-muted">${verified ? 'Bạn đã xác thực khuôn mặt (mô phỏng) nên chọn được cả hai mức.' : 'Muốn tăng hạn mức, bạn cần xác thực khuôn mặt.'}</p>
        ${UI.rows(SettingsPage.LIMITS.map((amount, i) => {
          const used = amount === SettingsPage.limit();
          const locked = i > 0 && !verified;
          return UI.row({
            title: UI.money(amount), note: locked ? 'Mỗi ngày, cần xác thực khuôn mặt' : 'Mỗi ngày', ...(locked ? { go: 'ekyc' } : { tap: true }),
            end: used ? UI.status('Đang áp dụng', 'ok') : locked ? '' : UI.status('Chọn mức này'), attrs: `data-limit="${amount}"`
          });
        }))}`
    });
    box.querySelectorAll('button[data-limit]').forEach((button) => button.addEventListener('click', () => {
      const amount = Number(button.dataset.limit);
      const changed = amount !== SettingsPage.limit();
      Prefs.set('transferLimit', amount);
      document.querySelector('#btn-limit small').textContent = SettingsPage.limitNote();
      Modal.close();
      if (changed) Toast.success(`Hạn mức chuyển tiền là ${UI.money(amount)} mỗi ngày (mô phỏng)`);
    }));
  }
};

window.SettingsPage = SettingsPage;
