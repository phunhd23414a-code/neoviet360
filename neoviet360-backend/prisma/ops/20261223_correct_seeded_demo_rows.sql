-- One-time correction of the sample rows an older prisma/seed.js wrote to the live database.
-- Run by hand after the migrations. Safe to run again: a corrected row no longer matches.
--
-- Scope: only the user who owns account 'acc-main-001' (only the seed creates that id), and of that user's rows only
-- those that still hold exactly what the seed wrote, at the time it wrote it. Visitors share this account: a row
-- they created or edited does not match and stays as it is. No balance, reward total or ledger row changes.
BEGIN;
SET LOCAL TIME ZONE 'UTC';

CREATE TEMP TABLE seeded ON COMMIT DROP AS
SELECT user_id, created_at - interval '1 hour' AS seeded_from, created_at + interval '1 hour' AS seeded_to
FROM accounts WHERE id = 'acc-main-001';

-- Goals held 215 million in an account of 50 million, and one deadline has passed.
UPDATE savings_goals g SET current_amount = 35000000, updated_at = now()
FROM seeded s WHERE g.user_id = s.user_id AND g.created_at BETWEEN s.seeded_from AND s.seeded_to
  AND g.name = 'Mua nhà' AND g.target_amount = 500000000 AND g.current_amount = 170000000;
UPDATE savings_goals g SET current_amount = 12000000, updated_at = now()
FROM seeded s WHERE g.user_id = s.user_id AND g.created_at BETWEEN s.seeded_from AND s.seeded_to
  AND g.name = 'Du lịch Nhật Bản' AND g.target_amount = 80000000 AND g.current_amount = 45000000;
UPDATE savings_goals g SET deadline = '2027-12-31', updated_at = now()
FROM seeded s WHERE g.user_id = s.user_id AND g.created_at BETWEEN s.seeded_from AND s.seeded_to
  AND g.name = 'Du lịch Nhật Bản' AND g.deadline = '2026-06-30';

-- Unpaid monthly bills from June 2026: the next time that day of the month comes round.
UPDATE bills b SET updated_at = now(), due_date = CASE
    WHEN date_trunc('month', now()::timestamp) + (b.due_date - date_trunc('month', b.due_date)) > now()::timestamp
    THEN date_trunc('month', now()::timestamp) + (b.due_date - date_trunc('month', b.due_date))
    ELSE date_trunc('month', now()::timestamp) + interval '1 month' + (b.due_date - date_trunc('month', b.due_date)) END
FROM seeded s WHERE b.user_id = s.user_id AND b.created_at BETWEEN s.seeded_from AND s.seeded_to
  AND b.is_recurring AND b.status = 'PENDING'
  AND (b.name, b.amount, b.due_date) IN (('Tiền điện', 450000, timestamp '2026-06-25'), ('Tiền nước', 180000, timestamp '2026-06-20'), ('Internet FPT', 250000, timestamp '2026-06-15'));

-- Budgets: 8 + 5 + 3 + 2 = 18 million, as in the demo. The stored month renews by itself when read.
UPDATE budgets b SET limit_amount = 8000000, updated_at = now()
FROM seeded s WHERE b.user_id = s.user_id AND b.created_at BETWEEN s.seeded_from AND s.seeded_to
  AND b.category = 'FOOD' AND b.period = 'MONTHLY' AND b.limit_amount = 10000000;
INSERT INTO budgets (id, user_id, category, limit_amount, period, start_date, end_date, updated_at)
SELECT 'seed-budget-bills', s.user_id, 'BILLS', 2000000, 'MONTHLY', date_trunc('month', now()), date_trunc('month', now()) + interval '1 month - 1 day', now()
FROM seeded s WHERE NOT EXISTS (SELECT 1 FROM budgets b WHERE b.user_id = s.user_id AND b.category = 'BILLS')
ON CONFLICT (id) DO NOTHING;

