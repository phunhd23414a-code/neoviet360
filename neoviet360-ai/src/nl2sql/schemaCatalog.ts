/**
 * Whitelisted OLAP Star Schema catalog for Guarded NL2SQL on Supabase PostgreSQL.
 * Column definitions match `analytics/sql/99_refresh_analytics.sql` verbatim.
 *
 * Security invariant: `public.users`, `password_hash`, and system catalogs are NEVER exposed.
 */

export interface TableSchemaDef {
  schema: "analytics";
  table: string;
  description: string;
  columns: Array<{ name: string; type: string; notes?: string }>;
}

export const ANALYTICS_SCHEMA_CATALOG: TableSchemaDef[] = [
  {
    schema: "analytics",
    table: "dim_date",
    description: "Calendar dimension across all transaction dates (2025-06 to 2026-11).",
    columns: [
      { name: "date_key", type: "INTEGER", notes: "PK, format YYYYMMDD (e.g. 20261115)" },
      { name: "full_date", type: "DATE" },
      { name: "year", type: "SMALLINT" },
      { name: "quarter", type: "SMALLINT" },
      { name: "month", type: "SMALLINT", notes: "1..12" },
      { name: "week", type: "SMALLINT" },
      { name: "day_of_week", type: "SMALLINT", notes: "0=Sun..6=Sat" },
      { name: "is_weekend", type: "BOOLEAN" },
      { name: "is_month_start", type: "BOOLEAN" },
      { name: "is_month_end", type: "BOOLEAN" },
    ],
  },
  {
    schema: "analytics",
    table: "dim_user",
    description: "Anonymized analytical user dimension (do NOT select email in outputs).",
    columns: [
      { name: "user_key", type: "INTEGER", notes: "Surrogate PK" },
      { name: "user_id", type: "TEXT" },
      { name: "created_date", type: "DATE", notes: "User signup date for cohort analysis" },
    ],
  },
  {
    schema: "analytics",
    table: "dim_account",
    description: "Multi-bank account dimension (CHECKING, SAVINGS, WALLET, CREDIT, INVESTMENT).",
    columns: [
      { name: "account_key", type: "INTEGER", notes: "Surrogate PK" },
      { name: "account_id", type: "TEXT" },
      { name: "user_id", type: "TEXT" },
      { name: "account_type", type: "TEXT" },
      { name: "currency", type: "TEXT", notes: "VND, USD, EUR, SGD, JPY" },
    ],
  },
  {
    schema: "analytics",
    table: "dim_category",
    description: "Transaction category dimension.",
    columns: [
      { name: "category_key", type: "INTEGER", notes: "Surrogate PK" },
      { name: "category_name", type: "TEXT" },
      { name: "category_group", type: "TEXT", notes: "INCOME, EXPENSE, or MIXED" },
      { name: "is_income", type: "BOOLEAN" },
      { name: "is_expense", type: "BOOLEAN" },
    ],
  },
  {
    schema: "analytics",
    table: "fact_transaction",
    description: "Granular multi-currency banking transaction fact table (~99,201 rows).",
    columns: [
      { name: "transaction_id", type: "TEXT", notes: "PK" },
      { name: "user_key", type: "INTEGER", notes: "FK -> analytics.dim_user.user_key" },
      { name: "date_key", type: "INTEGER", notes: "FK -> analytics.dim_date.date_key" },
      { name: "account_key", type: "INTEGER", notes: "Nullable FK -> analytics.dim_account.account_key" },
      { name: "category_key", type: "INTEGER", notes: "FK -> analytics.dim_category.category_key" },
      { name: "amount", type: "NUMERIC(18,2)", notes: "Transaction amount in VND equivalent or native currency" },
      { name: "currency", type: "TEXT", notes: "VND, USD, EUR, SGD, JPY" },
      { name: "transaction_type", type: "TEXT", notes: "INCOME, EXPENSE, TRANSFER, TOPUP, PAYMENT, WITHDRAWAL" },
      { name: "transaction_status", type: "TEXT", notes: "COMPLETED, PENDING, FAILED, CANCELLED" },
      { name: "source_created_at", type: "TIMESTAMP" },
    ],
  },
  {
    schema: "analytics",
    table: "fact_daily_cashflow",
    description: "Daily user-level cashflow rollup.",
    columns: [
      { name: "user_key", type: "INTEGER" },
      { name: "date_key", type: "INTEGER", notes: "FK -> analytics.dim_date.date_key" },
      { name: "total_income", type: "NUMERIC(18,2)" },
      { name: "total_expense", type: "NUMERIC(18,2)" },
      { name: "net_cashflow", type: "NUMERIC(18,2)" },
      { name: "transaction_count", type: "INTEGER" },
    ],
  },
  {
    schema: "analytics",
    table: "fact_monthly_spending",
    description: "Monthly user-level income, expense, net cashflow, and saving rate rollup.",
    columns: [
      { name: "user_key", type: "INTEGER" },
      { name: "month_key", type: "INTEGER", notes: "YYYYMM01 (first day of month as YYYYMMDD integer)" },
      { name: "total_income", type: "NUMERIC(18,2)" },
      { name: "total_expense", type: "NUMERIC(18,2)" },
      { name: "net_cashflow", type: "NUMERIC(18,2)" },
      { name: "saving_rate", type: "NUMERIC", notes: "Percentage (0..100, can be negative)" },
      { name: "transaction_count", type: "INTEGER" },
    ],
  },
];

export const ALLOWED_ANALYTICS_TABLES = new Set<string>(
  ANALYTICS_SCHEMA_CATALOG.map((t) => `${t.schema}.${t.table}`)
);

export const FORBIDDEN_SQL_FUNCTIONS = new Set<string>([
  "pg_sleep",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_reload_conf",
  "dblink",
  "dblink_exec",
  "dblink_connect",
  "lo_import",
  "lo_export",
  "lo_get",
  "lo_put",
  "copy",
  "set_config",
  "current_setting",
  "query_to_xml",
]);

export const FORBIDDEN_COLUMNS = new Set<string>([
  "email",
  "password_hash",
  "password",
  "phone",
  "provider_id",
]);

export function formatSchemaForPrompt(): string {
  return ANALYTICS_SCHEMA_CATALOG.map((t) => {
    const cols = t.columns
      .map((c) => `  - ${c.name} (${c.type})${c.notes ? `: ${c.notes}` : ""}`)
      .join("\n");
    return `Table ${t.schema}.${t.table} — ${t.description}\n${cols}`;
  }).join("\n\n");
}
