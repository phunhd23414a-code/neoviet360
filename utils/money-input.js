// neoviet360/utils/money-input.js
// Fields for an amount in đồng show 1.000.000 while the person types. UI.field({ money: true }) makes one (data-money).
// Plain markup may say <input type="number" data-money="">: it works as it is and becomes a grouped field here.
// Read the number with MoneyInput.read(input), never with Number(input.value).
const MoneyInput = {
  MAX_DIGITS: 15, // more than this is not an exact number in JavaScript

  digits: (text) => String(text ?? '').replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, MoneyInput.MAX_DIGITS),

  group: (text) => MoneyInput.digits(text).replace(/\B(?=(\d{3})+$)/g, '.'),

  /** The whole number in the field; 0 when it is empty. */
  read: (input) => Number(MoneyInput.digits(input?.value)),

  /** Changes the amount from code. Handlers of "input" are not called. */
  set: (input, amount) => {
    input.value = MoneyInput.group(amount);
    input.dataset.money = input.value;
  },

  /**
   * A whole amount from the clipboard, a link or autofill: "1.500.000,00 đ" or "1500000.00". The part after the last mark is decimals
   * when it is one or two digits long, and is dropped. A negative number is not an amount: ''.
   */
  clean: (text) => (/^\s*[-−]/.test(text) ? '' : MoneyInput.digits(String(text).trim().replace(/[^\d]+$/, '').replace(/[.,]\d{1,2}$/, ''))),

  /** A number field cannot show dots, so it becomes a text field with the number keyboard. */
  upgrade: (input) => {
    if (input.type !== 'number') return;
    input.type = 'text';
    if (input.value) MoneyInput.set(input, input.value);
  },

  /** Groups what was typed and keeps the caret between the same two digits. data-money holds the text before this change. */
  format: (input, inputType = '') => {
    if (input.type === 'number') input.type = 'text';
    const caret = input.selectionStart ?? input.value.length;
    let before = MoneyInput.digitsBefore(input.value, caret);
    // Not typed key by key: read the text as one amount instead of dropping the marks ("1000.5" is not 10.005).
    let digits = /^(insert(Text|Composition)|delete)/.test(inputType) ? input.value.replace(/\D/g, '') : MoneyInput.clean(input.value);
    // Deleting a dot deletes the digit next to it, otherwise the key would seem to do nothing.
    if (input.value.length < (input.dataset.money || '').length && digits === MoneyInput.digits(input.dataset.money)) {
      if (inputType === 'deleteContentBackward' && before > 0) {
        digits = digits.slice(0, before - 1) + digits.slice(before);
        before -= 1;
      } else if (inputType === 'deleteContentForward') {
        digits = digits.slice(0, before) + digits.slice(before + 1);
      }
    }
    if (digits.length > MoneyInput.MAX_DIGITS && inputType.startsWith('insert')) { // one digit too many: keep the amount as it was
      const kept = MoneyInput.digits(input.dataset.money);
      before -= digits.length - kept.length;
      digits = kept;
    }
    before -= digits.length - digits.replace(/^0+(?=\d)/, '').length; // leading zeros go away
    const text = MoneyInput.group(digits);
    if (text !== input.value) {
      input.value = text;
      let at = 0;
      for (let seen = 0; at < text.length && seen < before; at += 1) if (text[at] !== '.') seen += 1;
      if (input.ownerDocument.activeElement === input) input.setSelectionRange(at, at);
    }
    input.dataset.money = text;
  },

  digitsBefore: (text, caret) => text.slice(0, caret).replace(/\D/g, '').length,

  listen: () => {
    new MutationObserver(() => document.querySelectorAll('input[type="number"][data-money]').forEach(MoneyInput.upgrade))
      .observe(document.documentElement, { childList: true, subtree: true });
    // Capture: the text is grouped before the page's own handler reads it.
    document.addEventListener('input', (e) => {
      if (e.target.matches?.('input[data-money]')) MoneyInput.format(e.target, e.inputType);
    }, true);
    document.addEventListener('paste', (e) => {
      if (!e.target.matches?.('input[data-money]')) return;
      e.preventDefault();
      const text = MoneyInput.clean(e.clipboardData?.getData('text'));
      if (text) document.execCommand('insertText', false, text); // keeps undo, and fires "input"
    }, true);
  }
};

window.MoneyInput = MoneyInput;
MoneyInput.listen();
