"""Load the generated CSV data into the analytics staging tables, in one transaction.

With --refresh the star schema is rebuilt from it in the same transaction and checked with
tests/sql/test_transactions.sql and test_referential_integrity.sql; a failed check rolls everything back.
"""

from __future__ import annotations

import argparse
import csv
import io
import os
from pathlib import Path

import psycopg

PROJECT_ROOT = Path(__file__).resolve().parents[2]
REFRESH_SQL = PROJECT_ROOT / "analytics" / "sql" / "99_refresh_analytics.sql"
CHECKS = ("test_transactions.sql", "test_referential_integrity.sql")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, default=Path("data") / "generated")
    parser.add_argument(
        "--confirm-staging",
        action="store_true",
        help="Required before replacing the synthetic staging tables.",
    )
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="Also rebuild analytics.dim_* and fact_* from the loaded data.",
    )
    return parser.parse_args()


def load_csv_subset(
    connection: psycopg.Connection,
    path: Path,
    table: str,
    csv_columns: list[str],
    db_columns: list[str],
) -> int:
    """Project selected CSV columns into an analytics staging table via COPY."""
    with path.open(newline="", encoding="utf-8") as source:
        reader = csv.DictReader(source)
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        row_count = 0
        for row in reader:
            writer.writerow([row[col] for col in csv_columns])
            row_count += 1

    if row_count == 0:
        raise ValueError(f"{path} is empty")

    cols_sql = ", ".join(db_columns)
    with connection.cursor() as cursor:
        cursor.execute(f"TRUNCATE analytics.{table}")
        with cursor.copy(f"COPY analytics.{table} ({cols_sql}) FROM STDIN WITH (FORMAT csv)") as copy:
            copy.write(buffer.getvalue().encode("utf-8"))
    return row_count


def refresh_star_schema(connection: psycopg.Connection) -> None:
    """Rebuild the star schema and stop on the first failed SQL check."""
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL statement_timeout = '10min'")
        cursor.execute(REFRESH_SQL.read_text(encoding="utf-8"))
        for name in CHECKS:
            cursor.execute((PROJECT_ROOT / "tests" / "sql" / name).read_text(encoding="utf-8"))
            while True:
                failure = cursor.fetchone() if cursor.description else None
                if failure:
                    raise RuntimeError(f"{name}: {failure}; nothing was saved")
                if not cursor.nextset():
                    break


def report_sizes(connection: psycopg.Connection) -> None:
    rows = connection.execute(
        """
        SELECT c.relname, pg_total_relation_size(c.oid)
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'analytics' AND c.relkind = 'r'
        ORDER BY 2 DESC
        """
    ).fetchall()
    for name, size in rows:
        print(f"  {name}: {size / 1024 / 1024:.1f} MB")
    database = connection.execute("SELECT pg_database_size(current_database())").fetchone()[0]
    print(f"analytics total {sum(size for _, size in rows) / 1024 / 1024:.1f} MB, database {database / 1024 / 1024:.1f} MB")


def main() -> None:
    args = parse_args()
    if not args.confirm_staging:
        raise SystemExit(
            "Refusing to load data. Re-run with --confirm-staging to replace "
            "the isolated synthetic staging tables."
        )

    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise SystemExit("DATABASE_URL is required and must not be committed.")

    users_path = args.input_dir / "users.csv"
    accounts_path = args.input_dir / "accounts.csv"
    transactions_path = args.input_dir / "transactions.csv"
    for path in (users_path, accounts_path, transactions_path):
        if not path.is_file():
            raise FileNotFoundError(f"Expected {path}; run the generator first.")

    with psycopg.connect(database_url) as connection:
        user_count = load_csv_subset(
            connection,
            users_path,
            "staging_synthetic_users",
            csv_columns=["id", "email", "income_monthly", "created_at"],
            db_columns=["id", "email", "income_monthly", "created_at"],
        )
        account_count = load_csv_subset(
            connection,
            accounts_path,
            "staging_synthetic_accounts",
            csv_columns=["id", "user_id", "account_type", "currency"],
            db_columns=["id", "user_id", "account_type", "currency"],
        )
        transaction_count = load_csv_subset(
            connection,
            transactions_path,
            "staging_synthetic_transactions",
            csv_columns=["id", "user_id", "account_id", "amount", "currency", "amount_vnd", "category", "type", "status", "created_at"],
            db_columns=["id", "user_id", "account_id", "amount", "currency", "amount_vnd", "category", "transaction_type", "status", "created_at"],
        )
        if args.refresh:
            refresh_star_schema(connection)
        connection.commit()
        print(
            f"Loaded {user_count} users, {account_count} accounts and {transaction_count} transactions"
            + (" and rebuilt the star schema" if args.refresh else " into analytics staging")
        )
        report_sizes(connection)


if __name__ == "__main__":
    main()
