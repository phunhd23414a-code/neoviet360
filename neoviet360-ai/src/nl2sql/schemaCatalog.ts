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
      {
        name: "category_name",
        type: "TEXT",
        notes:
          "SALARY, FREELANCE (income); FOOD_DINING, GROCERIES, TRANSPORT, HOUSING_RENT, UTILITIES, SHOPPING, ENTERTAINMENT, HEALTHCARE, EDUCATION, TRAVEL_FX, INVESTMENT, SUBSCRIPTION (expense)",
      },
      { name: "category_group", type: "TEXT", notes: "INCOME, EXPENSE, or MIXED" },
      { name: "is_income", type: "BOOLEAN" },
      { name: "is_expense", type: "BOOLEAN" },
    ],
  },
  {
    schema: "analytics",
    table: "fact_transaction",
    description: "Simulated multi-currency banking transactions of 200 synthetic users.",
    columns: [
      { name: "transaction_id", type: "TEXT", notes: "PK" },
      { name: "user_key", type: "INTEGER", notes: "FK -> analytics.dim_user.user_key" },
      { name: "date_key", type: "INTEGER", notes: "FK -> analytics.dim_date.date_key" },
      { name: "account_key", type: "INTEGER", notes: "Nullable FK -> analytics.dim_account.account_key" },
      { name: "category_key", type: "INTEGER", notes: "FK -> analytics.dim_category.category_key" },
      { name: "amount", type: "NUMERIC(18,2)", notes: "Original amount in `currency`. Never add it across currencies" },
      { name: "amount_vnd", type: "NUMERIC(18,2)", notes: "VND value of the transaction. Use it for every total, average and ranking" },
      { name: "currency", type: "TEXT", notes: "VND, USD, EUR, SGD, JPY" },
      { name: "transaction_type", type: "TEXT", notes: "INCOME, EXPENSE, TRANSFER, TOPUP, PAYMENT, WITHDRAWAL" },
      { name: "transaction_status", type: "TEXT", notes: "COMPLETED, PENDING, FAILED, CANCELLED" },
      { name: "source_created_at", type: "TIMESTAMP" },
    ],
  },
  {
    schema: "analytics",
    table: "fact_daily_cashflow",
    description: "Daily user-level cashflow rollup, in VND.",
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
    description: "Monthly user-level income, expense, net cashflow, and saving rate rollup, in VND.",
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

export const FORBIDDEN_SCHEMAS = new Set<string>([
  "pg_catalog",
  "information_schema",
  "pg_toast",
  "pg_temp",
  "public",
  "auth",
  "storage",
  "extensions",
  "realtime",
  "supabase_functions",
  "vault",
  "graphql",
  "graphql_public",
]);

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
  "table_to_xml",
  "table_to_xmlschema",
  "table_to_xml_and_xmlschema",
  "cursor_to_xml",
  "row_to_json",
  "to_json",
  "to_jsonb",
  "array_to_json",
  "json_agg",
  "jsonb_agg",
  "json_object_agg",
  "jsonb_object_agg",
  "json_build_object",
  "jsonb_build_object",
  "json_build_array",
  "jsonb_build_array",
  "record_out",
  "hstore",
  "xmlelement",
  "xmlforest",
  "xmlagg",
  "version",
  "current_user",
  "session_user",
  "current_database",
  "inet_server_addr",
  "inet_client_addr",
]);

export const FORBIDDEN_COLUMNS = new Set<string>([
  "email",
  "e_mail",
  "mail",
  "phone",
  "phone_number",
  "mobile",
  "mobile_number",
  "tel",
  "telephone",
  "full_name",
  "fullname",
  "name",
  "first_name",
  "last_name",
  "customer_name",
  "user_name",
  "username",
  "national_id",
  "nationalid",
  "cccd",
  "cmnd",
  "id_card",
  "id_number",
  "citizen_id",
  "passport",
  "passport_number",
  "ssn",
  "tax_id",
  "tax_code",
  "password",
  "password_hash",
  "passwd",
  "pwd",
  "secret",
  "token",
  "access_token",
  "refresh_token",
  "api_key",
  "provider_id",
  "address",
  "home_address",
  "street_address",
  "dob",
  "date_of_birth",
  "birth_date",
  "birthday",
  "card_number",
  "cvv",
  "cvc",
  "pin",
  "account_number",
  "bank_account_number",
]);

export function formatSchemaForPrompt(): string {
  return ANALYTICS_SCHEMA_CATALOG.map((t) => {
    const cols = t.columns
      .map((c) => `  - ${c.name} (${c.type})${c.notes ? `: ${c.notes}` : ""}`)
      .join("\n");
    return `Table ${t.schema}.${t.table} — ${t.description}\n${cols}`;
  }).join("\n\n");
}
