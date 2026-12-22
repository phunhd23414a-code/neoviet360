// neoviet360/components/BackButton.js
// Nút Back dùng chung cho mọi trang — quay lại trang trước đó trong lịch sử. Trang mới dùng UI.pageHead({ back }).
const BackButton = {
  /**
   * @param {string} fallback - Trang sẽ về nếu không có lịch sử (mặc định dashboard)
   * @param {object} opts - label: chữ bên cạnh (mặc định rỗng); class: class bổ sung
   */
  render(fallback = 'dashboard', opts = {}) {
    return `<button type="button" onclick="if(!router.back()) router.navigate('${fallback}')" class="nv-back ${opts.class || ''}" aria-label="Quay lại">${UI.icon('arrow-left')}${opts.label ? `<span>${UI.esc(opts.label)}</span>` : ''}</button>`;
  },

  /** Nút back + tiêu đề */
  renderWithTitle(title, fallback = 'dashboard') {
    return `<div class="nv"><div class="nv-page-title">${this.render(fallback)}<h1>${UI.esc(title)}</h1></div></div>`;
  }
};

window.BackButton = BackButton;
