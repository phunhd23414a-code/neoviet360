"""Extract layer for NeoViet360 ETL pipeline.

Supports two data sources:
  - csv (default): reads reproducible generated files from data/generated/
  - postgres: reads from PostgreSQL public / analytics staging tables via DATABASE_URL
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Any

import pandas as pd

from src.config import DATASET_VERSION, FX_RATES_TO_VND, GENERATED_DIR

LOGGER = logging.getLogger(__name__)


def _normalize_types(
    users: pd.DataFrame,
    accounts: pd.DataFrame,
    budgets: pd.DataFrame,
    transactions: pd.DataFrame,
) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    users = users.copy()
    accounts = accounts.copy()
    budgets = budgets.copy()
    transactions = transactions.copy()

    if "created_at" in users.columns:
        users["created_at"] = pd.to_datetime(users["created_at"], utc=True, errors="coerce")
    if "income_monthly" in users.columns:
        users["income_monthly"] = pd.to_numeric(users["income_monthly"], errors="coerce")

    if "created_at" in accounts.columns:
        accounts["created_at"] = pd.to_datetime(accounts["created_at"], utc=True, errors="coerce")

    if "monthly_limit_vnd" in budgets.columns:
        budgets["monthly_limit_vnd"] = pd.to_numeric(budgets["monthly_limit_vnd"], errors="coerce")

    if "created_at" in transactions.columns:
        transactions["created_at"] = pd.to_datetime(transactions["created_at"], utc=True, errors="coerce")
    if "amount" in transactions.columns:
        transactions["amount"] = pd.to_numeric(transactions["amount"], errors="coerce")
    if "amount_vnd" not in transactions.columns and "amount" in transactions.columns:
        transactions["amount_vnd"] = transactions["amount"] * transactions["currency"].map(FX_RATES_TO_VND).fillna(1.0)
    else:
        transactions["amount_vnd"] = pd.to_numeric(transactions["amount_vnd"], errors="coerce")

    for bool_col in ("is_recurring", "is_anomaly_true"):
        if bool_col in transactions.columns:
            transactions[bool_col] = (
                transactions[bool_col]
                .astype(str)
                .str.strip()
                .str.lower()
                .isin({"true", "1", "yes"})
            )
        else:
            transactions[bool_col] = False

    if "anomaly_reason" not in transactions.columns:
        transactions["anomaly_reason"] = ""
    else:
        transactions["anomaly_reason"] = transactions["anomaly_reason"].fillna("").astype(str)

    return users, accounts, budgets, transactions


def extract_from_csv(input_dir: Path = GENERATED_DIR) -> dict[str, Any]:
    """Read generated CSV tables and metadata from disk."""
    required = ["users.csv", "accounts.csv", "budgets.csv", "transactions.csv"]
    missing = [name for name in required if not (input_dir / name).is_file()]
    if missing:
        raise FileNotFoundError(
            f"Missing input files in {input_dir}: {', '.join(missing)}. Run generate_dataset.py first."
        )

    users = pd.read_csv(input_dir / "users.csv")
    accounts = pd.read_csv(input_dir / "accounts.csv")
    budgets = pd.read_csv(input_dir / "budgets.csv")
    transactions = pd.read_csv(input_dir / "transactions.csv", low_memory=False)

    metadata_path = input_dir / "dataset_metadata.json"
    if metadata_path.is_file():
        with metadata_path.open("r", encoding="utf-8") as f:
            metadata = json.load(f)
    else:
        metadata = {"dataset_version": DATASET_VERSION, "source": "csv"}

    users, accounts, budgets, transactions = _normalize_types(users, accounts, budgets, transactions)
    LOGGER.info(
        "Extracted CSV dataset from %s: %d users, %d accounts, %d budgets, %d transactions",
        input_dir,
        len(users),
        len(accounts),
        len(budgets),
        len(transactions),
    )
    return {
        "source": "csv",
        "users": users,
        "accounts": accounts,
        "budgets": budgets,
        "transactions": transactions,
        "metadata": metadata,
    }


def extract_from_postgres(database_url: str | None = None) -> dict[str, Any]:
    """Read raw tables from PostgreSQL staging/public tables."""
    import psycopg

    conn_url = database_url or os.environ.get("DATABASE_URL")
    if not conn_url:
        raise ValueError("DATABASE_URL is required when source='postgres'")

    with psycopg.connect(conn_url) as conn:
        users = pd.read_sql_query(
            """
            SELECT id, email, income_monthly, created_at
            FROM analytics.staging_synthetic_users
            """,
            conn,
        )
        transactions = pd.read_sql_query(
            """
            SELECT
                id,
                user_id,
                NULL::text AS account_id,
                amount,
                currency,
                category,
                transaction_type AS type,
                status,
                created_at
            FROM analytics.staging_synthetic_transactions
            """,
            conn,
        )
        accounts = pd.read_sql_query(
            """
            SELECT id, user_id, type::text AS account_type, currency, created_at
            FROM public.accounts
            """,
            conn,
        )
        budgets = pd.read_sql_query(
            """
            SELECT id, user_id, category, amount AS monthly_limit_vnd, 'VND'::text AS currency
            FROM public.budgets
            """,
            conn,
        )

    users, accounts, budgets, transactions = _normalize_types(users, accounts, budgets, transactions)
    LOGGER.info(
        "Extracted PostgreSQL dataset: %d users, %d accounts, %d budgets, %d transactions",
        len(users),
        len(accounts),
        len(budgets),
        len(transactions),
    )
    return {
        "source": "postgres",
        "users": users,
        "accounts": accounts,
        "budgets": budgets,
        "transactions": transactions,
        "metadata": {"dataset_version": DATASET_VERSION, "source": "postgres"},
    }


def extract_data(
    source: str = "csv",
    input_dir: Path = GENERATED_DIR,
    database_url: str | None = None,
) -> dict[str, Any]:
    """Unified extract entrypoint."""
    if source == "csv":
        return extract_from_csv(input_dir=input_dir)
    if source == "postgres":
        return extract_from_postgres(database_url=database_url)
    raise ValueError(f"Unsupported extract source: {source!r}. Expected 'csv' or 'postgres'.")
