// neoviet360/pages/PaymentsPage.js
// Every way to pay, sending money first, next to what was paid lately.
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
      ['collect', 'store', 'Thu tiền VietQR', 'Tạo mã cho khách quét, biết ngay khi tiền vào'],
      ['split-bill', 'split', 'Chia tiền nhóm', 'Chia một hóa đơn với bạn bè']
    ]]
  ],

  render: (container) => {
    const rows = (items) => UI.rows(items.map(([go, icon, title, note]) =>
      UI.row({ go, icon, title, note, attrs: `aria-label="${UI.esc(`${title}: ${note}`)}"` })));
    const paid = UI.newest(5, (state.transactions || []).filter((tx) => tx.type === 'debit' && !tx.isOrder && !Monthly.isOwnTransfer(tx)));
    const recent = paid.length
      ? UI.rows(paid.map((tx) => UI.txRow(tx)))
      : state.loadError.transactions
        ? UI.problem('Chưa tải được giao dịch')
        : UI.empty('Chưa có khoản chi nào', { text: 'Các khoản bạn trả sẽ hiện ở đây.' });

    container.innerHTML = UI.page(`
      ${UI.pageHead({ title: 'Thanh toán' })}
      <div class="nv-split">
        <div>${PaymentsPage.GROUPS.map(([title, items]) => UI.section({ title, body: rows(items) })).join('')}</div>
        ${UI.section({ title: 'Vừa chi', actions: UI.moreLink('activity', 'Xem tất cả'), body: recent })}
      </div>
    `);
  }
};
