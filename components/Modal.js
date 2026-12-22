// neoviet360/components/Modal.js
// The one dialog layer. Pages normally call UI.dialog({ title, body, actions }); Modal.open(html) takes any HTML.
const Modal = {
  _opener: null,

  init: () => {
    if (document.getElementById('neo-modal-container')) return;
    const div = document.createElement('div');
    div.id = 'neo-modal-container';
    div.className = 'nv-modal hidden';
    div.innerHTML = `
      <div id="neo-modal-backdrop" onclick="Modal.close()"></div>
      <div id="neo-modal-content" role="dialog" aria-modal="true" tabindex="-1"></div>`;
    document.body.appendChild(div);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && Modal.isOpen()) Modal.close();
    });
  },

  isOpen: () => {
    const container = document.getElementById('neo-modal-container');
    return Boolean(container) && !container.classList.contains('hidden');
  },

  /** size: md | lg | 2xl | 4xl | 5xl | 6xl | full. Returns the content element. */
  open: (htmlContent, size = 'md', { className = '' } = {}) => {
    Modal.init();
    const container = document.getElementById('neo-modal-container');
    const content = document.getElementById('neo-modal-content');
    if (!Modal.isOpen()) Modal._opener = document.activeElement;

    container.className = `nv-modal ${className}`;
    content.dataset.size = size;
    content.innerHTML = htmlContent;
    content.scrollTop = 0;
    // The dialog is named by its first heading.
    const heading = content.querySelector('h1, h2, h3, h4');
    if (heading) {
      heading.id = heading.id || 'neo-modal-title';
      content.setAttribute('aria-labelledby', heading.id);
    } else {
      content.removeAttribute('aria-labelledby');
    }
    if (window.lucide) lucide.createIcons();

    Modal._setBackground(true);
    (content.querySelector('[autofocus]') || content).focus({ preventScroll: true });
    return content;
  },

  close: () => {
    if (!Modal.isOpen()) return;
    document.getElementById('neo-modal-container').classList.add('hidden');
    document.getElementById('neo-modal-content').replaceChildren(); // no balance or code left in hidden markup
    Modal._setBackground(false);
    if (Modal._opener?.isConnected) Modal._opener.focus({ preventScroll: true });
    Modal._opener = null;
  },

  /** The page behind an open dialog cannot be reached by keyboard or screen reader. */
  _setBackground: (blocked) => {
    ['app', 'auth-layout'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.inert = blocked;
    });
  },

  showSuccess: (message, title = 'Thành công') => {
    UI.dialog({
      title,
      body: UI.notice(message, { icon: 'circle-check' }),
      actions: UI.button('Đã hiểu', { kind: 'main', attrs: 'data-do="close" aria-label="Đóng thông báo thành công"' })
    });
  }
};

// Gắn vào window để gọi được từ bất cứ đâu
window.Modal = Modal;
