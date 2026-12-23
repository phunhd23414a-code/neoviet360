// neoviet360/global/crypto.js
// A plain price list from data/crypto.json. Sample prices: nothing here is live and nothing can be bought.
const CryptoPage = {
  render: async (container) => {
    const show = (body) => {
      container.innerHTML = UI.page(`
        ${UI.pageHead({ title: 'Giá tiền mã hóa', back: 'marketplace', actions: UI.simulated() })}
        ${UI.notice('Giá mẫu để xem, không cập nhật theo thị trường và không dùng để mua bán.')}
        ${body}`, { narrow: true });
    };

    show(UI.section({ body: UI.loading(4, 'Đang tải bảng giá…') }));
    const coins = await api.fetchJSON('./data/crypto.json');
    if (state.currentPage !== 'crypto') return; // left the page while it was loading

    if (!Array.isArray(coins)) {
      show(UI.section({ body: UI.problem('Chưa tải được bảng giá.', { retryId: 'btn-crypto-retry' }) }));
      document.getElementById('btn-crypto-retry').addEventListener('click', () => CryptoPage.render(container));
    } else if (!coins.length) {
      show(UI.empty('Chưa có giá nào', { text: 'Bảng giá mẫu đang trống.', icon: 'coins' }));
    } else {
      show(UI.section({ title: 'Bảng giá', note: 'Giá tính bằng đô la Mỹ cho 1 đơn vị.', body: UI.rows(coins.map(CryptoPage.row)) }));
    }
  },

  row: (coin) => {
    const change = Number(coin.change_24h) || 0;
    const moved = change === 0 ? 'Không đổi' : `${change > 0 ? 'Tăng' : 'Giảm'} ${UI.percent(Math.abs(change), 2)}`;
    return UI.row({
      lead: `<span class="nv-ring text-[14px] font-bold">${UI.esc(coin.symbol)}</span>`,
      title: coin.name,
      note: `${moved} trong 24 giờ`,
      value: UI.money(coin.price_usd, 'USD'),
      valueClass: 'nv-num'
    });
  }
};

window.CryptoPage = CryptoPage;
