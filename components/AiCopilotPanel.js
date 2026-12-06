// NeoViet 360 — AI Financial Copilot, Guarded NL2SQL, Hybrid Regulation RAG & HITL Triage Panel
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
      'Top 5 danh mục chi tiêu cao nhất và tỷ trọng ngân sách hiện tại?',
      'Quy định chuyển tiền một chiều ra nước ngoài cho mục đích du học theo 20/2022/TT-NHNN?'
    ],
    nl2sql: [
      'Top 5 danh mục chi tiêu cao nhất và tổng số giao dịch hoàn tất',
      'So sánh tổng chi tiêu ngày cuối tuần so với ngày thường trên analytics.fact_transaction',
      'Tổng khối lượng giao dịch theo từng loại tiền tệ (VND, USD, EUR, SGD, JPY)'
    ],
    rag: [
      'xác thực sinh trắc học giao dịch trực tuyến ngân hàng',
      'khóa thẻ ngân hàng và xử lý tra soát khiếu nại',
      'mở tài khoản thanh toán bằng phương tiện điện tử eKYC'
    ]
  },

  _esc: (v) =>
    String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),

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
    const E = P._esc;
    P._destroyCharts();

    const modes = [
      { id: 'copilot', label: 'SSE Copilot', sub: 'Vercel AI SDK · Streaming' },
      { id: 'nl2sql', label: 'Guarded NL2SQL', sub: 'LangGraph · AST Sandbox' },
      { id: 'rag', label: 'Regulation RAG', sub: 'pgvector · 743 Chunks' },
      { id: 'triage', label: 'HITL Triage', sub: 'Isolation Forest · Approval' }
    ];

    const modeBar = modes
      .map((m) => {
        const active = P._mode === m.id;
        return `
          <button type="button" onclick="AiCopilotPanel.setMode('${m.id}')"
            class="px-3.5 py-2 rounded-xl border text-left transition-all ${
              active
                ? 'bg-status-highlight/15 border-status-highlight/40 text-status-highlight'
                : 'bg-white/5 border-white/10 text-ai-muted hover:text-white'
            }">
            <div class="text-[12px] font-bold">${E(m.label)}</div>
            <div class="text-[10px] font-mono opacity-80">${E(m.sub)}</div>
          </button>`;
      })
      .join('');

    const presets = (P.PRESETS[P._mode] || P.PRESETS.copilot)
      .map(
        (q, i) => `
          <button type="button" onclick="AiCopilotPanel.submitPreset(${i})"
            class="text-left px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-white/90 transition-colors">
            <span class="font-mono text-status-highlight mr-1.5">${i + 1}.</span>${E(q)}
          </button>`
      )
      .join('');

    const ragModeSelect =
      P._mode === 'rag'
        ? `<select id="ai-rag-mode" class="bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-[12px] text-white">
            <option value="hybrid">Hybrid RRF (Vector + FTS)</option>
            <option value="vector">Dense Vector (768d)</option>
            <option value="fts">Lexical FTS</option>
           </select>`
        : '';

    const placeholder =
      P._mode === 'nl2sql'
        ? 'Đặt câu hỏi dữ liệu trên 99,201 giao dịch (analytics.* Star Schema)...'
        : P._mode === 'rag'
          ? 'Tra cứu 8 văn bản pháp luật NHNN/Chính phủ & 4 quy trình SOP...'
          : P._mode === 'triage'
            ? 'Nhập ghi chú bổ sung cho phiên điều tra bất thường (hoặc bấm Chạy Triage)...'
            : 'Hỏi về quy định NHNN, biểu phí FX, số liệu chi tiêu hoặc yêu cầu khóa thẻ (HITL)...';

    container.innerHTML = `
      <div class="space-y-5">
        <div class="layer-primary rounded-3xl p-6 border border-white/5 space-y-4">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 class="font-bold text-white text-[17px] flex items-center gap-2">
                <i data-lucide="sparkles" class="w-5 h-5 text-status-highlight" aria-hidden="true"></i>
                NeoViet 360 AI Copilot · Guarded NL2SQL · Banking Regulation RAG
              </h3>
              <p class="text-[12px] text-ai-muted mt-1">
                PII Redaction · Prompt-Injection Filter · PostgreSQL AST Sandbox · 8 văn bản Công báo Chính phủ/NHNN + 4 SOP · Human-in-the-Loop
              </p>
            </div>
            <div class="flex flex-wrap gap-2">${modeBar}</div>
          </div>

          ${
            P._mode === 'triage'
              ? `<div class="p-4 rounded-2xl bg-status-alert/10 border border-status-alert/25 flex flex-wrap items-center justify-between gap-3">
                  <div class="text-[12px] text-white">
                    <span class="font-mono text-status-alert font-bold mr-2">HITL ANOMALY TRIAGE</span>
                    ${
                      P._pendingAlert
                        ? `Đang chọn giao dịch <span class="font-mono font-bold">${E(P._pendingAlert.transaction_id || P._pendingAlert.category)}</span> (${E(P._pendingAlert.severity || 'HIGH')})`
                        : 'Chưa chọn dòng cụ thể — hệ thống sẽ điều tra cảnh báo Isolation Forest rủi ro cao nhất.'
                    }
                  </div>
                  <button type="button" onclick="AiCopilotPanel.runTriageNow()"
                    class="px-4 py-2 rounded-xl bg-status-alert/20 hover:bg-status-alert/30 border border-status-alert/40 text-white text-[12px] font-bold">
                    Chạy điều tra HITL ngay
                  </button>
                </div>`
              : `<div class="grid grid-cols-1 md:grid-cols-3 gap-2.5">${presets}</div>`
          }

          <form onsubmit="AiCopilotPanel.onSubmit(event)" class="flex flex-wrap gap-2.5">
            ${ragModeSelect}
            <input id="ai-copilot-input" type="text" maxlength="1000" placeholder="${E(placeholder)}"
              class="flex-1 min-w-[240px] bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-[13px] text-white placeholder:text-ai-muted focus:outline-none focus:border-status-highlight/50" />
            <button id="ai-copilot-submit" type="submit"
              class="px-5 py-2.5 rounded-xl bg-status-highlight/20 hover:bg-status-highlight/30 border border-status-highlight/40 text-status-highlight text-[13px] font-bold transition-all">
              Gửi
            </button>
          </form>
        </div>

        <div id="ai-copilot-feed" class="space-y-4"></div>
      </div>`;

    P._renderFeed();
    if (window.lucide) lucide.createIcons();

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
      statusText: mode === 'copilot' ? 'Đang kiểm tra PII & kết nối SSE...' : 'Đang xử lý...',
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
                ? `Guardrails OK (PII masked: ${s.pii_redacted_count || 0})`
                : s.stage === 'cache_hit'
                  ? `Cache hit (${s.model || ''})`
                  : `Streaming (${s.model || 'gemini'})...`;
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
            entry.error = e.message || 'Lỗi streaming AI.';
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
          entry.error = res.error;
        }
      } else if (mode === 'rag') {
        const sel = document.getElementById('ai-rag-mode');
        const ragMode = sel ? sel.value : 'hybrid';
        const res = await aiClient.searchKb(question, ragMode, 5);
        entry.status = 'done';
        if (res.ok && res.data) {
          entry.ragResult = res.data;
        } else {
          entry.error = res.error;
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
      : question || 'Điều tra giao dịch bất thường Isolation Forest rủi ro cao nhất';

    const entry = {
      id,
      mode: 'triage',
      question: label,
      askedAt: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      status: 'pending',
      statusText: 'Đang chạy LangGraph HITL Triage (PII Redaction -> RAG SOP -> Structured Output)...',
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
        entry.error = res.error;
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
    if (!prop) return;

    const res =
      decision === 'confirm'
        ? await aiClient.confirmAction(actionId)
        : await aiClient.rejectAction(actionId);

    if (res.ok && res.data && res.data.proposal) {
      Object.assign(prop, res.data.proposal);
      if (typeof toast !== 'undefined' && toast.success) {
        toast.success(
          decision === 'confirm'
            ? `Đã xác nhận & thực thi ${prop.action_type}`
            : `Đã từ chối đề xuất ${prop.action_type}`
        );
      }
    } else if (typeof toast !== 'undefined' && toast.error) {
      toast.error(res.error || 'Cần đăng nhập (JWT) để xác nhận hành động HITL.');
    }
    P._renderFeed();
  },

  _renderCitations: (hits) => {
    const E = AiCopilotPanel._esc;
    if (!Array.isArray(hits) || !hits.length) return '';
    return `
      <div class="mt-3 p-3 rounded-xl bg-white/[0.03] border border-white/10 space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-wider text-status-highlight">Trích dẫn nguồn (${hits.length})</div>
        ${hits
          .map(
            (h) => `
            <div class="text-[11px] leading-relaxed border-t border-white/5 pt-1.5 first:border-0 first:pt-0">
              <span class="font-mono text-status-highlight font-bold">[${E(h.ref)}]</span>
              ${
                h.url
                  ? `<a href="${E(h.url)}" target="_blank" rel="noopener noreferrer" class="text-white underline decoration-white/30 hover:text-status-highlight font-semibold">${E(h.citation || h.title)}</a>`
                  : `<span class="text-white font-semibold">${E(h.citation || h.title)}</span>`
              }
              <span class="ml-1.5 px-1.5 py-0.5 rounded text-[9px] font-mono bg-white/5 text-ai-muted">${E(h.kind || 'regulation')}</span>
              ${h.vector_rank || h.fts_rank ? `<span class="ml-1 font-mono text-[10px] text-ai-muted">(vec #${h.vector_rank || '-'} · fts #${h.fts_rank || '-'})</span>` : ''}
              <div class="text-ai-muted mt-0.5">${E((h.snippet || '').slice(0, 220))}...</div>
            </div>`
          )
          .join('')}
      </div>`;
  },

  _renderProposals: (entryId, proposals) => {
    const E = AiCopilotPanel._esc;
    if (!Array.isArray(proposals) || !proposals.length) return '';
    return `
      <div class="mt-3 space-y-2">
        ${proposals
          .map((p) => {
            const pending = p.status === 'PENDING';
            const badgeCls =
              p.status === 'EXECUTED'
                ? 'bg-status-success/20 text-status-success border-status-success/40'
                : p.status === 'REJECTED'
                  ? 'bg-white/10 text-ai-muted border-white/20'
                  : 'bg-status-alert/20 text-status-alert border-status-alert/40';
            return `
              <div class="p-3.5 rounded-xl bg-status-alert/5 border border-status-alert/25 flex flex-wrap items-center justify-between gap-3">
                <div class="space-y-1">
                  <div class="flex items-center gap-2">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${badgeCls}">${E(p.status)}</span>
                    <span class="font-mono text-[12px] font-bold text-white">${E(p.action_type)}</span>
                    <span class="font-mono text-[11px] text-ai-muted">target: ${E(p.target_id)}</span>
                  </div>
                  <div class="text-[12px] text-white/90">${E(p.reason)}</div>
                </div>
                ${
                  pending
                    ? `<div class="flex gap-2">
                        <button type="button" onclick="AiCopilotPanel.handleHitlDecision(${entryId}, '${E(p.action_id)}', 'confirm')"
                          class="px-3 py-1.5 rounded-lg bg-status-highlight/20 hover:bg-status-highlight/30 border border-status-highlight/40 text-status-highlight text-[11px] font-bold">
                          Duyệt &amp; Thực thi
                        </button>
                        <button type="button" onclick="AiCopilotPanel.handleHitlDecision(${entryId}, '${E(p.action_id)}', 'reject')"
                          class="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-ai-muted text-[11px] font-semibold">
                          Từ chối
                        </button>
                      </div>`
                    : ''
                }
              </div>`;
          })
          .join('')}
      </div>`;
  },

  _renderSqlBlock: (canvasId, sqlObj) => {
    const E = AiCopilotPanel._esc;
    if (!sqlObj) return '';
    const rows = Array.isArray(sqlObj.rows) ? sqlObj.rows : [];
    const cols = rows.length ? Object.keys(rows[0]).slice(0, 6) : [];
    const tableHtml = rows.length
      ? `<div class="overflow-x-auto mt-3 max-h-60 overflow-y-auto">
          <table class="w-full text-[11px] text-ai-muted">
            <thead><tr class="border-b border-white/10 text-left font-mono text-[10px] uppercase">
              ${cols.map((c) => `<th class="py-1.5 pr-3">${E(c)}</th>`).join('')}
            </tr></thead>
            <tbody>
              ${rows
                .slice(0, 12)
                .map(
                  (r) =>
                    `<tr class="border-b border-white/5">${cols
                      .map((c) => `<td class="py-1.5 pr-3 font-mono text-white/90">${E(r[c])}</td>`)
                      .join('')}</tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`
      : '';

    return `
      <div class="mt-3 p-3.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
          <span class="text-status-highlight font-bold">AST-VERIFIED SQL (${E(sqlObj.execution_mode || 'snapshot')})</span>
          <span class="text-ai-muted">${rows.length} dòng ${sqlObj.repaired ? '· self-repaired' : ''}</span>
        </div>
        ${sqlObj.explanation ? `<div class="text-[12px] text-white">${E(sqlObj.explanation)}</div>` : ''}
        <pre class="p-2.5 rounded-lg bg-black/40 border border-white/5 text-[11px] font-mono text-cyan-300 overflow-x-auto whitespace-pre-wrap">${E(sqlObj.sql || '')}</pre>
        ${sqlObj.chart_spec && rows.length >= 2 && sqlObj.chart_spec.type !== 'table' ? `<div class="h-52 mt-2"><canvas id="${E(canvasId)}"></canvas></div>` : ''}
        ${tableHtml}
      </div>`;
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
    const colors = ['#00E676', '#00F5FF', '#A855F7', '#FFB800', '#FF5F56', '#38BDF8'];
    const c = new Chart(el.getContext('2d'), {
      type: chartType,
      data: {
        labels: rows.map((r) => String(r[xKey] ?? '').slice(0, 24)),
        datasets: [
          {
            label: yKey,
            data: rows.map((r) => Number(r[yKey] || 0)),
            backgroundColor: chartType === 'doughnut' ? rows.map((_, i) => colors[i % colors.length]) : 'rgba(0, 230, 118, 0.65)',
            borderColor: '#00F5FF',
            borderWidth: chartType === 'line' ? 2 : 1,
            borderRadius: chartType === 'bar' ? 4 : 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
        scales:
          chartType === 'doughnut'
            ? undefined
            : {
                x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { display: false } },
                y: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(255,255,255,0.06)' } }
              }
      }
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
      feed.innerHTML = `
        <div class="layer-primary rounded-3xl p-8 border border-white/5 text-center text-[13px] text-ai-muted">
          Chọn một câu hỏi gợi ý ở trên hoặc nhập câu hỏi bất kỳ về quy định ngân hàng (50/2024/TT-NHNN, 18/2024/TT-NHNN, 52/2024/NĐ-CP, 20/2022/TT-NHNN, 32/2024/QH15...) hay truy vấn SQL dữ liệu giao dịch.
        </div>`;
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
        if (e.triageResult && e.triageResult.report) {
          const r = e.triageResult.report;
          const evRows = (r.evidence || [])
            .map(
              (ev) =>
                `<tr class="border-b border-white/5"><td class="py-1.5 pr-3 font-mono text-white">${E(ev.metric)}</td><td class="py-1.5 pr-3 font-mono text-status-alert">${E(ev.observed)}</td><td class="py-1.5 pr-3 font-mono">${E(ev.baseline)}</td><td class="py-1.5">${E(ev.note)}</td></tr>`
            )
            .join('');
          triageHtml = `
            <div class="space-y-3">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-status-alert/20 text-status-alert border border-status-alert/40">RISK: ${E(r.risk_level)}</span>
                <span class="text-[11px] font-mono text-ai-muted">PII redacted: ${e.triageResult.pii_redacted_count || 0} · ${e.triageResult.latency_ms}ms</span>
              </div>
              <div class="text-[13px] text-white leading-relaxed">${E(r.summary)}</div>
              ${evRows ? `<table class="w-full text-[11px] text-ai-muted"><thead><tr class="border-b border-white/10 text-left font-mono text-[10px]"><th>Metric</th><th>Observed</th><th>Baseline</th><th>Note</th></tr></thead><tbody>${evRows}</tbody></table>` : ''}
              ${P._renderCitations(e.triageResult.citations || [])}
            </div>`;
        }

        const ragHtml = e.ragResult
          ? `<div class="text-[11px] font-mono text-ai-muted mb-1">Backend: ${E(e.ragResult.backend)} · mode: ${E(e.ragResult.mode_used)} · corpus: ${e.ragResult.corpus_size} chunks · ${e.ragResult.latency_ms}ms</div>${P._renderCitations(e.ragResult.hits || [])}`
          : '';

        const toolBadges = (e.tools || [])
          .filter((t) => t.status !== 'running')
          .map(
            (t) =>
              `<span class="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[10px] font-mono text-cyan-300">${E(t.tool)} (${E(t.status)})</span>`
          )
          .join('');

        return `
          <article class="layer-primary rounded-3xl p-5 border border-white/10 space-y-3">
            <header class="flex flex-wrap items-center gap-2 text-[12px] border-b border-white/5 pb-2.5">
              <span class="font-mono text-[10px] text-ai-muted">${E(e.askedAt)}</span>
              <span class="px-2 py-0.5 rounded-md bg-status-highlight/15 text-status-highlight font-mono text-[10px] uppercase">${E(e.mode)}</span>
              <span class="font-semibold text-white">${E(e.question)}</span>
            </header>

            ${e.status === 'pending' && !e.answer ? `<div class="text-[12px] font-mono text-status-highlight animate-pulse">${E(e.statusText)}</div>` : ''}
            ${e.error ? `<div class="p-3 rounded-xl bg-status-alert/15 border border-status-alert/30 text-[12px] text-status-alert">${E(e.error)}</div>` : ''}
            ${toolBadges ? `<div class="flex flex-wrap gap-1.5">${toolBadges}</div>` : ''}
            ${e.answer ? `<div class="text-[13px] text-white/95 leading-relaxed whitespace-pre-line">${E(e.answer)}</div>` : ''}
            ${sqlHtmls.join('')}
            ${directSqlHtml}
            ${allCites.length ? P._renderCitations(allCites) : ''}
            ${ragHtml}
            ${triageHtml}
            ${P._renderProposals(e.id, e.proposals)}
            ${
              e.meta
                ? `<footer class="pt-2 border-t border-white/5 flex flex-wrap gap-3 text-[10px] font-mono text-ai-muted">
                    <span>Model: ${E(e.meta.model || '—')}</span>
                    <span>Latency: ${E(e.meta.latency_ms || 0)}ms</span>
                    ${e.meta.total_tokens ? `<span>Tokens: ${E(e.meta.total_tokens)}</span>` : ''}
                    ${e.meta.cache_hit ? '<span class="text-status-highlight">Cache HIT</span>' : ''}
                  </footer>`
                : ''
            }
          </article>`;
      })
      .join('');

    chartsToDraw.forEach(({ cid, sq }) => P._drawDynamicChart(cid, sq));
  }
};

window.AiCopilotPanel = AiCopilotPanel;
