# NeoViet 360 — Data Dictionary (OLTP & Analytics Star Schema)

## 1. Scope & Layers

NeoViet 360 maintains two logical data layers in PostgreSQL (and mirrored in the Python ETL pipeline):
1. **OLTP Layer (`public` schema)** — defined in `neoviet360-backend/prisma/schema.prisma`, serving day-to-day banking operations.
2. **Analytics Warehouse Layer (`analytics` schema)** — defined in `neoviet360-backend/prisma/migrations/20261113153000_analytics_foundation/` and `20261113154000_synthetic_staging/`, serving BI dashboards, SQL reports, and ML models.

---

## 2. OLTP Core Tables (`public` schema)

| Table | Grain | Primary Purpose |
| --- | --- | --- |
| `public.users` | 1 row per user | User identity, auth credentials, KYC metadata |
| `public.accounts` | 1 row per account | Multi-bank, multi-currency balances (`VND`, `USD`, `EUR`, `SGD`, `JPY`) |
| `public.transactions` | 1 row per ledger event | Income, expense, transfer, topup, bill payment, withdrawal |
| `public.budgets` | 1 row per user × category × period | Monthly spending caps and utilization tracking |
| `public.savings_goals` | 1 row per savings pocket | Goal target, deadline, and accumulated progress |
| `public.cards` | 1 row per virtual/physical card | Card spending limits, freeze status, international toggle |
| `public.bills` / `scheduled_payments` | 1 row per recurring obligation | Electricity, water, internet, subscriptions |
| `public.fx_rates` | 1 row per currency | Market exchange rates for global multi-currency features |
| `public.market_quotes` | 1 row per share or coin | Newest price in đồng (shares: last close; coins: also in USD), change, source and time |
| `public.market_feeds` | 1 row per source answer | State of the price feeds (as-of day, venue changes, dollar rate, refresh lease) and price histories as JSON |
| `public.invest_orders` | 1 row per simulated order | Fill price, fee, tax and cost; `id` equals the row in `transactions` that moved the money |
| `public.invest_holdings` | 1 row per user and asset | Units held and what they cost, buying fees included |
| `public.invest_watchlist` | 1 row per user and asset | Assets a customer follows |
| `public.crypto_prices` | unused | Replaced by `market_quotes` on 2026-12-24; can be dropped |

---

## 3. Analytics Star Schema (`analytics` schema)

### Dimension Tables

#### `analytics.dim_date` (548 rows: `2025-06-01` – `2026-11-30`)
| Column | Type | Nullable | Description | Validation Rule |
| --- | --- | --- | --- | --- |
| `date_key` | `INTEGER` (PK) | No | Surrogate date key (`YYYYMMDD`, e.g. `20261130`) | Unique, 8 digits |
| `full_date` | `DATE` | No | Calendar date | `2025-06-01 <= full_date <= CURRENT_DATE` |
| `year` | `SMALLINT` | No | Calendar year | `2025..2026` |
| `quarter` | `SMALLINT` | No | Calendar quarter | `1..4` |
| `month` | `SMALLINT` | No | Calendar month | `1..12` |
| `day_of_week` | `SMALLINT` | No | ISO day of week (`0=Mon..6=Sun`) | `0..6` |
| `is_weekend` | `BOOLEAN` | No | `TRUE` on Saturday/Sunday | Derived from `full_date` |
| `is_holiday_season` | `BOOLEAN` | No | `TRUE` for Vietnamese Tet & year-end peak months (Jan–Feb, Nov–Dec) | Derived from `month` |

#### `analytics.dim_user` (200 rows)
| Column | Type | Nullable | Description | Validation Rule |
| --- | --- | --- | --- | --- |
| `user_key` | `BIGSERIAL` (PK) | No | Surrogate warehouse key | Unique |
| `user_id` | `TEXT` (UK) | No | Natural user identifier (`SYN-USR-0001` or OLTP `id`) | Non-null, unique |
| `signup_date` | `DATE` | No | User onboarding date (cohort anchor) | `<= CURRENT_DATE` |
| `cohort_month` | `TEXT` | No | Onboarding cohort (`YYYY-MM`) | Regex `^\d{4}-\d{2}$` |
| `income_tier` | `TEXT` | No | Monthly income band (`LOW`, `MID`, `UPPER_MID`, `HIGH`) | Enum |
| `cluster_persona` | `TEXT` | Yes | K-Means behavioral segment label | Assigned by ML pipeline |

#### `analytics.dim_account` (571 rows)
| Column | Type | Nullable | Description | Validation Rule |
| --- | --- | --- | --- | --- |
| `account_key` | `BIGSERIAL` (PK) | No | Surrogate key | Unique |
| `account_id` | `TEXT` (UK) | No | Natural account ID | Unique |
| `user_id` | `TEXT` (FK) | No | Owner user ID | Must exist in `dim_user` |
| `bank_network` | `TEXT` | No | Partner bank (`NeoViet VN`, `GlobalBank US/EU`, `AsiaLink SG/JP`) | Approved enum |
| `currency` | `TEXT` | No | Account currency (`VND`, `USD`, `EUR`, `SGD`, `JPY`) | ISO-4217 subset |

