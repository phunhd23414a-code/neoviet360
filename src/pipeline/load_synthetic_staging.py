"""Load generated CSV data into isolated Supabase analytics staging tables."""

from __future__ import annotations

import argparse
import csv
import io
import os
from pathlib import Path

import psycopg


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, default=Path("data") / "generated")
    parser.add_argument(
        "--confirm-staging",
        action="store_true",
        help="Required before replacing the synthetic staging tables.",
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
    transactions_path = args.input_dir / "transactions.csv"
    if not users_path.is_file() or not transactions_path.is_file():
        raise FileNotFoundError(
            f"Expected {users_path} and {transactions_path}; run the generator first."
        )

    with psycopg.connect(database_url) as connection:
        user_count = load_csv_subset(
            connection,
            users_path,
            "staging_synthetic_users",
            csv_columns=["id", "email", "income_monthly", "created_at"],
            db_columns=["id", "email", "income_monthly", "created_at"],
        )
        transaction_count = load_csv_subset(
            connection,
            transactions_path,
            "staging_synthetic_transactions",
            csv_columns=["id", "user_id", "amount_vnd", "currency", "category", "type", "status", "created_at"],
            db_columns=["id", "user_id", "amount", "currency", "category", "transaction_type", "status", "created_at"],
        )
        connection.commit()

    print(f"Loaded {user_count} users and {transaction_count} transactions into analytics staging")


if __name__ == "__main__":
    main()
