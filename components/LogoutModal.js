// neoviet360/components/LogoutModal.js
// Asks before signing out. id "logout-modal" is a contract with the tests.
const LogoutModal = {
  open: () => {
    UI.dialog({
      title: 'Đăng xuất khỏi NeoViet 360?',
      body: `<div id="logout-modal" class="nv-form">
        <p class="nv-muted">Bạn sẽ cần đăng nhập lại để xem số dư và giao dịch.</p>
        <div class="nv-btns">
          ${UI.button('Hủy', { attrs: 'onclick="LogoutModal.close()"' })}
          ${UI.button('Đăng xuất', { kind: 'danger-main', id: 'btn-confirm-logout', attrs: 'onclick="LogoutModal.confirm()"' })}
        </div>
      </div>`
    });
  },

  close: () => Modal.close(),

  confirm: () => {
    LogoutModal.close();
    auth.logout(); // Xóa phiên và về trang đăng nhập
  }
};

window.LogoutModal = LogoutModal;
