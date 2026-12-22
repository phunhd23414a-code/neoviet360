// neoviet360/ecosystem/chatbot.js
// One conversation with the assistant, kept in state.chatHistory until sign-out.
// A message: { role: 'user' | 'model', parts: [{ text }], note?, retry? }. note says where an answer came from when it is not the AI.
const ChatbotPage = {
  HINT: 'Hỏi về chi tiêu, tiết kiệm…',
  SUGGESTIONS: ['Số dư của tôi còn bao nhiêu?', 'Làm sao để chi tiêu ít hơn?', 'Nên bắt đầu tiết kiệm thế nào?'],

  _run: null, // the question being answered; replaced or cleared to ignore a late answer
  _recognition: null,

  /** The question in progress in this conversation. One left over from a session that signed out does not count. */
  running: () => (ChatbotPage._run && ChatbotPage._run.history === state.chatHistory ? ChatbotPage._run : null),

  /** An answer written in advance, for when the assistant cannot be reached. */
  buildLocalFallbackReply: (message) => {
    const lower = String(message || '').toLowerCase();
    const accounts = (Array.isArray(window.state?.accounts) ? window.state.accounts : []).filter((a) => (a.currency || 'VND') === 'VND');
    const balance = accounts.length
      ? `Tổng số dư các tài khoản tiền đồng của bạn là ${UI.money(accounts.reduce((sum, a) => sum + Number(a.balance || 0), 0))}.`
      : 'Mình chưa xem được số dư của bạn lúc này.';

    if (lower.includes('số dư') || lower.includes('tài khoản')) {
      return `${balance} Bạn nên dành ít nhất 20% thu nhập mỗi tháng cho tiết kiệm.`;
    }
    if (lower.includes('tiết kiệm') || lower.includes('mục tiêu')) {
      return 'Một cách dễ bắt đầu là quy tắc 50/30/20:\n- 50% cho chi tiêu thiết yếu\n- 30% cho nhu cầu cá nhân\n- 20% để tiết kiệm và đầu tư\n\nHãy chuyển tiền tiết kiệm ngay ngày nhận lương.';
    }
    if (lower.includes('chi tiêu') || lower.includes('ngân sách')) {
      return 'Bạn xem tiền đã chi vào đâu ở trang Phân tích, rồi đặt hạn mức cho ăn uống và mua sắm ở trang Ngân sách.';
    }
    if (lower.includes('đầu tư') || lower.includes('crypto')) {
      return 'Trước khi bỏ tiền vào tài sản rủi ro như cổ phiếu hoặc tiền mã hóa, hãy có quỹ dự phòng đủ 3 đến 6 tháng sinh hoạt. Sau đó chia nhỏ khoản đầu tư và mua định kỳ.';
    }
    return `${balance} Bạn muốn xem chi tiêu tháng này, lập ngân sách hay lên kế hoạch tiết kiệm?`;
  },

  render: (container) => {
    ChatbotPage._recognition?.abort();
    container.innerHTML = `<div class="nv nv-page nv-page-narrow !pb-0">
      <div id="chat-box" class="flex flex-col h-[70dvh] min-h-[240px]">
        ${UI.pageHead({ title: 'Hỏi NeoViet AI', note: 'AI có thể trả lời sai. Hãy kiểm tra lại trước khi quyết định.', back: 'dashboard' })}
        <div id="chat-messages" class="relative flex-1 min-h-0 overflow-y-auto overscroll-contain py-2" role="log" aria-label="Cuộc trò chuyện" tabindex="0"></div>
        <form id="chat-form" class="flex flex-none items-end gap-2 pt-3 pb-3 border-0 border-t border-solid">
          <button type="button" id="btn-voice-chat" class="nv-tool flex-none !min-w-[48px] !h-[50px]" aria-label="Nói câu hỏi" aria-pressed="false">${UI.icon('mic')}</button>
          <div class="nv-input-box flex-1 min-w-0">
            <textarea id="chat-input" rows="1" class="!min-h-0 !h-[48px] max-h-[132px] !resize-none" aria-label="Câu hỏi của bạn" placeholder="${ChatbotPage.HINT}" autocomplete="off" enterkeyhint="send"></textarea>
          </div>
          <button type="submit" id="btn-send-chat" class="nv-btn nv-btn-main flex-none !min-h-[50px] !px-4"></button>
        </form>
      </div>
    </div>`;

    ChatbotPage.renderHistory();
    ChatbotPage.showBusy();
    ChatbotPage.bindEvents();
    ChatbotPage.fit();
  },

  /** Ends the box right above the phone bar, or above the keyboard while it is open. */
  fit: () => {
    const box = document.getElementById('chat-box');
    if (!box) return;
    const view = window.visualViewport;
    const keyboard = view && window.innerHeight - view.height > 120;
    const bar = document.querySelector('.nv-bottom')?.offsetHeight || 0;
    const bottom = keyboard ? view.offsetTop + view.height : window.innerHeight - bar;
    box.style.height = `${Math.max(240, Math.round(bottom - box.getBoundingClientRect().top))}px`;
  },

  // ---- Messages ----
  /** The assistant's text as paragraphs, lists and bold. Everything is escaped first; only these tags are ever added. */
  format: (text) => {
    const inline = (line) => UI.esc(line).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<span class="nv-code">$1</span>');
    const out = [];
    let list = null;
    const endList = () => {
      if (list) out.push(`<${list.tag} class="grid gap-1.5 !pl-6 ${list.tag === 'ol' ? '!list-decimal' : '!list-disc'}" ${list.start > 1 ? `start="${list.start}"` : ''}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.tag}>`);
      list = null;
    };
    String(text || '').split(/\r?\n/).forEach((raw) => {
      const line = raw.trim();
      const item = line.match(/^(?:[-*•]|(\d{1,3})[.)])\s+(.+)$/);
      if (item) {
        const tag = item[1] ? 'ol' : 'ul';
        if (list?.tag !== tag) {
          endList();
          list = { tag, start: Number(item[1]) || 1, items: [] };
        }
        list.items.push(inline(item[2]));
      } else if (line) {
        endList();
        const heading = line.match(/^#{1,6}\s+(.+)$/);
        out.push(heading ? `<p><b>${inline(heading[1].replace(/\*\*/g, ''))}</b></p>` : `<p>${inline(line)}</p>`);
      }
    });
    endList();
    return out.join('');
  },

  message: (msg, index) => {
    const text = msg.parts?.[0]?.text || '';
    if (msg.role === 'user') {
      return `<div class="flex justify-end" data-message="user"><p class="max-w-[85%] px-4 py-3 rounded-2xl !bg-[var(--nv-band)] whitespace-pre-wrap [overflow-wrap:anywhere]"><span class="nv-sr">Bạn: </span>${UI.esc(text)}</p></div>`;
    }
    return `<div class="flex items-start gap-3" data-message="model">
      <span class="nv-in-money mt-0.5 text-[20px]">${UI.icon('spark')}</span>
      <div class="min-w-0 flex-1 grid gap-2.5 [overflow-wrap:anywhere]"><span class="nv-sr">NeoViet AI: </span>${ChatbotPage.format(text)}
        ${msg.note ? `<p class="nv-small nv-muted">${UI.esc(msg.note)}</p>` : ''}
        ${msg.retry ? `<div><button type="button" class="nv-retry" data-retry="${index}">Hỏi lại</button></div>` : ''}</div>
    </div>`;
  },

  renderHistory: () => {
    const box = document.getElementById('chat-messages');
    if (!box) return;
    const history = state.chatHistory || [];
    box.innerHTML = history.length
      ? `<div id="chat-list" class="grid gap-6 pb-4">${history.map(ChatbotPage.message).join('')}</div>`
      : `<div id="chat-list" class="grid gap-6 pb-4">
          ${ChatbotPage.message({ role: 'model', parts: [{ text: 'Chào bạn, mình là trợ lý AI của NeoViet 360. Bạn muốn hỏi gì về tiền của mình?' }] })}
          <div id="chat-suggestions">${UI.rows(ChatbotPage.SUGGESTIONS.map((q) => UI.row({ title: q, tap: true, end: UI.icon('arrow-up-right', 'nv-in-money'), attrs: `data-ask="${UI.esc(q)}"` })))}</div>
        </div>`;
    ChatbotPage.scroll();
  },

  /** Adds the newest message only, so a screen reader hears just that one. */
  append: () => {
    const list = document.getElementById('chat-list');
    const history = state.chatHistory || [];
    if (!list || !history.length) return;
    document.getElementById('chat-suggestions')?.remove();
    list.insertAdjacentHTML('beforeend', ChatbotPage.message(history[history.length - 1], history.length - 1));
    ChatbotPage.scroll();
  },

  /** Puts the last question at the top, so a long answer is read from its beginning. */
  scroll: () => {
    const box = document.getElementById('chat-messages');
    const asked = box && [...box.querySelectorAll('[data-message="user"]')].pop();
    if (asked) box.scrollTop = asked.offsetTop - 8;
  },

  /** The waiting line and the send / stop button follow _run. */
  showBusy: () => {
    const button = document.getElementById('btn-send-chat');
    if (!button) return;
    const busy = Boolean(ChatbotPage.running());
    button.innerHTML = UI.icon(busy ? 'square' : 'send');
    button.setAttribute('aria-label', busy ? 'Dừng trả lời' : 'Gửi câu hỏi');
    document.getElementById('chat-wait')?.remove();
    if (busy) {
      document.getElementById('chat-list').insertAdjacentHTML('beforeend',
        `<p id="chat-wait" class="nv-muted flex items-center gap-3"><span class="nv-in-money text-[20px]">${UI.icon('loader', 'nv-spin')}</span>Đang trả lời…</p>`);
      ChatbotPage.scroll();
    }
  },

  // ---- Asking ----
  stop: () => {
    if (!ChatbotPage.running()) return;
    const { text, abort } = ChatbotPage._run;
    ChatbotPage._run = null; // an answer still on its way is dropped
    abort.abort();
    ChatbotPage.showBusy();
    state.chatHistory.push({ role: 'model', parts: [{ text: 'Đã dừng trả lời.' }], retry: text });
    ChatbotPage.append();
  },

  ask: async (text) => {
    if (!text || ChatbotPage.running()) return;
    if (!state.chatHistory) state.chatHistory = [];

    const history = state.chatHistory;
    ChatbotPage._run?.abort.abort(); // one left over from a session that signed out
    const run = { text, history, abort: new AbortController() };
    ChatbotPage._run = run;
    history.push({ role: 'user', parts: [{ text }] });
    ChatbotPage.append();
    ChatbotPage.showBusy();

    const answer = await ChatbotPage.fetchAnswer(text, history, run.abort.signal);

    // Stopped, or signed out meanwhile (sign-out starts a new history): the answer belongs to nobody.
    const mine = ChatbotPage._run === run;
    if (mine) {
      ChatbotPage._run = null;
      ChatbotPage.showBusy();
    }
    if (!mine || state.chatHistory !== history) return;
    history.push(answer);
    ChatbotPage.append();
  },

  /** Backend first, then Gemini if a client key was set, then an answer written in advance that says so. Never throws. */
  fetchAnswer: async (text, history, signal) => {
    const reply = (value, extra = {}) => ({ role: 'model', parts: [{ text: value }], ...extra });
    try {
      if (window.api?.external?.chat) {
        try {
          const result = await window.api.external.chat(text, { signal });
          if (result?.reply) {
            return reply(result.reply, result.source === 'smart_assistant' ? { note: 'Câu trả lời theo mẫu có sẵn, không phải do AI viết.' } : {});
          }
        } catch (backendErr) {
          if (signal?.aborted) return null;
          console.warn('Backend AI chat unavailable, falling back:', backendErr?.message);
        }
      }

      if (typeof CONFIG !== 'undefined' && CONFIG.GEMINI_API_KEY) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${CONFIG.GEMINI_API_KEY}`, {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: 'Bạn là trợ lý AI cao cấp của hệ sinh thái ngân hàng số NeoViet 360. Trả lời ngắn gọn, chuyên nghiệp, thông minh bằng tiếng Việt.' }] },
            contents: history.map(({ role, parts }) => ({ role, parts }))
          })
        });
        const data = window.api?.safeParseResponse
          ? await window.api.safeParseResponse(res)
          : await res.json();
        const direct = !data?.error && data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (direct) return reply(direct);
      }
    } catch (error) {
      console.warn('Chatbot error:', error?.message);
    }
    return reply(ChatbotPage.buildLocalFallbackReply(text), { note: 'Chưa kết nối được trợ lý AI. Đây là câu trả lời soạn sẵn.', retry: text });
  },

  bindEvents: () => {
    const input = document.getElementById('chat-input');
    const form = document.getElementById('chat-form');
    const grow = () => {
      input.style.setProperty('height', '48px', 'important');
      input.style.setProperty('height', `${Math.min(132, Math.max(48, input.scrollHeight))}px`, 'important');
    };

    input.addEventListener('input', grow);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return; // isComposing: a Vietnamese keyboard is still building the word
      e.preventDefault();
      if (!ChatbotPage.running()) form.requestSubmit();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (ChatbotPage.running()) {
        ChatbotPage.stop();
        return;
      }
      const text = input.value.trim();
      if (text) {
        input.value = '';
        grow();
        ChatbotPage.ask(text);
      }
      input.focus({ preventScroll: true });
    });
    document.getElementById('chat-messages').addEventListener('click', (e) => {
      const button = e.target.closest('[data-ask], [data-retry]');
      if (!button) return;
      ChatbotPage.ask(button.dataset.ask || state.chatHistory[Number(button.dataset.retry)]?.retry);
    });

    if (!ChatbotPage._fitting) {
      ChatbotPage._fitting = true; // once for the app; fit() does nothing on other pages
      window.addEventListener('resize', ChatbotPage.fit);
      window.visualViewport?.addEventListener('resize', ChatbotPage.fit);
    }
    ChatbotPage.bindVoice(input, grow);
  },

  bindVoice: (input, grow) => {
    const voiceBtn = document.getElementById('btn-voice-chat');
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      voiceBtn.hidden = true;
      return;
    }

    const recognition = new SpeechRecognition();
    ChatbotPage._recognition = recognition;
    recognition.lang = 'vi-VN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    let isListening = false;
    const show = (listening) => {
      isListening = listening;
      voiceBtn.setAttribute('aria-pressed', String(listening));
      voiceBtn.setAttribute('aria-label', listening ? 'Dừng nghe' : 'Nói câu hỏi');
      voiceBtn.classList.toggle('nv-bad', listening);
      voiceBtn.innerHTML = UI.icon(listening ? 'mic-off' : 'mic');
      input.placeholder = listening ? 'Đang nghe…' : ChatbotPage.HINT;
    };

    voiceBtn.addEventListener('click', () => {
      if (isListening) recognition.stop();
      else recognition.start();
    });
    recognition.onstart = () => show(true);
    recognition.onend = () => show(false);
    recognition.onresult = (event) => {
      input.value = event.results[0][0].transcript;
      grow();
    };
    recognition.onerror = (event) => {
      if (event.error === 'aborted') return;
      Toast.error(event.error === 'not-allowed' ? 'Trình duyệt chưa cho phép dùng micro.'
        : event.error === 'no-speech' ? 'Chưa nghe thấy gì. Bạn thử nói lại nhé.' : 'Chưa nghe được. Bạn gõ câu hỏi giúp nhé.');
      recognition.stop();
    };
  }
};

window.ChatbotPage = ChatbotPage;
