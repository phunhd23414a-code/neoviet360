"""Data quality validation engine for NeoViet360 analytics datasets.

Executes structured checks across completeness, uniqueness, validity,
referential integrity, currency normalization, and temporal freshness,
returning a JSON-serializable DQ Scorecard.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd

from src.config import ALL_CATEGORIES, FX_RATES_TO_VND

LOGGER = logging.getLogger(__name__)

CRITICAL_TX_COLUMNS = (
    "id",
    "user_id",
    "account_id",
    "amount",
    "amount_vnd",
    "currency",
    "category",
    "type",
    "status",
    "created_at",
)


def _make_check(
    check_id: str,
    name: str,
    dimension: str,
    passed: bool,
    failed_rows: int,
    total_rows: int,
    detail: str,
    severity: str = "CRITICAL",
) -> dict[str, Any]:
    pass_rate = 100.0 if total_rows == 0 else round(100.0 * max(0, total_rows - failed_rows) / total_rows, 4)
    return {
        "id": check_id,
        "name": name,
        "dimension": dimension,
        "severity": severity,
        "passed": bool(passed),
        "failed_rows": int(failed_rows),
        "total_rows": int(total_rows),
        "pass_rate_pct": pass_rate,
        "detail": detail,
    }


def run_data_quality_checks(
    users: pd.DataFrame,
    accounts: pd.DataFrame,
    budgets: pd.DataFrame,
    transactions: pd.DataFrame,
    reference_now: datetime | None = None,
    min_users: int = 1,
    min_transactions: int = 1,
) -> dict[str, Any]:
    """Run all Data Quality checks and produce a structured DQ Scorecard."""
    now_utc = reference_now or datetime.now(timezone.utc)
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)

    tx = transactions.copy()
    tx_count = len(tx)
    user_count = len(users)
    checks: list[dict[str, Any]] = []

    # 1. Minimum volume check
    vol_passed = user_count >= min_users and tx_count >= min_transactions
    checks.append(
        _make_check(
            check_id="dq_volume_threshold",
            name="Minimum Dataset Volume",
            dimension="Completeness",
            passed=vol_passed,
            failed_rows=0 if vol_passed else 1,
            total_rows=max(1, tx_count),
            detail=f"Observed {user_count:,} users and {tx_count:,} transactions (min: {min_users} users, {min_transactions:,} txns).",
        )
    )

    # 2. Null rate on critical transaction fields
    present_cols = [c for c in CRITICAL_TX_COLUMNS if c in tx.columns]
    missing_cols = [c for c in CRITICAL_TX_COLUMNS if c not in tx.columns]
    if tx_count > 0 and present_cols:
        null_mask = tx[present_cols].isna().any(axis=1)
        null_rows = int(null_mask.sum())
    else:
        null_rows = 0
    null_passed = len(missing_cols) == 0 and null_rows == 0
    checks.append(
        _make_check(
            check_id="dq_null_critical_fields",
            name="Zero Nulls in Critical Columns",
            dimension="Completeness",
            passed=null_passed,
            failed_rows=null_rows + len(missing_cols),
            total_rows=max(1, tx_count),
            detail=(
                "All critical columns present with 0 null values."
                if null_passed
                else f"Missing columns: {missing_cols}; rows with nulls: {null_rows}."
            ),
        )
    )

    # 3. Duplicate transaction IDs
    dup_id_count = int(tx["id"].duplicated().sum()) if tx_count > 0 and "id" in tx.columns else 0
    checks.append(
        _make_check(
            check_id="dq_duplicate_tx_id",
            name="Unique Transaction Primary Keys",
            dimension="Uniqueness",
            passed=dup_id_count == 0,
            failed_rows=dup_id_count,
            total_rows=max(1, tx_count),
            detail=f"Found {dup_id_count} duplicate transaction IDs.",
        )
    )

    # 4. Duplicate transaction fingerprints (user_id, created_at, amount, category)
    fp_cols = ["user_id", "created_at", "amount", "category"]
    if tx_count > 0 and all(c in tx.columns for c in fp_cols):
        dup_fp_count = int(tx.duplicated(subset=fp_cols, keep=False).sum())
    else:
        dup_fp_count = 0
    checks.append(
        _make_check(
            check_id="dq_duplicate_fingerprint",
            name="Transaction Fingerprint Uniqueness",
            dimension="Uniqueness",
            passed=dup_fp_count == 0,
            failed_rows=dup_fp_count,
            total_rows=max(1, tx_count),
            detail=f"Found {dup_fp_count} rows sharing identical (user_id, timestamp, amount, category).",
            severity="WARNING",
        )
    )

    # 5. Positive amounts check
    if tx_count > 0 and "amount" in tx.columns and "amount_vnd" in tx.columns:
        bad_amt_mask = (
            pd.to_numeric(tx["amount"], errors="coerce").fillna(-1) <= 0
        ) | (
            pd.to_numeric(tx["amount_vnd"], errors="coerce").fillna(-1) <= 0
        )
        bad_amt_rows = int(bad_amt_mask.sum())
    else:
        bad_amt_rows = 0
    checks.append(
        _make_check(
            check_id="dq_positive_amounts",
            name="Strictly Positive Transaction Amounts",
            dimension="Validity",
            passed=bad_amt_rows == 0,
            failed_rows=bad_amt_rows,
            total_rows=max(1, tx_count),
            detail=f"Found {bad_amt_rows} transactions with non-positive or invalid amount.",
        )
    )

    # 6. Future timestamp check
    ts_series = pd.to_datetime(tx["created_at"], utc=True, errors="coerce") if tx_count > 0 else pd.Series(dtype="datetime64[ns, UTC]")
    future_rows = int((ts_series > pd.Timestamp(now_utc)).sum()) if tx_count > 0 else 0
    invalid_ts_rows = int(ts_series.isna().sum()) if tx_count > 0 else 0
    checks.append(
        _make_check(
            check_id="dq_no_future_timestamps",
            name="No Future or Unparseable Timestamps",
            dimension="Timeliness",
            passed=(future_rows == 0 and invalid_ts_rows == 0),
            failed_rows=future_rows + invalid_ts_rows,
            total_rows=max(1, tx_count),
            detail=f"Future timestamps: {future_rows}, unparseable timestamps: {invalid_ts_rows} (cutoff: {now_utc.date().isoformat()}).",
        )
    )

    # 7. Valid category enum check
    valid_cats = set(ALL_CATEGORIES)
    invalid_cat_rows = int((~tx["category"].isin(valid_cats)).sum()) if tx_count > 0 and "category" in tx.columns else 0
    checks.append(
        _make_check(
            check_id="dq_valid_category_enum",
            name="Valid Category Taxonomy",
            dimension="Validity",
            passed=invalid_cat_rows == 0,
            failed_rows=invalid_cat_rows,
            total_rows=max(1, tx_count),
            detail=f"Found {invalid_cat_rows} rows outside the {len(valid_cats)} approved categories.",
        )
    )

    # 8. Currency enum & FX normalization accuracy check
    valid_currencies = set(FX_RATES_TO_VND.keys())
    if tx_count > 0:
        bad_curr = ~tx["currency"].isin(valid_currencies)
        expected_vnd = pd.to_numeric(tx["amount"], errors="coerce") * tx["currency"].map(FX_RATES_TO_VND)
        actual_vnd = pd.to_numeric(tx["amount_vnd"], errors="coerce")
        rel_err = np.abs(actual_vnd - expected_vnd) / np.maximum(1.0, np.abs(expected_vnd))
        bad_fx = bad_curr | rel_err.isna() | (rel_err > 0.01)
        bad_fx_rows = int(bad_fx.sum())
    else:
        bad_fx_rows = 0
    checks.append(
        _make_check(
            check_id="dq_fx_normalization",
            name="Currency Enum & VND FX Normalization",
            dimension="Accuracy",
            passed=bad_fx_rows == 0,
            failed_rows=bad_fx_rows,
            total_rows=max(1, tx_count),
            detail=f"Found {bad_fx_rows} transactions with unsupported currency or VND conversion drift > 1%.",
        )
    )

    # 9. Referential integrity: user_id across transactions, accounts, budgets
    valid_users = set(users["id"].dropna().astype(str)) if "id" in users.columns else set()
    orphan_tx_users = int((~tx["user_id"].astype(str).isin(valid_users)).sum()) if tx_count > 0 else 0
    orphan_acc_users = int((~accounts["user_id"].astype(str).isin(valid_users)).sum()) if len(accounts) > 0 else 0
    orphan_bdg_users = int((~budgets["user_id"].astype(str).isin(valid_users)).sum()) if len(budgets) > 0 else 0
    total_orphan_users = orphan_tx_users + orphan_acc_users + orphan_bdg_users
    checks.append(
        _make_check(
            check_id="dq_ref_integrity_users",
            name="Referential Integrity (user_id FK)",
            dimension="Consistency",
            passed=total_orphan_users == 0,
            failed_rows=total_orphan_users,
            total_rows=max(1, tx_count + len(accounts) + len(budgets)),
            detail=f"Orphan user_id rows — transactions: {orphan_tx_users}, accounts: {orphan_acc_users}, budgets: {orphan_bdg_users}.",
        )
    )

    # 10. Referential integrity: account_id exists AND account belongs to tx.user_id
    if tx_count > 0 and len(accounts) > 0 and "account_id" in tx.columns:
        acc_owner_map = dict(zip(accounts["id"].astype(str), accounts["user_id"].astype(str)))
        mapped_owner = tx["account_id"].astype(str).map(acc_owner_map)
        orphan_acc = mapped_owner.isna()
        owner_mismatch = (~orphan_acc) & (mapped_owner != tx["user_id"].astype(str))
        bad_acc_rows = int((orphan_acc | owner_mismatch).sum())
        orphan_acc_n = int(orphan_acc.sum())
        mismatch_n = int(owner_mismatch.sum())
    else:
        bad_acc_rows = 0
        orphan_acc_n = 0
        mismatch_n = 0
    checks.append(
        _make_check(
            check_id="dq_ref_integrity_accounts",
            name="Account Foreign Key & Ownership Match",
            dimension="Consistency",
            passed=bad_acc_rows == 0,
            failed_rows=bad_acc_rows,
            total_rows=max(1, tx_count),
            detail=f"Orphan account_id: {orphan_acc_n}, account owner mismatches: {mismatch_n}.",
        )
    )

    # 11. Date coverage & freshness check
    if tx_count > 0 and ts_series.notna().any():
        min_ts = ts_series.min()
        max_ts = ts_series.max()
        span_days = int((max_ts - min_ts).days)
        freshness_days = max(0, int((pd.Timestamp(now_utc) - max_ts).days))
        fresh_ok = span_days >= 28 and freshness_days <= 90
        date_detail = f"Span {min_ts.date().isoformat()} to {max_ts.date().isoformat()} ({span_days} days); lag {freshness_days} days."
        min_date_iso = min_ts.date().isoformat()
        max_date_iso = max_ts.date().isoformat()
    else:
        fresh_ok = False
        span_days = 0
        freshness_days = 999
        date_detail = "No valid transaction timestamps available."
        min_date_iso = None
        max_date_iso = None
    checks.append(
        _make_check(
            check_id="dq_date_freshness",
            name="Temporal Coverage & Data Freshness",
            dimension="Timeliness",
            passed=fresh_ok,
            failed_rows=0 if fresh_ok else 1,
            total_rows=1,
            detail=date_detail,
            severity="WARNING",
        )
    )

    passed_checks = sum(1 for c in checks if c["passed"])
    total_checks = len(checks)
    score_pct = round(100.0 * passed_checks / max(1, total_checks), 2)
    critical_failed = sum(1 for c in checks if not c["passed"] and c["severity"] == "CRITICAL")

    null_rate_pct = round(100.0 * null_rows / max(1, tx_count), 4)
    dup_rate_pct = round(100.0 * dup_id_count / max(1, tx_count), 4)

    scorecard: dict[str, Any] = {
        "checked_at": now_utc.isoformat(),
        "status": "PASS" if critical_failed == 0 and passed_checks == total_checks else ("WARN" if critical_failed == 0 else "FAIL"),
        "passed_checks": passed_checks,
        "total_checks": total_checks,
        "score_pct": score_pct,
        "summary": {
            "users_checked": user_count,
            "accounts_checked": len(accounts),
            "budgets_checked": len(budgets),
            "transactions_checked": tx_count,
            "null_rate_pct": null_rate_pct,
            "duplicate_id_rate_pct": dup_rate_pct,
            "orphan_fk_count": total_orphan_users + bad_acc_rows,
            "earliest_date": min_date_iso,
            "latest_date": max_date_iso,
            "coverage_days": span_days,
            "freshness_lag_days": freshness_days,
        },
        "checks": checks,
    }

    LOGGER.info(
        "Data Quality Scorecard: %s (%d/%d checks passed, %.1f%%)",
        scorecard["status"],
        passed_checks,
        total_checks,
        score_pct,
    )
    return scorecard
