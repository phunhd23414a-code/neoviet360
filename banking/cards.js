// neoviet360/banking/cards.js
// The cards of the account: look at the number, lock and unlock. A live session reads them from the server and the lock stays
// there; the demo has two sample cards and keeps the lock on this device. No card here can pay for anything.
const CardsPage = {
  // The same two cards as the server's sample data (demoData.js).
  SAMPLES: [
    { id: 'card-demo-001', last4: '1111', brand: 'VISA', type: 'DEBIT', limitAmount: 50000000, expiresAt: '2028-12-31T00:00:00.000Z', isFrozen: false },
    { id: 'card-demo-002', last4: '0004', brand: 'MASTERCARD', type: 'CREDIT', limitAmount: 100000000, expiresAt: '2027-06-30T00:00:00.000Z', isFrozen: false }
  ],
  // Public test numbers of the card networks. The server keeps only the last four digits.
  NUMBERS: { 1111: '4111 1111 1111 1111', '0004': '5500 0000 0000 0004' },
  BRANDS: { VISA: 'Visa', MASTERCARD: 'Mastercard', AMEX: 'American Express' },
  TYPES: { DEBIT: 'Ghi nợ', CREDIT: 'Tín dụng', VIRTUAL: 'Thẻ ảo' },

  _cards: [],
  _shown: '',
  _box: null,

  render: async (container) => {
    CardsPage._box = container;
    CardsPage._cards = [];
    container.innerHTML = UI.page(`${CardsPage._head()}${UI.loading(3, 'Đang tải thẻ…')}`);
    try {
      CardsPage._cards = await CardsPage._load();
    } catch (error) {
      if (!CardsPage._here()) return;
      container.innerHTML = UI.page(`${CardsPage._head()}${UI.problem(UI.errorText(error, 'Chưa tải được thẻ của bạn.'), { retryId: 'btn-cards-retry' })}`);
      document.getElementById('btn-cards-retry').addEventListener('click', () => CardsPage.render(container));
      return;
    }
    if (CardsPage._here()) CardsPage._draw();
  },

  _here: () => state.currentPage === 'cards' && CardsPage._box?.isConnected,

  _head: () => UI.pageHead({
    title: 'Thẻ của tôi',
    back: 'dashboard',
    actions: UI.status('Mô phỏng', 'note', { attrs: 'data-simulation-badge title="Thẻ mẫu, không thanh toán được"' })
  }),

  _load: async () => {
    if (state.isLiveSession()) {
      const rows = await api.cards.list();
      if (!Array.isArray(rows)) throw new Error('No card list');
      return rows;
    }
    const locks = Prefs.get('cardLocks', {});
    return CardsPage.SAMPLES.map((card) => ({ ...card, isFrozen: Boolean(locks[card.id]) }));
  },

  _name: (card) => `${CardsPage.BRANDS[card.brand] || 'Thẻ'} •••• ${card.last4}`,

  /** "12/28", from the UTC date the server stores. */
  _expiry: (card) => {
    const date = new Date(card.expiresAt);
    return Number.isNaN(date.getTime()) ? 'Không rõ' : `${String(date.getUTCMonth() + 1).padStart(2, '0')}/${String(date.getUTCFullYear()).slice(-2)}`;
  },

  /** Three made-up digits that stay the same for a card. */
  _cvv: (card) => String([...String(card.id)].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 900, 7) + 100),

  _state: (card) => (card.isFrozen ? UI.status('Đang khóa', 'warn', { icon: 'lock' }) : UI.status('Đang hoạt động', 'ok')),

  _draw: () => {
    const cards = CardsPage._cards;
    const card = cards.find((c) => c.id === CardsPage._shown) || cards[0];
    if (!card) {
      CardsPage._box.innerHTML = UI.page(`${CardsPage._head()}${UI.empty('Tài khoản này chưa có thẻ', {
        icon: 'credit-card', text: 'Thẻ của bạn sẽ hiện ở đây khi có.', action: UI.button('Xem tài khoản', { go: 'accounts' })
      })}`);
      return;
    }
    const user = auth.getUser();
    const number = CardsPage.NUMBERS[card.last4];
    const limit = Number(card.limitAmount) || 0;

    CardsPage._box.innerHTML = UI.page(`
      ${CardsPage._head()}
      ${cards.length > 1 ? `<div class="mb-4">${UI.tabs({ label: 'Chọn thẻ', attr: 'data-card', active: card.id, items: cards.map((c) => [c.id, CardsPage._name(c)]) })}</div>` : ''}
      <div class="nv-split">
        <section class="nv-section nv-stack" aria-label="Thẻ">
          <div class="nv-bankcard" id="bank-card" data-frozen="${Boolean(card.isFrozen)}">
            <div><span>NeoViet 360 · ${CardsPage.BRANDS[card.brand] || 'Thẻ'}</span>${UI.icon('contact')}</div>
            <div class="nv-bankcard-number" id="card-number">•••• •••• •••• ${UI.esc(card.last4)}</div>
            <div class="nv-bankcard-name" title="${UI.esc(user?.fullName || '')}">${UI.esc(user?.fullName || 'Chủ thẻ')}</div>
          </div>
          <div class="max-w-[420px]">${UI.facts([
            ['Loại thẻ', CardsPage.TYPES[card.type] || 'Thẻ'],
            ['Hết hạn', CardsPage._expiry(card)],
            ['Mã CVV', { html: '<span id="card-cvv">•••</span>' }],
            limit > 0 && ['Hạn mức thẻ', UI.money(limit)],
            ['Trạng thái', { html: `<span id="card-state" role="status">${CardsPage._state(card)}</span>` }],
            ['Phát hành bởi', 'Ngân hàng số NeoViet 360']
          ])}</div>
        </section>
        ${UI.section({
          title: 'Quản lý thẻ',
          body: UI.rows([
            number
              ? UI.toggle({ label: 'Hiện số thẻ và CVV', note: 'Số mẫu, không dùng để thanh toán được', icon: 'eye', attrs: 'id="btn-reveal"' })
              : UI.row({ icon: 'eye-off', title: 'Số thẻ đầy đủ', note: 'Máy chủ chỉ giữ 4 số cuối nên không hiện được' }),
            UI.toggle({
              label: 'Khóa thẻ khẩn cấp', icon: 'lock', on: Boolean(card.isFrozen), attrs: 'id="btn-freeze"',
              note: state.isLiveSession() ? 'Chặn mọi giao dịch của thẻ, giữ nguyên khi bạn đăng nhập lại' : 'Thẻ mẫu, trạng thái khóa lưu trên thiết bị này'
            }),
            UI.row({ icon: 'plus', title: 'Thẻ ảo dùng 1 lần', note: 'Dành cho thanh toán quốc tế', end: UI.status('Chưa hỗ trợ') })
          ])
        })}
      </div>
    `);
    CardsPage._bind(card, number);
  },

  _bind: (card, number) => {
    CardsPage._box.querySelectorAll('[data-card]').forEach((button) => button.addEventListener('click', () => {
      CardsPage._shown = button.dataset.card;
      CardsPage._draw();
      CardsPage._box.querySelector('[data-card][aria-pressed="true"]')?.focus({ preventScroll: true });
    }));

    let isRevealed = false;
    document.getElementById('btn-reveal')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!isRevealed) {
        btn.setAttribute('aria-busy', 'true');
        await mockDelay(800); // Giả lập chờ xác thực
        btn.removeAttribute('aria-busy');
        if (!btn.isConnected) return; // đã rời trang trong lúc chờ
      }
      isRevealed = !isRevealed;
      document.getElementById('card-number').textContent = isRevealed ? number : `•••• •••• •••• ${card.last4}`;
      document.getElementById('card-cvv').textContent = isRevealed ? CardsPage._cvv(card) : '•••';
      UI.setToggle(btn, isRevealed);
    });

    document.getElementById('btn-freeze').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const wanted = !card.isFrozen;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      try {
        if (state.isLiveSession()) {
          const saved = await api.cards.setFrozen(card.id, wanted);
          if (typeof saved?.isFrozen !== 'boolean') return; // signed out meanwhile
          card.isFrozen = saved.isFrozen;
        } else {
          card.isFrozen = wanted;
          Prefs.set('cardLocks', { ...Prefs.get('cardLocks', {}), [card.id]: wanted });
        }
        Toast.success(`${card.isFrozen ? 'Đã khóa' : 'Đã mở khóa'} thẻ ${CardsPage._name(card)}`);
      } catch (error) {
        Toast.error(`Chưa ${wanted ? 'khóa' : 'mở khóa'} được thẻ. ${UI.errorText(error, 'Bạn thử lại nhé.')}`);
      } finally {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
      }
      if (!btn.isConnected) return;
      btn.focus({ preventScroll: true });
      UI.setToggle(btn, card.isFrozen);
      document.getElementById('bank-card').dataset.frozen = String(card.isFrozen);
      document.getElementById('card-state').innerHTML = CardsPage._state(card);
    });
  }
};
