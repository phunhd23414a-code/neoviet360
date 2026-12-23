// Amount fields and split shares, driven through the real app (see harness.js).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

let app;
let input;
before(async () => {
  app = await openApp({ routes: liveBackend({ 'POST /api/split-bills': ({ body }) => ({ status: 201, body }) }).routes });
  await signIn(app);
  app.window.router.navigate('split-bill');
  await app.waitFor(() => app.document.getElementById('split-total'), 'the split bill form');
  input = app.byId('split-total');
  input.focus();
});
after(() => app.close());

/** What the browser does for one key: change the text, move the caret, then fire "input". */
function key(value, caret, inputType) {
  input.value = value;
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new app.window.InputEvent('input', { bubbles: true, inputType }));
  return `${input.value.slice(0, input.selectionStart)}|${input.value.slice(input.selectionStart)}`;
}

describe('amount field', () => {
  it('groups digits while typing and keeps the caret between the same digits', () => {
    assert.equal(key('1', 1, 'insertText'), '1|');
    assert.equal(key('1234', 4, 'insertText'), '1.234|');
    assert.equal(key('19.234', 2, 'insertText'), '19|.234');
    assert.equal(key('195.234', 3, 'insertText'), '195|.234');
    assert.equal(key('1957.234', 4, 'insertText'), '1.957|.234');
    assert.equal(app.window.eval("MoneyInput.read(document.getElementById('split-total'))"), 1957234);
  });

  it('deletes the digit next to a dot when the dot is deleted', () => {
    key('', 0, 'deleteContentBackward');
    key('12345', 5, 'insertText'); // 12.345
    assert.equal(key('12345', 2, 'deleteContentBackward'), '1|.345');
    key('12345', 5, 'insertText');
    assert.equal(key('12345', 2, 'deleteContentForward'), '1.2|45');
  });

  it('ignores letters, leading zeros and a sixteenth digit', () => {
    key('', 0, 'deleteContentBackward');
    assert.equal(key('00a5', 4, 'insertText'), '5|');
    key('123456789012345', 15, 'insertText');
    assert.equal(key('123.456.789.012.3459', 20, 'insertText'), '123.456.789.012.345|');
  });

  it('understands pasted amounts with separators, decimals and a currency sign', () => {
    const clean = (text) => app.window.eval(`MoneyInput.clean(${JSON.stringify(text)})`);
    assert.deepEqual(['1.500.000 ₫', '1,500,000', '1500000.00', '1.500.000,00 đ', '1 500 000', 'abc'].map(clean),
      ['1500000', '1500000', '1500000', '1500000', '1500000', '']);
  });
});

describe('split bill', () => {
  it('adds up to the bill: the person who paid takes what does not divide', async () => {
    app.type('split-total', '100000');
    const friends = [...app.document.querySelectorAll('.friend-item')];
    friends[0].click();
    friends[1].click();
    assert.ok(app.shows('bạn trả thêm 1 ₫'));
    app.byId('btn-split').click();
    const [sent] = await app.waitFor(() => app.sent('POST', '/api/split-bills').length && app.sent('POST', '/api/split-bills'), 'the request');
    assert.deepEqual([sent.body.totalAmount, ...sent.body.members.map((m) => m.amount)], [100000, 33333, 33333]);
    await app.waitFor(() => app.shows('33.334 ₫'), 'the share of the person who paid');
  });
});
