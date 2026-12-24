// neoviet360/pages/EkycPage.js
// A walk through face verification. Simulated: no camera is opened. Only "done" is remembered, to unlock the higher limit in Cài đặt.
const EkycPage = {
  STEPS: ['Quét khuôn mặt', 'Đọc thông tin căn cước', 'Hoàn tất'],

  render: (container) => {
    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Xác thực khuôn mặt', back: 'settings', tag: `<span data-simulation-badge>${UI.simulated('Mô phỏng')}</span>` })}
      <div class="nv-card nv-form">
        ${UI.notice('Đây là mô phỏng: máy ảnh không bật, không có hình ảnh hay giấy tờ nào được lưu.')}
        <div class="nv-mint grid justify-items-center gap-4 text-center !py-9" id="ekyc-scanner">
          <span class="nv-in-money text-[88px]">${UI.icon('scan-face', '[stroke-width:1.25]')}</span>
          <div id="ekyc-status" role="status" aria-live="polite"></div>
        </div>
        ${UI.button('Bắt đầu quét', { kind: 'main', id: 'btn-scan', block: true, attrs: 'aria-label="Bắt đầu quét khuôn mặt"' })}
        <ol id="ekyc-steps" class="nv-rows"></ol>
      </div>`, { narrow: true });
    EkycPage.show(0, 'Sẵn sàng quét khuôn mặt', 'Bấm nút bên dưới để chạy thử ba bước');
    EkycPage.bindEvents();
  },

  /** done = how many steps are finished. */
  show: (done, title, text) => {
    document.getElementById('ekyc-status').innerHTML = `<h2 class="nv-h2">${UI.esc(title)}</h2><p class="nv-muted">${UI.esc(text)}</p>`;
    document.getElementById('ekyc-steps').innerHTML = EkycPage.STEPS.map((step, i) => `<li>${UI.row({
      lead: `<span class="nv-ring font-bold">${i < done ? UI.icon('check') : i + 1}</span>`,
      title: step,
      end: i < done ? UI.status('Xong', 'ok') : ''
    })}</li>`).join('');
  },

  bindEvents: () => {
    document.getElementById('btn-scan').addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      const here = () => btn.isConnected; // false once the person has left the page
      UI.busy(btn, 'Đang xử lý…');
      EkycPage.show(0, 'Đang quét khuôn mặt', 'Bước 1 trên 3');

      // Giả lập quá trình quét
      await mockDelay(1500);
      if (!here()) return;
      EkycPage.show(1, 'Đang đọc thông tin căn cước', 'Bước 2 trên 3');

      await mockDelay(1500);
      if (!here()) return;
      Prefs.set('faceVerified', true);
      EkycPage.show(3, 'Hoàn tất', 'Đang mở phần chọn hạn mức');

      await mockDelay(1000);
      if (!here()) return;
      Toast.success('Đã xác thực khuôn mặt (mô phỏng). Giờ bạn chọn được hạn mức cao hơn.');
      router.navigate('settings', { query: 'muc=han-muc' });
    });
  }
};

window.EkycPage = EkycPage;
