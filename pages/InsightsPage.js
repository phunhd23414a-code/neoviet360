// neoviet360/pages/InsightsPage.js
// Executive BI, Data Analytics & Engineering Hub
// Data: GET /api/analytics/dashboard  →  fallback ./data/analytics_snapshot.json
const InsightsPage = {
  _charts: [],
  _data: null,
  _source: null,
  _tab: 'overview',
  _anomalyFilter: { severity: 'ALL', query: '' },

  TABS: [
    { id: 'overview', icon: 'layout-dashboard', label: 'Tổng quan & Dòng tiền', tag: 'BA / DA' },
    { id: 'ml', icon: 'brain-circuit', label: 'Dự báo & Bất thường', tag: 'ML / DS' },
    { id: 'ai_copilot', icon: 'sparkles', label: 'AI Copilot · NL2SQL · RAG', tag: 'GenAI' },
    { id: 'segments', icon: 'users', label: 'Phân khúc & Retention', tag: 'BA' },
    { id: 'engineering', icon: 'database', label: 'Data Engineering & Quality', tag: 'DE' },
    { id: 'markets', icon: 'globe', label: 'Thị trường & AI Coach', tag: 'Classic' }
  ],

  SQL_SUITE: [
    { file: '00_data_quality_checks.sql', q: 'Dữ liệu có đủ tin cậy để ra quyết định? (null, trùng lặp, FK mồ côi, độ tươi)' },
    { file: '01_monthly_cashflow.sql', q: 'Thu – chi – dòng tiền ròng của toàn hệ thống biến động thế nào theo tháng?' },
    { file: '02_category_spending.sql', q: 'Danh mục nào chiếm tỷ trọng chi tiêu lớn nhất và đang tăng nhanh?' },
    { file: '03_budget_variance.sql', q: 'Danh mục / người dùng nào vượt ngân sách và vượt bao nhiêu %?' },
    { file: '04_saving_rate.sql', q: 'Tỷ lệ tiết kiệm của từng người dùng theo tháng, ai đang âm?' },
    { file: '05_recurring_transactions.sql', q: 'Khoản chi định kỳ (thuê nhà, subscription) chiếm bao nhiêu % chi tiêu?' },
    { file: '06_user_lifetime_value.sql', q: 'Giá trị vòng đời (LTV) & khối lượng giao dịch của từng khách hàng?' },
    { file: '07_user_retention.sql', q: 'Retention theo cohort đăng ký M0..M5 ra sao?' },
    { file: '08_anomaly_candidates.sql', q: 'Giao dịch nào có Z-score / giờ giấc bất thường cần rà soát?' },
    { file: '09_income_expense_ratio.sql', q: 'Tỷ lệ chi/thu theo người dùng – ai có rủi ro thanh khoản?' },
    { file: '10_customer_segments.sql', q: 'Feature set RFM + FX + budget cho phân khúc K-Means?' },
    { file: '99_refresh_analytics.sql', q: 'Refresh toàn bộ star schema & materialized views theo thứ tự phụ thuộc.' }
  ],

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  _esc: (v) => String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),

  _num: (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; },

  _arr: (v) => (Array.isArray(v) ? v : []),

  _obj: (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}),

  _pick: (o, keys, d) => {
    if (!o || typeof o !== 'object') return d;
    for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
    return d;
  },

  _vnd: (v) => {
    const n = InsightsPage._num(v);
    const a = Math.abs(n);
    if (a >= 1e9) return `${(n / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} tỷ ₫`;
    if (a >= 1e6) return `${(n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tr ₫`;
    if (typeof formatUtils !== 'undefined' && formatUtils.currency) {
      try { return formatUtils.currency(n, 'VND'); } catch (e) { /* fall through */ }
    }
    return `${Math.round(n).toLocaleString('vi-VN')} ₫`;
  },

  _pct: (v, digits = 1) => `${InsightsPage._num(v).toFixed(digits)}%`,

  // Ratios may come as 0..1 or 0..100
  _ratioPct: (v) => { const n = InsightsPage._num(v); return n <= 1 ? n * 100 : n; },

  _icons: () => { if (window.lucide) lucide.createIcons(); },

  _destroyCharts: () => {
    InsightsPage._charts.forEach((c) => { try { c.destroy(); } catch (e) { /* ignore */ } });
    InsightsPage._charts = [];
  },

  _chart: (id, config) => {
    const el = document.getElementById(id);
    if (!el || typeof Chart === 'undefined') return null;
    const existing = typeof Chart.getChart === 'function' ? Chart.getChart(el) : null;
    if (existing) existing.destroy();
    try {
      const c = new Chart(el.getContext('2d'), config);
      InsightsPage._charts.push(c);
      return c;
    } catch (e) {
      console.warn('[InsightsPage] chart failed:', id, e);
      return null;
    }
  },

  _axis: (extra = {}) => ({
    ticks: { color: '#94a3b8', font: { size: 11 } },
    grid: { color: 'rgba(255,255,255,0.05)' },
    border: { display: false },
    ...extra
  }),

  _legend: () => ({ labels: { color: '#cbd5e1', boxWidth: 10, boxHeight: 10, font: { size: 11 } } }),

  _empty: (msg = 'Chưa có dữ liệu') => `<div class="text-[12px] text-ai-muted italic py-6 text-center">${InsightsPage._esc(msg)}</div>`,

  _card: (inner, extra = '') => `<div class="layer-primary rounded-3xl p-6 border border-white/5 ${extra}">${inner}</div>`,

  _sectionTitle: (icon, title, sub = '', color = 'text-status-highlight') => `
    <div class="flex items-start justify-between mb-5 gap-3">
      <div>
        <h3 class="font-bold text-white text-[16px] flex items-center gap-2"><i data-lucide="${icon}" class="w-4 h-4 ${color}" aria-hidden="true"></i>${title}</h3>
        ${sub ? `<p class="text-[12px] text-ai-muted mt-1">${sub}</p>` : ''}
      </div>
    </div>`,

  // ---------------------------------------------------------------------------
  // Data loading + client-side normalization (raw snapshot or API payload)
  // ---------------------------------------------------------------------------
  _apiBase: () => {
    const b = (window.CONFIG && window.CONFIG.API_BASE) || (window.ENV && window.ENV.API_URL) || window.API_URL || '';
    return String(b).replace(/\/+$/, '');
  },

  _fetchJson: async (url, timeoutMs = 6000) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      const text = await res.text();
      if (!text) return null;
      try { return JSON.parse(text); } catch (e) { return null; }
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  loadData: async () => {
    const api = await InsightsPage._fetchJson(InsightsPage._apiBase() + '/api/analytics/dashboard');
    if (api && api.ok && api.data && typeof api.data === 'object') {
      InsightsPage._source = api.source || 'api';
      const data = { ...api.data };
      if (!data.card_fraud_sparkov || typeof data.card_fraud_sparkov !== 'object') {
        const reg = await InsightsPage._fetchJson('./models/model_registry.json');
        if (reg && reg.models && reg.models.card_fraud_sparkov) {
          data.card_fraud_sparkov = reg.models.card_fraud_sparkov;
        }
      }
      return InsightsPage._normalize(data);
    }
    const file = await InsightsPage._fetchJson('./data/analytics_snapshot.json');
    if (file && typeof file === 'object') {
      InsightsPage._source = 'static_snapshot';
      if (!file.card_fraud_sparkov || typeof file.card_fraud_sparkov !== 'object') {
        const reg = await InsightsPage._fetchJson('./models/model_registry.json');
        if (reg && reg.models && reg.models.card_fraud_sparkov) {
          file.card_fraud_sparkov = reg.models.card_fraud_sparkov;
        }
      }
      return InsightsPage._normalize(file);
    }
    InsightsPage._source = 'unavailable';
    return InsightsPage._normalize({});
  },

  _normalize: (raw) => {
    const P = InsightsPage;
    const s = P._obj(raw);
    const dq = P._obj(s.data_quality);
    const checks = P._arr(dq.checks).map((c) => {
      const passed = c.passed !== undefined ? !!c.passed : String(c.status || '').toUpperCase() === 'PASS';
      return { ...c, passed };
    });
    const passedChecks = P._num(dq.passed_checks, checks.filter((c) => c.passed).length);
    const totalChecks = P._num(dq.total_checks, checks.length);
    const an = P._obj(s.anomalies);
    const fc = P._obj(s.forecast);
    const seg = P._obj(s.user_segments);
    const coh = P._obj(s.cohort_retention);

    return {
      ...s,
      row_counts: P._obj(s.row_counts),
      summary: P._obj(s.summary),
      data_quality: {
        ...dq,
        checks,
        passed_checks: passedChecks,
        total_checks: totalChecks,
        score_pct: P._num(dq.score_pct, totalChecks ? (passedChecks / totalChecks) * 100 : 0)
      },
      monthly_spending: P._arr(s.monthly_spending).map((m) => ({
        ...m,
        month: P._pick(m, ['month', 'year_month', 'period'], ''),
        total_income: P._num(P._pick(m, ['total_income', 'income'])),
        total_expense: P._num(P._pick(m, ['total_expense', 'expense'])),
        net_cashflow: P._num(P._pick(m, ['net_cashflow', 'net'])),
        saving_rate_pct: P._num(P._pick(m, ['saving_rate_pct', 'saving_rate']))
      })),
      category_breakdown: P._arr(s.category_breakdown).map((c) => ({
        ...c,
        total_amount: P._num(P._pick(c, ['total_amount', 'amount'])),
        budget_amount: P._num(c.budget_amount),
        variance_pct: P._num(c.variance_pct),
        share_pct: P._num(c.share_pct)
      })),
      fx_breakdown: P._arr(s.fx_breakdown),
      cohort_retention: { ...coh, cohorts: P._arr(coh.cohorts), months: P._arr(coh.months), matrix: P._arr(coh.matrix), cohort_sizes: P._arr(coh.cohort_sizes) },
      anomalies: {
        ...an,
        summary: P._obj(an.summary),
        model_comparison: P._arr(an.model_comparison),
        top_alerts: P._arr(an.top_alerts).map((a) => ({
          ...a,
          severity: String(P._pick(a, ['severity', 'risk_level'], 'LOW')).toUpperCase(),
          risk_score: P._num(P._pick(a, ['risk_score', 'score'])),
          amount_vnd: P._num(P._pick(a, ['amount_vnd', 'amount'])),
          reason: P._pick(a, ['reason', 'reason_vi', 'reason_en'], '')
        }))
      },
      forecast: {
        ...fc,
        model_comparison: P._arr(fc.model_comparison).map((m) => ({
          ...m,
          mae: P._num(P._pick(m, ['mae', 'mae_vnd'])),
          rmse: P._num(P._pick(m, ['rmse', 'rmse_vnd'])),
          mape: P._num(P._pick(m, ['mape', 'mape_pct'])),
          r2: P._num(P._pick(m, ['r2', 'r_squared']))
        })),
        feature_importance: P._arr(fc.feature_importance).map((f) => ({
          ...f,
          importance: f.importance_pct !== undefined ? P._num(f.importance_pct) / 100 : P._num(f.importance)
        })),
        history_and_forecast: P._arr(fc.history_and_forecast).map((p) => ({
          ...p,
          actual: P._pick(p, ['actual', 'actual_expense'], null),
          predicted: P._pick(p, ['predicted', 'predicted_expense'], null),
          is_forecast: !!p.is_forecast
        }))
      },
      user_segments: {
        ...seg,
        segments: P._arr(seg.segments).map((g) => ({
          ...g,
          recommendation: P._pick(g, ['recommendation', 'recommendation_vi', 'recommendation_en'], '')
        }))
      },
      business_insights: P._arr(s.business_insights),
      card_fraud_sparkov: s.card_fraud_sparkov && typeof s.card_fraud_sparkov === 'object' ? s.card_fraud_sparkov : null
    };
  },

  // ---------------------------------------------------------------------------
  // Shell
  // ---------------------------------------------------------------------------
  render: async (container) => {
    InsightsPage._destroyCharts();
    container.innerHTML = `<div class="flex justify-center py-40"><svg class="animate-spin h-6 w-6 text-ai-muted" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg></div>`;

    let d;
    try {
      d = await InsightsPage.loadData();
    } catch (e) {
      console.warn('[InsightsPage] load failed:', e);
      d = InsightsPage._normalize({});
    }
    InsightsPage._data = d;

    const E = InsightsPage._esc;
    const rc = d.row_counts;
    const users = InsightsPage._num(rc.users);
    const txns = InsightsPage._num(rc.transactions || d.summary.total_transactions);
    const scale = `${users ? users.toLocaleString('vi-VN') + '+ users' : '— users'} • ${txns >= 1000 ? Math.floor(txns / 1000) + 'K+' : txns} txns • Star Schema + ML Pipeline`;
    const dqScore = InsightsPage._num(d.data_quality.score_pct);
    const sourceLabel = {
      postgres_analytics_plus_snapshot: 'Postgres analytics.* + Snapshot',
      star_schema_snapshot: 'API • Star Schema Snapshot',
      static_snapshot: 'Static Snapshot',
      unavailable: 'Offline'
    }[InsightsPage._source] || InsightsPage._source || 'Snapshot';
    const sourceDot = InsightsPage._source === 'unavailable' ? 'bg-status-alert' : 'bg-status-success';
    const dqColor = dqScore >= 95 ? 'text-status-success border-status-success/30 bg-status-success/10' : dqScore >= 80 ? 'text-yellow-400 border-yellow-400/30 bg-yellow-400/10' : 'text-status-alert border-status-alert/30 bg-status-alert/10';

    const tabsHtml = InsightsPage.TABS.map((t) => `
      <button type="button" role="tab" data-insights-tab="${t.id}" onclick="InsightsPage.switchTab('${t.id}')"
        class="insights-tab shrink-0 px-4 py-2 rounded-full text-[12px] font-semibold border transition-all flex items-center gap-2">
        <i data-lucide="${t.icon}" class="w-3.5 h-3.5" aria-hidden="true"></i>${t.label}
        <span class="text-[10px] font-mono opacity-70">${t.tag}</span>
      </button>`).join('');

    container.innerHTML = `
      <div class="max-w-6xl mx-auto w-full animate__animated animate__fadeIn space-y-6">
        <div class="flex flex-col md:flex-row md:justify-between md:items-start gap-4 border-b border-white/5 pb-6">
          <div>
            <h2 class="text-xl font-bold text-white tracking-wide">NeoViet 360 • Data Analytics &amp; BI Hub</h2>
            <p class="text-[13px] text-ai-muted mt-1">${E(scale)}</p>
            <div class="flex flex-wrap gap-2 mt-3">
              <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border border-white/10 bg-white/5 text-white">
                <span class="w-1.5 h-1.5 rounded-full ${sourceDot} animate-pulse"></span>Data Source: ${E(sourceLabel)}
              </span>
              <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border ${dqColor}">
                <i data-lucide="shield-check" class="w-3 h-3" aria-hidden="true"></i>DQ Score: ${dqScore.toFixed(1)}%
              </span>
              ${d.dataset_version ? `<span class="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-mono border border-white/10 bg-white/5 text-ai-muted">${E(d.dataset_version)}</span>` : ''}
              ${d.generated_at ? `<span class="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-mono border border-white/10 bg-white/5 text-ai-muted">Cập nhật: ${E(String(d.generated_at).slice(0, 16).replace('T', ' '))}</span>` : ''}
            </div>
          </div>
          <div class="flex gap-3 shrink-0">
            <button onclick="InsightsPage.exportData()" class="bg-white/5 hover:bg-white/10 text-white border border-white/10 px-4 py-2 rounded-xl text-[13px] font-semibold transition-all flex items-center gap-2">
              <i data-lucide="download" class="w-4 h-4" aria-hidden="true"></i> Xuất báo cáo JSON/CSV
            </button>
            <button onclick="router.navigate('spending')" class="bg-status-highlight/10 hover:bg-status-highlight/20 text-status-highlight border border-status-highlight/30 px-4 py-2 rounded-xl text-[13px] font-semibold transition-all flex items-center gap-2" aria-label="Xem phân tích chi tiêu chi tiết">
              <i data-lucide="pie-chart" class="w-4 h-4" aria-hidden="true"></i> Phân tích chi tiêu
            </button>
          </div>
        </div>

        <div class="flex flex-wrap gap-2 pb-1" role="tablist" aria-label="BI Hub tabs">${tabsHtml}</div>

        <div id="insights-tab-content" class="space-y-6"></div>
      </div>`;

    InsightsPage.switchTab(InsightsPage._tab || 'overview');
  },

  switchTab: (tab) => {
    const valid = InsightsPage.TABS.some((t) => t.id === tab) ? tab : 'overview';
    InsightsPage._tab = valid;
    InsightsPage._destroyCharts();

    document.querySelectorAll('[data-insights-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-insights-tab') === valid;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.classList.toggle('bg-status-highlight/15', active);
      btn.classList.toggle('text-status-highlight', active);
      btn.classList.toggle('border-status-highlight/40', active);
      btn.classList.toggle('bg-white/5', !active);
      btn.classList.toggle('text-ai-muted', !active);
      btn.classList.toggle('border-white/10', !active);
    });

    const el = document.getElementById('insights-tab-content');
    if (!el) return;
    el.classList.remove('animate__animated', 'animate__fadeIn');
    void el.offsetWidth;
    el.classList.add('animate__animated', 'animate__fadeIn');

    try {
      const d = InsightsPage._data || InsightsPage._normalize({});
      if (valid === 'overview') InsightsPage.renderOverview(el, d);
      else if (valid === 'ml') InsightsPage.renderML(el, d);
      else if (valid === 'ai_copilot' && typeof AiCopilotPanel !== 'undefined') AiCopilotPanel.render(el, d);
      else if (valid === 'segments') InsightsPage.renderSegments(el, d);
      else if (valid === 'engineering') InsightsPage.renderEngineering(el, d);
      else InsightsPage.renderMarkets(el);
    } catch (e) {
      console.error('[InsightsPage] tab render failed:', e);
      el.innerHTML = InsightsPage._card(InsightsPage._empty('Không thể hiển thị mục này.'));
    }
    InsightsPage._icons();
  },

  // ---------------------------------------------------------------------------
  // Tab 1: Overview & Cashflow
  // ---------------------------------------------------------------------------
  renderOverview: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const s = d.summary;
    const months = d.monthly_spending;

    const kpi = (icon, color, label, value, sub) => `
      <div class="layer-primary rounded-3xl p-5 border border-white/5 relative overflow-hidden">
        <div class="flex items-center justify-between mb-3">
          <span class="text-ai-muted text-[11px] font-mono uppercase tracking-widest">${label}</span>
          <div class="w-8 h-8 rounded-xl bg-${color}/15 flex items-center justify-center"><i data-lucide="${icon}" class="w-4 h-4 text-${color}" aria-hidden="true"></i></div>
        </div>
        <div class="text-white text-2xl font-extrabold">${value}</div>
        <div class="text-[12px] text-ai-muted mt-1">${sub}</div>
      </div>`;

    const net = P._num(s.net_cashflow_vnd);
    const kpis = `
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        ${kpi('trending-up', 'status-success', 'Tổng thu nhập', P._vnd(s.total_income_vnd), `${months.length || P._num(d.row_counts.months)} tháng • ${P._num(s.active_users).toLocaleString('vi-VN')} users`)}
        ${kpi('trending-down', 'status-alert', 'Tổng chi tiêu', P._vnd(s.total_expense_vnd), `${P._num(s.total_transactions).toLocaleString('vi-VN')} giao dịch`)}
        ${kpi('wallet', 'status-highlight', 'Dòng tiền ròng', `<span class="${net >= 0 ? 'text-status-success' : 'text-status-alert'}">${P._vnd(net)}</span>`, `Saving rate TB: <b class="text-white">${P._pct(s.avg_saving_rate_pct)}</b>`)}
        ${kpi('globe', 'status-premium', 'Giao dịch đa tiền tệ FX', P._pct(s.fx_volume_pct, 2), `${P._num(d.fx_breakdown.length)} loại tiền • ${P._pct(s.budget_overrun_users_pct)} users vượt NS`)}
      </div>`;

    const cats = d.category_breakdown.slice().sort((a, b) => b.total_amount - a.total_amount);
    const statusBadge = (st) => {
      const k = String(st || '').toUpperCase();
      if (k === 'OVER_BUDGET') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-status-alert/15 text-status-alert border border-status-alert/30">VƯỢT NS</span>';
      if (k === 'NEAR_LIMIT') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-yellow-400/15 text-yellow-400 border border-yellow-400/30">SÁT NGƯỠNG</span>';
      return '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-status-success/15 text-status-success border border-status-success/30">TRONG NS</span>';
    };
    const catList = cats.slice(0, 8).map((c) => `
      <div class="flex items-center justify-between gap-2 text-[12px] py-1.5 border-b border-white/5 last:border-0">
        <span class="text-white truncate">${E(c.label_vi || c.label_en || c.category)}</span>
        <span class="flex items-center gap-2 shrink-0">
          <span class="font-mono ${c.variance_pct > 0 ? 'text-status-alert' : 'text-status-success'}">${c.variance_pct > 0 ? '+' : ''}${P._num(c.variance_pct).toFixed(1)}%</span>
          ${statusBadge(c.status)}
        </span>
      </div>`).join('');

    const fxColors = ['#38bdf8', '#10b981', '#8b5cf6', '#f59e0b', '#f43f5e', '#64748b'];
    const fxList = d.fx_breakdown.map((f, i) => `
      <div class="space-y-1">
        <div class="flex justify-between text-[12px]"><span class="font-mono font-bold text-white">${E(f.currency)}</span><span class="font-mono text-ai-muted">${P._pct(f.share_pct, 2)} • ${P._vnd(f.volume_vnd)}</span></div>
        <div class="h-1.5 bg-white/10 rounded-full overflow-hidden"><div class="h-full rounded-full" style="width:${Math.max(1, Math.min(100, P._num(f.share_pct)))}%;background:${fxColors[i % fxColors.length]}"></div></div>
      </div>`).join('');

    const insights = d.business_insights.map((ins) => `
      <div class="layer-tertiary rounded-2xl p-5 border border-white/5 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono uppercase tracking-widest text-status-highlight">${E(ins.category || 'Insight')}</span>
          <i data-lucide="lightbulb" class="w-4 h-4 text-status-premium" aria-hidden="true"></i>
        </div>
        <div class="text-white font-bold text-[14px] leading-snug">${E(ins.title)}</div>
        ${ins.metric_highlight ? `<div class="text-status-success font-mono text-[13px] font-bold">${E(ins.metric_highlight)}</div>` : ''}
        <p class="text-[12px] text-ai-muted leading-relaxed">${E(ins.finding)}</p>
        ${ins.recommendation ? `<div class="mt-auto p-3 rounded-xl bg-status-highlight/10 border border-status-highlight/20 text-[12px] text-white flex gap-2"><i data-lucide="target" class="w-4 h-4 text-status-highlight shrink-0 mt-0.5" aria-hidden="true"></i><span>${E(ins.recommendation)}</span></div>` : ''}
      </div>`).join('');

    el.innerHTML = `
      ${kpis}
      ${P._card(`
        ${P._sectionTitle('bar-chart-3', 'Dòng tiền hàng tháng & Tỷ lệ tiết kiệm', `${months.length} tháng • Thu nhập vs Chi tiêu (tỷ ₫) + Saving rate (%)`)}
        ${months.length ? '<div class="h-72"><canvas id="ins-cashflow-chart"></canvas></div>' : P._empty()}
      `)}
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        ${P._card(`
          ${P._sectionTitle('list-checks', 'Chi tiêu theo danh mục vs Ngân sách', 'Thực chi vs kế hoạch (tỷ ₫) — 14 danh mục chuẩn hoá', 'text-status-alert')}
          ${cats.length ? `<div class="h-80"><canvas id="ins-category-chart"></canvas></div>
          <div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-x-6">${catList}</div>` : P._empty()}
        `, 'lg:col-span-2')}
        ${P._card(`
          ${P._sectionTitle('coins', 'Phân bổ đa tiền tệ (FX)', 'Khối lượng quy đổi VND theo đồng tiền', 'text-status-premium')}
          ${d.fx_breakdown.length ? `<div class="h-44 mb-5"><canvas id="ins-fx-chart"></canvas></div><div class="space-y-3">${fxList}</div>` : P._empty()}
        `)}
      </div>
      <div>
        ${P._sectionTitle('sparkles', 'Executive Business Insights', 'Phát hiện → chỉ số → khuyến nghị hành động', 'text-status-premium')}
        ${insights ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-4">${insights}</div>` : P._card(P._empty())}
      </div>`;

    if (months.length) {
      P._chart('ins-cashflow-chart', {
        data: {
          labels: months.map((m) => m.month),
          datasets: [
            { type: 'bar', label: 'Thu nhập', data: months.map((m) => +(m.total_income / 1e9).toFixed(3)), backgroundColor: 'rgba(16,185,129,0.65)', borderRadius: 4, yAxisID: 'y', order: 2 },
            { type: 'bar', label: 'Chi tiêu', data: months.map((m) => +(m.total_expense / 1e9).toFixed(3)), backgroundColor: 'rgba(244,63,94,0.6)', borderRadius: 4, yAxisID: 'y', order: 2 },
            { type: 'line', label: 'Saving rate (%)', data: months.map((m) => m.saving_rate_pct), borderColor: '#38bdf8', backgroundColor: '#38bdf8', tension: 0.35, pointRadius: 2, borderWidth: 2, yAxisID: 'y1', order: 1 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: P._legend(),
            tooltip: { callbacks: { label: (c) => (c.dataset.yAxisID === 'y1' ? `${c.dataset.label}: ${c.parsed.y.toFixed(1)}%` : `${c.dataset.label}: ${c.parsed.y.toFixed(2)} tỷ ₫`) } }
          },
          scales: {
            x: P._axis({ grid: { display: false } }),
            y: P._axis({ title: { display: true, text: 'tỷ ₫', color: '#94a3b8' } }),
            y1: P._axis({ position: 'right', grid: { display: false }, ticks: { color: '#38bdf8', callback: (v) => v + '%' } })
          }
        }
      });
    }

    if (cats.length) {
      P._chart('ins-category-chart', {
        type: 'bar',
        data: {
          labels: cats.map((c) => c.label_vi || c.label_en || c.category),
          datasets: [
            { label: 'Thực chi', data: cats.map((c) => +(c.total_amount / 1e9).toFixed(3)), backgroundColor: cats.map((c) => (String(c.status).toUpperCase() === 'OVER_BUDGET' ? 'rgba(244,63,94,0.75)' : String(c.status).toUpperCase() === 'NEAR_LIMIT' ? 'rgba(250,204,21,0.7)' : 'rgba(16,185,129,0.7)')), borderRadius: 4 },
            { label: 'Ngân sách', data: cats.map((c) => +(c.budget_amount / 1e9).toFixed(3)), backgroundColor: 'rgba(148,163,184,0.25)', borderColor: 'rgba(148,163,184,0.6)', borderWidth: 1, borderRadius: 4 }
          ]
        },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: { legend: P._legend(), tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.x.toFixed(2)} tỷ ₫` } } },
          scales: { x: P._axis(), y: P._axis({ grid: { display: false } }) }
        }
      });
    }

    if (d.fx_breakdown.length) {
      P._chart('ins-fx-chart', {
        type: 'doughnut',
        data: {
          labels: d.fx_breakdown.map((f) => f.currency),
          datasets: [{ data: d.fx_breakdown.map((f) => P._num(f.share_pct)), backgroundColor: d.fx_breakdown.map((_, i) => fxColors[i % fxColors.length]), borderColor: 'rgba(15,23,42,0.9)', borderWidth: 2 }]
        },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '68%',
          plugins: { legend: { position: 'right', ...P._legend() }, tooltip: { callbacks: { label: (c) => `${c.label}: ${c.parsed.toFixed(2)}%` } } }
        }
      });
    }
  },

  // ---------------------------------------------------------------------------
  // Tab 2: Forecast & Anomaly (ML)
  // ---------------------------------------------------------------------------
  renderML: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const fc = d.forecast;
    const an = d.anomalies;
    const series = fc.history_and_forecast;
    const best = fc.best_model || (fc.model_comparison.slice().sort((a, b) => a.mae - b.mae)[0] || {}).model || '—';
    const bestRow = fc.model_comparison.find((m) => m.model === best) || {};
    const nextFc = series.filter((p) => p.is_forecast);

    const mcRows = fc.model_comparison.map((m) => {
      const isBest = m.model === best;
      const isBase = String(m.type || '').toLowerCase() === 'baseline';
      return `
        <tr class="border-b border-white/5 ${isBest ? 'bg-status-success/5' : ''}">
          <td class="py-2.5 pr-3 text-white font-semibold">${E(m.model)} ${isBest ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-status-success/20 text-status-success">BEST</span>' : ''}</td>
          <td class="py-2.5 pr-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-mono ${isBase ? 'bg-white/5 text-ai-muted' : 'bg-status-highlight/15 text-status-highlight'}">${isBase ? 'Baseline' : 'ML'}</span></td>
          <td class="py-2.5 pr-3 font-mono text-right">${P._vnd(m.mae)}</td>
          <td class="py-2.5 pr-3 font-mono text-right">${P._vnd(m.rmse)}</td>
          <td class="py-2.5 pr-3 font-mono text-right">${P._num(m.mape).toFixed(2)}%</td>
          <td class="py-2.5 font-mono text-right">${P._num(m.r2).toFixed(3)}</td>
        </tr>`;
    }).join('');

    const feats = fc.feature_importance.slice().sort((a, b) => b.importance - a.importance).slice(0, 10);
    const maxImp = feats.reduce((m, f) => Math.max(m, f.importance), 0) || 1;
    const featHtml = feats.map((f) => `
      <div class="space-y-1">
        <div class="flex justify-between text-[11px]"><span class="font-mono text-white">${E(f.feature)}</span><span class="font-mono text-ai-muted">${(f.importance * 100).toFixed(1)}%</span></div>
        <div class="h-1.5 bg-white/10 rounded-full overflow-hidden"><div class="h-full bg-status-highlight rounded-full" style="width:${(f.importance / maxImp) * 100}%"></div></div>
      </div>`).join('');

    const as = an.summary;
    const metric = (label, v, color) => `
      <div class="layer-tertiary rounded-2xl p-4 border border-white/5">
        <div class="text-[10px] font-mono uppercase tracking-widest text-ai-muted">${label}</div>
        <div class="text-2xl font-extrabold ${color} mt-1">${P._ratioPct(v).toFixed(1)}%</div>
      </div>`;

    const amcRows = an.model_comparison.map((m) => `
      <tr class="border-b border-white/5">
        <td class="py-2 pr-3 text-white font-semibold">${E(m.model)}</td>
        <td class="py-2 pr-3 font-mono text-right">${m.flagged_count !== undefined ? P._num(m.flagged_count).toLocaleString('vi-VN') : '—'}</td>
        <td class="py-2 pr-3 font-mono text-right">${P._ratioPct(m.precision).toFixed(1)}%</td>
        <td class="py-2 pr-3 font-mono text-right">${P._ratioPct(m.recall).toFixed(1)}%</td>
        <td class="py-2 font-mono text-right text-status-success">${P._ratioPct(m.f1).toFixed(1)}%</td>
      </tr>`).join('');

    const cf = d.card_fraud_sparkov && typeof d.card_fraud_sparkov === 'object' ? d.card_fraud_sparkov : null;
    const cfMetrics = cf ? P._obj(cf.test_metrics) : {};
    const cfSplits = cf ? P._obj(cf.splits) : {};
    const cfTrain = P._obj(cfSplits.train);
    const cfVal = P._obj(cfSplits.val);
    const cfTest = P._obj(cfSplits.test);
    const cfCv = cf ? P._obj(cf.account_disjoint_cv) : {};
    const cfBudget = P._num(cfMetrics.daily_alert_budget, 25);
    const cfRows = cf ? P._arr(cf.model_comparison_test).map((m) => {
      const isMl = String(m.type || '').toLowerCase() === 'ml';
      return `
        <tr class="border-b border-white/5 ${isMl ? 'bg-status-success/5' : ''}">
          <td class="py-2 pr-3 text-white font-semibold">${E(m.model)} ${isMl ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-status-success/20 text-status-success">ML</span>' : '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-mono bg-white/5 text-ai-muted">Baseline</span>'}</td>
          <td class="py-2 pr-3 font-mono text-right ${isMl ? 'text-status-success font-bold' : ''}">${P._num(m.pr_auc).toFixed(4)}</td>
          <td class="py-2 pr-3 font-mono text-right">${P._num(m.roc_auc).toFixed(4)}</td>
          <td class="py-2 pr-3 font-mono text-right">${P._ratioPct(m.precision_at_100).toFixed(1)}%</td>
          <td class="py-2 pr-3 font-mono text-right">${P._ratioPct(m.precision_at_daily_budget).toFixed(1)}%</td>
          <td class="py-2 font-mono text-right">${P._ratioPct(m.recall_at_daily_budget).toFixed(1)}%</td>
        </tr>`;
    }).join('') : '';

    const sparkovPanelHtml = P._card(`
      <div class="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h3 class="font-bold text-white text-[16px] flex items-center gap-2">
            <i data-lucide="credit-card" class="w-4 h-4 text-status-highlight" aria-hidden="true"></i>Mô hình gian lận thẻ (dữ liệu mô phỏng Sparkov)
          </h3>
          <p class="text-[12px] text-ai-muted mt-1">Đánh giá độc lập trên tập kiểm thử thời gian (held-out TEST) từ <span class="font-mono">models/model_registry.json</span> — chỉ dùng đặc trưng quá khứ theo tài khoản (zero look-ahead).</p>
        </div>
        <div class="flex flex-wrap gap-1.5 shrink-0">
          <span class="px-2.5 py-1 rounded-full text-[10px] font-mono font-bold border border-yellow-400/30 bg-yellow-400/10 text-yellow-400">Mô phỏng · US Card Data</span>
          <span class="px-2.5 py-1 rounded-full text-[10px] font-mono border border-white/10 bg-white/5 text-ai-muted">${E((cf && cf.dataset && cf.dataset.license) || 'CC0-1.0')}</span>
        </div>
      </div>
      <div class="mb-5 p-3 rounded-xl bg-white/5 border border-white/10 text-[11px] text-ai-muted leading-relaxed">
        <b class="text-white">Phạm vi &amp; giới hạn:</b> Chỉ số dưới đây đo trên dữ liệu mô phỏng giao dịch thẻ tín dụng Mỹ (<span class="font-mono">Sparkov</span>, không phải dữ liệu ngân hàng Việt Nam). Bảng này chỉ hiển thị kết quả đánh giá offline từ model registry và <b class="text-white">không</b> chấm điểm trực tiếp tài khoản người dùng thật.
      </div>
      ${cf ? `
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
          <div class="layer-tertiary rounded-2xl p-4 border border-white/5">
            <div class="text-[10px] font-mono uppercase tracking-widest text-ai-muted">PR-AUC (Test)</div>
            <div class="text-2xl font-extrabold text-status-success mt-1">${P._num(cfMetrics.pr_auc).toFixed(4)}</div>
          </div>
          <div class="layer-tertiary rounded-2xl p-4 border border-white/5">
            <div class="text-[10px] font-mono uppercase tracking-widest text-ai-muted">ROC-AUC (Test)</div>
            <div class="text-2xl font-extrabold text-white mt-1">${P._num(cfMetrics.roc_auc).toFixed(4)}</div>
          </div>
          <div class="layer-tertiary rounded-2xl p-4 border border-white/5">
            <div class="text-[10px] font-mono uppercase tracking-widest text-ai-muted">Precision@100</div>
            <div class="text-2xl font-extrabold text-status-highlight mt-1">${P._ratioPct(cfMetrics.precision_at_100).toFixed(1)}%</div>
          </div>
          <div class="layer-tertiary rounded-2xl p-4 border border-white/5">
            <div class="text-[10px] font-mono uppercase tracking-widest text-ai-muted">Budget ${cfBudget} alerts/ngày</div>
            <div class="text-lg font-extrabold text-white mt-1">P ${P._ratioPct(cfMetrics.precision_at_daily_budget).toFixed(1)}% · R ${P._ratioPct(cfMetrics.recall_at_daily_budget).toFixed(1)}%</div>
          </div>
        </div>
        ${cfRows ? `<div class="overflow-x-auto mb-4"><table class="w-full text-[12px] text-ai-muted">
          <thead><tr class="text-[10px] font-mono uppercase tracking-wider text-left border-b border-white/10">
            <th class="pb-2 pr-3">Model (Held-Out Test)</th><th class="pb-2 pr-3 text-right">PR-AUC</th><th class="pb-2 pr-3 text-right">ROC-AUC</th><th class="pb-2 pr-3 text-right">Precision@100</th><th class="pb-2 pr-3 text-right">P@${cfBudget}/d</th><th class="pb-2 text-right">R@${cfBudget}/d</th>
          </tr></thead><tbody>${cfRows}</tbody></table></div>` : ''}
        <div class="flex flex-wrap gap-x-6 gap-y-1.5 text-[11px] font-mono text-ai-muted pt-3 border-t border-white/5">
          <span>Train: ${E(String(cfTrain.min_ts || '').slice(0, 10))} → ${E(String(cfTrain.max_ts || '').slice(0, 10))} (${P._num(cfTrain.rows).toLocaleString('vi-VN')} rows)</span>
          <span>Val: ${E(String(cfVal.min_ts || '').slice(0, 10))} → ${E(String(cfVal.max_ts || '').slice(0, 10))} (${P._num(cfVal.rows).toLocaleString('vi-VN')} rows)</span>
          <span>Test: ${E(String(cfTest.min_ts || '').slice(0, 10))} → ${E(String(cfTest.max_ts || '').slice(0, 10))} (${P._num(cfTest.rows).toLocaleString('vi-VN')} rows, ${P._num(cfTest.frauds).toLocaleString('vi-VN')} fraud)</span>
          ${cfCv.n_folds ? `<span class="text-status-highlight">Account-disjoint CV (${E(cfCv.n_folds)} folds): PR-AUC ${P._num(cfCv.mean_pr_auc).toFixed(4)} ± ${P._num(cfCv.std_pr_auc).toFixed(4)} · ROC-AUC ${P._num(cfCv.mean_roc_auc).toFixed(4)}</span>` : ''}
        </div>
      ` : P._empty('Chưa có chỉ số Sparkov trong models/model_registry.json')}
    `);

    el.innerHTML = `
      <div class="layer-primary rounded-3xl p-6 border border-status-highlight/20 relative overflow-hidden">
        <div class="absolute top-0 right-0 w-64 h-64 bg-status-highlight/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/4"></div>
        <div class="relative z-10 grid grid-cols-2 md:grid-cols-4 gap-6">
          <div><div class="text-ai-muted text-[11px] font-mono uppercase tracking-widest mb-1">Best model</div><div class="text-white text-lg font-extrabold">${E(best)}</div></div>
          <div><div class="text-ai-muted text-[11px] font-mono uppercase tracking-widest mb-1">MAE vs Naive</div><div class="text-status-success text-lg font-extrabold">${fc.mae_improvement_vs_naive_pct !== undefined ? '−' + P._num(fc.mae_improvement_vs_naive_pct).toFixed(1) + '%' : '—'}</div></div>
          <div><div class="text-ai-muted text-[11px] font-mono uppercase tracking-widest mb-1">MAPE / R²</div><div class="text-white text-lg font-extrabold">${P._num(bestRow.mape).toFixed(1)}% • ${P._num(bestRow.r2).toFixed(2)}</div></div>
          <div><div class="text-ai-muted text-[11px] font-mono uppercase tracking-widest mb-1">Dự báo ${P._num(fc.horizon_months, nextFc.length)} tháng</div><div class="text-status-highlight text-lg font-extrabold">${nextFc.length ? P._vnd(nextFc.reduce((a, p) => a + P._num(p.predicted), 0)) : '—'}</div></div>
        </div>
        ${fc.train_period ? `<div class="relative z-10 mt-4 text-[11px] font-mono text-ai-muted">Train: ${E(fc.train_period)} (${P._num(fc.train_rows).toLocaleString('vi-VN')} rows) • Test: ${E(fc.test_period || '—')} (${P._num(fc.test_rows).toLocaleString('vi-VN')} rows) • Time-based split, no leakage</div>` : ''}
      </div>

      ${P._card(`
        ${P._sectionTitle('line-chart', 'Chi tiêu lịch sử vs Dự báo ML', 'Tổng chi tiêu toàn hệ thống (tỷ ₫) • vùng mờ = khoảng tin cậy dự báo')}
        ${series.length ? '<div class="h-72"><canvas id="ins-forecast-chart"></canvas></div>' : P._empty()}
      `)}

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        ${P._card(`
          ${P._sectionTitle('table', 'So sánh mô hình dự báo', 'Baselines vs ML — đánh giá trên tập test theo thời gian')}
          ${mcRows ? `<div class="overflow-x-auto"><table class="w-full text-[12px] text-ai-muted">
            <thead><tr class="text-[10px] font-mono uppercase tracking-wider text-left border-b border-white/10">
              <th class="pb-2 pr-3">Model</th><th class="pb-2 pr-3">Loại</th><th class="pb-2 pr-3 text-right">MAE</th><th class="pb-2 pr-3 text-right">RMSE</th><th class="pb-2 pr-3 text-right">MAPE</th><th class="pb-2 text-right">R²</th>
            </tr></thead><tbody>${mcRows}</tbody></table></div>` : P._empty()}
        `, 'lg:col-span-2')}
        ${P._card(`
          ${P._sectionTitle('sliders-horizontal', 'Feature Importance', 'Top đặc trưng của mô hình', 'text-status-premium')}
          ${featHtml ? `<div class="space-y-3">${featHtml}</div>` : P._empty()}
        `)}
      </div>

      ${P._card(`
        ${P._sectionTitle('shield-alert', 'Phát hiện bất thường • Isolation Forest vs Rule-Based (nhãn sinh từ luật tổng hợp)', `${P._num(as.total_flagged).toLocaleString('vi-VN')} giao dịch bị gắn cờ • ${P._num(as.high_risk_count).toLocaleString('vi-VN')} rủi ro cao${as.total_evaluated_expense_tx ? ' / ' + P._num(as.total_evaluated_expense_tx).toLocaleString('vi-VN') + ' giao dịch chi' : ''}`, 'text-status-alert')}
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          ${metric('Precision', as.precision, 'text-white')}
          ${metric('Recall', as.recall, 'text-white')}
          ${metric('F1-score', as.f1, 'text-status-success')}
          ${metric('Precision@50', as.precision_at_50, 'text-status-highlight')}
        </div>
        ${amcRows ? `<div class="overflow-x-auto mb-6"><table class="w-full text-[12px] text-ai-muted">
          <thead><tr class="text-[10px] font-mono uppercase tracking-wider text-left border-b border-white/10">
            <th class="pb-2 pr-3">Model</th><th class="pb-2 pr-3 text-right">Flagged</th><th class="pb-2 pr-3 text-right">Precision</th><th class="pb-2 pr-3 text-right">Recall</th><th class="pb-2 text-right">F1</th>
          </tr></thead><tbody>${amcRows}</tbody></table></div>` : ''}
        <div class="flex flex-wrap items-center gap-3 mb-4">
          <div class="flex gap-1.5" role="group" aria-label="Lọc mức độ">
            ${['ALL', 'HIGH', 'MEDIUM', 'LOW'].map((sv) => `<button type="button" data-sev="${sv}" onclick="InsightsPage.filterAnomalies('${sv}')" class="ins-sev-btn px-3 py-1 rounded-full text-[11px] font-semibold border transition-all">${sv === 'ALL' ? 'Tất cả' : sv}</button>`).join('')}
          </div>
          <input id="ins-anomaly-search" type="search" placeholder="Tìm user, danh mục, tiền tệ..." oninput="InsightsPage.filterAnomalies(null, this.value)"
            class="flex-1 min-w-[180px] bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-[12px] text-white placeholder:text-ai-muted focus:outline-none focus:border-status-highlight/40" value="${E(P._anomalyFilter.query)}">
          <span id="ins-anomaly-count" class="text-[11px] font-mono text-ai-muted"></span>
        </div>
        <div class="overflow-x-auto max-h-[480px] overflow-y-auto">
          <table class="w-full text-[12px] text-ai-muted">
            <thead class="sticky top-0 bg-[rgba(15,23,42,0.95)]"><tr class="text-[10px] font-mono uppercase tracking-wider text-left border-b border-white/10">
              <th class="py-2 pr-3">Thời gian / User</th><th class="py-2 pr-3">Danh mục</th><th class="py-2 pr-3 text-right">Số tiền</th><th class="py-2 pr-3">Risk</th><th class="py-2 pr-3">Mức độ</th><th class="py-2 pr-3">Lý do</th><th class="py-2 text-right">AI Triage</th>
            </tr></thead>
            <tbody id="ins-anomaly-body"></tbody>
          </table>
        </div>
      `)}

      ${sparkovPanelHtml}`;

    P.filterAnomalies(P._anomalyFilter.severity, P._anomalyFilter.query);

    if (series.length) {
      const labels = series.map((p) => p.month);
      const actual = series.map((p) => (p.actual === null ? null : +(P._num(p.actual) / 1e9).toFixed(3)));
      const predicted = series.map((p) => (p.predicted === null ? null : +(P._num(p.predicted) / 1e9).toFixed(3)));
      // Bridge the last actual point into the forecast line for visual continuity.
      const firstFc = series.findIndex((p) => p.is_forecast);
      if (firstFc > 0 && predicted[firstFc - 1] === null && actual[firstFc - 1] !== null) predicted[firstFc - 1] = actual[firstFc - 1];
      const lower = series.map((p) => (p.lower_bound === null || p.lower_bound === undefined ? null : +(P._num(p.lower_bound) / 1e9).toFixed(3)));
      const upper = series.map((p) => (p.upper_bound === null || p.upper_bound === undefined ? null : +(P._num(p.upper_bound) / 1e9).toFixed(3)));

      P._chart('ins-forecast-chart', {
        type: 'line',
        data: {
          labels,
          datasets: [
            { label: 'Upper', data: upper, borderColor: 'transparent', backgroundColor: 'rgba(56,189,248,0.12)', pointRadius: 0, fill: '+1', spanGaps: false },
            { label: 'Lower', data: lower, borderColor: 'transparent', backgroundColor: 'transparent', pointRadius: 0, fill: false, spanGaps: false },
            { label: 'Thực tế', data: actual, borderColor: '#10b981', backgroundColor: '#10b981', tension: 0.3, pointRadius: 2, borderWidth: 2 },
            { label: `Dự báo (${best})`, data: predicted, borderColor: '#38bdf8', backgroundColor: '#38bdf8', borderDash: [6, 4], tension: 0.3, pointRadius: 3, borderWidth: 2 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { ...P._legend(), labels: { ...P._legend().labels, filter: (item) => item.text !== 'Upper' && item.text !== 'Lower' } },
            tooltip: { filter: (item) => item.parsed.y !== null && item.dataset.label !== 'Upper' && item.dataset.label !== 'Lower', callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y.toFixed(2)} tỷ ₫` } }
          },
          scales: { x: P._axis({ grid: { display: false } }), y: P._axis({ title: { display: true, text: 'tỷ ₫', color: '#94a3b8' } }) }
        }
      });
    }
  },

  filterAnomalies: (severity, query) => {
    const P = InsightsPage;
    const E = P._esc;
    if (severity) P._anomalyFilter.severity = severity;
    if (typeof query === 'string') P._anomalyFilter.query = query;
    const sev = P._anomalyFilter.severity;
    const q = P._anomalyFilter.query.trim().toLowerCase();

    document.querySelectorAll('.ins-sev-btn').forEach((b) => {
      const active = b.getAttribute('data-sev') === sev;
      b.classList.toggle('bg-status-highlight/15', active);
      b.classList.toggle('text-status-highlight', active);
      b.classList.toggle('border-status-highlight/40', active);
      b.classList.toggle('bg-white/5', !active);
      b.classList.toggle('text-ai-muted', !active);
      b.classList.toggle('border-white/10', !active);
    });

    const body = document.getElementById('ins-anomaly-body');
    if (!body) return;
    const all = (P._data && P._data.anomalies && P._data.anomalies.top_alerts) || [];
    const rows = all.filter((a) => (sev === 'ALL' || a.severity === sev) &&
      (!q || [a.user_id, a.category, a.category_label_vi, a.currency, a.reason, a.transaction_id].some((v) => String(v || '').toLowerCase().includes(q))));

    const countEl = document.getElementById('ins-anomaly-count');
    if (countEl) countEl.textContent = `${rows.length}/${all.length} cảnh báo`;

    const sevBadge = (s) => {
      if (s === 'HIGH') return 'bg-status-alert/15 text-status-alert border-status-alert/30';
      if (s === 'MEDIUM') return 'bg-yellow-400/15 text-yellow-400 border-yellow-400/30';
      return 'bg-status-highlight/15 text-status-highlight border-status-highlight/30';
    };

    InsightsPage._filteredAnomalies = rows.slice(0, 100);
    body.innerHTML = rows.length ? InsightsPage._filteredAnomalies.map((a, idx) => {
      const risk = Math.max(0, Math.min(100, P._ratioPct(a.risk_score)));
      const riskColor = risk >= 80 ? 'bg-status-alert' : risk >= 50 ? 'bg-yellow-400' : 'bg-status-highlight';
      const orig = a.amount_original !== undefined && a.currency && a.currency !== 'VND'
        ? `<div class="text-[10px] text-ai-muted">${P._num(a.amount_original).toLocaleString('en-US')} ${E(a.currency)}</div>` : '';
      return `
        <tr class="border-b border-white/5 align-top hover:bg-white/[0.02]">
          <td class="py-2.5 pr-3"><div class="font-mono text-white text-[11px]">${E(String(a.timestamp || '').slice(0, 16).replace('T', ' '))}</div><div class="font-mono text-[10px]">${E(a.user_id)}</div></td>
          <td class="py-2.5 pr-3 text-white">${E(a.category_label_vi || a.category)}</td>
          <td class="py-2.5 pr-3 text-right"><div class="font-mono text-white font-semibold">${P._vnd(a.amount_vnd)}</div>${orig}<div class="text-[10px] font-mono">${E(a.currency || 'VND')}</div></td>
          <td class="py-2.5 pr-3 min-w-[90px]"><div class="font-mono text-white text-[11px] mb-1">${risk.toFixed(0)}</div><div class="h-1.5 bg-white/10 rounded-full overflow-hidden"><div class="h-full ${riskColor}" style="width:${risk}%"></div></div></td>
          <td class="py-2.5 pr-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${sevBadge(a.severity)}">${E(a.severity)}</span></td>
          <td class="py-2.5 pr-3 text-[11px] leading-relaxed min-w-[220px]">${E(a.reason)}</td>
          <td class="py-2.5 text-right whitespace-nowrap">
            <button type="button" onclick="InsightsPage.triageAnomaly(${idx})"
              class="px-2.5 py-1 rounded-lg bg-status-highlight/15 hover:bg-status-highlight/25 border border-status-highlight/30 text-status-highlight text-[10px] font-bold">
              Điều tra AI
            </button>
          </td>
        </tr>`;
    }).join('') : `<tr><td colspan="7">${P._empty('Không có giao dịch phù hợp bộ lọc')}</td></tr>`;
  },

  triageAnomaly: (idx) => {
    const row = (InsightsPage._filteredAnomalies || [])[idx];
    if (row && typeof AiCopilotPanel !== 'undefined') {
      AiCopilotPanel.investigateAnomaly(row);
    }
  },

  // ---------------------------------------------------------------------------
  // Tab 3: Segments & Retention
  // ---------------------------------------------------------------------------
  renderSegments: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const us = d.user_segments;
    const segs = us.segments.slice().sort((a, b) => P._num(b.share_pct) - P._num(a.share_pct));
    const safeColor = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : '#38bdf8');

    const stat = (label, value, cls = 'text-white') => `<div><div class="text-[10px] font-mono uppercase tracking-wider text-ai-muted">${label}</div><div class="text-[14px] font-bold ${cls}">${value}</div></div>`;

    const segHtml = segs.map((g) => {
      const color = safeColor(g.badge_color);
      const sr = P._num(g.avg_saving_rate_pct);
      return `
        <div class="layer-primary rounded-3xl p-6 border border-white/5 relative overflow-hidden flex flex-col" style="border-left:3px solid ${color}">
          <div class="absolute top-0 right-0 w-40 h-40 rounded-full blur-3xl -translate-y-1/2 translate-x-1/4" style="background:${color};opacity:0.12"></div>
          <div class="relative z-10 flex items-start justify-between gap-3 mb-4">
            <div>
              <div class="text-white font-bold text-[15px]">${E(g.name_vi || g.name_en || 'Cluster ' + g.cluster_id)}</div>
              <div class="text-[12px] text-ai-muted">${E(g.name_en || '')}${g.persona_code ? ` • <span class="font-mono">${E(g.persona_code)}</span>` : ''}</div>
            </div>
            <div class="text-right shrink-0">
              <div class="text-2xl font-extrabold" style="color:${color}">${P._pct(g.share_pct)}</div>
              <div class="text-[11px] text-ai-muted">${P._num(g.user_count)} users</div>
            </div>
          </div>
          ${g.description_vi ? `<p class="relative z-10 text-[12px] text-ai-muted mb-4 leading-relaxed">${E(g.description_vi)}</p>` : ''}
          <div class="relative z-10 grid grid-cols-3 gap-4 mb-4">
            ${stat('Thu nhập TB', P._vnd(g.avg_income_vnd), 'text-status-success')}
            ${stat('Chi tiêu TB', P._vnd(g.avg_expense_vnd), 'text-status-alert')}
            ${stat('Saving rate', P._pct(sr), sr >= 0 ? 'text-white' : 'text-status-alert')}
            ${stat('FX share', P._pct(g.fx_share_pct))}
            ${stat('Vượt ngân sách', P._pct(g.budget_violation_rate_pct), P._num(g.budget_violation_rate_pct) > 50 ? 'text-status-alert' : 'text-white')}
            ${g.next_month_forecast_avg_vnd !== undefined ? stat('Dự báo T+1', P._vnd(g.next_month_forecast_avg_vnd), 'text-status-highlight') : stat('Cluster', '#' + E(g.cluster_id))}
          </div>
          ${g.recommendation ? `<div class="relative z-10 mt-auto p-3 rounded-xl bg-white/5 border border-white/10 text-[12px] text-white flex gap-2"><i data-lucide="package-check" class="w-4 h-4 shrink-0 mt-0.5" style="color:${color}" aria-hidden="true"></i><span><b>Sản phẩm đề xuất:</b> ${E(g.recommendation)}</span></div>` : ''}
        </div>`;
    }).join('');

    const kEval = P._arr(us.k_evaluation).map((k) => `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono border ${P._num(k.k) === P._num(us.k) ? 'border-status-highlight/40 text-status-highlight bg-status-highlight/10' : 'border-white/10 text-ai-muted'}">k=${E(k.k)}: ${P._num(k.silhouette_score).toFixed(3)}</span>`).join('');

    // Cohort heatmap
    const coh = d.cohort_retention;
    const monthsIdx = coh.months.length ? coh.months : (coh.matrix[0] || []).map((_, i) => i);
    const heatRows = coh.matrix.map((row, i) => `
      <tr>
        <td class="py-1.5 pr-3 font-mono text-white text-[12px] whitespace-nowrap">${E(coh.cohorts[i] || '#' + (i + 1))}</td>
        <td class="py-1.5 pr-3 font-mono text-ai-muted text-[11px] text-right">${coh.cohort_sizes[i] !== undefined ? E(coh.cohort_sizes[i]) : '—'}</td>
        ${monthsIdx.map((_, j) => {
          const v = P._arr(row)[j];
          if (v === null || v === undefined) return '<td class="p-1"><div class="h-9 rounded-lg bg-white/[0.02]"></div></td>';
          const n = P._num(v);
          const alpha = Math.max(0.08, Math.min(0.9, (n - 50) / 50 * 0.85));
          return `<td class="p-1"><div class="h-9 rounded-lg flex items-center justify-center font-mono text-[11px] font-semibold ${n >= 70 ? 'text-white' : 'text-ai-muted'}" style="background:rgba(16,185,129,${alpha.toFixed(2)})" title="Cohort ${E(coh.cohorts[i])} • M${j}: ${n.toFixed(1)}%">${n.toFixed(1)}%</div></td>`;
        }).join('')}
      </tr>`).join('');

    el.innerHTML = `
      <div>
        <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h3 class="font-bold text-white text-[16px] flex items-center gap-2"><i data-lucide="users" class="w-4 h-4 text-status-highlight" aria-hidden="true"></i>Phân khúc khách hàng ${E(us.algorithm || 'K-Means')}</h3>
            <p class="text-[12px] text-ai-muted mt-1">${P._num(us.k, segs.length)} personas • Đặc trưng: thu nhập, chi tiêu, saving rate, FX share, vi phạm ngân sách, tần suất giao dịch</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${us.silhouette_score !== null && us.silhouette_score !== undefined ? `<span class="px-3 py-1 rounded-full text-[11px] font-mono font-bold border border-status-success/30 bg-status-success/10 text-status-success">Silhouette: ${P._num(us.silhouette_score).toFixed(3)}</span>` : ''}
            ${kEval}
          </div>
        </div>
        ${segHtml ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-6">${segHtml}</div>` : P._card(P._empty())}
      </div>
      ${P._card(`
        ${P._sectionTitle('grid-3x3', 'Cohort Retention Heatmap', 'Tỷ lệ người dùng còn hoạt động theo tháng kể từ cohort đăng ký (M0..M' + Math.max(0, monthsIdx.length - 1) + ')', 'text-status-success')}
        ${heatRows ? `<div class="overflow-x-auto"><table class="w-full border-separate" style="border-spacing:0">
          <thead><tr class="text-[10px] font-mono uppercase tracking-wider text-ai-muted text-left">
            <th class="pb-2 pr-3">Cohort</th><th class="pb-2 pr-3 text-right">Users</th>
            ${monthsIdx.map((m) => `<th class="pb-2 text-center">M${E(m)}</th>`).join('')}
          </tr></thead><tbody>${heatRows}</tbody></table></div>
          <div class="flex items-center gap-2 mt-4 text-[10px] font-mono text-ai-muted">Thấp
            <div class="h-2 w-32 rounded-full" style="background:linear-gradient(90deg,rgba(16,185,129,0.08),rgba(16,185,129,0.9))"></div>Cao</div>` : P._empty()}
      `)}`;
  },

  // ---------------------------------------------------------------------------
  // Tab 4: Data Engineering & Quality
  // ---------------------------------------------------------------------------
  renderEngineering: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const dq = d.data_quality;
    const score = Math.max(0, Math.min(100, P._num(dq.score_pct)));
    const rc = d.row_counts;

    const node = (icon, title, lines, color) => `
      <div class="layer-tertiary rounded-2xl p-4 border border-white/10 min-w-[170px] flex-1">
        <div class="flex items-center gap-2 mb-2"><i data-lucide="${icon}" class="w-4 h-4 ${color}" aria-hidden="true"></i><span class="text-white font-bold text-[12px]">${title}</span></div>
        <div class="space-y-0.5">${lines.map((l) => `<div class="text-[10px] font-mono text-ai-muted">${l}</div>`).join('')}</div>
      </div>`;
    const arrow = '<div class="flex items-center justify-center text-ai-muted shrink-0 lg:rotate-0 rotate-90"><i data-lucide="arrow-right" class="w-4 h-4" aria-hidden="true"></i></div>';

    const pipeline = `
      <div class="flex flex-col lg:flex-row items-stretch gap-3">
        <div class="flex flex-col gap-3 flex-1 min-w-[170px]">
          ${node('server', 'OLTP public.*', ['users, accounts', 'transactions, budgets', 'Supabase Postgres'], 'text-status-highlight')}
          ${node('flask-conical', 'Synthetic Generator', [`${P._num(rc.users)} users • ${P._num(rc.accounts)} accts`, `${P._num(rc.transactions).toLocaleString('vi-VN')} txns • ${P._num(rc.months)} tháng`, 'seasonality + FX + anomalies'], 'text-status-premium')}
        </div>
        ${arrow}
        ${node('workflow', 'Python ETL & Validation', ['extract → transform → load', `${P._num(dq.total_checks)} DQ checks (gate)`, 'src/pipeline/run_etl.py'], 'text-status-success')}
        ${arrow}
        <div class="layer-tertiary rounded-2xl p-4 border border-status-highlight/30 flex-[1.4] min-w-[220px]">
          <div class="flex items-center gap-2 mb-2"><i data-lucide="database" class="w-4 h-4 text-status-highlight" aria-hidden="true"></i><span class="text-white font-bold text-[12px]">PostgreSQL analytics.* (Star Schema)</span></div>
          <div class="grid grid-cols-2 gap-1.5">
            ${['dim_user', 'dim_date', 'dim_category', 'dim_account'].map((t) => `<span class="px-2 py-1 rounded-lg bg-white/5 border border-white/10 text-[10px] font-mono text-ai-muted text-center">${t}</span>`).join('')}
            ${['fact_transaction', 'fact_monthly_spending'].map((t) => `<span class="col-span-2 px-2 py-1 rounded-lg bg-status-highlight/10 border border-status-highlight/30 text-[10px] font-mono text-status-highlight text-center">${t}</span>`).join('')}
          </div>
        </div>
        ${arrow}
        ${node('cpu', 'ML Registry', ['Forecast: ' + E(d.forecast.best_model || '—'), 'Anomaly: Isolation Forest', 'Segments: ' + E(d.user_segments.algorithm || 'K-Means')], 'text-status-premium')}
        ${arrow}
        <div class="flex flex-col gap-3 flex-1 min-w-[170px]">
          ${node('plug', 'Express API', ['/api/analytics/*', '9 public endpoints', 'snapshot + live probe'], 'text-status-success')}
          ${node('layout-dashboard', 'BI Hub', ['Chart.js dashboards', 'DA • BA • DE • ML views'], 'text-status-highlight')}
        </div>
      </div>`;

    const R = 52;
    const C = 2 * Math.PI * R;
    const ringColor = score >= 95 ? '#10b981' : score >= 80 ? '#facc15' : '#f43f5e';
    const dqs = P._obj(dq.summary);
    const dqFacts = [
      ['Null rate', dqs.null_rate_pct !== undefined ? P._pct(dqs.null_rate_pct, 2) : null],
      ['Duplicate IDs', dqs.duplicate_id_rate_pct !== undefined ? P._pct(dqs.duplicate_id_rate_pct, 2) : null],
      ['Orphan FKs', dqs.orphan_fk_count !== undefined ? P._num(dqs.orphan_fk_count) : null],
      ['Coverage', dqs.coverage_days !== undefined ? `${P._num(dqs.coverage_days)} ngày` : null],
      ['Freshness lag', dqs.freshness_lag_days !== undefined ? `${P._num(dqs.freshness_lag_days)} ngày` : null],
      ['Rows checked', dqs.transactions_checked !== undefined ? P._num(dqs.transactions_checked).toLocaleString('vi-VN') : null]
    ].filter((f) => f[1] !== null);

    const checkRows = dq.checks.map((c) => {
      const observed = P._pick(c, ['value', 'observed', 'detail'], c.failed_rows !== undefined ? `${c.failed_rows} failed rows` : '—');
      const threshold = P._pick(c, ['threshold', 'expected'], c.pass_rate_pct !== undefined ? `pass rate ${P._num(c.pass_rate_pct).toFixed(1)}%` : '—');
      return `
        <tr class="border-b border-white/5 align-top">
          <td class="py-2.5 pr-3"><div class="text-white font-semibold">${E(c.name || c.id)}</div>${c.dimension ? `<div class="text-[10px] font-mono">${E(c.dimension)}${c.severity ? ' • ' + E(c.severity) : ''}</div>` : ''}</td>
          <td class="py-2.5 pr-3 text-[11px] leading-relaxed">${E(observed)}</td>
          <td class="py-2.5 pr-3 text-[11px] font-mono">${E(threshold)}</td>
          <td class="py-2.5 text-right"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${c.passed ? 'bg-status-success/15 text-status-success border-status-success/30' : 'bg-status-alert/15 text-status-alert border-status-alert/30'}">${c.passed ? 'PASS' : 'FAIL'}</span></td>
        </tr>`;
    }).join('');

    const sqlHtml = P.SQL_SUITE.map((q) => `
      <div class="layer-tertiary rounded-xl p-3 border border-white/5 flex gap-3">
        <i data-lucide="file-code-2" class="w-4 h-4 text-status-highlight shrink-0 mt-0.5" aria-hidden="true"></i>
        <div><div class="font-mono text-[12px] text-white">analytics/sql/${E(q.file)}</div><div class="text-[11px] text-ai-muted mt-0.5">${E(q.q)}</div></div>
      </div>`).join('');

    // Real public benchmark datasets (data/external/) — rendered only when available
    const ext = P._obj(d.external_benchmarks);
    let extHtml = '';
    if (ext.available) {
      const fx = P._obj(ext.ecb_fx);
      const uci = P._obj(ext.uci_bank_marketing);
      const fmtRate = (v) => {
        const n = P._num(v);
        return n >= 100 ? n.toFixed(2) : n.toFixed(4);
      };
      const fxRows = P._arr(fx.currencies)
        .filter((c) => ['EUR', 'GBP', 'JPY', 'SGD'].includes(c.currency))
        .map((c) => {
          const chg = P._num(c.pct_change_period);
          return `
          <tr class="border-b border-white/5">
            <td class="py-2 pr-3 font-mono font-bold text-white">${E(fx.base_currency || 'USD')}/${E(c.currency)}</td>
            <td class="py-2 pr-3 font-mono text-right text-white">${fmtRate(c.latest_rate)}</td>
            <td class="py-2 pr-3 font-mono text-right text-[11px]">${fmtRate(c.min_rate)} – ${fmtRate(c.max_rate)}</td>
            <td class="py-2 pr-3 font-mono text-right ${chg >= 0 ? 'text-status-success' : 'text-status-alert'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</td>
            <td class="py-2 font-mono text-right text-status-premium">${P._num(c.annualized_volatility_pct).toFixed(2)}%</td>
          </tr>`;
        }).join('');
      const fxRange = P._obj(fx.date_range);

      const channels = P._arr(uci.by_contact_channel);
      const chRate = (name) => {
        const c = channels.find((x) => String(x.channel).toLowerCase() === name);
        return c ? P._num(c.conversion_rate_pct) : null;
      };
      const cell = chRate('cellular');
      const tel = chRate('telephone');
      const lift = cell !== null && tel ? cell / tel : null;
      const loans = P._obj(uci.loan_profile);
      const ukpi = (label, value, sub = '') => `
        <div class="layer-tertiary rounded-xl p-3 border border-white/5">
          <div class="text-[10px] font-mono uppercase text-ai-muted">${label}</div>
          <div class="text-[16px] font-extrabold text-white">${value}</div>
          ${sub ? `<div class="text-[10px] text-ai-muted mt-0.5">${sub}</div>` : ''}
        </div>`;
      const jobs = P._arr(uci.top_converting_jobs);
      const maxJob = Math.max(1, ...jobs.map((j) => P._num(j.conversion_rate_pct)));
      const jobRows = jobs.map((j) => `
        <div class="space-y-1">
          <div class="flex justify-between text-[11px]"><span class="font-mono text-white">${E(j.job)}</span><span class="font-mono text-ai-muted">${P._num(j.conversion_rate_pct).toFixed(1)}% • n=${P._num(j.count).toLocaleString('vi-VN')}</span></div>
          <div class="h-1.5 bg-white/10 rounded-full overflow-hidden"><div class="h-full bg-status-success rounded-full" style="width:${(P._num(j.conversion_rate_pct) / maxJob) * 100}%"></div></div>
        </div>`).join('');
      const dsChips = P._arr(ext.datasets).map((ds) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono border border-white/10 bg-white/5 text-ai-muted" title="${E(ds.license || '')}">
          <i data-lucide="file-spreadsheet" class="w-3 h-3" aria-hidden="true"></i>${E(String(ds.file || ds.name || '').split('/').pop())} • ${P._num(ds.rows).toLocaleString('vi-VN')} rows
        </span>`).join('');

      extHtml = P._card(`
        ${P._sectionTitle('globe', 'Real Public Benchmark Datasets (<span class="font-mono">data/external/</span>)', 'Dữ liệu công khai thật (không cần đăng nhập) dùng làm chuẩn đối chiếu cho dữ liệu synthetic', 'text-status-premium')}
        ${dsChips ? `<div class="flex flex-wrap gap-2 mb-5">${dsChips}</div>` : ''}
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <div class="text-white font-bold text-[13px] mb-1">ECB Historical Daily FX Volatility</div>
            <div class="text-[11px] text-ai-muted mb-3 font-mono">${P._num(fx.trading_days)} trading days${fxRange.start ? ` • ${E(fxRange.start)} → ${E(fxRange.end)}` : ''}</div>
            ${fxRows ? `<div class="overflow-x-auto"><table class="w-full text-[12px] text-ai-muted">
              <thead><tr class="text-[10px] font-mono uppercase tracking-wider border-b border-white/10">
                <th class="pb-2 pr-3 text-left">Pair</th><th class="pb-2 pr-3 text-right">Latest</th><th class="pb-2 pr-3 text-right">Min – Max</th><th class="pb-2 pr-3 text-right">Δ Period</th><th class="pb-2 text-right">Ann. Vol</th>
              </tr></thead><tbody>${fxRows}</tbody></table></div>` : P._empty('Chưa có dữ liệu ECB FX')}
          </div>
          <div>
            <div class="text-white font-bold text-[13px] mb-1">UCI Retail Bank Marketing</div>
            <div class="text-[11px] text-ai-muted mb-3 font-mono">${P._num(uci.total_customers).toLocaleString('vi-VN')} real customers • term-deposit campaign</div>
            ${uci.total_customers ? `
              <div class="grid grid-cols-3 gap-3 mb-4">
                ${ukpi('Conversion', `${P._num(uci.conversion_rate_pct).toFixed(2)}%`, `${P._num(uci.subscribed_count).toLocaleString('vi-VN')} subscribed`)}
                ${ukpi('Cellular lift', lift !== null ? `${lift.toFixed(2)}×` : '—', cell !== null && tel !== null ? `${cell.toFixed(1)}% vs ${tel.toFixed(1)}% tel.` : '')}
                ${ukpi('Housing loan', `${P._num(loans.with_housing_loan_pct).toFixed(1)}%`, `conv. ${P._num(loans.housing_conversion_pct).toFixed(1)}%`)}
              </div>
              <div class="text-[10px] font-mono uppercase tracking-wider text-ai-muted mb-2">Top converting job segments</div>
              <div class="space-y-2.5">${jobRows || P._empty()}</div>` : P._empty('Chưa có dữ liệu UCI')}
          </div>
        </div>
      `);
    }

    el.innerHTML = `
      ${P._card(`
        ${P._sectionTitle('workflow', 'Data Pipeline & Star Schema Architecture', 'OLTP + Synthetic → ETL & Validation → Star Schema → ML → API → BI')}
        ${pipeline}
      `)}
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        ${P._card(`
          ${P._sectionTitle('shield-check', 'Data Quality Scorecard', dq.checked_at ? 'Kiểm tra lúc ' + E(String(dq.checked_at).slice(0, 16).replace('T', ' ')) : 'Validation gate trước khi load', 'text-status-success')}
          <div class="flex flex-col items-center">
            <div class="relative w-36 h-36">
              <svg viewBox="0 0 120 120" class="w-full h-full -rotate-90">
                <circle cx="60" cy="60" r="${R}" stroke="rgba(255,255,255,0.08)" stroke-width="10" fill="none"></circle>
                <circle cx="60" cy="60" r="${R}" stroke="${ringColor}" stroke-width="10" fill="none" stroke-linecap="round" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - score / 100)).toFixed(2)}"></circle>
              </svg>
              <div class="absolute inset-0 flex flex-col items-center justify-center">
                <div class="text-3xl font-extrabold text-white">${score.toFixed(0)}%</div>
                <div class="text-[10px] font-mono text-ai-muted">${P._num(dq.passed_checks)}/${P._num(dq.total_checks)} PASS</div>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3 w-full mt-6">
              ${dqFacts.map((f) => `<div class="layer-tertiary rounded-xl p-2.5 border border-white/5"><div class="text-[10px] font-mono uppercase text-ai-muted">${f[0]}</div><div class="text-[13px] font-bold text-white">${E(f[1])}</div></div>`).join('')}
            </div>
          </div>
        `)}
        ${P._card(`
          ${P._sectionTitle('list-checks', 'Chi tiết kiểm tra chất lượng dữ liệu', 'Completeness • Uniqueness • Validity • Integrity • Timeliness', 'text-status-success')}
          ${checkRows ? `<div class="overflow-x-auto max-h-[420px] overflow-y-auto"><table class="w-full text-[12px] text-ai-muted">
            <thead><tr class="text-[10px] font-mono uppercase tracking-wider text-left border-b border-white/10">
              <th class="pb-2 pr-3">Check</th><th class="pb-2 pr-3">Observed</th><th class="pb-2 pr-3">Threshold</th><th class="pb-2 text-right">Status</th>
            </tr></thead><tbody>${checkRows}</tbody></table></div>` : P._empty('Chưa có kết quả DQ')}
        `, 'lg:col-span-2')}
      </div>
      ${extHtml}
      ${P._card(`
        ${P._sectionTitle('file-code-2', 'SQL Analytics Suite', 'Các truy vấn phân tích trên star schema analytics.* và câu hỏi nghiệp vụ chúng trả lời')}
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${sqlHtml}</div>
      `)}`;
  },

  // ---------------------------------------------------------------------------
  // Tab 5: Markets & AI Coach (classic NeoViet features — preserved)
  // ---------------------------------------------------------------------------
  renderMarkets: async (el) => {
    const P = InsightsPage;
    const E = P._esc;
    el.innerHTML = `<div class="flex justify-center py-20"><svg class="animate-spin h-6 w-6 text-ai-muted" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg></div>`;

    const hasApi = typeof api !== 'undefined' && api && typeof api.fetchJSON === 'function';
    let fxData = null;
    let cryptoData = null;
    try { fxData = hasApi ? await api.fetchJSON('./data/fx-rates.json') : await P._fetchJson('./data/fx-rates.json'); } catch (e) { fxData = null; }
    try { cryptoData = hasApi ? await api.fetchJSON('./data/crypto.json') : await P._fetchJson('./data/crypto.json'); } catch (e) { cryptoData = null; }
    fxData = fxData && fxData.rates ? fxData : { rates: { USD: 0.0000393, EUR: 0.0000361 } };
    cryptoData = Array.isArray(cryptoData) ? cryptoData : [];

    let netWorthData = { netWorth: 0, totalAssets: 0, totalLiabilities: 0 };
    try {
      if (typeof advancedAnalytics !== 'undefined' && typeof state !== 'undefined') {
        netWorthData = (await advancedAnalytics.calculateNetWorth(state.accounts || [], state.transactions || [])) || netWorthData;
      }
    } catch (e) { console.warn('[InsightsPage] net worth failed:', e); }

    // User may have switched tabs while awaiting.
    if (InsightsPage._tab !== 'markets' || !document.body.contains(el)) return;

    const cur = (v) => (typeof formatUtils !== 'undefined' ? formatUtils.currency(P._num(v), 'VND') : P._vnd(v));

    const fxHtml = Object.keys(fxData.rates).slice(0, 3).map((c) => `
      <div class="flex items-center justify-between p-3 layer-tertiary rounded-xl">
        <span class="font-mono font-bold text-white text-[13px]">${E(c)}/VND</span>
        <span class="font-mono text-status-success font-semibold text-[13px]">${E(cur(1 / P._num(fxData.rates[c], 1)).replace('VND', '₫'))}</span>
      </div>`).join('');

    const cryptoHtml = cryptoData.slice(0, 3).map((coin) => `
      <div class="flex items-center justify-between p-3 layer-tertiary rounded-xl">
        <span class="font-bold text-white text-[13px]">${E(coin.name)} (${E(coin.symbol)})</span>
        <span class="font-mono text-status-highlight font-bold text-[13px]">$${P._num(coin.price_usd).toLocaleString()}</span>
      </div>`).join('') || P._empty('Không tải được dữ liệu crypto');

    el.innerHTML = `
      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div id="risk-score-container" class="layer-primary rounded-3xl p-6 border border-white/5 flex flex-col justify-between"></div>

        <div class="md:col-span-2 layer-primary rounded-3xl p-8 relative overflow-hidden border border-white/5">
          <div class="absolute top-0 right-0 w-64 h-64 bg-status-insight/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/4"></div>
          <div class="relative z-10">
            <div class="text-ai-muted text-[12px] font-mono uppercase tracking-widest mb-2">Tổng tài sản ròng (Net Worth)</div>
            <div class="text-white text-4xl font-extrabold mb-6">${E(cur(netWorthData.netWorth))}</div>
            <div class="grid grid-cols-2 gap-8">
              <div><div class="text-ai-muted text-[11px] uppercase mb-1">Tổng tài sản</div><div class="text-status-success font-bold text-lg">${E(cur(netWorthData.totalAssets))}</div></div>
              <div><div class="text-ai-muted text-[11px] uppercase mb-1">Tổng nợ</div><div class="text-status-alert font-bold text-lg">${E(cur(netWorthData.totalLiabilities))}</div></div>
            </div>
          </div>
        </div>

        <div class="layer-primary rounded-3xl p-6 flex flex-col justify-center items-center text-center border border-white/5 cursor-pointer hover:border-status-success/40 transition-all group" onclick="router.navigate('carbon')" role="button" tabindex="0">
          <div class="w-16 h-16 rounded-full bg-status-success/20 flex items-center justify-center mb-4 group-hover:scale-110 transition-transform"><i data-lucide="leaf" class="w-8 h-8 text-status-success"></i></div>
          <div class="text-white font-bold mb-1">Carbon Footprint</div>
          <div id="carbon-summary-value" class="text-status-success text-sm font-bold">Đang tính...</div>
          <p class="text-ai-muted text-[11px] mt-2">Theo dõi và bù đắp lượng phát thải từ chi tiêu của bạn.</p>
        </div>

        <div class="md:col-span-2 layer-primary rounded-3xl p-6 flex flex-col justify-between cursor-pointer group hover:border-status-highlight/40 transition-all border border-status-highlight/10" onclick="AICoachModal.open()" role="button" tabindex="0" aria-label="Mở AI Financial Coach">
          <div>
            <div class="flex justify-between items-center mb-4">
              <h3 class="font-bold text-white text-[16px] group-hover:text-status-highlight transition-colors">NeoViet AI Coach</h3>
              <i data-lucide="brain" class="w-5 h-5 text-status-highlight" aria-hidden="true"></i>
            </div>
            <p class="text-ai-muted text-[13px] mb-4">Tư vấn tài chính cá nhân hóa. Phân tích chi tiêu, dự đoán ngân sách và cảnh báo bất thường.</p>
            <div id="ai-insights-container" class="space-y-2"></div>
          </div>
          <span class="text-[12px] font-semibold text-status-highlight mt-6 flex items-center gap-1">Xem gợi ý <i data-lucide="arrow-right" class="w-3.5 h-3.5" aria-hidden="true"></i></span>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div class="layer-primary rounded-3xl p-6 flex flex-col justify-between cursor-pointer group" onclick="router.navigate('fx-exchange')" role="button" tabindex="0" aria-label="Chuyển đổi ngoại tệ">
          <div>
            <div class="flex justify-between items-center mb-4">
              <h3 class="font-bold text-white text-[16px] group-hover:text-status-highlight transition-colors">Tỷ giá ngoại tệ</h3>
              <i data-lucide="globe" class="w-5 h-5 text-status-highlight" aria-hidden="true"></i>
            </div>
            <p class="text-ai-muted text-[13px] mb-4">Tỷ giá liên ngân hàng thời gian thực, miễn phí chuyển đổi quy mô quốc tế.</p>
            <div class="space-y-2">${fxHtml}</div>
          </div>
          <span class="text-[12px] font-semibold text-status-highlight mt-6 flex items-center gap-1">Kích hoạt chuyển đổi <i data-lucide="arrow-right" class="w-3.5 h-3.5" aria-hidden="true"></i></span>
        </div>

        <div class="layer-primary rounded-3xl p-6 flex flex-col justify-between cursor-pointer group" onclick="router.navigate('crypto')" role="button" tabindex="0" aria-label="Thị trường tiền điện tử">
          <div>
            <div class="flex justify-between items-center mb-4">
              <h3 class="font-bold text-white text-[16px] group-hover:text-status-premium transition-colors">Tài sản tiền điện tử</h3>
              <i data-lucide="coins" class="w-5 h-5 text-status-premium" aria-hidden="true"></i>
            </div>
            <p class="text-ai-muted text-[13px] mb-4">Theo dõi biến động và quản lý ví lưu trữ tài sản số mã hóa đa chuỗi.</p>
            <div class="space-y-2">${cryptoHtml}</div>
          </div>
          <span class="text-[12px] font-semibold text-status-premium mt-6 flex items-center gap-1">Vào thị trường <i data-lucide="arrow-right" class="w-3.5 h-3.5" aria-hidden="true"></i></span>
        </div>

        <div class="layer-secondary rounded-3xl p-6 flex flex-col justify-between">
          <div>
            <div class="flex justify-between items-center mb-4">
              <h3 class="font-bold text-white text-[16px]">Phân tích & Báo cáo</h3>
              <i data-lucide="bar-chart-3" class="w-5 h-5 text-status-insight" aria-hidden="true"></i>
            </div>
            <p class="text-ai-muted text-[13px] mb-6">Báo cáo tài chính nâng cao, phân tích xu hướng và xuất dữ liệu sẵn sàng thuế.</p>
            <div class="space-y-3">
              <div class="p-3 bg-white/5 rounded-xl border border-white/5 flex justify-between items-center cursor-pointer hover:border-status-insight/40 transition-colors" onclick="ReportsModal.open()" role="button" tabindex="0" aria-label="Xem báo cáo tài chính">
                <div class="text-[13px] font-semibold text-white">Báo cáo tài chính</div><i data-lucide="chevron-right" class="w-4 h-4 text-ai-muted" aria-hidden="true"></i>
              </div>
              <div class="p-3 bg-white/5 rounded-xl border border-white/5 flex justify-between items-center cursor-pointer hover:border-status-insight/40 transition-colors" onclick="router.navigate('invest')" role="button" tabindex="0" aria-label="Phân tích tài chính HNX30">
                <div class="text-[13px] font-semibold text-white">Phân tích tài chính HNX30</div><i data-lucide="chevron-right" class="w-4 h-4 text-ai-muted" aria-hidden="true"></i>
              </div>
              <div class="p-3 bg-white/5 rounded-xl border border-white/5 flex justify-between items-center cursor-pointer hover:border-status-insight/40 transition-colors" onclick="router.navigate('marketplace')" role="button" tabindex="0" aria-label="Chiến lược cổ phiếu toàn cầu">
                <div class="text-[13px] font-semibold text-white">Chiến lược cổ phiếu toàn cầu</div><i data-lucide="chevron-right" class="w-4 h-4 text-ai-muted" aria-hidden="true"></i>
              </div>
            </div>
          </div>
        </div>
      </div>`;

    P._icons();
    P.loadAIInsights();
    P.renderRiskScore();
    P.renderCarbonSummary();
  },

  renderCarbonSummary: () => {
    const el = document.getElementById('carbon-summary-value');
    if (!el) return;
    const transactions = (typeof state !== 'undefined' && state.transactions) || [];
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    const thisMonthTx = transactions.filter((tx) => {
      const d = new Date(tx.timestamp);
      return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
    });

    const carbon = thisMonthTx.reduce((acc, tx) => {
      let factor = 0.05;
      const cat = String(tx.category || '').toLowerCase();
      if (cat.includes('transport')) factor = 0.21;
      else if (cat.includes('food')) factor = 0.15;
      else if (cat.includes('shopping')) factor = 0.12;
      return acc + (InsightsPage._num(tx.amount) / 1000) * factor;
    }, 0);

    el.innerText = `${carbon.toFixed(1)} kg CO₂e`;
  },

  renderRiskScore: () => {
    const container = document.getElementById('risk-score-container');
    if (!container) return;

    let anomalies = [];
    try {
      if (typeof aiAnalytics !== 'undefined') {
        const summary = aiAnalytics.getSummary((typeof state !== 'undefined' && state.transactions) || [], (typeof state !== 'undefined' && state.budgets) || {});
        const rawAnomalies = (summary && summary.anomalies) || [];
        const seen = new Set();
        anomalies = rawAnomalies.filter((a) => {
          const key = `${a.merchant || ''}|${a.amount || 0}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      }
    } catch (e) { anomalies = []; }
    const score = Math.min(100, anomalies.length * 25);

    let status = 'An toàn';
    let colorClass = 'text-status-success';
    let bgClass = 'bg-status-success';
    if (score > 60) { status = 'Rủi ro cao'; colorClass = 'text-status-alert'; bgClass = 'bg-status-alert'; }
    else if (score > 30) { status = 'Cần chú ý'; colorClass = 'text-yellow-400'; bgClass = 'bg-yellow-400'; }

    const E = InsightsPage._esc;
    const anomaliesHtml = anomalies.length > 0
      ? anomalies.map((a) => `
        <div class="flex items-center gap-2 text-[11px] text-ai-muted">
          <i data-lucide="alert-circle" class="w-3 h-3 text-status-alert"></i>
          <span class="truncate">${E(a.merchant)}: ${E(typeof formatUtils !== 'undefined' ? formatUtils.currency(a.amount, 'VND') : InsightsPage._vnd(a.amount))}</span>
        </div>`).join('')
      : '<div class="text-[11px] text-ai-muted italic">Không phát hiện giao dịch bất thường</div>';

    container.innerHTML = `
      <div>
        <div class="flex justify-between items-center mb-4">
          <h3 class="font-bold text-white text-[15px]">Chỉ số rủi ro AI</h3>
          <i data-lucide="shield-check" class="w-5 h-5 ${colorClass}"></i>
        </div>
        <div class="flex items-end gap-2 mb-2">
          <span class="text-3xl font-bold text-white">${score}</span>
          <span class="text-[13px] font-bold ${colorClass} mb-1">${status}</span>
        </div>
        <div class="w-full h-1.5 bg-white/10 rounded-full overflow-hidden mb-6">
          <div class="h-full ${bgClass} transition-all duration-1000" style="width: ${score}%"></div>
        </div>
        <div class="space-y-2">
          <div class="text-[10px] font-mono text-ai-muted uppercase tracking-wider mb-1">Phát hiện bất thường</div>
          ${anomaliesHtml}
        </div>
      </div>
      <div class="mt-6 pt-4 border-t border-white/5">
        <p class="text-[11px] text-ai-muted leading-relaxed">Mô hình AI quét các giao dịch có số tiền lớn bất thường hoặc merchant lạ.</p>
      </div>`;
    InsightsPage._icons();
  },

  loadAIInsights: () => {
    const container = document.getElementById('ai-insights-container');
    if (!container) return;

    let insights = [];
    try {
      if (typeof aiAnalytics !== 'undefined') {
        const summary = aiAnalytics.getSummary((typeof state !== 'undefined' && state.transactions) || [], (typeof state !== 'undefined' && state.budgets) || {});
        insights = (summary && summary.insights) || [];
      }
    } catch (e) { insights = []; }

    if (insights.length === 0) {
      container.innerHTML = `
        <div class="p-3 bg-white/5 rounded-xl border border-white/10">
          <div class="text-[12px] text-ai-muted">Chưa có dữ liệu giao dịch để phân tích</div>
        </div>`;
      return;
    }

    container.innerHTML = insights.slice(0, 2).map((insight) => {
      let icon = 'lightbulb';
      let iconColor = 'text-blue-400';
      if (insight.severity === 'warning') { icon = 'alert-circle'; iconColor = 'text-yellow-400'; }
      else if (insight.severity === 'alert') { icon = 'alert-triangle'; iconColor = 'text-red-400'; }
      return `
        <div class="p-3 bg-white/5 rounded-xl border border-white/10 hover:border-white/20 transition-colors">
          <div class="flex gap-2">
            <i data-lucide="${icon}" class="w-4 h-4 ${iconColor} shrink-0 mt-0.5" aria-hidden="true"></i>
            <div class="flex-1 text-[12px] text-white">${InsightsPage._esc(insight.message)}</div>
          </div>
        </div>`;
    }).join('');
    InsightsPage._icons();
  },

  // ---------------------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------------------
  _download: (content, filename, mime) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  _csv: (headers, rows) => {
    const cell = (v) => {
      const s = String(v === undefined || v === null ? '' : v);
      return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return '﻿' + [headers, ...rows].map((r) => r.map(cell).join(',')).join('\n');
  },

  exportData: (format) => {
    const P = InsightsPage;
    const stamp = new Date().toISOString().split('T')[0];
    const hasModal = typeof Modal !== 'undefined' && Modal && typeof Modal.open === 'function';

    if (!format) {
      if (!hasModal) return P.exportData('json');
      Modal.open(`
        <div class="p-8">
          <h3 class="text-white font-bold text-lg mb-1">Xuất báo cáo BI</h3>
          <p class="text-ai-muted text-sm mb-6">Chọn định dạng báo cáo cần tải xuống.</p>
          <div class="space-y-3">
            <button onclick="InsightsPage.exportData('json')" class="w-full flex items-center gap-3 p-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-left transition-all">
              <i data-lucide="file-json" class="w-5 h-5 text-status-highlight"></i><div><div class="text-white font-semibold text-[13px]">Full Analytics Snapshot (JSON)</div><div class="text-ai-muted text-[11px]">KPIs, DQ, forecast, anomalies, segments, insights</div></div>
            </button>
            <button onclick="InsightsPage.exportData('csv')" class="w-full flex items-center gap-3 p-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-left transition-all">
              <i data-lucide="file-spreadsheet" class="w-5 h-5 text-status-success"></i><div><div class="text-white font-semibold text-[13px]">Executive KPI Report (CSV)</div><div class="text-ai-muted text-[11px]">Dòng tiền tháng, danh mục vs ngân sách, phân khúc</div></div>
            </button>
            <button onclick="InsightsPage.exportData('tax')" class="w-full flex items-center gap-3 p-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-left transition-all">
              <i data-lucide="receipt" class="w-5 h-5 text-status-premium"></i><div><div class="text-white font-semibold text-[13px]">Báo cáo giao dịch cá nhân (CSV)</div><div class="text-ai-muted text-[11px]">Dữ liệu sẵn sàng khai thuế từ tài khoản của bạn</div></div>
            </button>
          </div>
          <button onclick="Modal.close()" class="w-full bg-white/5 hover:bg-white/10 text-white py-3 rounded-xl font-bold mt-6 transition-all">ĐÓNG</button>
        </div>`);
      P._icons();
      return;
    }

    try {
      const d = P._data || P._normalize({});
      if (format === 'json') {
        P._download(JSON.stringify({ exported_at: new Date().toISOString(), serving_source: P._source, ...d }, null, 2), `NeoViet360_BI_Snapshot_${stamp}.json`, 'application/json');
      } else if (format === 'csv') {
        const rows = [];
        rows.push(['SECTION', 'KEY', 'VALUE_1', 'VALUE_2', 'VALUE_3', 'VALUE_4']);
        Object.entries(d.summary).forEach(([k, v]) => rows.push(['summary', k, v, '', '', '']));
        rows.push(['data_quality', 'score_pct', d.data_quality.score_pct, `${d.data_quality.passed_checks}/${d.data_quality.total_checks}`, '', '']);
        d.monthly_spending.forEach((m) => rows.push(['monthly_cashflow', m.month, m.total_income, m.total_expense, m.net_cashflow, m.saving_rate_pct]));
        d.category_breakdown.forEach((c) => rows.push(['category_vs_budget', c.category, c.total_amount, c.budget_amount, c.variance_pct, c.status || '']));
        d.fx_breakdown.forEach((f) => rows.push(['fx_breakdown', f.currency, f.tx_count, f.volume_vnd, f.share_pct, '']));
        d.user_segments.segments.forEach((g) => rows.push(['segment', g.name_en || g.name_vi, g.user_count, g.avg_income_vnd, g.avg_expense_vnd, g.avg_saving_rate_pct]));
        d.forecast.model_comparison.forEach((m) => rows.push(['forecast_model', m.model, m.mae, m.rmse, m.mape, m.r2]));
        const [headers, ...body] = rows;
        P._download(P._csv(headers, body), `NeoViet360_BI_Report_${stamp}.csv`, 'text/csv;charset=utf-8');
      } else if (format === 'tax') {
        if (typeof advancedAnalytics === 'undefined') throw new Error('advancedAnalytics unavailable');
        const { headers, rows } = advancedAnalytics.generateTaxExport((typeof state !== 'undefined' && state.transactions) || []);
        advancedAnalytics.exportToCSV(headers, rows, `NeoViet360_Report_${stamp}.csv`);
      }

      if (hasModal) {
        Modal.open(`
          <div class="p-8 text-center">
            <div class="w-16 h-16 rounded-full bg-status-success/20 flex items-center justify-center mx-auto mb-4"><i data-lucide="check" class="w-8 h-8 text-status-success"></i></div>
            <h3 class="text-white font-bold text-lg mb-2">Xuất dữ liệu thành công</h3>
            <p class="text-ai-muted text-sm">Báo cáo đã được tải xuống máy tính của bạn.</p>
            <button onclick="Modal.close()" class="w-full bg-white/5 hover:bg-white/10 text-white py-3 rounded-xl font-bold mt-6 transition-all">ĐÓNG</button>
          </div>`);
        P._icons();
      }
    } catch (e) {
      console.error('[InsightsPage] export failed:', e);
      if (hasModal) Modal.open(`<div class="p-8 text-center"><h3 class="text-white font-bold text-lg mb-2">Xuất dữ liệu thất bại</h3><p class="text-ai-muted text-sm">${P._esc(e.message)}</p><button onclick="Modal.close()" class="w-full bg-white/5 hover:bg-white/10 text-white py-3 rounded-xl font-bold mt-6">ĐÓNG</button></div>`);
    }
  }
};

if (typeof window !== 'undefined') window.InsightsPage = InsightsPage;
