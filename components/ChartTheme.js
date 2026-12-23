// neoviet360/components/ChartTheme.js
// Chart.js in the look of the app. Colours come from styles/tokens.css, so a chart never holds a hex.
//   new Chart(ctx, { type: 'line', data: { labels, datasets: [ChartTheme.line('Chi tiêu', values)] }, options: ChartTheme.options() })
const ChartTheme = {
  /** ChartTheme.token('--nv-line') */
  token(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  },

  /** Series colour 1–6 in fixed order; more than six belong in "Khác" (ChartTheme.rest()). */
  color(n) {
    return this.token(`--nv-chart-${n}`);
  },

  colors(count) {
    return Array.from({ length: count }, (_, i) => (i < 6 ? this.color(i + 1) : this.rest()));
  },

  rest() {
    return this.token('--nv-chart-rest');
  },

  /** A see-through version of a token colour, for the area under a line. */
  soft(color, alpha = 0.12) {
    return color + Math.round(alpha * 255).toString(16).padStart(2, '0'); // tokens are #rrggbb
  },

  line(label, data, { n = 1, area = false, dashed = false } = {}) {
    const color = n === 'rest' ? this.rest() : this.color(n);
    return {
      type: 'line', label, data, borderColor: color, backgroundColor: area ? this.soft(color) : color, fill: area,
      borderWidth: 2, borderDash: dashed ? [5, 4] : [], tension: 0, pointRadius: data.length > 14 ? 0 : 3, pointHoverRadius: 5,
      pointBackgroundColor: color, pointHitRadius: 14
    };
  },

  bar(label, data, { n = 1 } = {}) {
    const color = Array.isArray(n) ? n.map((x) => this.color(x)) : n === 'rest' ? this.rest() : this.color(n);
    return { type: 'bar', label, data, backgroundColor: color, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 36, categoryPercentage: 0.7, barPercentage: 0.9 };
  },

  doughnut(data) {
    return { data, backgroundColor: this.colors(data.length), borderColor: this.token('--nv-page'), borderWidth: 2, hoverOffset: 4 };
  },

  /** 15 tr, 1,2 tỷ: short money for axes. */
  short(value) {
    const abs = Math.abs(value);
    const [unit, text] = abs >= 1e9 ? [1e9, ' tỷ'] : abs >= 1e6 ? [1e6, ' tr'] : abs >= 1e3 ? [1e3, ' ng'] : [1, ''];
    return `${(value / unit).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}${text}`;
  },

  /** money: axis in short form and tooltip in full đồng. legend: turn on for two series or more. extra is merged on top. */
  options({ money = true, legend = false, axes = true, horizontal = false, extra = {} } = {}) {
    const value = {
      beginAtZero: true, border: { display: false }, grid: { color: this.token('--nv-line') },
      ticks: { maxTicksLimit: 5, callback: (v) => (money ? this.short(v) : Number(v).toLocaleString('vi-VN')) }
    };
    const names = { border: { color: this.token('--nv-line') }, grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 14 } };
    return {
      responsive: true, maintainAspectRatio: false, indexAxis: horizontal ? 'y' : 'x',
      interaction: { mode: axes ? 'index' : 'nearest', intersect: !axes, axis: horizontal ? 'y' : 'x' },
      scales: axes ? (horizontal ? { x: value, y: names } : { x: names, y: value }) : undefined,
      ...extra,
      plugins: {
        legend: { display: legend, position: 'bottom', align: 'start' },
        tooltip: {
          callbacks: {
            label: (item) => {
              const raw = typeof item.parsed === 'object' ? item.parsed[horizontal ? 'x' : 'y'] : item.parsed;
              const name = item.dataset.label || item.label;
              return ` ${name}: ${money ? UI.money(raw) : Number(raw).toLocaleString('vi-VN')}`;
            }
          }
        },
        ...extra.plugins
      }
    };
  },

  /** Defaults for every Chart.js chart, also those whose page is not redone yet. Runs once at start. */
  apply() {
    const d = window.Chart?.defaults;
    if (!d) return;
    d.font.family = this.token('--nv-font');
    d.font.size = 13;
    d.color = this.token('--nv-ink-2');
    d.borderColor = this.token('--nv-line');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) d.animation = false;
    else d.animation.duration = 250;
    Object.assign(d.plugins.legend.labels, { usePointStyle: true, pointStyle: 'rectRounded', boxWidth: 11, boxHeight: 11, padding: 16, color: this.token('--nv-ink') });
    Object.assign(d.plugins.tooltip, {
      backgroundColor: this.token('--nv-page'), titleColor: this.token('--nv-ink'), bodyColor: this.token('--nv-ink'), footerColor: this.token('--nv-ink-2'),
      borderColor: this.token('--nv-line'), borderWidth: 1, padding: 12, cornerRadius: 10, boxPadding: 4, usePointStyle: true, titleFont: { size: 14, weight: 600 }, bodyFont: { size: 14 }
    });
  }
};

window.ChartTheme = ChartTheme;
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => ChartTheme.apply());
else ChartTheme.apply();
