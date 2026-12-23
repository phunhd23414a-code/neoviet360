-- The seed wrote 30 days of sample spending once. After that the public account had no spending at all, and
-- "Phân tích" showed 0 for the running month. This function carries the sample on, up to now: everyday spending
-- and the salary of the 5th, every row marked "(mẫu)" like the seed's own.
-- * Only the seeded account (acc-main-001). Balances do not change, as with the seed's rows.
-- * Amounts and days come from a hash of the date, so a second run adds nothing.
-- * It starts at the last sample row, so days missed while the project was paused are filled in.
-- Without pg_cron (CI, local databases) the function exists but nothing is scheduled.

CREATE OR REPLACE FUNCTION "ops"."extend_sample_account"(p_now timestamp DEFAULT (now() AT TIME ZONE 'UTC'))
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
    v_user text;
    v_from date;
    v_added integer;
    v_salaries integer;
BEGIN
    SELECT user_id INTO v_user FROM public.accounts WHERE id = 'acc-main-001';
    -- Days are Vietnam days; created_at holds UTC.
    SELECT max((created_at + interval '7 hours')::date) INTO v_from
      FROM public.transactions
     WHERE user_id = v_user AND type = 'EXPENSE' AND description LIKE '%(mẫu)' AND created_at <= p_now;
    IF v_from IS NULL THEN
        RETURN 0;
    END IF;

    INSERT INTO public.transactions
        (id, user_id, from_account_id, amount, currency, category, description, type, status, created_at, updated_at)
    SELECT 'seed-exp-' || to_char(d.day, 'YYYY-MM-DD') || '-' || i.key, v_user, 'acc-main-001',
           round((i.low + (i.high - i.low) * h.size) / 1000) * 1000, 'VND', i.category, i.label || ' (mẫu)',
           'EXPENSE', 'COMPLETED', t.at, t.at
      FROM (SELECT v_from + n AS day FROM generate_series(0, (p_now + interval '7 hours')::date - v_from) AS n) AS d
     CROSS JOIN (VALUES
        -- key, category, label, lowest, highest, Vietnam time, day of the month (NULL: any day), chance, days of the week
        ('lunch',    'FOOD',          'Ăn trưa',              45000,  90000, time '12:10', NULL, 1.00, '12345'),
        ('coffee',   'FOOD',          'Cà phê',               35000,  75000, time '08:20', NULL, 0.40, '1234567'),
        ('market',   'FOOD',          'Đi chợ',              120000, 320000, time '18:05', NULL, 0.35, '1234567'),
        ('ride',     'TRANSPORT',     'Xe công nghệ',         35000, 120000, time '17:40', NULL, 0.20, '1234567'),
        ('fuel',     'TRANSPORT',     'Đổ xăng',              70000, 110000, time '07:35', NULL, 0.15, '1234567'),
        ('parking',  'TRANSPORT',     'Gửi xe',              120000, 120000, time '08:00',    2, 1.00, '1234567'),
        ('home',     'SHOPPING',      'Mua đồ gia dụng',     150000, 600000, time '19:30', NULL, 0.07, '1234567'),
        ('clothes',  'SHOPPING',      'Mua quần áo',         250000, 700000, time '16:15', NULL, 0.15, '67'),
        ('online',   'SHOPPING',      'Mua hàng trực tuyến',  90000, 450000, time '21:10', NULL, 0.08, '1234567'),
        ('cinema',   'ENTERTAINMENT', 'Xem phim',             90000, 250000, time '19:45', NULL, 0.30, '67'),
        ('music',    'ENTERTAINMENT', 'Nghe nhạc trực tuyến', 59000,  59000, time '09:00',    8, 1.00, '1234567'),
        ('power',    'BILLS',         'Tiền điện',           450000, 800000, time '10:30',   10, 1.00, '1234567'),
        ('water',    'BILLS',         'Tiền nước',            90000, 180000, time '10:35',   12, 1.00, '1234567'),
        ('internet', 'BILLS',         'Cước internet',       235000, 235000, time '10:40',   15, 1.00, '1234567'),
        ('gym',      'HEALTH',        'Phòng tập',           400000, 400000, time '18:30',    3, 1.00, '1234567'),
        ('pharmacy', 'HEALTH',        'Nhà thuốc',            60000, 250000, time '20:00', NULL, 0.06, '1234567'),
        ('books',    'EDUCATION',     'Mua sách',             90000, 300000, time '15:20', NULL, 0.06, '1234567'),
        ('supplies', 'EDUCATION',     'Văn phòng phẩm',       30000, 120000, time '15:40', NULL, 0.05, '1234567')
     ) AS i(key, category, label, low, high, at_time, month_day, chance, weekdays)
     CROSS JOIN LATERAL (SELECT
        ('x' || substr(md5(d.day::text || i.key || 'happens'), 1, 7))::bit(28)::int / 268435456.0 AS luck,
        ('x' || substr(md5(d.day::text || i.key || 'amount'), 1, 7))::bit(28)::int / 268435456.0 AS size) AS h
     CROSS JOIN LATERAL (SELECT d.day + i.at_time - interval '7 hours' AS at) AS t
     WHERE (i.month_day IS NULL OR i.month_day = extract(day FROM d.day))
       AND position(extract(isodow FROM d.day)::text IN i.weekdays) > 0
       AND h.luck < i.chance
       AND t.at <= p_now
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_added = ROW_COUNT;

    INSERT INTO public.transactions
        (id, user_id, to_account_id, amount, currency, category, description, type, status, created_at, updated_at)
    SELECT 'seed-income-' || to_char(s.at, 'YYYY-MM'), v_user, 'acc-main-001', 35000000, 'VND', 'SALARY',
           'Lương tháng (mẫu)', 'INCOME', 'COMPLETED', s.at, s.at
      FROM (SELECT date_trunc('month', v_from::timestamp) + make_interval(months => n, days => 4, hours => 2) AS at
              FROM generate_series(0, 1200) AS n
             WHERE date_trunc('month', v_from::timestamp) + make_interval(months => n) <= p_now) AS s
     WHERE s.at <= p_now
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_salaries = ROW_COUNT;
    RETURN v_added + v_salaries;
END
$fn$;
REVOKE ALL ON FUNCTION "ops"."extend_sample_account"(timestamp) FROM PUBLIC;

DO $$ BEGIN
    IF to_regnamespace('cron') IS NOT NULL THEN
        PERFORM ops.extend_sample_account();
        PERFORM cron.schedule('extend-sample-account', '7 * * * *', 'SELECT ops.extend_sample_account()'); -- upserts by name
    END IF;
END $$;
