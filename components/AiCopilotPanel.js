// neoviet360/components/AiCopilotPanel.js
// Staff assistant: questions with sources, questions over the data (guarded SQL), regulation search, and alert investigation
// where every action waits for a person to approve it.
const AiCopilotPanel = {
  _mode: 'copilot', // 'copilot' | 'nl2sql' | 'rag' | 'triage'
  _history: [],
  _entries: [],
  _charts: [],
  _seq: 0,
  _busy: false,
  _pendingAlert: null,

  PRESETS: {
    copilot: [
      'Quy định xác thực sinh trắc học giao dịch trực tuyến theo Thông tư 50/2024/TT-NHNN?',
      'Top 5 danh mục chi tiêu cao nhất trong dữ liệu mô phỏng và tỷ trọng ngân sách?',
      'Quy định chuyển tiền một chiều ra nước ngoài cho mục đích du học theo 20/2022/TT-NHNN?'
    ],
    nl2sql: [
      'Top 5 danh mục chi tiêu cao nhất và tổng số giao dịch hoàn tất',
      'So sánh tổng chi tiêu ngày cuối tuần so với ngày thường',
      'Tổng khối lượng giao dịch theo từng loại tiền tệ (VND, USD, EUR, SGD, JPY)'
    ],
    rag: [
      'xác thực sinh trắc học giao dịch trực tuyến ngân hàng',
      'khóa thẻ ngân hàng và xử lý tra soát khiếu nại',
      'mở tài khoản thanh toán bằng phương tiện điện tử eKYC'
    ]
  },

  FAILED: 'Trợ lý AI chưa trả lời được. Bạn thử lại nhé.',

  _esc: (v) => UI.esc(v),

  ACTIONS: { FREEZE_CARD: 'Khóa thẻ', LOWER_BUDGET_LIMIT: 'Giảm hạn mức ngân sách', NOTIFY_USER: 'Gửi lời nhắc', MARK_SAFE: 'Đánh dấu an toàn' },
  TOOLS: { get_my_spending: 'xem giao dịch của bạn', search_banking_kb: 'tra cứu quy định', run_analytics_sql: 'truy vấn số liệu', propose_action: 'tạo đề xuất' },
  RISK: { LOW: ['Rủi ro thấp', 'ok'], MEDIUM: ['Rủi ro vừa', 'warn'], HIGH: ['Rủi ro cao', 'bad'], CRITICAL: ['Rủi ro rất cao', 'bad'] },

  _destroyCharts: () => {
    AiCopilotPanel._charts.forEach((c) => {
      try {
        c.destroy();
      } catch (e) {
        /* ignore */
      }
    });
    AiCopilotPanel._charts = [];
  },

  investigateAnomaly: (alertObj) => {
    AiCopilotPanel._pendingAlert = alertObj;
    AiCopilotPanel._mode = 'triage';
    if (typeof InsightsPage !== 'undefined' && InsightsPage.switchTab) {
      InsightsPage.switchTab('ai_copilot');
    }
  },

  setMode: (mode) => {
    AiCopilotPanel._mode = mode;
    const host = document.getElementById('insights-tab-content');
    if (host) AiCopilotPanel.render(host);
  },

  render: (container) => {
    const P = AiCopilotPanel;
    P._destroyCharts();

    const modes = [
      ['copilot', 'Hỏi đáp', { icon: 'spark' }],
      ['nl2sql', 'Hỏi số liệu', { icon: 'database' }],
      ['rag', 'Tra cứu quy định', { icon: 'landmark' }],
      ['triage', 'Điều tra cảnh báo', { icon: 'shield-alert' }]
    ];
    const about = {
      copilot: 'Trả lời kèm nguồn, dựa trên quy định ngân hàng và số liệu chi tiêu.',
      nl2sql: 'Đặt câu hỏi bằng tiếng Việt về dữ liệu mô phỏng của 200 người dùng. Câu lệnh SQL được kiểm tra trước và chỉ được đọc dữ liệu.',
      rag: 'Tìm trong 8 văn bản của Chính phủ, Ngân hàng Nhà nước và 4 quy trình nội bộ.',
      triage: 'Tìm hiểu một giao dịch bất thường. Mọi đề xuất chỉ được thực hiện khi có người duyệt.'
    };
    const placeholder = {
      copilot: 'Ví dụ: phí chuyển tiền ra nước ngoài',
      nl2sql: 'Ví dụ: 5 danh mục chi nhiều nhất trong dữ liệu mô phỏng',
      rag: 'Ví dụ: xác thực sinh trắc học khi chuyển tiền',
      triage: 'Ghi chú thêm cho lần điều tra này (không bắt buộc)'
    }[P._mode];
    const presets = P.PRESETS[P._mode] || P.PRESETS.copilot;

    container.innerHTML = `
      <div class="nv nv-copilot">
        <div class="nv-section-head"><h2>Trợ lý AI cho nhân viên</h2></div>
        ${UI.tabs({ label: 'Kiểu hỗ trợ', items: modes, active: P._mode, attr: 'data-copilot-mode' })}
        <p class="nv-muted">${about[P._mode]} Thông tin cá nhân được che trước khi gửi cho AI.</p>

        ${P._mode === 'triage'
          ? UI.notice(P._pendingAlert
            ? `Đang chọn giao dịch ${P._pendingAlert.transaction_id || P._pendingAlert.category}.`
            : 'Chưa chọn giao dịch nào. Hệ thống sẽ lấy cảnh báo có rủi ro cao nhất.',
          { tone: 'warn', body: `<div style="margin-top:10px">${UI.button('Điều tra ngay', { icon: 'search', attrs: 'onclick="AiCopilotPanel.runTriageNow()"' })}</div>` })
          : UI.rows(presets.map((q, i) => UI.row({ title: q, tap: true, attrs: `onclick="AiCopilotPanel.submitPreset(${i})"`, end: UI.icon('arrow-right') })))}

        <form onsubmit="AiCopilotPanel.onSubmit(event)" class="nv-copilot-form">
          ${P._mode === 'rag' ? UI.field({ id: 'ai-rag-mode', label: 'Cách tìm', type: 'select', value: 'hybrid', options: [['hybrid', 'Theo nghĩa và từ khóa'], ['vector', 'Theo nghĩa'], ['fts', 'Theo từ khóa']] }) : ''}
          ${UI.field({ id: 'ai-copilot-input', label: P._mode === 'triage' ? 'Ghi chú' : 'Câu hỏi', placeholder, attrs: 'maxlength="1000" autocomplete="off"' })}
          ${UI.button('Gửi', { kind: 'main', type: 'submit', id: 'ai-copilot-submit' })}
        </form>
        <div id="ai-copilot-feed" aria-live="polite"></div>
      </div>`;

    container.querySelectorAll('[data-copilot-mode]').forEach((b) => b.addEventListener('click', () => {
      P.setMode(b.dataset.copilotMode);
      document.querySelector(`[data-copilot-mode="${P._mode}"]`)?.focus();
    }));

    P._renderFeed();

    if (P._mode === 'triage' && P._pendingAlert && !P._busy) {
      const target = P._pendingAlert;
      P._pendingAlert = null;
      P.runTriageNow(target);
    }
  },

  submitPreset: (idx) => {
    const list = AiCopilotPanel.PRESETS[AiCopilotPanel._mode] || AiCopilotPanel.PRESETS.copilot;
    const q = list[idx];
    if (!q) return;
    const input = document.getElementById('ai-copilot-input');
    if (input) input.value = q;
    AiCopilotPanel.runQuery(q);
  },

  onSubmit: (evt) => {
    evt.preventDefault();
    const input = document.getElementById('ai-copilot-input');
    const q = input ? input.value.trim() : '';
    if (AiCopilotPanel._mode === 'triage') {
      AiCopilotPanel.runTriageNow(null, q || undefined);
      if (input) input.value = '';
      return;
    }
    if (q.length < 2) return;
    if (input) input.value = '';
    AiCopilotPanel.runQuery(q);
  },

  runQuery: async (question) => {
    const P = AiCopilotPanel;
    if (P._busy) return;
    P._busy = true;
    const id = ++P._seq;
    const mode = P._mode;

    const entry = {
      id,
      mode,
      question,
      askedAt: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      status: 'pending',
      statusText: mode === 'copilot' ? 'Đang che thông tin cá nhân và kết nối…' : 'Đang xử lý…',
      answer: '',
      tools: [],
      artifacts: [],
      proposals: [],
      sqlResult: null,
      ragResult: null,
      triageResult: null,
      meta: null,
      error: null
    };
    P._entries.unshift(entry);
    P._renderFeed();

    try {
      if (mode === 'copilot') {
        await aiClient.streamCopilot(question, P._history, {
          onStatus: (s) => {
            entry.statusText =
              s.stage === 'guardrails'
                ? `Đã che ${s.pii_redacted_count || 0} thông tin cá nhân`
                : s.stage === 'cache_hit'
                  ? 'Dùng lại câu trả lời đã lưu'
                  : 'Đang trả lời…';
            P._renderFeed();
          },
          onTool: (t) => {
            entry.tools.push(t);
            P._renderFeed();
          },
          onDelta: (d) => {
            entry.answer += d.text || '';
            P._renderFeed();
          },
          onArtifact: (art) => {
            entry.artifacts.push(art);
            P._renderFeed();
          },
          onActionProposal: (prop) => {
            entry.proposals.push(prop);
            P._renderFeed();
          },
          onError: (e) => {
            entry.error = UI.errorText(e, P.FAILED);
            P._renderFeed();
          },
          onDone: (d) => {
            entry.status = 'done';
            entry.meta = d;
            if (entry.answer) {
              P._history.push({ role: 'user', content: question }, { role: 'assistant', content: entry.answer });
              if (P._history.length > 10) P._history = P._history.slice(-10);
            }
            P._renderFeed();
          }
        });
        entry.status = 'done';
      } else if (mode === 'nl2sql') {
        const res = await aiClient.runSql(question);
        entry.status = 'done';
        if (res.ok && res.data) {
          entry.sqlResult = res.data;
        } else {
          entry.error = UI.errorText(res.error, P.FAILED);
        }
      } else if (mode === 'rag') {
        const sel = document.getElementById('ai-rag-mode');
        const ragMode = sel ? sel.value : 'hybrid';
        const res = await aiClient.searchKb(question, ragMode, 5);
        entry.status = 'done';
        if (res.ok && res.data) {
          entry.ragResult = res.data;
        } else {
          entry.error = UI.errorText(res.error, P.FAILED);
        }
      }
    } finally {
      P._busy = false;
      P._renderFeed();
    }
  },

  runTriageNow: async (alertObj = null, question = undefined) => {
    const P = AiCopilotPanel;
    if (P._busy) return;
    P._busy = true;
    const id = ++P._seq;
    const label = alertObj
      ? `Điều tra bất thường: ${alertObj.category_label_vi || alertObj.category || alertObj.transaction_id}`
      : question || 'Điều tra giao dịch bất thường có rủi ro cao nhất';

    const entry = {
      id,
      mode: 'triage',
      question: label,
      askedAt: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      status: 'pending',
      statusText: 'Đang tìm hiểu giao dịch và quy trình liên quan…',
      proposals: [],
      triageResult: null,
      error: null
    };
    P._entries.unshift(entry);
    P._renderFeed();

    try {
      const res = await aiClient.runTriage(alertObj || undefined, question);
      entry.status = 'done';
      if (res.ok && res.data) {
        entry.triageResult = res.data;
        entry.proposals = Array.isArray(res.data.pending_actions) ? res.data.pending_actions : [];
      } else {
        entry.error = UI.errorText(res.error, P.FAILED);
      }
    } finally {
      P._busy = false;
      P._renderFeed();
    }
  },

  handleHitlDecision: async (entryId, actionId, decision) => {
    const P = AiCopilotPanel;
    const entry = P._entries.find((e) => e.id === entryId);
    if (!entry) return;
    const prop = (entry.proposals || []).find((a) => a.action_id === actionId);
    if (!prop || prop.busy) return;

    prop.busy = true; // a second click must not send the decision twice
    const res =
      decision === 'confirm'
        ? await aiClient.confirmAction(actionId)
        : await aiClient.rejectAction(actionId);

    prop.busy = false;

    // A refused decision also says what the proposal is now: expired, failed or already handled.
    if (res.data?.proposal) Object.assign(prop, res.data.proposal);
    const name = P.ACTIONS[prop.action_type] || prop.action_type;
    const done = res.ok && res.data?.proposal && prop.status === (decision === 'confirm' ? 'EXECUTED' : 'REJECTED');
    if (done) {
      prop.note = res.data.message || '';
      window.Toast?.success(prop.note || (decision === 'confirm' ? `Đã duyệt: ${name}` : `Đã từ chối: ${name}`));
    } else {
      prop.note = UI.errorText(res.data?.message || res.error, 'Chưa xử lý được đề xuất này. Bạn thử lại nhé.');
      window.Toast?.error(prop.note);
    }
    P._renderFeed();
  },

  _renderCitations: (hits) => {
    const E = AiCopilotPanel._esc;
    if (!Array.isArray(hits) || !hits.length) return '';
    return `<h3 class="nv-h3">Nguồn (${hits.length})</h3>
      <ul class="nv-rows">${hits.map((h) => `<li class="nv-source">
        <b>[${E(h.ref)}] ${h.url
          ? `<a class="nv-link" href="${E(h.url)}" target="_blank" rel="noopener noreferrer">${E(h.citation || h.title)}</a>`
          : E(h.citation || h.title)}</b>
        <span class="nv-small nv-muted">${['sop', 'internal_sop'].includes(h.kind) ? 'Quy trình nội bộ' : 'Văn bản pháp luật'}</span>
        <p class="nv-muted">${E((h.snippet || '').slice(0, 220))}…</p></li>`).join('')}</ul>`;
  },

  /** Which card or budget the proposal is about, in words; the raw id only when the server sends nothing better. */
  _target: (p) => {
    if (p.action_type === 'LOWER_BUDGET_LIMIT' && p.params?.label && Number(p.params.limitAmount) > 0) {
      const from = Number(p.params.currentLimit);
      return `${p.params.label}, ${from > 0 ? `từ ${UI.money(from)} ` : ''}xuống ${UI.money(p.params.limitAmount)}`;
    }
    if (p.params?.label) return p.params.label;
    if (p.action_type !== 'LOWER_BUDGET_LIMIT') return p.target_id;
    const limit = Number(p.params?.limitAmount);
    return `${UI.category(normalizeBudget({ category: p.target_id }))[0]}${limit > 0 ? `, xuống ${UI.money(limit)}` : ''}`;
  },

  _renderProposals: (entryId, proposals) => {
    const E = AiCopilotPanel._esc;
    if (!Array.isArray(proposals) || !proposals.length) return '';
    const states = { PENDING: ['Chờ duyệt', 'warn'], EXECUTED: ['Đã thực hiện', 'ok'], REJECTED: ['Đã từ chối', ''], FAILED: ['Chưa thực hiện được', 'bad'], EXPIRED: ['Đã hết hạn', ''] };
    return `<h3 class="nv-h3">Đề xuất</h3>${proposals.map((p) => {
      const simulated = p.status === 'EXECUTED' && p.execution_result?.mode === 'demo';
      const [label, tone] = simulated ? ['Đã mô phỏng', 'note'] : states[p.status] || [p.status, ''];
      const decide = (decision) => `onclick="AiCopilotPanel.handleHitlDecision(${entryId}, '${E(p.action_id)}', '${decision}')"`;
      return `<div class="nv-proposal">
        <div>${UI.status(label, tone)} <b>${E(AiCopilotPanel.ACTIONS[p.action_type] || p.action_type)}</b> <span class="nv-muted">${E(AiCopilotPanel._target(p))}</span><p>${E(p.reason)}</p>${p.note ? `<p role="status"><b>${E(p.note)}</b></p>` : ''}</div>
        ${p.status === 'PENDING' ? `<div class="nv-btns">${UI.button('Từ chối', { attrs: decide('reject') })}${UI.button('Duyệt và thực hiện', { kind: 'main', attrs: decide('confirm') })}</div>` : ''}
      </div>`;
    }).join('')}`;
  },

  _table: (heads, rows) => `<div class="nv-table-box"><table class="nv-table"><thead><tr>${heads.map((h) => `<th scope="col">${AiCopilotPanel._esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${AiCopilotPanel._esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,

  _renderSqlBlock: (canvasId, sqlObj) => {
    const E = AiCopilotPanel._esc;
    if (!sqlObj) return '';
    const rows = Array.isArray(sqlObj.rows) ? sqlObj.rows : [];
    const cols = rows.length ? Object.keys(rows[0]).slice(0, 6) : [];
    // no_data, unavailable, none: no query result stands behind this answer, so it must not look verified.
    const ran = !['no_data', 'unavailable', 'none'].includes(sqlObj.execution_mode);
    return `
      ${sqlObj.explanation ? `<p>${E(sqlObj.explanation)}</p>` : ''}
      ${AiCopilotPanel._note(sqlObj.dataset_note, sqlObj.explanation)}
      ${ran ? '' : (sqlObj.explanation ? '' : UI.notice('Chưa lấy được số liệu cho câu hỏi này.', { tone: 'warn' }))}
      ${sqlObj.chart_spec && rows.length >= 2 && sqlObj.chart_spec.type !== 'table' ? `<div class="nv-chart"><canvas id="${E(canvasId)}"></canvas></div>` : ''}
      ${rows.length ? AiCopilotPanel._table(cols.map((c) => SqlWords.heading(c, sqlObj.chart_spec?.labels)), rows.slice(0, 12).map((r) => cols.map((c) => SqlWords.cell(c, r[c], r)))) : ''}
      ${ran ? `<details class="nv-details"><summary>Câu lệnh SQL đã kiểm tra · ${rows.length} dòng${sqlObj.repaired ? ' · đã tự sửa một lần' : ''}${{ snapshot: ' · dữ liệu chụp sẵn', live_postgres: ' · chạy trên kho phân tích' }[sqlObj.execution_mode] || ''}</summary>
        <pre class="nv-code">${E(sqlObj.sql || '')}</pre></details>` : ''}`;
  },

  /** Where the figures come from, unless the text above already says it. */
  _note: (note, text = '') => (note && !String(text).includes(note) ? `<p class="nv-small nv-muted">${AiCopilotPanel._esc(note)}</p>` : ''),

  /** The signed-in user's own spending, per month, category and currency; currencies are never added together. */
  _renderSpending: (own) => {
    const rows = (Array.isArray(own.by_month_and_category) ? own.by_month_and_category : []).filter((r) => r.kind !== 'income');
    const total = Object.entries(own.total_spending || {}).map(([currency, amount]) => UI.money(amount, currency)).join(', ');
    const day = (iso) => String(iso || '').split('-').reverse().join('/');
    return `<h3 class="nv-h3">Chi tiêu của bạn, ${AiCopilotPanel._esc(day(own.start_date))} đến ${AiCopilotPanel._esc(day(own.end_date))}</h3>
      <p>${total ? `Tổng ${AiCopilotPanel._esc(total)}` : 'Không có khoản chi nào trong thời gian này.'}${own.mode === 'demo' ? ' (dữ liệu mẫu)' : ''}</p>
      ${rows.length ? AiCopilotPanel._table(['Tháng', 'Danh mục', 'Số tiền', 'Giao dịch'], rows.slice(0, 12).map((r) => [String(r.month).split('-').reverse().join('/'), r.label_vi || r.category, UI.money(r.amount, r.currency), r.transactions])) : ''}`;
  },

  _drawDynamicChart: (canvasId, sqlObj) => {
    if (!sqlObj || !sqlObj.chart_spec || !Array.isArray(sqlObj.rows) || sqlObj.rows.length < 2) return;
    if (sqlObj.chart_spec.type === 'table' || typeof Chart === 'undefined') return;
    const el = document.getElementById(canvasId);
    if (!el) return;
    const rows = sqlObj.rows.slice(0, 15);
    const keys = Object.keys(rows[0] || {});
    const xKey =
      (sqlObj.chart_spec.x_key && keys.includes(sqlObj.chart_spec.x_key) && sqlObj.chart_spec.x_key) ||
      keys.find((k) => typeof rows[0][k] === 'string') ||
      keys[0];
    const yKey =
      (Array.isArray(sqlObj.chart_spec.y_keys) && sqlObj.chart_spec.y_keys.find((k) => keys.includes(k))) ||
      keys.find((k) => k !== xKey && Number.isFinite(Number(rows[0][k]))) ||
      keys[1];
    if (!xKey || !yKey) return;

    const chartType = sqlObj.chart_spec.type === 'pie' ? 'doughnut' : sqlObj.chart_spec.type === 'line' ? 'line' : 'bar';
    const values = rows.map((r) => Number(r[yKey] || 0));
    const [xName, yName] = [xKey, yKey].map((key) => SqlWords.heading(key, sqlObj.chart_spec.labels));
    // One axis cannot carry two currencies: only đồng gets the money format.
    const money = SqlWords.kind(yKey) === 'money' && (/vnd/i.test(yKey) || rows.every((r) => !r.currency || r.currency === 'VND'));
    const make = { doughnut: () => ChartTheme.doughnut(values), line: () => ChartTheme.line(yName, values), bar: () => ChartTheme.bar(yName, values) };
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', `Biểu đồ ${yName.toLowerCase()} theo ${xName.toLowerCase()}`);
    const c = new Chart(el.getContext('2d'), {
      type: chartType,
      data: { labels: rows.map((r) => SqlWords.cell(xKey, r[xKey], r).slice(0, 24)), datasets: [make[chartType]()] },
      options: ChartTheme.options({ money, legend: chartType === 'doughnut', axes: chartType !== 'doughnut' })
    });
    AiCopilotPanel._charts.push(c);
  },

  _renderFeed: () => {
    const P = AiCopilotPanel;
    const E = P._esc;
    const feed = document.getElementById('ai-copilot-feed');
    if (!feed) return;
    P._destroyCharts();

    if (!P._entries.length) {
      feed.innerHTML = '';
      return;
    }

    const chartsToDraw = [];
    feed.innerHTML = P._entries
      .map((e) => {
        const sqlArtifacts = (e.artifacts || []).filter((a) => a.type === 'sql_result');
        const citeArtifacts = (e.artifacts || []).filter((a) => a.type === 'citations');
        const allCites = citeArtifacts.flatMap((a) => a.hits || []);
        const sqlHtmls = sqlArtifacts.map((sq, idx) => {
          const cid = `ai-chart-${e.id}-art-${idx}`;
          chartsToDraw.push({ cid, sq });
          return P._renderSqlBlock(cid, sq);
        });
        let directSqlHtml = '';
        if (e.sqlResult) {
          const cid = `ai-chart-${e.id}-direct`;
          chartsToDraw.push({ cid, sq: e.sqlResult });
          directSqlHtml = P._renderSqlBlock(cid, e.sqlResult);
        }

        let triageHtml = '';
        const r = e.triageResult?.report;
        if (r) {
          const [risk, tone] = P.RISK[String(r.risk_level).toUpperCase()] || [`Rủi ro: ${r.risk_level}`, 'warn'];
          triageHtml = `<p>${UI.status(risk, tone)}</p><p>${E(r.summary)}</p>
            ${r.evidence?.length ? P._table(['Chỉ số', 'Quan sát', 'Mức thường', 'Ghi chú'], r.evidence.map((ev) => [SqlWords.heading(ev.metric), SqlWords.observed(ev.metric, ev.observed), SqlWords.observed(ev.metric, ev.baseline), ev.note])) : ''}
            ${P._note(e.triageResult.dataset_note, r.summary)}
            ${P._renderCitations(e.triageResult.citations || [])}`;
        }
        const skipped = e.triageResult?.skipped_actions || [];
        if (skipped.length) {
          triageHtml += `<h3 class="nv-h3">Khuyến nghị để tham khảo</h3><p class="nv-small nv-muted">Không có nút duyệt cho các bước này. Lý do ghi ở từng dòng.</p>${UI.rows(skipped.map((a) => UI.row({ title: P.ACTIONS[a.action_type] || a.action_type, note: a.message })))}`;
        }

        const ragHits = e.ragResult ? e.ragResult.hits || [] : null;
        const ragHtml = ragHits ? (ragHits.length ? P._renderCitations(ragHits) : UI.empty('Không tìm thấy đoạn nào phù hợp', { icon: 'search', text: 'Thử từ khóa khác hoặc đổi cách tìm.' })) : '';

        const usedTools = (e.tools || []).filter((t) => t.status !== 'running').map((t) => P.TOOLS[t.tool] || t.tool);

        return `
          <article class="nv-section">
            <div class="nv-section-head"><h3 class="nv-h3">${E(e.question)}</h3><span class="nv-small nv-muted">${E(e.askedAt)}</span></div>
            ${e.status === 'pending' && !e.answer ? `<p class="nv-muted" role="status">${E(e.statusText)}</p>` : ''}
            ${e.error ? UI.notice(e.error, { tone: 'bad' }) : ''}
            ${e.answer ? `<div class="grid gap-2.5 [overflow-wrap:anywhere]" style="max-width:75ch">${ChatbotPage.format(e.answer)}</div>` : ''}
            ${(e.artifacts || []).filter((a) => a.type === 'user_spending').map(P._renderSpending).join('')}
            ${sqlHtmls.join('')}
            ${directSqlHtml}
            ${allCites.length ? P._renderCitations(allCites) : ''}
            ${ragHtml}
            ${triageHtml}
            ${P._renderProposals(e.id, e.proposals)}
            ${usedTools.length ? `<p class="nv-small nv-muted">Công cụ đã dùng: ${E(usedTools.join(', '))}</p>` : ''}
            ${e.meta ? `<p class="nv-small nv-muted">Mô hình ${E(e.meta.model || 'không rõ')} · ${E((Number(e.meta.latency_ms || 0) / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 }))} giây${e.meta.cache_hit ? ' · câu trả lời đã lưu' : ''}</p>` : ''}
          </article>`;
      })
      .join('');

    chartsToDraw.forEach(({ cid, sq }) => P._drawDynamicChart(cid, sq));
  }
};

window.AiCopilotPanel = AiCopilotPanel;
