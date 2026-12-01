// neoviet360/utils/toast.js
(function () {
  const DEFAULT_DURATION = 3800;

  const STYLES = {
    success: {
      border: 'border-emerald-400/40',
      bg: 'bg-[#061c14]/95',
      iconColor: 'text-emerald-400',
      titleColor: 'text-emerald-300',
      bar: 'bg-emerald-400',
      icon: 'check-circle-2'
    },
    error: {
      border: 'border-rose-500/45',
      bg: 'bg-[#1f0b12]/95',
      iconColor: 'text-rose-400',
      titleColor: 'text-rose-300',
      bar: 'bg-rose-400',
      icon: 'alert-circle'
    },
    warning: {
      border: 'border-amber-400/45',
      bg: 'bg-[#1f1708]/95',
      iconColor: 'text-amber-400',
      titleColor: 'text-amber-300',
      bar: 'bg-amber-400',
      icon: 'alert-triangle'
    },
    info: {
      border: 'border-cyan-400/40',
      bg: 'bg-[#071826]/95',
      iconColor: 'text-cyan-400',
      titleColor: 'text-cyan-300',
      bar: 'bg-cyan-400',
      icon: 'info'
    }
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function ensureContainer() {
    if (typeof document === 'undefined') return null;
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      document.body.appendChild(container);
    }
    container.className = 'fixed top-4 right-4 z-[9999] flex flex-col gap-2.5 max-w-sm w-[calc(100vw-2rem)] pointer-events-none';
    return container;
  }

  function show(type, message, options = {}) {
    const container = ensureContainer();
    if (!container) return null;

    const style = STYLES[type] || STYLES.info;
    const duration = typeof options.duration === 'number' ? options.duration : DEFAULT_DURATION;

    const toastEl = document.createElement('div');
    toastEl.setAttribute('role', 'status');
    toastEl.className = [
      'pointer-events-auto relative overflow-hidden rounded-2xl border px-4 py-3.5',
      'backdrop-blur-xl shadow-[0_12px_35px_rgba(0,0,0,0.55)]',
      'flex items-start gap-3 transition-all duration-300 translate-x-4 opacity-0 cursor-pointer',
      style.bg,
      style.border
    ].join(' ');

    toastEl.innerHTML = `
      <div class="mt-0.5 shrink-0 ${style.iconColor}">
        <i data-lucide="${style.icon}" class="w-5 h-5"></i>
      </div>
      <div class="flex-1 min-w-0">
        <p class="text-[13.5px] leading-snug text-white font-medium break-words">${escapeHtml(message)}</p>
      </div>
      <button type="button" aria-label="Đóng thông báo" class="shrink-0 text-white/40 hover:text-white transition-colors ml-1">
        <i data-lucide="x" class="w-4 h-4"></i>
      </button>
      <div class="absolute bottom-0 left-0 h-[2px] w-full ${style.bar} opacity-70"></div>
    `;

    container.appendChild(toastEl);

    if (typeof window !== 'undefined' && window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons({ nodes: [toastEl] });
    }

    const dismiss = () => {
      if (toastEl.dataset.dismissed) return;
      toastEl.dataset.dismissed = '1';
      toastEl.classList.add('translate-x-4', 'opacity-0');
      setTimeout(() => {
        toastEl.remove();
      }, 280);
    };

    toastEl.addEventListener('click', dismiss);

    requestAnimationFrame(() => {
      toastEl.classList.remove('translate-x-4', 'opacity-0');
    });

    if (duration > 0) {
      setTimeout(dismiss, duration);
    }

    return dismiss;
  }

  const Toast = {
    show,
    success: (msg, opts) => show('success', msg, opts),
    error: (msg, opts) => show('error', msg, opts),
    info: (msg, opts) => show('info', msg, opts),
    warning: (msg, opts) => show('warning', msg, opts)
  };

  if (typeof window !== 'undefined') {
    window.Toast = Toast;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Toast;
  }
})();