#### `analytics.dim_category` (14 rows)
| Column | Type | Nullable | Description | Validation Rule |
| --- | --- | --- | --- | --- |
| `category_key` | `BIGSERIAL` (PK) | No | Surrogate key | Unique |
| `category_code` | `TEXT` (UK) | No | Canonical code (`SALARY`, `FREELANCE`, `FOOD_DINING`, `GROCERIES`, `TRANSPORT`, `HOUSING_RENT`, `UTILITIES`, `SHOPPING`, `ENTERTAINMENT`, `HEALTHCARE`, `EDUCATION`, `TRAVEL_FX`, `INVESTMENT`, `SUBSCRIPTION`) | 14-item approved taxonomy |
| `label_vi` | `TEXT` | No | Vietnamese business display name | Non-null |
| `category_group` | `TEXT` | No | High-level bucket (`INCOME`, `ESSENTIAL`, `LIFESTYLE`, `FINANCIAL`) | Enum |
| `is_income` / `is_expense` | `BOOLEAN` | No | Cashflow polarity flags | Mutually exclusive |

### Fact Tables

#### `analytics.fact_transaction` (99,201 rows)
| Column | Type | Nullable | Description | Validation Rule |
| --- | --- | --- | --- | --- |
| `transaction_key` | `BIGSERIAL` (PK) | No | Surrogate key | Unique |
| `transaction_id` | `TEXT` (UK) | No | Natural transaction ID | Zero duplicates |
| `user_key` / `user_id` | FK | No | Owning user | 0 orphan FKs |
| `account_key` / `account_id` | FK | No | Debited/credited account | Must belong to same `user_id` |
| `date_key` | `INTEGER` (FK) | No | Event date key (`YYYYMMDD`) | Must exist in `dim_date` |
| `category_key` | `BIGINT` (FK) | No | Category dimension key | Must exist in `dim_category` |
| `transaction_type` | `TEXT` | No | `INCOME` or `EXPENSE` | Enum |
| `amount_original` | `NUMERIC(18,2)` | No | Amount in original transaction currency | Strictly `> 0` |
| `currency` | `TEXT` | No | Original currency (`VND`, `USD`, `EUR`, `SGD`, `JPY`) | Approved enum |
| `fx_rate_to_vnd` | `NUMERIC(12,4)` | No | Conversion rate applied to normalize into VND | `> 0` |
| `amount_vnd` | `NUMERIC(18,2)` | No | Normalized amount in VND (`amount_original * fx_rate_to_vnd`) | Drift `<= 1%` |
| `is_recurring` | `BOOLEAN` | No | Monthly recurring obligation flag (rent, utilities, subscriptions) | Boolean |
| `is_fx` | `BOOLEAN` | No | `TRUE` if `currency <> 'VND'` | Boolean |
| `is_anomaly_true` | `BOOLEAN` | Yes | Synthetic ground-truth label for ML offline evaluation | Evaluation only |
| `event_timestamp` | `TIMESTAMPTZ` | No | Transaction timestamp | `<= CURRENT_TIMESTAMP` |

#### `analytics.fact_monthly_spending` (3,115 user-month rows)
| Column | Type | Nullable | Description |
| --- | --- | --- | --- |
| `user_id` / `month_key` | Composite PK | No | User and calendar month (`YYYY-MM`) |
| `total_income_vnd` | `NUMERIC(18,2)` | No | Monthly completed income in VND |
| `total_expense_vnd` | `NUMERIC(18,2)` | No | Monthly completed expense in VND |
| `net_cashflow_vnd` | `NUMERIC(18,2)` | No | `total_income_vnd - total_expense_vnd` |
| `saving_rate_pct` | `NUMERIC(8,2)` | Yes | `net_cashflow_vnd / NULLIF(total_income_vnd, 0) * 100` |
| `transaction_count` | `INTEGER` | No | Total monthly transactions |
| `budget_violation_rate` | `NUMERIC(6,2)` | Yes | Fraction of user categories exceeding monthly budget |

---

## 4. Standardized Business KPI Definitions

- **Net Cashflow**: `SUM(amount_vnd WHERE type = 'INCOME') - SUM(amount_vnd WHERE type = 'EXPENSE')`
- **Weighted Saving Rate**: `(Total Income - Total Expense) / NULLIF(Total Income, 0) * 100`
- **Budget Variance (%)**: `(Actual Category Spend - Monthly Budget) / NULLIF(Monthly Budget, 0) * 100`
- **FX Volume Share (%)**: `SUM(amount_vnd WHERE currency <> 'VND') / SUM(amount_vnd) * 100`
- **Cohort Retention (Month `N`)**: `COUNT(DISTINCT active_users in cohort at month M0 + N) / COUNT(DISTINCT cohort size at M0) * 100`

---

## 5. Data Quality Governance (`src/pipeline/data_quality.py` & `tests/sql/`)

Every ETL run validates **11 automated rules** across 5 dimensions (Completeness, Uniqueness, Validity, Consistency, Timeliness). Latest verified score: **11/11 PASS (100.0%)**, `0.0%` null rate, `0.0%` duplicate IDs, `0` orphan FKs, `0` future timestamps.
