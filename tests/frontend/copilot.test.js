// Staff assistant: proposals, answers without data and the user's own spending, with the new API and the old one.
const { afterEach, it } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, squash } = require('./harness');

let app;
afterEach(() => app?.close());

const proposal = { action_id: 'act_1', action_type: 'FREEZE_CARD', target_id: 'card-raw-id', params: { label: 'DEBIT •••• 1111' }, reason: 'Nghi ngờ', status: 'PENDING' };
async function panel(entry, routes = {}) {
  app = await openApp({ routes });
  const host = app.document.createElement('div');
  app.document.body.append(host);
  const P = app.window.AiCopilotPanel;
  P._entries = [{ id: 1, question: 'Hỏi', askedAt: '', status: 'done', tools: [], artifacts: [], proposals: [], ...entry }];
  P.render(host);
  return { P, text: () => squash(host.textContent), host };
}
const confirm = (status, body) => ({ 'POST /api/ai/actions/act_1/confirm': () => ({ status, body }) });

it('a confirmed action shows the message of the server', async () => {
  const { P, text } = await panel({ proposals: [{ ...proposal }] }, confirm(200, { ok: true, message: 'Đã khóa thẻ DEBIT •••• 1111.', proposal: { ...proposal, status: 'EXECUTED' } }));
  assert.ok(text().includes('DEBIT •••• 1111') && !text().includes('card-raw-id'));
  await P.handleHitlDecision(1, 'act_1', 'confirm');
  assert.ok(text().includes('Đã thực hiện') && text().includes('Đã khóa thẻ'));
});

it('a confirmed action that changed nothing is shown as failed, never as done', async () => {
  const { P, text } = await panel({ proposals: [{ ...proposal }] }, confirm(404, { ok: false, message: 'Không tìm thấy thẻ này nữa nên chưa khóa thẻ nào.', proposal: { ...proposal, status: 'FAILED' } }));
  await P.handleHitlDecision(1, 'act_1', 'confirm');
  assert.ok(text().includes('Chưa thực hiện được') && text().includes('chưa khóa thẻ nào'));
  assert.ok(!text().includes('Đã thực hiện') && !text().includes('Duyệt và thực hiện'));
});

it('an expired proposal says so; the old API without message still works', async () => {
  const { P, text } = await panel({ proposals: [{ ...proposal }] }, confirm(410, { ok: false, error: 'Đề xuất đã hết hạn.', proposal: { ...proposal, status: 'EXPIRED' } }));
  await P.handleHitlDecision(1, 'act_1', 'confirm');
  assert.ok(text().includes('Đã hết hạn'));
  app.close();
  const old = await panel({ proposals: [{ ...proposal, params: {} }] }, confirm(200, { ok: true, proposal: { ...proposal, params: {}, status: 'EXECUTED' } }));
  assert.ok(old.text().includes('card-raw-id'));
  await old.P.handleHitlDecision(1, 'act_1', 'confirm');
  assert.ok(old.text().includes('Đã thực hiện'));
});

it('an answer without a query result does not look verified', async () => {
  const none = await panel({ sqlResult: { ok: false, execution_mode: 'no_data', explanation: 'Kho dữ liệu đang trống.', sql: 'SELECT 1', rows: [] } });
  assert.ok(none.text().includes('Kho dữ liệu đang trống.') && !none.text().includes('SQL đã kiểm tra'));
  app.close();
  const live = await panel({ sqlResult: { ok: true, execution_mode: 'live_postgres', explanation: 'Tổng.', dataset_note: 'Dữ liệu mô phỏng.', sql: 'SELECT 1', rows: [{ a: 1 }] } });
  assert.ok(live.text().includes('SQL đã kiểm tra') && live.text().includes('Dữ liệu mô phỏng.'));
});

it('shows skipped actions and the own spending of the user per currency', async () => {
  const { text } = await panel({
    triageResult: { report: { risk_level: 'HIGH', summary: 'Lạ' }, dataset_note: 'Dữ liệu giả lập.', skipped_actions: [{ action_type: 'FREEZE_CARD', target_id: 'x', message: 'Không tìm thấy thẻ này.' }] },
    artifacts: [{ type: 'user_spending', start_date: '2026-11-01', end_date: '2026-11-30', mode: 'live', total_spending: { VND: 1214983, USD: 10 }, by_month_and_category: [{ month: '2026-11', kind: 'spending', category: 'FOOD', label_vi: 'Ăn uống', currency: 'VND', amount: 1214983, transactions: 4 }] }]
  });
  assert.ok(text().includes('Không tìm thấy thẻ này.') && text().includes('Dữ liệu giả lập.'));
  assert.ok(text().includes('1.214.983 ₫') && text().includes('10,00 US$') && text().includes('01/11/2026'));
});
