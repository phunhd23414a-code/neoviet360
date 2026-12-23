# Analytics Foundation & SQL Suite

This directory contains the SQL analytics suite, star-schema refresh pipeline, and data quality assets for the NeoViet360 Data Engineering, Analytics, and Machine Learning platform.

## Architecture

- **`public` schema (OLTP)**: Application source of truth (`users`, `accounts`, `transactions`, `budgets`, etc.).
- **`analytics` schema (OLAP Star Schema)**:
  - Dimensions: `dim_date`, `dim_user`, `dim_account`, `dim_category`
  - Facts: `fact_transaction`, `fact_daily_cashflow`, `fact_monthly_spending`
  - Staging: `staging_synthetic_users`, `staging_synthetic_accounts`, `staging_synthetic_transactions`
  - Amounts: `fact_transaction.amount` is in `currency`; `amount_vnd` is its VND value and is used for every total
  - Contents: only the simulated dataset (200 synthetic users). Real app users are never copied here, because every signed-in user can query this schema through the AI SQL assistant

## SQL Query Catalog (`analytics/sql/`)

| File | Purpose |
| --- | --- |
| `00_data_quality_checks.sql` | Completeness, uniqueness, validity, ownership & freshness checks |
| `01_monthly_cashflow.sql` | Platform monthly income, expense, net cashflow & MoM growth |
| `02_category_spending.sql` | Category distribution, median ticket size & Pareto cumulative share |
| `03_budget_variance.sql` | Actual spend vs budget limits and category breach rates |
| `04_saving_rate.sql` | Saving rate trend, 3-month rolling average & deficit user share |
| `05_recurring_transactions.sql` | Recurring bills & ~30-day cadence detection via `LAG()` |
| `06_user_lifetime_value.sql` | Cumulative volume, FX share, estimated LTV revenue & quartiles |
| `07_user_retention.sql` | Monthly signup cohort retention matrix (Months 0–5) |
| `08_anomaly_candidates.sql` | SQL statistical outlier candidates (Z-score > 3, late-night, FX spikes) |
| `09_income_expense_ratio.sql` | Financial health bands (Healthy / Balanced / Strained / Deficit) |
| `10_customer_segments.sql` | SQL behavioral persona segmentation & FX adoption |
| `99_refresh_analytics.sql` | Full rebuild from `analytics.staging_synthetic_*`; refuses to run when staging is empty |

## Run Order

1. Run the end-to-end Python ETL & ML pipeline (generates data, validates DQ, builds star schema, trains ML models, exports `data/analytics_snapshot.json` and `models/model_registry.json`):

```powershell
python -m src.pipeline.run_etl
```

2. Load the generated CSVs into the staging tables and rebuild the star schema (needs `DATABASE_URL` in the environment and `pip install "psycopg[binary]==3.2.3"`). Everything runs in one transaction and rolls back when an SQL check fails:

```powershell
python -m src.data_generation.generate_dataset
python src/pipeline/load_synthetic_staging.py --input-dir data/generated --confirm-staging --refresh
```

Measured on PostgreSQL 17: 99,201 transactions, 70 MB for the whole `analytics` schema without the RAG table (staging 31 MB, facts 39 MB), about 5 seconds on a local database.

3. Run SQL quality tests (`tests/sql/test_transactions.sql`, `tests/sql/test_referential_integrity.sql`, `tests/sql/test_data_freshness.sql`) and Python tests (`python -m unittest discover -s tests/python -v`).
