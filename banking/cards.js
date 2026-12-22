// neoviet360/banking/cards.js
// One sample card: look at the number, lock it. Nothing here reaches a real card.
const CardsPage = {
  MASKED: '4231 •••• •••• 9081',
  SAMPLE: '4231 8829 1102 9081',

  render: (container) => {
    const user = auth.getUser();

    container.innerHTML = UI.page(`
      ${UI.pageHead({
        title: 'Thẻ của tôi',
        back: 'dashboard',
        actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge title="Thẻ mẫu, không thanh toán được"' })
      })}
      <div class="nv-split nv-even">
        <section class="nv-section nv-stack" aria-label="Thẻ">
          <div class="nv-bankcard" id="bank-card">
            <div><span>NeoViet 360</span>${UI.icon('contact')}</div>
            <div class="nv-bankcard-number" id="card-number">${CardsPage.MASKED}</div>
            <div class="nv-bankcard-name" title="${UI.esc(user?.fullName || '')}">${UI.esc(user?.fullName || 'Chủ thẻ')}</div>
          </div>
          <div class="max-w-[420px]">${UI.facts([
            ['Mã CVV', { html: '<span id="card-cvv">•••</span>' }],
            ['Trạng thái', { html: `<span id="card-state" role="status">${UI.status('Đang hoạt động', 'ok')}</span>` }],
            ['Phát hành bởi', 'Ngân hàng số NeoViet 360']
          ])}</div>
        </section>
        ${UI.section({
          title: 'Quản lý thẻ',
          body: UI.rows([
            UI.toggle({ label: 'Hiện số thẻ và CVV', note: 'Số mẫu, không dùng để thanh toán được', icon: 'eye', attrs: 'id="btn-reveal"' }),
            UI.toggle({ label: 'Khóa thẻ khẩn cấp', note: 'Chặn mọi giao dịch ngay lập tức', icon: 'lock', attrs: 'id="btn-freeze"' }),
            UI.row({ icon: 'plus', title: 'Thẻ ảo dùng 1 lần', note: 'Dành cho thanh toán quốc tế', end: UI.status('Chưa hỗ trợ') })
          ])
        })}
      </div>
    `);
    CardsPage.bindEvents();
  },

  bindEvents: () => {
    let isRevealed = false;
    let isFrozen = false;
    const sampleCvv = String(Math.floor(100 + Math.random() * 900));

    document.getElementById('btn-reveal').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!isRevealed) {
        btn.setAttribute('aria-busy', 'true');
        await mockDelay(800); // Giả lập chờ xác thực
        btn.removeAttribute('aria-busy');
        if (!btn.isConnected) return; // đã rời trang trong lúc chờ
      }
      isRevealed = !isRevealed;
      document.getElementById('card-number').textContent = isRevealed ? CardsPage.SAMPLE : CardsPage.MASKED;
      document.getElementById('card-cvv').textContent = isRevealed ? sampleCvv : '•••';
      UI.setToggle(btn, isRevealed);
    });

    document.getElementById('btn-freeze').addEventListener('click', (e) => {
      isFrozen = !isFrozen;
      UI.setToggle(e.currentTarget, isFrozen);
      document.getElementById('bank-card').dataset.frozen = String(isFrozen);
      document.getElementById('card-state').innerHTML = isFrozen
        ? UI.status('Đang khóa', 'warn', { icon: 'lock' })
        : UI.status('Đang hoạt động', 'ok');
    });
  }
};
