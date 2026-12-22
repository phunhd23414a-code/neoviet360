// Placeholders while data loads. New pages call UI.loading(count).
const SkeletonLoader = {
  card: (n = 1) => `<div class="nv">${UI.loading(n * 3)}</div>`,
  transactionRow: (n = 5) => `<div class="nv">${UI.loading(n)}</div>`,
  text: (lines = 3) => `<div class="nv" role="status" aria-label="Đang tải…">${'<p class="nv-wait"></p>'.repeat(lines)}</div>`
};

window.SkeletonLoader = SkeletonLoader;
