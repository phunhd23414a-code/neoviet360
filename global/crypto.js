// neoviet360/global/crypto.js
// A plain price list: market prices from utils/market.js, or the sample file. Nothing can be bought here.
const CryptoPage = {
  render: async (container) => {
    const show = (body) => {
      container.innerHTML = UI.page(`${UI.pageHead({ title: 'Giá tiền mã hóa', back: 'marketplace' })}${body}`, { narrow: true });
    };

    show(UI.section({ body: UI.loading(4, 'Đang tải bảng giá…') }));
    const market = await Market.crypto();
    if (state.currentPage !== 'crypto') return; // left the page while it was loading

    if (!market) {
      show(UI.section({ body: UI.problem('Chưa tải được bảng giá.', { retryId: 'btn-crypto-retry' }) }));
      document.getElementById('btn-crypto-retry').addEventListener('click', () => CryptoPage.render(container));
    } else if (!market.coins.length) {
      show(UI.empty('Chưa có giá nào', { text: 'Bảng giá đang trống.', icon: 'coins' }));
    } else {
      show(`${market.sample ? UI.notice(Market.origin(market), { tone: 'warn' }) : ''}
        ${UI.section({ title: market.sample ? 'Bảng giá mẫu' : 'Bảng giá', note: `Đô la Mỹ cho 1 đơn vị. ${market.sample ? '' : Market.origin(market)}`.trim(), body: UI.rows(market.coins.map(CryptoPage.row)) })}
        <p class="nv-small nv-muted" style="margin-top:14px">Chỉ để xem. NeoViet 360 không bán tiền mã hóa.</p>`);
    }
  },

  row: (coin) => {
    const { change } = coin;
    const moved = change === 0 ? 'Không đổi' : `${change > 0 ? 'Tăng' : 'Giảm'} ${UI.percent(Math.abs(change), 2)}`;
    return UI.row({
      lead: `<span class="nv-ring text-[14px] font-bold">${UI.esc(coin.symbol)}</span>`,
      title: coin.name,
      note: `${moved} trong 24 giờ`,
      value: UI.money(coin.price, 'USD'),
      valueClass: 'nv-num'
    });
  }
};

window.CryptoPage = CryptoPage;
