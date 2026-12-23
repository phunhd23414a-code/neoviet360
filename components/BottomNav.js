// neoviet360/components/BottomNav.js
// The phone bar lives in HomeShell.js; the router calls it through this name.
const BottomNav = {
  render: (container, currentRoute) => {
    if (container) HomeShell.renderBottomNav(container, currentRoute);
  }
};

window.BottomNav = BottomNav;
