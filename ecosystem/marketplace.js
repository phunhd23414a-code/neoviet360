// neoviet360/ecosystem/marketplace.js
// The way in to products and the smaller services. The products in data/products.json are samples, not offers.
const MarketplacePage = {
  ICONS: { card: 'credit-card', invest: 'trending-up', insurance: 'shield-check', loan: 'hand-coins' },

  _products: [],

  render: async (container) => {
    const show = (products, card = -1) => {
      container.innerHTML = UI.page(`
        <section class="nv-hero nv-hero-card">
          <h1>Hệ sinh thái ${UI.simulated()}</h1>
          <p class="nv-hero-name">NeoViet Platinum</p>
          <p>Hoàn tiền 5% cho giao dịch online</p>
          ${card >= 0 ? `<button type="button" class="nv-btn" data-product="${card}" aria-haspopup="dialog"><span>Khám phá thẻ</span>${UI.icon('arrow-up-right')}</button>` : ''}
        </section>
        <div class="nv-split nv-split-even">
          ${UI.section({ title: 'Sản phẩm', note: 'Sản phẩm mẫu. Lãi suất, mức hoàn tiền và ưu đãi chỉ để minh họa, không phải lời chào bán.', body: products })}
          ${UI.section({
            title: 'Dịch vụ khác',
            body: UI.tiles([
              ['fx-exchange', 'arrow-left-right', 'Đổi ngoại tệ', 'Đổi từ tiền đồng, theo tỷ giá thị trường'],
              ['crypto', 'coins', 'Tiền mã hóa', 'Giá Bitcoin, Ethereum và các đồng lớn, mua bán mô phỏng'],
              ['invest', 'trending-up', 'Đầu tư', 'Cổ phiếu theo giá thị trường, mua bán mô phỏng'],
              ['rewards', 'star', 'Điểm thưởng', 'Xem điểm và đổi quà']
            ], 2)
          })}
        </div>`);
    };

    show(UI.loading(4, 'Đang tải sản phẩm…'));
    const products = await api.fetchJSON('./data/products.json');
    if (state.currentPage !== 'marketplace') return; // left the page while it was loading

    if (!Array.isArray(products)) {
      show(UI.problem('Chưa tải được danh sách sản phẩm.', { retryId: 'btn-market-retry' }));
      document.getElementById('btn-market-retry').addEventListener('click', () => MarketplacePage.render(container));
      return;
    }
    MarketplacePage._products = products;
    show(products.length
      ? UI.rows(products.map(MarketplacePage.row))
      : UI.empty('Chưa có sản phẩm nào', { icon: 'store' }), products.findIndex((product) => product.type === 'card'));
    container.querySelectorAll('[data-product]').forEach((row) => row.addEventListener('click', () => MarketplacePage.explore(products[Number(row.dataset.product)])));
  },

  row: (product, index) => `<button type="button" class="nv-row" data-product="${index}" aria-haspopup="dialog">
    <span class="nv-ring">${UI.icon(MarketplacePage.ICONS[product.type] || 'package')}</span>
    <span class="nv-row-text"><b>${UI.esc(product.name)}</b><small>${UI.esc(product.desc)}</small>
      ${product.highlight ? `<small class="font-semibold">${UI.esc(product.highlight)}</small>` : ''}</span>
    ${UI.icon('chevron-right')}
  </button>`,

  explore: (product) => {
    const benefits = product.benefits || [];
    UI.dialog({
      title: product.name,
      size: 'lg',
      body: `<div class="nv-form">
        <div>${UI.simulated('Sản phẩm mô phỏng')}</div>
        <p>${UI.esc(product.fullDesc || product.desc)}</p>
        ${benefits.length ? `<div><h3>Quyền lợi trong ví dụ này</h3>
          <ul class="grid gap-2">${benefits.map((b) => `<li class="flex items-start gap-3">${UI.icon('check', 'nv-in-money mt-0.5')}<span>${UI.esc(b)}</span></li>`).join('')}</ul></div>` : ''}
      </div>`,
      actions: `
        ${UI.button('Đóng', { attrs: 'data-do="close"' })}
        ${UI.button('Đăng ký thử', { kind: 'main', id: 'btn-market-register' })}`
    });
    document.getElementById('btn-market-register').addEventListener('click', () => MarketplacePage.register(product.name));
  },

  register: (productName) => {
    Modal.close();
    Toast.success(`Đã đăng ký thử ${productName}. Đây là mô phỏng, không có yêu cầu nào được gửi đi.`, { duration: 6000 });
  }
};

window.MarketplacePage = MarketplacePage;
