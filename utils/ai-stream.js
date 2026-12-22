// NeoViet 360 — Client for SSE Streaming Copilot, Guarded NL2SQL, Hybrid pgvector RAG & HITL Actions
const aiClient = (() => {
  const getBase = () => {
    const b =
      (window.CONFIG && window.CONFIG.API_BASE) ||
      (window.ENV && window.ENV.API_URL) ||
      window.API_URL ||
      '';
    return String(b).replace(/\/+$/, '');
  };

  const authHeaders = () => {
    const token =
      (window.api && window.api.token) ||
      sessionStorage.getItem('neoviet_token') ||
      sessionStorage.getItem('neoviet_access_token') ||
      localStorage.getItem('neoviet_access_token') ||
      localStorage.getItem('neoviet_token') ||
      localStorage.getItem('token') ||
      '';
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const jsonFetch = async (path, init = {}, timeoutMs = 32000) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(`${getBase()}${path}`, {
        ...init,
        signal: ctrl ? ctrl.signal : undefined,
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...authHeaders(),
          ...(init.headers || {})
        }
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (e) {
        data = null;
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: (data && (data.blocked_reason || data.message || data.error)) || `HTTP ${res.status}`,
          data
        };
      }
      return { ok: true, status: res.status, data };
    } catch (err) {
      const aborted = err && err.name === 'AbortError';
      return { ok: false, status: 0, error: aborted ? 'Yêu cầu quá thời gian chờ.' : 'Lỗi kết nối máy chủ AI.' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const streamCopilot = async (question, history, handlers = {}) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 48000) : null;
    try {
      const res = await fetch(`${getBase()}/api/ai/stream`, {
        method: 'POST',
        signal: ctrl ? ctrl.signal : undefined,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...authHeaders()
        },
        body: JSON.stringify({ question, history: history || [] })
      });

      if (!res.ok || !res.body) {
        const text = await res.text();
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(text);
          msg = parsed.message || parsed.error || msg;
        } catch (e) {
          /* ignore */
        }
        if (handlers.onError) handlers.onError({ message: msg });
        return { ok: false, error: msg };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          const lines = frame.split('\n');
          let eventName = 'message';
          const dataLines = [];
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          let payload = {};
          try {
            payload = JSON.parse(dataLines.join('\n'));
          } catch (e) {
            payload = { raw: dataLines.join('\n') };
          }
          if (eventName === 'status' && handlers.onStatus) handlers.onStatus(payload);
          else if (eventName === 'tool' && handlers.onTool) handlers.onTool(payload);
          else if (eventName === 'delta' && handlers.onDelta) handlers.onDelta(payload);
          else if (eventName === 'artifact' && handlers.onArtifact) handlers.onArtifact(payload);
          else if (eventName === 'action_proposal' && handlers.onActionProposal) handlers.onActionProposal(payload);
          else if (eventName === 'error' && handlers.onError) handlers.onError(payload);
          else if (eventName === 'done' && handlers.onDone) handlers.onDone(payload);
        }
      }
      return { ok: true };
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? 'Trợ lý AI trả lời quá lâu. Bạn thử lại nhé.' : 'Chưa kết nối được trợ lý AI. Bạn thử lại nhé.';
      if (handlers.onError) handlers.onError({ message: msg });
      return { ok: false, error: msg };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return {
    runSql: (question) => jsonFetch('/api/ai/sql', { method: 'POST', body: JSON.stringify({ question }) }),
    searchKb: (q, mode = 'hybrid', k = 5) =>
      jsonFetch(`/api/ai/kb/search?q=${encodeURIComponent(q)}&mode=${encodeURIComponent(mode)}&k=${k}`, { method: 'GET' }, 15000),
    runTriage: (alert, question) =>
      jsonFetch('/api/ai/triage', { method: 'POST', body: JSON.stringify({ alert, question }) }),
    confirmAction: (actionId) => jsonFetch(`/api/ai/actions/${encodeURIComponent(actionId)}/confirm`, { method: 'POST' }, 15000),
    rejectAction: (actionId) => jsonFetch(`/api/ai/actions/${encodeURIComponent(actionId)}/reject`, { method: 'POST' }, 15000),
    streamCopilot
  };
})();

window.aiClient = aiClient;
