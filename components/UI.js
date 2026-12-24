// neoviet360/components/UI.js
// Shared parts as plain functions that return HTML strings. Styles: styles/components.css. Rules and examples: DESIGN.md.
//
// Escaping: arguments named label, title, text, note, name, value, help, error and placeholder are escaped here.
// Arguments named inner, body, actions and attrs are HTML: escape user data in them with UI.esc().
const UI = {
  CATEGORIES: {
    salary: ['Tiền lương', 'briefcase'],
    income: ['Thu nhập', 'briefcase'],
    food: ['Ăn uống', 'coffee'],
    transfer: ['Chuyển khoản', 'arrow-left-right'],
    bill: ['Hóa đơn', 'receipt-text'],
    shopping: ['Mua sắm', 'shopping-bag'],
    health: ['Sức khỏe', 'heart-pulse'],
    entertainment: ['Giải trí', 'clapperboard'],
    travel: ['Di chuyển', 'car'],
    education: ['Giáo dục', 'graduation-cap'],
    investment: ['Đầu tư', 'trending-up'],
    crypto: ['Đầu tư', 'trending-up'],
    savings: ['Tiết kiệm', 'piggy-bank'],
    loan: ['Khoản vay', 'hand-coins'],
    fx: ['Đổi ngoại tệ', 'arrow-left-right'],
    fees: ['Phí dịch vụ', 'receipt-text']
  },

  // Server messages that are still in English, in plain Vietnamese. First match wins; any other English text becomes the page's own message.
  SERVER_TEXT: [
    [/^insufficient balance/i, 'Số dư không đủ để thực hiện giao dịch này.'],
    [/^source account not found/i, 'Không tìm thấy tài khoản nguồn.'],
    [/^destination account not found/i, 'Không tìm thấy tài khoản nhận. Bạn kiểm tra lại số tài khoản.'],
    [/^cannot transfer to the same account/i, 'Tài khoản nhận trùng với tài khoản nguồn.'],
    [/^(attempt to|request (for|to) |destructive|schema-altering|mutation of|data-modifying|card freeze requested)|blocked|not allowed|only .*select|not permitted/i, 'Câu hỏi này bị chặn vì lý do an toàn. Bạn hỏi theo cách khác nhé.'],
    [/spending limit exceeded/i, 'Vượt hạn mức chi tiêu của thẻ.'],
    [/exceeded your .+ budget/i, 'Khoản này vượt ngân sách bạn đã đặt cho danh mục.'],
    [/failed to fetch|networkerror|load failed|aborted/i, 'Chưa kết nối được máy chủ. Bạn kiểm tra mạng rồi thử lại.'],
    [/rate limit|too many|service is busy|quota|\b429\b/i, 'Có quá nhiều yêu cầu cùng lúc. Bạn chờ một phút rồi thử lại.'],
    [/GEMINI_API_KEY|AI .*(unavailable|not available)/i, 'Trợ lý AI chưa được bật trên máy chủ này.'],
    [/^AI .*error/i, 'Trợ lý AI đang gặp lỗi. Bạn thử lại sau ít phút.'],
    [/proposal has expired/i, 'Đề xuất này đã hết hạn.'],
    [/proposal was already|cannot reject action/i, 'Đề xuất này đã được xử lý trước đó.'],
    [/proposal not found/i, 'Không tìm thấy đề xuất này nữa.'],
    [/^forbidden/i, 'Bạn không có quyền làm việc này.'],
    [/unauthorized|authentication required|session required|invalid or expired token/i, 'Bạn cần đăng nhập lại để tiếp tục.'],
    [/timed out|timeout/i, 'Máy chủ trả lời quá lâu. Bạn thử lại nhé.'],
    [/database|temporarily unavailable/i, 'Cơ sở dữ liệu đang tạm nghỉ. Bạn thử lại sau ít phút.'],
    [/already exists/i, 'Thông tin này đã có trong hệ thống.'],
    [/must be 2-|must be a string between|is required|^invalid|malformed|must be a/i, 'Thông tin gửi đi chưa đúng. Bạn kiểm tra lại các ô đã nhập.'],
    [/not found/i, 'Không tìm thấy thông tin này.']
  ],

  TX_STATUS: { success: 'Thành công', pending: 'Đang xử lý' },

  // ---- Text and numbers ----
  esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  },

  /** 147.730.000 ₫. A negative number gets a real minus sign. */
  money(amount, currency = 'VND') {
    const value = Number(amount) || 0;
    let text;
    try {
      text = formatUtils.currency(Math.abs(value), currency || 'VND');
    } catch {
      text = `${Math.abs(value).toLocaleString('vi-VN')} ${currency}`; // not a currency code Intl knows
    }
    return value < 0 ? `−${text}` : text;
  },

  /** +35.000.000 ₫ or −150.000 ₫, from the transaction type. No sign between the customer's own accounts: nothing was gained or lost. */
  signed(tx) {
    if (Monthly.isOwnTransfer(tx)) return this.money(Math.abs(tx.amount), tx.currency);
    return `${tx.type === 'credit' ? '+' : '−'}${this.money(Math.abs(tx.amount), tx.currency)}`;
  },

  /** 12,5% */
  percent(value, digits = 1) {
    return `${(Number(value) || 0).toLocaleString('vi-VN', { maximumFractionDigits: digits })}%`;
  },

  time(tx) {
    return tx.timestamp || tx.date || '';
  },

  /** 'Hôm nay, 08:30', 'Hôm qua, 08:30' or '14/6/2026', in Vietnam time. */
  day(tx) {
    const date = new Date(this.time(tx));
    if (Number.isNaN(date.getTime())) return 'Không rõ ngày';
    const back = (Date.parse(DemoDates.vnDay()) - Date.parse(DemoDates.vnDay(date))) / 86400000;
    if (back !== 0 && back !== 1) return date.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    return `${back ? 'Hôm qua' : 'Hôm nay'}, ${date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })}`;
  },

  /** "14 thg 6, 2026, 08:30" */
  when(tx) {
    const date = new Date(this.time(tx));
    return Number.isNaN(date.getTime()) ? 'Không rõ thời gian' : date.toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
  },

  /** [label, icon] of a transaction. */
  category(tx) {
    return this.CATEGORIES[tx.category] || ['Khác', tx.type === 'credit' ? 'landmark' : 'credit-card'];
  },

  txIcon(tx) {
    if (/tiết kiệm/i.test(tx.merchant || '')) return 'piggy-bank';
    return tx.category === 'transfer' && !Monthly.isOwnTransfer(tx) ? 'user' : this.category(tx)[1]; // money from or to a person
  },

  /** Newest first; the demo file and the API do not promise an order. */
  newest(count = Infinity, transactions = state.transactions || []) {
    return [...transactions]
      .sort((a, b) => (Date.parse(this.time(b)) || 0) - (Date.parse(this.time(a)) || 0))
      .slice(0, count);
  },

  // ---- Small parts ----
  icon(name, className = '') {
    return NvIcons.svg(name, className);
  },

  /** In-app link: opens the route on click, works as a real link for a new tab. */
  link(page, inner, className = '', attrs = '') {
    return `<a href="#/${page}" data-go="${page}" class="${className}" ${attrs}>${inner}</a>`;
  },

  moreLink(page, label) {
    return this.link(page, `${this.esc(label)}${this.icon('arrow-up-right')}`, 'nv-more-link');
  },

  /** kind: '' (outline) | 'main' (one per view) | 'quiet' | 'danger' | 'danger-main'. go = a route makes it a link. */
  button(label, { kind = '', icon = '', id = '', type = 'button', block = false, go = '', attrs = '' } = {}) {
    const className = `nv-btn ${kind ? `nv-btn-${kind}` : ''} ${block ? 'nv-btn-block' : ''}`;
    const inner = `${icon ? this.icon(icon) : ''}<span>${this.esc(label)}</span>`;
    if (go) return this.link(go, inner, className, `${id ? `id="${id}"` : ''} ${attrs}`);
    return `<button type="${type}" class="${className}" ${id ? `id="${id}"` : ''} ${attrs}>${inner}</button>`;
  },

  /** Shows a spinner in a button and disables it. Returns a function that puts the button back. */
  busy(button, text = 'Đang xử lý…') {
    const before = button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = `${this.icon('loader', 'nv-spin')}<span>${this.esc(text)}</span>`;
    return () => {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.innerHTML = before;
      if (button.ownerDocument.activeElement === button.ownerDocument.body) button.focus({ preventScroll: true }); // disabling it dropped the focus
    };
  },

  /** The words to show for a caught error (or its text): the server's own Vietnamese message, a translation of an English one, or `fallback`. */
  errorText(error, fallback = 'Có lỗi xảy ra. Bạn thử lại nhé.') {
    const text = String((typeof error === 'string' ? error : error?.message) || '').trim();
    if (/[À-ỹĐđ]/.test(text)) return text;
    return this.SERVER_TEXT.find(([pattern]) => pattern.test(text))?.[1] || fallback;
  },

  /** tone: ok | warn | bad | note | '' (grey). The words carry the meaning, the colour only helps. size: '' | 'lg' (read from a metre away). */
  status(label, tone = '', { icon = '', size = '', attrs = '' } = {}) {
    return `<span class="nv-status ${size === 'lg' ? 'nv-status-lg' : ''}" data-tone="${tone}" ${attrs}>${icon ? this.icon(icon) : ''}${this.esc(label)}</span>`;
  },

  /** The label every simulated figure or action keeps. */
  simulated(label = 'Mô phỏng') {
    return this.status(label, 'note', { attrs: 'title="Dữ liệu mô phỏng, không phải tiền thật"' });
  },

  txStatus(tx) {
    return this.status(this.TX_STATUS[tx.status] || 'Thất bại', { success: 'ok', pending: 'warn' }[tx.status] || 'bad');
  },

  /** size: 'lg' (the figure a page is about) | 'md' | ''. sign: show + for money in. */
  amount(value, { currency = 'VND', size = '', sign = false, id = '' } = {}) {
    const text = `${sign && value > 0 ? '+' : ''}${this.money(value, currency)}`;
    return `<span class="nv-amount ${size ? `nv-amount-${size}` : ''} ${sign && value > 0 ? 'nv-in-money' : ''}" style="--len:${text.length}" ${id ? `id="${id}"` : ''}>${this.esc(text)}</span>`;
  },

  /** First letter of the given name, which comes last in Vietnamese; of the first word of a nickname ("Em gái"). Replaces outside avatar images. */
  avatar(name, { size = '', nickname = false } = {}) {
    const words = String(name || '').trim().split(/\s+/);
    const initial = (words[nickname ? 0 : words.length - 1] || 'K').charAt(0).toUpperCase();
    return `<span class="nv-avatar ${size === 'lg' ? 'nv-avatar-lg' : ''}" aria-hidden="true">${this.esc(initial)}</span>`;
  },

  /** A bar for "used so far". Always put the numbers next to it. */
  meter(value, max, label) {
    const share = max > 0 ? (value / max) * 100 : 0;
    return `<span class="nv-meter" data-tone="${share > 100 ? 'bad' : share > 80 ? 'warn' : ''}" role="img" aria-label="${this.esc(label)}: ${this.percent(share, 0)}"><span style="width:${Math.min(100, Math.max(0, share))}%"></span></span>`;
  },

  /** A bar for a part of the whole, 0–100. No warning colours. */
  share(percent, label) {
    return `<span class="nv-meter nv-meter-share" role="img" aria-label="${this.esc(label)}: ${this.percent(percent)}"><span style="width:${Math.min(100, Math.max(0, percent))}%"></span></span>`;
  },

  // ---- Page frame ----
  /** Wraps a whole page. narrow: forms and settings. */
  page(inner, { narrow = false } = {}) {
    return `<div class="nv nv-page ${narrow ? 'nv-page-narrow' : ''}">${inner}</div>`;
  },

  /** back: route to fall back on when there is no history; leave out on the pages of the main menu. simulated: "Mô phỏng" next to the title; tag: other HTML there. */
  pageHead({ title, note = '', back = '', actions = '', simulated = false, tag = '' }) {
    return `<header class="nv-page-head">
      <div class="nv-page-title">${back ? BackButton.render(back) : ''}<div><h1>${this.esc(title)}${simulated ? ` ${this.simulated()}` : ''}${tag ? ` ${tag}` : ''}</h1>${note ? `<p>${this.esc(note)}</p>` : ''}</div></div>
      ${actions ? `<div class="nv-page-actions">${actions}</div>` : ''}
    </header>`;
  },

  section({ title = '', note = '', actions = '', body = '', id = '' }) {
    return `<section class="nv-section" ${id ? `id="${id}"` : ''} ${title ? `aria-label="${this.esc(title)}"` : ''}>
      ${title ? `<div class="nv-section-head"><h2>${this.esc(title)}</h2>${actions}${note ? `<p>${this.esc(note)}</p>` : ''}</div>` : ''}
      ${body}
    </section>`;
  },

  /** Loose content (a form, a table) on a white card of its own. */
  card(body, { className = '', attrs = '' } = {}) {
    return `<div class="nv-card ${className}" ${attrs}>${body}</div>`;
  },

  /** Ways to go, as icons in circles with a name below: [[route, icon, label, title]]. */
  tiles(items, cols = 3) {
    return `<ul class="nv-tiles" style="--cols:${cols}">${items.map(([go, icon, label, title = '']) => `<li>${this.link(go, `<span class="nv-ring">${this.icon(icon)}</span><b>${this.esc(label)}</b>`, 'nv-tile', title ? `title="${this.esc(title)}"` : '')}</li>`).join('')}</ul>`;
  },

  /**
   * Shares of one total, largest first: [[name, percent]], at most six. Put the same names and percents in rows next to it, each with
   * UI.tone(i). A share under 3% has no number in the ring.
   */
  donut(shares, { label, center = '' }) {
    const point = (r, turn) => `${(100 + r * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(100 - r * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`;
    let from = 0;
    const parts = shares.map(([, percent], i) => {
      const to = Math.min(from + percent / 100, from + 0.99999); // a whole circle has no arc
      const [half, mid] = [to - from > 0.5 ? 1 : 0, (from + to) / 2];
      const [x, y] = point(percent < 8 ? 84 : 73, mid).split(' '); // a thin slice is widest near its edge
      const part = `<path d="M${point(98, from)}A98 98 0 ${half} 1 ${point(98, to)}L${point(48, to)}A48 48 0 ${half} 0 ${point(48, from)}Z" style="fill:var(--nv-tone-${i + 1})"/>
        ${percent >= 3 ? `<text x="${x}" y="${y}" class="${i < 2 ? 'nv-donut-light' : ''}">${this.percent(percent)}</text>` : ''}`;
      from += percent / 100;
      return part;
    });
    return `<div class="nv-donut"><svg viewBox="0 0 200 200" role="img" aria-label="${this.esc(`${label}: ${shares.map(([name, percent]) => `${name} ${this.percent(percent)}`).join(', ')}`)}">${parts.join('')}</svg><p>${this.esc(center)}</p></div>`;
  },

  /** The dot that ties a row to its part of UI.donut. */
  tone(i) {
    return `<i class="nv-tone" style="background:var(--nv-tone-${i + 1})"></i>`;
  },

  // ---- Rows ----
  rows(items, attrs = '') {
    return `<ul class="nv-rows" ${attrs}>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
  },

  /**
   * One line of a list. icon in a mint circle, or lead for other HTML (an avatar). value is text, end is HTML (a status, a button).
   * go = opens a route; attrs with tap: true makes it a button (put data-*, id or onclick in attrs).
   */
  row({ icon = '', lead = '', title, note = '', value = '', valueNote = '', valueClass = '', end = '', go = '', tap = false, attrs = '' }) {
    const inner = `${lead || (icon ? `<span class="nv-ring">${this.icon(icon)}</span>` : '')}
      <span class="nv-row-text"><b>${this.esc(title)}</b>${note ? `<small>${this.esc(note)}</small>` : ''}</span>
      ${value ? `<span class="nv-row-value"><b class="${valueClass}">${this.esc(value)}</b>${valueNote ? `<small>${this.esc(valueNote)}</small>` : ''}</span>` : ''}
      ${end ? `<span class="nv-row-end">${end}</span>` : ''}${go && !value && !end ? this.icon('chevron-right') : ''}`;
    if (go) return this.link(go, inner, 'nv-row', attrs);
    return tap ? `<button type="button" class="nv-row" ${attrs}>${inner}</button>` : `<div class="nv-row" ${attrs}>${inner}</div>`;
  },

  /** A transaction from state.transactions; tapping it opens the details. */
  txRow(tx, { when = true } = {}) {
    const [category] = this.category(tx);
    const status = tx.status && tx.status !== 'success' ? ` · ${this.TX_STATUS[tx.status] || 'Thất bại'}` : '';
    const name = tx.merchant || 'Giao dịch';
    const index = (state.transactions || []).indexOf(tx);
    return this.row({
      icon: this.txIcon(tx),
      title: name,
      note: `${category}${status}`,
      value: this.signed(tx),
      valueNote: when ? this.when(tx) : '',
      valueClass: `nv-num ${tx.type === 'credit' ? 'nv-in-money' : ''}`,
      tap: index >= 0,
      attrs: index >= 0 ? `data-tx="${index}" aria-haspopup="dialog" aria-label="Xem chi tiết giao dịch ${this.esc(name)}, ${category}${status}, ${this.signed(tx)}"` : ''
    });
  },

  /** Label and value pairs: [['Trạng thái', 'Thành công'], ...]. For HTML in the value pass { html }. */
  facts(pairs) {
    return `<dl class="nv-facts">${pairs.filter(Boolean).map(([label, value]) => `<div><dt>${this.esc(label)}</dt><dd>${value?.html ?? this.esc(value)}</dd></div>`).join('')}</dl>`;
  },

  // ---- Forms ----
  /**
   * Label on top, help under it, error under that. type: any input type, 'textarea' or 'select' (options: [[value, label], ...]).
   * money: an amount in đồng, grouped while typing; read it with MoneyInput.read(input). icon: at the start.
   * suffix: HTML at the end, such as a show-password button; money already ends with ₫.
   */
  field({ id, label, type = 'text', value = '', help = '', error = '', placeholder = '', required = false, options = [], money = false, icon = '', suffix = '', attrs = '' }) {
    const common = `id="${id}" ${required ? 'required' : ''} aria-describedby="${type === 'date' ? `${id}-date ` : ''}${id}-help ${id}-error" ${error ? 'aria-invalid="true"' : ''} ${attrs}`;
    let control;
    if (type === 'select') {
      control = `<select ${common}>${options.map(([v, text]) => `<option value="${this.esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${this.esc(text)}</option>`).join('')}</select>${this.icon('chevron-down')}`;
    } else if (type === 'textarea') {
      control = `<textarea ${common} placeholder="${this.esc(placeholder)}">${this.esc(value)}</textarea>`;
    } else {
      const text = money ? MoneyInput.group(value) : value;
      control = money
        ? `<input type="text" inputmode="numeric" autocomplete="off" class="nv-input-money" data-money="${text}" value="${text}" placeholder="0" ${common}>${suffix}<span class="nv-input-unit" aria-hidden="true">₫</span>`
        : `<input type="${type}" value="${this.esc(value)}" placeholder="${this.esc(placeholder)}" ${common}>`;
    }
    return `<div class="nv-f ${error ? 'nv-f-bad' : ''}">
      <label for="${id}">${this.esc(label)}</label>
      <div class="nv-input-box">${icon ? this.icon(icon) : ''}${control}${money ? '' : suffix}</div>
      ${type === 'date' ? `<p class="nv-f-date" id="${id}-date" aria-live="polite">${this.dateWords(value)}</p>` : ''}
      <p class="nv-f-help" id="${id}-help" ${help ? '' : 'hidden'}>${this.esc(help)}</p>
      <p class="nv-f-error" id="${id}-error" role="alert" ${error ? '' : 'hidden'}>${this.esc(error)}</p>
    </div>`;
  },

  /** '2027-06-14' → 'Thứ Hai, 14 tháng 6, 2027'. A date field itself follows the language of the browser, which may put the month first. */
  dateWords(value) {
    const date = new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime()) ? 'Chưa chọn ngày' : date.toLocaleDateString('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  },

  /** Sets the error of a UI.field; an empty message clears it. */
  fieldError(id, message = '') {
    const input = document.getElementById(id);
    const line = document.getElementById(`${id}-error`);
    if (!input || !line) return;
    line.textContent = message;
    line.hidden = !message;
    input.closest('.nv-f')?.classList.toggle('nv-f-bad', Boolean(message));
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  },

  /** On/off line. The caller handles the click and calls UI.setToggle(el, on). */
  toggle({ label, note = '', on = false, icon = '', attrs = '' }) {
    return `<button type="button" class="nv-row" role="switch" aria-checked="${on}" ${attrs}>${icon ? `<span class="nv-ring">${this.icon(icon)}</span>` : ''}
      <span class="nv-row-text"><b>${this.esc(label)}</b>${note ? `<small>${this.esc(note)}</small>` : ''}</span><span class="nv-switch" aria-hidden="true"></span></button>`;
  },

  setToggle(el, on) {
    el.setAttribute('aria-checked', String(Boolean(on)));
  },

  /** Choices in one row: filters, periods, views. attr names the data attribute, so data-filter="all" and the like stay as they were. */
  tabs({ label, items, active, attr = 'data-tab', id = '' }) {
    return `<div class="nv-tabs" role="group" aria-label="${this.esc(label)}" ${id ? `id="${id}"` : ''}>${items.map(([value, text, { icon = '', disabled = false } = {}]) =>
      `<button type="button" class="nv-tab" ${attr}="${this.esc(value)}" aria-pressed="${value === active}" ${disabled ? 'disabled' : ''}>${icon ? this.icon(icon) : ''}${this.esc(text)}</button>`).join('')}</div>`;
  },

  /** Marks one button of a UI.tabs group as chosen. */
  setTab(button) {
    const row = button.closest('.nv-tabs');
    row.querySelectorAll('.nv-tab').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
    // Sideways only: scrollIntoView would also move the page when a tab further down is set while drawing.
    const [box, tab] = [row.getBoundingClientRect(), button.getBoundingClientRect()];
    if (tab.left < box.left) row.scrollLeft -= box.left - tab.left;
    else if (tab.right > box.right) row.scrollLeft += tab.right - box.right;
  },

  // ---- States ----
  /** tone: '' (mint, information) | 'warn' | 'bad'. title is optional; body is HTML under the text. */
  notice(text, { tone = '', title = '', icon = '', body = '', attrs = '' } = {}) {
    const mark = icon || { warn: 'triangle-alert', bad: 'circle-alert' }[tone] || 'info';
    return `<div class="nv-notice" data-tone="${tone}" ${tone === 'bad' ? 'role="alert"' : ''} ${attrs}>${this.icon(mark)}<div>${title ? `<b>${this.esc(title)}</b><br>` : ''}${this.esc(text)}${body}</div></div>`;
  },

  empty(title, { text = '', icon = 'inbox', action = '' } = {}) {
    return `<div class="nv-blank"><span class="nv-ring">${this.icon(icon)}</span><b>${this.esc(title)}</b>${text ? `<p>${this.esc(text)}</p>` : ''}${action}</div>`;
  },

  /** Something failed to load. Give the retry button an id through retryId and bind it. */
  problem(text, { retryId = '', retry = 'Thử lại' } = {}) {
    return `<div class="nv-problem" role="status"><p>${this.esc(text)}</p>${retryId ? `<button type="button" class="nv-retry" id="${retryId}">${this.esc(retry)}</button>` : ''}</div>`;
  },

  loading(count = 3, label = 'Đang tải…') {
    return `<ul class="nv-rows" role="status" aria-label="${this.esc(label)}">${'<li class="nv-wait"></li>'.repeat(count)}</ul>`;
  },

  /**
   * For a dialog whose figures need every transaction: true at once when they are here, true after loading (with a waiting dialog),
   * false when the dialog must not open: it was closed meanwhile, or loading failed and the dialog offers `retry`.
   */
  async whenHistory(title, retry) {
    if (state.historyComplete) return true;
    const waiting = this.dialog({ title, body: `<div id="history-wait">${this.loading(4, 'Đang tải lịch sử giao dịch…')}</div>` });
    const loaded = await state.loadHistory();
    if (!waiting.querySelector('#history-wait')) return false;
    if (loaded) return true;
    waiting.querySelector('#history-wait').innerHTML = this.problem('Chưa tải được lịch sử giao dịch.', { retryId: 'btn-history-wait-retry' });
    waiting.querySelector('#btn-history-wait-retry').addEventListener('click', retry);
    return false;
  },

  // ---- Dialog: a sheet on phones, a centred box from 600px ----
  /** size: md | lg | 2xl | 4xl. actions: buttons for the footer, main one last. Close with Modal.close() or data-do="close". */
  dialog({ title, body, actions = '', size = 'md', className = '' }) {
    return Modal.open(`<div class="nv nv-dialog">
      <div class="nv-dialog-head"><h2 id="nv-dialog-title">${this.esc(title)}</h2>
        <button type="button" class="nv-tool" data-do="close" aria-label="Đóng">${this.icon('x')}</button></div>
      <div class="nv-dialog-body">${body}</div>
      ${actions ? `<div class="nv-dialog-foot">${actions}</div>` : ''}
    </div>`, size, { className });
  },

  /**
   * The last look before simulated money leaves. `pay` runs once per press; when it fails the reason shows here and can be tried again.
   * Resolves with the result of `pay`, or null when the person closed the box.
   */
  confirmPay({ amount, facts, pay, failed }) {
    return new Promise((resolve) => {
      const box = this.dialog({
        title: 'Xem lại trước khi trả',
        body: `${this.amount(amount, { size: 'md' })}${this.facts(facts)}<div id="confirm-pay-problem"></div>`,
        actions: `${this.button('Quay lại', { attrs: 'data-do="close"' })}${this.button('Trả tiền', { kind: 'main', id: 'btn-confirm-pay' })}`
      });
      const button = box.querySelector('#btn-confirm-pay');
      const gone = new MutationObserver(() => {
        if (button.isConnected) return;
        gone.disconnect();
        if (!button.disabled) resolve(null);
      });
      gone.observe(box, { childList: true });
      button.addEventListener('click', async () => {
        const ready = this.busy(button);
        const problem = box.querySelector('#confirm-pay-problem');
        problem.replaceChildren();
        try {
          resolve((await pay()) || null);
        } catch (error) {
          ready();
          if (problem.isConnected) problem.innerHTML = this.notice(this.errorText(error, failed), { tone: 'bad', title: 'Chưa trả được' });
          else resolve(null);
        }
      });
    });
  },

  /** Đồng for one unit of another currency; small ones keep two decimals: 1 KRW = 19,46 ₫. */
  rate(value) {
    return value >= 1000 ? this.money(value) : `${value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ₫`;
  }
};

window.UI = UI;

// The words under every date field follow what is chosen, also after form.reset().
const showDateWords = (input) => {
  const line = input.type === 'date' && document.getElementById(`${input.id}-date`);
  if (line) line.textContent = UI.dateWords(input.value);
};
document.addEventListener('input', (e) => showDateWords(e.target));
document.addEventListener('reset', (e) => setTimeout(() => [...e.target.elements].forEach(showDateWords)));
