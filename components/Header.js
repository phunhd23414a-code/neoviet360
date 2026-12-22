// neoviet360/components/Header.js
// The main menu, and the names the router and state.js call. The top bar itself is drawn by HomeShell.js.
const Header = {
  NAV: [
    ['dashboard', 'Trang chủ'],
    ['collect', 'Thu tiền'],
    ['activity', 'Lịch sử'],
    ['payments', 'Thanh toán'],
    ['marketplace', 'Hệ sinh thái'],
    ['insights', 'Phân tích']
  ],

  render: (container, currentRoute) => HomeShell.renderHeader(container, currentRoute),
  renderNotifications: () => HomeShell.updateDot()
};

window.Header = Header;
