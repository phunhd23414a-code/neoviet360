// neoviet360/ecosystem/marketplace.js
// The way in to products and the smaller services. The products in data/products.json are samples, not offers.
const MarketplacePage = {
  ICONS: { card: 'credit-card', invest: 'trending-up', insurance: 'shield-check', loan: 'hand-coins' },

  _products: [],

  render: async (container) => {
    const show = (products) => {
      container.innerHTML = UI.page(`
        ${UI.pageHead({ title: 'Hệ sinh thái' })}
        <div class="nv-split max-[999px]:gap-0 [&>:first-child]:mt-0">
          ${UI.section({ title: 'Sản phẩm', actions: UI.simulated(), body: `<p class="nv-small nv-muted mb-2">Sản phẩm mẫu. Lãi suất, mức hoàn tiền và ưu đãi chỉ để minh họa, không phải lời chào bán.</p>${products}` })}
          ${UI.section({
            title: 'Dịch vụ khác',
            body: UI.rows([
              UI.row({ icon: 'arrow-left-right', title: 'Đổi ngoại tệ', note: 'Đổi từ tiền đồng theo tỷ giá mẫu', go: 'fx-exchange' }),
              UI.row({ icon: 'coins', title: 'Giá tiền mã hóa', note: 'Xem bảng giá mẫu', go: 'crypto' }),
              UI.row({ icon: 'trending-up', title: 'Đầu tư', note: 'Danh mục cổ phiếu mẫu', go: 'invest' }),
              UI.row({ icon: 'gift', title: 'Điểm thưởng', note: 'Xem điểm và đổi quà', go: 'rewards' })
            ])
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
      : UI.empty('Chưa có sản phẩm nào', { icon: 'store' }));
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
