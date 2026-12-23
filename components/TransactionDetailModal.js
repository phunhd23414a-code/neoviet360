// neoviet360/components/TransactionDetailModal.js
const TransactionDetailModal = {
  open: (tx) => {
    if (!tx) return;
    const account = (state.accounts || []).find((a) => a.id === tx.accountId);
    UI.dialog({
      title: 'Chi tiết giao dịch',
      body: `
        <p class="nv-tx-amount nv-num ${tx.type === 'credit' ? 'nv-in-money' : ''}">${UI.esc(UI.signed(tx))}</p>
        <p class="nv-tx-name">${UI.esc(tx.merchant || 'Giao dịch')}</p>
        ${UI.facts([
          ['Trạng thái', { html: UI.txStatus(tx) }],
          ['Thời gian', UI.when(tx)],
          ['Danh mục', UI.category(tx)[0]],
          Monthly.isOwnTransfer(tx) && ['Đến tài khoản của bạn', state.accounts.find((a) => a.id === tx.toAccountId).name],
          account && [tx.type === 'credit' ? 'Tài khoản nhận' : 'Tài khoản nguồn', account.name],
          tx.note && tx.note !== tx.merchant && ['Ghi chú', tx.note],
          tx.id && ['Mã giao dịch', tx.id]
        ])}`,
      actions: tx.id ? UI.button('Sao chép mã giao dịch', { icon: 'copy', id: 'tx-copy' }) : ''
    });
    document.getElementById('tx-copy')?.addEventListener('click', () => TransactionDetailModal.copyId(tx.id));
  },

  close: () => Modal.close(),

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
