// neoviet360/utils/toast.js
// Short message at the top of the screen. Toast.success | error | warning | info (message, { duration }).
(function () {
  const DEFAULT_DURATION = 3800;
  const ICONS = { success: 'circle-check', error: 'circle-alert', warning: 'triangle-alert', info: 'info' };

  function ensureContainer() {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      document.body.appendChild(container);
    }
    return container;
  }

  function show(type, message, options = {}) {
    if (typeof document === 'undefined') return null;
    const tone = ICONS[type] ? type : 'info';
    const toastEl = document.createElement('div');
    toastEl.className = 'nv nv-toast';
    toastEl.dataset.tone = tone;
    toastEl.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    toastEl.innerHTML = `${window.UI.icon(ICONS[tone])}<p></p><button type="button" aria-label="Đóng thông báo">${window.UI.icon('x')}</button>`;
    toastEl.querySelector('p').textContent = String(message ?? '');
    ensureContainer().appendChild(toastEl);

    const dismiss = () => toastEl.remove();
    toastEl.addEventListener('click', dismiss);
    const duration = typeof options.duration === 'number' ? options.duration : DEFAULT_DURATION;
    if (duration > 0) setTimeout(dismiss, duration);
    return dismiss;
  }

  // A panel of the top bar opens at the same place: the message makes room for it.
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-panel]')) document.getElementById('toast-container')?.replaceChildren();
  });

  window.Toast = {
    show,
    success: (msg, opts) => show('success', msg, opts),
    error: (msg, opts) => show('error', msg, opts),
    info: (msg, opts) => show('info', msg, opts),
    warning: (msg, opts) => show('warning', msg, opts)
  };
})();
