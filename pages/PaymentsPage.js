// neoviet360/pages/PaymentsPage.js
// Every way to pay: the people money goes to most, then paying and receiving, then what was paid lately.
const PaymentsPage = {
  GROUPS: [
    ['Trả tiền', [
      ['transfer', 'transfer', 'Chuyển tiền', 'Đến tài khoản khác trong NeoViet 360'],
      ['qr-pay', 'scan', 'Quét QR', 'Trả theo mã QR của cửa hàng'],
      ['bill-pay', 'receipt-text', 'Thanh toán hóa đơn', 'Điện, nước, internet'],
      ['topup', 'smartphone', 'Nạp tiền điện thoại', 'Chọn mệnh giá từ 50.000 ₫'],
      ['scheduled', 'calendar-clock', 'Thanh toán định kỳ', 'Đặt lịch, tạm dừng hoặc hủy khoản tự động trả'],
      ['ewallet', 'wallet', 'Ví NeoViet', 'Nạp tiền vào ví, rút tiền ra']
    ]],
    ['Nhận tiền', [
      ['collect', 'collect', 'Thu tiền VietQR', 'Tạo mã cho khách quét, biết ngay khi tiền vào'],
      ['split-bill', 'users', 'Chia tiền nhóm', 'Chia một hóa đơn với bạn bè']
    ]]
  ],

  render: (container) => {
    const [[payTitle, ways], [getTitle, receive]] = PaymentsPage.GROUPS;
    const rows = (items) => UI.rows(items.map(([go, icon, title, note]) =>
      UI.row({ go, icon, title, note, attrs: `aria-label="${UI.esc(`${title}: ${note}`)}"` })));
    const paid = UI.newest(5, (state.transactions || []).filter((tx) => tx.type === 'debit' && !tx.isOrder && !Monthly.isOwnTransfer(tx)));
    const recent = paid.length
      ? UI.rows(paid.map((tx) => UI.txRow(tx)))
      : state.loadError.transactions
        ? UI.problem('Chưa tải được giao dịch')
        : UI.empty('Chưa có khoản chi nào', { text: 'Các khoản bạn trả sẽ hiện ở đây.' });

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Thanh toán', simulated: true })}
      <section class="nv-hero pay-quick" aria-labelledby="pay-quick-title">
        <h2 id="pay-quick-title">Chuyển tiền nhanh</h2>
        <ul id="pay-people" class="pay-people">${PaymentsPage._people([])}</ul>
      </section>
      <div class="nv-split nv-split-even">
        ${UI.section({ title: payTitle, body: UI.tiles(ways) })}
        <section class="nv-section pay-get" aria-label="${getTitle}">
          <div class="nv-section-head"><h2>${getTitle}</h2></div>
          ${rows(receive)}
          ${UI.link('chatbot', `${UI.icon('spark')}Hỏi NeoViet AI`, 'nv-ask')}
        </section>
      </div>
      ${UI.section({ title: 'Vừa chi', actions: UI.moreLink('activity', 'Xem tất cả'), body: recent })}
    `);
    PaymentsPage._loadPeople();
  },

  /** The first saved and recent people; each opens Chuyển tiền with the account number filled in. */
  _people: (people) => people.slice(0, 4).map((p) => {
    const name = p.name || p.holderName;
    return `<li>${UI.link(`transfer?to=${encodeURIComponent(p.accountNumber)}`, `${UI.avatar(name, { nickname: Boolean(p.name) })}<span>${UI.esc(name)}</span>`, 'pay-person', `aria-label="Chuyển tiền cho ${UI.esc(name)}"`)}</li>`;
  }).join('') + `<li>${UI.link('transfer?them=1', `<span class="nv-avatar">${UI.icon('plus')}</span><span>Thêm</span>`, 'pay-person', 'aria-label="Thêm người nhận"')}</li>`,

  _loadPeople: async () => {
    const { saved, recent } = await TransferPage._loadPeople();
    const list = document.getElementById('pay-people'); // gone when the page was left meanwhile
    if (list) list.innerHTML = PaymentsPage._people([...saved, ...recent]);
  }
};