-- Notifications about things that never happened.
UPDATE notifications n SET title = v.new_title, message = v.new_message
FROM seeded s, (VALUES
  ('Phát hiện đăng nhập từ thiết bị mới', 'Bảo mật tài khoản', 'Không chia sẻ mật khẩu hoặc mã OTP cho bất kỳ ai.'),
  ('Bạn đã chi tiêu 80% ngân sách tháng này', 'Ngân sách tháng', 'Xem hạn mức và số đã chi của từng nhóm ở trang Ngân sách.'),
  ('Bạn đã nhận được 50 NeoPoints từ giao dịch!', 'Nhận thưởng', 'Bạn đã nhận được 50 NeoPoints (điểm mẫu).')
) AS v(old_message, new_title, new_message)
WHERE n.user_id = s.user_id AND n.created_at BETWEEN s.seeded_from AND s.seeded_to AND n.message = v.old_message;

UPDATE rewards r SET description = v.new_description
FROM seeded s, (VALUES
  ('Welcome bonus', 150, 'Quà chào mừng (mẫu)'), ('Transfer reward', 50, 'Thưởng chuyển khoản (mẫu)'), ('Correction', -20, 'Điều chỉnh điểm (mẫu)')
) AS v(old_description, points, new_description)
WHERE r.user_id = s.user_id AND r.created_at BETWEEN s.seeded_from AND s.seeded_to AND r.transaction_id IS NULL
  AND r.description = v.old_description AND r.points = v.points;

-- A salary (35 million on the 5th) for each month that has sample spending, and for the current month once the 5th is here.
INSERT INTO transactions (id, user_id, to_account_id, amount, currency, category, description, type, status, created_at, updated_at)
SELECT 'seed-income-' || to_char(m.month, 'YYYY-MM'), m.user_id, 'acc-main-001', 35000000, 'VND', 'SALARY', 'Lương tháng (mẫu)', 'INCOME', 'COMPLETED',
       m.month + interval '4 days 2 hours', now()
FROM (
  SELECT t.user_id, date_trunc('month', t.created_at) AS month FROM transactions t JOIN seeded s ON t.user_id = s.user_id
  WHERE t.from_account_id = 'acc-main-001' AND t.type = 'EXPENSE' AND t.description ~ '^Giao dịch mẫu #[0-9]+$' AND t.created_at <= s.seeded_to
  UNION
  SELECT user_id, date_trunc('month', now()::timestamp) FROM seeded
) m
WHERE m.month + interval '4 days 2 hours' <= now()::timestamp
ON CONFLICT (id) DO NOTHING;

-- "Giao dịch mẫu #7" says nothing: a description that fits the category, still marked as a sample. After the salary step, which looks for the old text.
UPDATE transactions t SET updated_at = now(), description = (CASE t.category
    WHEN 'FOOD' THEN ARRAY['Ăn trưa', 'Đi chợ', 'Cà phê']
    WHEN 'TRANSPORT' THEN ARRAY['Đổ xăng', 'Xe công nghệ', 'Gửi xe']
    WHEN 'SHOPPING' THEN ARRAY['Mua đồ gia dụng', 'Mua quần áo', 'Mua hàng trực tuyến']
    WHEN 'ENTERTAINMENT' THEN ARRAY['Xem phim', 'Nghe nhạc trực tuyến', 'Vé sự kiện']
    WHEN 'BILLS' THEN ARRAY['Tiền điện', 'Tiền nước', 'Cước internet']
    WHEN 'HEALTH' THEN ARRAY['Nhà thuốc', 'Khám bệnh', 'Phòng tập']
    WHEN 'EDUCATION' THEN ARRAY['Mua sách', 'Học phí khóa học', 'Văn phòng phẩm']
  END)[(substring(t.description FROM '[0-9]+$')::int - 1) % 3 + 1] || ' (mẫu)'
FROM seeded s WHERE t.user_id = s.user_id AND t.from_account_id = 'acc-main-001' AND t.type = 'EXPENSE'
  AND t.created_at <= s.seeded_to AND t.description ~ '^Giao dịch mẫu #[0-9]+$'
  AND t.category IN ('FOOD', 'TRANSPORT', 'SHOPPING', 'ENTERTAINMENT', 'BILLS', 'HEALTH', 'EDUCATION');

-- The transfer our own end-to-end test left behind. Renamed, not deleted: the money moved, and other rows point to it.
UPDATE transactions t SET description = 'Chuyển khoản thử nghiệm (mẫu)', updated_at = now()
FROM seeded s WHERE t.user_id = s.user_id AND t.type = 'TRANSFER' AND t.amount = 10000 AND t.description = 'E2E AML test';

COMMIT;
