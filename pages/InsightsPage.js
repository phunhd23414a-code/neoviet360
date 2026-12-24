// neoviet360/pages/InsightsPage.js
// Phân tích has two views on one route:
//   the customer's own money (first), from state.transactions, and
//   "Góc nhìn nhân viên": simulated data of 200 users, forecasts, alerts and models.
// The staff view has its own address, #/insights?staff=<tab>, so Back, Forward, reload and a shared link work without a second route.
// Staff data: GET /api/analytics/dashboard → fallback ./data/analytics_snapshot.json
const InsightsPage = {
  _charts: [],
  _data: null,
  _source: null,
  _view: 'mine', // 'mine' | 'staff'
  _tab: 'overview',
  _month: '', // the month on screen in 'mine'; empty is the newest
  _container: null,
  _listening: false,
  _anomalyFilter: { severity: 'ALL', query: '' },
  _anomalyAll: false,

  TABS: [
    ['overview', 'Tổng quan'],
    ['ml', 'Dự báo và bất thường'],
    ['segments', 'Nhóm khách hàng'],
    ['engineering', 'Chất lượng dữ liệu'],
    ['ai_copilot', 'Trợ lý AI']
  ],

  SQL_SUITE: [
    ['00_data_quality_checks.sql', 'Dữ liệu có đủ tin cậy để ra quyết định không?', 'Thiếu, trùng, mất liên kết, độ mới'],
    ['01_monthly_cashflow.sql', 'Thu, chi và phần còn lại của toàn hệ thống thay đổi thế nào theo tháng?'],
    ['02_category_spending.sql', 'Danh mục nào chiếm nhiều chi tiêu nhất và đang tăng nhanh?'],
    ['03_budget_variance.sql', 'Danh mục, người dùng nào vượt ngân sách và vượt bao nhiêu phần trăm?'],
    ['04_saving_rate.sql', 'Tỷ lệ tiết kiệm của từng người dùng theo tháng, ai đang âm?'],
    ['05_recurring_transactions.sql', 'Khoản chi định kỳ như thuê nhà, gói đăng ký chiếm bao nhiêu phần trăm chi tiêu?'],
    ['06_user_lifetime_value.sql', 'Giá trị vòng đời và khối lượng giao dịch của từng khách hàng?'],
    ['07_user_retention.sql', 'Bao nhiêu người còn hoạt động sau 0 đến 5 tháng kể từ khi đăng ký?'],
    ['08_anomaly_candidates.sql', 'Giao dịch nào lệch xa mức thường hoặc phát sinh giờ lạ, cần rà soát?'],
    ['09_income_expense_ratio.sql', 'Tỷ lệ chi trên thu theo người dùng, ai có rủi ro thiếu tiền?'],
    ['10_customer_segments.sql', 'Bộ đặc trưng nào dùng để chia nhóm khách hàng?'],
    ['99_refresh_analytics.sql', 'Làm mới toàn bộ bảng phân tích theo đúng thứ tự phụ thuộc.']
  ],

  // The snapshot is written by the data pipeline, partly in English. These are its fixed terms in Vietnamese.
  TERMS: {
    model: {
      'Last-Month Naive': 'Lấy số tháng trước', '3-Month Moving Average': 'Trung bình 3 tháng',
      'Rule-Based (Z>3 / Late-Night)': 'Luật cố định (Z > 3, giao dịch đêm)',
      'Amount Z-Score Rule (Past-Only)': 'Luật Z-score theo số tiền (chỉ dùng quá khứ)',
      'Isolation Forest (Train-Fit)': 'Isolation Forest (học trên tập huấn luyện)'
    },
    feature: {
      lag_1m_expense: 'Chi tiêu tháng trước', lag_2m_expense: 'Chi tiêu 2 tháng trước', lag_3m_expense: 'Chi tiêu 3 tháng trước',
      rolling_3m_mean_expense: 'Chi tiêu trung bình 3 tháng', rolling_3m_std_expense: 'Độ dao động chi tiêu 3 tháng',
      user_income_monthly: 'Thu nhập hằng tháng', lag_1m_income: 'Thu nhập tháng trước', is_holiday_month: 'Tháng có lễ, Tết',
      month_sin: 'Mùa trong năm (sin)', month_cos: 'Mùa trong năm (cos)'
    },
    topic: {
      'insight-category-concentration': 'Chi tiêu và ngân sách', 'insight-seasonality-weekend': 'Hành vi', 'insight-fx-neobank': 'Đa tiền tệ',
      'insight-segment-risk': 'Nhóm khách hàng', 'insight-forecast-outlook': 'Dự báo', 'insight-anomaly-risk': 'Rủi ro và gian lận'
    },
    check: {
      dq_volume_threshold: 'Đủ số lượng dữ liệu tối thiểu', dq_null_critical_fields: 'Không thiếu giá trị ở cột quan trọng',
      dq_duplicate_tx_id: 'Mã giao dịch không trùng', dq_duplicate_fingerprint: 'Không có giao dịch giống hệt nhau',
      dq_positive_amounts: 'Số tiền luôn lớn hơn 0', dq_no_future_timestamps: 'Không có thời gian trong tương lai',
      dq_valid_category_enum: 'Danh mục nằm trong danh sách cho phép', dq_fx_normalization: 'Loại tiền và quy đổi sang đồng đúng',
      dq_ref_integrity_users: 'Mọi dòng đều gắn với một người dùng có thật', dq_ref_integrity_accounts: 'Tài khoản tồn tại và đúng chủ',
      dq_date_freshness: 'Khoảng thời gian và độ mới'
    },
    dimension: { Completeness: 'Đầy đủ', Uniqueness: 'Không trùng', Validity: 'Hợp lệ', Integrity: 'Toàn vẹn', Timeliness: 'Kịp thời', Accuracy: 'Chính xác', Consistency: 'Nhất quán' },
    level: { CRITICAL: 'bắt buộc', WARNING: 'cảnh báo' },
    job: {
      student: 'Sinh viên', retired: 'Đã nghỉ hưu', unemployed: 'Chưa có việc', 'admin.': 'Hành chính', management: 'Quản lý', technician: 'Kỹ thuật viên',
      services: 'Dịch vụ', 'blue-collar': 'Lao động tay chân', entrepreneur: 'Chủ doanh nghiệp', 'self-employed': 'Tự kinh doanh', housemaid: 'Giúp việc nhà', unknown: 'Không rõ'
    },
    words: [
      // The app has no such offer: do not repeat the claim of free currency conversion.
      [/ 0% phí chuyển đổi FX, tỷ giá ưu đãi/g, ' cho người hay giao dịch ngoại tệ, kèm'], [/ miễn phí chuyển đổi FX tới [\d.,]+ triệu VND\/tháng và/g, ' có'],
      [/ \(FOOD_DINING\)/g, ''], [/ \(step-up 2FA\)/g, ''], [/Tet\/Holiday Smart Pocket/g, 'quỹ dành cho Tết và lễ'],
      [/Premier Multi-Currency/g, 'Premier đa tiền tệ'], [/Multi-Currency/g, 'đa tiền tệ'], [/AI Cashflow Coach/g, 'trợ lý dòng tiền AI'],
      [/Last-Month Naive/g, 'cách lấy số tháng trước'], [/vượt trội baseline/g, 'tốt hơn mốc so sánh'], [/Auto-Invest/g, 'đầu tư tự động'],
      [/Dining\/Shopping/g, 'ăn uống, mua sắm'], [/ gamified/g, ' theo kiểu thử thách'], [/\bRisk Score\b/g, 'điểm rủi ro'], [/\bP@50\b/g, 'Precision@50'],
      [/\bFX\b/g, 'ngoại tệ'], [/\buser\b/g, 'người dùng'], [/ VND/g, ' ₫'], [/ \| /g, ' · '],
      // The simulated times are the users' own local times; the pipeline only labelled them UTC.
      [/(\d{2}:\d{2}) UTC\b/g, '$1']
    ]
  },

  SEVERITY: { HIGH: ['Cao', 'bad'], MEDIUM: ['Vừa', 'warn'], LOW: ['Thấp', 'ok'] },

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  _esc: (v) => UI.esc(v),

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
    return UI.money(Math.round(n));
  },

  _int: (v) => InsightsPage._num(v).toLocaleString('vi-VN'),

  _dec: (v, digits) => InsightsPage._num(v).toLocaleString('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace('-', '−'),

  _pct: (v, digits = 1) => `${InsightsPage._dec(v, digits)}%`,

  // Ratios may come as 0..1 or 0..100
  _ratioPct: (v) => { const n = InsightsPage._num(v); return n <= 1 ? n * 100 : n; },

  _signedPct: (v) => `${InsightsPage._num(v) > 0 ? '+' : ''}${InsightsPage._pct(v)}`,

  /** Whole days from a date of the data to today in Vietnam. */
  _daysSince: (day) => Math.max(0, Math.round((Date.parse(Monthly.day({ timestamp: new Date().toISOString() })) - Date.parse(String(day).slice(0, 10))) / 86400000)),

  /** '2026-06' → 'T6/26', short enough for a chart axis on a phone. */
  _month: (m) => { const [y, n] = String(m).split('-'); return n ? `T${Number(n)}/${y.slice(2)}` : String(m); },

  /** '2025-09-10T02:18:48' → '10/9/2025 02:18', in the time zone of the data. */
  _when: (v) => {
    const [, y, m, d, time] = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(String(v || '')) || [];
    return y ? `${Number(d)}/${Number(m)}/${y}${time ? ` ${time}` : ''}` : '—';
  },

  /** When the pipeline ran, a real UTC time, on a Vietnamese clock. */
  _runAt: (v) => InsightsPage._when(Number.isNaN(Date.parse(v)) ? '' : new Date(Date.parse(v) + 7 * 3600e3).toISOString()),

  _term: (kind, key) => InsightsPage.TERMS[kind][key] || String(key ?? ''),

  /** A sentence from the snapshot: fixed terms in Vietnamese, 18.49% → 18,49% and 1,438 → 1.438. */
  _vi: (text) => InsightsPage.TERMS.words.reduce((t, [from, to]) => t.replace(from, to), String(text ?? ''))
    .replace(/\d[\d.,]*\d/g, (n) => n.replace(/[.,]/g, (c) => (c === '.' ? ',' : '.'))),

  _destroyCharts: () => {
    InsightsPage._charts.forEach((c) => { try { c.destroy(); } catch (e) { /* ignore */ } });
    InsightsPage._charts = [];
  },

  _chart: (id, config) => {
    const el = document.getElementById(id);
    if (!el || typeof Chart === 'undefined') return null;
    try {
      const c = new Chart(el.getContext('2d'), config);
      InsightsPage._charts.push(c);
      return c;
    } catch (e) {
      console.warn('[InsightsPage] chart failed:', id, e);
      return null;
    }
  },

  /** Same options, for a share or a rate instead of money. */
  _percentOptions: (options, axis = 'y') => {
    if (options.scales) options.scales[axis].ticks.callback = (v) => `${v}%`;
    options.plugins.tooltip.callbacks.label = (item) => ` ${item.dataset.label || item.label}: ${InsightsPage._pct(typeof item.parsed === 'object' ? item.parsed[axis] : item.parsed, 2)}`;
    return options;
  },

  _canvas: (id, label, className = '') => `<div class="nv-chart ${className}"><canvas id="${id}" role="img" aria-label="${UI.esc(label)}"></canvas></div>`,

  /** heads: [text, isNumber]. rows: cells as HTML; the first cell names the row. best: index of the row to mark. stack: blocks on phones. */
  _table: (label, heads, rows, { best = -1, stack = false } = {}) => `
    <div class="nv-table-box ${stack ? 'nvi-stack' : 'nvi-wide'}" tabindex="0" role="region" aria-label="${UI.esc(label)}"><table class="nv-table">
      <thead><tr>${heads.map(([text, right]) => `<th scope="col" class="${right ? 'nv-r' : ''}">${UI.esc(text)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((cells, r) => `<tr class="${r === best ? 'nvi-best' : ''}">${cells.map((cell, i) => `<td class="${heads[i][1] ? 'nv-r' : ''}" ${stack && heads[i][0] ? `data-label="${UI.esc(heads[i][0])}"` : ''}>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`,

  _details: (summary, html) => `<details class="nv-details"><summary>${UI.esc(summary)}</summary>${html}</details>`,

  /** [[label, value, note]]: a few figures side by side. */
  _stats: (items) => `<dl class="nvi-stats">${items.filter(Boolean).map(([label, value, note]) => `<div><dt>${UI.esc(label)}</dt><dd>${UI.esc(value)}${note ? `<small>${UI.esc(note)}</small>` : ''}</dd></div>`).join('')}</dl>`,

  /** Rows with a bar whose length compares them with each other: [[name, note, value, size]]. */
  _bars: (items) => {
    const max = Math.max(...items.map((i) => i[3]), 0) || 1;
    return UI.rows(items.map(([name, note, value, size]) => `<div class="nv-row"><span class="nv-row-text"><b>${UI.esc(name)}</b>${note ? `<small>${UI.esc(note)}</small>` : ''}
      <span class="nvi-row-bar" aria-hidden="true"><span style="width:${(size / max) * 100}%"></span></span></span><span class="nv-row-value"><b>${UI.esc(value)}</b></span></div>`));
  },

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
  // The two views
  // ---------------------------------------------------------------------------
  render: (container) => {
    const P = InsightsPage;
    P._container = container;
    P._listen();
    P._readHistory();
    P._draw();
  },

  _readHistory: () => {
    const tab = router.param('staff');
    InsightsPage._view = tab ? 'staff' : 'mine';
    if (tab) InsightsPage._tab = tab;
  },

  _listen: () => {
    if (InsightsPage._listening) return;
    InsightsPage._listening = true;
    const active = () => state.currentPage === 'insights' && router.parse().page === 'insights';
    window.addEventListener('popstate', () => {
      if (!active()) return;
      const before = `${InsightsPage._view}/${InsightsPage._tab}`;
      InsightsPage._readHistory();
      router.moved();
      if (`${InsightsPage._view}/${InsightsPage._tab}` !== before) InsightsPage._draw({ moved: true });
    });
    // "Phân tích" in the menu leads to the customer's own view, also from the staff view (the route is the same, so the router stays put).
    document.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || !e.target.closest?.('[data-go="insights"]')) return;
      if (active() && InsightsPage._view === 'staff') InsightsPage.showMine();
    });
  },

  showStaff: (tab = 'overview') => {
    InsightsPage._view = 'staff';
    InsightsPage._tab = tab;
    window.history.pushState(null, '', `#/insights?staff=${tab}`);
    router.moved();
    InsightsPage._draw({ moved: true });
  },

  showMine: () => {
    if (InsightsPage._view === 'mine') return;
    InsightsPage._view = 'mine';
    window.history.pushState(null, '', '#/insights');
    router.moved();
    InsightsPage._draw({ moved: true });
  },

  _draw: ({ moved = false } = {}) => {
    InsightsPage._destroyCharts();
    if (InsightsPage._view === 'staff') InsightsPage.renderStaff(InsightsPage._container);
    else InsightsPage.renderMine(InsightsPage._container);
    if (!moved) return;
    window.scrollTo(0, 0);
    InsightsPage._focusTitle();
  },

  _focusTitle: () => {
    const title = InsightsPage._container.querySelector('h1');
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  },

  // ---------------------------------------------------------------------------
  // View 1: the customer's own money
  // ---------------------------------------------------------------------------
  /**
   * The given month (the newest one without `month`) against the same days of the month before. Only when that is fair: the month before must be the calendar month
   * before, and the history must reach back to its first day. Otherwise .reason says why not.
   */
  compare: (transactions = [], month = '') => {
    const list = Monthly.list(transactions);
    if (!list.length) return null;
    const chosen = list.findIndex((entry) => entry.month === month);
    const at = chosen < 0 ? list.length - 1 : chosen;
    const newest = at === list.length - 1;
    const now = { ...list[at], previous: list[at - 1] || null, newest };
    const [y, m] = now.month.split('-').map(Number);
    const key = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    const name = Monthly.name(key);
    const first = transactions.map((tx) => Monthly.day(tx)).filter(Boolean).sort()[0];
    if (first > `${key}-01`) return { now, reason: `Chưa so được với ${name} vì lịch sử giao dịch bắt đầu từ ${Monthly.dayName(first)}.` };
    if (now.previous?.month !== key) return { now, reason: `Không có giao dịch nào trong ${name} để so sánh.` };
    const whole = !newest || now.days === new Date(Date.UTC(y, m, 0)).getUTCDate();
    const same = now.previous.transactions.filter((tx) => whole || Number(Monthly.day(tx).slice(8)) <= now.days);
    const before = same.filter((tx) => Monthly.isSpending(tx)).reduce((sum, tx) => sum + tx.amount, 0);
    return { now, name, same, before, diff: now.spent - before, period: whole ? `Cả ${name}` : `${now.days} ngày đầu ${name}` };
  },

  _compareText: (c) => {
    if (c.reason) return UI.esc(c.reason);
    const change = c.diff === 0 ? 'Tháng này bằng đúng mức đó.' : `${c.now.newest ? 'Tháng này' : 'Tháng đang xem'} <b>${c.diff > 0 ? 'nhiều hơn' : 'ít hơn'} <span class="nv-num">${UI.money(Math.abs(c.diff))}</span></b>.`;
    return `${c.period} bạn chi <span class="nv-num">${UI.money(c.before)}</span>. ${change}`;
  },

  renderMine: (container) => {
    const P = InsightsPage;
    const transactions = state.transactions || [];
    const c = P.compare(transactions, P._month);
    const months = Monthly.list(transactions).reverse();
    const head = UI.pageHead({
      title: 'Phân tích chi tiêu',
      simulated: true,
      actions: `
        ${UI.button('Góc nhìn nhân viên', { icon: 'arrow-up-right', attrs: 'data-insights-open="staff"' })}
        ${months.length ? `<div class="nv-pills">${UI.field({ id: 'insights-month', type: 'select', label: 'Tháng', icon: 'calendar', value: c.now.month, options: months.map((m) => [m.month, ActivityPage.capital(m.name)]) })}</div>` : ''}`
    });

    const spending = c ? P._mySpending(c) : (state.loadError?.transactions
      ? UI.problem('Chưa tải được giao dịch.', { retryId: 'insights-retry' })
      : UI.empty('Chưa có giao dịch để phân tích', { text: 'Sau giao dịch đầu tiên, bạn sẽ thấy tiền của mình đi đâu ở đây.', icon: 'chart-pie', action: UI.button('Chuyển tiền', { kind: 'main', go: 'transfer' }) }));

    container.innerHTML = UI.page(`${head}${spending}
      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'Tài sản ròng', body: '<div id="insights-networth"></div>' })}
        <section class="nv-section" id="risk-score-container" aria-label="Khoản chi bất thường"></section>
      </div>
      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'Công cụ khác', body: UI.rows([
          UI.row({ icon: 'lightbulb', title: 'AI Coach', note: 'Gợi ý từ chi tiêu của bạn', tap: true, end: UI.icon('chevron-right'), attrs: 'data-do="coach" aria-label="Mở AI Financial Coach"' }),
          UI.row({ icon: 'leaf', title: 'Dấu chân carbon', note: 'Ước tính từ chi tiêu', go: 'carbon', end: `<span id="carbon-summary-value" class="nv-num"></span>${UI.icon('chevron-right')}` }),
          UI.row({ icon: 'trending-up', title: 'Đầu tư', note: 'Cổ phiếu và tiền mã hóa theo giá thị trường', go: 'invest' }),
          UI.row({ icon: 'store', title: 'Hệ sinh thái', note: 'Sản phẩm mẫu và dịch vụ khác', go: 'marketplace' })
        ].filter(Boolean)) })}
        <div id="insights-markets">
          ${UI.section({ title: 'Tỷ giá ngoại tệ', actions: UI.link('fx-exchange', `Đổi ngoại tệ${UI.icon('arrow-up-right')}`, 'nv-more-link', 'aria-label="Đổi ngoại tệ: chuyển đổi ngoại tệ"'), body: `<div id="insights-fx">${UI.loading(3)}</div>` })}
          ${UI.section({ title: 'Tiền mã hóa', actions: UI.link('crypto', `Xem thị trường${UI.icon('arrow-up-right')}`, 'nv-more-link', 'aria-label="Xem thị trường tiền mã hóa"'), body: `<div id="insights-crypto">${UI.loading(3)}</div>` })}
        </div>
      </div>`);

    P._bindMine(container, c);
    if (c) P._drawMonths(Monthly.list(transactions), transactions);
    P.loadAIInsights();
    P.renderRiskScore();
    P.renderCarbonSummary();
    P._renderNetWorth();
    P._renderMarkets();
  },

  _mySpending: (c) => {
    const { now } = c;
    const label = Monthly.name(now.month);
    const largest = now.transactions.filter((tx) => Monthly.isSpending(tx)).sort((a, b) => b.amount - a.amount).slice(0, 4);
    const { categories } = now;
    const shares = categories.length > 6
      ? [...categories.slice(0, 5).map((cat) => [cat.label, cat.share]), ['Các nhóm còn lại', categories.slice(5).reduce((sum, cat) => sum + cat.share, 0)]]
      : categories.map((cat) => [cat.label, cat.share]);
    return `
      <section class="nv-mint nvi-figure" aria-labelledby="insights-spent">
        <div>
          <h2 id="insights-spent">${now.newest ? `Đã chi đến ${Monthly.dayName(now.lastDay)}` : `Đã chi trong ${label}`}</h2>
          ${UI.amount(now.spent, { size: 'lg' })}
          <p>${InsightsPage._compareText(c)}</p>
        </div>
        <div><h2>Thu nhập</h2>${UI.amount(now.income, { size: 'md' })}</div>
        <div><h2>Còn lại</h2>${UI.amount(now.net, { size: 'md' })}</div>
      </section>
      <div class="nv-split nv-split-even nvi-cols">
        ${UI.section({
          title: 'Tiền đi đâu', actions: UI.link('spending', `Ngân sách${UI.icon('arrow-up-right')}`, 'nv-more-link', 'aria-label="Ngân sách: xem phân tích chi tiêu chi tiết"'),
          body: categories.length ? UI.rows(categories.map((cat, i) => `<button type="button" class="nv-row nvi-share" data-category="${UI.esc(cat.label)}"
              aria-label="${UI.esc(cat.label)}: ${UI.money(cat.amount)}, ${UI.percent(cat.share)} chi tiêu, ${cat.count} giao dịch. Xem các giao dịch này">
              <span class="nv-ring">${UI.icon(cat.icon)}</span>
              <span class="nv-row-text"><b>${UI.esc(cat.label)}</b></span>
              ${UI.tone(Math.min(i, shares.length - 1))}<span class="nv-num">${UI.money(cat.amount)}</span><span class="nv-num">${UI.percent(cat.share)}</span></button>`))
            : UI.empty('Tháng này chưa chi khoản nào', { icon: 'receipt-text' })
        })}
        ${UI.section({
          title: 'Tỷ trọng chi tiêu',
          body: categories.length ? `<div class="nvi-donut">${UI.donut(shares, { label: `Tỷ trọng chi tiêu ${label}`, center: `${categories.length} nhóm chi tiêu` })}
            <p>${UI.esc(categories[0].label)} là khoản chi lớn nhất ${label}.</p>
            ${UI.link('chatbot', `Hỏi NeoViet AI${UI.icon('arrow-up-right')}`, 'nv-more-link')}</div>` : UI.empty('Chưa có gì để chia', { icon: 'chart-pie' })
        })}
      </div>
      <div class="nv-btns nvi-reports">
        ${UI.button('Báo cáo tài chính', { kind: 'main', icon: 'file-text', attrs: 'data-insights-open="reports" aria-label="Xem báo cáo tài chính"' })}
        ${UI.button('Xuất CSV', { icon: 'download', attrs: 'data-insights-open="export" aria-label="Xuất CSV: mọi giao dịch"' })}
      </div>
      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'Thu và chi theo tháng', body: '<div id="insights-months"></div>' })}
        <div>
          ${UI.section({ title: ActivityPage.capital(label), body: UI.facts([
            ['Chi trung bình mỗi ngày', UI.money(Math.round(now.perDay))],
            ['Số khoản chi', now.count.toLocaleString('vi-VN')],
            !c.reason && [`Đã chi cả ${c.name}`, UI.money(now.previous.spent)]
          ]) })}
          <div id="ai-insights-container"></div>
        </div>
      </div>
      ${largest.length ? UI.section({ title: `Khoản chi lớn nhất ${label}`, actions: UI.moreLink('activity', 'Xem lịch sử'), body: UI.rows(largest.map((tx) => UI.txRow(tx))) }) : ''}
      <p class="nvi-note">Chỉ tính tiền đồng. Tiền chuyển vào tiết kiệm và mua bán đầu tư không tính là chi tiêu.</p>`;
  },

  _bindMine: (container, c) => {
    const actions = {
      staff: () => InsightsPage.showStaff('overview'),
      export: () => InsightsPage.exportData('tax'),
      reports: () => ReportsModal.open()
    };
    container.querySelectorAll('[data-insights-open]').forEach((el) => el.addEventListener('click', actions[el.dataset.insightsOpen]));
    container.querySelectorAll('[data-category]').forEach((el) => el.addEventListener('click', () => ActivityPage.show({ month: c.now.month, category: el.dataset.category })));
    container.querySelector('#insights-month')?.addEventListener('change', (e) => {
      InsightsPage._month = e.target.value;
      InsightsPage._draw();
      document.getElementById('insights-month').focus({ preventScroll: true });
    });
    container.querySelector('#insights-retry')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Đang tải…';
      if (state.isLiveSession()) await Promise.all([state.refreshAccounts(), state.reloadTransactions()]);
      else await state.initData();
      if (state.currentPage === 'insights') InsightsPage._draw();
    });
  },

  _drawMonths: (all, transactions) => {
    const months = all.slice(-12);
    const first = transactions.map((tx) => Monthly.day(tx)).filter(Boolean).sort()[0];
    // A month that is not whole says so on the axis and in the table.
    const part = (m) => (m === all.at(-1) ? `đến ${Monthly.dayName(m.lastDay).replace('ngày ', '')}` : first > `${m.month}-01` && first.startsWith(m.month) ? `từ ${Monthly.dayName(first).replace('ngày ', '')}` : '');
    document.getElementById('insights-months').innerHTML = `
      ${InsightsPage._canvas('ins-my-months', `Biểu đồ cột thu nhập và chi tiêu ${months.length} tháng. Số liệu có trong bảng ngay dưới.`)}
      ${InsightsPage._details('Xem bằng số', InsightsPage._table('Thu và chi theo tháng', [['Tháng'], ['Thu nhập', 1], ['Chi tiêu', 1]],
        months.map((m) => [`${m.name.replace('tháng ', '')}${part(m) ? ` <span class="nv-muted">(${part(m)})</span>` : ''}`, UI.money(m.income), UI.money(m.spent)])))}`;
    InsightsPage._chart('ins-my-months', {
      type: 'bar',
      data: {
        labels: months.map((m) => (part(m) ? [InsightsPage._month(m.month), part(m)] : InsightsPage._month(m.month))),
        datasets: [ChartTheme.bar('Thu nhập', months.map((m) => m.income)), ChartTheme.bar('Chi tiêu', months.map((m) => m.spent), { n: 2 })]
      },
      options: ChartTheme.options({ legend: true })
    });
  },

  /** VND accounts only: dollars and euros are listed next to the total, never added to it. */
  _renderNetWorth: async () => {
    const box = document.getElementById('insights-networth');
    const accounts = state.accounts || [];
    const vnd = accounts.filter((a) => (a.currency || 'VND') === 'VND');
    const foreign = accounts.filter((a) => (a.currency || 'VND') !== 'VND');
    if (!accounts.length) {
      box.innerHTML = UI.empty(state.loadError?.accounts ? 'Chưa tải được tài khoản' : 'Chưa có tài khoản nào', { icon: 'wallet' });
      return;
    }
    const live = state.isLiveSession();
    if (live) box.innerHTML = UI.loading(3);
    const [{ netWorth, totalAssets, totalLiabilities }, invested] = await Promise.all([
      advancedAnalytics.calculateNetWorth(vnd, []),
      live ? api.invest.portfolio().catch(() => null) : null
    ]);
    if (!box.isConnected) return;
    const holdings = invested?.value || 0;
    const hidden = DashboardPage.hidden();
    const money = (v, currency) => (hidden ? DashboardPage.MASK : UI.money(v, currency));
    box.innerHTML = `
      <p class="nvi-line">${hidden ? `<span class="nv-amount nv-amount-md" aria-label="Số dư đang ẩn">${DashboardPage.MASK}</span>` : UI.amount(netWorth + holdings, { size: 'md' })} ${UI.simulated()}</p>
      ${UI.facts([
        ['Tổng tài sản', money(totalAssets + holdings)],
        holdings > 0 && ['Trong đó cổ phiếu và tiền mã hóa', money(holdings)],
        live && !invested && ['Cổ phiếu và tiền mã hóa', 'Chưa tải được, chưa tính vào tổng'],
        invested?.unpriced.length > 0 && ['Chưa có giá, chưa tính vào tổng', invested.unpriced.join(', ')],
        ['Tổng nợ', money(totalLiabilities)],
        foreign.length && ['Ngoại tệ (ngoài tổng)', foreign.map((a) => money(a.balance, a.currency)).join(', ')]
      ])}`;
  },

  _renderMarkets: async () => {
    const [fx, crypto] = await Promise.all([Market.fx(), Invest.market('CRYPTO').catch(() => null)]);
    const fxBox = document.getElementById('insights-fx');
    const cryptoBox = document.getElementById('insights-crypto');
    if (!fxBox || !cryptoBox) return; // the customer has moved on
    const rates = Object.entries(fx?.rates || {}).slice(0, 3);
    fxBox.innerHTML = rates.length
      ? `${UI.rows(rates.map(([code, r]) => UI.row({ title: code, value: UI.rate(1 / r), valueNote: `cho 1 ${code}` })))}
        <p class="nvi-note">${UI.esc(Market.origin(fx, 'Tỷ giá'))}</p>`
      : UI.empty('Chưa tải được tỷ giá', { icon: 'globe' });
    const coins = (crypto?.quotes || []).slice(0, 3);
    cryptoBox.innerHTML = coins.length
      ? `${UI.rows(coins.map((coin) => UI.row({ title: coin.name, note: Invest.usd(coin.priceUsd), value: Invest.price(coin.price), valueNote: Invest.moved(coin.change1d), go: `crypto?ma=${coin.symbol}` })))}<p class="nvi-note">Nguồn ${UI.esc(Invest.SOURCES[crypto.source] || crypto.source)}, cập nhật ${Invest.time(crypto.fetchedAt)}.</p>`
      : UI.empty('Chưa tải được giá tiền mã hóa', { icon: 'coins' });
  },

  renderCarbonSummary: () => {
    const el = document.getElementById('carbon-summary-value');
    const estimate = CarbonPage.estimate(state.transactions || []);
    if (el && estimate) el.textContent = `${InsightsPage._dec(estimate.total, 1)} kg CO₂e`;
  },

  renderRiskScore: () => {
    const container = document.getElementById('risk-score-container');
    if (!container) return;
    let anomalies = [];
    // Real spending only: moving money into the customer's own savings is not a risk, and foreign amounts would skew the usual amount.
    const spending = (state.transactions || []).filter((tx) => Monthly.isSpending(tx));
    try {
      anomalies = aiAnalytics.detectAnomalies(spending);
    } catch (e) { anomalies = []; }
    const score = Math.min(100, anomalies.length * 25);
    const [label, tone] = score > 60 ? ['Rủi ro cao', 'bad'] : score > 30 ? ['Cần chú ý', 'warn'] : ['An toàn', 'ok'];

    container.innerHTML = `
      <div class="nv-section-head"><h2>Chỉ số rủi ro</h2>${UI.status(label, tone)}
        <p>Tính trên 30 ngày qua. Cộng 25 điểm cho mỗi khoản gấp 3 lần mức bạn thường trả ở nơi đó hoặc trong danh mục đó, và cho nhiều khoản lớn trong một giờ. Hóa đơn chỉ so với chính nhà cung cấp đó.</p></div>
      <p><span class="nv-amount nv-amount-md">${score}</span> <span class="nv-muted">trên 100</span></p>
      ${anomalies.length
        ? UI.rows(anomalies.map((a) => UI.row({ icon: 'circle-alert', title: a.merchant || 'Nhiều giao dịch trong một giờ', note: `${UI.when(a)}${a.usual ? ` · thường khoảng ${UI.money(Math.round(a.usual))}` : ''}`, value: UI.money(a.amount) })))
        : UI.empty('Không có khoản nào bất thường', { icon: 'shield-check' })}`;
  },

  /** What stands out this month, from the same rules as AI Coach. */
  loadAIInsights: () => {
    const container = document.getElementById('ai-insights-container');
    const month = Monthly.latest(state.transactions || []);
    if (!container || !month) return;
    const rows = AICoachModal.insights(month).filter((row) => !row.includes('data-go="insights"')); // the comparison is already at the top
    container.innerHTML = rows.length ? UI.section({ title: 'Đáng chú ý', body: UI.rows(rows) }) : '';
  },

  // ---------------------------------------------------------------------------
  // View 2: Góc nhìn nhân viên
  // ---------------------------------------------------------------------------
  renderStaff: async (container) => {
    const P = InsightsPage;
    const E = P._esc;
    if (!P.TABS.some(([id]) => id === P._tab)) P._tab = 'overview';

    const frame = (note, body, actions = '') => UI.page(`
      <div class="nvi-crumb"><button type="button" class="nv-more-link" data-insights-view="mine">${UI.icon('chevron-left')}Về phân tích của tôi</button></div>
      ${UI.pageHead({ title: 'Góc nhìn nhân viên', note, actions: `${UI.simulated('Dữ liệu mô phỏng')}${actions}` })}
      ${body}`);
    const bind = () => container.querySelector('[data-insights-view="mine"]').addEventListener('click', P.showMine);

    const loading = !P._data;
    if (loading) {
      container.innerHTML = frame('Số liệu toàn hệ thống dành cho nhân viên phân tích, không phải dữ liệu của bạn.', UI.loading(5, 'Đang tải số liệu…'));
      bind();
      let d = null;
      try { d = await P.loadData(); } catch (e) { console.warn('[InsightsPage] load failed:', e); }
      if (P._source !== 'unavailable') P._data = d;
      if (state.currentPage !== 'insights' || P._view !== 'staff' || !container.querySelector('[data-insights-view]')) return; // left while loading
    }

    const d = P._data;
    if (!d) {
      container.innerHTML = frame('Số liệu toàn hệ thống dành cho nhân viên phân tích, không phải dữ liệu của bạn.', UI.problem('Chưa tải được số liệu.', { retryId: 'insights-staff-retry' }));
      bind();
      container.querySelector('#insights-staff-retry').addEventListener('click', () => P.renderStaff(container));
      return;
    }

    const source = {
      postgres_analytics_plus_snapshot: 'cơ sở dữ liệu và bản chụp',
      star_schema_snapshot: 'bản chụp qua máy chủ',
      static_snapshot: 'bản chụp có sẵn trong ứng dụng'
    }[P._source] || P._source;
    const scale = `Số liệu của ${P._int(d.row_counts.users)} người dùng mô phỏng, ${P._int(d.row_counts.transactions || d.summary.total_transactions)} giao dịch. Không phải dữ liệu của bạn.`;

    container.innerHTML = frame(scale, `
      ${UI.tabs({ label: 'Nội dung', items: P.TABS, active: P._tab, attr: 'data-insights-tab' })}
      <p class="nvi-source"><span>Nguồn: ${E(source)}</span><span>Kiểm tra dữ liệu đạt ${P._pct(d.data_quality.score_pct)}</span>
        ${d.dataset_version ? `<span>Phiên bản: ${E(d.dataset_version)}</span>` : ''}${d.generated_at ? `<span>Cập nhật: ${P._runAt(d.generated_at)}</span>` : ''}</p>
      <div id="insights-tab-content"></div>`,
    UI.button('Xuất báo cáo', { icon: 'download', attrs: 'data-insights-open="export"' }));
    bind();
    container.querySelector('[data-insights-open="export"]').addEventListener('click', () => P.exportData());
    container.querySelectorAll('[data-insights-tab]').forEach((b) => b.addEventListener('click', () => P.switchTab(b.dataset.insightsTab)));
    UI.setTab(container.querySelector(`[data-insights-tab="${P._tab}"]`)); // a link may open a tab that is off to the side on a phone
    if (loading && document.activeElement === document.body) P._focusTitle(); // drawing the result dropped the focus
    P._renderTab();
  },

  /** Opens a staff tab from anywhere. 'markets' now lives in the customer's own view. */
  switchTab: (tab) => {
    const P = InsightsPage;
    if (tab === 'markets') {
      P.showMine();
      document.getElementById('insights-markets')?.scrollIntoView({ block: 'center' });
      return;
    }
    const valid = P.TABS.some(([id]) => id === tab) ? tab : 'overview';
    if (P._view !== 'staff') {
      P.showStaff(valid);
      return;
    }
    P._tab = valid;
    window.history.replaceState(null, '', `#/insights?staff=${valid}`); // Back leaves the staff view in one step
    router.moved();
    const button = document.querySelector(`[data-insights-tab="${valid}"]`);
    if (button) UI.setTab(button);
    P._renderTab();
  },

  _renderTab: () => {
    const P = InsightsPage;
    const el = document.getElementById('insights-tab-content');
    if (!el || !P._data) return;
    P._destroyCharts();
    try {
      ({ overview: P.renderOverview, ml: P.renderML, segments: P.renderSegments, engineering: P.renderEngineering, ai_copilot: (box, d) => { box.innerHTML = '<div class="nv-section"></div>'; AiCopilotPanel.render(box.firstChild, d); } })[P._tab](el, P._data);
    } catch (e) {
      console.error('[InsightsPage] tab render failed:', e);
      el.innerHTML = UI.problem('Không hiển thị được mục này.');
    }
  },

  // ---------------------------------------------------------------------------
  // Staff tab: Tổng quan
  // ---------------------------------------------------------------------------
  renderOverview: (el, d) => {
    const P = InsightsPage;
    const s = d.summary;
    const months = d.monthly_spending;
    const cats = d.category_breakdown.slice().sort((a, b) => b.total_amount - a.total_amount);
    const catName = (c) => c.label_vi || c.label_en || c.category;
    const statuses = { OVER_BUDGET: ['Vượt ngân sách', 'bad'], NEAR_LIMIT: ['Sát ngưỡng', 'warn'], ON_TRACK: ['Trong ngân sách', 'ok'] };
    const fx = d.fx_breakdown;

    el.innerHTML = `
      ${UI.section({ title: 'Toàn hệ thống', body: P._stats([
        ['Tổng thu nhập', P._vnd(s.total_income_vnd), `${months.length || P._num(d.row_counts.months)} tháng, ${P._int(s.active_users)} người dùng`],
        ['Tổng chi tiêu', P._vnd(s.total_expense_vnd), `${P._int(s.total_transactions)} giao dịch`],
        ['Thu trừ chi', P._vnd(s.net_cashflow_vnd), `Tỷ lệ tiết kiệm trung bình ${P._pct(s.avg_saving_rate_pct)}`],
        ['Giao dịch ngoại tệ', P._pct(s.fx_volume_pct, 2), `${fx.length} loại tiền`],
        ['Người dùng vượt ngân sách', P._pct(s.budget_overrun_users_pct)]
      ]) })}

      ${UI.section({ title: 'Thu, chi và tỷ lệ tiết kiệm theo tháng', note: `${months.length} tháng, tổng của mọi người dùng.`, body: months.length ? `
        ${P._canvas('ins-cashflow-chart', `Biểu đồ cột thu nhập và chi tiêu ${months.length} tháng. Số liệu có trong bảng ngay dưới.`)}
        <h3 class="nv-h3" style="margin-top:22px">Tỷ lệ tiết kiệm</h3>
        ${P._canvas('ins-saving-chart', `Biểu đồ đường tỷ lệ tiết kiệm ${months.length} tháng, thấp nhất ${P._pct(Math.min(...months.map((m) => m.saving_rate_pct)))}, cao nhất ${P._pct(Math.max(...months.map((m) => m.saving_rate_pct)))}`, 'nvi-chart-low')}
        ${P._details('Xem bằng số', P._table('Thu, chi và tỷ lệ tiết kiệm theo tháng', [['Tháng'], ['Thu nhập', 1], ['Chi tiêu', 1], ['Thu trừ chi', 1], ['Tỷ lệ tiết kiệm', 1]],
          months.map((m) => [P._month(m.month), P._vnd(m.total_income), P._vnd(m.total_expense), P._vnd(m.net_cashflow), P._pct(m.saving_rate_pct)])))}` : UI.empty('Chưa có dữ liệu') })}

      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'Chi tiêu so với ngân sách', note: `${cats.length} danh mục, cộng ${months.length} tháng.`, body: cats.length ? `
          ${P._canvas('ins-category-chart', `Biểu đồ thanh thực chi và ngân sách của ${cats.length} danh mục. Số liệu có trong bảng ngay dưới.`, 'nvi-chart-tall')}
          ${P._table('Chi tiêu so với ngân sách', [['Danh mục'], ['Thực chi', 1], ['Ngân sách', 1], ['Chênh lệch', 1], ['Trạng thái']], cats.map((c) => {
            const [label, tone] = statuses[String(c.status || '').toUpperCase()] || statuses.ON_TRACK;
            return [UI.esc(catName(c)), P._vnd(c.total_amount), P._vnd(c.budget_amount), P._signedPct(c.variance_pct), UI.status(label, tone)];
          }))}` : UI.empty('Chưa có dữ liệu') })}
        ${UI.section({ title: 'Theo loại tiền', note: 'Khối lượng đã quy đổi sang đồng.', body: fx.length ? `
          ${P._canvas('ins-fx-chart', `Biểu đồ tròn khối lượng theo loại tiền: ${fx.map((f) => `${f.currency} ${P._pct(f.share_pct, 2)}`).join(', ')}`)}
          ${UI.rows(fx.map((f, i) => UI.row({ lead: `<span class="nv-swatch" style="--c:var(--nv-chart-${i < 6 ? i + 1 : 'rest'})"></span>`, title: f.currency, value: P._pct(f.share_pct, 2), valueNote: P._vnd(f.volume_vnd) })))}` : UI.empty('Chưa có dữ liệu') })}
      </div>

      ${UI.section({ title: 'Phát hiện và khuyến nghị', body: d.business_insights.length ? `<div class="nvi-two">${d.business_insights.map((ins) => `<article>
          <p class="nv-small nv-muted">${UI.esc(P.TERMS.topic[ins.id] || P._vi(ins.category || ''))}</p>
          <h3>${UI.esc(P._vi(ins.title))}</h3>
          ${ins.metric_highlight ? `<p><b>${UI.esc(P._vi(ins.metric_highlight))}</b></p>` : ''}
          <p class="nv-muted">${UI.esc(P._vi(ins.finding))}</p>
          ${ins.recommendation ? `<p><b>Khuyến nghị:</b> ${UI.esc(P._vi(ins.recommendation))}</p>` : ''}
        </article>`).join('')}</div>` : UI.empty('Chưa có phát hiện nào') })}`;

    if (months.length) {
      const labels = months.map((m) => P._month(m.month));
      P._chart('ins-cashflow-chart', {
        type: 'bar',
        data: { labels, datasets: [ChartTheme.bar('Thu nhập', months.map((m) => m.total_income)), ChartTheme.bar('Chi tiêu', months.map((m) => m.total_expense), { n: 2 })] },
        options: ChartTheme.options({ legend: true })
      });
      P._chart('ins-saving-chart', {
        type: 'line',
        data: { labels, datasets: [ChartTheme.line('Tỷ lệ tiết kiệm', months.map((m) => m.saving_rate_pct), { n: 3 })] },
        options: P._percentOptions(ChartTheme.options({ money: false }))
      });
    }
    if (cats.length) {
      const options = ChartTheme.options({ horizontal: true, legend: true });
      options.scales.y.ticks.autoSkip = false;
      P._chart('ins-category-chart', {
        type: 'bar',
        data: { labels: cats.map(catName), datasets: [ChartTheme.bar('Thực chi', cats.map((c) => c.total_amount)), ChartTheme.bar('Ngân sách', cats.map((c) => c.budget_amount), { n: 'rest' })] },
        options
      });
    }
    if (fx.length) {
      P._chart('ins-fx-chart', {
        type: 'doughnut',
        data: { labels: fx.map((f) => f.currency), datasets: [ChartTheme.doughnut(fx.map((f) => P._num(f.share_pct)))] },
        options: P._percentOptions(ChartTheme.options({ axes: false, money: false, extra: { cutout: '64%' } }))
      });
    }
  },

  // ---------------------------------------------------------------------------
  // Staff tab: Dự báo và bất thường
  // ---------------------------------------------------------------------------
  renderML: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const fc = d.forecast;
    const an = d.anomalies;
    const as = an.summary;
    const levels = P._levels(an.top_alerts);
    if (!levels.includes(P._anomalyFilter.severity)) P._anomalyFilter.severity = 'ALL';
    const series = fc.history_and_forecast;
    const best = fc.best_model || (fc.model_comparison.slice().sort((a, b) => a.mae - b.mae)[0] || {}).model || '—';
    const bestRow = fc.model_comparison.find((m) => m.model === best) || {};
    const next = series.filter((p) => p.is_forecast);
    const feats = fc.feature_importance.slice().sort((a, b) => b.importance - a.importance).slice(0, 10);
    const kind = (m) => (String(m.type || '').toLowerCase() === 'baseline' ? 'Mốc so sánh' : 'Học máy');
    const name = (m) => P._term('model', m.model);
    const pct = (v) => P._pct(P._ratioPct(v));
    const value = (v) => (v === null || v === undefined ? '—' : P._vnd(v));

    el.innerHTML = `
      ${UI.section({ title: 'Dự báo chi tiêu', body: `${P._stats([
        ['Mô hình tốt nhất', best],
        ['Sai số so với lấy số tháng trước', fc.mae_improvement_vs_naive_pct !== undefined ? `−${P._pct(fc.mae_improvement_vs_naive_pct)}` : '—', 'theo MAE'],
        ['Sai số phần trăm (MAPE)', P._pct(bestRow.mape), `R² ${P._dec(bestRow.r2, 2)}`],
        [`Dự báo ${P._num(fc.horizon_months, next.length)} tháng tới`, next.length ? P._vnd(next.reduce((a, p) => a + P._num(p.predicted), 0)) : '—', 'tổng chi tiêu mọi người dùng']
      ])}
      ${fc.train_period ? `<p class="nvi-note">Học trên ${E(String(fc.train_period).replace(' to ', ' đến '))} (${P._int(fc.train_rows)} dòng), kiểm tra trên ${E(String(fc.test_period || '—').replace(' to ', ' đến '))} (${P._int(fc.test_rows)} dòng). Chia theo thời gian, mô hình không thấy trước dữ liệu kiểm tra.</p>` : ''}` })}

      ${UI.section({ title: 'Chi tiêu thực tế và dự báo', note: 'Tổng của mọi người dùng theo tháng. Vùng mờ là khoảng dự báo.', body: series.length ? `
        ${P._canvas('ins-forecast-chart', `Biểu đồ đường chi tiêu thực tế và dự báo ${series.length} tháng. Số liệu có trong bảng ngay dưới.`)}
        ${P._details('Xem bằng số', P._table('Chi tiêu thực tế và dự báo', [['Tháng'], ['Thực tế', 1], ['Dự báo', 1], ['Khoảng dự báo', 1]],
          series.map((p) => [P._month(p.month), value(p.actual), value(p.predicted), p.lower_bound === null || p.lower_bound === undefined ? '—' : `${value(p.lower_bound)} – ${value(p.upper_bound)}`])))}` : UI.empty('Chưa có dữ liệu') })}

      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'So sánh mô hình dự báo', note: 'Đo trên giai đoạn kiểm tra. MAE, RMSE, MAPE càng thấp càng tốt; R² càng gần 1 càng tốt.', body: fc.model_comparison.length
          ? P._table('So sánh mô hình dự báo', [['Mô hình'], ['Loại'], ['MAE', 1], ['RMSE', 1], ['MAPE', 1], ['R²', 1]],
            fc.model_comparison.map((m) => [`${E(name(m))}${m.model === best ? ` ${UI.status('Tốt nhất', 'ok')}` : ''}`, kind(m), P._vnd(m.mae), P._vnd(m.rmse), P._pct(m.mape, 2), P._dec(m.r2, 3)]),
            { best: fc.model_comparison.findIndex((m) => m.model === best) })
          : UI.empty('Chưa có dữ liệu') })}
        ${UI.section({ title: 'Yếu tố ảnh hưởng nhiều nhất', note: 'Mức đóng góp vào dự báo.', body: feats.length ? P._bars(feats.map((f) => [P._term('feature', f.feature), '', P._pct(f.importance * 100), f.importance])) : UI.empty('Chưa có dữ liệu') })}
      </div>

      ${UI.section({ title: 'Giao dịch bất thường', note: `${P._int(as.total_flagged)} giao dịch bị gắn cờ, ${P._int(as.high_risk_count)} rủi ro cao${as.total_evaluated_expense_tx ? `, trên ${P._int(as.total_evaluated_expense_tx)} giao dịch chi` : ''}. Nhãn đúng sai sinh từ luật tổng hợp, không phải do người xác nhận.`, body: `
        ${P._stats([
          ['Độ chính xác (Precision)', pct(as.precision), 'cờ đúng trên tổng số cờ'],
          ['Độ bao phủ (Recall)', pct(as.recall), 'bất thường được tìm ra'],
          ['Điểm F1', pct(as.f1), 'cân bằng hai số trên'],
          ['Precision@50', pct(as.precision_at_50), '50 cảnh báo cao nhất']
        ])}
        ${an.model_comparison.length ? P._table('So sánh cách phát hiện bất thường', [['Cách phát hiện'], ['Bị gắn cờ', 1], ['Precision', 1], ['Recall', 1], ['F1', 1]],
          an.model_comparison.map((m) => [E(name(m)), m.flagged_count !== undefined ? P._int(m.flagged_count) : '—', pct(m.precision), pct(m.recall), pct(m.f1)])) : ''}` })}

      ${UI.section({ title: 'Cảnh báo cần xem', note: 'Giao dịch của người dùng mô phỏng, thời gian theo giờ địa phương của họ.', body: `
        <div class="nvi-tools">
          ${UI.field({ id: 'ins-anomaly-search', type: 'search', label: 'Tìm cảnh báo', icon: 'search', placeholder: 'Người dùng, danh mục, loại tiền', value: P._anomalyFilter.query, attrs: 'autocomplete="off"' })}
          ${levels.length > 1 ? UI.tabs({ label: 'Lọc mức độ', items: [['ALL', 'Tất cả'], ...levels.map((k) => [k, P.SEVERITY[k][0]])], active: P._anomalyFilter.severity, attr: 'data-sev' }) : ''}
        </div>
        <p id="ins-anomaly-count" class="nv-small nv-muted" role="status"></p>
        <div id="ins-anomaly-body"></div>` })}

      ${P._sparkov(d)}`;

    el.querySelector('#ins-anomaly-search').addEventListener('input', (e) => P.filterAnomalies(null, e.target.value));
    el.querySelectorAll('[data-sev]').forEach((b) => b.addEventListener('click', () => P.filterAnomalies(b.dataset.sev)));
    P.filterAnomalies();
    if (series.length) P._forecastChart(series, best);
  },

  _forecastChart: (series, best) => {
    const P = InsightsPage;
    const pick = (key) => series.map((p) => (p[key] === null || p[key] === undefined ? null : P._num(p[key])));
    const actual = pick('actual');
    const predicted = pick('predicted');
    // Bridge the last actual point into the forecast line for visual continuity.
    const first = series.findIndex((p) => p.is_forecast);
    if (first > 0 && predicted[first - 1] === null && actual[first - 1] !== null) predicted[first - 1] = actual[first - 1];
    const edge = { type: 'line', borderColor: 'transparent', pointRadius: 0, pointHoverRadius: 0 };
    const options = ChartTheme.options({ legend: true });
    const isEdge = (label) => label === 'Khoảng dự báo' || label === 'Cận dưới';
    options.plugins.legend.labels = { filter: (item) => item.text !== 'Cận dưới' };
    options.plugins.tooltip.filter = (item) => item.parsed.y !== null && !isEdge(item.dataset.label);
    P._chart('ins-forecast-chart', {
      type: 'line',
      data: {
        labels: series.map((p) => P._month(p.month)),
        datasets: [
          ChartTheme.line('Thực tế', actual),
          ChartTheme.line(`Dự báo (${best})`, predicted, { n: 3, dashed: true }),
          { ...edge, label: 'Khoảng dự báo', data: pick('upper_bound'), backgroundColor: ChartTheme.soft(ChartTheme.color(3), 0.2), fill: '+1' },
          { ...edge, label: 'Cận dưới', data: pick('lower_bound'), backgroundColor: 'transparent', fill: false }
        ]
      },
      options
    });
  },

  _sparkov: (d) => {
    const P = InsightsPage;
    const E = P._esc;
    const cf = d.card_fraud_sparkov && typeof d.card_fraud_sparkov === 'object' ? d.card_fraud_sparkov : null;
    const m = cf ? P._obj(cf.test_metrics) : {};
    const splits = cf ? P._obj(cf.splits) : {};
    const cv = cf ? P._obj(cf.account_disjoint_cv) : {};
    const budget = P._num(m.daily_alert_budget, 25);
    const rows = cf ? P._arr(cf.model_comparison_test) : [];
    const pct = (v) => P._pct(P._ratioPct(v));
    const split = (label, part) => { const x = P._obj(part); return [label, `${P._when(String(x.min_ts || '').slice(0, 10))} đến ${P._when(String(x.max_ts || '').slice(0, 10))}, ${P._int(x.rows)} dòng, ${P._int(x.frauds)} gian lận`]; };

    return UI.section({
      title: 'Mô hình gian lận thẻ (dữ liệu mô phỏng Sparkov)',
      actions: `<span>${UI.simulated('Mô phỏng, thẻ Mỹ')} ${UI.status(`Giấy phép ${cf?.dataset?.license || 'CC0-1.0'}`)}</span>`,
      body: `${UI.notice('Các chỉ số này đo trên giao dịch thẻ tín dụng Mỹ mô phỏng, không phải dữ liệu ngân hàng Việt Nam. Bảng chỉ hiện kết quả kiểm tra đã lưu và không chấm điểm tài khoản của người dùng thật.', { title: 'Phạm vi và giới hạn' })}
        ${cf ? `<div style="margin-top:18px">${P._stats([
          ['PR-AUC', P._dec(m.pr_auc, 4), 'tập kiểm tra'],
          ['ROC-AUC', P._dec(m.roc_auc, 4), 'tập kiểm tra'],
          ['Precision@100', pct(m.precision_at_100), '100 cảnh báo cao nhất'],
          [`Nếu xem ${budget} cảnh báo mỗi ngày`, `${pct(m.precision_at_daily_budget)} đúng`, `tìm ra ${pct(m.recall_at_daily_budget)} số gian lận`]
        ])}</div>
        ${rows.length ? P._table('So sánh mô hình gian lận thẻ', [['Mô hình'], ['Loại'], ['PR-AUC', 1], ['ROC-AUC', 1], ['Precision@100', 1], [`Precision, ${budget}/ngày`, 1], [`Recall, ${budget}/ngày`, 1]],
          rows.map((r) => [E(P._term('model', r.model)), String(r.type || '').toLowerCase() === 'ml' ? 'Học máy' : 'Mốc so sánh', P._dec(r.pr_auc, 4), P._dec(r.roc_auc, 4), pct(r.precision_at_100), pct(r.precision_at_daily_budget), pct(r.recall_at_daily_budget)]),
          { best: rows.findIndex((r) => String(r.type || '').toLowerCase() === 'ml') }) : ''}
        ${P._details('Dữ liệu dùng để học và kiểm tra', UI.facts([
          split('Học', splits.train), split('Chọn mô hình', splits.val), split('Kiểm tra', splits.test),
          cv.n_folds && [`Kiểm tra chéo ${cv.n_folds} phần, không trùng tài khoản`, `PR-AUC ${P._dec(cv.mean_pr_auc, 4)} ± ${P._dec(cv.std_pr_auc, 4)}, ROC-AUC ${P._dec(cv.mean_roc_auc, 4)}`]
        ]))}
        <p class="nvi-note">Kết quả lấy từ <span class="nv-code">models/model_registry.json</span>, đo trên giai đoạn sau cùng mà mô hình chưa thấy. Mọi đặc trưng chỉ dùng dữ liệu trước thời điểm giao dịch.</p>`
        : UI.empty('Chưa có chỉ số Sparkov', { icon: 'credit-card', text: 'Không tìm thấy trong models/model_registry.json.' })}`
    });
  },

  /** The levels that occur, highest first: a filter for a level nobody has would always be empty. */
  _levels: (alerts) => Object.keys(InsightsPage.SEVERITY).filter((k) => alerts.some((a) => a.severity === k)),

  filterAnomalies: (severity, query) => {
    const P = InsightsPage;
    const E = P._esc;
    if (severity) P._anomalyFilter.severity = severity;
    if (typeof query === 'string') P._anomalyFilter.query = query;
    const sev = P._anomalyFilter.severity;
    const { plain } = ActivityPage; // "an uong" finds "Ăn uống"
    const q = plain(P._anomalyFilter.query);
    const chosen = document.querySelector(`[data-sev="${sev}"]`);
    if (chosen) UI.setTab(chosen);

    const body = document.getElementById('ins-anomaly-body');
    if (!body) return;
    const all = P._data?.anomalies?.top_alerts || [];
    const rows = all.filter((a) => (sev === 'ALL' || a.severity === sev) &&
      (!q || [a.user_id, a.category, a.category_label_vi, a.currency, P._vi(a.reason), a.transaction_id].some((v) => plain(v).includes(q))));
    const levels = P._levels(all);
    document.getElementById('ins-anomaly-count').textContent = `${rows.length} trên ${all.length} cảnh báo điểm cao nhất${levels.length === 1 ? `, đều ở mức ${P.SEVERITY[levels[0]][0].toLowerCase()}` : ''}`;

    P._filteredAnomalies = rows.slice(0, P._anomalyAll ? 100 : 8);
    if (!rows.length) {
      body.innerHTML = UI.empty('Không có cảnh báo nào khớp', { icon: 'search', text: 'Thử mức độ khác hoặc từ khóa ngắn hơn.' });
      return;
    }
    body.innerHTML = P._table('Cảnh báo cần xem', [['Thời gian'], ['Danh mục'], ['Số tiền', 1], ['Điểm rủi ro', 1], ['Mức độ'], ['Lý do'], ['']], P._filteredAnomalies.map((a, idx) => {
      const [label, tone] = P.SEVERITY[a.severity] || [a.severity, ''];
      const original = a.amount_original !== undefined && a.currency && a.currency !== 'VND' ? `<br><span class="nv-small nv-muted">${E(UI.money(a.amount_original, a.currency))}</span>` : '';
      return [
        `<span class="nvi-when">${P._when(a.timestamp)}<br><span class="nv-small nv-muted">${E(a.user_id)}</span></span>`,
        E(a.category_label_vi || a.category),
        `<span>${P._vnd(a.amount_vnd)}${original}</span>`,
        P._int(Math.round(Math.max(0, Math.min(100, P._ratioPct(a.risk_score))))),
        UI.status(label, tone),
        `<div class="nvi-reason">${E(P._vi(a.reason))}</div>`,
        UI.button('Điều tra', { icon: 'search', attrs: `data-triage="${idx}" aria-label="Điều tra bằng AI: ${E(a.category_label_vi || a.category)}, ${P._when(a.timestamp)}"` })
      ];
    }), { stack: true }) + (rows.length > P._filteredAnomalies.length && !P._anomalyAll ? `<div style="margin-top:14px">${UI.button(`Xem tất cả ${Math.min(rows.length, 100)} cảnh báo`, { attrs: 'data-all-alerts' })}</div>` : '');
    body.querySelector('[data-all-alerts]')?.addEventListener('click', () => {
      P._anomalyAll = true;
      P.filterAnomalies();
      document.querySelectorAll('[data-triage]')[8]?.focus();
    });
    body.querySelectorAll('[data-triage]').forEach((b) => b.addEventListener('click', () => P.triageAnomaly(Number(b.dataset.triage))));
  },

  triageAnomaly: (idx) => {
    const row = (InsightsPage._filteredAnomalies || [])[idx];
    if (!row) return;
    AiCopilotPanel.investigateAnomaly(row);
    window.scrollTo(0, 0);
  },

  // ---------------------------------------------------------------------------
  // Staff tab: Nhóm khách hàng
  // ---------------------------------------------------------------------------
  renderSegments: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const us = d.user_segments;
    const segs = us.segments.slice().sort((a, b) => P._num(b.share_pct) - P._num(a.share_pct));
    const coh = d.cohort_retention;
    const monthsIdx = coh.months.length ? coh.months : (coh.matrix[0] || []).map((_, i) => i);
    const depth = (v) => Math.round(Math.max(0, Math.min(1, (v - 50) / 50)) * 50); // 50% → white, 100% → half-strength green: dark text stays readable

    el.innerHTML = `
      ${UI.section({ title: 'Nhóm khách hàng', note: `${P._num(us.k, segs.length)} nhóm, chia bằng ${us.algorithm || 'K-Means'} theo thu nhập, chi tiêu, tỷ lệ tiết kiệm, ngoại tệ, vượt ngân sách và số giao dịch.`, body: segs.length ? `
        <div class="nvi-two">${segs.map((g) => `<article>
          <h3>${E(g.name_vi || g.name_en || `Nhóm ${g.cluster_id}`)}</h3>
          <p><span class="nv-amount nv-amount-md">${P._pct(g.share_pct)}</span> <span class="nv-muted">${P._int(g.user_count)} người dùng</span></p>
          ${UI.share(P._num(g.share_pct), 'Tỷ trọng người dùng')}
          ${g.description_vi ? `<p>${E(g.description_vi)}</p>` : ''}
          ${UI.facts([
            ['Thu nhập trung bình', P._vnd(g.avg_income_vnd)],
            ['Chi tiêu trung bình', P._vnd(g.avg_expense_vnd)],
            ['Tỷ lệ tiết kiệm', P._pct(g.avg_saving_rate_pct)],
            ['Phần ngoại tệ', P._pct(g.fx_share_pct)],
            ['Vượt ngân sách', P._pct(g.budget_violation_rate_pct)],
            g.next_month_forecast_avg_vnd !== undefined && ['Dự báo chi tháng tới', P._vnd(g.next_month_forecast_avg_vnd)]
          ])}
          ${g.recommendation ? `<p><b>Sản phẩm đề xuất:</b> ${E(P._vi(g.recommendation))}</p>` : ''}
        </article>`).join('')}</div>` : UI.empty('Chưa có dữ liệu') })}

      ${us.silhouette_score !== null && us.silhouette_score !== undefined ? UI.section({ title: 'Chọn số nhóm', note: 'Hệ số Silhouette đo mức tách bạch giữa các nhóm, càng gần 1 càng rõ.', body: P._table('Hệ số Silhouette theo số nhóm', [['Số nhóm'], ['Hệ số Silhouette', 1]],
        (P._arr(us.k_evaluation).length ? P._arr(us.k_evaluation) : [us]).map((k) => [`${P._num(k.k)} nhóm${P._num(k.k) === P._num(us.k) ? ` ${UI.status('Đang dùng', 'ok')}` : ''}`, P._dec(k.silhouette_score, 3)])) }) : ''}

      ${UI.section({ title: 'Khách hàng còn hoạt động', note: 'Mỗi dòng là nhóm người đăng ký trong một tháng. Ô là phần trăm còn giao dịch sau số tháng ghi ở đầu cột.', body: coh.matrix.length ? `
        <div class="nv-table-box nvi-heat" tabindex="0" role="region" aria-label="Tỷ lệ khách hàng còn hoạt động"><table class="nv-table">
          <thead><tr><th scope="col">Đăng ký</th><th scope="col" class="nv-r">Số người</th>${monthsIdx.map((m) => `<th scope="col">${P._num(m) === 0 ? 'Tháng đầu' : `Sau ${E(m)} tháng`}</th>`).join('')}</tr></thead>
          <tbody>${coh.matrix.map((row, i) => `<tr><th scope="row">${P._month(coh.cohorts[i] || `#${i + 1}`)}</th><td class="nv-r">${coh.cohort_sizes[i] !== undefined ? P._int(coh.cohort_sizes[i]) : '—'}</td>
            ${monthsIdx.map((_, j) => { const v = P._arr(row)[j]; return v === null || v === undefined ? '<td>—</td>' : `<td><span style="--p:${depth(P._num(v))}%">${P._pct(v)}</span></td>`; }).join('')}</tr>`).join('')}</tbody>
        </table></div>
        <p class="nvi-scale" aria-hidden="true">50% trở xuống ${[50, 62, 75, 87, 100].map((v) => `<i style="--p:${depth(v)}%"></i>`).join('')} 100%</p>` : UI.empty('Chưa có dữ liệu') })}`;
  },

  // ---------------------------------------------------------------------------
  // Staff tab: Chất lượng dữ liệu
  // ---------------------------------------------------------------------------
  renderEngineering: (el, d) => {
    const P = InsightsPage;
    const E = P._esc;
    const dq = d.data_quality;
    const dqs = P._obj(dq.summary);
    const rc = d.row_counts;
    const score = Math.max(0, Math.min(100, P._num(dq.score_pct)));
    const ring = 2 * Math.PI * 52;
    const code = (names) => names.map((n) => `<span class="nv-code">${n}</span>`).join(', ');

    const observed = (c) => ({
      dq_volume_threshold: `${P._int(dqs.users_checked)} người dùng, ${P._int(dqs.transactions_checked)} giao dịch`,
      dq_date_freshness: `${P._when(dqs.earliest_date)} đến ${P._when(dqs.latest_date)}, trễ ${P._int(dqs.freshness_lag_days)} ngày khi kiểm tra`
    }[c.id] || (c.failed_rows !== undefined ? `${P._int(c.failed_rows)} dòng lỗi trên ${P._int(c.total_rows)}` : P._pick(c, ['value', 'observed', 'detail'], '—')));
    const required = (c) => (c.pass_rate_pct !== undefined ? `${P._pct(c.pass_rate_pct)} đạt` : P._pick(c, ['threshold', 'expected'], '—'));

    const steps = [
      ['server', 'Dữ liệu gốc', `Bảng ${code(['users', 'accounts', 'transactions', 'budgets'])} trên Supabase Postgres`],
      ['flask-conical', 'Bộ sinh dữ liệu mô phỏng', `${P._int(rc.users)} người dùng, ${P._int(rc.accounts)} tài khoản, ${P._int(rc.transactions)} giao dịch trong ${P._int(rc.months)} tháng, có mùa vụ, ngoại tệ và bất thường`],
      ['workflow', 'Xử lý và kiểm tra bằng Python', `${P._int(dq.total_checks)} phép kiểm tra phải đạt trước khi nạp, trong ${code(['src/pipeline/run_etl.py'])}`],
      ['database', 'Kho phân tích PostgreSQL', `Bảng chiều ${code(['dim_user', 'dim_date', 'dim_category', 'dim_account'])}; bảng số liệu ${code(['fact_transaction', 'fact_monthly_spending'])}`],
      ['cpu', 'Mô hình', `Dự báo: ${E(d.forecast.best_model || '—')}. Bất thường: Isolation Forest. Nhóm khách hàng: ${E(d.user_segments.algorithm || 'K-Means')}`],
      ['webhook', 'API', `${code(['/api/analytics/*'])}, dùng bản chụp khi không có cơ sở dữ liệu`],
      ['layout-dashboard', 'Góc nhìn nhân viên', 'Các biểu đồ và bảng trên trang này']
    ];

    el.innerHTML = `
      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'Từng phép kiểm tra', body: dq.checks.length ? P._table('Từng phép kiểm tra dữ liệu', [['Kiểm tra'], ['Kết quả'], ['Tỷ lệ', 1], ['Trạng thái']], dq.checks.map((c) => [
          `<span><b>${E(P._term('check', c.id) !== String(c.id ?? '') ? P._term('check', c.id) : c.name || c.id)}</b>${c.dimension ? `<br><span class="nv-small nv-muted">${E(P._term('dimension', c.dimension))}${c.severity ? `, ${E(P._term('level', c.severity))}` : ''}</span>` : ''}</span>`,
          E(observed(c)), E(required(c)), c.passed ? UI.status('Đạt', 'ok') : UI.status('Không đạt', 'bad')
        ]), { stack: true }) : UI.empty('Chưa có kết quả kiểm tra') })}
        ${UI.section({ title: 'Điểm chất lượng', note: dq.checked_at ? `Kiểm tra lúc ${P._runAt(dq.checked_at)}.` : '', body: `
          <div class="nvi-ring" data-tone="${score >= 95 ? '' : score >= 80 ? 'warn' : 'bad'}" role="img" aria-label="Điểm chất lượng ${P._pct(score, 0)}, đạt ${P._int(dq.passed_checks)} trên ${P._int(dq.total_checks)} phép kiểm tra">
            <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/><circle cx="60" cy="60" r="52" stroke-dasharray="${ring.toFixed(2)}" stroke-dashoffset="${(ring * (1 - score / 100)).toFixed(2)}"/></svg>
            <p><b>${P._pct(score, 0)}</b>${P._int(dq.passed_checks)}/${P._int(dq.total_checks)} đạt</p>
          </div>
          ${UI.facts([
            dqs.null_rate_pct !== undefined && ['Giá trị thiếu', P._pct(dqs.null_rate_pct, 2)],
            dqs.duplicate_id_rate_pct !== undefined && ['Mã trùng', P._pct(dqs.duplicate_id_rate_pct, 2)],
            dqs.orphan_fk_count !== undefined && ['Dòng mất liên kết', P._int(dqs.orphan_fk_count)],
            dqs.coverage_days !== undefined && ['Khoảng thời gian', `${P._int(dqs.coverage_days)} ngày`],
            dqs.latest_date && ['Dữ liệu mới nhất', `${P._when(dqs.latest_date)}, cách hôm nay ${P._int(P._daysSince(dqs.latest_date))} ngày`],
            dqs.transactions_checked !== undefined && ['Số dòng đã kiểm tra', P._int(dqs.transactions_checked)]
          ])}` })}
      </div>
      ${UI.section({ title: 'Đường đi của dữ liệu', body: `<ol class="nv-rows">${steps.map(([icon, title, text], i) => `<li><div class="nv-row"><span class="nv-ring">${UI.icon(icon)}</span><span class="nv-row-text"><b>${i + 1}. ${title}</b><small>${text}</small></span></div></li>`).join('')}</ol>` })}
      ${P._external(P._obj(d.external_benchmarks))}
      ${UI.section({ title: 'Bộ truy vấn SQL', note: 'Mỗi tệp trong analytics/sql trả lời một câu hỏi.', body: UI.rows(P.SQL_SUITE.map(([file, question, more]) => UI.row({ icon: 'file-code-2', title: question, note: `${file}${more ? ` · ${more}` : ''}` }))) })}`;
  },

  /** Real public data sets (data/external/), shown only when the snapshot has them. */
  _external: (ext) => {
    if (!ext.available) return '';
    const P = InsightsPage;
    const E = P._esc;
    const fx = P._obj(ext.ecb_fx);
    const range = P._obj(fx.date_range);
    const uci = P._obj(ext.uci_bank_marketing);
    const loans = P._obj(uci.loan_profile);
    const rate = (v) => P._dec(v, P._num(v) >= 100 ? 2 : 4);
    const currencies = P._arr(fx.currencies).filter((c) => ['EUR', 'GBP', 'JPY', 'SGD'].includes(c.currency));
    const channel = (name) => { const c = P._arr(uci.by_contact_channel).find((x) => String(x.channel).toLowerCase() === name); return c ? P._num(c.conversion_rate_pct) : null; };
    const cell = channel('cellular');
    const tel = channel('telephone');
    const jobs = P._arr(uci.top_converting_jobs);

    return `
      ${UI.section({ title: 'Dữ liệu công khai để đối chiếu', note: 'Dữ liệu thật, công khai, lưu trong data/external. Dùng làm mốc cho dữ liệu mô phỏng.', body: P._table('Các bộ dữ liệu công khai', [['Tệp'], ['Số dòng', 1], ['Giấy phép']],
        P._arr(ext.datasets).map((ds) => [`<span class="nv-code">${E(String(ds.file || ds.name || '').split('/').pop())}</span>`, P._int(ds.rows), E(ds.license || '—')])) })}
      <div class="nv-split nvi-cols">
        ${UI.section({ title: 'Biến động tỷ giá (ECB)', note: `${P._int(fx.trading_days)} ngày giao dịch${range.start ? `, ${P._when(range.start)} đến ${P._when(range.end)}` : ''}.`, body: currencies.length
          ? P._table('Biến động tỷ giá', [['Cặp tiền'], ['Mới nhất', 1], ['Thấp nhất – cao nhất', 1], ['Thay đổi cả kỳ', 1], ['Biến động mỗi năm', 1]], currencies.map((c) => [`${E(fx.base_currency || 'USD')}/${E(c.currency)}`, rate(c.latest_rate), `${rate(c.min_rate)} – ${rate(c.max_rate)}`, `${P._num(c.pct_change_period) > 0 ? '+' : ''}${P._pct(c.pct_change_period, 2)}`, P._pct(c.annualized_volatility_pct, 2)]))
          : UI.empty('Chưa có dữ liệu tỷ giá') })}
        ${UI.section({ title: 'Tiếp thị ngân hàng bán lẻ (UCI)', note: `${P._int(uci.total_customers)} khách hàng thật trong một chiến dịch gửi tiết kiệm.`, body: uci.total_customers ? `
          ${UI.facts([
            ['Đồng ý gửi tiền', `${P._pct(uci.conversion_rate_pct, 2)}, ${P._int(uci.subscribed_count)} người`],
            cell !== null && tel && ['Gọi di động so với gọi máy bàn', `gấp ${P._dec(cell / tel, 2)} lần (${P._pct(cell)} và ${P._pct(tel)})`],
            ['Có vay mua nhà', `${P._pct(loans.with_housing_loan_pct)}, trong đó ${P._pct(loans.housing_conversion_pct)} đồng ý`]
          ])}
          <h3 class="nv-h3" style="margin-top:18px">Tỷ lệ đồng ý theo nghề</h3>
          ${jobs.length ? P._bars(jobs.map((j) => [P._term('job', j.job), `${P._int(j.count)} người`, P._pct(j.conversion_rate_pct), P._num(j.conversion_rate_pct)])) : ''}` : UI.empty('Chưa có dữ liệu') })}
      </div>`;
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

  /** json and csv: the staff data. tax: the customer's own transactions. Without a format it asks. */
  exportData: (format) => {
    const P = InsightsPage;
    const stamp = DemoDates.vnDay();
    if (!format) {
      const box = UI.dialog({
        title: 'Xuất báo cáo',
        body: UI.rows([
          UI.row({ icon: 'file-spreadsheet', title: 'Bảng số liệu chính (CSV)', note: 'Thu chi theo tháng, danh mục và ngân sách, nhóm khách hàng', tap: true, attrs: 'data-format="csv"' }),
          UI.row({ icon: 'file-json', title: 'Toàn bộ số liệu (JSON)', note: 'Thêm kiểm tra dữ liệu, dự báo, cảnh báo và phát hiện', tap: true, attrs: 'data-format="json"' })
        ])
      });
      box.querySelectorAll('[data-format]').forEach((b) => b.addEventListener('click', () => { Modal.close(); P.exportData(b.dataset.format); }));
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
        const { headers, rows } = advancedAnalytics.generateTaxExport(state.transactions || []);
        advancedAnalytics.exportToCSV(headers, rows, `NeoViet360_GiaoDich_${stamp}.csv`);
      }
      Toast.success('Đã tải báo cáo xuống');
    } catch (e) {
      console.error('[InsightsPage] export failed:', e);
      Toast.error('Chưa xuất được báo cáo. Bạn thử lại nhé.');
    }
  }
};

if (typeof window !== 'undefined') window.InsightsPage = InsightsPage;
