// neoviet360/components/TransactionDetailModal.js
// One transaction: as a dialog, and as the panel next to the list on the Lịch sử page.
const TransactionDetailModal = {
  open: (tx) => {
    if (!tx) return;
    const box = UI.dialog({ title: 'Chi tiết giao dịch', body: TransactionDetailModal.html(tx), actions: TransactionDetailModal.shareButton() });
    TransactionDetailModal.bind(box, tx);
  },

  close: () => Modal.close(),

  html: (tx) => {
    const account = (state.accounts || []).find((a) => a.id === tx.accountId);
    const [tone, icon] = { success: ['ok', 'circle-check'], pending: ['warn', 'clock'] }[tx.status] || ['bad', 'circle-x'];
    return `<div class="nv-tx-top">
        <span class="nv-ring">${UI.icon(UI.txIcon(tx))}</span>
        <p class="nv-tx-name">${UI.esc(tx.merchant || 'Giao dịch')}</p>
        <p class="nv-tx-amount nv-num ${tx.type === 'credit' ? 'nv-in-money' : ''}">${UI.esc(UI.signed(tx))}</p>
        <p class="nv-tx-state" data-tone="${tone}">${UI.icon(icon)}${UI.esc(UI.TX_STATUS[tx.status] || 'Thất bại')}</p>
      </div>
      ${UI.facts([
        ['Thời gian', UI.when(tx)],
        ['Danh mục', UI.category(tx)[0]],
        Monthly.isOwnTransfer(tx) && ['Đến tài khoản của bạn', state.accounts.find((a) => a.id === tx.toAccountId).name],
        account && [tx.type === 'credit' ? 'Tài khoản nhận' : 'Tài khoản nguồn', account.name],
        tx.note && tx.note !== tx.merchant && ['Ghi chú', tx.note],
        tx.id && ['Mã giao dịch', { html: `${UI.esc(tx.id)}<button type="button" class="nv-tool nv-tx-copy" id="tx-copy" aria-label="Sao chép mã giao dịch">${UI.icon('copy')}</button>` }]
      ])}`;
  },

  shareButton: () => UI.button('Chia sẻ biên lai', { kind: 'main', icon: 'share-2', id: 'tx-share', block: true }),

  bind: (box, tx) => {
    box.querySelector('#tx-copy')?.addEventListener('click', () => TransactionDetailModal.copyId(tx.id));
    box.querySelector('#tx-share').addEventListener('click', () => TransactionDetailModal.share(tx));
  },

  receipt: (tx) => [
    'Biên lai NeoViet 360 (mô phỏng, không phải tiền thật)',
    tx.merchant || 'Giao dịch',
    tx.note && tx.note !== tx.merchant && tx.note,
    `Số tiền: ${UI.signed(tx)}`,
    `Trạng thái: ${UI.TX_STATUS[tx.status] || 'Thất bại'}`,
    `Thời gian: ${UI.when(tx)}`,
    tx.id && `Mã giao dịch: ${tx.id}`
  ].filter(Boolean).join('\n'),

  /** The share sheet of the phone; a browser without one gets the receipt as text to paste. */
  share: async (tx) => {
    const text = TransactionDetailModal.receipt(tx);
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Biên lai NeoViet 360', text });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return; // closed by the person
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      Toast.success('Đã chép biên lai. Bạn dán vào tin nhắn để gửi.');
    } catch {
      Toast.error('Trình duyệt không cho chia sẻ hoặc sao chép.');
    }
  },

  copyId: async (id) => {
    try {
      await navigator.clipboard.writeText(id);
      Toast.success('Đã sao chép mã giao dịch');
    } catch {
      Toast.error('Trình duyệt không cho sao chép. Bạn chọn và chép mã bằng tay nhé.');
    }
  }
};

window.TransactionDetailModal = TransactionDetailModal;
